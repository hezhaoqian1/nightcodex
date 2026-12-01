import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BATTLE_STAGE_SLOTS, VIEWPORT, type Point2D } from '../src/render/coords';
import { PALETTE, type ElementId } from '../src/render/palette';
import {
  BattleVfxDirector,
  type BattleVfxDirectorOptions,
  type VfxTriggerContext,
} from '../src/render/vfx';
import type { BattleEventKind, BattleEventView } from '../src/ui/viewModel';

interface RecordedTextDraw {
  readonly op: 'fillText' | 'strokeText';
  readonly text: string;
  readonly localX: number;
  readonly localY: number;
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

interface OverlayRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly texts: RecordedTextDraw[];
  readonly fillTexts: RecordedTextDraw[];
  readonly strokeTexts: RecordedTextDraw[];
  readonly colors: string[];
  readonly arcCount: () => number;
  readonly saveDepth: () => number;
  readonly hasNan: () => boolean;
}

function parseFontMetrics(font: string): { readonly weight: number; readonly size: number } {
  const m = /(\d+)\s+(\d+(?:\.\d+)?)px/.exec(font);
  if (!m) {
    const sizeOnly = /(\d+(?:\.\d+)?)px/.exec(font);
    return {
      weight: 400,
      size: sizeOnly ? Number.parseFloat(sizeOnly[1]!) : 0,
    };
  }
  return {
    weight: Number.parseInt(m[1]!, 10),
    size: Number.parseFloat(m[2]!),
  };
}

function createOverlayRecorder(): OverlayRecorder {
  const texts: RecordedTextDraw[] = [];
  const fillTexts: RecordedTextDraw[] = [];
  const strokeTexts: RecordedTextDraw[] = [];
  const colors: string[] = [];

  interface StateSnap {
    tx: number;
    ty: number;
    sx: number;
    sy: number;
    font: string;
    fillStyle: string;
    strokeStyle: string;
    lineWidth: number;
    globalAlpha: number;
  }

  let cur: StateSnap = {
    tx: 0,
    ty: 0,
    sx: 1,
    sy: 1,
    font: '400 14px sans-serif',
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    globalAlpha: 1,
  };
  const stack: StateSnap[] = [];
  let depth = 0;
  let nanFound = false;
  let arcs = 0;

  const checkNum = (...vals: number[]): void => {
    for (const v of vals) {
      if (!Number.isFinite(v)) {
        nanFound = true;
      }
    }
  };

  const trackColor = (val: unknown): void => {
    if (typeof val === 'string') {
      colors.push(val);
    }
  };

  const ctx = {
    get font() {
      return cur.font;
    },
    set font(v: string) {
      cur.font = v;
    },
    get fillStyle() {
      return cur.fillStyle;
    },
    set fillStyle(v: string) {
      cur.fillStyle = v;
      trackColor(v);
    },
    get strokeStyle() {
      return cur.strokeStyle;
    },
    set strokeStyle(v: string) {
      cur.strokeStyle = v;
      trackColor(v);
    },
    get lineWidth() {
      return cur.lineWidth;
    },
    set lineWidth(v: number) {
      checkNum(v);
      cur.lineWidth = v;
    },
    get globalAlpha() {
      return cur.globalAlpha;
    },
    set globalAlpha(v: number) {
      checkNum(v);
      cur.globalAlpha = v;
    },
    textAlign: 'center',
    textBaseline: 'middle',
    lineJoin: 'round',
    lineCap: 'round',
    miterLimit: 2,
    save() {
      depth += 1;
      stack.push({ ...cur });
    },
    restore() {
      depth -= 1;
      const prev = stack.pop();
      if (prev) {
        cur = prev;
      }
    },
    translate(x: number, y: number) {
      checkNum(x, y);
      cur.tx += x * cur.sx;
      cur.ty += y * cur.sy;
    },
    scale(x: number, y: number) {
      checkNum(x, y);
      cur.sx *= x;
      cur.sy *= y;
    },
    rotate(a: number) {
      checkNum(a);
    },
    beginPath() {},
    closePath() {},
    moveTo(x: number, y: number) {
      checkNum(x, y);
    },
    lineTo(x: number, y: number) {
      checkNum(x, y);
    },
    quadraticCurveTo(cx: number, cy: number, x: number, y: number) {
      checkNum(cx, cy, x, y);
    },
    bezierCurveTo(c1x: number, c1y: number, c2x: number, c2y: number, x: number, y: number) {
      checkNum(c1x, c1y, c2x, c2y, x, y);
    },
    arc(x: number, y: number, r: number, s: number, e: number) {
      checkNum(x, y, r, s, e);
      arcs += 1;
    },
    ellipse(x: number, y: number, rx: number, ry: number, rot: number, s: number, e: number) {
      checkNum(x, y, rx, ry, rot, s, e);
    },
    rect(x: number, y: number, w: number, h: number) {
      checkNum(x, y, w, h);
    },
    clip() {},
    fill() {},
    stroke() {},
    fillRect(x: number, y: number, w: number, h: number) {
      checkNum(x, y, w, h);
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      checkNum(x, y, w, h);
    },
    setLineDash() {},
    createRadialGradient(x0: number, y0: number, r0: number, x1: number, y1: number, r1: number) {
      checkNum(x0, y0, r0, x1, y1, r1);
      return {
        addColorStop(offset: number, color: string) {
          checkNum(offset);
          trackColor(color);
        },
      };
    },
    measureText(text: string) {
      const { size } = parseFontMetrics(cur.font);
      let units = 0;
      for (let i = 0; i < text.length; i += 1) {
        units += text.charCodeAt(i) > 0x2e7f ? 1.0 : 0.62;
      }
      return { width: units * Math.max(12, size) };
    },
    fillText(text: string, x: number, y: number) {
      checkNum(x, y);
      const { weight, size } = parseFontMetrics(cur.font);
      const rec: RecordedTextDraw = {
        op: 'fillText',
        text,
        localX: x,
        localY: y,
        originX: cur.tx,
        originY: cur.ty,
        scaleX: cur.sx,
        scaleY: cur.sy,
        font: cur.font,
        fontSize: size,
        fontWeight: weight,
        fillStyle: cur.fillStyle,
        strokeStyle: cur.strokeStyle,
        lineWidth: cur.lineWidth,
        globalAlpha: cur.globalAlpha,
      };
      texts.push(rec);
      fillTexts.push(rec);
    },
    strokeText(text: string, x: number, y: number) {
      checkNum(x, y);
      const { weight, size } = parseFontMetrics(cur.font);
      const rec: RecordedTextDraw = {
        op: 'strokeText',
        text,
        localX: x,
        localY: y,
        originX: cur.tx,
        originY: cur.ty,
        scaleX: cur.sx,
        scaleY: cur.sy,
        font: cur.font,
        fontSize: size,
        fontWeight: weight,
        fillStyle: cur.fillStyle,
        strokeStyle: cur.strokeStyle,
        lineWidth: cur.lineWidth,
        globalAlpha: cur.globalAlpha,
      };
      texts.push(rec);
      strokeTexts.push(rec);
    },
  } as unknown as CanvasRenderingContext2D;

  return {
    ctx,
    texts,
    fillTexts,
    strokeTexts,
    colors,
    arcCount: () => arcs,
    saveDepth: () => depth,
    hasNan: () => nanFound,
  };
}

