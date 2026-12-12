import { describe, expect, it } from 'vitest';
import { BATTLE_STAGE_SLOTS, VIEWPORT, type Point2D } from '../src/render/coords';
import { PALETTE, hexToRgb, type ElementId } from '../src/render/palette';
import {
  BattleVfxDirector,
  VFX_TIMING_MS,
  type BattleVfxDirectorOptions,
  type VfxTriggerContext,
} from '../src/render/vfx';
import type { BattleEventKind, BattleEventView } from '../src/ui/viewModel';

interface RecordedTextDraw {
  readonly op: 'fillText' | 'strokeText';
  readonly text: string;
  readonly originX: number;
  readonly originY: number;
  readonly scaleX: number;
  readonly scaleY: number;
  readonly fontSize: number;
  readonly fillStyle: string;
  readonly strokeStyle: string;
  readonly globalAlpha: number;
}

interface RecordedPaint {
  readonly op: 'fill' | 'stroke' | 'fillRect' | 'strokeRect';
  readonly style: string;
  readonly effectiveAlpha: number;
  readonly worldX: number;
  readonly worldY: number;
}

interface RecordedArc {
  readonly worldX: number;
  readonly worldY: number;
  readonly worldRadius: number;
}

interface RecordedSegment {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

interface CanvasRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly fillTexts: RecordedTextDraw[];
  readonly paints: RecordedPaint[];
  readonly arcs: RecordedArc[];
  readonly segments: RecordedSegment[];
  readonly nonFiniteCalls: string[];
  readonly domainViolations: string[];
  readonly saveDepth: () => number;
  readonly minSaveDepth: () => number;
}

interface InternalStageEffect {
  readonly kind: string;
  ageMs: number;
  readonly durationMs: number;
  readonly targetId: string | null;
  readonly isCrit?: boolean;
  readonly element?: ElementId | null;
  readonly suppressCoreFlare?: boolean;
  readonly multiHitIndex?: number;
}

interface DirectorInternals {
  readonly stageEffects: InternalStageEffect[];
  readonly unitMotions: Array<{
    readonly unitId: string;
    readonly kind: string;
    readonly ageMs: number;
    readonly delayMs: number;
    readonly durationMs: number;
  }>;
  readonly hitFlashes: Array<{
    readonly unitId: string;
    readonly ageMs: number;
    readonly durationMs: number;
    readonly rawDelayMs?: number;
    readonly syncDelayWithHitstop?: boolean;
  }>;
  readonly shakes: Array<{ readonly ageMs: number; readonly durationMs: number; readonly amplitude: number }>;
  readonly pendingHitstops: Array<{ readonly delayRemainingMs: number; readonly durationMs: number }>;
  readonly particles: Array<{ readonly active: boolean; readonly ageMs: number; readonly color: string }>;
}

function getInternals(dir: BattleVfxDirector): DirectorInternals {
  return dir as unknown as DirectorInternals;
}

function makeEvent(
  overrides: Partial<BattleEventView> & { readonly id: string; readonly kind: BattleEventKind },
): BattleEventView {
  return {
    sourceId: 'ally_1',
    targetId: 'foe_1',
    value: 20,
    effectiveness: 'neutral',
    label: '',
    ...overrides,
  };
}

function parseFontPx(font: string): number {
  const m = /(\d+(?:\.\d+)?)px/.exec(font);
  return m?.[1] !== undefined ? Number.parseFloat(m[1]) : 0;
}

function parseColorAlpha(style: string): number {
  const m = /rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*([0-9.]+)\s*\)/i.exec(style);
  return m?.[1] !== undefined ? Number.parseFloat(m[1]) : 1;
}

function matchesHexRgb(style: string, hex: string): boolean {
  const clean = style.trim().toLowerCase().replace(/\s+/g, '');
  if (clean === hex.trim().toLowerCase()) {
    return true;
  }
  const { r, g, b } = hexToRgb(hex);
  const m = /^rgba?\((\d+),(\d+),(\d+)/.exec(clean);
  return m !== null && Number(m[1]) === r && Number(m[2]) === g && Number(m[3]) === b;
}

function isForbiddenPureBlackOrWhite(style: string): boolean {
  const clean = style.trim().toLowerCase().replace(/\s+/g, '');
  if (
    clean === '#fff' ||
    clean === '#ffffff' ||
    clean === 'white' ||
    clean === '#000' ||
    clean === '#000000' ||
    clean === 'black'
  ) {
    return true;
  }
  return matchesHexRgb(style, '#FFFFFF') || matchesHexRgb(style, '#000000');
}

function isWarmIvory(style: string): boolean {
  const clean = style.trim().toLowerCase().replace(/\s+/g, '');
  return clean === '#fff6df' || matchesHexRgb(style, '#FFF6DF');
}

function createRecorder(): CanvasRecorder {
  let fillStyle: string = PALETTE.inkDeep;
  let strokeStyle: string = PALETTE.inkDeep;
  let font = '400 12px sans-serif';
  let globalAlpha = 1;
  let lineWidth = 1;
  let lineCap = 'butt';
  let lineJoin = 'miter';
  let miterLimit = 10;
  let mat = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

  const stack: Array<{
    fillStyle: string;
    strokeStyle: string;
    font: string;
    globalAlpha: number;
    lineWidth: number;
    lineCap: string;
    lineJoin: string;
    miterLimit: number;
    mat: typeof mat;
  }> = [];

  let depth = 0;
  let minDepth = 0;
  let penX = 0;
  let penY = 0;
  let subStartX = 0;
  let subStartY = 0;
  let hasPen = false;

  const fillTexts: RecordedTextDraw[] = [];
  const paints: RecordedPaint[] = [];
  const arcs: RecordedArc[] = [];
  const segments: RecordedSegment[] = [];
  const nonFiniteCalls: string[] = [];
  const domainViolations: string[] = [];

  const toWorld = (x: number, y: number): Point2D => ({
    x: mat.a * x + mat.c * y + mat.e,
    y: mat.b * x + mat.d * y + mat.f,
  });

  const checkFinite = (label: string, vals: readonly number[]): void => {
    for (let i = 0; i < vals.length; i += 1) {
      const v = vals[i];
      if (v === undefined || !Number.isFinite(v)) {
        nonFiniteCalls.push(`${label}[${i}]=${String(v)}`);
      }
    }
  };

  const ctx = {
    get fillStyle(): string {
      return fillStyle;
    },
    set fillStyle(v: string) {
      fillStyle = String(v);
    },
    get strokeStyle(): string {
      return strokeStyle;
    },
    set strokeStyle(v: string) {
      strokeStyle = String(v);
    },
    get font(): string {
      return font;
    },
    set font(v: string) {
      font = String(v);
    },
    get globalAlpha(): number {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      checkFinite('globalAlpha', [v]);
      if (v < 0 || v > 1) domainViolations.push(`globalAlpha:${v}`);
      globalAlpha = v;
    },
    get lineWidth(): number {
      return lineWidth;
    },
    set lineWidth(v: number) {
      checkFinite('lineWidth', [v]);
      if (v <= 0) domainViolations.push(`lineWidth:${v}`);
      lineWidth = v;
    },
    get lineCap(): string {
      return lineCap;
    },
    set lineCap(v: string) {
      lineCap = v;
    },
    get lineJoin(): string {
      return lineJoin;
    },
    set lineJoin(v: string) {
      lineJoin = v;
    },
    get miterLimit(): number {
      return miterLimit;
    },
    set miterLimit(v: number) {
      checkFinite('miterLimit', [v]);
      miterLimit = v;
    },
    textAlign: 'center',
    textBaseline: 'middle',
    globalCompositeOperation: 'source-over',
    save(): void {
      depth += 1;
      stack.push({
        fillStyle,
        strokeStyle,
        font,
        globalAlpha,
        lineWidth,
        lineCap,
        lineJoin,
        miterLimit,
        mat: { ...mat },
      });
    },
    restore(): void {
      depth -= 1;
      if (depth < minDepth) minDepth = depth;
      const top = stack.pop();
      if (top !== undefined) {
        fillStyle = top.fillStyle;
        strokeStyle = top.strokeStyle;
        font = top.font;
        globalAlpha = top.globalAlpha;
        lineWidth = top.lineWidth;
        lineCap = top.lineCap;
        lineJoin = top.lineJoin;
        miterLimit = top.miterLimit;
        mat = top.mat;
      }
    },
    translate(x: number, y: number): void {
      checkFinite('translate', [x, y]);
      mat = {
        ...mat,
        e: mat.a * x + mat.c * y + mat.e,
        f: mat.b * x + mat.d * y + mat.f,
      };
    },
    scale(sx: number, sy: number): void {
      checkFinite('scale', [sx, sy]);
      mat = {
        a: mat.a * sx,
        b: mat.b * sx,
        c: mat.c * sy,
        d: mat.d * sy,
        e: mat.e,
        f: mat.f,
      };
    },
    rotate(rad: number): void {
      checkFinite('rotate', [rad]);
      const c = Math.cos(rad);
      const s = Math.sin(rad);
      mat = {
        a: mat.a * c + mat.c * s,
        b: mat.b * c + mat.d * s,
        c: mat.c * c - mat.a * s,
        d: mat.d * c - mat.b * s,
        e: mat.e,
        f: mat.f,
      };
    },
    beginPath(): void {
      hasPen = false;
    },
    closePath(): void {
      if (hasPen && (penX !== subStartX || penY !== subStartY)) {
        segments.push({ x0: penX, y0: penY, x1: subStartX, y1: subStartY });
        penX = subStartX;
        penY = subStartY;
      }
    },
    moveTo(x: number, y: number): void {
      checkFinite('moveTo', [x, y]);
      const w = toWorld(x, y);
      penX = w.x;
      penY = w.y;
      subStartX = w.x;
      subStartY = w.y;
      hasPen = true;
    },
    lineTo(x: number, y: number): void {
      checkFinite('lineTo', [x, y]);
      const w = toWorld(x, y);
      if (hasPen) {
        segments.push({ x0: penX, y0: penY, x1: w.x, y1: w.y });
      }
      penX = w.x;
      penY = w.y;
      hasPen = true;
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
      const w = toWorld(x, y);
      penX = w.x;
      penY = w.y;
      hasPen = true;
    },
    bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number): void {
      checkFinite('bezierCurveTo', [cp1x, cp1y, cp2x, cp2y, x, y]);
      const w = toWorld(x, y);
      penX = w.x;
      penY = w.y;
      hasPen = true;
    },
    arc(x: number, y: number, r: number, sa: number, ea: number): void {
      checkFinite('arc', [x, y, r, sa, ea]);
      if (r < 0) domainViolations.push(`arc:${r}`);
      const c = toWorld(x, y);
      const sx = Math.hypot(mat.a, mat.b);
      arcs.push({ worldX: c.x, worldY: c.y, worldRadius: r * sx });
    },
    ellipse(x: number, y: number, rx: number, ry: number, rot: number, sa: number, ea: number): void {
      checkFinite('ellipse', [x, y, rx, ry, rot, sa, ea]);
      if (rx < 0 || ry < 0) domainViolations.push(`ellipse:${rx},${ry}`);
    },
    rect(x: number, y: number, w: number, h: number): void {
      checkFinite('rect', [x, y, w, h]);
    },
    clip(): void {},
    fill(): void {
      paints.push({
        op: 'fill',
        style: fillStyle,
        effectiveAlpha: globalAlpha * parseColorAlpha(fillStyle),
        worldX: mat.e,
        worldY: mat.f,
      });
    },
    stroke(): void {
      paints.push({
        op: 'stroke',
        style: strokeStyle,
        effectiveAlpha: globalAlpha * parseColorAlpha(strokeStyle),
        worldX: mat.e,
        worldY: mat.f,
      });
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      checkFinite('fillRect', [x, y, w, h]);
      const wPt = toWorld(x, y);
      paints.push({
        op: 'fillRect',
        style: fillStyle,
        effectiveAlpha: globalAlpha * parseColorAlpha(fillStyle),
        worldX: wPt.x,
        worldY: wPt.y,
      });
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      checkFinite('strokeRect', [x, y, w, h]);
      const wPt = toWorld(x, y);
      paints.push({
        op: 'strokeRect',
        style: strokeStyle,
        effectiveAlpha: globalAlpha * parseColorAlpha(strokeStyle),
        worldX: wPt.x,
        worldY: wPt.y,
      });
    },
    setLineDash(segs: readonly number[]): void {
      checkFinite('setLineDash', segs);
    },
    measureText(text: string): { readonly width: number } {
      const fs = Math.max(VIEWPORT.minFontPx, parseFontPx(font));
      return { width: text.length * fs * 0.65 };
    },
    strokeText(_text: string, x: number, y: number): void {
      checkFinite('strokeText', [x, y]);
    },
    fillText(text: string, x: number, y: number): void {
      checkFinite('fillText', [x, y]);
      fillTexts.push({
        op: 'fillText',
        text,
        originX: mat.e,
        originY: mat.f,
        scaleX: Math.hypot(mat.a, mat.b),
        scaleY: Math.hypot(mat.c, mat.d),
        fontSize: parseFontPx(font),
        fillStyle,
        strokeStyle,
        globalAlpha,
      });
    },
    createLinearGradient(x0: number, y0: number, x1: number, y1: number) {
      checkFinite('linearGrad', [x0, y0, x1, y1]);
      return {
        addColorStop(offset: number, color: string): void {
          checkFinite('addColorStop', [offset]);
          if (isForbiddenPureBlackOrWhite(color)) {
            domainViolations.push(`forbiddenGradColor:${color}`);
          }
        },
      };
    },
    createRadialGradient(x0: number, y0: number, r0: number, x1: number, y1: number, r1: number) {
      checkFinite('radialGrad', [x0, y0, r0, x1, y1, r1]);
      return {
        addColorStop(offset: number, color: string): void {
          checkFinite('addColorStop', [offset]);
          if (isForbiddenPureBlackOrWhite(color)) {
            domainViolations.push(`forbiddenGradColor:${color}`);
          }
        },
      };
    },
  } as unknown as CanvasRenderingContext2D;

  return {
    ctx,
    fillTexts,
    paints,
    arcs,
    segments,
    nonFiniteCalls,
    domainViolations,
    saveDepth: () => depth,
    minSaveDepth: () => minDepth,
  };
}

function assertCleanCanvas(rec: CanvasRecorder, label: string): void {
  expect(rec.saveDepth(), `${label}: balanced save/restore`).toBe(0);
  expect(rec.minSaveDepth(), `${label}: save stack never underflows`).toBe(0);
  expect(rec.nonFiniteCalls, `${label}: zero non-finite Canvas2D args`).toEqual([]);
  expect(rec.domainViolations, `${label}: zero domain violations`).toEqual([]);
  for (const p of rec.paints) {
    expect(
      isForbiddenPureBlackOrWhite(p.style),
      `${label}: forbidden pure #FFFFFF/#000000 paint (${p.style})`,
    ).toBe(false);
  }
  for (const t of rec.fillTexts) {
    expect(t.fontSize, `${label}: font >= 12px`).toBeGreaterThanOrEqual(VIEWPORT.minFontPx);
    expect(
      isForbiddenPureBlackOrWhite(t.fillStyle),
      `${label}: forbidden pure #FFFFFF/#000000 text (${t.fillStyle})`,
    ).toBe(false);
  }
}