function makeEvent(
  overrides: Partial<BattleEventView> & { readonly id: string; readonly kind: BattleEventKind },
): BattleEventView {
  return {
    sourceId: 'ally_1',
    targetId: 'foe_1',
    value: null,
    effectiveness: null,
    label: '',
    ...overrides,
  };
}

function assertCleanOverlayFrame(rec: OverlayRecorder): void {
  expect(rec.saveDepth(), 'Canvas save/restore depth must stay balanced').toBe(0);
  expect(rec.hasNan(), 'Canvas calls must never emit NaN/Infinity').toBe(false);
  for (const c of rec.colors) {
    const low = c.toLowerCase();
    expect(low, 'Pure #ffffff forbidden').not.toBe('#ffffff');
    expect(low, 'Pure #000000 forbidden').not.toBe('#000000');
  }
  for (const t of rec.fillTexts) {
    expect(t.fontSize, `Font "${t.text}" must be >= ${VIEWPORT.minFontPx}px`).toBeGreaterThanOrEqual(
      VIEWPORT.minFontPx,
    );
  }
}

describe('VFX Split 2 — Callout Clarity, 4-Tier Damage Grading & Target-Side Anchoring', () => {
  it('consolidates the user 8-callout clutter replay cleanly and caps rendered fillTexts <= 4 across 0..1500ms', () => {
    const opts: BattleVfxDirectorOptions = {
      reducedMotion: false,
      calloutClarity: true,
    };
    const vfx = new BattleVfxDirector(opts);

    const foeFront = BATTLE_STAGE_SLOTS.foeFront;
    const foeBack0 = BATTLE_STAGE_SLOTS.foeBackSlots[0];
    const foeBack1 = BATTLE_STAGE_SLOTS.foeBackSlots[1];
    const allyFront = BATTLE_STAGE_SLOTS.allyFront;

    // Replay: 7, 5, 5 on foe_1; 16 克▲, 16 克▲ + 破盾 on foe_2; 回声盾 -19, 回声 4 on foe_3; 鸣+1, 印+1 on foe_1
    vfx.trigger(
      makeEvent({ id: 'u_hit_1', kind: 'hit', targetId: 'foe_1', value: 7, effectiveness: 'neutral' }),
      { sourcePos: allyFront, targetPos: foeFront, element: 'metal' },
    );
    vfx.trigger(
      makeEvent({ id: 'u_hit_2', kind: 'hit', targetId: 'foe_1', value: 5, effectiveness: 'neutral' }),
      { sourcePos: allyFront, targetPos: foeFront, element: 'metal' },
    );
    vfx.trigger(
      makeEvent({ id: 'u_hit_3', kind: 'hit', targetId: 'foe_1', value: 5, effectiveness: 'neutral' }),
      { sourcePos: allyFront, targetPos: foeFront, element: 'metal' },
    );
    vfx.trigger(
      makeEvent({
        id: 'u_echo_1',
        kind: 'echo_discharge',
        targetId: 'foe_3',
        value: 19,
        label: '回声盾 -19',
      }),
      { sourcePos: allyFront, targetPos: foeBack1 },
    );
    vfx.trigger(
      makeEvent({
        id: 'u_echo_2',
        kind: 'echo_discharge',
        targetId: 'foe_3',
        value: 4,
        label: '回声 4',
      }),
      { sourcePos: allyFront, targetPos: foeBack1 },
    );
    vfx.trigger(
      makeEvent({ id: 'u_st_1', kind: 'weakness_add', targetId: 'foe_1', value: 1, label: '鸣+1' }),
      { targetPos: foeFront },
    );
    vfx.trigger(
      makeEvent({ id: 'u_st_2', kind: 'weakness_add', targetId: 'foe_1', value: 1, label: '印+1' }),
      { targetPos: foeFront },
    );
    vfx.trigger(
      makeEvent({
        id: 'u_adv_1',
        kind: 'hit',
        targetId: 'foe_2',
        value: 16,
        effectiveness: 'advantage',
      }),
      { sourcePos: allyFront, targetPos: foeBack0, element: 'wood' },
    );
    vfx.trigger(
      makeEvent({
        id: 'u_adv_2',
        kind: 'hit',
        targetId: 'foe_2',
        value: 16,
        effectiveness: 'advantage',
      }),
      { sourcePos: allyFront, targetPos: foeBack0, element: 'wood' },
    );
    vfx.trigger(
      makeEvent({ id: 'u_brk', kind: 'shield_break', targetId: 'foe_2', value: null, label: '破盾' }),
      { targetPos: foeBack0 },
    );

    const seenTexts = new Set<string>();
    let advFontPx = 0;
    let breakFontPx = 0;
    let maxVisibleCount = 0;

    for (let t = 0; t <= 1500; t += 20) {
      const rec = createOverlayRecorder();
      vfx.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      assertCleanOverlayFrame(rec);

      expect(
        rec.fillTexts.length,
        `t=${t}ms: visible fillTexts (${rec.fillTexts.map((f) => f.text).join(', ')}) must be <= 4`,
      ).toBeLessThanOrEqual(4);
      expect(vfx.getVisibleCalloutCount(), `t=${t}ms: getVisibleCalloutCount must be <= 4`).toBeLessThanOrEqual(
        4,
      );
      maxVisibleCount = Math.max(maxVisibleCount, rec.fillTexts.length);

      for (const f of rec.fillTexts) {
        seenTexts.add(f.text);
        if (f.text === '32 克▲') {
          advFontPx = Math.max(advFontPx, f.fontSize);
        }
        if (f.text === '破盾') {
          breakFontPx = Math.max(breakFontPx, f.fontSize);
        }
        if (f.text.includes('鸣') || f.text.includes('印')) {
          expect(f.fontSize).toBe(12);
          expect(f.globalAlpha).toBeLessThanOrEqual(0.6);
        }
      }
      vfx.update(0.02);
    }

    expect(maxVisibleCount).toBe(4);
    expect(seenTexts.has('17')).toBe(true);
    expect(seenTexts.has('32 克▲')).toBe(true);
    expect(seenTexts.has('回声 23')).toBe(true);
    expect(seenTexts.has('破盾')).toBe(true);
    // Low-priority status tags gracefully yield when 4 higher-priority callouts occupy the budget
    expect(seenTexts.has('鸣+1')).toBe(false);
    expect(seenTexts.has('印+1')).toBe(false);
    // Never emits raw split numbers or ×2 suffixes
    expect(seenTexts.has('7')).toBe(false);
    expect(seenTexts.has('5')).toBe(false);
    expect(seenTexts.has('16 克▲')).toBe(false);
    expect(seenTexts.has('16 克▲ ×2')).toBe(false);
    expect(seenTexts.has('回声盾 -19')).toBe(false);
    expect(seenTexts.has('回声 4')).toBe(false);
    // Advantage & shield break remain huge & prominent
    expect(advFontPx).toBe(26);
    expect(breakFontPx).toBe(26);
    expect(vfx.getActiveEffectCount()).toBe(0);
  });

  it('enforces <= 4 visible callouts on every 16ms frame across a 26-event multi-beat seed=38 worst-case turn', () => {
    const vfx = new BattleVfxDirector({ calloutClarity: true });
    const allyFront = BATTLE_STAGE_SLOTS.allyFront;
    const allyBack0 = BATTLE_STAGE_SLOTS.allyBackSlots[0];
    const allyBack1 = BATTLE_STAGE_SLOTS.allyBackSlots[1];
    const foeFront = BATTLE_STAGE_SLOTS.foeFront;
    const foeBack0 = BATTLE_STAGE_SLOTS.foeBackSlots[0];
    const foeBack1 = BATTLE_STAGE_SLOTS.foeBackSlots[1];

    const events: ReadonlyArray<{ readonly ev: BattleEventView; readonly ctx: VfxTriggerContext }> = [
      // Beat 0 (0ms): AoE opener + 3 breaks + 4 status adds + echo + corrode
      { ev: makeEvent({ id: 's38_01', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 18, effectiveness: 'advantage' }), ctx: { sourcePos: allyFront, targetPos: foeFront, element: 'fire', delayMs: 0 } },
      { ev: makeEvent({ id: 's38_02', kind: 'hit', sourceId: 'a0', targetId: 'f1', value: 14, effectiveness: 'advantage' }), ctx: { sourcePos: allyFront, targetPos: foeBack0, element: 'fire', delayMs: 0 } },
      { ev: makeEvent({ id: 's38_03', kind: 'hit', sourceId: 'a0', targetId: 'f2', value: 11, effectiveness: 'neutral' }), ctx: { sourcePos: allyFront, targetPos: foeBack1, element: 'fire', delayMs: 0 } },
      { ev: makeEvent({ id: 's38_04', kind: 'shield_break', targetId: 'f0', label: '破盾' }), ctx: { targetPos: foeFront, delayMs: 0 } },
      { ev: makeEvent({ id: 's38_05', kind: 'shield_break', targetId: 'f1', label: '破盾' }), ctx: { targetPos: foeBack0, delayMs: 0 } },
      { ev: makeEvent({ id: 's38_06', kind: 'shield_break', targetId: 'f2', label: '破盾' }), ctx: { targetPos: foeBack1, delayMs: 0 } },
      { ev: makeEvent({ id: 's38_07', kind: 'weakness_add', targetId: 'f0', value: 1, label: '鸣+1' }), ctx: { targetPos: foeFront, delayMs: 0 } },
      { ev: makeEvent({ id: 's38_08', kind: 'weakness_add', targetId: 'f0', value: 1, label: '印+1' }), ctx: { targetPos: foeFront, delayMs: 0 } },
      { ev: makeEvent({ id: 's38_09', kind: 'weakness_add', targetId: 'f1', value: 2, label: '蚀+2' }), ctx: { targetPos: foeBack0, delayMs: 0 } },
      { ev: makeEvent({ id: 's38_10', kind: 'weakness_add', targetId: 'f2', value: 1, label: '弱+1' }), ctx: { targetPos: foeBack1, delayMs: 0 } },
      { ev: makeEvent({ id: 's38_11', kind: 'echo_discharge', sourceId: 'a1', targetId: 'f0', value: 11, label: '回声 9（破盾 2）' }), ctx: { sourcePos: allyBack0, targetPos: foeFront, delayMs: 0 } },
      { ev: makeEvent({ id: 's38_12', kind: 'corrode_tick', sourceId: null, targetId: 'f1', value: 4, label: '蚀 -4' }), ctx: { targetPos: foeBack0, delayMs: 0 } },
      // Beat 1 (200ms): Follow-up burst + crit + 4th shield break + status adds
      { ev: makeEvent({ id: 's38_13', kind: 'crit', sourceId: 'a1', targetId: 'f0', value: 64, effectiveness: 'advantage' }), ctx: { sourcePos: allyBack0, targetPos: foeFront, element: 'water', delayMs: 200 } },
      { ev: makeEvent({ id: 's38_14', kind: 'hit', sourceId: 'a1', targetId: 'f0', value: 12, effectiveness: 'neutral' }), ctx: { sourcePos: allyBack0, targetPos: foeFront, element: 'water', delayMs: 200 } },
      { ev: makeEvent({ id: 's38_15', kind: 'shield_break', targetId: 'a0', label: '破盾' }), ctx: { targetPos: allyFront, delayMs: 200 } },
      { ev: makeEvent({ id: 's38_16', kind: 'weakness_add', targetId: 'f0', value: 1, label: '烬+1' }), ctx: { targetPos: foeFront, delayMs: 200 } },
      { ev: makeEvent({ id: 's38_17', kind: 'weakness_add', targetId: 'f1', value: 2, label: '易伤+2' }), ctx: { targetPos: foeBack0, delayMs: 200 } },
      { ev: makeEvent({ id: 's38_18', kind: 'weakness_add', targetId: 'a0', value: 1, label: '封能+1' }), ctx: { targetPos: allyFront, delayMs: 200 } },
      { ev: makeEvent({ id: 's38_19', kind: 'corrode_tick', sourceId: null, targetId: 'f1', value: 3, label: '蚀 -3' }), ctx: { targetPos: foeBack0, delayMs: 200 } },
      // Beat 2 (400ms): Enemy counter-attack across 3 allies + heal + status adds
      { ev: makeEvent({ id: 's38_20', kind: 'hit', sourceId: 'f0', targetId: 'a0', value: 22, effectiveness: 'advantage' }), ctx: { sourcePos: foeFront, targetPos: allyFront, element: 'earth', delayMs: 400 } },
      { ev: makeEvent({ id: 's38_21', kind: 'hit', sourceId: 'f0', targetId: 'a1', value: 9, effectiveness: 'disadvantage' }), ctx: { sourcePos: foeFront, targetPos: allyBack0, element: 'earth', delayMs: 400 } },
      { ev: makeEvent({ id: 's38_22', kind: 'hit', sourceId: 'f0', targetId: 'a2', value: 8, effectiveness: 'disadvantage' }), ctx: { sourcePos: foeFront, targetPos: allyBack1, element: 'earth', delayMs: 400 } },
      { ev: makeEvent({ id: 's38_23', kind: 'heal', sourceId: 'a2', targetId: 'a0', value: 16 }), ctx: { sourcePos: allyBack1, targetPos: allyFront, delayMs: 400 } },
      { ev: makeEvent({ id: 's38_24', kind: 'weakness_add', targetId: 'a0', value: 1, label: '蚀+1' }), ctx: { targetPos: allyFront, delayMs: 400 } },
      { ev: makeEvent({ id: 's38_25', kind: 'weakness_add', targetId: 'a1', value: 1, label: '弱+1' }), ctx: { targetPos: allyBack0, delayMs: 400 } },
      { ev: makeEvent({ id: 's38_26', kind: 'weakness_add', targetId: 'a2', value: 1, label: '鸣+1' }), ctx: { targetPos: allyBack1, delayMs: 400 } },
    ];
    expect(events.length).toBe(26);

    for (const item of events) {
      vfx.trigger(item.ev, item.ctx);
    }

    let sawBreak = false;
    let sawAdvantage = false;
    let sawBeat1MergedCrit = false;

    for (let t = 0; t <= 1800; t += 16) {
      const rec = createOverlayRecorder();
      vfx.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      assertCleanOverlayFrame(rec);

      expect(
        rec.fillTexts.length,
        `seed=38 t=${t}ms exceeded 4 callouts: ${rec.fillTexts.map((f) => f.text).join(', ')}`,
      ).toBeLessThanOrEqual(4);
      expect(vfx.getVisibleCalloutCount()).toBeLessThanOrEqual(4);

      for (const f of rec.fillTexts) {
        if (f.text === '破盾' && f.fontSize === 26) {
          sawBreak = true;
        }
        if (f.text.includes('克▲') && f.fontSize >= 26) {
          sawAdvantage = true;
        }
        if (f.text === '76 暴击 克▲' && f.fontSize === 30) {
          sawBeat1MergedCrit = true;
        }
      }
      vfx.update(0.016);
    }

    expect(sawBreak).toBe(true);
    expect(sawAdvantage).toBe(true);
    expect(sawBeat1MergedCrit).toBe(true);

    vfx.update(0.5);
    expect(vfx.getActiveEffectCount()).toBe(0);
  });

  it('merges quiet status-only deltas into 1 subtle 12px 500-weight <=0.60 alpha 400ms micro-tag', () => {
    const vfx = new BattleVfxDirector({ calloutClarity: true });
    const pos = BATTLE_STAGE_SLOTS.foeFront;

    vfx.trigger(
      makeEvent({ id: 'st_a', kind: 'weakness_add', targetId: 'foe_1', value: 1, label: '鸣 +1' }),
      { targetPos: pos },
    );
    vfx.trigger(
      makeEvent({ id: 'st_b', kind: 'weakness_add', targetId: 'foe_1', value: 1, label: '印 +1' }),
      { targetPos: pos },
    );
    // 3rd distinct status on same unit stays capped at 2 tokens (never spawns a 2nd floating pill)
    vfx.trigger(
      makeEvent({ id: 'st_c', kind: 'weakness_add', targetId: 'foe_1', value: 1, label: '蚀 +1' }),
      { targetPos: pos },
    );

    vfx.update(0.05);
    const rec50 = createOverlayRecorder();
    vfx.draw(rec50.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    assertCleanOverlayFrame(rec50);

    expect(rec50.fillTexts.length).toBe(1);
    const fill = rec50.fillTexts[0]!;
    const stroke = rec50.strokeTexts[0]!;
    expect(fill.text).toBe('鸣+1 印+1');
    expect(fill.fontSize).toBe(12);
    expect(fill.fontWeight).toBe(500);
    expect(fill.globalAlpha).toBeCloseTo(0.56, 2);
    expect(fill.globalAlpha).toBeLessThanOrEqual(0.6);
    expect(stroke.lineWidth).toBeCloseTo(2.0, 2);

    // Same-prefix stack delta adds cleanly (鸣+1 + 鸣+1 -> 鸣+2)
    const samePrefix = new BattleVfxDirector({ calloutClarity: true });
    samePrefix.trigger(
      makeEvent({ id: 'sp_1', kind: 'weakness_add', targetId: 'foe_1', value: 1, label: '鸣+1' }),
      { targetPos: pos },
    );
    samePrefix.trigger(
      makeEvent({ id: 'sp_2', kind: 'weakness_add', targetId: 'foe_1', value: 1, label: '鸣 +1' }),
      { targetPos: pos },
    );
    samePrefix.update(0.05);
    const recSp = createOverlayRecorder();
    samePrefix.draw(recSp.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(recSp.fillTexts.map((f) => f.text)).toEqual(['鸣+2']);

    // Subtle 400ms duration expires cleanly after 405ms
    vfx.update(0.36); // total 410ms
    const rec410 = createOverlayRecorder();
    vfx.draw(rec410.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(rec410.fillTexts.length).toBe(0);
  });

  it('consolidates same-target damage variants (disadv sum, hit+crit promotion, hit+echo merge, verbose echo, corrode sum) while never swallowing shield_break', () => {
    // 1. Disadvantage sum: 9 阻▼ + 9 阻▼ -> 18 阻▼
    const disVfx = new BattleVfxDirector({ calloutClarity: true });
    disVfx.trigger(
      makeEvent({ id: 'd1', kind: 'hit', targetId: 'f1', value: 9, effectiveness: 'disadvantage' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    disVfx.trigger(
      makeEvent({ id: 'd2', kind: 'hit', targetId: 'f1', value: 9, effectiveness: 'disadvantage' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    disVfx.update(0.04);
    const disRec = createOverlayRecorder();
    disVfx.draw(disRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(disRec.fillTexts.map((f) => f.text)).toEqual(['18 阻▼']);
    expect(disRec.fillTexts[0]!.fontSize).toBe(17);

    // 2. Hit + Crit promotion: 12 + 28 暴击 克▲ -> 40 暴击 克▲ (30px, amberBright, emblem)
    const promVfx = new BattleVfxDirector({ calloutClarity: true });
    promVfx.trigger(
      makeEvent({ id: 'p1', kind: 'hit', targetId: 'f1', value: 12, effectiveness: 'neutral' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'fire' },
    );
    promVfx.trigger(
      makeEvent({ id: 'p2', kind: 'crit', targetId: 'f1', value: 28, effectiveness: 'advantage' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'fire' },
    );
    promVfx.update(0.05);
    const promRec = createOverlayRecorder();
    promVfx.draw(promRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(promRec.fillTexts.map((f) => f.text)).toEqual(['40 暴击 克▲']);
    expect(promRec.fillTexts[0]!.fontSize).toBe(30);
    expect(promRec.fillTexts[0]!.fillStyle).toBe(PALETTE.amberBright);
    expect(promRec.fillTexts[0]!.localX).toBeGreaterThan(0); // element emblem rendered

    // 3. Direct hit + echo_discharge + shield_break on same target -> echo merges into hit, shield_break stays separate!
    const echoHitVfx = new BattleVfxDirector({ calloutClarity: true });
    echoHitVfx.trigger(
      makeEvent({ id: 'eh_1', kind: 'hit', targetId: 'f1', value: 14, effectiveness: 'advantage' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'water' },
    );
    echoHitVfx.trigger(
      makeEvent({
        id: 'eh_2',
        kind: 'echo_discharge',
        targetId: 'f1',
        value: 11,
        label: '回声 9（破盾 2）',
      }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    echoHitVfx.trigger(
      makeEvent({ id: 'eh_3', kind: 'shield_break', targetId: 'f1', label: '破盾' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    echoHitVfx.update(0.05);
    const ehRec = createOverlayRecorder();
    echoHitVfx.draw(ehRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(ehRec.fillTexts.map((f) => f.text).sort()).toEqual(['25 克▲', '破盾']);

    // 4. Reverse order (echo first, then crit) promotes to crit with summed damage
    const revVfx = new BattleVfxDirector({ calloutClarity: true });
    revVfx.trigger(
      makeEvent({
        id: 'rev_echo',
        kind: 'echo_discharge',
        targetId: 'f1',
        value: null,
        label: '回声盾 -19',
      }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    revVfx.trigger(
      makeEvent({
        id: 'rev_crit',
        kind: 'crit',
        targetId: 'f1',
        value: 28,
        effectiveness: 'advantage',
      }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'fire' },
    );
    revVfx.update(0.05);
    const revRec = createOverlayRecorder();
    revVfx.draw(revRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(revRec.fillTexts.map((f) => f.text)).toEqual(['47 暴击 克▲']);
    expect(revRec.fillTexts[0]!.fontSize).toBe(30);
    expect(revRec.fillTexts[0]!.localX).toBeGreaterThan(0);

    // 5. Standalone verbose echo formats concisely (value=null parses sum 9+2=11; value=9 keeps 9) & corrode_tick sums cleanly
    const standaloneVfx = new BattleVfxDirector({ calloutClarity: true });
    standaloneVfx.trigger(
      makeEvent({
        id: 've_1',
        kind: 'echo_discharge',
        targetId: 'f1',
        value: null,
        label: '回声 9（破盾 2）',
      }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    standaloneVfx.trigger(
      makeEvent({
        id: 've_2',
        kind: 'echo_discharge',
        targetId: 'f3',
        value: 9,
        label: '回声 9（破盾 2）',
      }),
      { targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[1] },
    );
    standaloneVfx.trigger(
      makeEvent({ id: 'ct_1', kind: 'corrode_tick', targetId: 'f2', value: 4, label: '蚀 -4' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0] },
    );
    standaloneVfx.trigger(
      makeEvent({ id: 'ct_2', kind: 'corrode_tick', targetId: 'f2', value: 5, label: '蚀 -5' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0] },
    );
    standaloneVfx.update(0.05);
    const stRec = createOverlayRecorder();
    standaloneVfx.draw(stRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(stRec.fillTexts.map((f) => f.text).sort()).toEqual(['回声 11', '回声 9', '蚀 -9']);
  });

  it('enforces 4-tier damage callout grading (17px < 20px < 26px < 30px) with distinct pop-scales and colors', () => {
    const sampleTier = (
      event: BattleEventView,
      element: ElementId | undefined,
    ): RecordedTextDraw => {
      const dir = new BattleVfxDirector({ calloutClarity: true });
      dir.trigger(event, {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        ...(element ? { element } : {}),
      });
      dir.update(0.05); // peak pop frame (50ms)
      const rec = createOverlayRecorder();
      dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      assertCleanOverlayFrame(rec);
      expect(rec.fillTexts.length).toBe(1);
      return rec.fillTexts[0]!;
    };

    const disadv = sampleTier(
      makeEvent({ id: 'tier_dis', kind: 'hit', value: 14, effectiveness: 'disadvantage' }),
      'water',
    );
    const neutral = sampleTier(
      makeEvent({ id: 'tier_neu', kind: 'hit', value: 32, effectiveness: 'neutral' }),
      'metal',
    );
    const adv = sampleTier(
      makeEvent({ id: 'tier_adv', kind: 'hit', value: 58, effectiveness: 'advantage' }),
      'wood',
    );
    const crit = sampleTier(
      makeEvent({ id: 'tier_crit', kind: 'crit', value: 94, effectiveness: 'advantage' }),
      'fire',
    );
    const brk = sampleTier(
      makeEvent({ id: 'tier_brk', kind: 'shield_break', value: null, label: '破盾' }),
      undefined,
    );

    // Strict 4-tier size progression
    expect(disadv.fontSize).toBe(17);
    expect(neutral.fontSize).toBe(20);
    expect(adv.fontSize).toBe(26);
    expect(crit.fontSize).toBe(30);
    expect(brk.fontSize).toBe(26);

    // Colors & emblems
    expect(disadv.fillStyle).toBe(PALETTE.textSecondary);
    expect(neutral.fillStyle).toBe(PALETTE.textPrimary);
    expect(adv.fillStyle).toBe(PALETTE.amberBright);
    expect(crit.fillStyle).toBe(PALETTE.amberBright);
    expect(brk.fillStyle).toBe(PALETTE.elWater);
    expect(adv.localX, 'advantage callout renders element emblem').toBeGreaterThan(0);
    expect(crit.localX, 'crit callout renders element emblem').toBeGreaterThan(0);

    // Distinct pop-scales: neutral (~1.12x) < advantage (~1.28x) < crit (~1.48x), and shield_break (~1.48x)
    expect(adv.scaleX).toBeGreaterThan(neutral.scaleX + 0.08);
    expect(adv.scaleX).toBeGreaterThan(1.2);
    expect(adv.scaleX).toBeLessThan(1.36);
    expect(crit.scaleX).toBeGreaterThan(adv.scaleX + 0.1);
    expect(crit.scaleX).toBeGreaterThan(1.4);
    expect(brk.scaleX).toBeGreaterThan(1.4);
  });

  it('anchors foe and ally callouts strictly on the target side of the midline (94 暴击 克▲ never crosses over ally attacker)', () => {
    const checkSide = (
      event: BattleEventView,
      sourcePos: Point2D,
      targetPos: Point2D,
      expectedSide: 'foe' | 'ally',
      element?: ElementId,
    ): void => {
      for (const calloutClarity of [false, true]) {
        const dir = new BattleVfxDirector({ calloutClarity });
        dir.trigger(event, { sourcePos, targetPos, ...(element ? { element } : {}) });
        dir.update(0.05);
        const rec = createOverlayRecorder();
        dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
        assertCleanOverlayFrame(rec);
        expect(rec.fillTexts.length).toBe(1);
        const drawn = rec.fillTexts[0]!;
        if (expectedSide === 'foe') {
          expect(
            drawn.originX,
            `clarity=${calloutClarity} foe callout "${drawn.text}" drifted to x=${drawn.originX}`,
          ).toBeGreaterThanOrEqual(550);
        } else {
          expect(
            drawn.originX,
            `clarity=${calloutClarity} ally callout "${drawn.text}" drifted to x=${drawn.originX}`,
          ).toBeLessThanOrEqual(730);
        }
      }
    };

    // Exact regression case: 94 暴击 克▲ on foeFront (780, 312) previously drifted to x ≈ 420 above allyFront!
    checkSide(
      makeEvent({ id: 'mid_foe_crit', kind: 'crit', targetId: 'foe_1', value: 94, effectiveness: 'advantage' }),
      BATTLE_STAGE_SLOTS.allyFront,
      BATTLE_STAGE_SLOTS.foeFront,
      'foe',
      'fire',
    );
    checkSide(
      makeEvent({ id: 'mid_foe_adv', kind: 'hit', targetId: 'foe_1', value: 58, effectiveness: 'advantage' }),
      BATTLE_STAGE_SLOTS.allyFront,
      BATTLE_STAGE_SLOTS.foeFront,
      'foe',
      'wood',
    );
    checkSide(
      makeEvent({ id: 'mid_foe_brk', kind: 'shield_break', targetId: 'foe_1', label: '破盾' }),
      BATTLE_STAGE_SLOTS.allyFront,
      BATTLE_STAGE_SLOTS.foeFront,
      'foe',
    );
    checkSide(
      makeEvent({ id: 'mid_ally_crit', kind: 'crit', sourceId: 'foe_1', targetId: 'ally_1', value: 82, effectiveness: 'advantage' }),
      BATTLE_STAGE_SLOTS.foeFront,
      BATTLE_STAGE_SLOTS.allyFront,
      'ally',
      'water',
    );
    checkSide(
      makeEvent({ id: 'mid_ally_heal', kind: 'heal', sourceId: 'ally_2', targetId: 'ally_1', value: 24 }),
      BATTLE_STAGE_SLOTS.allyBackSlots[0],
      BATTLE_STAGE_SLOTS.allyFront,
      'ally',
    );
  });

  it('enforces multi-beat activation budget boundaries so Beat 1 crit/shield_break cleanly outranks older Beat 0 callouts', () => {
    const vfx = new BattleVfxDirector({ calloutClarity: true });
    // Beat 0 (t=0): 4 lower-priority callouts (2 hits + 1 heal + 1 status)
    vfx.trigger(
      makeEvent({ id: 'mb0_1', kind: 'hit', targetId: 'f1', value: 12, effectiveness: 'neutral' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 0 },
    );
    vfx.trigger(
      makeEvent({ id: 'mb0_2', kind: 'hit', targetId: 'f2', value: 10, effectiveness: 'disadvantage' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0], delayMs: 0 },
    );
    vfx.trigger(
      makeEvent({ id: 'mb0_3', kind: 'heal', targetId: 'a1', value: 15 }),
      { targetPos: BATTLE_STAGE_SLOTS.allyFront, delayMs: 0 },
    );
    vfx.trigger(
      makeEvent({ id: 'mb0_4', kind: 'weakness_add', targetId: 'f1', value: 1, label: '鸣+1' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 0 },
    );

    // Beat 1 (delayMs=200): 2 top-priority callouts (暴击 + 破盾)
    vfx.trigger(
      makeEvent({ id: 'mb1_crit', kind: 'crit', targetId: 'f1', value: 88, effectiveness: 'advantage' }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'fire', delayMs: 200 },
    );
    vfx.trigger(
      makeEvent({ id: 'mb1_brk', kind: 'shield_break', targetId: 'f2', label: '破盾' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0], delayMs: 200 },
    );

    // At t=50ms: only Beat 0 visible (4 callouts), Beat 1 still silent
    vfx.update(0.05);
    const rec50 = createOverlayRecorder();
    vfx.draw(rec50.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(rec50.fillTexts.length).toBe(4);
    expect(rec50.fillTexts.some((f) => f.text.includes('88'))).toBe(false);
    expect(rec50.fillTexts.some((f) => f.text === '破盾')).toBe(false);

    // At t=210ms: Beat 1 activates! Visible count stays <= 4, with Beat 1 暴击 & 破盾 winning!
    vfx.update(0.16);
    const rec210 = createOverlayRecorder();
    vfx.draw(rec210.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    assertCleanOverlayFrame(rec210);
    expect(rec210.fillTexts.length).toBeLessThanOrEqual(4);
    expect(vfx.getVisibleCalloutCount()).toBeLessThanOrEqual(4);
    const texts210 = rec210.fillTexts.map((f) => f.text);
    expect(texts210).toContain('88 暴击 克▲');
    expect(texts210).toContain('破盾');
    expect(texts210).not.toContain('鸣+1');
  });

  it('remains compatible with reducedMotion & reducedStimulus under calloutClarity (zero bounce, <= 4, clean expiry)', () => {
    for (const mode of [
      { reducedMotion: true, reducedStimulus: false },
      { reducedMotion: false, reducedStimulus: true },
    ]) {
      const vfx = new BattleVfxDirector({ ...mode, calloutClarity: true });
      vfx.trigger(
        makeEvent({ id: 'rm_1', kind: 'crit', targetId: 'f1', value: 74, effectiveness: 'advantage' }),
        { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'fire' },
      );
      vfx.trigger(
        makeEvent({ id: 'rm_2', kind: 'shield_break', targetId: 'f1', label: '破盾' }),
        { targetPos: BATTLE_STAGE_SLOTS.foeFront },
      );
      vfx.trigger(
        makeEvent({ id: 'rm_3', kind: 'hit', targetId: 'f2', value: 18, effectiveness: 'advantage' }),
        { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0], element: 'wood' },
      );
      vfx.trigger(
        makeEvent({ id: 'rm_4', kind: 'hit', targetId: 'f3', value: 15, effectiveness: 'neutral' }),
        { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[1] },
      );
      vfx.trigger(
        makeEvent({ id: 'rm_5', kind: 'weakness_add', targetId: 'f1', value: 1, label: '鸣+1' }),
        { targetPos: BATTLE_STAGE_SLOTS.foeFront },
      );

      for (let t = 0; t <= 1200; t += 40) {
        const rec = createOverlayRecorder();
        vfx.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
        assertCleanOverlayFrame(rec);
        expect(rec.fillTexts.length).toBeLessThanOrEqual(4);
        for (const f of rec.fillTexts) {
          expect(f.scaleX, `reducedMotion=${mode.reducedMotion} reducedStimulus=${mode.reducedStimulus} t=${t}ms`).toBe(1);
          expect(f.scaleY, `reducedMotion=${mode.reducedMotion} reducedStimulus=${mode.reducedStimulus} t=${t}ms`).toBe(1);
        }
        vfx.update(0.04);
      }

      vfx.update(0.8); // total 2000ms
      expect(vfx.getActiveEffectCount()).toBe(0);
    }
  });

  it('handles NaN/negative values, maxVisibleCallouts: 1, beginTurnStep() pruning, and ExploreScene calloutClarity wiring', () => {
    // 1. NaN / negative damage values never emit NaN or subtract from summed totals
    const edgeVfx = new BattleVfxDirector({ calloutClarity: true });
    edgeVfx.trigger(
      makeEvent({ id: 'edge_1', kind: 'hit', targetId: 'f1', value: 20, effectiveness: 'neutral' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    edgeVfx.trigger(
      makeEvent({ id: 'edge_nan', kind: 'hit', targetId: 'f1', value: Number.NaN, effectiveness: 'neutral' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    edgeVfx.trigger(
      makeEvent({ id: 'edge_neg', kind: 'hit', targetId: 'f1', value: -15, effectiveness: 'neutral' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    edgeVfx.update(0.04);
    const edgeRec = createOverlayRecorder();
    edgeVfx.draw(edgeRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    assertCleanOverlayFrame(edgeRec);
    expect(edgeRec.fillTexts.map((f) => f.text)).toEqual(['20']);

    // 2. maxVisibleCallouts: 1 (and clamped 0 -> 1, NaN -> 4) keeps only highest-priority callouts
    const capOne = new BattleVfxDirector({ calloutClarity: true, maxVisibleCallouts: 1 });
    capOne.trigger(
      makeEvent({ id: 'c1_hit', kind: 'hit', targetId: 'f1', value: 14, effectiveness: 'neutral' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    capOne.trigger(
      makeEvent({ id: 'c1_brk', kind: 'shield_break', targetId: 'f1', label: '破盾' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    capOne.trigger(
      makeEvent({ id: 'c1_st', kind: 'weakness_add', targetId: 'f1', value: 1, label: '鸣+1' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    capOne.update(0.04);
    const capRec = createOverlayRecorder();
    capOne.draw(capRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(capRec.fillTexts.map((f) => f.text)).toEqual(['破盾']);
    expect(capOne.getVisibleCalloutCount()).toBe(1);

    const capZero = new BattleVfxDirector({ calloutClarity: true, maxVisibleCallouts: 0 });
    capZero.trigger(
      makeEvent({ id: 'c0_a', kind: 'hit', targetId: 'f1', value: 10, effectiveness: 'neutral' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    capZero.trigger(
      makeEvent({ id: 'c0_b', kind: 'hit', targetId: 'f2', value: 20, effectiveness: 'advantage' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0], element: 'wood' },
    );
    expect(capZero.getVisibleCalloutCount()).toBe(1);

    // Non-rewinding age rule: active callout merging a near-delay hit stays visible (ageMs >= 0),
    // and two delayed callouts on the same beat fire at the earliest beat (Math.max).
    const ageVfx = new BattleVfxDirector({ calloutClarity: true });
    ageVfx.trigger(
      makeEvent({ id: 'age_1', kind: 'hit', targetId: 'f1', value: 10, effectiveness: 'neutral' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 0 },
    );
    ageVfx.update(0.02); // ageMs = 20
    ageVfx.trigger(
      makeEvent({ id: 'age_2', kind: 'hit', targetId: 'f1', value: 8, effectiveness: 'neutral' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 40 }, // |20 - (-40)| = 60 <= 90
    );
    expect(ageVfx.getVisibleCalloutCount()).toBe(1);
    const ageRec = createOverlayRecorder();
    ageVfx.draw(ageRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(ageRec.fillTexts.map((f) => f.text)).toEqual(['18']);

    const delayVfx = new BattleVfxDirector({ calloutClarity: true });
    delayVfx.trigger(
      makeEvent({ id: 'del_a', kind: 'hit', targetId: 'f1', value: 12, effectiveness: 'neutral' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 240 },
    );
    delayVfx.trigger(
      makeEvent({ id: 'del_b', kind: 'hit', targetId: 'f1', value: 15, effectiveness: 'neutral' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 200 },
    );
    delayVfx.update(0.205); // 205ms >= earliest beat 200ms (< 240ms) -> visible!
    const delRec = createOverlayRecorder();
    delayVfx.draw(delRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(delRec.fillTexts.map((f) => f.text)).toEqual(['27']);

    // 3. beginTurnStep() prunes unshown delayed callouts & fast-fades prior turn without cross-turn merge
    const turnVfx = new BattleVfxDirector({ calloutClarity: true });
    turnVfx.trigger(
      makeEvent({ id: 't1_b0', kind: 'hit', targetId: 'f1', value: 15, effectiveness: 'neutral' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 0 },
    );
    turnVfx.trigger(
      makeEvent({ id: 't1_b1', kind: 'crit', targetId: 'f1', value: 55, effectiveness: 'advantage' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'fire', delayMs: 200 },
    );
    turnVfx.update(0.05);
    turnVfx.beginTurnStep();
    turnVfx.trigger(
      makeEvent({ id: 't2_b0', kind: 'hit', targetId: 'f1', value: 15, effectiveness: 'neutral' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 0 },
    );
    turnVfx.update(0.22); // prior turn fast-faded expired; discarded Beat 1 never leaks!
    const t2Rec = createOverlayRecorder();
    turnVfx.draw(t2Rec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(t2Rec.fillTexts.map((f) => f.text)).toEqual(['15']);

    // 4. Static check: ExploreScene wires calloutClarity: true in BattleVfxDirector
    const exploreSrc = fs.readFileSync(
      path.resolve(__dirname, '../src/scenes/ExploreScene.ts'),
      'utf8',
    );
    expect(exploreSrc).toMatch(/new\s+BattleVfxDirector\s*\(\s*\{[\s\S]{0,220}calloutClarity:\s*true/);
  });
});

describe('RedTeam Audit Regression Suite (7a0e268b + 9b97589c Callout Clarity & Pool Fixes)', () => {
  it('[7a0e268b P1-1 + 9b97589c P1-1] protects active Beat 0 callouts from delayed Beat 1-3 pool eviction at MAX_CALLOUTS = 16', () => {
    const vfx = new BattleVfxDirector({ calloutClarity: true });
    const slots = [
      BATTLE_STAGE_SLOTS.foeFront,
      BATTLE_STAGE_SLOTS.foeBackSlots[0],
      BATTLE_STAGE_SLOTS.foeBackSlots[1],
      BATTLE_STAGE_SLOTS.allyFront,
    ] as const;

    // 4 Beat 0 hits (delayMs: 0)
    for (let i = 0; i < 4; i += 1) {
      vfx.trigger(
        makeEvent({ id: `ev_b0_${i}`, kind: 'hit', targetId: `u_${i}`, value: 11 + i, effectiveness: 'neutral' }),
        { targetPos: slots[i]!, delayMs: 0 },
      );
    }
    // 4 Beat 1 hits (delayMs: 200)
    for (let i = 0; i < 4; i += 1) {
      vfx.trigger(
        makeEvent({ id: `ev_b1_${i}`, kind: 'hit', targetId: `u_${i}`, value: 21 + i, effectiveness: 'neutral' }),
        { targetPos: slots[i]!, delayMs: 200 },
      );
    }
    // 4 Beat 2 hits (delayMs: 400)
    for (let i = 0; i < 4; i += 1) {
      vfx.trigger(
        makeEvent({ id: `ev_b2_${i}`, kind: 'hit', targetId: `u_${i}`, value: 31 + i, effectiveness: 'neutral' }),
        { targetPos: slots[i]!, delayMs: 400 },
      );
    }
    // 8 Beat 3 hits (delayMs: 600) — total 20 > MAX_CALLOUTS (16)
    for (let i = 0; i < 8; i += 1) {
      vfx.trigger(
        makeEvent({ id: `ev_b3_${i}`, kind: 'hit', targetId: `u_b3_${i}`, value: 41 + i, effectiveness: 'neutral' }),
        { targetPos: slots[i % slots.length]!, delayMs: 600 },
      );
    }

    // Frame 0 (t=0ms): ALL 4 Beat 0 callouts MUST still render!
    const rec0 = createOverlayRecorder();
    vfx.draw(rec0.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    assertCleanOverlayFrame(rec0);
    const texts0 = rec0.fillTexts.map((f) => f.text).sort();
    expect(texts0).toEqual(['11', '12', '13', '14']);

    // Even when a higher-priority delayed Beat 3 crit arrives while delayed slots exist,
    // it MUST evict a delayed slot, NEVER an active visible Beat 0 callout!
    vfx.trigger(
      makeEvent({ id: 'ev_b3_crit', kind: 'crit', targetId: 'u_crit', value: 99, effectiveness: 'advantage' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'fire', delayMs: 600 },
    );
    const rec0AfterCrit = createOverlayRecorder();
    vfx.draw(rec0AfterCrit.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    assertCleanOverlayFrame(rec0AfterCrit);
    expect(rec0AfterCrit.fillTexts.map((f) => f.text).sort()).toEqual(['11', '12', '13', '14']);
  });

  it('[7a0e268b P1-2] beginTurnStep() demotes fast-faded prior-turn callout priority so Turn 2 prio-3 hits are never blocked by dying Turn 1 prio-4/5 callouts', () => {
    const vfx = new BattleVfxDirector({ calloutClarity: true });
    // Turn 1: 4 high-priority (prio 4/5) callouts filling the 4-callout visible budget
    vfx.trigger(
      makeEvent({ id: 't1_c1', kind: 'crit', targetId: 'f0', value: 88, effectiveness: 'advantage' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'fire' },
    );
    vfx.trigger(
      makeEvent({ id: 't1_brk', kind: 'shield_break', targetId: 'f0', label: '破盾' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    vfx.trigger(
      makeEvent({ id: 't1_adv1', kind: 'hit', targetId: 'f1', value: 42, effectiveness: 'advantage' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0], element: 'wood' },
    );
    vfx.trigger(
      makeEvent({ id: 't1_adv2', kind: 'hit', targetId: 'f2', value: 36, effectiveness: 'advantage' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[1], element: 'water' },
    );
    vfx.update(0.04);

    // Turn 2 starts immediately while Turn 1 callouts are still on screen!
    vfx.beginTurnStep();

    // Turn 2: 4 fresh prio-3 neutral hits
    vfx.trigger(
      makeEvent({ id: 't2_h0', kind: 'hit', targetId: 'f0', value: 15, effectiveness: 'neutral' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    vfx.trigger(
      makeEvent({ id: 't2_h1', kind: 'hit', targetId: 'f1', value: 16, effectiveness: 'neutral' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0] },
    );
    vfx.trigger(
      makeEvent({ id: 't2_h2', kind: 'hit', targetId: 'f2', value: 17, effectiveness: 'neutral' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[1] },
    );
    vfx.trigger(
      makeEvent({ id: 't2_h3', kind: 'hit', targetId: 'a0', value: 18, effectiveness: 'neutral' }),
      { targetPos: BATTLE_STAGE_SLOTS.allyFront },
    );

    const rec = createOverlayRecorder();
    vfx.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    assertCleanOverlayFrame(rec);
    expect(rec.fillTexts.map((f) => f.text).sort()).toEqual(['15', '16', '17', '18']);
  });

  it('[7a0e268b P1-3] parses decimal label numbers cleanly only when value === null and never scrapes label digits on explicit 0 / negative / NaN values', () => {
    // 1. Decimal fallback when value === null: '回声 4.5' -> '回声 5' (NOT 4 + 5 = 9)
    const decVfx = new BattleVfxDirector({ calloutClarity: true });
    decVfx.trigger(
      makeEvent({ id: 'dec_echo', kind: 'echo_discharge', targetId: 'f0', value: null, label: '回声 4.5' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    decVfx.trigger(
      makeEvent({ id: 'dec_corr', kind: 'corrode_tick', targetId: 'f1', value: null, label: '蚀 -3.6' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0] },
    );
    const decRec = createOverlayRecorder();
    decVfx.draw(decRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    assertCleanOverlayFrame(decRec);
    expect(decRec.fillTexts.map((f) => f.text).sort()).toEqual(['回声 5', '蚀 -4']);

    // 2. Explicit 0 / negative / NaN values NEVER scrape digits from event.label
    const explicitVfx = new BattleVfxDirector({ calloutClarity: true });
    explicitVfx.trigger(
      makeEvent({ id: 'exp_zero_echo', kind: 'echo_discharge', targetId: 'f0', value: 0, label: '回声 9' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    explicitVfx.trigger(
      makeEvent({ id: 'exp_neg_echo', kind: 'echo_discharge', targetId: 'f1', value: -19, label: '回声盾 -19' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0] },
    );
    explicitVfx.trigger(
      makeEvent({ id: 'exp_nan_corr', kind: 'corrode_tick', targetId: 'f2', value: Number.NaN, label: '蚀 -12' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[1] },
    );
    explicitVfx.trigger(
      makeEvent({ id: 'exp_zero_corr', kind: 'corrode_tick', targetId: 'a0', value: 0, label: '蚀 -8' }),
      { targetPos: BATTLE_STAGE_SLOTS.allyFront },
    );
    const expRec = createOverlayRecorder();
    explicitVfx.draw(expRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    assertCleanOverlayFrame(expRec);
    expect(expRec.fillTexts.map((f) => f.text).sort()).toEqual(['回声', '回声', '蚀', '蚀']);
  });

  it('[7a0e268b P2] fixes neutral-hit clarity fallback, 3rd status no-op early return, allyBack[1] crown guard, reducedStimulus zero Y-hop, and prebuilt callout font', () => {
    // 1. Neutral hit under calloutClarity with non-positive/NaN value falls back to '命中' (never raw event.label)
    const neuVfx = new BattleVfxDirector({ calloutClarity: true });
    neuVfx.trigger(
      makeEvent({ id: 'p2_neu_0', kind: 'hit', targetId: 'f0', value: 0, effectiveness: 'neutral', label: '秘技 99' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    neuVfx.trigger(
      makeEvent({ id: 'p2_neu_nan', kind: 'hit', targetId: 'f1', value: Number.NaN, effectiveness: 'neutral', label: '杂项' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0] },
    );
    const neuRec = createOverlayRecorder();
    neuVfx.draw(neuRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    assertCleanOverlayFrame(neuRec);
    expect(neuRec.fillTexts.map((f) => f.text)).toEqual(['命中', '命中']);

    // 2. 3rd distinct status token returns early without refreshing existing.ageMs or repositioning
    const stVfx = new BattleVfxDirector({ calloutClarity: true });
    const pos = BATTLE_STAGE_SLOTS.foeFront;
    stVfx.trigger(
      makeEvent({ id: 'p2_st_1', kind: 'weakness_add', targetId: 'f0', value: 1, label: '鸣+1' }),
      { targetPos: pos },
    );
    stVfx.trigger(
      makeEvent({ id: 'p2_st_2', kind: 'weakness_add', targetId: 'f0', value: 1, label: '印+1' }),
      { targetPos: pos },
    );
    stVfx.update(0.06); // ageMs = 60ms (within 90ms same-beat window)
    const calloutsBefore = (stVfx as unknown as { callouts: Array<{ ageMs: number; x: number; y: number; font?: string }> }).callouts;
    expect(calloutsBefore).toHaveLength(1);
    const ageBefore = calloutsBefore[0]!.ageMs;
    const xBefore = calloutsBefore[0]!.x;
    const yBefore = calloutsBefore[0]!.y;
    expect(typeof calloutsBefore[0]!.font).toBe('string');
    expect(calloutsBefore[0]!.font).toContain('12px');

    // 3rd distinct status token ignored -> must NOT refresh ageMs or move x/y
    stVfx.trigger(
      makeEvent({ id: 'p2_st_3', kind: 'weakness_add', targetId: 'f0', value: 1, label: '蚀+1' }),
      { targetPos: pos },
    );
    expect(calloutsBefore[0]!.ageMs).toBeCloseTo(ageBefore, 4);
    expect(calloutsBefore[0]!.x).toBe(xBefore);
    expect(calloutsBefore[0]!.y).toBe(yBefore);

    // 3. allyBack[1] (256, 318) crown guard covers upper sprite crown y: 270..366 (x: 218..298)
    const ab1Vfx = new BattleVfxDirector({ calloutClarity: true, reducedMotion: true });
    ab1Vfx.trigger(
      makeEvent({ id: 'p2_ab1', kind: 'hit', targetId: 'a2', value: 24, effectiveness: 'neutral' }),
      { targetPos: { x: 256, y: 318 } },
    );
    ab1Vfx.update(0.05);
    const ab1Rec = createOverlayRecorder();
    ab1Vfx.draw(ab1Rec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    assertCleanOverlayFrame(ab1Rec);
    expect(ab1Rec.fillTexts).toHaveLength(1);
    const ab1 = ab1Rec.fillTexts[0]!;
    const halfW = 28;
    const halfH = 16;
    const hitsCrown =
      ab1.originX + halfW > 218 &&
      ab1.originX - halfW < 298 &&
      ab1.originY + halfH > 270 &&
      ab1.originY - halfH < 366;
    expect(hitsCrown, `allyBack[1] callout at (${ab1.originX}, ${ab1.originY}) overlapped crown y:270..366`).toBe(false);

    // 4. reducedStimulus keeps calm yOffset === 0 across callout lifetime (zero -48px vertical hop)
    const rsVfx = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true, calloutClarity: true });
    rsVfx.trigger(
      makeEvent({ id: 'p2_rs_y', kind: 'crit', targetId: 'f0', value: 88, effectiveness: 'advantage' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'fire' },
    );
    rsVfx.update(0.05);
    const rsEarly = createOverlayRecorder();
    rsVfx.draw(rsEarly.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    rsVfx.update(0.15);
    const rsMid = createOverlayRecorder();
    rsVfx.draw(rsMid.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(rsEarly.fillTexts).toHaveLength(1);
    expect(rsMid.fillTexts).toHaveLength(1);
    expect(rsMid.fillTexts[0]!.originY).toBeCloseTo(rsEarly.fillTexts[0]!.originY, 4);
    expect(rsMid.fillTexts[0]!.scaleX).toBe(1);
  });
});