describe('Phase 1 Slice 1A — Deliverable 1: Multi-Hit Callouts & Cyan Echo Style Protection', () => {
  it('pops 3-hit 45ms staggered damage callouts independently at 0/45/90ms under calloutClarity without swallowing into a single sum at t=0ms', () => {
    const dir = new BattleVfxDirector({ calloutClarity: true });
    const hits = [
      { delayMs: 0, value: 18 },
      { delayMs: 45, value: 21 },
      { delayMs: 90, value: 24 },
    ] as const;

    for (let i = 0; i < hits.length; i += 1) {
      const h = hits[i]!;
      dir.trigger(
        makeEvent({
          id: `m1_mh_${i}`,
          kind: 'hit',
          sourceId: 'ally_1',
          targetId: 'foe_1',
          value: h.value,
          effectiveness: 'neutral',
        }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'water',
          skillTier: 'light',
          delayMs: h.delayMs,
          multiHitIndex: i,
          multiHitTotal: 3,
        },
      );
    }

    // t=0ms: ONLY Hit #0 ('18') is visible — Hits #1 & #2 MUST NOT be prematurely merged at t=0ms!
    const rec0 = createRecorder();
    dir.draw(rec0.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    assertCleanCanvas(rec0, '3-hit t=0ms');
    expect(rec0.fillTexts.map((f) => f.text)).toEqual(['18']);

    // t=50ms: Hit #0 ('18') & Hit #1 ('21') are both visible independently
    dir.update(0.05);
    const rec50 = createRecorder();
    dir.draw(rec50.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    assertCleanCanvas(rec50, '3-hit t=50ms');
    expect(rec50.fillTexts.map((f) => f.text).sort()).toEqual(['18', '21']);

    // t=95ms: All 3 segments ('18', '21', '24') visible and spatially separated (no pixel overlap)
    dir.update(0.045);
    const rec95 = createRecorder();
    dir.draw(rec95.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    assertCleanCanvas(rec95, '3-hit t=95ms');
    expect(rec95.fillTexts.map((f) => f.text).sort()).toEqual(['18', '21', '24']);
    for (let i = 0; i < rec95.fillTexts.length; i += 1) {
      for (let j = i + 1; j < rec95.fillTexts.length; j += 1) {
        const a = rec95.fillTexts[i]!;
        const b = rec95.fillTexts[j]!;
        const separated = Math.abs(a.originX - b.originX) >= 36 || Math.abs(a.originY - b.originY) >= 18;
        expect(
          separated,
          `Multi-hit callouts "${a.text}" and "${b.text}" overlapped at (${a.originX},${a.originY}) vs (${b.originX},${b.originY})`,
        ).toBe(true);
      }
    }

    // Regression guard: non-multi-hit same-beat hits still consolidate cleanly
    const sameBeatDir = new BattleVfxDirector({ calloutClarity: true });
    sameBeatDir.trigger(
      makeEvent({ id: 'm1_sb_1', kind: 'hit', targetId: 'foe_1', value: 10, effectiveness: 'neutral' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    sameBeatDir.trigger(
      makeEvent({ id: 'm1_sb_2', kind: 'hit', targetId: 'foe_1', value: 12, effectiveness: 'neutral' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    const sbRec = createRecorder();
    sameBeatDir.draw(sbRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(sbRec.fillTexts.map((f) => f.text)).toEqual(['22']);
  });

  it('protects cyan 回声 callout color & label under preserveEchoCallout: true (both hit+echo and echo+crit), keeps legacy default merge, and protects staggered/multi-hit echo by default', () => {
    // 1. preserveEchoCallout: true protects cyan '回声 11' even at exact delayMs = 0 alongside advantage hit
    const opts: BattleVfxDirectorOptions = { calloutClarity: true, preserveEchoCallout: true };
    const hitThenEcho = new BattleVfxDirector(opts);
    hitThenEcho.trigger(
      makeEvent({ id: 'm1_pe_hit', kind: 'hit', targetId: 'foe_1', value: 14, effectiveness: 'advantage' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'water' },
    );
    hitThenEcho.trigger(
      makeEvent({ id: 'm1_pe_echo', kind: 'echo_discharge', targetId: 'foe_1', value: 11, label: '回声 11' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    hitThenEcho.update(0.04);
    const hteRec = createRecorder();
    hitThenEcho.draw(hteRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    assertCleanCanvas(hteRec, 'preserveEchoCallout hit+echo');
    expect(hteRec.fillTexts.map((f) => f.text).sort()).toEqual(['14 克▲', '回声 11']);
    const echoDraw = hteRec.fillTexts.find((f) => f.text === '回声 11')!;
    expect(echoDraw.fillStyle).toBe(PALETTE.elMetal);

    // 2. preserveEchoCallout: true also protects cyan '回声 19' when echo fires before crit
    const echoThenCrit = new BattleVfxDirector(opts);
    echoThenCrit.trigger(
      makeEvent({ id: 'm1_pe_rev_echo', kind: 'echo_discharge', targetId: 'foe_1', value: 19, label: '回声 19' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    echoThenCrit.trigger(
      makeEvent({ id: 'm1_pe_rev_crit', kind: 'crit', targetId: 'foe_1', value: 28, effectiveness: 'advantage' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'fire' },
    );
    echoThenCrit.update(0.04);
    const etcRec = createRecorder();
    echoThenCrit.draw(etcRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    assertCleanCanvas(etcRec, 'preserveEchoCallout echo+crit');
    expect(etcRec.fillTexts.map((f) => f.text).sort()).toEqual(['28 暴击 克▲', '回声 19']);
    expect(etcRec.fillTexts.find((f) => f.text === '回声 19')!.fillStyle).toBe(PALETTE.elMetal);

    // 3. Same-target echo + echo still consolidates cleanly in cyan under preserveEchoCallout: true
    const echoPlusEcho = new BattleVfxDirector(opts);
    echoPlusEcho.trigger(
      makeEvent({ id: 'm1_pe_ee1', kind: 'echo_discharge', targetId: 'foe_1', value: 9, label: '回声 9' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    echoPlusEcho.trigger(
      makeEvent({ id: 'm1_pe_ee2', kind: 'echo_discharge', targetId: 'foe_1', value: 7, label: '回声 7' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    echoPlusEcho.update(0.04);
    const eeRec = createRecorder();
    echoPlusEcho.draw(eeRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(eeRec.fillTexts.map((f) => f.text)).toEqual(['回声 16']);
    expect(eeRec.fillTexts[0]!.fillStyle).toBe(PALETTE.elMetal);

    // 4. Default (preserveEchoCallout omitted / false): preserves legacy delayMs=0 merge contract
    const legacyDefault = new BattleVfxDirector({ calloutClarity: true });
    legacyDefault.trigger(
      makeEvent({ id: 'm1_leg_hit', kind: 'hit', targetId: 'foe_1', value: 14, effectiveness: 'advantage' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'water' },
    );
    legacyDefault.trigger(
      makeEvent({ id: 'm1_leg_echo', kind: 'echo_discharge', targetId: 'foe_1', value: 11, label: '回声 11' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    legacyDefault.update(0.04);
    const legRec = createRecorder();
    legacyDefault.draw(legRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(legRec.fillTexts.map((f) => f.text)).toEqual(['25 克▲']);

    // 5. Even with default preserveEchoCallout: false, staggered (>=35ms) or multi-hit echo keeps cyan style!
    const staggeredEcho = new BattleVfxDirector({ calloutClarity: true });
    staggeredEcho.trigger(
      makeEvent({ id: 'm1_stag_hit', kind: 'hit', targetId: 'foe_1', value: 14, effectiveness: 'neutral' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 0 },
    );
    staggeredEcho.trigger(
      makeEvent({ id: 'm1_stag_echo', kind: 'echo_discharge', targetId: 'foe_1', value: 11, label: '回声 11' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 45 },
    );
    staggeredEcho.update(0.05);
    const stagRec = createRecorder();
    staggeredEcho.draw(stagRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(stagRec.fillTexts.map((f) => f.text).sort()).toEqual(['14', '回声 11']);
    expect(stagRec.fillTexts.find((f) => f.text === '回声 11')!.fillStyle).toBe(PALETTE.elMetal);

    const multiHitEcho = new BattleVfxDirector({ calloutClarity: true });
    multiHitEcho.trigger(
      makeEvent({ id: 'm1_mhe_0', kind: 'hit', targetId: 'foe_1', value: 12, effectiveness: 'neutral' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 0, multiHitIndex: 0, multiHitTotal: 2 },
    );
    multiHitEcho.trigger(
      makeEvent({ id: 'm1_mhe_echo', kind: 'echo_discharge', targetId: 'foe_1', value: 9, label: '回声 9' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 0 },
    );
    multiHitEcho.update(0.04);
    const mheRec = createRecorder();
    multiHitEcho.draw(mheRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(mheRec.fillTexts.map((f) => f.text).sort()).toEqual(['12', '回声 9']);
    expect(mheRec.fillTexts.find((f) => f.text === '回声 9')!.fillStyle).toBe(PALETTE.elMetal);
  });
});

describe('Phase 1 Slice 1A — Deliverable 2: Delayed Motion & defeat_fade Hitstop simDtMs Sync', () => {
  it('syncs same-beat defeat_fade (delayMs=35), defeat_ring, and ash particles to simDtMs during Beat 0 hitstop so they never steal countdown or burst mid-freeze', () => {
    const dir = new BattleVfxDirector();
    dir.trigger(
      makeEvent({ id: 'm1_lethal_crit', kind: 'crit', sourceId: 'ally_1', targetId: 'foe_1', value: 88 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'fire', delayMs: 0 },
    );
    dir.triggerUnitDefeat('foe_1', BATTLE_STAGE_SLOTS.foeFront, 35, { element: 'fire' });
    expect(dir.getHitstopRemainingMs()).toBe(VFX_TIMING_MS.hitstopCrit); // 75ms

    // t=50ms (inside 75ms hitstop, past raw 35ms real time):
    // defeat_fade delay MUST NOT have counted down during hitstop; defeat_ring must still have ageMs === -35!
    dir.update(0.05);
    expect(dir.getHitstopRemainingMs()).toBeCloseTo(25, 4);
    const internals = getInternals(dir);
    const defeatMotion = internals.unitMotions.find((m) => m.kind === 'defeat_fade')!;
    const defeatRing = internals.stageEffects.find((e) => e.kind === 'defeat_ring')!;
    const defeatParticles = internals.particles.filter((p) => p.active && p.ageMs < 0);
    expect(defeatMotion.ageMs).toBeCloseTo(0, 4);
    expect(defeatRing.ageMs).toBeCloseTo(-35, 4);
    expect(defeatParticles.length).toBeGreaterThanOrEqual(10);
    for (const p of defeatParticles) {
      expect(p.ageMs).toBeCloseTo(-35, 4);
    }

    // t=85ms (10ms AFTER 75ms hitstop ended — still 25ms left on the 35ms post-hitstop defeat delay!):
    // target MUST NOT have started fading/collapsing yet!
    dir.update(0.035);
    expect(dir.getHitstopRemainingMs()).toBe(0);
    expect(defeatMotion.ageMs).toBeCloseTo(10, 4);
    expect(defeatRing.ageMs).toBeCloseTo(-25, 4);
    const tf85 = dir.getUnitTransform('foe_1');
    expect(tf85.isFainting).toBe(true);
    expect(tf85.offsetY).toBeCloseTo(0, 4);
    expect(tf85.alpha).toBeCloseTo(1, 4);

    // t=125ms (75ms hitstop + 35ms delay + 15ms active collapse): defeat_fade & defeat_ring now active!
    dir.update(0.04);
    expect(defeatMotion.ageMs).toBeCloseTo(50, 4);
    expect(defeatRing.ageMs).toBeCloseTo(15, 4);
    expect(dir.getUnitTransform('foe_1').offsetY).toBeGreaterThan(0);
  });

  it('prevents delayed multi-hit Hit #1 (45ms) & Hit #2 (90ms) motions, effects, and pending hitstop from colliding into Hit #0 during Hit #0 hitstop while keeping Beat 1 (200ms) on schedule', () => {
    const dir = new BattleVfxDirector();
    // Hit #0: crit (75ms hitstop) at 0ms
    dir.trigger(
      makeEvent({ id: 'm1_sync_h0', kind: 'crit', sourceId: 'ally_1', targetId: 'foe_1', value: 42 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'metal',
        skillTier: 'heavy',
        delayMs: 0,
        multiHitIndex: 0,
        multiHitTotal: 3,
      },
    );
    // Hit #1: crit (75ms pending hitstop) at 45ms
    dir.trigger(
      makeEvent({ id: 'm1_sync_h1', kind: 'crit', sourceId: 'ally_1', targetId: 'foe_1', value: 38 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'metal',
        skillTier: 'heavy',
        delayMs: 45,
        multiHitIndex: 1,
        multiHitTotal: 3,
      },
    );
    // Hit #2: hit at 90ms
    dir.trigger(
      makeEvent({ id: 'm1_sync_h2', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 24 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'metal',
        skillTier: 'heavy',
        delayMs: 90,
        multiHitIndex: 2,
        multiHitTotal: 3,
      },
    );
    // Separate Beat 1 enemy counter-attack at 200ms (must bypass Beat 0 hitstop!)
    dir.trigger(
      makeEvent({ id: 'm1_sync_b1', kind: 'hit', sourceId: 'foe_2', targetId: 'ally_2', value: 16 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
        targetPos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        element: 'earth',
        delayMs: 200,
      },
    );

    const foeRecoilAt0 = dir.getUnitTransform('foe_1').offsetX;
    const internals = getInternals(dir);

    // At t=55ms (inside Hit #0's 75ms hitstop, past raw 45ms):
    // - Hit #1 MUST NOT stack recoil on top of Hit #0's frozen recoil!
    // - Hit #1's pending hitstop MUST NOT have prematurely fired at t=45ms!
    // - Hit #1 & Hit #2 strike_arcs stay frozen at -45ms and -90ms!
    dir.update(0.055);
    expect(dir.getHitstopRemainingMs()).toBeCloseTo(20, 4);
    expect(dir.getUnitTransform('foe_1').offsetX).toBeCloseTo(foeRecoilAt0, 5);
    const strike1 = internals.stageEffects.find((e) => e.kind === 'strike_arc' && e.multiHitIndex === 1)!;
    const strike2 = internals.stageEffects.find((e) => e.kind === 'strike_arc' && e.multiHitIndex === 2)!;
    expect(strike1.ageMs).toBeCloseTo(-45, 4);
    expect(strike2.ageMs).toBeCloseTo(-90, 4);
    expect(internals.pendingHitstops.length).toBe(2); // Hit #1 crit + Beat 1 hit still queued

    // Finish Hit #0 hitstop (+20ms -> t=75ms) + advance 45ms sim time (+45ms -> t=120ms):
    // Hit #1 now lands cleanly AND triggers its own 75ms crit hitstop right at t=120ms!
    dir.update(0.065);
    expect(strike1.ageMs).toBeCloseTo(0, 4);
    expect(strike2.ageMs).toBeCloseTo(-45, 4);
    expect(dir.getHitstopRemainingMs()).toBeCloseTo(VFX_TIMING_MS.hitstopCrit, 4);

    // Regression guard: Beat 1 (delayMs=200) lands identically at t=200ms under BOTH single-step update(0.2)
    // and 10ms sub-frame stepping (20 x update(0.01)) even with Hit #0 (0ms crit) + Hit #1 (45ms crit) active!
    const setupCrossBeatCombo = (): BattleVfxDirector => {
      const d = new BattleVfxDirector();
      d.trigger(
        makeEvent({ id: 'm1_b0_crit', kind: 'crit', sourceId: 'ally_1', targetId: 'foe_1', value: 60 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'metal',
          skillTier: 'heavy',
          delayMs: 0,
          multiHitIndex: 0,
          multiHitTotal: 2,
        },
      );
      d.trigger(
        makeEvent({ id: 'm1_b0_crit2', kind: 'crit', sourceId: 'ally_1', targetId: 'foe_1', value: 48 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'metal',
          skillTier: 'heavy',
          delayMs: 45,
          multiHitIndex: 1,
          multiHitTotal: 2,
        },
      );
      d.trigger(
        makeEvent({ id: 'm1_b1_hit', kind: 'hit', sourceId: 'foe_2', targetId: 'ally_2', value: 18 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
          targetPos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
          element: 'earth',
          delayMs: 200,
        },
      );
      return d;
    };

    const singleStepDir = setupCrossBeatCombo();
    singleStepDir.update(0.2);

    const subFrameDir = setupCrossBeatCombo();
    for (let step = 0; step < 20; step += 1) {
      subFrameDir.update(0.01);
    }

    expect(singleStepDir.getHitstopRemainingMs()).toBeCloseTo(VFX_TIMING_MS.hitstopLight, 4);
    expect(subFrameDir.getHitstopRemainingMs()).toBeCloseTo(VFX_TIMING_MS.hitstopLight, 4);
    const singleTf = singleStepDir.getUnitTransform('ally_2');
    const subTf = subFrameDir.getUnitTransform('ally_2');
    expect(Math.hypot(singleTf.offsetX, singleTf.offsetY)).toBeGreaterThan(0);
    expect(Math.hypot(subTf.offsetX, subTf.offsetY)).toBeGreaterThan(0);
    expect(subTf.offsetX).toBeCloseTo(singleTf.offsetX, 4);
    expect(subTf.offsetY).toBeCloseTo(singleTf.offsetY, 4);

    const singleB1Strike = getInternals(singleStepDir).stageEffects.find(
      (e) => e.kind === 'strike_arc' && e.targetId === 'ally_2',
    )!;
    const subB1Strike = getInternals(subFrameDir).stageEffects.find(
      (e) => e.kind === 'strike_arc' && e.targetId === 'ally_2',
    )!;
    expect(singleB1Strike.ageMs).toBeGreaterThanOrEqual(0);
    expect(subB1Strike.ageMs).toBeGreaterThanOrEqual(0);
    expect(subB1Strike.ageMs).toBeCloseTo(singleB1Strike.ageMs, 4);
  });
});

describe('Phase 1 Slice 1A — Deliverable 3: Boss Charge Interrupt API & Tactical Highlight (破绽▲ / 引爆▲)', () => {
  it('triggers boss stagger recoil, amber/warm-ivory interrupt shock ring, hitstopBreak, and <3Hz/reducedMotion/reducedStimulus safeguards via triggerBossChargeInterrupt()', () => {
    // 1. Full mode
    const fullDir = new BattleVfxDirector();
    fullDir.triggerBossChargeInterrupt('boss_1', BATTLE_STAGE_SLOTS.foeFront, 0, {
      element: 'fire',
      selfDamage: 24,
      seed: 1024,
    });

    expect(fullDir.getHitstopRemainingMs()).toBe(VFX_TIMING_MS.hitstopBreak);
    expect(fullDir.getUnitTransform('boss_1').offsetX).toBeGreaterThan(10);
    expect(fullDir.getUnitTransform('boss_1').hitFlash).toBeGreaterThan(0);
    expect(Math.hypot(fullDir.getCameraOffset().x, fullDir.getCameraOffset().y)).toBeGreaterThan(0.5);
    expect(fullDir.getActiveParticleCount()).toBeGreaterThanOrEqual(10);

    const fullInternals = getInternals(fullDir);
    const ring = fullInternals.stageEffects.find((e) => e.kind === 'boss_interrupt_ring');
    expect(ring).toBeDefined();
    expect(ring!.suppressCoreFlare).toBe(false);

    // Draw across active lifetime with zero #FFFFFF/#000000 and clean expiry
    const recFull = createRecorder();
    fullDir.draw(recFull.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(recFull, 'boss_interrupt full t=0');
    expect(recFull.arcs.length).toBeGreaterThanOrEqual(1);
    expect(recFull.paints.some((p) => matchesHexRgb(p.style, PALETTE.amberBright))).toBe(true);

    // 2. <3Hz refractory guard: second interrupt within 120ms (< 334ms) MUST suppress ivory flare & impact_flash
    fullDir.update(0.12);
    const flashesBefore = fullInternals.stageEffects.filter((e) => e.kind === 'impact_flash').length;
    fullDir.triggerBossChargeInterrupt('boss_1', BATTLE_STAGE_SLOTS.foeFront, 0, {
      element: 'fire',
      seed: 2048,
    });
    const ringsAfter = fullInternals.stageEffects.filter((e) => e.kind === 'boss_interrupt_ring');
    const latestRing = ringsAfter[ringsAfter.length - 1]!;
    expect(latestRing.suppressCoreFlare).toBe(true);
    expect(
      fullInternals.stageEffects.filter((e) => e.kind === 'impact_flash').length,
      '<3Hz governor must reject second impact_flash inside 334ms refractory',
    ).toBe(flashesBefore);

    // Clean expiry
    fullDir.update(1.0);
    expect(fullDir.getActiveEffectCount()).toBe(0);
    expect(fullDir.getActiveParticleCount()).toBe(0);
    expect(fullDir.getHitstopRemainingMs()).toBe(0);

    // 3. reducedMotion: 0 hitstop, 0 shake, 0 hitFlash, 0 particles, 0 #FFF6DF, statically frozen ring, calm positional recoil
    const rmDir = new BattleVfxDirector({ reducedMotion: true });
    rmDir.triggerBossChargeInterrupt('boss_1', BATTLE_STAGE_SLOTS.foeFront, 0, { element: 'earth' });
    expect(rmDir.getHitstopRemainingMs()).toBe(0);
    expect(rmDir.getCameraOffset()).toEqual({ x: 0, y: 0 });
    expect(rmDir.getUnitTransform('boss_1').hitFlash).toBe(0);
    expect(rmDir.getUnitTransform('boss_1').offsetX).toBeGreaterThan(0);
    expect(rmDir.getActiveParticleCount()).toBe(0);

    rmDir.update(0.06);
    const rmEarly = createRecorder();
    rmDir.draw(rmEarly.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(rmEarly, 'boss_interrupt rm early');
    for (const p of rmEarly.paints) {
      expect(isWarmIvory(p.style), 'reducedMotion must emit 0 #FFF6DF ivory flare').toBe(false);
    }

    rmDir.update(0.14);
    const rmLate = createRecorder();
    rmDir.draw(rmLate.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(rmLate, 'boss_interrupt rm late');
    expect(rmLate.arcs.map((a) => a.worldRadius.toFixed(2))).toEqual(
      rmEarly.arcs.map((a) => a.worldRadius.toFixed(2)),
    );

    // 4. reducedStimulus: 0 #FFF6DF ivory flare, statically frozen ring geometry with alpha fade
    const rsDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true, maxParticles: 0 });
    rsDir.triggerBossChargeInterrupt('boss_1', BATTLE_STAGE_SLOTS.foeFront, 0, { element: 'water' });
    rsDir.update(0.12); // past hitstop
    const rsEarly = createRecorder();
    rsDir.draw(rsEarly.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(rsEarly, 'boss_interrupt rs early');
    for (const p of rsEarly.paints) {
      expect(isWarmIvory(p.style), 'reducedStimulus must emit 0 #FFF6DF ivory flare').toBe(false);
    }
    rsDir.update(0.14);
    const rsLate = createRecorder();
    rsDir.draw(rsLate.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(rsLate, 'boss_interrupt rs late');
    expect(rsLate.arcs.map((a) => a.worldRadius.toFixed(2))).toEqual(
      rsEarly.arcs.map((a) => a.worldRadius.toFixed(2)),
    );

    // 5. [P1-2] Retroactive recordExternalFlash(0) MUST suppress queued delayed boss_interrupt_ring core flare & emit 0 #FFF6DF
    const extDir = new BattleVfxDirector();
    extDir.triggerBossChargeInterrupt('boss_1', BATTLE_STAGE_SLOTS.foeFront, 200, {
      element: 'fire',
      seed: 4096,
    });
    extDir.recordExternalFlash(0);
    extDir.update(0.2);
    const extRing = getInternals(extDir).stageEffects.find((e) => e.kind === 'boss_interrupt_ring');
    expect(extRing).toBeDefined();
    expect(extRing!.suppressCoreFlare).toBe(true);
    const extRec = createRecorder();
    extDir.draw(extRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(extRec, 'boss_interrupt retroactive recordExternalFlash');
    for (const p of extRec.paints) {
      expect(
        isWarmIvory(p.style),
        'retroactive recordExternalFlash(0) must suppress all #FFF6DF paints on queued boss_interrupt_ring',
      ).toBe(false);
    }

    // 6. [P2] Small intra-beat delay (20ms) queued during an active 75ms hitstop accounts for hitstopRemainingMs (effective 95ms)
    //    so boss_interrupt_ring never double-flashes #FFF6DF inside the (30ms, 334ms) refractory window!
    const syncFlashDir = new BattleVfxDirector();
    syncFlashDir.trigger(
      makeEvent({ id: 'm1_int_lead_crit', kind: 'crit', sourceId: 'ally_1', targetId: 'boss_1', value: 45 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'fire', delayMs: 0 },
    );
    const syncFlashesBefore = getInternals(syncFlashDir).stageEffects.filter(
      (e) => e.kind === 'impact_flash',
    ).length;
    syncFlashDir.triggerBossChargeInterrupt('boss_1', BATTLE_STAGE_SLOTS.foeFront, 20, {
      element: 'fire',
      seed: 8192,
    });
    const syncRing = getInternals(syncFlashDir).stageEffects.find(
      (e) => e.kind === 'boss_interrupt_ring',
    );
    expect(syncRing).toBeDefined();
    expect(
      syncRing!.suppressCoreFlare,
      '20ms synced interrupt during 75ms hitstop lands at 95ms (<334ms) and must suppress core flare',
    ).toBe(true);
    expect(
      getInternals(syncFlashDir).stageEffects.filter((e) => e.kind === 'impact_flash').length,
    ).toBe(syncFlashesBefore);
  });

  it('routes hit events with tacticalHighlight detonate/exploit to crit-grade impact & hitstop with 引爆▲ / 破绽▲ labels (never 暴击) without altering regular hit/crit', () => {
    const cases: ReadonlyArray<{
      readonly highlight: 'detonate' | 'exploit';
      readonly expectedTag: string;
      readonly value: number;
      readonly element: ElementId;
    }> = [
      { highlight: 'detonate', expectedTag: '引爆▲', value: 64, element: 'fire' },
      { highlight: 'exploit', expectedTag: '破绽▲', value: 52, element: 'metal' },
    ];

    for (const c of cases) {
      const dir = new BattleVfxDirector({ calloutClarity: true });
      const ctx: VfxTriggerContext = {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: c.element,
        skillTier: 'heavy',
        tacticalHighlight: c.highlight,
      };
      dir.trigger(
        makeEvent({
          id: `m1_hl_${c.highlight}`,
          kind: 'hit',
          sourceId: 'ally_1',
          targetId: 'foe_1',
          value: c.value,
          effectiveness: 'neutral',
        }),
        ctx,
      );

      // Crit-grade hitstop (75ms), heavy crit particles (>= 18), and isCrit strike_arc
      expect(dir.getHitstopRemainingMs(), `${c.highlight}: crit-grade hitstop`).toBe(VFX_TIMING_MS.hitstopCrit);
      expect(dir.getActiveParticleCount(), `${c.highlight}: crit-grade particles`).toBeGreaterThanOrEqual(18);
      const strike = getInternals(dir).stageEffects.find((e) => e.kind === 'strike_arc');
      expect(strike?.isCrit, `${c.highlight}: routes to crit-grade strike_arc`).toBe(true);

      // At peak pop frame (50ms): 30px amberBright climax pop-scale (>1.4x) with exact tactical tag, ZERO '暴击'
      dir.update(0.05);
      const rec = createRecorder();
      dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      assertCleanCanvas(rec, `tacticalHighlight ${c.highlight}`);
      expect(rec.fillTexts).toHaveLength(1);
      const txt = rec.fillTexts[0]!;
      expect(txt.text).toBe(`${c.value} ${c.expectedTag}`);
      expect(txt.text).not.toContain('暴击');
      expect(txt.fontSize).toBe(30);
      expect(txt.fillStyle).toBe(PALETTE.amberBright);
      expect(txt.scaleX).toBeGreaterThan(1.4);

      // Consolidating a same-beat normal hit into a tacticalHighlight callout keeps tactical tag and NEVER forges '暴击'
      const mergeDir = new BattleVfxDirector({ calloutClarity: true });
      mergeDir.trigger(
        makeEvent({ id: `m1_hlm_a_${c.highlight}`, kind: 'hit', targetId: 'foe_1', value: 10, effectiveness: 'neutral' }),
        { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: c.element },
      );
      mergeDir.trigger(
        makeEvent({ id: `m1_hlm_b_${c.highlight}`, kind: 'hit', targetId: 'foe_1', value: c.value, effectiveness: 'neutral' }),
        ctx,
      );
      mergeDir.update(0.05);
      const mergeRec = createRecorder();
      mergeDir.draw(mergeRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      expect(mergeRec.fillTexts.map((f) => f.text)).toEqual([`${c.value + 10} ${c.expectedTag}`]);
      expect(mergeRec.fillTexts[0]!.text).not.toContain('暴击');
    }

    // Regression guard: regular kind='hit' (45ms light hitstop, 20px plain) and kind='crit' ('77 暴击') untouched
    const regHitDir = new BattleVfxDirector({ calloutClarity: true });
    regHitDir.trigger(
      makeEvent({ id: 'm1_reg_hit', kind: 'hit', value: 22, effectiveness: 'neutral' }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'wood' },
    );
    expect(regHitDir.getHitstopRemainingMs()).toBe(VFX_TIMING_MS.hitstopLight);
    regHitDir.update(0.05);
    const regHitRec = createRecorder();
    regHitDir.draw(regHitRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(regHitRec.fillTexts.map((f) => f.text)).toEqual(['22']);
    expect(regHitRec.fillTexts[0]!.fontSize).toBe(20);

    const regCritDir = new BattleVfxDirector({ calloutClarity: true });
    regCritDir.trigger(
      makeEvent({ id: 'm1_reg_crit', kind: 'crit', value: 77, effectiveness: 'neutral' }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'fire' },
    );
    expect(regCritDir.getHitstopRemainingMs()).toBe(VFX_TIMING_MS.hitstopCrit);
    regCritDir.update(0.05);
    const regCritRec = createRecorder();
    regCritDir.draw(regCritRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(regCritRec.fillTexts.map((f) => f.text)).toEqual(['77 暴击']);
  });

  it('[P1-3 / Bug #5] suppressed delayed impact_flash never poisons <3Hz flash clocks or blocks subsequent unsuppressed crits after setReducedStimulus(true)->(false)', () => {
    // 1. Delayed 200ms crit (targetId: null isolates impact_flash) suppressed via live setReducedStimulus(true)->(false)
    const dir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
    dir.trigger(
      makeEvent({
        id: 'm1_p1_3_delayed_crit',
        kind: 'crit',
        sourceId: 'ally_1',
        targetId: null,
        value: 54,
        effectiveness: 'advantage',
      }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'heavy',
        delayMs: 200,
      },
    );

    dir.setReducedStimulus(true);
    dir.setReducedStimulus(false);

    // Suppressed delayed impact_flash at 200ms MUST NOT trigger <3Hz refractory at 100ms
    expect(
      dir.wouldExceedFlashRateAt(100),
      'suppressed delayed impact_flash must not block wouldExceedFlashRateAt(100)',
    ).toBe(false);

    // Advance 250ms so the suppressed delayed impact_flash crosses 0 at 200ms (ageMs = +50ms):
    // Crossing MUST NOT record lastShownImpactFlashClockMs or lastShownGlobalFlashClockMs!
    dir.update(0.25);
    expect(
      dir.wouldExceedFlashRateAt(0),
      'crossing of suppressed delayed impact_flash must not poison <3Hz clock at t=250ms',
    ).toBe(false);

    // Immediate fresh crit at t=250ms MUST spawn a fresh unsuppressed impact_flash & strike_arc cleanly
    dir.trigger(
      makeEvent({
        id: 'm1_p1_3_fresh_crit',
        kind: 'crit',
        sourceId: 'ally_1',
        targetId: 'foe_1',
        value: 68,
        effectiveness: 'advantage',
      }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'metal',
        skillTier: 'heavy',
        delayMs: 0,
      },
    );

    expect(dir.wouldExceedFlashRateAt(0)).toBe(false);
    const internals = getInternals(dir);
    const freshFlash = internals.stageEffects.find(
      (e) => e.kind === 'impact_flash' && e.ageMs === 0 && e.suppressCoreFlare !== true,
    );
    expect(
      freshFlash,
      'fresh crit at t=250ms must emit an unsuppressed impact_flash',
    ).toBeDefined();
    const freshStrike = internals.stageEffects.find(
      (e) => e.kind === 'strike_arc' && e.targetId === 'foe_1' && e.ageMs === 0,
    );
    expect(freshStrike?.suppressCoreFlare).toBe(false);
    expect(dir.getUnitTransform('foe_1').hitFlash).toBeGreaterThan(0);

    // 2. UnitHitFlash scheduling at t=100ms is also NOT blocked by a suppressed delayed impact_flash at t=200ms
    const unitDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
    unitDir.trigger(
      makeEvent({
        id: 'm1_p1_3_unit_delayed',
        kind: 'crit',
        sourceId: 'ally_1',
        targetId: null,
        value: 40,
      }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        delayMs: 200,
      },
    );
    unitDir.setReducedStimulus(true);
    unitDir.setReducedStimulus(false);
    unitDir.update(0.1); // t=100ms, suppressed impact_flash sits at ageMs = -100ms
    unitDir.trigger(
      makeEvent({
        id: 'm1_p1_3_unit_hit',
        kind: 'hit',
        sourceId: 'ally_1',
        targetId: 'foe_2',
        value: 16,
      }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
        element: 'wood',
        skillTier: 'light',
        delayMs: 0,
      },
    );
    expect(
      unitDir.getUnitTransform('foe_2').hitFlash,
      'canScheduleUnitHitFlashAt must ignore suppressed delayed impact_flash',
    ).toBeGreaterThan(0);
  });
});

describe('Phase 1 Slice 1A — RedTeam a6685d44 [P1]: Intra-Beat Hitstop vs <3Hz Flash Clock Projection', () => {
  it('Path A: projects real wall-clock onset in triggerCrit / triggerShieldBreak / triggerHit so same-target crit(0ms)+crit(20ms) & crit(0ms)+shield_break(20ms) emit 0 #FFF6DF at t=95ms and align flash with strike', () => {
    // A1. Same-target crit(0ms) + crit(20ms, ultimate): 20ms follow-up actually lands at t=95ms (75ms hitstop + 20ms)
    //     -> strictly inside (30ms, 334ms) refractory window -> MUST emit 0 #FFF6DF on Canvas2D!
    const critPairDir = new BattleVfxDirector();
    critPairDir.trigger(
      makeEvent({ id: 'rt_a1_lead', kind: 'crit', sourceId: 'ally_1', targetId: 'foe_1', value: 62 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'heavy',
        delayMs: 0,
      },
    );
    critPairDir.trigger(
      makeEvent({ id: 'rt_a1_follow', kind: 'crit', sourceId: 'ally_2', targetId: 'foe_1', value: 58 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'metal',
        skillTier: 'ultimate',
        delayMs: 20,
      },
    );

    // Advance to t=550ms: lead crit (360ms strike, 400ms particles, 145ms flash) has expired (sim=400ms),
    // while follow-up ultimate crit (390ms strike, 400ms particles, activated at t=95ms -> ageMs=380ms) is drawing!
    critPairDir.update(0.095); // land follow-up at t=95ms (starts 75ms crit hitstop [95..170])
    critPairDir.update(0.455); // t=550ms (total sim=400ms; follow-up ageMs=380ms)
    const recA1 = createRecorder();
    critPairDir.draw(recA1.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(recA1, 'Path A1 crit(0ms)+crit(20ms)');
    expect(recA1.paints.length, 'follow-up crit must still be visibly painting non-ivory geometry').toBeGreaterThan(0);
    const a1Ivory = recA1.paints.filter((p) => isWarmIvory(p.style));
    expect(
      a1Ivory,
      'crit(20ms) landing at t=95ms after crit(0ms) must emit 0 #FFF6DF paints on Canvas2D',
    ).toHaveLength(0);

    // A2. Same-target crit(0ms) + shield_break(20ms): frost_ring + hex_shard land at t=95ms -> 0 #FFF6DF!
    const breakPairDir = new BattleVfxDirector();
    breakPairDir.trigger(
      makeEvent({ id: 'rt_a2_lead', kind: 'crit', sourceId: 'ally_1', targetId: 'foe_1', value: 64 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'heavy',
        delayMs: 0,
      },
    );
    breakPairDir.trigger(
      makeEvent({ id: 'rt_a2_break', kind: 'shield_break', sourceId: 'ally_2', targetId: 'foe_1', value: 0 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        delayMs: 20,
      },
    );

    const a2Internals = getInternals(breakPairDir);
    const a2Frost = a2Internals.stageEffects.find((e) => e.kind === 'frost_ring');
    expect(a2Frost?.suppressCoreFlare).toBe(true);
    expect(a2Internals.stageEffects.filter((e) => e.kind === 'impact_flash')).toHaveLength(1);

    // Advance to t=570ms: lead crit expired (sim=400ms), shield_break frost_ring & hex_shard (460ms, ageMs=380ms) active!
    breakPairDir.update(0.095); // land shield_break at t=95ms (starts 95ms break hitstop [95..190])
    breakPairDir.update(0.475); // t=570ms (total sim=400ms; frost_ring & hex_shard ageMs=380ms)
    const recA2 = createRecorder();
    breakPairDir.draw(recA2.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(recA2, 'Path A2 crit(0ms)+shield_break(20ms)');
    expect(recA2.paints.length, 'shield_break frost_ring/hex_shard must still paint non-ivory geometry').toBeGreaterThan(0);
    const a2Ivory = recA2.paints.filter((p) => isWarmIvory(p.style));
    expect(
      a2Ivory,
      'shield_break(20ms) landing at t=95ms after crit(0ms) must emit 0 #FFF6DF paints on Canvas2D',
    ).toHaveLength(0);

    // A3. Flash/strike alignment: hit(0ms light, targetId: null -> 45ms hitstop, 0 flash) + crit(20ms)
    //     crit(20ms) IS allowed to flash, and its impact_flash MUST wait until t=65ms (not fire early at t=20ms)!
    const alignDir = new BattleVfxDirector();
    alignDir.trigger(
      makeEvent({ id: 'rt_a3_lead', kind: 'hit', sourceId: 'ally_1', targetId: null, value: 14 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
        element: 'wood',
        skillTier: 'light',
        delayMs: 0,
      },
    );
    alignDir.trigger(
      makeEvent({ id: 'rt_a3_crit', kind: 'crit', sourceId: 'ally_2', targetId: 'foe_front', value: 52 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'heavy',
        delayMs: 20,
      },
    );
    const a3Flash = getInternals(alignDir).stageEffects.find((e) => e.kind === 'impact_flash');
    expect(a3Flash).toBeDefined();
    expect(a3Flash!.ageMs, 'impact_flash must align with real wall-clock onset -65ms, not -20ms').toBeCloseTo(
      -65,
      4,
    );
    alignDir.update(0.03); // t = 30ms (still inside 45ms hitstop -> neither flash nor strike should have fired)
    expect(a3Flash!.ageMs).toBeLessThan(0);
    expect(alignDir.getUnitTransform('foe_front').hitFlash).toBe(0);
  });

  it('Path B: recordExternalFlash(0) projects hitstop-synced ring & particles so hit(0ms light)+triggerBossChargeInterrupt(20ms)+recordExternalFlash(0) emits 0 #FFF6DF at t=65ms', () => {
    const dir = new BattleVfxDirector();
    // Light neutral hit (targetId: null -> 45ms hitstop, zero prior flash clocks)
    dir.trigger(
      makeEvent({ id: 'rt_b_lead_hit', kind: 'hit', sourceId: 'ally_1', targetId: null, value: 12 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
        element: 'wood',
        skillTier: 'light',
        delayMs: 0,
      },
    );
    // Boss charge interrupt queued at unfrozen delay 20ms -> actual onset is t = 45 + 20 = 65ms
    dir.triggerBossChargeInterrupt('boss_1', BATTLE_STAGE_SLOTS.foeFront, 20, {
      element: 'fire',
      seed: 1337,
    });
    // External flash at t=0ms MUST retroactively suppress boss_interrupt_ring & its ivory shards (65ms in (30ms, 334ms))!
    dir.recordExternalFlash(0);

    dir.update(0.065); // t = 65ms (15.4Hz after t=0 external flash): ring & shards become active
    const rec65 = createRecorder();
    dir.draw(rec65.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(rec65, 'Path B hit(0ms)+interrupt(20ms)+externalFlash(0) t=65ms');
    expect(rec65.paints.length, 'ring & shards must still paint non-ivory geometry at t=65ms').toBeGreaterThan(0);
    const ivoryPaints = rec65.paints.filter((p) => isWarmIvory(p.style));
    expect(
      ivoryPaints,
      'recordExternalFlash(0) must suppress all #FFF6DF paints on hitstop-delayed interrupt ring & shards at t=65ms',
    ).toHaveLength(0);

    const internals = getInternals(dir);
    const ring = internals.stageEffects.find((e) => e.kind === 'boss_interrupt_ring');
    expect(ring?.suppressCoreFlare).toBe(true);
    expect(internals.stageEffects.filter((e) => e.kind === 'impact_flash')).toHaveLength(0);
  });

  it('Path C: triggerBossChargeInterrupt(25ms) projects earlier queued syncWithHitstop pendingHitstops from same-target crit(10ms) so Canvas2D emits 0 #FFF6DF on interrupt onset at t=100ms', () => {
    const dir = new BattleVfxDirector();
    // Same-target lead crit at 10ms (queues 75ms synced pendingHitstop at t=10ms -> freezes [10ms, 85ms])
    dir.trigger(
      makeEvent({ id: 'rt_c_crit10', kind: 'crit', sourceId: 'ally_1', targetId: 'boss_1', value: 66 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'heavy',
        delayMs: 10,
      },
    );
    // Boss interrupt at unfrozen 25ms -> actual wall-clock onset = 10 + 75 + 15 = 100ms (90ms after crit10's flash!)
    dir.triggerBossChargeInterrupt('boss_1', BATTLE_STAGE_SLOTS.foeFront, 25, {
      element: 'metal',
      seed: 2026,
    });

    // Advance to t=585ms: crit10 (360ms strike, 400ms particles, 145ms flash) has expired (sim since t=10 is 405ms),
    // while boss_interrupt_ring (420ms, activated at t=100ms -> ageMs=390ms) & shards (400ms) are drawing!
    dir.update(0.1); // t=100ms: interrupt activates (starts 95ms break hitstop [100..195])
    dir.update(0.485); // t=585ms (390ms sim after 195ms -> crit10 ageMs=405 expired; interrupt ring ageMs=390 active!)
    const rec585 = createRecorder();
    dir.draw(rec585.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(rec585, 'Path C crit(10ms)+interrupt(25ms)');
    expect(rec585.paints.length, 'boss_interrupt_ring & shards must still paint non-ivory geometry').toBeGreaterThan(0);
    const ivoryPaints = rec585.paints.filter((p) => isWarmIvory(p.style));
    expect(
      ivoryPaints,
      'triggerBossChargeInterrupt(25ms) landing at t=100ms after crit(10ms) must emit 0 #FFF6DF paints on Canvas2D',
    ).toHaveLength(0);

    const internals = getInternals(dir);
    const ring = internals.stageEffects.find((e) => e.kind === 'boss_interrupt_ring');
    expect(ring?.suppressCoreFlare).toBe(true);
    expect(internals.stageEffects.filter((e) => e.kind === 'impact_flash')).toHaveLength(0);
  });

  it('RedTeam b99e49dd [P1-1]: blocks reverse-polarity cross-hitstop coalescing so light hit(0ms) + crit(20ms) emits 0 #FFF6DF at t=0ms and lands cleanly at t=65ms', () => {
    const dir = new BattleVfxDirector();
    dir.trigger(
      makeEvent({ id: 'rt_b1_light0', kind: 'hit', sourceId: 'ally_1', targetId: null, value: 18 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'light',
        delayMs: 0,
      },
    );
    dir.trigger(
      makeEvent({ id: 'rt_b1_crit20', kind: 'crit', sourceId: 'ally_1', targetId: 'foe_1', value: 74 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'heavy',
        delayMs: 20,
      },
    );

    // At t=0ms (before crit20 lands at t=65ms), light hit(0ms) must emit strictly 0 #FFF6DF!
    const rec0 = createRecorder();
    dir.draw(rec0.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(rec0, 'b99e49dd P1-1 t=0ms');
    expect(
      rec0.paints.filter((p) => isWarmIvory(p.style)),
      'crit(20ms) delayed by hit(0ms) hitstop must NOT un-suppress t=0ms light hit choreography',
    ).toHaveLength(0);

    // At t=65ms (45ms hitstop + 20ms delay), crit20 lands with its single synchronized impact_flash & strike
    dir.update(0.065);
    const rec65 = createRecorder();
    dir.draw(rec65.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(rec65, 'b99e49dd P1-1 t=65ms');
    expect(
      rec65.paints.filter((p) => isWarmIvory(p.style)).length,
      'crit(20ms) must still fire its synchronized bright impact at t=65ms',
    ).toBeGreaterThan(0);
  });

  it('RedTeam b99e49dd [P1-2]: pull-forward suppresses hitstop-pushed prevAgeMs=-20 choreography AND delayed #FFF6DF particles across both 20ms+0ms and 40ms+0ms out-of-order crits', () => {
    // Case 1: crit(20ms, metal, ultimate) followed by crit(0ms, fire, heavy) — prevAgeMs=-20 pushed to real -95ms by crit(0ms) 75ms hitstop
    const dir20 = new BattleVfxDirector();
    dir20.trigger(
      makeEvent({ id: 'rt_b2_c20', kind: 'crit', sourceId: 'ally_1', targetId: 'foe_1', value: 64 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'metal',
        skillTier: 'ultimate',
        delayMs: 20,
      },
    );
    dir20.trigger(
      makeEvent({ id: 'rt_b2_c0', kind: 'crit', sourceId: 'ally_2', targetId: 'foe_1', value: 68 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'heavy',
        delayMs: 0,
      },
    );
    // Superseded crit(20ms) strike_arc & metal particles MUST have suppressCoreFlare = true immediately after pull-forward
    const dir20SupersededStrike = getInternals(dir20).stageEffects.find(
      (e) => e.kind === 'strike_arc' && e.element === 'metal',
    );
    expect(dir20SupersededStrike?.suppressCoreFlare).toBe(true);

    dir20.update(0.095); // crit(20ms) lands at t=95ms (starts second 75ms hitstop [95..170])
    dir20.update(0.455); // t=550ms (sim=400ms -> crit(0ms) fire strike/particles expired; crit(20ms) metal ultimate active!)
    const rec20 = createRecorder();
    dir20.draw(rec20.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(rec20, 'b99e49dd P1-2 crit(20ms)+crit(0ms)');
    expect(rec20.paints.length).toBeGreaterThan(0);
    expect(
      rec20.paints.filter((p) => isWarmIvory(p.style)),
      'out-of-order crit(20ms)+crit(0ms) must suppress superseded-beat choreography & particles',
    ).toHaveLength(0);

    // Case 2: crit(40ms, metal, ultimate) followed by crit(0ms, fire, heavy) — verifies delayed #FFF6DF particles are suppressed too
    const dir40 = new BattleVfxDirector();
    dir40.trigger(
      makeEvent({ id: 'rt_b2_c40', kind: 'crit', sourceId: 'ally_1', targetId: 'foe_1', value: 64 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'metal',
        skillTier: 'ultimate',
        delayMs: 40,
      },
    );
    dir40.trigger(
      makeEvent({ id: 'rt_b2_c0b', kind: 'crit', sourceId: 'ally_2', targetId: 'foe_1', value: 68 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'heavy',
        delayMs: 0,
      },
    );
    const dir40SupersededStrike = getInternals(dir40).stageEffects.find(
      (e) => e.kind === 'strike_arc' && e.element === 'metal',
    );
    expect(dir40SupersededStrike?.suppressCoreFlare).toBe(true);

    dir40.update(0.115); // crit(40ms) lands at t=115ms (starts second 75ms hitstop [115..190])
    dir40.update(0.445); // t=560ms (sim=410ms -> crit(0ms) fire expired; crit(40ms) metal ultimate active!)
    const rec40 = createRecorder();
    dir40.draw(rec40.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(rec40, 'b99e49dd P1-2 crit(40ms)+crit(0ms)');
    expect(rec40.paints.length).toBeGreaterThan(0);
    expect(
      rec40.paints.filter((p) => isWarmIvory(p.style)),
      'out-of-order crit(40ms)+crit(0ms) must suppress superseded-beat #FFF6DF particles too',
    ).toHaveLength(0);
  });

  it('RedTeam b99e49dd [P1-3]: setUnitHitFlash never rewinds decaying existing.ageMs > 0 or pollutes global <3Hz flash clock on hitstop-delayed follow-up', () => {
    const dir = new BattleVfxDirector();
    dir.trigger(
      makeEvent({ id: 'rt_b3_c0', kind: 'crit', sourceId: 'ally_1', targetId: 'foe_1', value: 60 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'heavy',
        delayMs: 0,
      },
    );
    dir.update(0.016); // t=16ms -> decaying hitFlash at ageMs=16, hitstopRemainingMs=59
    const beforeFlashes = (
      dir as unknown as { hitFlashes: Array<{ unitId: string; ageMs: number }> }
    ).hitFlashes;
    expect(beforeFlashes[0]?.ageMs).toBeCloseTo(16, 4);

    // Delayed follow-up at raw delayMs=10 (real onset = 59 + 10 = 69ms, t=85ms)
    dir.trigger(
      makeEvent({ id: 'rt_b3_c10', kind: 'crit', sourceId: 'ally_2', targetId: 'foe_1', value: 58 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'metal',
        skillTier: 'heavy',
        delayMs: 10,
      },
    );

    const afterFlashes = (
      dir as unknown as { hitFlashes: Array<{ unitId: string; ageMs: number }> }
    ).hitFlashes;
    expect(afterFlashes).toHaveLength(1);
    expect(
      afterFlashes[0]?.ageMs,
      'hitstop-delayed follow-up must NOT rewind decaying UnitHitFlash ageMs > 0 back to 0',
    ).toBeCloseTo(16, 4);
    expect(
      dir.wouldExceedFlashRateAt(324),
      'global flash clock must remain at t=0ms so t=340ms (>=334ms later) is NOT falsely blocked',
    ).toBe(false);
  });

  it('RedTeam c43eacc6 [P1-1A]: lead light hit(0ms) + crit(20ms, metal, ult) + shield_break(0ms) suppresses superseded crit strike & metal_gleam particles (0 #FFF6DF at t=115ms)', () => {
    const dir = new BattleVfxDirector();
    dir.trigger(
      makeEvent({ id: 'rt_c1a_lead', kind: 'hit', sourceId: 'ally_1', targetId: null, value: 14 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        skillTier: 'light',
        delayMs: 0,
      },
    );
    dir.trigger(
      makeEvent({ id: 'rt_c1a_crit20', kind: 'crit', sourceId: 'ally_1', targetId: 'foe_1', value: 78 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'metal',
        skillTier: 'ultimate',
        delayMs: 20,
      },
    );
    dir.trigger(
      makeEvent({ id: 'rt_c1a_break0', kind: 'shield_break', sourceId: 'ally_2', targetId: 'foe_1', value: 0 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        delayMs: 0,
      },
    );

    const critStrike = getInternals(dir).stageEffects.find(
      (e) => e.kind === 'strike_arc' && e.element === 'metal',
    );
    expect(critStrike?.suppressCoreFlare).toBe(true);

    // Advance to t=115ms (95ms break hitstop + 20ms crit delay), then past shield_break expiry (460ms shards + 95ms break + 75ms crit = 630ms -> sim=465ms? check t=160ms+ where shield_break flash 160ms expired!)
    // At t=115ms crit activates (starts 75ms hitstop [115..190]); at t=660ms (total sim=490ms -> break frost_ring 420ms & hex_shards 460ms expired, while crit20 metal ultimate residue 760ms & particles still checked; also test t=500ms directly!)
    dir.update(0.115); // t=115ms: crit20 lands (starts 75ms crit hitstop [115..190])
    dir.update(0.55); // t=665ms (sim=495ms -> shield_break frost_ring 420ms & hex_shards 460ms expired; crit20 ageMs=475ms metal ultimate residue active!)
    const rec665 = createRecorder();
    dir.draw(rec665.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(rec665, 'c43eacc6 P1-1A t=665ms');
    expect(rec665.paints.length).toBeGreaterThan(0);
    expect(
      rec665.paints.filter((p) => isWarmIvory(p.style)),
      'lead light + crit(20ms) + shield_break(0ms) must suppress superseded crit #FFF6DF paints',
    ).toHaveLength(0);
  });

  it('RedTeam c43eacc6 [P1-1B]: 3-hop out-of-order light(0ms) + crit(45ms, metal, ult) + crit(20ms, fire, heavy) suppresses superseded crit(45ms) strike & particles', () => {
    const dir = new BattleVfxDirector();
    dir.trigger(
      makeEvent({ id: 'rt_c1b_lead', kind: 'hit', sourceId: 'ally_1', targetId: null, value: 14 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        skillTier: 'light',
        delayMs: 0,
      },
    );
    dir.trigger(
      makeEvent({ id: 'rt_c1b_c45', kind: 'crit', sourceId: 'ally_1', targetId: 'foe_1', value: 82 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'metal',
        skillTier: 'ultimate',
        delayMs: 45,
      },
    );
    dir.trigger(
      makeEvent({ id: 'rt_c1b_c20', kind: 'crit', sourceId: 'ally_2', targetId: 'foe_1', value: 64 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'heavy',
        delayMs: 20,
      },
    );

    const crit45Strike = getInternals(dir).stageEffects.find(
      (e) => e.kind === 'strike_arc' && e.element === 'metal',
    );
    expect(crit45Strike?.suppressCoreFlare).toBe(true);

    // crit(20ms) lands at t=65ms (75ms hitstop [65..140]); crit(45ms) lands at t=165ms (75ms hitstop [165..240])
    dir.update(0.065);
    dir.update(0.1); // t=165ms
    dir.update(0.5); // t=665ms (sim since t=65 is 450ms -> crit20 fire expired; crit45 metal active!)
    const rec = createRecorder();
    dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(rec, 'c43eacc6 P1-1B 3-hop');
    expect(rec.paints.length).toBeGreaterThan(0);
    expect(
      rec.paints.filter((p) => isWarmIvory(p.style)),
      '3-hop out-of-order pull-forward must suppress crit(45ms) choreography & particles',
    ).toHaveLength(0);
  });

  it('RedTeam c43eacc6 [P1-2]: reverse-order crit(20ms, fire, heavy) + hit(0ms, fire, light) never pulls crit(20ms) to t=0ms (0 #FFF6DF at t=0ms, single bright beat at t=65ms)', () => {
    const dir = new BattleVfxDirector();
    dir.trigger(
      makeEvent({ id: 'rt_c2_c20', kind: 'crit', sourceId: 'ally_1', targetId: 'foe_1', value: 64 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'heavy',
        delayMs: 20,
      },
    );
    dir.trigger(
      makeEvent({ id: 'rt_c2_l0', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 16 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'light',
        delayMs: 0,
      },
    );

    // At t=0ms, light hit(0ms) MUST emit 0 #FFF6DF (crit(20ms) stays delayed until t=65ms!)
    const rec0 = createRecorder();
    dir.draw(rec0.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(rec0, 'c43eacc6 P1-2 t=0ms');
    expect(
      rec0.paints.filter((p) => isWarmIvory(p.style)),
      'reverse-order crit(20ms)+light(0ms) must emit 0 #FFF6DF at t=0ms',
    ).toHaveLength(0);

    // At t=65ms (45ms light hitstop + 20ms delay), crit(20ms) lands cleanly on its single beat
    dir.update(0.065);
    const rec65 = createRecorder();
    dir.draw(rec65.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(rec65, 'c43eacc6 P1-2 t=65ms');
    expect(rec65.paints.filter((p) => isWarmIvory(p.style)).length).toBeGreaterThan(0);
  });

  it('RedTeam 5553ceee [P1-1]: reverse-order crit(20ms/45ms) + hit(0ms, light) re-projects queued impact_flash & UnitHitFlash with new hitstop (0 multi-peak strobe across t=0/20/45/65/90ms)', () => {
    // Path A: crit(20ms, fire, heavy) followed by hit(0ms, fire, light, 45ms hitstop)
    // All flash peaks (UnitHitFlash + impact_flash + strike_arc + particles) MUST align on single beat t=65ms!
    const dir20 = new BattleVfxDirector();
    dir20.trigger(
      makeEvent({ id: 'rt_555_c20', kind: 'crit', sourceId: 'ally_1', targetId: 'foe_1', value: 64 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'heavy',
        delayMs: 20,
      },
    );
    dir20.trigger(
      makeEvent({ id: 'rt_555_l0a', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 16 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'light',
        delayMs: 0,
      },
    );

    // t=0ms: 0 UnitHitFlash and 0 #FFF6DF
    expect(dir20.getUnitTransform('foe_1').hitFlash, 't=0ms hitFlash must not fire prematurely').toBe(0);
    const r0 = createRecorder();
    dir20.draw(r0.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(r0, '5553ceee P1-1A t=0ms');
    expect(r0.paints.filter((p) => isWarmIvory(p.style))).toHaveLength(0);

    // t=20ms (mid-hitstop, 25ms remaining): 0 UnitHitFlash and 0 #FFF6DF (impact_flash must NOT fire early!)
    dir20.update(0.02);
    expect(dir20.getUnitTransform('foe_1').hitFlash, 't=20ms hitFlash must wait for t=65ms').toBe(0);
    const r20 = createRecorder();
    dir20.draw(r20.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(r20, '5553ceee P1-1A t=20ms');
    expect(
      r20.paints.filter((p) => isWarmIvory(p.style)),
      't=20ms must emit 0 #FFF6DF while hitstop pushes crit(20ms) to t=65ms',
    ).toHaveLength(0);

    // t=65ms: single unified peak (impact_flash + UnitHitFlash + strike_arc + particles all land together)
    dir20.update(0.045);
    expect(dir20.getUnitTransform('foe_1').hitFlash, 't=65ms unified UnitHitFlash fires').toBeGreaterThan(0);
    const r65 = createRecorder();
    dir20.draw(r65.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(r65, '5553ceee P1-1A t=65ms');
    expect(r65.paints.filter((p) => isWarmIvory(p.style)).length).toBeGreaterThan(0);

    // Path B: crit(45ms, fire, heavy) followed by hit(0ms, fire, light, 45ms hitstop) -> lands cleanly at t=90ms!
    const dir45 = new BattleVfxDirector();
    dir45.trigger(
      makeEvent({ id: 'rt_555_c45', kind: 'crit', sourceId: 'ally_1', targetId: 'foe_1', value: 64 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'heavy',
        delayMs: 45,
      },
    );
    dir45.trigger(
      makeEvent({ id: 'rt_555_l0b', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 16 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'light',
        delayMs: 0,
      },
    );

    expect(dir45.getUnitTransform('foe_1').hitFlash, 'Path B t=0ms hitFlash=0').toBe(0);
    dir45.update(0.045); // t=45ms: must NOT fire early!
    expect(dir45.getUnitTransform('foe_1').hitFlash, 'Path B t=45ms hitFlash=0').toBe(0);
    const r45 = createRecorder();
    dir45.draw(r45.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(r45, '5553ceee P1-1B t=45ms');
    expect(
      r45.paints.filter((p) => isWarmIvory(p.style)),
      'Path B t=45ms must emit 0 #FFF6DF while hitstop pushes crit(45ms) to t=90ms',
    ).toHaveLength(0);

    dir45.update(0.045); // t=90ms: single unified peak
    expect(dir45.getUnitTransform('foe_1').hitFlash, 'Path B t=90ms unified hitFlash').toBeGreaterThan(0);
    const r90 = createRecorder();
    dir45.draw(r90.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(r90, '5553ceee P1-1B t=90ms');
    expect(r90.paints.filter((p) => isWarmIvory(p.style)).length).toBeGreaterThan(0);
  });

  it('RedTeam 5553ceee [P2-3a]: cross-beat impact_flash (delayMs >= 180) keeps wall-clock rawDelayMs aligned with ageMs across active hitstop and is never mis-reprojected', () => {
    const dir = new BattleVfxDirector();
    // Active 45ms hitstop on beat 0 (targetId: null -> no UnitHitFlash so beat 1 at 200ms is <3Hz allowed)
    dir.trigger(
      makeEvent({ id: 'rt_555_cb0_lead', kind: 'hit', sourceId: 'ally_2', targetId: null, value: 14 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
        element: 'wood',
        skillTier: 'light',
        delayMs: 0,
      },
    );
    dir.trigger(
      makeEvent({ id: 'rt_555_cb200', kind: 'crit', sourceId: 'ally_1', targetId: 'foe_1', value: 60 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        skillTier: 'heavy',
        delayMs: 200,
      },
    );
    // Advance 30ms DURING active hitstop (simDtMs=0, realDtMs=30): ageMs=-170 AND rawDelayMs MUST also tick to 170!
    dir.update(0.03);
    // Inject another 45ms light hitstop now that rawDelayMs is 170 (< 180): cross-beat flash MUST keep ticking by realDtMs!
    dir.trigger(
      makeEvent({ id: 'rt_555_cb0_late', kind: 'hit', sourceId: 'ally_2', targetId: null, value: 14 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
        element: 'wood',
        skillTier: 'light',
        delayMs: 0,
      },
    );
    const flashes = (
      dir as unknown as {
        stageEffects: Array<{ kind: string; ageMs: number; rawDelayMs?: number }>;
      }
    ).stageEffects.filter((e) => e.kind === 'impact_flash');
    expect(flashes).toHaveLength(1);
    expect(flashes[0]?.ageMs).toBeCloseTo(-170, 4);
    expect(flashes[0]?.rawDelayMs).toBeCloseTo(170, 4);

    // Advance 30ms during the second 45ms hitstop: cross-beat flash must advance by realDtMs (30ms -> -140), NOT freeze!
    dir.update(0.03);
    expect(flashes[0]?.ageMs).toBeCloseTo(-140, 4);
    expect(flashes[0]?.rawDelayMs).toBeCloseTo(140, 4);
  });

  it('RedTeam 5553ceee R2 [P1-1]: reprojectSyncedPendingFlashes never pushes an earlier flash into <334ms conflict with a later queued flash, and suppresses split choreography', () => {
    const dir = new BattleVfxDirector();
    // 1. crit(20ms, foe_1) + crit(360ms, foe_2) are 340ms apart (>= 334ms -> both legally queued)
    dir.trigger(
      makeEvent({ id: 'r2_p1_c20', kind: 'crit', sourceId: 'ally_1', targetId: 'foe_1', value: 60 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'heavy',
        delayMs: 20,
      },
    );
    dir.trigger(
      makeEvent({ id: 'r2_p1_c360', kind: 'crit', sourceId: 'ally_2', targetId: 'foe_2', value: 62 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
        element: 'metal',
        skillTier: 'heavy',
        delayMs: 360,
      },
    );
    // 2. Inject light hit(0ms, 45ms hitstop): shifting crit(20ms) to -65ms would compress gap to 295ms (< 334ms, 3.39Hz)!
    dir.trigger(
      makeEvent({ id: 'r2_p1_l0', kind: 'hit', sourceId: 'ally_1', targetId: null, value: 14 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'light',
        delayMs: 0,
      },
    );

    const flashes = (
      dir as unknown as { stageEffects: Array<{ kind: string; targetId: string | null; ageMs: number }> }
    ).stageEffects.filter((e) => e.kind === 'impact_flash');
    expect(flashes).toHaveLength(2);
    const f1 = flashes.find((e) => e.targetId === 'foe_1')!;
    const f2 = flashes.find((e) => e.targetId === 'foe_2')!;
    expect(
      Math.abs(f2.ageMs - f1.ageMs),
      're-projection must never compress queued impact_flash gap below 334ms',
    ).toBeGreaterThanOrEqual(334);

    // Because crit(20ms) flash stayed at t=20ms while its strike_arc shifted to t=65ms, its strike_arc must suppressCoreFlare!
    const f1Strike = (
      dir as unknown as {
        stageEffects: Array<{ kind: string; targetId: string | null; suppressCoreFlare?: boolean }>;
      }
    ).stageEffects.find((e) => e.kind === 'strike_arc' && e.targetId === 'foe_1');
    expect(f1Strike?.suppressCoreFlare).toBe(true);
  });

  it('RedTeam 5553ceee R2 [P1-2]: pull-forward syncs UnitHitFlash rawDelayMs & syncDelayWithHitstop so a second hitstop never bounces it into a 20Hz split double-flash', () => {
    const dir = new BattleVfxDirector();
    // 1. Lead light hit(0ms, 45ms hitstop, targetId: null) + crit(70ms, foe_1) + crit(20ms, foe_1)
    dir.trigger(
      makeEvent({ id: 'r2_p2_l0a', kind: 'hit', sourceId: 'ally_2', targetId: null, value: 14 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
        element: 'wood',
        skillTier: 'light',
        delayMs: 0,
      },
    );
    dir.trigger(
      makeEvent({ id: 'r2_p2_c70', kind: 'crit', sourceId: 'ally_1', targetId: 'foe_1', value: 64 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'metal',
        skillTier: 'heavy',
        delayMs: 70,
      },
    );
    dir.trigger(
      makeEvent({ id: 'r2_p2_c20', kind: 'crit', sourceId: 'ally_1', targetId: 'foe_1', value: 68 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'heavy',
        delayMs: 20,
      },
    );

    // 2. Advance 45ms (simDtMs=0 during lead hitstop): both impact_flash & UnitHitFlash tick to -20ms
    dir.update(0.045);

    // 3. Inject a second 45ms light hitstop at t=45ms: BOTH impact_flash & UnitHitFlash MUST shift together to -65ms (never -115ms bounce!)
    dir.trigger(
      makeEvent({ id: 'r2_p2_l0b', kind: 'hit', sourceId: 'ally_2', targetId: null, value: 14 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
        element: 'wood',
        skillTier: 'light',
        delayMs: 0,
      },
    );

    const internals = dir as unknown as {
      stageEffects: Array<{ kind: string; targetId: string | null; ageMs: number }>;
      hitFlashes: Array<{ unitId: string; ageMs: number }>;
    };
    const impact = internals.stageEffects.find((e) => e.kind === 'impact_flash' && e.targetId === 'foe_1')!;
    const hitFlash = internals.hitFlashes.find((h) => h.unitId === 'foe_1')!;
    expect(impact).toBeDefined();
    expect(hitFlash).toBeDefined();
    expect(
      Math.abs(impact.ageMs - hitFlash.ageMs),
      'impact_flash and paired UnitHitFlash must stay aligned on the exact same beat after second hitstop',
    ).toBeLessThanOrEqual(1);
  });

  it('RedTeam b7a7ab7f [P1-4]: scheduleHitstop evaluates per-flash nextClockMs so t=300ms light hit(0ms) shifts queued crit(45ms, foe_2) to t=390ms without early ghost-flash or false choreography suppression', () => {
    // 1. Exact audit repro: t=0 crit(0ms, foe_1) -> t=300ms crit(45ms, foe_2) + light hit(0ms, targetId: null)
    const dir = new BattleVfxDirector();
    dir.trigger(
      makeEvent({ id: 'b7_p14_lead', kind: 'crit', sourceId: 'ally_1', targetId: 'foe_1', value: 64 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'heavy',
        delayMs: 0,
      },
    );
    dir.update(0.3); // t=300ms (lead crit 75ms hitstop & 145ms flash finished; 34ms left on 334ms refractory)

    const foe2Pos = BATTLE_STAGE_SLOTS.foeBackSlots[1];
    dir.trigger(
      makeEvent({ id: 'b7_p14_c45', kind: 'crit', sourceId: 'ally_2', targetId: 'foe_2', value: 72 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        targetPos: foe2Pos,
        element: 'metal',
        skillTier: 'heavy',
        delayMs: 45, // target wall-clock t=345ms (>= 334ms) -> legally queued
      },
    );
    dir.trigger(
      makeEvent({ id: 'b7_p14_l0', kind: 'hit', sourceId: 'ally_1', targetId: null, value: 14 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'wood',
        skillTier: 'light',
        delayMs: 0, // 45ms hitstop at t=300ms pushes foe_2 strike/particles to t=390ms (390 >= 334!)
      },
    );

    const internals = getInternals(dir);
    const foe2Impact = internals.stageEffects.find(
      (e) => e.kind === 'impact_flash' && e.targetId === 'foe_2',
    );
    const foe2HitFlash = internals.hitFlashes.find((h) => h.unitId === 'foe_2');
    const foe2Strike = internals.stageEffects.find(
      (e) => e.kind === 'strike_arc' && e.targetId === 'foe_2',
    );
    const foe2DelayedParticles = (
      dir as unknown as {
        particles: Array<{ active: boolean; ageMs: number; suppressCoreFlare?: boolean }>;
      }
    ).particles.filter((p) => p.active && p.ageMs < 0);
    expect(foe2Impact, 'foe_2 impact_flash must exist').toBeDefined();
    expect(foe2HitFlash, 'foe_2 UnitHitFlash must exist').toBeDefined();
    expect(foe2Strike, 'foe_2 strike_arc must exist').toBeDefined();
    expect(foe2DelayedParticles.length, 'foe_2 delayed crit particles must exist').toBeGreaterThan(0);
    expect(
      foe2Impact!.ageMs,
      'foe_2 impact_flash must re-project to -90ms (t=390ms) instead of being short-circuited by t=300ms',
    ).toBeCloseTo(-90, 4);
    expect(
      foe2HitFlash!.ageMs,
      'foe_2 paired UnitHitFlash must shift together with impact_flash to -90ms (t=390ms)',
    ).toBeCloseTo(-90, 4);
    expect(
      foe2Strike!.suppressCoreFlare,
      'foe_2 strike_arc must NOT be falsely suppressed when its flash shifts cleanly to t=390ms',
    ).toBe(false);
    expect(
      foe2DelayedParticles.every((p) => p.suppressCoreFlare !== true),
      'foe_2 delayed particles must NOT be falsely suppressed when flash shifts cleanly to t=390ms',
    ).toBe(true);

    // At t=345ms (old raw delay, right as 45ms light hitstop ends): foe_2 MUST NOT ghost-flash early!
    dir.update(0.045);
    expect(dir.getUnitTransform('foe_2').hitFlash, 't=345ms must stay dark (no early ghost-flash)').toBe(0);
    expect(foe2Impact!.ageMs).toBeCloseTo(-45, 4);
    expect(foe2Strike!.ageMs).toBeCloseTo(-45, 4);
    const rec345 = createRecorder();
    dir.draw(rec345.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(rec345, 'b7a7ab7f P1-4 t=345ms');
    const foe2IvoryAt345 = rec345.paints.filter(
      (p) => isWarmIvory(p.style) && Math.hypot(p.worldX - foe2Pos.x, p.worldY - foe2Pos.y) <= 120,
    );
    expect(
      foe2IvoryAt345,
      't=345ms must emit 0 #FFF6DF paints at foe_2 before foe_2 actually lands at t=390ms',
    ).toHaveLength(0);

    // At t=390ms: impact_flash + UnitHitFlash + strike_arc + particles all land in exact lockstep!
    dir.update(0.045);
    expect(dir.getUnitTransform('foe_2').hitFlash, 't=390ms unified UnitHitFlash fires').toBeGreaterThan(0);
    expect(foe2Impact!.ageMs).toBeCloseTo(0, 4);
    expect(foe2Strike!.ageMs).toBeCloseTo(0, 4);
    expect(foe2Strike!.suppressCoreFlare).toBe(false);
    const rec390 = createRecorder();
    dir.draw(rec390.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(rec390, 'b7a7ab7f P1-4 t=390ms');
    const foe2IvoryAt390 = rec390.paints.filter(
      (p) => isWarmIvory(p.style) && Math.hypot(p.worldX - foe2Pos.x, p.worldY - foe2Pos.y) <= 120,
    );
    expect(
      foe2IvoryAt390.length,
      't=390ms must emit bright #FFF6DF core flare & particles aligned with strike_arc at foe_2',
    ).toBeGreaterThan(0);

    // 2. Delayed pending hitstop inside refractory (delayMs=10 -> t=310ms < 334ms) also re-projects foe_2 to -90ms
    const pendingDir = new BattleVfxDirector();
    pendingDir.trigger(
      makeEvent({ id: 'b7_p14_p_lead', kind: 'crit', sourceId: 'ally_1', targetId: 'foe_1', value: 64 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'heavy',
        delayMs: 0,
      },
    );
    pendingDir.update(0.3);
    pendingDir.trigger(
      makeEvent({ id: 'b7_p14_p_c45', kind: 'crit', sourceId: 'ally_2', targetId: 'foe_2', value: 72 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
        element: 'metal',
        skillTier: 'heavy',
        delayMs: 45,
      },
    );
    pendingDir.trigger(
      makeEvent({ id: 'b7_p14_p_l10', kind: 'hit', sourceId: 'ally_1', targetId: null, value: 14 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'wood',
        skillTier: 'light',
        delayMs: 10, // pending hitstop at t=310ms (<334ms), pushes foe_2 from t=345ms to t=390ms
      },
    );
    const pendingInternals = getInternals(pendingDir);
    const pImpact = pendingInternals.stageEffects.find(
      (e) => e.kind === 'impact_flash' && e.targetId === 'foe_2',
    )!;
    const pHitFlash = pendingInternals.hitFlashes.find((h) => h.unitId === 'foe_2')!;
    const pStrike = pendingInternals.stageEffects.find(
      (e) => e.kind === 'strike_arc' && e.targetId === 'foe_2',
    )!;
    expect(pImpact.ageMs).toBeCloseTo(-90, 4);
    expect(pHitFlash.ageMs).toBeCloseTo(-90, 4);
    expect(pStrike.suppressCoreFlare).toBe(false);

    // 3. Paired atomicity guard: when shifting foe_2 from t=345ms -> t=390ms would violate <334ms
    //    against a later queued flash at t=685ms (gap 295ms < 334ms), BOTH impact_flash and UnitHitFlash
    //    stay together at -45ms (never split!), and foe_2's split-beat strike_arc suppresses core flare.
    const pairGuardDir = new BattleVfxDirector();
    pairGuardDir.trigger(
      makeEvent({ id: 'b7_p14_g_lead', kind: 'crit', sourceId: 'ally_1', targetId: 'foe_1', value: 60 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'heavy',
        delayMs: 0,
      },
    );
    pairGuardDir.update(0.3);
    pairGuardDir.trigger(
      makeEvent({ id: 'b7_p14_g_c45', kind: 'crit', sourceId: 'ally_2', targetId: 'foe_2', value: 68 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
        element: 'metal',
        skillTier: 'heavy',
        delayMs: 45, // t=345ms
      },
    );
    pairGuardDir.trigger(
      makeEvent({ id: 'b7_p14_g_c385', kind: 'crit', sourceId: 'ally_3', targetId: 'foe_3', value: 68 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[1],
        targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[1],
        element: 'water',
        skillTier: 'heavy',
        delayMs: 385, // t=685ms (340ms after foe_2 -> legally queued)
      },
    );
    pairGuardDir.trigger(
      makeEvent({ id: 'b7_p14_g_l0', kind: 'hit', sourceId: 'ally_1', targetId: null, value: 14 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'wood',
        skillTier: 'light',
        delayMs: 0,
      },
    );
    const guardInternals = getInternals(pairGuardDir);
    const gImpact = guardInternals.stageEffects.find(
      (e) => e.kind === 'impact_flash' && e.targetId === 'foe_2',
    )!;
    const gHitFlash = guardInternals.hitFlashes.find((h) => h.unitId === 'foe_2')!;
    const gStrike = guardInternals.stageEffects.find(
      (e) => e.kind === 'strike_arc' && e.targetId === 'foe_2',
    )!;
    expect(gImpact.ageMs).toBeCloseTo(-45, 4);
    expect(gHitFlash.ageMs).toBeCloseTo(-45, 4);
    expect(gStrike.suppressCoreFlare).toBe(true);

    // 4. Different-target <3Hz-blocked crit(0ms, foe_1) at t=300ms also shifts foe_2's crit(45ms) cleanly to -120ms (t=420ms),
    //    while same-target blocked pull-forward keeps paired impact_flash & UnitHitFlash pinned together (never split!).
    const diffTargetDir = new BattleVfxDirector();
    diffTargetDir.trigger(
      makeEvent({ id: 'b7_p14_dt_lead', kind: 'crit', sourceId: 'ally_1', targetId: 'foe_1', value: 60 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'heavy',
        delayMs: 0,
      },
    );
    diffTargetDir.update(0.3);
    diffTargetDir.trigger(
      makeEvent({ id: 'b7_p14_dt_c45', kind: 'crit', sourceId: 'ally_2', targetId: 'foe_2', value: 72 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[1],
        element: 'metal',
        skillTier: 'heavy',
        delayMs: 45,
      },
    );
    diffTargetDir.trigger(
      makeEvent({ id: 'b7_p14_dt_c0', kind: 'crit', sourceId: 'ally_1', targetId: 'foe_1', value: 58 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        skillTier: 'heavy',
        delayMs: 0, // blocked by <3Hz at t=300ms on foe_1, injects 75ms hitstop -> foe_2 shifts to t=420ms (-120ms)
      },
    );
    const dtInternals = getInternals(diffTargetDir);
    const dtImpact = dtInternals.stageEffects.find(
      (e) => e.kind === 'impact_flash' && e.targetId === 'foe_2',
    )!;
    const dtHitFlash = dtInternals.hitFlashes.find((h) => h.unitId === 'foe_2')!;
    const dtStrike = dtInternals.stageEffects.find(
      (e) => e.kind === 'strike_arc' && e.targetId === 'foe_2',
    )!;
    expect(dtImpact.ageMs).toBeCloseTo(-120, 4);
    expect(dtHitFlash.ageMs).toBeCloseTo(-120, 4);
    expect(dtStrike.suppressCoreFlare).toBe(false);
  });

  it('RedTeam c910e9b2 [P1 Path A]: same-target t=320ms crit(20ms, foe_1) + light hit(0ms, foe_1) shifts both impact_flash & UnitHitFlash to -65ms (t=385ms) without t=340ms ghost-flash or false suppression', () => {
    const dir = new BattleVfxDirector();
    dir.trigger(
      makeEvent({ id: 'c91_pa_lead', kind: 'crit', sourceId: 'ally_1', targetId: 'foe_1', value: 64 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'heavy',
        delayMs: 0,
      },
    );
    dir.update(0.32); // t=320ms (14ms left in 334ms global/per-target refractory)

    dir.trigger(
      makeEvent({ id: 'c91_pa_c20', kind: 'crit', sourceId: 'ally_1', targetId: 'foe_1', value: 72 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'metal',
        skillTier: 'heavy',
        delayMs: 20, // target t=340ms >= 334ms -> legally queued with syncDelayWithHitstop=true
      },
    );
    dir.trigger(
      makeEvent({ id: 'c91_pa_l0', kind: 'hit', sourceId: 'ally_2', targetId: 'foe_1', value: 14 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'wood',
        skillTier: 'light',
        delayMs: 0, // injects 45ms hitstop at t=320ms (blocked by <3Hz), pushing crit(20ms) to t=385ms (-65ms)
      },
    );

    const internals = getInternals(dir);
    const impact = internals.stageEffects.find(
      (e) => e.kind === 'impact_flash' && e.targetId === 'foe_1',
    );
    const hitFlash = internals.hitFlashes.find((h) => h.unitId === 'foe_1');
    const critStrike = internals.stageEffects.find(
      (e) => e.kind === 'strike_arc' && e.targetId === 'foe_1' && e.element === 'metal',
    );
    const delayedParticles = (
      dir as unknown as {
        particles: Array<{ active: boolean; ageMs: number; suppressCoreFlare?: boolean }>;
      }
    ).particles.filter((p) => p.active && p.ageMs < 0);

    expect(impact, 'foe_1 impact_flash must exist').toBeDefined();
    expect(hitFlash, 'foe_1 UnitHitFlash must exist').toBeDefined();
    expect(critStrike, 'foe_1 metal crit strike_arc must exist').toBeDefined();
    expect(delayedParticles.length, 'foe_1 delayed crit particles must exist').toBeGreaterThan(0);
    expect(impact!.ageMs, 'foe_1 impact_flash must shift to -65ms (t=385ms)').toBeCloseTo(-65, 4);
    expect(hitFlash!.ageMs, 'foe_1 UnitHitFlash must shift together to -65ms (t=385ms)').toBeCloseTo(-65, 4);
    expect(critStrike!.suppressCoreFlare, 'foe_1 crit strike_arc must keep core flare').toBe(false);
    expect(
      delayedParticles.every((p) => p.suppressCoreFlare !== true),
      'foe_1 delayed crit particles must keep core flare',
    ).toBe(true);

    // Record baseline #FFF6DF paints at t=320ms (any warm-ivory here is strictly decaying residue from t=0 lead crit,
    // frozen during light hit's 45ms hitstop).
    const rec320 = createRecorder();
    dir.draw(rec320.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(rec320, 'c910e9b2 Path A t=320ms');
    const ivory320 = rec320.paints.filter((p) => isWarmIvory(p.style));

    // At t=340ms (mid-hitstop, old unshifted beat): hitFlash === 0 and 0 NEW #FFF6DF ghost-flash paints!
    dir.update(0.02);
    expect(dir.getUnitTransform('foe_1').hitFlash, 't=340ms must stay dark (no mid-hitstop ghost-flash)').toBe(0);
    expect(impact!.ageMs).toBeCloseTo(-45, 4);
    expect(critStrike!.ageMs).toBeCloseTo(-20, 4);
    const rec340 = createRecorder();
    dir.draw(rec340.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(rec340, 'c910e9b2 Path A t=340ms');
    const ivory340 = rec340.paints.filter((p) => isWarmIvory(p.style));
    expect(
      ivory340,
      't=340ms must emit 0 new #FFF6DF ghost-flash paints during active 45ms hitstop',
    ).toEqual(ivory320);

    // At t=385ms (45ms hitstop + 20ms delay): impact_flash, UnitHitFlash, strike_arc & particles fire synchronously!
    dir.update(0.045);
    expect(dir.getUnitTransform('foe_1').hitFlash, 't=385ms unified UnitHitFlash fires').toBeGreaterThan(0);
    expect(impact!.ageMs).toBeCloseTo(0, 4);
    expect(critStrike!.ageMs).toBeCloseTo(0, 4);
    expect(critStrike!.suppressCoreFlare).toBe(false);
    const rec385 = createRecorder();
    dir.draw(rec385.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(rec385, 'c910e9b2 Path A t=385ms');
    const ivory385 = rec385.paints.filter((p) => isWarmIvory(p.style));
    expect(
      ivory385.length,
      't=385ms must draw fresh bright #FFF6DF flash & core flare synchronously with strike_arc',
    ).toBeGreaterThan(ivory340.length);

    // Also verify zero-background-residue canvas at foeFront (lead crit on foe_2 establishes global <3Hz refractory,
    // then same-target foe_1 crit(20ms) + light hit(0ms) at t=320ms): literally 0 #FFF6DF at foeFront at t=340ms!
    const cleanDir = new BattleVfxDirector();
    cleanDir.trigger(
      makeEvent({ id: 'c91_pac_lead', kind: 'crit', sourceId: 'ally_1', targetId: 'foe_2', value: 64 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[1],
        element: 'fire',
        skillTier: 'heavy',
        delayMs: 0,
      },
    );
    cleanDir.update(0.32);
    cleanDir.trigger(
      makeEvent({ id: 'c91_pac_c20', kind: 'crit', sourceId: 'ally_1', targetId: 'foe_1', value: 72 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'metal',
        skillTier: 'heavy',
        delayMs: 20,
      },
    );
    cleanDir.trigger(
      makeEvent({ id: 'c91_pac_l0', kind: 'hit', sourceId: 'ally_2', targetId: 'foe_1', value: 14 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'wood',
        skillTier: 'light',
        delayMs: 0,
      },
    );
    cleanDir.update(0.02); // t=340ms
    expect(cleanDir.getUnitTransform('foe_1').hitFlash).toBe(0);
    const cleanRec340 = createRecorder();
    cleanDir.draw(cleanRec340.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(cleanRec340, 'c910e9b2 Path A clean foeFront t=340ms');
    const foe1Pos = BATTLE_STAGE_SLOTS.foeFront;
    expect(
      cleanRec340.paints.filter(
        (p) => isWarmIvory(p.style) && Math.hypot(p.worldX - foe1Pos.x, p.worldY - foe1Pos.y) <= 120,
      ),
      't=340ms must emit literally 0 #FFF6DF paints near foe_1 before t=385ms landing',
    ).toHaveLength(0);
    cleanDir.update(0.045); // t=385ms
    expect(cleanDir.getUnitTransform('foe_1').hitFlash).toBeGreaterThan(0);
    const cleanRec385 = createRecorder();
    cleanDir.draw(cleanRec385.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(cleanRec385, 'c910e9b2 Path A clean foeFront t=385ms');
    expect(
      cleanRec385.paints.filter(
        (p) => isWarmIvory(p.style) && Math.hypot(p.worldX - foe1Pos.x, p.worldY - foe1Pos.y) <= 120,
      ).length,
      't=385ms must emit bright #FFF6DF paints near foe_1 synchronously',
    ).toBeGreaterThan(0);
  });

  it('RedTeam c910e9b2 [P1 Path B]: same-target t=300ms crit(45ms)+crit(0ms) shifts to -120ms without false suppression, and t=320ms crit(20ms)+crit(0ms) never suffers isSameBeat palette/scale overwrite', () => {
    // Path B1: t=0 crit(0ms, foe_1) -> t=300ms crit(45ms, foe_1) + crit(0ms, foe_1) -> shifts to -120ms (t=420ms)
    const dirB1 = new BattleVfxDirector();
    dirB1.trigger(
      makeEvent({ id: 'c91_pb1_lead', kind: 'crit', sourceId: 'ally_1', targetId: 'foe_1', value: 60 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'heavy',
        delayMs: 0,
      },
    );
    dirB1.update(0.3);

    dirB1.trigger(
      makeEvent({ id: 'c91_pb1_c45', kind: 'crit', sourceId: 'ally_1', targetId: 'foe_1', value: 70 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'metal',
        skillTier: 'heavy',
        delayMs: 45, // target t=345ms >= 334ms
      },
    );
    dirB1.trigger(
      makeEvent({ id: 'c91_pb1_c0', kind: 'crit', sourceId: 'ally_2', targetId: 'foe_1', value: 66 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        skillTier: 'heavy',
        delayMs: 0, // blocked by <3Hz at t=300ms, injects 75ms hitstop -> crit(45ms) shifts to -120ms (t=420ms)
      },
    );

    const b1Internals = getInternals(dirB1);
    const b1Impact = b1Internals.stageEffects.find(
      (e) => e.kind === 'impact_flash' && e.targetId === 'foe_1',
    );
    const b1HitFlash = b1Internals.hitFlashes.find((h) => h.unitId === 'foe_1');
    const b1MetalStrike = b1Internals.stageEffects.find(
      (e) => e.kind === 'strike_arc' && e.targetId === 'foe_1' && e.element === 'metal',
    );
    const b1WaterStrike = b1Internals.stageEffects.find(
      (e) => e.kind === 'strike_arc' && e.targetId === 'foe_1' && e.element === 'water',
    );
    const b1DelayedParticles = (
      dirB1 as unknown as {
        particles: Array<{ active: boolean; ageMs: number; suppressCoreFlare?: boolean }>;
      }
    ).particles.filter((p) => p.active && p.ageMs < 0);

    expect(b1Impact).toBeDefined();
    expect(b1HitFlash).toBeDefined();
    expect(b1MetalStrike).toBeDefined();
    expect(b1WaterStrike).toBeDefined();
    expect(b1Impact!.ageMs, 'Path B1 impact_flash must shift to -120ms (t=420ms)').toBeCloseTo(-120, 4);
    expect(b1HitFlash!.ageMs, 'Path B1 UnitHitFlash must shift to -120ms (t=420ms)').toBeCloseTo(-120, 4);
    expect(b1MetalStrike!.suppressCoreFlare, 'Path B1 shifted crit(45ms) strike_arc must keep core flare').toBe(false);
    expect(
      b1DelayedParticles.every((p) => p.suppressCoreFlare !== true),
      'Path B1 shifted crit(45ms) delayed particles must keep core flare',
    ).toBe(true);
    expect(b1WaterStrike!.suppressCoreFlare, 'Path B1 <3Hz-blocked crit(0ms) strike_arc suppresses core flare').toBe(true);

    // Path B2: t=320ms crit(20ms, foe_1, metal, light) + crit(0ms, foe_1, water, ultimate)
    // Must shift crit(20ms) to -95ms (t=415ms) and NEVER overwrite its element/color/scale via isSameBeat!
    const dirB2 = new BattleVfxDirector();
    dirB2.trigger(
      makeEvent({ id: 'c91_pb2_lead', kind: 'crit', sourceId: 'ally_1', targetId: 'foe_1', value: 60 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'heavy',
        delayMs: 0,
      },
    );
    dirB2.update(0.32);

    dirB2.trigger(
      makeEvent({ id: 'c91_pb2_c20', kind: 'crit', sourceId: 'ally_1', targetId: 'foe_1', value: 52 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'metal',
        skillTier: 'light',
        delayMs: 20, // target t=340ms >= 334ms
      },
    );
    type FlashSnapshot = {
      kind: string;
      targetId: string | null;
      ageMs: number;
      color: string;
      secondaryColor: string;
      element?: ElementId | null;
      scale: number;
      durationMs: number;
    };
    const b2Effects = (dirB2 as unknown as { stageEffects: FlashSnapshot[] }).stageEffects;
    const b2ImpactBefore = b2Effects.find((e) => e.kind === 'impact_flash' && e.targetId === 'foe_1')!;
    const origColor = b2ImpactBefore.color;
    const origSecondaryColor = b2ImpactBefore.secondaryColor;
    const origElement = b2ImpactBefore.element;
    const origScale = b2ImpactBefore.scale;
    const origDurationMs = b2ImpactBefore.durationMs;

    dirB2.trigger(
      makeEvent({ id: 'c91_pb2_c0', kind: 'crit', sourceId: 'ally_2', targetId: 'foe_1', value: 96 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        skillTier: 'ultimate', // higher scale/duration than crit(20ms) — would overwrite if isSameBeat leaked!
        delayMs: 0,
      },
    );

    const b2Flashes = b2Effects.filter((e) => e.kind === 'impact_flash' && e.targetId === 'foe_1');
    expect(b2Flashes).toHaveLength(1);
    const b2ImpactAfter = b2Flashes[0]!;
    expect(b2ImpactAfter.ageMs, 'Path B2 crit(20ms) must shift to -95ms (t=415ms)').toBeCloseTo(-95, 4);
    expect(b2ImpactAfter.element, 'blocked crit(0ms) must not overwrite element').toBe(origElement);
    expect(b2ImpactAfter.color, 'blocked crit(0ms) must not overwrite color').toBe(origColor);
    expect(b2ImpactAfter.secondaryColor, 'blocked crit(0ms) must not overwrite secondaryColor').toBe(origSecondaryColor);
    expect(b2ImpactAfter.scale, 'blocked crit(0ms) must not overwrite scale').toBeCloseTo(origScale, 6);
    expect(b2ImpactAfter.durationMs, 'blocked crit(0ms) must not overwrite durationMs').toBe(origDurationMs);

    // Path B3 (defense-in-depth): even when a later queued flash at t=685ms prevents crit(20ms) from shifting
    // (leaving ageDiff === 20 <= 30ms, isSameBeat === true), <3Hz-blocked crit(0ms) STILL must not overwrite palette/scale!
    const dirB3 = new BattleVfxDirector();
    dirB3.trigger(
      makeEvent({ id: 'c91_pb3_lead', kind: 'crit', sourceId: 'ally_1', targetId: 'foe_1', value: 60 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'heavy',
        delayMs: 0,
      },
    );
    dirB3.update(0.32);
    dirB3.trigger(
      makeEvent({ id: 'c91_pb3_c20', kind: 'crit', sourceId: 'ally_1', targetId: 'foe_1', value: 52 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'metal',
        skillTier: 'light',
        delayMs: 20, // t=340ms
      },
    );
    dirB3.trigger(
      makeEvent({ id: 'c91_pb3_c365', kind: 'crit', sourceId: 'ally_3', targetId: 'foe_3', value: 70 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[1],
        targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[1],
        element: 'earth',
        skillTier: 'heavy',
        delayMs: 365, // t=685ms (345ms after foe_1 -> blocks shifting foe_1 from t=340ms to t=415ms since 270ms < 334ms)
      },
    );
    const b3Effects = (dirB3 as unknown as { stageEffects: FlashSnapshot[] }).stageEffects;
    const b3Impact = b3Effects.find((e) => e.kind === 'impact_flash' && e.targetId === 'foe_1')!;
    const b3OrigSecondary = b3Impact.secondaryColor;
    const b3OrigScale = b3Impact.scale;
    const b3OrigDuration = b3Impact.durationMs;

    dirB3.trigger(
      makeEvent({ id: 'c91_pb3_c0', kind: 'crit', sourceId: 'ally_2', targetId: 'foe_1', value: 96 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        skillTier: 'ultimate',
        delayMs: 0, // <3Hz-blocked pull-forward inside 20ms same-beat window
      },
    );
    expect(b3Impact.ageMs).toBeCloseTo(-20, 4);
    expect(b3Impact.element, 'isSameBeat guard must reject <3Hz-blocked element overwrite').toBe('metal');
    expect(b3Impact.secondaryColor, 'isSameBeat guard must reject <3Hz-blocked color overwrite').toBe(b3OrigSecondary);
    expect(b3Impact.scale, 'isSameBeat guard must reject <3Hz-blocked scale overwrite').toBeCloseTo(b3OrigScale, 6);
    expect(b3Impact.durationMs, 'isSameBeat guard must reject <3Hz-blocked duration overwrite').toBe(b3OrigDuration);
  });

  it('RedTeam f2c73365 [P1]: same-frame hit(delayMs=20, foe_1) followed by crit(delayMs=0, foe_2) preserves t=0ms crit UnitHitFlash, impact_flash & suppressCoreFlare===false without delayed flash reprojection backlash', () => {
    // 1. Primary audit repro: t=0ms light hit(delayMs=20, foe_1) followed in the same frame by crit(delayMs=0, foe_2) (75ms hitstop).
    //    Reprojection of foe_1's delayed UnitHitFlash MUST run AFTER crit registers its t=0ms flashes, so crit's
    //    UnitHitFlash, impact_flash & core flare are never falsely killed by foe_1 being pushed to -95ms.
    const dir = new BattleVfxDirector();
    const foe1Pos = BATTLE_STAGE_SLOTS.foeFront;
    const foe2Pos = BATTLE_STAGE_SLOTS.foeBackSlots[0];
    dir.trigger(
      makeEvent({ id: 'f2c_p1_h20', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 18 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: foe1Pos,
        element: 'wood',
        skillTier: 'light',
        delayMs: 20,
      },
    );
    dir.trigger(
      makeEvent({ id: 'f2c_p1_c0', kind: 'crit', sourceId: 'ally_2', targetId: 'foe_2', value: 78 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        targetPos: foe2Pos,
        element: 'fire',
        skillTier: 'heavy',
        delayMs: 0,
      },
    );

    const internals = getInternals(dir);
    expect(dir.getHitstopRemainingMs()).toBe(VFX_TIMING_MS.hitstopCrit);
    expect(
      dir.getUnitTransform('foe_2').hitFlash,
      't=0ms crit UnitHitFlash on foe_2 must activate immediately',
    ).toBeGreaterThan(0);
    const foe2HitFlash = internals.hitFlashes.find((h) => h.unitId === 'foe_2');
    const foe1HitFlash = internals.hitFlashes.find((h) => h.unitId === 'foe_1');
    const foe2Impact = internals.stageEffects.find(
      (e) => e.kind === 'impact_flash' && e.targetId === 'foe_2',
    );
    const foe2Strike = internals.stageEffects.find(
      (e) => e.kind === 'strike_arc' && e.targetId === 'foe_2',
    );
    expect(foe2HitFlash?.ageMs, 'foe_2 UnitHitFlash must start at t=0ms').toBeCloseTo(0, 4);
    expect(foe2Impact, 't=0ms crit impact_flash on foe_2 must not be killed by foe_1 reprojection').toBeDefined();
    expect(foe2Impact!.ageMs, 'foe_2 impact_flash must start at t=0ms').toBeCloseTo(0, 4);
    expect(
      foe2Strike?.suppressCoreFlare,
      't=0ms crit strike_arc on foe_2 must keep suppressCoreFlare === false',
    ).toBe(false);
    expect(
      foe1HitFlash?.ageMs,
      'foe_1 delayed UnitHitFlash must stay at -20ms (same beat) instead of shifting into (30ms, 334ms) strobe zone (-95ms)',
    ).toBeCloseTo(-20, 4);

    // 2. Heavy hit(delayMs=20, foe_1) followed by crit(delayMs=0, foe_2): crit UnitHitFlash still fires at t=0ms,
    //    foe_1 flashes stay at -20ms (zero 95ms strobe), and foe_1 split-beat strike_arc suppresses core flare.
    const heavyDir = new BattleVfxDirector();
    heavyDir.trigger(
      makeEvent({ id: 'f2c_p1_hv20', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 32 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: foe1Pos,
        element: 'metal',
        skillTier: 'heavy',
        delayMs: 20,
      },
    );
    heavyDir.trigger(
      makeEvent({ id: 'f2c_p1_hvc0', kind: 'crit', sourceId: 'ally_2', targetId: 'foe_2', value: 84 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        targetPos: foe2Pos,
        element: 'fire',
        skillTier: 'heavy',
        delayMs: 0,
      },
    );
    const heavyInternals = getInternals(heavyDir);
    expect(heavyDir.getUnitTransform('foe_2').hitFlash).toBeGreaterThan(0);
    expect(heavyInternals.hitFlashes.find((h) => h.unitId === 'foe_1')?.ageMs).toBeCloseTo(-20, 4);
    expect(
      heavyInternals.stageEffects.find((e) => e.kind === 'impact_flash' && e.targetId === 'foe_1')?.ageMs,
    ).toBeCloseTo(-20, 4);
    expect(
      heavyInternals.stageEffects.find((e) => e.kind === 'strike_arc' && e.targetId === 'foe_1')?.suppressCoreFlare,
    ).toBe(true);

    // 3. Same-order protection on sibling entry points: shield_break, boss_charge_interrupt & echo_discharge
    const breakDir = new BattleVfxDirector();
    breakDir.trigger(
      makeEvent({ id: 'f2c_p1_sb_h20', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 16 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: foe1Pos,
        element: 'wood',
        skillTier: 'light',
        delayMs: 20,
      },
    );
    breakDir.trigger(
      makeEvent({ id: 'f2c_p1_sb_0', kind: 'shield_break', sourceId: 'ally_2', targetId: 'foe_2', value: null }),
      { targetPos: foe2Pos, delayMs: 0 },
    );
    const breakInternals = getInternals(breakDir);
    expect(breakDir.getUnitTransform('foe_2').hitFlash).toBeGreaterThan(0);
    expect(
      breakInternals.stageEffects.find((e) => e.kind === 'impact_flash' && e.targetId === 'foe_2')?.ageMs,
    ).toBeCloseTo(0, 4);
    expect(
      breakInternals.stageEffects.find((e) => e.kind === 'frost_ring' && e.targetId === 'foe_2')?.suppressCoreFlare,
    ).toBe(false);

    const bossDir = new BattleVfxDirector();
    bossDir.trigger(
      makeEvent({ id: 'f2c_p1_bi_h20', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 16 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: foe1Pos,
        element: 'wood',
        skillTier: 'light',
        delayMs: 20,
      },
    );
    bossDir.triggerBossChargeInterrupt('boss_1', foe2Pos, 0, { element: 'fire' });
    const bossInternals = getInternals(bossDir);
    expect(bossDir.getUnitTransform('boss_1').hitFlash).toBeGreaterThan(0);
    expect(
      bossInternals.stageEffects.find((e) => e.kind === 'impact_flash' && e.targetId === 'boss_1')?.ageMs,
    ).toBeCloseTo(0, 4);
    expect(
      bossInternals.stageEffects.find((e) => e.kind === 'boss_interrupt_ring' && e.targetId === 'boss_1')
        ?.suppressCoreFlare,
    ).toBe(false);

    const echoDir = new BattleVfxDirector();
    echoDir.trigger(
      makeEvent({ id: 'f2c_p1_ec_h20', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 16 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: foe1Pos,
        element: 'wood',
        skillTier: 'light',
        delayMs: 20,
      },
    );
    echoDir.trigger(
      makeEvent({ id: 'f2c_p1_ec_0', kind: 'echo_discharge', sourceId: 'ally_2', targetId: 'foe_2', value: 14 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[0], targetPos: foe2Pos, delayMs: 0 },
    );
    expect(echoDir.getUnitTransform('foe_2').hitFlash).toBeGreaterThan(0);
    expect(getInternals(echoDir).hitFlashes.find((h) => h.unitId === 'foe_1')?.ageMs).toBeCloseTo(-20, 4);
  });

  it('RedTeam f2c73365 [P2-1]: impact_flash pull-forward forbids cross-unit bulk pull when trackedId === null and enforces canScheduleUnitHitFlashAt <3Hz check', () => {
    const foe1Pos = BATTLE_STAGE_SLOTS.foeFront;
    const foe2Pos = BATTLE_STAGE_SLOTS.foeBackSlots[0];

    // 1. trackedId === null same-beat pull-forward (20ms -> 0ms with 75ms hitstop so prevRealAgeMs=-95 enters pull block):
    //    untargeted impact_flash pulls to 0ms, but unrelated foe_2 UnitHitFlash MUST NOT be bulk-pulled to 0ms!
    const nullSameBeatDir = new BattleVfxDirector();
    nullSameBeatDir.trigger(
      makeEvent({ id: 'f2c_p21_ns_c20', kind: 'crit', sourceId: 'ally_1', targetId: null, value: 64 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: foe1Pos, element: 'fire', delayMs: 20 },
    );
    nullSameBeatDir.trigger(
      makeEvent({ id: 'f2c_p21_ns_h20', kind: 'hit', sourceId: 'ally_2', targetId: 'foe_2', value: 18 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        targetPos: foe2Pos,
        element: 'wood',
        skillTier: 'light',
        delayMs: 20,
      },
    );
    nullSameBeatDir.trigger(
      makeEvent({ id: 'f2c_p21_ns_c0', kind: 'crit', sourceId: 'ally_1', targetId: null, value: 80 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: foe1Pos, element: 'metal', delayMs: 0 },
    );
    const nsInternals = getInternals(nullSameBeatDir);
    expect(
      nsInternals.stageEffects.find((e) => e.kind === 'impact_flash')?.ageMs,
      'untargeted impact_flash legally pulls forward within <=30ms beat',
    ).toBeCloseTo(0, 4);
    expect(
      nsInternals.hitFlashes.find((h) => h.unitId === 'foe_2')?.ageMs,
      'trackedId === null must NEVER bulk-pull unrelated foe_2 UnitHitFlash to 0ms',
    ).toBeCloseTo(-20, 4);

    // 2. trackedId === null cross-beat (>30ms, 60ms -> 0ms): neither untargeted impact_flash nor foe_2 UnitHitFlash
    //    may be pulled to 0ms (prevents cross-unit bulk pull AND 16.7Hz split strobe).
    const nullCrossBeatDir = new BattleVfxDirector();
    nullCrossBeatDir.trigger(
      makeEvent({ id: 'f2c_p21_nc_c60', kind: 'crit', sourceId: 'ally_1', targetId: null, value: 64 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: foe1Pos, element: 'fire', delayMs: 60 },
    );
    nullCrossBeatDir.trigger(
      makeEvent({ id: 'f2c_p21_nc_h60', kind: 'hit', sourceId: 'ally_2', targetId: 'foe_2', value: 18 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        targetPos: foe2Pos,
        element: 'wood',
        skillTier: 'light',
        delayMs: 60,
      },
    );
    nullCrossBeatDir.trigger(
      makeEvent({ id: 'f2c_p21_nc_c0', kind: 'crit', sourceId: 'ally_1', targetId: null, value: 80 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: foe1Pos, element: 'metal', delayMs: 0 },
    );
    const ncInternals = getInternals(nullCrossBeatDir);
    expect(
      ncInternals.hitFlashes.find((h) => h.unitId === 'foe_2')?.ageMs,
      'trackedId === null must not pull foe_2 UnitHitFlash to 0ms',
    ).toBeCloseTo(-135, 4);
    expect(
      ncInternals.stageEffects.find((e) => e.kind === 'impact_flash')?.ageMs,
      'untargeted impact_flash stays aligned with foe_2 UnitHitFlash at -135ms',
    ).toBeCloseTo(-135, 4);

    // 3. Targeted pull-forward when foe_1's UnitHitFlash is <3Hz blocked (lastShownUnitHitFlashMs('foe_1') = 0 at t=15ms):
    //    pull-forward of impact_flash MUST NOT force-pull foe_1's pending UnitHitFlash past canScheduleUnitHitFlashAt!
    const rateGuardDir = new BattleVfxDirector();
    rateGuardDir.trigger(
      makeEvent({ id: 'f2c_p21_rg_cor', kind: 'corrode_tick', sourceId: null, targetId: 'foe_1', value: 8 }),
      { targetPos: foe1Pos, delayMs: 0 },
    );
    rateGuardDir.trigger(
      makeEvent({ id: 'f2c_p21_rg_c20', kind: 'crit', sourceId: 'ally_1', targetId: 'foe_1', value: 64 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: foe1Pos, element: 'fire', delayMs: 20 },
    );
    rateGuardDir.update(0.015); // t=15ms (within <=30ms global beat anchor, but foe_1 UnitHitFlash <3Hz cooldown active)
    const rgInternals = rateGuardDir as unknown as {
      hitFlashes: Array<{
        unitId: string;
        ageMs: number;
        durationMs: number;
        rawDelayMs?: number;
        syncDelayWithHitstop?: boolean;
      }>;
    };
    // Inject a pending paired UnitHitFlash at -5ms alongside the -5ms impact_flash to directly exercise L2253's <3Hz gate
    rgInternals.hitFlashes.push({
      unitId: 'foe_1',
      ageMs: -5,
      durationMs: VFX_TIMING_MS.hitFlash,
      rawDelayMs: 5,
      syncDelayWithHitstop: true,
    });
    const pendingFoe1Flash = rgInternals.hitFlashes[rgInternals.hitFlashes.length - 1]!;
    rateGuardDir.trigger(
      makeEvent({ id: 'f2c_p21_rg_c0', kind: 'crit', sourceId: 'ally_1', targetId: 'foe_1', value: 88 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: foe1Pos, element: 'metal', delayMs: 0 },
    );
    expect(
      pendingFoe1Flash.ageMs,
      '<3Hz-blocked paired UnitHitFlash must NOT be force-pulled forward to 0ms at t=15ms',
    ).toBeCloseTo(-5, 4);
  });

  it('RedTeam f2c73365 [P2-2]: UnitHitFlash-only split-beat suppression matches targetless light-tier aoe_sweep and suppresses its #FFF6DF core flare', () => {
    const dir = new BattleVfxDirector();
    const allyPos = BATTLE_STAGE_SLOTS.allyFront;
    const foe1Pos = BATTLE_STAGE_SLOTS.foeFront;
    const foe2Pos = BATTLE_STAGE_SLOTS.foeBackSlots[0];

    // Fill 21 priority-4 defeat_ring slots at delayMs=500 (zero flashes, invisible at t=65ms) so that the light-tier
    // advantage AoE's element_projectile(p2), aoe_sweep(p2) & strike_arc(p3) fill the 24-slot stageEffects cap
    // while priority-1 impact_flash is dropped — leaving ONLY UnitHitFlash + targetless aoe_sweep (suppressCoreFlare=false).
    for (let i = 0; i < 21; i += 1) {
      dir.triggerUnitDefeat(`dummy_${i}`, BATTLE_STAGE_SLOTS.foeBackSlots[1], 500, { element: 'earth' });
    }
    dir.trigger(
      makeEvent({
        id: 'f2c_p22_aoe20',
        kind: 'hit',
        sourceId: 'ally_1',
        targetId: 'foe_1',
        value: 28,
        effectiveness: 'advantage',
      }),
      {
        sourcePos: allyPos,
        targetPos: foe1Pos,
        element: 'fire',
        skillTier: 'light',
        isAoe: true,
        aoeTargetCount: 2,
        aoeSpanPos: foe2Pos,
        delayMs: 20,
      },
    );

    const internals = getInternals(dir);
    expect(
      internals.stageEffects.filter((e) => e.kind === 'impact_flash'),
      'precondition: priority-1 impact_flash dropped at 24-slot cap, leaving UnitHitFlash only',
    ).toHaveLength(0);
    const aoeSweep = internals.stageEffects.find((e) => e.kind === 'aoe_sweep');
    expect(aoeSweep, 'targetless light-tier aoe_sweep must be present').toBeDefined();
    expect(aoeSweep!.targetId).toBeNull();
    expect(aoeSweep!.suppressCoreFlare, 'precondition: aoe_sweep starts unsuppressed').toBe(false);
    expect(internals.hitFlashes.find((h) => h.unitId === 'foe_1')?.ageMs).toBeCloseTo(-20, 4);

    // Inject 45ms plain light hitstop at t=0ms (element: null pushes only 1 strike_arc, evicting element_projectile while
    // keeping aoe_sweep live in stageEffects): foe_1's UnitHitFlash cannot shift to -65ms (blocked by dropped-flash clock
    // at 20ms), so split-beat suppression runs strictly from hitFlashes and MUST suppress targetless aoe_sweep!
    dir.trigger(
      makeEvent({ id: 'f2c_p22_lead0', kind: 'hit', sourceId: 'ally_2', targetId: null, value: 12 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[1],
        skillTier: 'light',
        delayMs: 0,
      },
    );

    expect(
      internals.stageEffects.includes(aoeSweep!),
      'aoe_sweep must remain live in stageEffects after lead hit',
    ).toBe(true);
    expect(
      internals.hitFlashes.find((h) => h.unitId === 'foe_1')?.ageMs,
      'foe_1 UnitHitFlash stays at -20ms (unable to reproject)',
    ).toBeCloseTo(-20, 4);
    expect(
      aoeSweep!.suppressCoreFlare,
      'UnitHitFlash-only split-beat suppression must match targetless aoe_sweep and set suppressCoreFlare === true',
    ).toBe(true);

    // Advance to t=65ms when the split-beat aoe_sweep actually lands (45ms hitstop + 20ms delay):
    // verify zero #FFF6DF core flare paints leak on canvas!
    dir.update(0.065);
    expect(aoeSweep!.ageMs).toBeCloseTo(0, 4);
    const rec65 = createRecorder();
    dir.draw(rec65.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(rec65, 'f2c73365 P2-2 split-beat aoe_sweep t=65ms');
    const leakedIvory = rec65.paints.filter((p) => isWarmIvory(p.style));
    expect(
      leakedIvory,
      'suppressed split-beat aoe_sweep must emit 0 #FFF6DF core flare paints at t=65ms',
    ).toHaveLength(0);

    // Fallback check: even if UnitHitFlash lacks stored coords/sourceId, same-beat strike_arc lookup still suppresses aoe_sweep
    const fallbackDir = new BattleVfxDirector();
    for (let i = 0; i < 21; i += 1) {
      fallbackDir.triggerUnitDefeat(`fb_dummy_${i}`, BATTLE_STAGE_SLOTS.foeBackSlots[1], 500, {
        element: 'earth',
      });
    }
    fallbackDir.trigger(
      makeEvent({
        id: 'f2c_p22_fb_aoe20',
        kind: 'hit',
        sourceId: 'ally_1',
        targetId: 'foe_1',
        value: 28,
        effectiveness: 'advantage',
      }),
      {
        sourcePos: allyPos,
        targetPos: foe1Pos,
        element: 'fire',
        skillTier: 'light',
        isAoe: true,
        aoeTargetCount: 2,
        aoeSpanPos: foe2Pos,
        delayMs: 20,
      },
    );
    const fbFlash = (
      fallbackDir as unknown as {
        hitFlashes: Array<{
          unitId: string;
          x?: number;
          y?: number;
          sourceId?: string | null;
          sourceX?: number;
          sourceY?: number;
        }>;
      }
    ).hitFlashes.find((h) => h.unitId === 'foe_1')!;
    delete fbFlash.x;
    delete fbFlash.y;
    delete fbFlash.sourceId;
    delete fbFlash.sourceX;
    delete fbFlash.sourceY;
    const fbAoeSweep = getInternals(fallbackDir).stageEffects.find((e) => e.kind === 'aoe_sweep')!;
    expect(fbAoeSweep.suppressCoreFlare).toBe(false);
    fallbackDir.trigger(
      makeEvent({ id: 'f2c_p22_fb_lead0', kind: 'hit', sourceId: 'ally_2', targetId: null, value: 12 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[1],
        skillTier: 'light',
        delayMs: 0,
      },
    );
    expect(getInternals(fallbackDir).stageEffects.includes(fbAoeSweep)).toBe(true);
    expect(
      fbAoeSweep.suppressCoreFlare,
      'fallback same-beat strike_arc lookup must still suppress targetless aoe_sweep',
    ).toBe(true);
  });

  it('RedTeam f2c73365 R2-B [P2]: cross-caster (30ms, 80ms] pull-forward refreshes sourceId/sourceX/sourceY on impact_flash and paired UnitHitFlash so later hitstop suppresses new-beat targetless aoe_sweep', () => {
    const dir = new BattleVfxDirector();
    const ally1Pos = BATTLE_STAGE_SLOTS.allyFront;
    const ally2Pos = BATTLE_STAGE_SLOTS.allyBackSlots[0];
    const ally3Pos = BATTLE_STAGE_SLOTS.allyBackSlots[1];
    const foe1Pos = BATTLE_STAGE_SLOTS.foeFront;
    const foe2Pos = BATTLE_STAGE_SLOTS.foeBackSlots[0];

    // 1) ally_1 queues AoE crit at delayMs=60 on foe_1
    dir.trigger(
      makeEvent({ id: 'p2_r2b_a1', kind: 'crit', sourceId: 'ally_1', targetId: 'foe_1', value: 60 }),
      {
        sourcePos: ally1Pos,
        targetPos: foe1Pos,
        element: 'fire',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 2,
        aoeSpanPos: foe2Pos,
        delayMs: 60,
      },
    );
    // 2) ally_2 queues AoE crit at delayMs=20 on foe_1 -> pulls impact_flash & UnitHitFlash forward from -60ms to -20ms
    dir.trigger(
      makeEvent({ id: 'p2_r2b_a2', kind: 'crit', sourceId: 'ally_2', targetId: 'foe_1', value: 70 }),
      {
        sourcePos: ally2Pos,
        targetPos: foe1Pos,
        element: 'water',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 2,
        aoeSpanPos: foe2Pos,
        delayMs: 20,
      },
    );
    // 3) ally_3 lands t=0ms crit on foe_2 injecting 75ms hitstop -> -20ms flash cannot shift to -95ms (strobe zone)
    //    so reprojection MUST suppress ally_2's targetless aoe_sweep core flare!
    dir.trigger(
      makeEvent({ id: 'p2_r2b_a3', kind: 'crit', sourceId: 'ally_3', targetId: 'foe_2', value: 85 }),
      {
        sourcePos: ally3Pos,
        targetPos: foe2Pos,
        element: 'metal',
        skillTier: 'heavy',
        delayMs: 0,
      },
    );

    const internals = getInternals(dir);
    const ally2Sweep = internals.stageEffects.find(
      (e) => e.kind === 'aoe_sweep' && (e as unknown as { sourceId?: string | null }).sourceId === 'ally_2',
    );
    expect(ally2Sweep, 'ally_2 targetless aoe_sweep should be present').toBeDefined();
    expect(
      ally2Sweep!.suppressCoreFlare,
      'reprojectSyncedPendingFlashes must suppress ally_2 aoe_sweep after cross-caster pull-forward refreshed sourceId/coords',
    ).toBe(true);
  });

  it('RedTeam b3e4af64 [P1-1]: prior heavy/crit(delayMs=20, foe_1) with pending impact_flash never kills same-frame t=0ms UnitHitFlash on foe_2/boss_1 for echo_discharge, light hit, or reducedStimulus boss_charge_interrupt', () => {
    const foe1Pos = BATTLE_STAGE_SLOTS.foeFront;
    const foe2Pos = BATTLE_STAGE_SLOTS.foeBackSlots[0];

    // 1) heavy hit(delayMs=20, foe_1) + same-frame echo_discharge(delayMs=0, foe_2)
    const echoDir = new BattleVfxDirector();
    echoDir.trigger(
      makeEvent({ id: 'b3e_p1_hv1', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 36 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: foe1Pos,
        element: 'metal',
        skillTier: 'heavy',
        delayMs: 20,
      },
    );
    echoDir.trigger(
      makeEvent({ id: 'b3e_p1_echo2', kind: 'echo_discharge', sourceId: 'ally_2', targetId: 'foe_2', value: 18 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        targetPos: foe2Pos,
        element: 'wood',
        delayMs: 0,
      },
    );
    expect(
      echoDir.getUnitTransform('foe_2').hitFlash,
      'echo_discharge(0ms, foe_2) must retain t=0ms UnitHitFlash despite prior foe_1 heavy(20ms) impact_flash',
    ).toBeGreaterThan(0);

    // 2) crit(delayMs=20, foe_1) + same-frame neutral light hit(delayMs=0, foe_2)
    const lightDir = new BattleVfxDirector();
    lightDir.trigger(
      makeEvent({ id: 'b3e_p1_cr1', kind: 'crit', sourceId: 'ally_1', targetId: 'foe_1', value: 75 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: foe1Pos,
        element: 'fire',
        skillTier: 'heavy',
        delayMs: 20,
      },
    );
    lightDir.trigger(
      makeEvent({ id: 'b3e_p1_lt2', kind: 'hit', sourceId: 'ally_2', targetId: 'foe_2', value: 14 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        targetPos: foe2Pos,
        element: 'earth',
        skillTier: 'light',
        delayMs: 0,
      },
    );
    expect(
      lightDir.getUnitTransform('foe_2').hitFlash,
      'light hit(0ms, foe_2) must retain t=0ms UnitHitFlash despite prior foe_1 crit(20ms) impact_flash',
    ).toBeGreaterThan(0);

    // 3) reducedStimulus: heavy hit(delayMs=20, foe_1) + same-frame triggerBossChargeInterrupt(delayMs=0, boss_1)
    const calmDir = new BattleVfxDirector();
    calmDir.setReducedStimulus(true);
    calmDir.trigger(
      makeEvent({ id: 'b3e_p1_cm1', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 36 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: foe1Pos,
        element: 'metal',
        skillTier: 'heavy',
        delayMs: 20,
      },
    );
    calmDir.triggerBossChargeInterrupt('boss_1', foe2Pos, 0);
    expect(
      calmDir.getUnitTransform('boss_1').hitFlash,
      'reducedStimulus boss_charge_interrupt(0ms, boss_1) must retain t=0ms UnitHitFlash despite prior foe_1 impact_flash',
    ).toBeGreaterThan(0);
  });

  it('RedTeam b3e4af64 [P2-1]: <=30ms cross-caster merge on targetless AoE clears stale sourceId so later hitstop suppresses new-caster aoe_sweep', () => {
    const dir = new BattleVfxDirector();
    const ally1Pos = BATTLE_STAGE_SLOTS.allyFront;
    const ally2Pos = BATTLE_STAGE_SLOTS.allyBackSlots[0];
    const ally3Pos = BATTLE_STAGE_SLOTS.allyBackSlots[1];
    const foe1Pos = BATTLE_STAGE_SLOTS.foeFront;
    const foe2Pos = BATTLE_STAGE_SLOTS.foeBackSlots[0];

    // 1) ally_1 targetless AoE crit at delayMs=20
    dir.trigger(
      makeEvent({ id: 'b3e_p21_a1', kind: 'crit', sourceId: 'ally_1', targetId: null, value: 55 }),
      {
        sourcePos: ally1Pos,
        targetPos: foe1Pos,
        element: 'fire',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 2,
        aoeSpanPos: foe2Pos,
        delayMs: 20,
      },
    );
    // 2) ally_2 targetless AoE crit at delayMs=30 (same-beat <=30ms merge into ally_1's impact_flash!)
    dir.trigger(
      makeEvent({ id: 'b3e_p21_a2', kind: 'crit', sourceId: 'ally_2', targetId: null, value: 65 }),
      {
        sourcePos: ally2Pos,
        targetPos: foe1Pos,
        element: 'water',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 2,
        aoeSpanPos: foe2Pos,
        delayMs: 30,
      },
    );
    // 3) ally_3 lands t=0ms crit on foe_2 injecting 75ms hitstop -> -20ms flash cannot shift to -95ms
    dir.trigger(
      makeEvent({ id: 'b3e_p21_a3', kind: 'crit', sourceId: 'ally_3', targetId: 'foe_2', value: 85 }),
      {
        sourcePos: ally3Pos,
        targetPos: foe2Pos,
        element: 'metal',
        skillTier: 'heavy',
        delayMs: 0,
      },
    );

    const internals = getInternals(dir);
    const ally2Sweep = internals.stageEffects.find(
      (e) => e.kind === 'aoe_sweep' && (e as unknown as { sourceId?: string | null }).sourceId === 'ally_2',
    );
    expect(ally2Sweep, 'ally_2 targetless aoe_sweep should be present').toBeDefined();
    expect(
      ally2Sweep!.suppressCoreFlare,
      '<=30ms cross-caster merge must clear conflicting sourceId so later hitstop suppresses ally_2 aoe_sweep',
    ).toBe(true);
  });

  it('RedTeam b3e4af64 [P2-A1]: 3-caster <=30ms targetless AoE merge preserves conflict state without backfilling 3rd caster sourceId so later hitstop suppresses all three aoe_sweep core flares, while >30ms pull-forward resets conflict state', () => {
    const ally1Pos = BATTLE_STAGE_SLOTS.allyFront;
    const ally2Pos = BATTLE_STAGE_SLOTS.allyBackSlots[0];
    const ally3Pos = BATTLE_STAGE_SLOTS.allyBackSlots[1];
    const ally4Pos: Point2D = { x: 310, y: 360 };
    const foe1Pos = BATTLE_STAGE_SLOTS.foeFront;
    const foe2Pos = BATTLE_STAGE_SLOTS.foeBackSlots[0];

    // 1) Same-beat 3-caster <=30ms merge: ally_1@20ms + ally_2@20ms + ally_3@20ms targetless AoE crits
    //    + ally_4@0ms injecting 75ms hitstop. Without hasConflictingSources, ally_3 backfills existing.sourceId='ally_3',
    //    causing sourceIdConflict to skip suppressing ally_1 & ally_2's aoe_sweep!
    const dir = new BattleVfxDirector();
    dir.trigger(
      makeEvent({ id: 'b3e_p2a1_a1', kind: 'crit', sourceId: 'ally_1', targetId: null, value: 55 }),
      {
        sourcePos: ally1Pos,
        targetPos: foe1Pos,
        element: 'fire',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 2,
        aoeSpanPos: foe2Pos,
        delayMs: 20,
      },
    );
    dir.trigger(
      makeEvent({ id: 'b3e_p2a1_a2', kind: 'crit', sourceId: 'ally_2', targetId: null, value: 60 }),
      {
        sourcePos: ally2Pos,
        targetPos: foe1Pos,
        element: 'water',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 2,
        aoeSpanPos: foe2Pos,
        delayMs: 20,
      },
    );
    dir.trigger(
      makeEvent({ id: 'b3e_p2a1_a3', kind: 'crit', sourceId: 'ally_3', targetId: null, value: 65 }),
      {
        sourcePos: ally3Pos,
        targetPos: foe1Pos,
        element: 'wood',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 2,
        aoeSpanPos: foe2Pos,
        delayMs: 20,
      },
    );

    const internals = getInternals(dir);
    const sweepsByCaster = (['ally_1', 'ally_2', 'ally_3'] as const).map((casterId) => ({
      casterId,
      sweep: internals.stageEffects.find(
        (e) => e.kind === 'aoe_sweep' && (e as unknown as { sourceId?: string | null }).sourceId === casterId,
      ),
    }));
    for (const { casterId, sweep } of sweepsByCaster) {
      expect(sweep, `${casterId} targetless aoe_sweep should be present`).toBeDefined();
      expect(
        sweep!.suppressCoreFlare,
        `precondition: ${casterId} aoe_sweep starts unsuppressed before 0ms hitstop`,
      ).toBe(false);
    }

    // ally_4@0ms crit injects 75ms hitstop -> -20ms merged impact_flash cannot shift to -95ms
    dir.trigger(
      makeEvent({ id: 'b3e_p2a1_a4', kind: 'crit', sourceId: 'ally_4', targetId: 'foe_2', value: 85 }),
      {
        sourcePos: ally4Pos,
        targetPos: foe2Pos,
        element: 'metal',
        skillTier: 'heavy',
        delayMs: 0,
      },
    );

    expect(
      Object.fromEntries(sweepsByCaster.map(({ casterId, sweep }) => [casterId, sweep!.suppressCoreFlare])),
      '3-caster <=30ms merge must suppress all three aoe_sweep core flares under 75ms hitstop',
    ).toEqual({ ally_1: true, ally_2: true, ally_3: true });

    // Advance to t=175ms (75ms ally_4 hitstop + 20ms delay + 75ms ally_1..3 crit hitstop + 5ms active):
    // the t=20ms impact_flash (durationMs=145, ended at t=165ms) is gone while all 3 split-beat aoe_sweeps are
    // actively rendering at ageMs=5ms — zero #FFF6DF core flare paints may leak at foe1Pos!
    dir.update(0.175);
    for (const { casterId, sweep } of sweepsByCaster) {
      expect(sweep!.ageMs, `${casterId} aoe_sweep must be actively rendering at t=175ms`).toBeCloseTo(5, 4);
    }
    const rec175 = createRecorder();
    dir.draw(rec175.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(rec175, 'b3e4af64 P2-A1 3-caster split-beat aoe_sweep t=175ms');
    const leakedIvoryAtFoe1 = rec175.paints.filter(
      (p) => isWarmIvory(p.style) && Math.hypot(p.worldX - foe1Pos.x, p.worldY - foe1Pos.y) <= 24,
    );
    expect(
      leakedIvoryAtFoe1,
      'all 3 suppressed split-beat aoe_sweeps must emit 0 #FFF6DF core flare paints at foe1Pos at t=175ms',
    ).toHaveLength(0);

    // 2) Staggered 3rd caster (ally_1@20ms + ally_2@20ms + ally_3@25ms + ally_4@0ms) also keeps conflict state
    const stagDir = new BattleVfxDirector();
    stagDir.trigger(
      makeEvent({ id: 'b3e_p2a1_st_a1', kind: 'crit', sourceId: 'ally_1', targetId: null, value: 55 }),
      {
        sourcePos: ally1Pos,
        targetPos: foe1Pos,
        element: 'fire',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 2,
        aoeSpanPos: foe2Pos,
        delayMs: 20,
      },
    );
    stagDir.trigger(
      makeEvent({ id: 'b3e_p2a1_st_a2', kind: 'crit', sourceId: 'ally_2', targetId: null, value: 60 }),
      {
        sourcePos: ally2Pos,
        targetPos: foe1Pos,
        element: 'water',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 2,
        aoeSpanPos: foe2Pos,
        delayMs: 20,
      },
    );
    stagDir.trigger(
      makeEvent({ id: 'b3e_p2a1_st_a3', kind: 'crit', sourceId: 'ally_3', targetId: null, value: 65 }),
      {
        sourcePos: ally3Pos,
        targetPos: foe1Pos,
        element: 'wood',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 2,
        aoeSpanPos: foe2Pos,
        delayMs: 25,
      },
    );
    stagDir.trigger(
      makeEvent({ id: 'b3e_p2a1_st_a4', kind: 'crit', sourceId: 'ally_4', targetId: 'foe_2', value: 85 }),
      {
        sourcePos: ally4Pos,
        targetPos: foe2Pos,
        element: 'metal',
        skillTier: 'heavy',
        delayMs: 0,
      },
    );
    const stagInternals = getInternals(stagDir);
    for (const casterId of ['ally_1', 'ally_2', 'ally_3'] as const) {
      const sweep = stagInternals.stageEffects.find(
        (e) => e.kind === 'aoe_sweep' && (e as unknown as { sourceId?: string | null }).sourceId === casterId,
      );
      expect(sweep, `staggered ${casterId} targetless aoe_sweep should be present`).toBeDefined();
      expect(
        sweep!.suppressCoreFlare,
        `staggered 3-caster merge must suppress ${casterId} aoe_sweep`,
      ).toBe(true);
    }

    // 3) <=30ms pull-forward branch (L2325): ally_1@210ms + ally_2@205ms + ally_3@200ms (syncDelayWithHitstop=false)
    //    sets hasConflictingSources=true on 2nd caster and refuses to backfill sourceId='ally_3' on 3rd caster
    const pullDir = new BattleVfxDirector();
    pullDir.trigger(
      makeEvent({ id: 'b3e_p2a1_pf_a1', kind: 'crit', sourceId: 'ally_1', targetId: null, value: 55 }),
      {
        sourcePos: ally1Pos,
        targetPos: foe1Pos,
        element: 'fire',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 2,
        aoeSpanPos: foe2Pos,
        delayMs: 210,
      },
    );
    pullDir.trigger(
      makeEvent({ id: 'b3e_p2a1_pf_a2', kind: 'crit', sourceId: 'ally_2', targetId: null, value: 60 }),
      {
        sourcePos: ally2Pos,
        targetPos: foe1Pos,
        element: 'water',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 2,
        aoeSpanPos: foe2Pos,
        delayMs: 205,
      },
    );
    pullDir.trigger(
      makeEvent({ id: 'b3e_p2a1_pf_a3', kind: 'crit', sourceId: 'ally_3', targetId: null, value: 65 }),
      {
        sourcePos: ally3Pos,
        targetPos: foe1Pos,
        element: 'wood',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 2,
        aoeSpanPos: foe2Pos,
        delayMs: 200,
      },
    );
    const pullFlash = getInternals(pullDir).stageEffects.find(
      (e) => e.kind === 'impact_flash',
    ) as unknown as { sourceId?: string | null; hasConflictingSources?: boolean } | undefined;
    expect(pullFlash, '<=30ms pull-forward merged impact_flash must exist').toBeDefined();
    expect(pullFlash!.sourceId).toBeNull();
    expect(pullFlash!.hasConflictingSources).toBe(true);

    // 4) >30ms full pull-forward resets hasConflictingSources back to false for the new single-caster beat
    //    AND suppresses both superseded casters' aoe_sweeps (ally_1 & ally_2 at 60ms) with 0 #FFF6DF leaks at foe1Pos.
    const resetDir = new BattleVfxDirector();
    resetDir.trigger(
      makeEvent({ id: 'b3e_p2a1_rst_a1', kind: 'crit', sourceId: 'ally_1', targetId: null, value: 55 }),
      {
        sourcePos: ally1Pos,
        targetPos: foe1Pos,
        element: 'fire',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 2,
        aoeSpanPos: foe2Pos,
        delayMs: 60,
      },
    );
    resetDir.trigger(
      makeEvent({ id: 'b3e_p2a1_rst_a2', kind: 'crit', sourceId: 'ally_2', targetId: null, value: 60 }),
      {
        sourcePos: ally2Pos,
        targetPos: foe1Pos,
        element: 'water',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 2,
        aoeSpanPos: foe2Pos,
        delayMs: 60,
      },
    );
    // ally_3 at delayMs=20 pulls the merged flash forward by 40ms (>30ms), resetting to new-beat single caster 'ally_3'
    resetDir.trigger(
      makeEvent({ id: 'b3e_p2a1_rst_a3', kind: 'crit', sourceId: 'ally_3', targetId: null, value: 65 }),
      {
        sourcePos: ally3Pos,
        targetPos: foe1Pos,
        element: 'wood',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 2,
        aoeSpanPos: foe2Pos,
        delayMs: 20,
      },
    );
    const resetStageEffects = getInternals(resetDir).stageEffects as unknown as Array<{
      kind: string;
      x: number;
      y: number;
      ageMs: number;
      durationMs: number;
      sourceId?: string | null;
      hasConflictingSources?: boolean;
      suppressCoreFlare?: boolean;
    }>;
    const resetFlash = resetStageEffects.find(
      (e) => e.kind === 'impact_flash' && Math.abs(e.x - foe1Pos.x) <= 24,
    );
    expect(resetFlash, 'merged impact_flash at foe1Pos must exist after >30ms pull-forward').toBeDefined();
    expect(resetFlash!.sourceId).toBe('ally_3');
    expect(resetFlash!.hasConflictingSources).toBe(false);

    // RedTeam 9568a795 [P1]: BOTH superseded casters' aoe_sweeps (ally_1 and ally_2 at 60ms) MUST be suppressed
    // when ally_3@20ms pulls their hasConflictingSources merged flash forward by >30ms, while ally_3@20ms stays active.
    const resetSweeps = resetStageEffects.filter((e) => e.kind === 'aoe_sweep');
    const sweepByCaster = Object.fromEntries(
      resetSweeps.map((s) => [s.sourceId ?? 'unknown', s.suppressCoreFlare === true]),
    );
    expect(
      sweepByCaster,
      '>30ms pull-forward over hasConflictingSources flash must suppress superseded ally_1 & ally_2 aoe_sweeps while keeping ally_3 unsuppressed',
    ).toEqual({
      ally_1: true,
      ally_2: true,
      ally_3: false,
    });

    // Behavioral render check: step through ally_3@20ms beat until ally_3's unsuppressed flash/strike/sweep
    // expire while superseded ally_1/ally_2 aoe_sweeps are still actively rendering (40ms tail window),
    // confirming 0 #FFF6DF core-flare paints leak near foe1Pos.
    let observedSupersededOnlyWindow = false;
    let resetPeakIvoryAtFoe1 = 0;
    for (let step = 0; step < 50; step++) {
      resetDir.update(0.016);
      const liveEffects = getInternals(resetDir).stageEffects as unknown as Array<{
        kind: string;
        x: number;
        ageMs: number;
        durationMs: number;
        sourceId?: string | null;
        element?: string | null;
      }>;
      const activeSuperseded = liveEffects.filter(
        (e) =>
          e.kind === 'aoe_sweep' &&
          (e.sourceId === 'ally_1' || e.sourceId === 'ally_2') &&
          e.ageMs >= 0 &&
          e.ageMs < e.durationMs,
      );
      const activeAlly3 = liveEffects.some(
        (e) =>
          (e.kind === 'impact_flash' ||
            ((e.kind === 'aoe_sweep' ||
              e.kind === 'strike_arc' ||
              e.kind === 'element_projectile') &&
              (e.sourceId === 'ally_3' || e.element === 'wood'))) &&
          e.ageMs >= 0 &&
          e.ageMs < e.durationMs,
      );
      if (activeSuperseded.length > 0 && !activeAlly3) {
        observedSupersededOnlyWindow = true;
        const recSup = createRecorder();
        resetDir.draw(recSup.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        assertCleanCanvas(recSup, `b3e4af64 P2-A1 resetDir superseded step=${step}`);
        const leaked = recSup.paints.filter(
          (p) => isWarmIvory(p.style) && Math.hypot(p.worldX - foe1Pos.x, p.worldY - foe1Pos.y) <= 24,
        );
        resetPeakIvoryAtFoe1 += leaked.length;
      }
    }
    expect(
      observedSupersededOnlyWindow,
      'Must observe superseded ally_1/ally_2 aoe_sweep active window after ally_3 flash/strike/sweep expire',
    ).toBe(true);
    expect(
      resetPeakIvoryAtFoe1,
      'Superseded ally_1/ally_2 aoe_sweeps must emit 0 #FFF6DF paints near foe1Pos after >30ms pull-forward',
    ).toBe(0);

    // Also probe superseded ally_1/ally_2 aoe_sweep PEAK onset directly (ally_3@20ms non-AoE heavy hit has
    // 0 hitstop and shorter strike duration, so ally_1/ally_2 sweeps activate cleanly without ally_3 AoE overlap).
    const peakDir = new BattleVfxDirector();
    peakDir.trigger(
      makeEvent({ id: 'b3e_p2a1_pk_a1', kind: 'crit', sourceId: 'ally_1', targetId: null, value: 55 }),
      {
        sourcePos: ally1Pos,
        targetPos: foe1Pos,
        element: 'fire',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 2,
        aoeSpanPos: foe2Pos,
        delayMs: 60,
      },
    );
    peakDir.trigger(
      makeEvent({ id: 'b3e_p2a1_pk_a2', kind: 'crit', sourceId: 'ally_2', targetId: null, value: 60 }),
      {
        sourcePos: ally2Pos,
        targetPos: foe1Pos,
        element: 'water',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 2,
        aoeSpanPos: foe2Pos,
        delayMs: 60,
      },
    );
    peakDir.trigger(
      makeEvent({ id: 'b3e_p2a1_pk_a3', kind: 'hit', sourceId: 'ally_3', targetId: null, value: 65 }),
      {
        sourcePos: ally3Pos,
        targetPos: foe1Pos,
        element: 'earth',
        skillTier: 'heavy',
        delayMs: 20,
      },
    );
    // Advance to t=215ms (past ally_3@20ms impact_flash 145ms + earth strike; ally_1/ally_2 sweeps at peak ageMs~5ms)
    peakDir.update(0.215);
    const peakSweeps = (
      getInternals(peakDir).stageEffects as unknown as Array<{
        kind: string;
        sourceId?: string | null;
        ageMs: number;
        durationMs: number;
        suppressCoreFlare?: boolean;
      }>
    ).filter((e) => e.kind === 'aoe_sweep');
    expect(peakSweeps).toHaveLength(2);
    for (const s of peakSweeps) {
      expect(s.suppressCoreFlare).toBe(true);
      expect(s.ageMs).toBeGreaterThanOrEqual(0);
      expect(s.ageMs).toBeLessThan(60);
    }
    const recPeak = createRecorder();
    peakDir.draw(recPeak.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(recPeak, 'b3e4af64 P2-A1 peakDir superseded aoe_sweep onset');
    const leakedPeakIvory = recPeak.paints.filter(
      (p) => isWarmIvory(p.style) && Math.hypot(p.worldX - foe1Pos.x, p.worldY - foe1Pos.y) <= 24,
    );
    expect(
      leakedPeakIvory,
      'Superseded ally_1 & ally_2 aoe_sweeps must emit 0 #FFF6DF core flare paints at peak onset',
    ).toHaveLength(0);
  });

  it('RedTeam 56ece27e [P1 #1a]: >30ms pull-forward and <=30ms hitstop split-beat over merged multi-caster flash never falsely suppress unrelated caster_D aoe_sweep touching foe1Pos', () => {
    const ally1Pos = BATTLE_STAGE_SLOTS.allyFront;
    const ally2Pos = BATTLE_STAGE_SLOTS.allyBackSlots[0];
    const ally3Pos = BATTLE_STAGE_SLOTS.allyBackSlots[1];
    const casterDPos: Point2D = { x: 310, y: 360 };
    const foe1Pos = BATTLE_STAGE_SLOTS.foeFront;
    const foe2Pos = BATTLE_STAGE_SLOTS.foeBackSlots[0];
    const foe3Pos = BATTLE_STAGE_SLOTS.foeBackSlots[1];

    // 1) Pure public API (>30ms pull-forward): ally_1@60ms + ally_2@60ms merge at foe1Pos,
    //    unrelated caster_D@400ms casts AoE spanning foe1Pos<->foe2Pos (organically suppressCoreFlare=false),
    //    6 resisted light hits at 25..40ms (+ ally_3@20ms's own 45ms hitstop = 7x45ms = 315ms) push
    //    ally_1+ally_2's prevRealAgeMs to -375ms (within 30ms of -400ms), then ally_3@20ms pulls foe1Pos forward >30ms.
    const pubDir = new BattleVfxDirector();
    pubDir.trigger(
      makeEvent({ id: 'rt56_a1_pub_a1', kind: 'crit', sourceId: 'ally_1', targetId: null, value: 55 }),
      {
        sourcePos: ally1Pos,
        targetPos: foe1Pos,
        element: 'fire',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 2,
        aoeSpanPos: foe2Pos,
        delayMs: 60,
      },
    );
    pubDir.trigger(
      makeEvent({ id: 'rt56_a1_pub_a2', kind: 'crit', sourceId: 'ally_2', targetId: null, value: 60 }),
      {
        sourcePos: ally2Pos,
        targetPos: foe1Pos,
        element: 'water',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 2,
        aoeSpanPos: foe2Pos,
        delayMs: 60,
      },
    );
    pubDir.trigger(
      makeEvent({ id: 'rt56_a1_pub_d', kind: 'crit', sourceId: 'caster_D', targetId: null, value: 70 }),
      {
        sourcePos: casterDPos,
        targetPos: foe2Pos,
        element: 'wood',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 2,
        aoeSpanPos: foe1Pos,
        delayMs: 400,
      },
    );
    for (let k = 0; k < 6; k += 1) {
      pubDir.trigger(
        makeEvent({
          id: `rt56_a1_pub_res_${k}`,
          kind: 'hit',
          sourceId: 'ally_3',
          targetId: null,
          value: 6,
          effectiveness: 'disadvantage',
        }),
        {
          sourcePos: ally3Pos,
          targetPos: foe3Pos,
          skillTier: 'light',
          delayMs: 25 + k * 3,
        },
      );
    }

    const pubEffects = getInternals(pubDir).stageEffects as unknown as Array<{
      kind: string;
      sourceId?: string | null;
      suppressCoreFlare?: boolean;
      ageMs: number;
    }>;
    const pubCasterDSweep = pubEffects.find(
      (e) => e.kind === 'aoe_sweep' && e.sourceId === 'caster_D',
    );
    expect(pubCasterDSweep, 'precondition: caster_D@400ms aoe_sweep must exist').toBeDefined();
    expect(
      pubCasterDSweep!.suppressCoreFlare,
      'precondition: caster_D@400ms aoe_sweep starts organically unsuppressed',
    ).toBe(false);

    // Pull ally_1+ally_2 merged flash forward by >30ms via ally_3@20ms
    pubDir.trigger(
      makeEvent({ id: 'rt56_a1_pub_a3', kind: 'hit', sourceId: 'ally_3', targetId: null, value: 65 }),
      {
        sourcePos: ally3Pos,
        targetPos: foe1Pos,
        element: 'earth',
        skillTier: 'heavy',
        delayMs: 20,
      },
    );
    expect(
      pubCasterDSweep!.suppressCoreFlare,
      'unrelated caster_D aoe_sweep touching foe1Pos MUST NOT be falsely suppressed by >30ms pull-forward over ally_1+ally_2 merged flash',
    ).toBe(false);
    for (const cid of ['ally_1', 'ally_2'] as const) {
      const s = pubEffects.find((e) => e.kind === 'aoe_sweep' && e.sourceId === cid);
      expect(s?.suppressCoreFlare, `superseded ${cid} aoe_sweep must still be suppressed`).toBe(true);
    }

    // 2) Direct same-60ms beat check on >30ms pull-forward: unrelated caster_D@60ms touching foe1Pos
    const sameBeatDir = new BattleVfxDirector();
    sameBeatDir.trigger(
      makeEvent({ id: 'rt56_a2_a1', kind: 'crit', sourceId: 'ally_1', targetId: null, value: 55 }),
      {
        sourcePos: ally1Pos,
        targetPos: foe1Pos,
        element: 'fire',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 2,
        aoeSpanPos: foe2Pos,
        delayMs: 60,
      },
    );
    sameBeatDir.trigger(
      makeEvent({ id: 'rt56_a2_a2', kind: 'crit', sourceId: 'ally_2', targetId: null, value: 60 }),
      {
        sourcePos: ally2Pos,
        targetPos: foe1Pos,
        element: 'water',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 2,
        aoeSpanPos: foe2Pos,
        delayMs: 60,
      },
    );
    sameBeatDir.trigger(
      makeEvent({ id: 'rt56_a2_d', kind: 'crit', sourceId: 'caster_D', targetId: null, value: 70 }),
      {
        sourcePos: casterDPos,
        targetPos: foe2Pos,
        element: 'wood',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 2,
        aoeSpanPos: foe1Pos,
        delayMs: 60,
      },
    );
    const sameBeatEffects = getInternals(sameBeatDir).stageEffects as unknown as Array<{
      kind: string;
      sourceId?: string | null;
      suppressCoreFlare?: boolean;
    }>;
    const sameBeatCasterDSweep = sameBeatEffects.find(
      (e) => e.kind === 'aoe_sweep' && e.sourceId === 'caster_D',
    )!;
    expect(sameBeatCasterDSweep).toBeDefined();
    sameBeatCasterDSweep.suppressCoreFlare = false;
    sameBeatDir.trigger(
      makeEvent({ id: 'rt56_a2_a3', kind: 'hit', sourceId: 'ally_3', targetId: null, value: 65 }),
      {
        sourcePos: ally3Pos,
        targetPos: foe1Pos,
        element: 'earth',
        skillTier: 'heavy',
        delayMs: 20,
      },
    );
    expect(
      sameBeatCasterDSweep.suppressCoreFlare,
      'same-60ms beat unrelated caster_D aoe_sweep touching foe1Pos MUST NOT be falsely suppressed',
    ).toBe(false);
    expect(
      sameBeatEffects.find((e) => e.kind === 'aoe_sweep' && e.sourceId === 'ally_1')?.suppressCoreFlare,
    ).toBe(true);
    expect(
      sameBeatEffects.find((e) => e.kind === 'aoe_sweep' && e.sourceId === 'ally_2')?.suppressCoreFlare,
    ).toBe(true);

    // 3) <=30ms hitstop split-beat reprojection also keeps unrelated caster_D unsuppressed
    const splitDir = new BattleVfxDirector();
    splitDir.trigger(
      makeEvent({ id: 'rt56_a3_a1', kind: 'crit', sourceId: 'ally_1', targetId: null, value: 55 }),
      {
        sourcePos: ally1Pos,
        targetPos: foe1Pos,
        element: 'fire',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 2,
        aoeSpanPos: foe2Pos,
        delayMs: 20,
      },
    );
    splitDir.trigger(
      makeEvent({ id: 'rt56_a3_a2', kind: 'crit', sourceId: 'ally_2', targetId: null, value: 60 }),
      {
        sourcePos: ally2Pos,
        targetPos: foe1Pos,
        element: 'water',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 2,
        aoeSpanPos: foe2Pos,
        delayMs: 20,
      },
    );
    splitDir.trigger(
      makeEvent({ id: 'rt56_a3_d', kind: 'crit', sourceId: 'caster_D', targetId: null, value: 70 }),
      {
        sourcePos: casterDPos,
        targetPos: foe2Pos,
        element: 'wood',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 2,
        aoeSpanPos: foe1Pos,
        delayMs: 20,
      },
    );
    const splitEffects = getInternals(splitDir).stageEffects as unknown as Array<{
      kind: string;
      sourceId?: string | null;
      suppressCoreFlare?: boolean;
    }>;
    const splitCasterDSweep = splitEffects.find(
      (e) => e.kind === 'aoe_sweep' && e.sourceId === 'caster_D',
    )!;
    expect(splitCasterDSweep).toBeDefined();
    splitCasterDSweep.suppressCoreFlare = false;
    splitDir.trigger(
      makeEvent({ id: 'rt56_a3_lead', kind: 'crit', sourceId: 'ally_3', targetId: 'foe_2', value: 85 }),
      {
        sourcePos: ally3Pos,
        targetPos: foe2Pos,
        element: 'earth',
        skillTier: 'heavy',
        delayMs: 0,
      },
    );
    expect(
      splitCasterDSweep.suppressCoreFlare,
      '<=30ms hitstop split-beat reprojection over merged flash MUST NOT falsely suppress unrelated caster_D aoe_sweep',
    ).toBe(false);
    expect(
      splitEffects.find((e) => e.kind === 'aoe_sweep' && e.sourceId === 'ally_1')?.suppressCoreFlare,
    ).toBe(true);
    expect(
      splitEffects.find((e) => e.kind === 'aoe_sweep' && e.sourceId === 'ally_2')?.suppressCoreFlare,
    ).toBe(true);
  });

  it('RedTeam 56ece27e [P1 #1b]: Caster A superseded 3-target aoe_sweep with merged flash on middle target (>36px from both endpoints) is suppressed on both >30ms pull-forward and <=30ms hitstop split-beat', () => {
    const ally1Pos = BATTLE_STAGE_SLOTS.allyFront;
    const ally2Pos = BATTLE_STAGE_SLOTS.allyBackSlots[0];
    const ally3Pos = BATTLE_STAGE_SLOTS.allyBackSlots[1];
    const foeNearPos = BATTLE_STAGE_SLOTS.foeFront;
    const foeMidPos = BATTLE_STAGE_SLOTS.foeBackSlots[0];
    const foeFarPos = BATTLE_STAGE_SLOTS.foeBackSlots[1];

    // 1) >30ms pull-forward path
    const pullDir = new BattleVfxDirector();
    // ally_1 hits middle target first (owns impact_flash at foeMidPos), then near target (coalesces aoe_sweep
    // endpoints to foeNearPos..foeFarPos, both >180px away from foeMidPos!)
    pullDir.trigger(
      makeEvent({ id: 'rt56_b1_a1_mid', kind: 'crit', sourceId: 'ally_1', targetId: null, value: 55 }),
      {
        sourcePos: ally1Pos,
        targetPos: foeMidPos,
        element: 'fire',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 3,
        aoeSpanPos: foeFarPos,
        delayMs: 60,
      },
    );
    pullDir.trigger(
      makeEvent({ id: 'rt56_b1_a1_near', kind: 'crit', sourceId: 'ally_1', targetId: null, value: 55 }),
      {
        sourcePos: ally1Pos,
        targetPos: foeNearPos,
        element: 'fire',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 3,
        aoeSpanPos: foeFarPos,
        delayMs: 60,
      },
    );
    // ally_2 merges into foeMidPos impact_flash within <=30ms
    pullDir.trigger(
      makeEvent({ id: 'rt56_b1_a2', kind: 'crit', sourceId: 'ally_2', targetId: null, value: 60 }),
      {
        sourcePos: ally2Pos,
        targetPos: foeMidPos,
        element: 'water',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 2,
        aoeSpanPos: foeFarPos,
        delayMs: 60,
      },
    );

    const pullEffects = getInternals(pullDir).stageEffects as unknown as Array<{
      kind: string;
      sourceId?: string | null;
      x: number;
      y: number;
      spanX?: number;
      spanY?: number;
      ageMs: number;
      suppressCoreFlare?: boolean;
    }>;
    const pullAlly1Sweep = pullEffects.find(
      (e) => e.kind === 'aoe_sweep' && e.sourceId === 'ally_1',
    )!;
    expect(pullAlly1Sweep, 'precondition: ally_1 3-target aoe_sweep must exist').toBeDefined();
    expect(pullAlly1Sweep.suppressCoreFlare, 'precondition: starts unsuppressed').toBe(false);
    expect(Math.hypot(pullAlly1Sweep.x - foeMidPos.x, pullAlly1Sweep.y - foeMidPos.y)).toBeGreaterThan(36);
    expect(
      Math.hypot(
        (pullAlly1Sweep.spanX ?? Number.NaN) - foeMidPos.x,
        (pullAlly1Sweep.spanY ?? Number.NaN) - foeMidPos.y,
      ),
    ).toBeGreaterThan(36);

    // ally_3@20ms pulls foeMidPos merged flash forward by >30ms
    pullDir.trigger(
      makeEvent({ id: 'rt56_b1_a3', kind: 'hit', sourceId: 'ally_3', targetId: null, value: 65 }),
      {
        sourcePos: ally3Pos,
        targetPos: foeMidPos,
        element: 'earth',
        skillTier: 'heavy',
        delayMs: 20,
      },
    );
    expect(
      pullAlly1Sweep.suppressCoreFlare,
      'ally_1 3-target aoe_sweep (middle target >36px from endpoints) MUST be suppressed on >30ms pull-forward',
    ).toBe(true);
    expect(
      pullEffects.find((e) => e.kind === 'aoe_sweep' && e.sourceId === 'ally_2')?.suppressCoreFlare,
      'ally_2 aoe_sweep must also be suppressed',
    ).toBe(true);

    // Behavioral render check at peak onset of superseded sweeps (after ally_3@20ms flash expires)
    pullDir.update(0.215);
    expect(pullAlly1Sweep.ageMs).toBeGreaterThanOrEqual(0);
    expect(pullAlly1Sweep.ageMs).toBeLessThan(60);
    const recPull = createRecorder();
    pullDir.draw(recPull.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(recPull, '56ece27e P1 #1b 3-target pull-forward sweep onset');
    const leakedPullIvory = recPull.paints.filter(
      (p) =>
        isWarmIvory(p.style) &&
        (Math.hypot(p.worldX - foeNearPos.x, p.worldY - foeNearPos.y) <= 40 ||
          Math.hypot(p.worldX - foeMidPos.x, p.worldY - foeMidPos.y) <= 40 ||
          Math.hypot(p.worldX - foeFarPos.x, p.worldY - foeFarPos.y) <= 40),
    );
    expect(
      leakedPullIvory,
      'Superseded 3-target ally_1 aoe_sweep must emit 0 #FFF6DF paints across near/mid/far targets',
    ).toHaveLength(0);

    // 2) <=30ms hitstop split-beat reprojection path
    const splitDir = new BattleVfxDirector();
    splitDir.trigger(
      makeEvent({ id: 'rt56_b2_a1_mid', kind: 'crit', sourceId: 'ally_1', targetId: null, value: 55 }),
      {
        sourcePos: ally1Pos,
        targetPos: foeMidPos,
        element: 'fire',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 3,
        aoeSpanPos: foeFarPos,
        delayMs: 20,
      },
    );
    splitDir.trigger(
      makeEvent({ id: 'rt56_b2_a1_near', kind: 'crit', sourceId: 'ally_1', targetId: null, value: 55 }),
      {
        sourcePos: ally1Pos,
        targetPos: foeNearPos,
        element: 'fire',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 3,
        aoeSpanPos: foeFarPos,
        delayMs: 20,
      },
    );
    splitDir.trigger(
      makeEvent({ id: 'rt56_b2_a2', kind: 'crit', sourceId: 'ally_2', targetId: null, value: 60 }),
      {
        sourcePos: ally2Pos,
        targetPos: foeMidPos,
        element: 'water',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 2,
        aoeSpanPos: foeFarPos,
        delayMs: 20,
      },
    );
    const splitEffects = getInternals(splitDir).stageEffects as unknown as Array<{
      kind: string;
      sourceId?: string | null;
      x: number;
      y: number;
      spanX?: number;
      spanY?: number;
      suppressCoreFlare?: boolean;
    }>;
    const splitAlly1Sweep = splitEffects.find(
      (e) => e.kind === 'aoe_sweep' && e.sourceId === 'ally_1',
    )!;
    expect(splitAlly1Sweep.suppressCoreFlare).toBe(false);
    expect(Math.hypot(splitAlly1Sweep.x - foeMidPos.x, splitAlly1Sweep.y - foeMidPos.y)).toBeGreaterThan(36);
    expect(
      Math.hypot(
        (splitAlly1Sweep.spanX ?? Number.NaN) - foeMidPos.x,
        (splitAlly1Sweep.spanY ?? Number.NaN) - foeMidPos.y,
      ),
    ).toBeGreaterThan(36);

    splitDir.trigger(
      makeEvent({ id: 'rt56_b2_lead', kind: 'crit', sourceId: 'ally_3', targetId: 'foe_1', value: 85 }),
      {
        sourcePos: ally3Pos,
        targetPos: foeNearPos,
        element: 'earth',
        skillTier: 'heavy',
        delayMs: 0,
      },
    );
    expect(
      splitAlly1Sweep.suppressCoreFlare,
      'ally_1 3-target aoe_sweep (middle target >36px from endpoints) MUST be suppressed on <=30ms hitstop split-beat',
    ).toBe(true);
    expect(
      splitEffects.find((e) => e.kind === 'aoe_sweep' && e.sourceId === 'ally_2')?.suppressCoreFlare,
    ).toBe(true);
  });

  it('RedTeam 56ece27e [P1 #1c]: Caster A superseded metal cast_sigil at ally1Pos is suppressed with 0 #FFF6DF leaks on both >30ms pull-forward and <=30ms hitstop split-beat', () => {
    const ally1Pos = BATTLE_STAGE_SLOTS.allyFront;
    const ally2Pos = BATTLE_STAGE_SLOTS.allyBackSlots[0];
    const ally3Pos = BATTLE_STAGE_SLOTS.allyBackSlots[1];
    const foe1Pos = BATTLE_STAGE_SLOTS.foeFront;
    const foe2Pos = BATTLE_STAGE_SLOTS.foeBackSlots[0];

    // 1) >30ms pull-forward path
    const pullDir = new BattleVfxDirector();
    pullDir.trigger(
      makeEvent({ id: 'rt56_c1_a1', kind: 'crit', sourceId: 'ally_1', targetId: null, value: 55 }),
      {
        sourcePos: ally1Pos,
        targetPos: foe1Pos,
        element: 'metal',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 2,
        aoeSpanPos: foe2Pos,
        delayMs: 60,
      },
    );
    pullDir.trigger(
      makeEvent({ id: 'rt56_c1_a2', kind: 'crit', sourceId: 'ally_2', targetId: null, value: 60 }),
      {
        sourcePos: ally2Pos,
        targetPos: foe1Pos,
        element: 'water',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 2,
        aoeSpanPos: foe2Pos,
        delayMs: 60,
      },
    );
    const pullEffects = getInternals(pullDir).stageEffects as unknown as Array<{
      kind: string;
      element?: ElementId | null;
      sourceX: number;
      sourceY: number;
      ageMs: number;
      suppressCoreFlare?: boolean;
    }>;
    const pullAlly1Sigil = pullEffects.find(
      (e) => e.kind === 'cast_sigil' && e.element === 'metal' && Math.abs(e.sourceX - ally1Pos.x) <= 2,
    )!;
    const pullAlly2Sigil = pullEffects.find(
      (e) => e.kind === 'cast_sigil' && e.element === 'water' && Math.abs(e.sourceX - ally2Pos.x) <= 2,
    )!;
    expect(pullAlly1Sigil, 'precondition: ally_1 metal cast_sigil must exist').toBeDefined();
    expect(pullAlly1Sigil.suppressCoreFlare, 'precondition: ally_1 metal cast_sigil starts unsuppressed').toBe(false);
    expect(pullAlly2Sigil, 'precondition: ally_2 water cast_sigil must exist').toBeDefined();

    // ally_3@20ms pulls foe1Pos merged flash forward by >30ms
    pullDir.trigger(
      makeEvent({ id: 'rt56_c1_a3', kind: 'hit', sourceId: 'ally_3', targetId: null, value: 65 }),
      {
        sourcePos: ally3Pos,
        targetPos: foe1Pos,
        element: 'earth',
        skillTier: 'heavy',
        delayMs: 20,
      },
    );
    expect(
      pullAlly1Sigil.suppressCoreFlare,
      'ally_1 superseded metal cast_sigil at ally1Pos MUST be suppressed on >30ms pull-forward',
    ).toBe(true);
    expect(
      pullAlly2Sigil.suppressCoreFlare,
      'ally_2 superseded water cast_sigil at ally2Pos MUST also be suppressed on >30ms pull-forward',
    ).toBe(true);

    // Advance to peak onset of ally_1's metal cast_sigil (t=185ms: 20ms delay + 45ms ally_3 hitstop + 40ms wait + 75ms crit hitstop + 5ms active)
    pullDir.update(0.185);
    expect(pullAlly1Sigil.ageMs).toBeGreaterThanOrEqual(0);
    expect(pullAlly1Sigil.ageMs).toBeLessThan(60);
    const recPull = createRecorder();
    pullDir.draw(recPull.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(recPull, '56ece27e P1 #1c pull-forward metal cast_sigil onset');
    const leakedPullSigilIvory = recPull.paints.filter(
      (p) => isWarmIvory(p.style) && Math.hypot(p.worldX - ally1Pos.x, p.worldY - ally1Pos.y) <= 80,
    );
    expect(
      leakedPullSigilIvory,
      'Superseded ally_1 metal cast_sigil must emit 0 #FFF6DF paints at ally1Pos after >30ms pull-forward',
    ).toHaveLength(0);

    // 2) <=30ms hitstop split-beat reprojection path
    const splitDir = new BattleVfxDirector();
    splitDir.trigger(
      makeEvent({ id: 'rt56_c2_a1', kind: 'crit', sourceId: 'ally_1', targetId: null, value: 55 }),
      {
        sourcePos: ally1Pos,
        targetPos: foe1Pos,
        element: 'metal',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 2,
        aoeSpanPos: foe2Pos,
        delayMs: 20,
      },
    );
    splitDir.trigger(
      makeEvent({ id: 'rt56_c2_a2', kind: 'crit', sourceId: 'ally_2', targetId: null, value: 60 }),
      {
        sourcePos: ally2Pos,
        targetPos: foe1Pos,
        element: 'water',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 2,
        aoeSpanPos: foe2Pos,
        delayMs: 20,
      },
    );
    const splitEffects = getInternals(splitDir).stageEffects as unknown as Array<{
      kind: string;
      element?: ElementId | null;
      sourceX: number;
      sourceY: number;
      ageMs: number;
      suppressCoreFlare?: boolean;
    }>;
    const splitAlly1Sigil = splitEffects.find(
      (e) => e.kind === 'cast_sigil' && e.element === 'metal' && Math.abs(e.sourceX - ally1Pos.x) <= 2,
    )!;
    const splitAlly2Sigil = splitEffects.find(
      (e) => e.kind === 'cast_sigil' && e.element === 'water' && Math.abs(e.sourceX - ally2Pos.x) <= 2,
    )!;
    expect(splitAlly1Sigil, 'precondition: split-beat ally_1 metal cast_sigil must exist').toBeDefined();
    expect(splitAlly1Sigil.suppressCoreFlare).toBe(false);

    // ally_3@0ms injects 75ms hitstop -> foe1Pos merged flash stays at -20ms while cast_sigil shifts to -95ms
    splitDir.trigger(
      makeEvent({ id: 'rt56_c2_lead', kind: 'crit', sourceId: 'ally_3', targetId: 'foe_2', value: 85 }),
      {
        sourcePos: ally3Pos,
        targetPos: foe2Pos,
        element: 'earth',
        skillTier: 'heavy',
        delayMs: 0,
      },
    );
    expect(
      splitAlly1Sigil.suppressCoreFlare,
      'ally_1 metal cast_sigil at ally1Pos MUST be suppressed on <=30ms hitstop split-beat reprojection',
    ).toBe(true);
    expect(
      splitAlly2Sigil.suppressCoreFlare,
      'ally_2 water cast_sigil at ally2Pos MUST also be suppressed on <=30ms hitstop split-beat reprojection',
    ).toBe(true);

    // Advance to t=175ms (75ms ally_3 hitstop + 20ms delay + 75ms crit hitstop + 5ms active)
    splitDir.update(0.175);
    expect(splitAlly1Sigil.ageMs).toBeCloseTo(5, 4);
    const recSplit = createRecorder();
    splitDir.draw(recSplit.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(recSplit, '56ece27e P1 #1c split-beat metal cast_sigil onset');
    const leakedSplitSigilIvory = recSplit.paints.filter(
      (p) => isWarmIvory(p.style) && Math.hypot(p.worldX - ally1Pos.x, p.worldY - ally1Pos.y) <= 80,
    );
    expect(
      leakedSplitSigilIvory,
      'Superseded ally_1 metal cast_sigil must emit 0 #FFF6DF paints at ally1Pos after <=30ms hitstop split-beat',
    ).toHaveLength(0);

    // 3) Invariant checks: single-caster flash allocates no mergedSources, >30ms pull-forward clears mergedSources,
    //    and multi-caster <=30ms merges cap mergedSources at <= 8 entries (element omitted so flash stays live in pool).
    const capDir = new BattleVfxDirector();
    capDir.trigger(
      makeEvent({ id: 'rt56_cap_0', kind: 'crit', sourceId: 'caster_0', targetId: null, value: 50 }),
      { sourcePos: { x: 140, y: 220 }, targetPos: foe1Pos, skillTier: 'heavy', delayMs: 60 },
    );
    const capFlash = getInternals(capDir).stageEffects.find((e) => e.kind === 'impact_flash') as unknown as {
      sourceId?: string | null;
      hasConflictingSources?: boolean;
      mergedSources?: ReadonlyArray<{ readonly id: string | null; readonly x: number; readonly y: number }>;
    };
    expect(capFlash.mergedSources, 'single-caster flash must keep mergedSources undefined (zero alloc)').toBeUndefined();
    for (let c = 1; c < 12; c += 1) {
      capDir.trigger(
        makeEvent({ id: `rt56_cap_${c}`, kind: 'crit', sourceId: `caster_${c}`, targetId: null, value: 50 }),
        {
          sourcePos: { x: 140 + c * 22, y: 220 + (c % 3) * 28 },
          targetPos: foe1Pos,
          skillTier: 'heavy',
          delayMs: 60,
        },
      );
    }
    expect(getInternals(capDir).stageEffects.includes(capFlash as unknown as InternalStageEffect)).toBe(true);
    expect(capFlash.sourceId).toBeNull();
    expect(capFlash.hasConflictingSources).toBe(true);
    expect(capFlash.mergedSources?.length).toBe(8);

    // >30ms pull-forward clears mergedSources & hasConflictingSources back to single-caster state
    capDir.trigger(
      makeEvent({ id: 'rt56_cap_pull', kind: 'hit', sourceId: 'ally_3', targetId: null, value: 65 }),
      { sourcePos: ally3Pos, targetPos: foe1Pos, skillTier: 'heavy', delayMs: 20 },
    );
    expect(capFlash.sourceId).toBe('ally_3');
    expect(capFlash.hasConflictingSources).toBe(false);
    expect(capFlash.mergedSources).toBeUndefined();
  });

  it('RedTeam 5640f7dd [P1 Bug 1]: pull-forward aoe_sweep suppression matches superseded existing only and never suppresses incoming Caster C unrelated delayed aoe_sweep', () => {
    const allyAPos = BATTLE_STAGE_SLOTS.allyFront;
    const allyCPos = BATTLE_STAGE_SLOTS.allyBackSlots[1];
    const foe1Pos = BATTLE_STAGE_SLOTS.foeFront;
    const foe2Pos = BATTLE_STAGE_SLOTS.foeBackSlots[0];
    const foe3Pos = BATTLE_STAGE_SLOTS.foeBackSlots[1];

    // 1) Named Caster C: Caster A has a delayed flash+aoe_sweep at 200ms on foe_1,
    //    Caster C has an unrelated delayed aoe_sweep at 200ms on foe_2/foe_3,
    //    then Caster C's earlier hit at 140ms on foe_1 pulls forward Caster A's 200ms flash by 60ms (>30ms).
    const namedDir = new BattleVfxDirector();
    namedDir.trigger(
      makeEvent({ id: 'rt5640_b1_a', kind: 'crit', sourceId: 'ally_A', targetId: 'foe_1', value: 55 }),
      {
        sourcePos: allyAPos,
        targetPos: foe1Pos,
        element: 'fire',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 2,
        aoeSpanPos: foe2Pos,
        delayMs: 200,
      },
    );
    namedDir.trigger(
      makeEvent({ id: 'rt5640_b1_c_sweep', kind: 'crit', sourceId: 'ally_C', targetId: null, value: 60 }),
      {
        sourcePos: allyCPos,
        targetPos: foe2Pos,
        element: 'water',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 2,
        aoeSpanPos: foe3Pos,
        delayMs: 200,
      },
    );
    const namedEffects = getInternals(namedDir).stageEffects as unknown as Array<{
      kind: string;
      sourceId?: string | null;
      sourceX: number;
      sourceY: number;
      suppressCoreFlare?: boolean;
    }>;
    const allyASweep = namedEffects.find((e) => e.kind === 'aoe_sweep' && e.sourceId === 'ally_A')!;
    const allyCSweep = namedEffects.find((e) => e.kind === 'aoe_sweep' && e.sourceId === 'ally_C')!;
    expect(allyASweep, 'precondition: Caster A aoe_sweep must exist').toBeDefined();
    expect(allyCSweep, 'precondition: Caster C unrelated aoe_sweep must exist').toBeDefined();
    allyCSweep.suppressCoreFlare = false;

    // Caster C hits foe_1 at 140ms, pulling forward Caster A's 200ms flash by 60ms (>30ms)
    namedDir.trigger(
      makeEvent({ id: 'rt5640_b1_c_pull', kind: 'hit', sourceId: 'ally_C', targetId: 'foe_1', value: 65 }),
      {
        sourcePos: allyCPos,
        targetPos: foe1Pos,
        element: 'earth',
        skillTier: 'heavy',
        delayMs: 140,
      },
    );
    expect(
      allyCSweep.suppressCoreFlare,
      'Caster C unrelated 200ms aoe_sweep on foe_2/foe_3 MUST NOT be suppressed when Caster C pulls forward Caster A flash on foe_1',
    ).toBe(false);
    expect(
      allyASweep.suppressCoreFlare,
      'Superseded Caster A 200ms aoe_sweep on foe_1 MUST still be suppressed',
    ).toBe(true);

    // 2) Pure public API (zero internal mutation): Caster A at 60ms on foe_1, Caster C unrelated aoe_sweep at 400ms
    //    on foe_2/foe_3 (organically suppressCoreFlare=false since 400-60 >= 334ms), 6 resisted light hits push
    //    Caster A's prevRealAgeMs to -375ms (within 30ms of -400ms), then Caster C hits foe_1 at 20ms.
    const organicDir = new BattleVfxDirector();
    organicDir.trigger(
      makeEvent({ id: 'rt5640_b1_org_a', kind: 'crit', sourceId: 'ally_A', targetId: 'foe_1', value: 55 }),
      {
        sourcePos: allyAPos,
        targetPos: foe1Pos,
        element: 'fire',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 2,
        aoeSpanPos: foe2Pos,
        delayMs: 60,
      },
    );
    organicDir.trigger(
      makeEvent({ id: 'rt5640_b1_org_c_sweep', kind: 'crit', sourceId: 'ally_C', targetId: null, value: 60 }),
      {
        sourcePos: allyCPos,
        targetPos: foe2Pos,
        element: 'water',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 2,
        aoeSpanPos: foe3Pos,
        delayMs: 400,
      },
    );
    for (let k = 0; k < 6; k += 1) {
      organicDir.trigger(
        makeEvent({
          id: `rt5640_b1_org_res_${k}`,
          kind: 'hit',
          sourceId: 'ally_B',
          targetId: null,
          value: 6,
          effectiveness: 'disadvantage',
        }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
          targetPos: foe3Pos,
          skillTier: 'light',
          delayMs: 25 + k * 3,
        },
      );
    }
    const orgEffects = getInternals(organicDir).stageEffects as unknown as Array<{
      kind: string;
      sourceId?: string | null;
      suppressCoreFlare?: boolean;
    }>;
    const orgCSweep = orgEffects.find((e) => e.kind === 'aoe_sweep' && e.sourceId === 'ally_C')!;
    expect(orgCSweep, 'precondition: organic Caster C@400ms aoe_sweep must exist').toBeDefined();
    expect(orgCSweep.suppressCoreFlare, 'precondition: organic Caster C@400ms starts unsuppressed').toBe(false);
    organicDir.trigger(
      makeEvent({ id: 'rt5640_b1_org_c_pull', kind: 'hit', sourceId: 'ally_C', targetId: 'foe_1', value: 65 }),
      {
        sourcePos: allyCPos,
        targetPos: foe1Pos,
        element: 'earth',
        skillTier: 'heavy',
        delayMs: 20,
      },
    );
    expect(
      orgCSweep.suppressCoreFlare,
      'Organic pure-API Caster C@400ms unrelated aoe_sweep MUST NOT be suppressed when Caster C pulls forward Caster A flash',
    ).toBe(false);

    // 3) Immediate pull-forward (60ms -> 0ms) with anonymous Caster C (tests effect.sourceX/sourceY false match too)
    const anonDir = new BattleVfxDirector();
    anonDir.trigger(
      makeEvent({ id: 'rt5640_b1_anon_a', kind: 'crit', sourceId: null, targetId: 'foe_1', value: 55 }),
      {
        sourcePos: allyAPos,
        targetPos: foe1Pos,
        element: 'fire',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 2,
        aoeSpanPos: foe2Pos,
        delayMs: 60,
      },
    );
    anonDir.trigger(
      makeEvent({ id: 'rt5640_b1_anon_c_sweep', kind: 'crit', sourceId: null, targetId: null, value: 60 }),
      {
        sourcePos: allyCPos,
        targetPos: foe2Pos,
        element: 'water',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 2,
        aoeSpanPos: foe3Pos,
        delayMs: 60,
      },
    );
    const anonEffects = getInternals(anonDir).stageEffects as unknown as Array<{
      kind: string;
      sourceX: number;
      sourceY: number;
      suppressCoreFlare?: boolean;
    }>;
    const anonASweep = anonEffects.find(
      (e) => e.kind === 'aoe_sweep' && Math.abs(e.sourceX - allyAPos.x) < 2 && Math.abs(e.sourceY - allyAPos.y) < 2,
    )!;
    const anonCSweep = anonEffects.find(
      (e) => e.kind === 'aoe_sweep' && Math.abs(e.sourceX - allyCPos.x) < 2 && Math.abs(e.sourceY - allyCPos.y) < 2,
    )!;
    expect(anonASweep).toBeDefined();
    expect(anonCSweep).toBeDefined();
    anonCSweep.suppressCoreFlare = false;

    // Anonymous Caster C at allyCPos pulls forward Caster A's 60ms flash to 0ms
    anonDir.trigger(
      makeEvent({ id: 'rt5640_b1_anon_c_pull', kind: 'hit', sourceId: null, targetId: 'foe_1', value: 65 }),
      {
        sourcePos: allyCPos,
        targetPos: foe1Pos,
        element: 'earth',
        skillTier: 'heavy',
        delayMs: 0,
      },
    );
    expect(
      anonCSweep.suppressCoreFlare,
      'Anonymous Caster C unrelated 60ms aoe_sweep at allyCPos MUST NOT be suppressed via effect.sourceX/Y',
    ).toBe(false);
    expect(
      anonASweep.suppressCoreFlare,
      'Superseded anonymous Caster A 60ms aoe_sweep at allyAPos MUST still be suppressed',
    ).toBe(true);
  });

  it('RedTeam 5640f7dd [P1 Bug 2 Path A]: mixed mergedSources [named Caster A, anonymous {id: null, x: 300, y: 200}] allows positional match for ally_B at (300,200) without matching Caster A coords (100,200)', () => {
    const posA: Point2D = { x: 100, y: 200 };
    const posAnon: Point2D = { x: 300, y: 200 };
    const ally3Pos = BATTLE_STAGE_SLOTS.allyBackSlots[1];
    const foe1Pos = BATTLE_STAGE_SLOTS.foeFront;
    const foe2Pos = BATTLE_STAGE_SLOTS.foeBackSlots[0];
    const foe3Pos = BATTLE_STAGE_SLOTS.foeBackSlots[1];

    // Test both merge orders ([named A, anon] and [anon, named A]) on >30ms pull-forward
    // AND on <=30ms hitstop split-beat reprojection.
    for (const order of ['named-first', 'anon-first'] as const) {
      // 1) >30ms pull-forward path
      const pullDir = new BattleVfxDirector();
      const firstNamed = order === 'named-first';
      if (firstNamed) {
        pullDir.trigger(
          makeEvent({ id: `rt5640_b2a_pf_${order}_a`, kind: 'crit', sourceId: 'ally_A', targetId: null, value: 55 }),
          {
            sourcePos: posA,
            targetPos: foe1Pos,
            element: 'metal',
            skillTier: 'heavy',
            isAoe: true,
            aoeTargetCount: 2,
            aoeSpanPos: foe2Pos,
            delayMs: 60,
          },
        );
        pullDir.trigger(
          makeEvent({ id: `rt5640_b2a_pf_${order}_anon`, kind: 'crit', sourceId: null, targetId: null, value: 58 }),
          {
            sourcePos: posAnon,
            targetPos: foe1Pos,
            element: 'water',
            skillTier: 'heavy',
            delayMs: 60,
          },
        );
      } else {
        pullDir.trigger(
          makeEvent({ id: `rt5640_b2a_pf_${order}_anon`, kind: 'crit', sourceId: null, targetId: null, value: 58 }),
          {
            sourcePos: posAnon,
            targetPos: foe1Pos,
            element: 'water',
            skillTier: 'heavy',
            delayMs: 60,
          },
        );
        pullDir.trigger(
          makeEvent({ id: `rt5640_b2a_pf_${order}_a`, kind: 'crit', sourceId: 'ally_A', targetId: null, value: 55 }),
          {
            sourcePos: posA,
            targetPos: foe1Pos,
            element: 'metal',
            skillTier: 'heavy',
            isAoe: true,
            aoeTargetCount: 2,
            aoeSpanPos: foe2Pos,
            delayMs: 60,
          },
        );
      }
      // Caster B (sourceId: 'ally_B') at posAnon (300, 200) -- targets foe_2/foe_3 so ally_B is NOT in foe_1's mergedSources by ID
      pullDir.trigger(
        makeEvent({ id: `rt5640_b2a_pf_${order}_b`, kind: 'crit', sourceId: 'ally_B', targetId: null, value: 60 }),
        {
          sourcePos: posAnon,
          targetPos: foe2Pos,
          element: 'fire',
          skillTier: 'heavy',
          isAoe: true,
          aoeTargetCount: 2,
          aoeSpanPos: foe3Pos,
          delayMs: 60,
        },
      );
      // Unrelated Caster D (sourceId: 'ally_D') at Caster A's coordinates (100, 200), targeting foe_2 (spanning foe_1)
      pullDir.trigger(
        makeEvent({ id: `rt5640_b2a_pf_${order}_d`, kind: 'crit', sourceId: 'ally_D', targetId: null, value: 62 }),
        {
          sourcePos: posA,
          targetPos: foe2Pos,
          element: 'wood',
          skillTier: 'heavy',
          isAoe: true,
          aoeTargetCount: 2,
          aoeSpanPos: foe1Pos,
          delayMs: 60,
        },
      );

      const pullEffects = getInternals(pullDir).stageEffects as unknown as Array<{
        kind: string;
        sourceId?: string | null;
        sourceX: number;
        sourceY: number;
        suppressCoreFlare?: boolean;
      }>;
      const pullAllyBSweep = pullEffects.find((e) => e.kind === 'aoe_sweep' && e.sourceId === 'ally_B')!;
      const pullAllyBSigil = pullEffects.find((e) => e.kind === 'cast_sigil' && e.sourceId === 'ally_B')!;
      const pullAllyDSweep = pullEffects.find((e) => e.kind === 'aoe_sweep' && e.sourceId === 'ally_D')!;
      const pullAllyDSigil = pullEffects.find((e) => e.kind === 'cast_sigil' && e.sourceId === 'ally_D')!;
      expect(pullAllyBSweep).toBeDefined();
      expect(pullAllyBSigil).toBeDefined();
      expect(pullAllyDSweep).toBeDefined();
      expect(pullAllyDSigil).toBeDefined();
      pullAllyBSweep.suppressCoreFlare = false;
      pullAllyBSigil.suppressCoreFlare = false;
      pullAllyDSweep.suppressCoreFlare = false;
      pullAllyDSigil.suppressCoreFlare = false;

      // Pull foe_1's mixed merged flash forward by 40ms (>30ms)
      pullDir.trigger(
        makeEvent({ id: `rt5640_b2a_pf_${order}_pull`, kind: 'hit', sourceId: 'ally_3', targetId: null, value: 65 }),
        {
          sourcePos: ally3Pos,
          targetPos: foe1Pos,
          element: 'earth',
          skillTier: 'heavy',
          delayMs: 20,
        },
      );
      expect(
        pullAllyBSweep.suppressCoreFlare,
        `[${order}] pull-forward: ally_B aoe_sweep at anonymous (300,200) MUST match anonymous mergedSources entry`,
      ).toBe(true);
      expect(
        pullAllyBSigil.suppressCoreFlare,
        `[${order}] pull-forward: ally_B cast_sigil at anonymous (300,200) MUST match anonymous mergedSources entry`,
      ).toBe(true);
      expect(
        pullAllyDSweep.suppressCoreFlare,
        `[${order}] pull-forward: ally_D aoe_sweep at named ally_A coords (100,200) MUST NOT falsely match`,
      ).toBe(false);
      expect(
        pullAllyDSigil.suppressCoreFlare,
        `[${order}] pull-forward: ally_D cast_sigil at named ally_A coords (100,200) MUST NOT falsely match`,
      ).toBe(false);

      // 2) <=30ms hitstop split-beat reprojection path (suppressSplitBeatChoreographyAndParticles)
      const splitDir = new BattleVfxDirector();
      if (firstNamed) {
        splitDir.trigger(
          makeEvent({ id: `rt5640_b2a_sb_${order}_a`, kind: 'crit', sourceId: 'ally_A', targetId: null, value: 55 }),
          {
            sourcePos: posA,
            targetPos: foe1Pos,
            element: 'metal',
            skillTier: 'heavy',
            isAoe: true,
            aoeTargetCount: 2,
            aoeSpanPos: foe2Pos,
            delayMs: 20,
          },
        );
        splitDir.trigger(
          makeEvent({ id: `rt5640_b2a_sb_${order}_anon`, kind: 'crit', sourceId: null, targetId: null, value: 58 }),
          {
            sourcePos: posAnon,
            targetPos: foe1Pos,
            element: 'water',
            skillTier: 'heavy',
            delayMs: 20,
          },
        );
      } else {
        splitDir.trigger(
          makeEvent({ id: `rt5640_b2a_sb_${order}_anon`, kind: 'crit', sourceId: null, targetId: null, value: 58 }),
          {
            sourcePos: posAnon,
            targetPos: foe1Pos,
            element: 'water',
            skillTier: 'heavy',
            delayMs: 20,
          },
        );
        splitDir.trigger(
          makeEvent({ id: `rt5640_b2a_sb_${order}_a`, kind: 'crit', sourceId: 'ally_A', targetId: null, value: 55 }),
          {
            sourcePos: posA,
            targetPos: foe1Pos,
            element: 'metal',
            skillTier: 'heavy',
            isAoe: true,
            aoeTargetCount: 2,
            aoeSpanPos: foe2Pos,
            delayMs: 20,
          },
        );
      }
      splitDir.trigger(
        makeEvent({ id: `rt5640_b2a_sb_${order}_b`, kind: 'crit', sourceId: 'ally_B', targetId: null, value: 60 }),
        {
          sourcePos: posAnon,
          targetPos: foe2Pos,
          element: 'fire',
          skillTier: 'heavy',
          isAoe: true,
          aoeTargetCount: 2,
          aoeSpanPos: foe3Pos,
          delayMs: 20,
        },
      );
      splitDir.trigger(
        makeEvent({ id: `rt5640_b2a_sb_${order}_d`, kind: 'crit', sourceId: 'ally_D', targetId: null, value: 62 }),
        {
          sourcePos: posA,
          targetPos: foe2Pos,
          element: 'wood',
          skillTier: 'heavy',
          isAoe: true,
          aoeTargetCount: 2,
          aoeSpanPos: foe1Pos,
          delayMs: 20,
        },
      );

      const splitEffects = getInternals(splitDir).stageEffects as unknown as Array<{
        kind: string;
        sourceId?: string | null;
        suppressCoreFlare?: boolean;
      }>;
      const splitAllyBSweep = splitEffects.find((e) => e.kind === 'aoe_sweep' && e.sourceId === 'ally_B')!;
      const splitAllyBSigil = splitEffects.find((e) => e.kind === 'cast_sigil' && e.sourceId === 'ally_B')!;
      const splitAllyDSweep = splitEffects.find((e) => e.kind === 'aoe_sweep' && e.sourceId === 'ally_D')!;
      const splitAllyDSigil = splitEffects.find((e) => e.kind === 'cast_sigil' && e.sourceId === 'ally_D')!;
      expect(splitAllyBSweep).toBeDefined();
      expect(splitAllyBSigil).toBeDefined();
      expect(splitAllyDSweep).toBeDefined();
      expect(splitAllyDSigil).toBeDefined();
      splitAllyBSweep.suppressCoreFlare = false;
      splitAllyBSigil.suppressCoreFlare = false;
      splitAllyDSweep.suppressCoreFlare = false;
      splitAllyDSigil.suppressCoreFlare = false;

      // ally_3@0ms injects 75ms hitstop -> triggers split-beat suppression on foe_1's merged flash
      splitDir.trigger(
        makeEvent({ id: `rt5640_b2a_sb_${order}_lead`, kind: 'crit', sourceId: 'ally_3', targetId: 'foe_3', value: 85 }),
        {
          sourcePos: ally3Pos,
          targetPos: foe3Pos,
          element: 'earth',
          skillTier: 'heavy',
          delayMs: 0,
        },
      );
      expect(
        splitAllyBSweep.suppressCoreFlare,
        `[${order}] split-beat: ally_B aoe_sweep at anonymous (300,200) MUST match anonymous mergedSources entry`,
      ).toBe(true);
      expect(
        splitAllyBSigil.suppressCoreFlare,
        `[${order}] split-beat: ally_B cast_sigil at anonymous (300,200) MUST match anonymous mergedSources entry`,
      ).toBe(true);
      expect(
        splitAllyDSweep.suppressCoreFlare,
        `[${order}] split-beat: ally_D aoe_sweep at named ally_A coords (100,200) MUST NOT falsely match`,
      ).toBe(false);
      expect(
        splitAllyDSigil.suppressCoreFlare,
        `[${order}] split-beat: ally_D cast_sigil at named ally_A coords (100,200) MUST NOT falsely match`,
      ).toBe(false);
    }
  });

  it('RedTeam 5640f7dd [P1 Bug 2 Path B]: NaN-coord mergedSources entry for ally_A upgrades in place on finite (120,240) arrival without wasting cap-8 slot', () => {
    const foe1Pos = BATTLE_STAGE_SLOTS.foeFront;

    // 1) UnitHitFlash path: setUnitHitFlash with omitted sourceX/sourceY records {id: 'ally_A', x: NaN, y: NaN},
    //    then finite (120, 240) arrives -> MUST upgrade slot 0 in place (no duplicate slot, full 8-caster capacity preserved).
    const dir = new BattleVfxDirector();
    const internalDir = dir as unknown as {
      setUnitHitFlash: (
        unitId: string,
        durationMs: number,
        delayMs?: number,
        rawDelayMs?: number,
        x?: number,
        y?: number,
        sourceId?: string | null,
        sourceX?: number,
        sourceY?: number,
      ) => void;
      hitFlashes: Array<{
        unitId: string;
        mergedSources?: ReadonlyArray<{ readonly id: string | null; readonly x: number; readonly y: number }>;
      }>;
    };
    internalDir.setUnitHitFlash('foe_1', 110, 60, 60, foe1Pos.x, foe1Pos.y, 'ally_A');
    internalDir.setUnitHitFlash('foe_1', 110, 60, 60, foe1Pos.x, foe1Pos.y, 'ally_B', 200, 200);
    const hf = internalDir.hitFlashes[0]!;
    expect(hf.mergedSources).toHaveLength(2);
    expect(hf.mergedSources![0]).toEqual({ id: 'ally_A', x: Number.NaN, y: Number.NaN });

    // Finite (120, 240) for ally_A arrives -> must upgrade slot 0 in place without adding a 3rd slot
    internalDir.setUnitHitFlash('foe_1', 110, 60, 60, foe1Pos.x, foe1Pos.y, 'ally_A', 120, 240);
    expect(
      hf.mergedSources,
      'ally_A finite (120,240) MUST upgrade NaN slot in place instead of pushing a duplicate',
    ).toEqual([
      { id: 'ally_A', x: 120, y: 240 },
      { id: 'ally_B', x: 200, y: 200 },
    ]);

    // Subsequent NaN-coord entry for ally_A must not duplicate or clobber finite coords
    internalDir.setUnitHitFlash('foe_1', 110, 60, 60, foe1Pos.x, foe1Pos.y, 'ally_A');
    expect(hf.mergedSources).toEqual([
      { id: 'ally_A', x: 120, y: 240 },
      { id: 'ally_B', x: 200, y: 200 },
    ]);

    // Remaining 6 distinct casters all fit within cap-8 because no duplicate slot was wasted
    for (let c = 2; c < 8; c += 1) {
      internalDir.setUnitHitFlash('foe_1', 110, 60, 60, foe1Pos.x, foe1Pos.y, `caster_${c}`, 150 + c * 20, 220);
    }
    expect(hf.mergedSources).toHaveLength(8);
    expect(hf.mergedSources!.some((m) => m.id === 'caster_7')).toBe(true);

    // 2) Already at cap-8 with a NaN-coord entry for ally_A: finite (120, 240) MUST STILL upgrade in place!
    const fullDir = new BattleVfxDirector();
    const internalFullDir = fullDir as unknown as typeof internalDir;
    internalFullDir.setUnitHitFlash('foe_1', 110, 60, 60, foe1Pos.x, foe1Pos.y, 'ally_A');
    for (let c = 1; c < 8; c += 1) {
      internalFullDir.setUnitHitFlash('foe_1', 110, 60, 60, foe1Pos.x, foe1Pos.y, `caster_${c}`, 150 + c * 20, 220);
    }
    const fullHf = internalFullDir.hitFlashes[0]!;
    expect(fullHf.mergedSources).toHaveLength(8);
    expect(fullHf.mergedSources![0]).toEqual({ id: 'ally_A', x: Number.NaN, y: Number.NaN });

    internalFullDir.setUnitHitFlash('foe_1', 110, 60, 60, foe1Pos.x, foe1Pos.y, 'ally_A', 120, 240);
    expect(fullHf.mergedSources).toHaveLength(8);
    expect(
      fullHf.mergedSources![0],
      'At cap-8, ally_A NaN-coord slot MUST still upgrade in place when finite (120,240) arrives',
    ).toEqual({ id: 'ally_A', x: 120, y: 240 });
  });

  it('RedTeam 4f88159d [P1 Issue #3]: multi-step <=30ms pull-forwards (270->245->220->195ms and 70->45->20->0ms) suppress orphaned choreography & #FFF6DF particles without falsely suppressing same-beat casters or Beat 2', () => {
    const allyAPos = BATTLE_STAGE_SLOTS.allyFront;
    const allyBPos = BATTLE_STAGE_SLOTS.allyBackSlots[0];
    const allyCPos = BATTLE_STAGE_SLOTS.allyBackSlots[1];
    const allyDPos: Point2D = { x: 165, y: 415 };
    const allyEPos: Point2D = { x: 215, y: 440 };
    const foe1Pos = BATTLE_STAGE_SLOTS.foeFront;
    const foe2Pos = BATTLE_STAGE_SLOTS.foeBackSlots[0];

    interface ExtendedStageEffect extends InternalStageEffect {
      readonly sourceId?: string | null;
      readonly sourceX: number;
      readonly sourceY: number;
      readonly mergedSources?: ReadonlyArray<{ readonly id: string | null; readonly x: number; readonly y: number }>;
      readonly oldestSyncedRawDelayMs?: number;
      readonly newestSyncedRawDelayMs?: number;
      readonly oldestUnsyncedAgeMs?: number;
      readonly newestUnsyncedAgeMs?: number;
    }
    interface ExtendedParticle {
      readonly active: boolean;
      readonly ageMs: number;
      readonly color: string;
      readonly accentColor: string;
      readonly suppressCoreFlare: boolean;
    }

    // 1) Pure-API 4-step chain at >=180ms (270 -> 245 -> 220 -> 195ms) + unrelated Beat 2 at 650ms
    const dir = new BattleVfxDirector();
    dir.trigger(
      makeEvent({ id: 'rt4f_a', kind: 'hit', sourceId: 'ally_A', targetId: 'foe_1', value: 42 }),
      {
        sourcePos: allyAPos,
        targetPos: foe1Pos,
        element: 'fire',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 2,
        aoeSpanPos: foe2Pos,
        delayMs: 270,
      },
    );
    // Unrelated Beat 2 on same target (650 - 270 = 380ms >= 334ms): MUST NEVER be falsely suppressed
    dir.trigger(
      makeEvent({ id: 'rt4f_beat2', kind: 'hit', sourceId: 'ally_E', targetId: 'foe_1', value: 48 }),
      {
        sourcePos: allyEPos,
        targetPos: foe1Pos,
        element: 'metal',
        skillTier: 'heavy',
        delayMs: 650,
      },
    );

    const effects = getInternals(dir).stageEffects as unknown as ExtendedStageEffect[];
    const particles = getInternals(dir).particles as unknown as ExtendedParticle[];
    const beat1Flash = effects.find((e) => e.kind === 'impact_flash' && Math.abs(e.ageMs - -270) < 1)!;
    expect(beat1Flash, 'precondition: Beat 1 impact_flash exists at -270ms').toBeDefined();
    expect(beat1Flash.mergedSources, 'single-caster zero-alloc: mergedSources stays undefined').toBeUndefined();
    expect(beat1Flash.oldestSyncedRawDelayMs, 'single-caster zero-alloc: oldestSyncedRawDelayMs stays undefined').toBeUndefined();
    expect(beat1Flash.newestSyncedRawDelayMs, 'single-caster zero-alloc: newestSyncedRawDelayMs stays undefined').toBeUndefined();
    expect(beat1Flash.oldestUnsyncedAgeMs, 'single-caster zero-alloc: oldestUnsyncedAgeMs stays undefined').toBeUndefined();
    expect(beat1Flash.newestUnsyncedAgeMs, 'single-caster zero-alloc: newestUnsyncedAgeMs stays undefined').toBeUndefined();

    const casterAEffects = effects.filter(
      (e) =>
        (e.kind === 'strike_arc' || e.kind === 'cast_sigil' || e.kind === 'aoe_sweep' || e.kind === 'element_projectile') &&
        Math.abs(e.ageMs - -270) < 1,
    );
    expect(casterAEffects.map((e) => e.kind).sort()).toEqual([
      'aoe_sweep',
      'cast_sigil',
      'element_projectile',
      'strike_arc',
    ]);
    for (const fx of casterAEffects) {
      expect(fx.suppressCoreFlare, `precondition: Caster A ${fx.kind} starts unsuppressed`).toBe(false);
    }
    const casterAParticles = particles.filter((p) => p.active && Math.abs(p.ageMs - -270) < 1);
    expect(casterAParticles.some((p) => isWarmIvory(p.color) && !p.suppressCoreFlare)).toBe(true);

    const beat2Strike = effects.find((e) => e.kind === 'strike_arc' && Math.abs(e.ageMs - -650) < 1)!;
    expect(beat2Strike?.suppressCoreFlare).toBe(false);

    // Step 2: Caster B hits at 245ms (-245 - (-270) = 25ms <= 30ms -> same beat, no suppression yet)
    dir.trigger(
      makeEvent({ id: 'rt4f_b', kind: 'hit', sourceId: 'ally_B', targetId: 'foe_1', value: 44 }),
      {
        sourcePos: allyBPos,
        targetPos: foe1Pos,
        element: 'water',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 2,
        aoeSpanPos: foe2Pos,
        delayMs: 245,
      },
    );
    expect(beat1Flash.ageMs).toBeCloseTo(-245, 4);
    for (const fx of casterAEffects) {
      expect(fx.suppressCoreFlare, `Step 2 (25ms <= 30ms): Caster A ${fx.kind} remains same-beat`).toBe(false);
    }
    const casterBEffects = effects.filter(
      (e) =>
        (e.kind === 'strike_arc' || e.kind === 'cast_sigil' || e.kind === 'aoe_sweep' || e.kind === 'element_projectile') &&
        Math.abs(e.ageMs - -245) < 1,
    );
    expect(casterBEffects.map((e) => e.kind).sort()).toEqual([
      'aoe_sweep',
      'cast_sigil',
      'element_projectile',
      'strike_arc',
    ]);
    const casterBParticles = particles.filter((p) => p.active && Math.abs(p.ageMs - -245) < 1);
    expect(casterBParticles.some((p) => isWarmIvory(p.color) && !p.suppressCoreFlare)).toBe(true);

    // Step 3: Caster C hits at 220ms (-220 - (-245) = 25ms <= 30ms step, BUT 50ms > 30ms cumulative from Caster A!)
    dir.trigger(
      makeEvent({ id: 'rt4f_c', kind: 'hit', sourceId: 'ally_C', targetId: 'foe_1', value: 46 }),
      {
        sourcePos: allyCPos,
        targetPos: foe1Pos,
        element: 'earth',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 2,
        aoeSpanPos: foe2Pos,
        delayMs: 220,
      },
    );
    expect(beat1Flash.ageMs).toBeCloseTo(-220, 4);
    for (const fx of casterAEffects) {
      expect(
        fx.suppressCoreFlare,
        `Step 3 (cumulative 50ms > 30ms): Caster A ${fx.kind} at -270ms MUST be suppressed`,
      ).toBe(true);
    }
    for (const p of casterAParticles) {
      expect(p.suppressCoreFlare, 'Step 3: Caster A delayed particles MUST have suppressCoreFlare=true').toBe(true);
      expect(isWarmIvory(p.color), `Step 3: Caster A delayed particle MUST NOT leak #FFF6DF (${p.color})`).toBe(false);
      expect(isWarmIvory(p.accentColor), 'Step 3: Caster A particle accentColor MUST NOT leak #FFF6DF').toBe(false);
    }
    for (const fx of casterBEffects) {
      expect(
        fx.suppressCoreFlare,
        `Step 3: Caster B ${fx.kind} at -245ms is only 25ms behind -220ms and MUST remain unsuppressed`,
      ).toBe(false);
    }
    expect(beat2Strike.suppressCoreFlare, 'Step 3: Unrelated Beat 2 at -650ms MUST NOT be suppressed').toBe(false);

    // Step 4: Caster D hits at 195ms (-195 - (-220) = 25ms <= 30ms step, BUT 50ms > 30ms behind Caster B!)
    const casterCEffects = effects.filter(
      (e) =>
        (e.kind === 'strike_arc' || e.kind === 'cast_sigil' || e.kind === 'aoe_sweep' || e.kind === 'element_projectile') &&
        Math.abs(e.ageMs - -220) < 1,
    );
    dir.trigger(
      makeEvent({ id: 'rt4f_d', kind: 'hit', sourceId: 'ally_D', targetId: 'foe_1', value: 50 }),
      {
        sourcePos: allyDPos,
        targetPos: foe1Pos,
        element: 'wood',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 2,
        aoeSpanPos: foe2Pos,
        delayMs: 195,
      },
    );
    expect(beat1Flash.ageMs).toBeCloseTo(-195, 4);
    for (const fx of casterBEffects) {
      expect(
        fx.suppressCoreFlare,
        `Step 4 (cumulative 50ms > 30ms behind Caster B): Caster B ${fx.kind} at -245ms MUST be suppressed`,
      ).toBe(true);
    }
    for (const p of casterBParticles) {
      expect(p.suppressCoreFlare, 'Step 4: Caster B delayed particles MUST have suppressCoreFlare=true').toBe(true);
      expect(isWarmIvory(p.color), `Step 4: Caster B delayed particle MUST NOT leak #FFF6DF (${p.color})`).toBe(false);
    }
    for (const fx of casterCEffects) {
      expect(
        fx.suppressCoreFlare,
        `Step 4: Caster C ${fx.kind} at -220ms is only 25ms behind -195ms and MUST remain unsuppressed`,
      ).toBe(false);
    }
    expect(beat2Strike.suppressCoreFlare, 'Step 4: Unrelated Beat 2 at -650ms MUST NOT be suppressed').toBe(false);

    // 2) Exact 70ms -> 45ms -> 20ms -> 0ms remaining-delay timeline via update(0.20) + Canvas #FFF6DF verification
    const stepDir = new BattleVfxDirector();
    stepDir.trigger(
      makeEvent({ id: 'rt4f_70_a', kind: 'hit', sourceId: 'ally_A', targetId: 'foe_1', value: 42 }),
      {
        sourcePos: allyAPos,
        targetPos: foe1Pos,
        element: 'fire',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 2,
        aoeSpanPos: foe2Pos,
        delayMs: 270,
      },
    );
    stepDir.trigger(
      makeEvent({ id: 'rt4f_70_b', kind: 'hit', sourceId: 'ally_B', targetId: 'foe_1', value: 44 }),
      {
        sourcePos: allyBPos,
        targetPos: foe1Pos,
        element: 'water',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 2,
        aoeSpanPos: foe2Pos,
        delayMs: 245,
      },
    );
    // Advance 200ms: Caster A is now at -70ms and Caster B is at -45ms (testing updateStageEffects oldestMergedAgeMs advance!)
    stepDir.update(0.2);
    const stepEffects = getInternals(stepDir).stageEffects as unknown as ExtendedStageEffect[];
    const stepParticles = getInternals(stepDir).particles as unknown as ExtendedParticle[];
    const stepAEffects = stepEffects.filter(
      (e) =>
        (e.kind === 'strike_arc' || e.kind === 'cast_sigil' || e.kind === 'aoe_sweep') &&
        Math.abs(e.ageMs - -70) < 1,
    );
    const stepBEffects = stepEffects.filter(
      (e) =>
        (e.kind === 'strike_arc' || e.kind === 'cast_sigil' || e.kind === 'aoe_sweep') &&
        Math.abs(e.ageMs - -45) < 1,
    );
    const stepAParticles = stepParticles.filter((p) => p.active && Math.abs(p.ageMs - -70) < 1);
    const stepBParticles = stepParticles.filter((p) => p.active && Math.abs(p.ageMs - -45) < 1);
    expect(stepAEffects).toHaveLength(3);
    expect(stepBEffects).toHaveLength(3);
    expect(stepAParticles.some((p) => isWarmIvory(p.color) && !p.suppressCoreFlare)).toBe(true);

    // Caster C hits at delayMs = 20ms (-20 - (-45) = 25ms <= 30ms step, cumulative 50ms from Caster A at -70ms!)
    stepDir.trigger(
      makeEvent({ id: 'rt4f_70_c', kind: 'hit', sourceId: 'ally_C', targetId: 'foe_1', value: 46 }),
      {
        sourcePos: allyCPos,
        targetPos: foe1Pos,
        element: 'earth',
        skillTier: 'heavy',
        delayMs: 20,
      },
    );
    for (const fx of stepAEffects) {
      expect(fx.suppressCoreFlare, `70->45->20ms: Caster A ${fx.kind} at t=+70ms MUST be suppressed`).toBe(true);
    }
    for (const p of stepAParticles) {
      expect(p.suppressCoreFlare, '70->45->20ms: Caster A particles at t=+70ms MUST be suppressed').toBe(true);
      expect(isWarmIvory(p.color), '70->45->20ms: 0 #FFF6DF particle leak at t=+70ms').toBe(false);
    }
    for (const fx of stepBEffects) {
      expect(fx.suppressCoreFlare, `70->45->20ms: Caster B ${fx.kind} at t=+45ms stays same-beat with 20ms`).toBe(false);
    }

    // Render at t = +70ms (Caster A cast_sigil origin at allyAPos must emit 0 #FFF6DF paints!)
    // First advance to t = +70ms and check clean canvas + zero warm-ivory near Caster A's cast_sigil
    const renderDir = new BattleVfxDirector();
    renderDir.trigger(
      makeEvent({ id: 'rt4f_r_a', kind: 'hit', sourceId: 'ally_A', targetId: 'foe_1', value: 42 }),
      {
        sourcePos: allyAPos,
        targetPos: foe1Pos,
        element: 'fire',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 2,
        aoeSpanPos: foe2Pos,
        delayMs: 270,
      },
    );
    renderDir.trigger(
      makeEvent({ id: 'rt4f_r_b', kind: 'hit', sourceId: 'ally_B', targetId: 'foe_1', value: 44 }),
      { sourcePos: allyBPos, targetPos: foe1Pos, skillTier: 'heavy', delayMs: 245 },
    );
    renderDir.update(0.2);
    renderDir.trigger(
      makeEvent({ id: 'rt4f_r_c', kind: 'hit', sourceId: 'ally_C', targetId: 'foe_1', value: 46 }),
      { sourcePos: allyCPos, targetPos: foe1Pos, skillTier: 'heavy', delayMs: 20 },
    );
    // Advance +75ms (t = +75ms: Caster A at +5ms active, Caster B/C had no element sigil at allyAPos)
    renderDir.update(0.075);
    const rec75 = createRecorder();
    renderDir.draw(rec75.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(rec75, '70->45->20ms render at t=+75ms');
    const casterASigilIvoryPaints = rec75.paints.filter(
      (p) =>
        isWarmIvory(p.style) &&
        Math.abs(p.worldX - allyAPos.x) <= 45 &&
        Math.abs(p.worldY - allyAPos.y) <= 45,
    );
    expect(
      casterASigilIvoryPaints,
      '70->45->20ms render at t=+75ms: 0 #FFF6DF core flare leak from Caster A cast_sigil',
    ).toHaveLength(0);

    // Step 4 on stepDir: Caster D hits at delayMs = 0ms -> suppresses Caster B at t=+45ms!
    stepDir.trigger(
      makeEvent({ id: 'rt4f_70_d', kind: 'hit', sourceId: 'ally_D', targetId: 'foe_1', value: 52 }),
      {
        sourcePos: allyDPos,
        targetPos: foe1Pos,
        element: 'wood',
        skillTier: 'heavy',
        delayMs: 0,
      },
    );
    for (const fx of stepBEffects) {
      expect(fx.suppressCoreFlare, `70->45->20->0ms: Caster B ${fx.kind} at t=+45ms MUST be suppressed`).toBe(true);
    }
    for (const p of stepBParticles) {
      expect(p.suppressCoreFlare, '70->45->20->0ms: Caster B particles at t=+45ms MUST be suppressed').toBe(true);
      expect(isWarmIvory(p.color), '70->45->20->0ms: 0 #FFF6DF particle leak at t=+45ms').toBe(false);
    }
  });

  it('RedTeam 4f88159d [P1 Issue #3]: 5-step 15ms chain (270->255->240->225->210ms), later-merge pull-forward (270->295->250ms), and synced hitstop reprojection preserve oldestMergedAgeMs invariants', () => {
    const foe1Pos = BATTLE_STAGE_SLOTS.foeFront;
    const foe2Pos = BATTLE_STAGE_SLOTS.foeBackSlots[0];
    const foe3Pos = BATTLE_STAGE_SLOTS.foeBackSlots[1];

    interface ExtendedStageEffect extends InternalStageEffect {
      readonly sourceId?: string | null;
      readonly oldestSyncedRawDelayMs?: number;
      readonly newestSyncedRawDelayMs?: number;
      readonly oldestUnsyncedAgeMs?: number;
      readonly newestUnsyncedAgeMs?: number;
      readonly rawDelayMs?: number;
    }

    // 1) 5-step 15ms chain: 270 -> 255 -> 240 -> 225 -> 210ms
    //    Catches naive reset `oldestMergedAgeMs = prevAgeMs`: at 225ms, A(-270) is suppressed while B(-255) & C(-240)
    //    survive; at 210ms, B(-255) is 45ms behind -210 and MUST be suppressed!
    const chainDir = new BattleVfxDirector();
    const chainDelays = [270, 255, 240, 225, 210] as const;
    const chainElems: readonly ElementId[] = ['fire', 'water', 'earth', 'wood', 'metal'];
    for (let k = 0; k < chainDelays.length; k += 1) {
      chainDir.trigger(
        makeEvent({ id: `rt4f_15_${k}`, kind: 'hit', sourceId: `ally_${k}`, targetId: 'foe_1', value: 40 + k }),
        {
          sourcePos: { x: 140 + k * 35, y: 240 + (k % 3) * 45 },
          targetPos: foe1Pos,
          element: chainElems[k],
          skillTier: 'heavy',
          isAoe: true,
          aoeTargetCount: 2,
          aoeSpanPos: foe2Pos,
          delayMs: chainDelays[k],
        },
      );
      if (k === 3) {
        // After Step 4 (225ms): A(-270) suppressed, B(-255) and C(-240) still same-beat (<=30ms)
        const fxList = getInternals(chainDir).stageEffects as unknown as ExtendedStageEffect[];
        for (const fx of fxList.filter((e) => e.kind === 'strike_arc' || e.kind === 'aoe_sweep' || e.kind === 'cast_sigil')) {
          if (Math.abs(fx.ageMs - -270) < 1) {
            expect(fx.suppressCoreFlare, `15ms chain step 4: A ${fx.kind} at -270ms MUST be suppressed`).toBe(true);
          } else if (Math.abs(fx.ageMs - -255) < 1 || Math.abs(fx.ageMs - -240) < 1) {
            expect(fx.suppressCoreFlare, `15ms chain step 4: ${fx.kind} at ${fx.ageMs}ms stays unsuppressed`).toBe(false);
          }
        }
      }
    }
    const finalChainFx = getInternals(chainDir).stageEffects as unknown as ExtendedStageEffect[];
    for (const fx of finalChainFx.filter((e) => e.kind === 'strike_arc' || e.kind === 'aoe_sweep' || e.kind === 'cast_sigil')) {
      if (Math.abs(fx.ageMs - -270) < 1 || Math.abs(fx.ageMs - -255) < 1) {
        expect(fx.suppressCoreFlare, `15ms chain step 5: ${fx.kind} at ${fx.ageMs}ms (>30ms behind -210ms) MUST be suppressed`).toBe(true);
      } else if (Math.abs(fx.ageMs - -240) < 1 || Math.abs(fx.ageMs - -225) < 1 || Math.abs(fx.ageMs - -210) < 1) {
        expect(fx.suppressCoreFlare, `15ms chain step 5: ${fx.kind} at ${fx.ageMs}ms (<=30ms from -210ms) stays unsuppressed`).toBe(false);
      }
    }

    // 2) Later-merge then small pull-forward: 270ms -> 295ms (merges later in else branch) -> 250ms (20ms pull-forward)
    //    Caster B at 295ms is 45ms behind 250ms -> MUST be suppressed; Caster A at 270ms is 20ms behind -> stays unsuppressed!
    const laterDir = new BattleVfxDirector();
    laterDir.trigger(
      makeEvent({ id: 'rt4f_lat_a', kind: 'hit', sourceId: 'ally_A', targetId: 'foe_1', value: 42 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: foe1Pos,
        element: 'fire',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 2,
        aoeSpanPos: foe2Pos,
        delayMs: 270,
      },
    );
    laterDir.trigger(
      makeEvent({ id: 'rt4f_lat_b', kind: 'hit', sourceId: 'ally_B', targetId: 'foe_1', value: 44 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        targetPos: foe1Pos,
        element: 'water',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 2,
        aoeSpanPos: foe2Pos,
        delayMs: 295,
      },
    );
    laterDir.trigger(
      makeEvent({ id: 'rt4f_lat_c', kind: 'hit', sourceId: 'ally_C', targetId: 'foe_1', value: 46 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[1],
        targetPos: foe1Pos,
        element: 'earth',
        skillTier: 'heavy',
        delayMs: 250,
      },
    );
    const laterFx = getInternals(laterDir).stageEffects as unknown as ExtendedStageEffect[];
    for (const fx of laterFx.filter((e) => e.kind === 'strike_arc' || e.kind === 'aoe_sweep' || e.kind === 'cast_sigil')) {
      if (Math.abs(fx.ageMs - -295) < 1) {
        expect(fx.suppressCoreFlare, `270->295->250ms: later-merged Caster B ${fx.kind} at -295ms MUST be suppressed`).toBe(true);
      } else if (Math.abs(fx.ageMs - -270) < 1) {
        expect(fx.suppressCoreFlare, `270->295->250ms: Caster A ${fx.kind} at -270ms (20ms behind -250ms) stays unsuppressed`).toBe(false);
      }
    }

    // 3) Hitstop reprojection consistency: boundary-crossing 190ms (unsynced) -> 170ms (synced) followed by
    //    hitstop shifting 170ms -> 305ms (10ms +45ms, 40ms +45ms, plus Caster A's own unsynced 190ms +45ms
    //    hitstop once projected landing crosses 190ms) MUST suppress orphaned unsynced Caster A at 190ms (115ms split-beat!)
    const reprojDir = new BattleVfxDirector();
    reprojDir.trigger(
      makeEvent({ id: 'rt4f_rp_a', kind: 'hit', sourceId: 'ally_A', targetId: 'foe_1', value: 42 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: foe1Pos,
        element: 'fire',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 2,
        aoeSpanPos: foe2Pos,
        delayMs: 190,
      },
    );
    reprojDir.trigger(
      makeEvent({ id: 'rt4f_rp_b', kind: 'hit', sourceId: 'ally_B', targetId: 'foe_1', value: 44 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        targetPos: foe1Pos,
        element: 'water',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 2,
        aoeSpanPos: foe2Pos,
        delayMs: 170,
      },
    );
    // Two resisted light hits (targetId: null, no flash) at 10ms & 40ms inject 2x45ms = 90ms hitstop;
    // because 170+90=260ms crosses Caster A's unsynced 190ms hitstop (+45ms), synced impact_flash
    // lands at -305ms while unsynced Caster A remains at -190ms (115ms gap!)
    reprojDir.trigger(
      makeEvent({ id: 'rt4f_rp_h1', kind: 'hit', sourceId: 'ally_C', targetId: null, value: 6, effectiveness: 'disadvantage' }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[1], targetPos: foe3Pos, skillTier: 'light', delayMs: 10 },
    );
    reprojDir.trigger(
      makeEvent({ id: 'rt4f_rp_h2', kind: 'hit', sourceId: 'ally_C', targetId: null, value: 6, effectiveness: 'disadvantage' }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[1], targetPos: foe3Pos, skillTier: 'light', delayMs: 40 },
    );
    const reprojFx = getInternals(reprojDir).stageEffects as unknown as ExtendedStageEffect[];
    const reprojFlash = reprojFx.find((e) => e.kind === 'impact_flash')!;
    expect(reprojFlash.ageMs).toBeCloseTo(-305, 4);
    for (const fx of reprojFx.filter(
      (e) =>
        (e.kind === 'strike_arc' || e.kind === 'aoe_sweep' || e.kind === 'cast_sigil') &&
        Math.abs(e.ageMs - -190) < 1,
    )) {
      expect(
        fx.suppressCoreFlare,
        `Hitstop reprojection (-170->-305ms): unsynced Caster A ${fx.kind} at -190ms (115ms split-beat) MUST be suppressed`,
      ).toBe(true);
    }
  });

  it('[RedTeam 9c82222e P1] isolates synced vs unsynced merged beat bounds across mid-gap hitstops, unsynced primaries, mixed chains, and hitstop-inverted pull-forwards', () => {
    const foe1Pos = BATTLE_STAGE_SLOTS.foeFront;
    const foe2Pos = BATTLE_STAGE_SLOTS.foeBackSlots[0];
    const foe3Pos = BATTLE_STAGE_SLOTS.foeBackSlots[1];
    interface ExtendedStageEffect extends InternalStageEffect {
      readonly sourceId?: string | null;
      readonly rawDelayMs?: number;
    }

    // Trigger 1a: mid-gap hitstop between effect.rawDelayMs (130) and oldestSyncedRawDelayMs (150)
    // when existing (130ms) itself does not shift
    const dir1a = new BattleVfxDirector();
    dir1a.trigger(
      makeEvent({ id: 'rt9c_1a_a', kind: 'hit', sourceId: 'ally_A', targetId: 'foe_1', value: 40 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: foe1Pos,
        element: 'fire',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 2,
        aoeSpanPos: foe2Pos,
        delayMs: 150,
      },
    );
    dir1a.trigger(
      makeEvent({ id: 'rt9c_1a_b', kind: 'hit', sourceId: 'ally_B', targetId: 'foe_1', value: 42 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        targetPos: foe1Pos,
        element: 'water',
        skillTier: 'heavy',
        delayMs: 130,
      },
    );
    // Mid-gap hitstop at 140ms delays Caster A (150ms -> 195ms) without moving Caster B (130ms)
    dir1a.trigger(
      makeEvent({ id: 'rt9c_1a_h', kind: 'hit', sourceId: 'ally_C', targetId: null, value: 6, effectiveness: 'disadvantage' }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[1], targetPos: foe3Pos, skillTier: 'light', delayMs: 140 },
    );
    const fx1a = getInternals(dir1a).stageEffects as unknown as ExtendedStageEffect[];
    const casterA1a = fx1a.filter(
      (e) =>
        (e.kind === 'strike_arc' || e.kind === 'aoe_sweep' || e.kind === 'cast_sigil') &&
        Math.abs(e.ageMs - -150) < 1,
    );
    expect(casterA1a.length).toBeGreaterThan(0);
    for (const fx of casterA1a) {
      expect(fx.suppressCoreFlare, `Trigger 1a: mid-gap 140ms hitstop MUST suppress Caster A ${fx.kind} at -150ms (projected -195ms vs -130ms)`).toBe(true);
    }

    // Trigger 1c: unsynced primary (200ms) holding synced merged beat (175ms -> -220ms after 10ms hitstop),
    // then 40ms hitstop pushes synced Caster A to -265ms (65ms behind -200ms)
    const dir1c = new BattleVfxDirector();
    dir1c.trigger(
      makeEvent({ id: 'rt9c_1c_h1', kind: 'hit', sourceId: 'ally_C', targetId: null, value: 6, effectiveness: 'disadvantage' }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[1], targetPos: foe3Pos, skillTier: 'light', delayMs: 10 },
    );
    dir1c.trigger(
      makeEvent({ id: 'rt9c_1c_a', kind: 'hit', sourceId: 'ally_A', targetId: 'foe_1', value: 40 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: foe1Pos,
        element: 'fire',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 2,
        aoeSpanPos: foe2Pos,
        delayMs: 175,
      },
    );
    dir1c.trigger(
      makeEvent({ id: 'rt9c_1c_b', kind: 'hit', sourceId: 'ally_B', targetId: 'foe_1', value: 42 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        targetPos: foe1Pos,
        element: 'water',
        skillTier: 'heavy',
        delayMs: 200,
      },
    );
    dir1c.trigger(
      makeEvent({ id: 'rt9c_1c_h2', kind: 'hit', sourceId: 'ally_C', targetId: null, value: 6, effectiveness: 'disadvantage' }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[1], targetPos: foe3Pos, skillTier: 'light', delayMs: 40 },
    );
    const fx1c = getInternals(dir1c).stageEffects as unknown as ExtendedStageEffect[];
    const casterA1c = fx1c.filter(
      (e) =>
        (e.kind === 'strike_arc' || e.kind === 'aoe_sweep' || e.kind === 'cast_sigil') &&
        Math.abs(e.ageMs - -175) < 1,
    );
    expect(casterA1c.length).toBeGreaterThan(0);
    for (const fx of casterA1c) {
      expect(fx.suppressCoreFlare, `Trigger 1c: 40ms hitstop MUST suppress synced Caster A ${fx.kind} held on unsynced -200ms flash`).toBe(true);
    }

    // Trigger 2a: mixed 190(unsynced)->175(synced)->155(synced)->135(synced), then 10ms+40ms (+90ms) hitstop,
    // then 120(synced) MUST still suppress Caster C (155ms -> -245ms, 35ms behind -210ms) without sync poisoning
    const dir2a = new BattleVfxDirector();
    dir2a.trigger(
      makeEvent({ id: 'rt9c_2a_a', kind: 'hit', sourceId: 'ally_A', targetId: 'foe_1', value: 30 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: foe1Pos, element: 'wood', skillTier: 'heavy', delayMs: 190 },
    );
    dir2a.trigger(
      makeEvent({ id: 'rt9c_2a_b', kind: 'hit', sourceId: 'ally_B', targetId: 'foe_1', value: 32 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[0], targetPos: foe1Pos, element: 'water', skillTier: 'heavy', delayMs: 175 },
    );
    dir2a.trigger(
      makeEvent({ id: 'rt9c_2a_c', kind: 'hit', sourceId: 'ally_C', targetId: 'foe_1', value: 34 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[1],
        targetPos: foe1Pos,
        element: 'fire',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 2,
        aoeSpanPos: foe2Pos,
        delayMs: 155,
      },
    );
    dir2a.trigger(
      makeEvent({ id: 'rt9c_2a_d', kind: 'hit', sourceId: 'ally_D', targetId: 'foe_1', value: 36 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: foe1Pos, element: 'earth', skillTier: 'heavy', delayMs: 135 },
    );
    dir2a.trigger(
      makeEvent({ id: 'rt9c_2a_h1', kind: 'hit', sourceId: 'ally_E', targetId: null, value: 6, effectiveness: 'disadvantage' }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[0], targetPos: foe3Pos, skillTier: 'light', delayMs: 10 },
    );
    dir2a.trigger(
      makeEvent({ id: 'rt9c_2a_h2', kind: 'hit', sourceId: 'ally_E', targetId: null, value: 6, effectiveness: 'disadvantage' }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[0], targetPos: foe3Pos, skillTier: 'light', delayMs: 40 },
    );
    dir2a.trigger(
      makeEvent({ id: 'rt9c_2a_e', kind: 'hit', sourceId: 'ally_F', targetId: 'foe_1', value: 38 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[1], targetPos: foe1Pos, element: 'metal', skillTier: 'heavy', delayMs: 120 },
    );
    const fx2a = getInternals(dir2a).stageEffects as unknown as ExtendedStageEffect[];
    const casterC2a = fx2a.filter(
      (e) =>
        (e.kind === 'strike_arc' || e.kind === 'aoe_sweep' || e.kind === 'cast_sigil') &&
        Math.abs(e.ageMs - -155) < 1,
    );
    expect(casterC2a.length).toBeGreaterThan(0);
    for (const fx of casterC2a) {
      expect(fx.suppressCoreFlare, `Trigger 2a: surviving synced Caster C ${fx.kind} at -155ms (projected -245ms vs -210ms) MUST be suppressed`).toBe(true);
    }

    // Trigger 3: 170(synced) + 190(unsynced) -> 10ms hitstop shifts existing to -215 while -190 survives (25ms),
    // then 180(unsynced) supersedes -215 while -190 survives (10ms), then 110(synced, -155ms) MUST suppress -190 (35ms)
    const dir3 = new BattleVfxDirector();
    dir3.trigger(
      makeEvent({ id: 'rt9c_3_a', kind: 'hit', sourceId: 'ally_A', targetId: 'foe_1', value: 36 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: foe1Pos, element: 'water', skillTier: 'heavy', delayMs: 170 },
    );
    dir3.trigger(
      makeEvent({ id: 'rt9c_3_b', kind: 'hit', sourceId: 'ally_B', targetId: 'foe_1', value: 38 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        targetPos: foe1Pos,
        element: 'fire',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 2,
        aoeSpanPos: foe2Pos,
        delayMs: 190,
      },
    );
    dir3.trigger(
      makeEvent({ id: 'rt9c_3_h1', kind: 'hit', sourceId: 'ally_E', targetId: null, value: 6, effectiveness: 'disadvantage' }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[1], targetPos: foe3Pos, skillTier: 'light', delayMs: 10 },
    );
    dir3.trigger(
      makeEvent({ id: 'rt9c_3_c', kind: 'hit', sourceId: 'ally_C', targetId: 'foe_1', value: 40 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: foe1Pos, element: 'earth', skillTier: 'heavy', delayMs: 180 },
    );
    dir3.trigger(
      makeEvent({ id: 'rt9c_3_d', kind: 'hit', sourceId: 'ally_D', targetId: 'foe_1', value: 42 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[1], targetPos: foe1Pos, element: 'metal', skillTier: 'heavy', delayMs: 110 },
    );
    const fx3 = getInternals(dir3).stageEffects as unknown as ExtendedStageEffect[];
    const casterB3 = fx3.filter(
      (e) =>
        (e.kind === 'strike_arc' || e.kind === 'aoe_sweep' || e.kind === 'cast_sigil') &&
        Math.abs(e.ageMs - -190) < 1,
    );
    expect(casterB3.length).toBeGreaterThan(0);
    for (const fx of casterB3) {
      expect(fx.suppressCoreFlare, `Trigger 3: surviving unsynced Caster B ${fx.kind} at -190ms (35ms behind -155ms) MUST be suppressed`).toBe(true);
    }

    // Trigger 1c-same-clock (exact RED->GREEN repro): active 25ms hitstop via update(0.02) aligns
    // unsynced Caster B (200ms) and synced Caster A (175ms -> projected -200ms); subsequent 10ms hitstop
    // pushes synced Caster A to -290ms while unsynced Caster B stays at -200ms (90ms split-beat!)
    const dir1cExact = new BattleVfxDirector();
    dir1cExact.trigger(
      makeEvent({ id: 'rt9c_1ce_h0', kind: 'hit', sourceId: 'ally_E', targetId: null, value: 6, effectiveness: 'disadvantage' }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[1], targetPos: foe3Pos, skillTier: 'light', delayMs: 0 },
    );
    dir1cExact.update(0.02); // 20ms elapsed -> 25ms active hitstop remaining
    dir1cExact.trigger(
      makeEvent({ id: 'rt9c_1ce_b', kind: 'hit', sourceId: 'ally_B', targetId: 'foe_1', value: 42 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: foe1Pos, element: 'water', skillTier: 'heavy', delayMs: 200 },
    );
    dir1cExact.trigger(
      makeEvent({ id: 'rt9c_1ce_a', kind: 'hit', sourceId: 'ally_A', targetId: 'foe_1', value: 40 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        targetPos: foe1Pos,
        element: 'fire',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 2,
        aoeSpanPos: foe2Pos,
        delayMs: 175,
      },
    );
    // Advance 10ms inside hitstop: unsynced flash advances -200->-190ms while synced Caster A stays frozen at raw 175ms!
    dir1cExact.update(0.01);
    dir1cExact.trigger(
      makeEvent({ id: 'rt9c_1ce_h1', kind: 'hit', sourceId: 'ally_E', targetId: null, value: 6, effectiveness: 'disadvantage' }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[1], targetPos: foe3Pos, skillTier: 'light', delayMs: 10 },
    );
    const fx1ce = getInternals(dir1cExact).stageEffects as unknown as ExtendedStageEffect[];
    const flash1ce = fx1ce.find((e) => e.kind === 'impact_flash')!;
    expect(flash1ce.ageMs).toBeCloseTo(-190, 4);
    const casterA1ce = fx1ce.filter(
      (e) =>
        (e.kind === 'strike_arc' || e.kind === 'aoe_sweep' || e.kind === 'cast_sigil') &&
        Math.abs(e.ageMs - -175) < 1,
    );
    expect(casterA1ce.length).toBeGreaterThan(0);
    for (const fx of casterA1ce) {
      expect(
        fx.suppressCoreFlare,
        `Trigger 1c-exact: unsynced -190ms flash holding synced Caster A (raw 175ms, projected -280ms) MUST suppress ${fx.kind}`,
      ).toBe(true);
    }

    // Trigger e36437e6 [P1 #1]: equal-ageMs synced merge when existing flash was held unshifted by <3Hz governor
    // Beat 2 at 500ms blocks flash #2 (raw 150ms) from shifting on hitstop #1 (10ms +45ms);
    // Event B (raw 105ms -> projected -150ms) merges at equal ageMs (-150 === -150);
    // hitstop #2 (40ms +45ms) pushes Event B to -195ms (45ms off flash #2 at -150ms) -> Event B MUST be suppressed!
    const dirEqSync = new BattleVfxDirector();
    dirEqSync.trigger(
      makeEvent({ id: 'rte3_beat2', kind: 'hit', sourceId: 'ally_D', targetId: 'foe_2', value: 45 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[1], targetPos: foe2Pos, element: 'metal', skillTier: 'heavy', delayMs: 500 },
    );
    dirEqSync.trigger(
      makeEvent({ id: 'rte3_a', kind: 'hit', sourceId: 'ally_A', targetId: 'foe_1', value: 40 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: foe1Pos, element: 'fire', skillTier: 'heavy', delayMs: 150 },
    );
    dirEqSync.trigger(
      makeEvent({ id: 'rte3_h1', kind: 'hit', sourceId: 'ally_E', targetId: null, value: 6, effectiveness: 'disadvantage' }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[1], targetPos: foe3Pos, skillTier: 'light', delayMs: 10 },
    );
    dirEqSync.trigger(
      makeEvent({ id: 'rte3_b', kind: 'hit', sourceId: 'ally_B', targetId: 'foe_1', value: 42 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        targetPos: foe1Pos,
        element: 'water',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 2,
        aoeSpanPos: foe2Pos,
        delayMs: 105,
      },
    );
    dirEqSync.trigger(
      makeEvent({ id: 'rte3_h2', kind: 'hit', sourceId: 'ally_E', targetId: null, value: 6, effectiveness: 'disadvantage' }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[1], targetPos: foe3Pos, skillTier: 'light', delayMs: 40 },
    );
    const fxEqSync = getInternals(dirEqSync).stageEffects as unknown as ExtendedStageEffect[];
    const eventBEqSync = fxEqSync.filter(
      (e) =>
        (e.kind === 'strike_arc' || e.kind === 'aoe_sweep' || e.kind === 'cast_sigil' || e.kind === 'element_projectile') &&
        Math.abs(e.ageMs - -105) < 1,
    );
    expect(eventBEqSync.length).toBeGreaterThan(0);
    for (const fx of eventBEqSync) {
      expect(
        fx.suppressCoreFlare,
        `Trigger e36437e6 #1: equal-ageMs synced Event B ${fx.kind} at -105ms (projected -195ms vs unshifted -150ms flash) MUST be suppressed`,
      ).toBe(true);
    }
  });

  it('[RedTeam 19aee2db P1 #3] resyncs paired UnitHitFlash and suppresses paired level_up/bind_success left >30ms behind on <=30ms impact_flash pull-forward', () => {
    const foe1Pos = BATTLE_STAGE_SLOTS.foeFront;

    // 1. light hit('foe_1')@225 (queues UnitHitFlash 'foe_1' -225, no impact_flash)
    //    + heavy hit(targetId=null, same foe1Pos)@200 (queues impact_flash -200, UnitHitFlash stays -225)
    //    + heavy hit(targetId='foe_1', same foe1Pos)@180 (pull-forward delta=20ms <= 30ms):
    //    canScheduleImpactFlashAt exempts UnitHitFlash('foe_1', -225) because |-225 - (-200)| = 25 <= 30,
    //    so the <=30ms else branch MUST resync UnitHitFlash('foe_1') to -180 (preventing 45ms / 22.2Hz strobe!).
    const flashDir = new BattleVfxDirector();
    flashDir.trigger(
      makeEvent({ id: 'rt19_light_225', kind: 'hit', sourceId: 'ally_B', targetId: 'foe_1', value: 12 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[0], targetPos: foe1Pos, element: 'fire', skillTier: 'light', delayMs: 225 },
    );
    flashDir.trigger(
      makeEvent({ id: 'rt19_heavy_null_200', kind: 'hit', sourceId: 'ally_A', targetId: null, value: 42 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: foe1Pos, element: 'water', skillTier: 'heavy', delayMs: 200 },
    );
    const internalsFlash = getInternals(flashDir);
    const preUnitFlash = internalsFlash.hitFlashes.find((h) => h.unitId === 'foe_1');
    expect(preUnitFlash?.ageMs).toBe(-225);

    flashDir.trigger(
      makeEvent({ id: 'rt19_sb_180', kind: 'shield_break', sourceId: 'ally_C', targetId: 'foe_1', value: null }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[1], targetPos: foe1Pos, element: 'metal', delayMs: 180 },
    );
    const pulledImpact = internalsFlash.stageEffects.find(
      (e) => e.kind === 'impact_flash' && e.targetId === 'foe_1',
    );
    const postUnitFlash = internalsFlash.hitFlashes.find((h) => h.unitId === 'foe_1');
    expect(pulledImpact?.ageMs).toBe(-180);
    expect(
      Math.abs((postUnitFlash?.ageMs ?? -999) - (pulledImpact?.ageMs ?? 0)),
      'paired UnitHitFlash MUST resync within <=30ms of pulled-forward impact_flash (no 45ms / 22.2Hz strobe)',
    ).toBeLessThanOrEqual(30);
    expect(postUnitFlash?.ageMs).toBe(-180);

    // [RedTeam 24b4ea97 P1 #1]: when heavy@200 + heavy@225 (same beat, coalesces with flashAllowed=true ->
    // unsuppressed -225ms choreography & #FFF6DF particles) is pulled forward by <=30ms to 180ms (else branch),
    // the trailing -225ms strike_arc/cast_sigil/element_projectile/element_residue & #FFF6DF particles left 45ms
    // behind -180ms MUST be suppressed (0 #FFF6DF strobe paints at t=226ms!).
    const choreoDir = new BattleVfxDirector();
    choreoDir.trigger(
      makeEvent({ id: 'rt24_h200', kind: 'hit', sourceId: 'ally_A', targetId: null, value: 42 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: foe1Pos, element: 'water', skillTier: 'heavy', delayMs: 200 },
    );
    choreoDir.trigger(
      makeEvent({ id: 'rt24_h225', kind: 'hit', sourceId: 'ally_B', targetId: 'foe_1', value: 44, effectiveness: 'advantage' }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[0], targetPos: foe1Pos, element: 'fire', skillTier: 'heavy', delayMs: 225 },
    );
    const cInt = getInternals(choreoDir);
    const preTrailingChoreo = cInt.stageEffects.filter(
      (e) =>
        e.ageMs === -225 &&
        (e.kind === 'strike_arc' ||
          e.kind === 'cast_sigil' ||
          e.kind === 'element_projectile' ||
          e.kind === 'element_residue'),
    );
    expect(preTrailingChoreo.length, 'heavy fire hit @ 225ms emits unsuppressed choreography').toBeGreaterThan(0);
    expect(preTrailingChoreo.some((fx) => fx.suppressCoreFlare === false)).toBe(true);

    choreoDir.trigger(
      makeEvent({ id: 'rt24_sb180', kind: 'shield_break', sourceId: 'ally_C', targetId: 'foe_1', value: null }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[1], targetPos: foe1Pos, element: 'metal', delayMs: 180 },
    );
    for (const fx of preTrailingChoreo) {
      expect(
        fx.suppressCoreFlare,
        `trailing -225ms ${fx.kind} left 45ms behind pulled-forward -180ms beat MUST be suppressed`,
      ).toBe(true);
    }
    const trailingIvoryParticles = cInt.particles.filter(
      (p) => p.active && p.ageMs === -225 && p.color.toUpperCase() === '#FFF6DF',
    );
    expect(
      trailingIvoryParticles.length,
      'trailing -225ms particles MUST NOT retain #FFF6DF warm-ivory glow',
    ).toBe(0);
    // Isolate only the suppressed -225ms beat (removing the valid -180/-200ms beat effects/particles)
    // and step via 25ms ticks to t=250ms: Canvas2D draw() MUST emit 0 #FFF6DF paints from the suppressed -225ms beat!
    for (let i = cInt.stageEffects.length - 1; i >= 0; i--) {
      if (cInt.stageEffects[i]!.ageMs !== -225) {
        cInt.stageEffects.splice(i, 1);
      }
    }
    for (const p of cInt.particles) {
      if (p.active && p.ageMs !== -225) {
        (p as { active: boolean }).active = false;
      }
    }
    for (let step = 0; step < 10; step++) {
      choreoDir.update(0.025);
    }
    const rec250 = createRecorder();
    choreoDir.draw(rec250.ctx, 1280, 720);
    const ivoryAt250 = rec250.paints.filter((p) => p.style.toUpperCase().includes('FFF6DF'));
    expect(
      ivoryAt250.length,
      'suppressed -225ms beat MUST emit 0 #FFF6DF warm-ivory paints on Canvas2D draw()',
    ).toBe(0);

    // Direct <=30ms else-branch guard: when impact_flash@200 has no prior merged history (enters else branch on 200->180)
    // and an unsuppressed trailing strike_arc + #FFF6DF particle sit at -225ms (45ms behind -180ms),
    // the else branch MUST suppress BOTH the trailing choreography and the #FFF6DF particle.
    const elseDir = new BattleVfxDirector();
    elseDir.trigger(
      makeEvent({ id: 'rt24_e200', kind: 'hit', sourceId: 'ally_A', targetId: 'foe_1', value: 42 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: foe1Pos, element: 'water', skillTier: 'heavy', delayMs: 200 },
    );
    const eInt = getInternals(elseDir);
    const baseStrike = eInt.stageEffects.find((e) => e.kind === 'strike_arc' && e.targetId === 'foe_1')!;
    expect(baseStrike).toBeDefined();
    // Clone an unsuppressed trailing strike_arc & #FFF6DF particle at -225ms without touching oldestUnsyncedAgeMs
    eInt.stageEffects.push({ ...baseStrike, ageMs: -225, suppressCoreFlare: false });
    const baseParticle = eInt.particles.find((p) => p.active && p.ageMs === -200);
    if (baseParticle !== undefined) {
      const freeSlot = eInt.particles.find((p) => !p.active);
      if (freeSlot !== undefined) {
        Object.assign(freeSlot, { ...baseParticle, active: true, ageMs: -225, color: '#FFF6DF' });
      }
    }
    elseDir.trigger(
      makeEvent({ id: 'rt24_e180', kind: 'shield_break', sourceId: 'ally_C', targetId: 'foe_1', value: null }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[1], targetPos: foe1Pos, element: 'metal', delayMs: 180 },
    );
    const trailingElseStrike = eInt.stageEffects.find((e) => e.kind === 'strike_arc' && e.ageMs === -225);
    expect(
      trailingElseStrike?.suppressCoreFlare,
      '<=30ms else branch MUST suppress trailing -225ms strike_arc left 45ms behind -180ms',
    ).toBe(true);
    const trailingElseIvory = eInt.particles.filter(
      (p) => p.active && p.ageMs === -225 && p.color.toUpperCase() === '#FFF6DF',
    );
    expect(
      trailingElseIvory.length,
      '<=30ms else branch MUST strip #FFF6DF from trailing -225ms impact particles',
    ).toBe(0);

    // 2. hit@200 + level_up@225 + hit@180 (delta=20ms <= 30ms):
    //    level_up left 45ms behind pulled-forward -180ms impact_flash MUST be suppressed with 0 #FFF6DF paints.
    const lvDir = new BattleVfxDirector();
    lvDir.trigger(
      makeEvent({ id: 'rt19_lv_hit_200', kind: 'hit', sourceId: 'ally_A', targetId: 'foe_1', value: 38 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: foe1Pos, element: 'fire', skillTier: 'heavy', delayMs: 200 },
    );
    lvDir.triggerLevelUp(4, BATTLE_STAGE_SLOTS.allyFront, '气血+3', 225);
    const lvInt = getInternals(lvDir);
    expect(lvInt.stageEffects.find((e) => e.kind === 'level_up')?.suppressCoreFlare).toBe(false);

    lvDir.trigger(
      makeEvent({ id: 'rt19_lv_hit_180', kind: 'hit', sourceId: 'ally_B', targetId: 'foe_1', value: 44 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[0], targetPos: foe1Pos, element: 'water', skillTier: 'heavy', delayMs: 180 },
    );
    const pulledLvImpact = lvInt.stageEffects.find(
      (e) => e.kind === 'impact_flash' && e.targetId === 'foe_1',
    );
    const supersededLv = lvInt.stageEffects.find((e) => e.kind === 'level_up');
    expect(pulledLvImpact?.ageMs).toBe(-180);
    expect(
      supersededLv?.suppressCoreFlare,
      'level_up at -225ms left 45ms behind pulled-forward -180ms impact_flash MUST set suppressCoreFlare=true',
    ).toBe(true);
  });

  it('[RedTeam 19aee2db R2-1 P1] <=30ms synced impact_flash pull-forward does NOT double-project hitstop or delay an earlier/same-beat UnitHitFlash backward', () => {
    const foe1Pos = BATTLE_STAGE_SLOTS.foeFront;

    // 1. Lead light hit(0ms, targetId: null) starts 45ms hitstop without scheduling a flash at t=0.
    // 2. corrode_tick('foe_1', delayMs=180) -> unsynced UnitHitFlash at ageMs=-180, rawDelayMs=180, sync=false (0 pending hitstop).
    // 3. heavy hit(targetId: null, foe1Pos, delayMs=200) -> impact_flash at ageMs=-200, rawDelayMs=200, sync=false.
    // 4. heavy hit('foe_1', foe1Pos, delayMs=140) -> synced impact_flash at ageMs=-(45+140)=-185, rawDelayMs=140, sync=true;
    //    pulls existing -200 -> -185 (delta=15ms <= 30ms, enters else branch).
    //    UnitHitFlash('foe_1') at -180 is 5ms EARLIER than -185 (within 30ms);
    //    line 3213 MUST NOT double-project existing.ageMs (-185 -> -275) or delay UnitHitFlash backward to -185 / raw=140 / sync=true!
    const dir = new BattleVfxDirector();
    dir.trigger(
      makeEvent({ id: 'rt_r2_lead0', kind: 'hit', sourceId: 'ally_A', targetId: null, value: 14 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
        element: 'wood',
        skillTier: 'light',
        delayMs: 0,
      },
    );
    dir.trigger(
      makeEvent({ id: 'rt_r2_c180', kind: 'corrode_tick', sourceId: null, targetId: 'foe_1', value: 12 }),
      {
        sourcePos: foe1Pos,
        targetPos: foe1Pos,
        element: 'earth',
        delayMs: 180,
      },
    );
    dir.trigger(
      makeEvent({ id: 'rt_r2_h200', kind: 'hit', sourceId: 'ally_A', targetId: null, value: 42 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: foe1Pos,
        element: 'water',
        skillTier: 'heavy',
        delayMs: 200,
      },
    );
    const internals = getInternals(dir);
    const preUnit = internals.hitFlashes.find((h) => h.unitId === 'foe_1');
    expect(preUnit?.ageMs).toBe(-180);

    dir.trigger(
      makeEvent({ id: 'rt_r2_h140', kind: 'hit', sourceId: 'ally_C', targetId: 'foe_1', value: 46 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        targetPos: foe1Pos,
        element: 'metal',
        skillTier: 'heavy',
        delayMs: 140,
      },
    );
    const postImpact = internals.stageEffects.find(
      (e) => e.kind === 'impact_flash' && e.targetId === 'foe_1',
    );
    const postUnit = internals.hitFlashes.find((h) => h.unitId === 'foe_1');
    expect(postImpact?.ageMs).toBe(-185);
    expect(
      postUnit?.ageMs,
      'earlier UnitHitFlash(-180) MUST NOT be delayed backward to -185 by double-projection',
    ).toBe(-180);
    expect(
      postUnit?.syncDelayWithHitstop,
      'earlier unsynced UnitHitFlash MUST NOT have syncDelayWithHitstop corrupted to true',
    ).toBe(false);

    // Same-timestamp case (light hit @ 180 + heavy @ 195 + synced heavy @ 135 -> both at -180ms):
    // MUST NOT mutate UnitHitFlash rawDelayMs/syncDelayWithHitstop on 0ms difference!
    const dirSame = new BattleVfxDirector();
    dirSame.trigger(
      makeEvent({ id: 'rt_r2_s0', kind: 'hit', sourceId: 'ally_A', targetId: null, value: 14 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
        element: 'wood',
        skillTier: 'light',
        delayMs: 0,
      },
    );
    dirSame.trigger(
      makeEvent({ id: 'rt_r2_s180', kind: 'hit', sourceId: 'ally_B', targetId: 'foe_1', value: 12 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[1],
        targetPos: foe1Pos,
        element: 'fire',
        skillTier: 'light',
        delayMs: 180,
      },
    );
    dirSame.trigger(
      makeEvent({ id: 'rt_r2_s195', kind: 'hit', sourceId: 'ally_A', targetId: null, value: 42 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: foe1Pos,
        element: 'water',
        skillTier: 'heavy',
        delayMs: 195,
      },
    );
    dirSame.trigger(
      makeEvent({ id: 'rt_r2_s135', kind: 'hit', sourceId: 'ally_C', targetId: 'foe_1', value: 46 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        targetPos: foe1Pos,
        element: 'metal',
        skillTier: 'heavy',
        delayMs: 135,
      },
    );
    const sameInt = getInternals(dirSame);
    const postSameUnit = sameInt.hitFlashes.find((h) => h.unitId === 'foe_1');
    expect(postSameUnit?.ageMs).toBe(-180);
    expect(postSameUnit?.rawDelayMs, '0ms same-timestamp UnitHitFlash rawDelayMs(180) MUST NOT be corrupted to 135').toBe(180);
    expect(postSameUnit?.syncDelayWithHitstop).toBe(false);

    // Trailing case: UnitHitFlash at -225 left 40ms behind pulled-forward synced impact_flash(-185) STILL pulls forward to -185/raw=140
    const dirTrail = new BattleVfxDirector();
    dirTrail.trigger(
      makeEvent({ id: 'rt_r2_t0', kind: 'hit', sourceId: 'ally_A', targetId: null, value: 14 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
        element: 'wood',
        skillTier: 'light',
        delayMs: 0,
      },
    );
    dirTrail.trigger(
      makeEvent({ id: 'rt_r2_t225', kind: 'corrode_tick', sourceId: null, targetId: 'foe_1', value: 12 }),
      {
        sourcePos: foe1Pos,
        targetPos: foe1Pos,
        element: 'earth',
        delayMs: 225,
      },
    );
    dirTrail.trigger(
      makeEvent({ id: 'rt_r2_t200', kind: 'hit', sourceId: 'ally_A', targetId: null, value: 42 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: foe1Pos,
        element: 'water',
        skillTier: 'heavy',
        delayMs: 200,
      },
    );
    dirTrail.trigger(
      makeEvent({ id: 'rt_r2_t140', kind: 'hit', sourceId: 'ally_C', targetId: 'foe_1', value: 46 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        targetPos: foe1Pos,
        element: 'metal',
        skillTier: 'heavy',
        delayMs: 140,
      },
    );
    const trailInt = getInternals(dirTrail);
    const postTrailUnit = trailInt.hitFlashes.find((h) => h.unitId === 'foe_1');
    expect(postTrailUnit?.ageMs, 'trailing UnitHitFlash(-225) left 40ms behind -185 MUST pull forward').toBe(-185);
    expect(postTrailUnit?.rawDelayMs).toBe(140);
    expect(postTrailUnit?.syncDelayWithHitstop).toBe(true);
  });
});
