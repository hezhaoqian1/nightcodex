import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

const withAlphaProbe = vi.hoisted(() => ({ calls: 0 }));

vi.mock('../src/render/palette', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/render/palette')>();
  return {
    ...actual,
    withAlpha: (hex: string, alpha: number): string => {
      withAlphaProbe.calls += 1;
      return actual.withAlpha(hex, alpha);
    },
  };
});

import { findForbiddenTerm } from '../src/data/index';
import { BATTLE_STAGE_SLOTS, VIEWPORT } from '../src/render/coords';
import { PALETTE } from '../src/render/palette';
import { BattleVfxDirector, type VfxDirectorOptions } from '../src/render/vfx';
import type { BattleEventKind, BattleEventView } from '../src/ui/viewModel';

interface Matrix2D {
  readonly a: number; readonly b: number; readonly c: number;
  readonly d: number; readonly e: number; readonly f: number;
}

interface SavedState {
  readonly m: Matrix2D;
  readonly fillStyle: string; readonly strokeStyle: string;
  readonly lineWidth: number; readonly lineCap: CanvasLineCap;
  readonly lineJoin: CanvasLineJoin; readonly miterLimit: number;
  readonly globalAlpha: number; readonly font: string;
  readonly textAlign: CanvasTextAlign; readonly textBaseline: CanvasTextBaseline;
  readonly lineDash: readonly number[];
}

interface RecorderOptions {
  readonly matrix?: Matrix2D;
  readonly omitTransformAccess?: boolean;
  readonly throwOn?: 'fillText' | 'strokeText' | null;
}

interface CalloutParityRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly paintOps: string[];
  readonly nonFinite: string[];
  saveCount: number; restoreCount: number;
  fontSetCount: number; fontGetCount: number;
  textAlignSetCount: number; textBaselineSetCount: number;
  getSaveDepth(): number;
  getMinSaveDepth(): number;
  getStateSnapshot(): SavedState;
  digest(): string;
}

function fmt(n: number, digits = 3): string {
  return Number.isFinite(n) ? (Math.abs(n) < 5e-7 ? 0 : n).toFixed(digits) : String(n);
}

function xformPt(m: Matrix2D, x: number, y: number): string {
  return `${fmt(m.a * x + m.c * y + m.e)},${fmt(m.b * x + m.d * y + m.f)}`;
}

function createCalloutParityRecorder(opts?: RecorderOptions): CalloutParityRecorder {
  const paintOps: string[] = [];
  const nonFinite: string[] = [];
  let m: Matrix2D = opts?.matrix ?? { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  let fillStyle: string = PALETTE.inkDeep;
  let strokeStyle: string = PALETTE.inkDeep;
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let miterLimit = 10;
  let globalAlpha = 1;
  let font = '14px sans-serif';
  let textAlign: CanvasTextAlign = 'start';
  let textBaseline: CanvasTextBaseline = 'alphabetic';
  let lineDash: number[] = [];
  let saveDepth = 0;
  let minSaveDepth = 0;
  const stack: SavedState[] = [];
  let pathSegs: string[] = [];

  const checkNums = (op: string, nums: readonly number[]): void => {
    for (let i = 0; i < nums.length; i += 1) {
      if (!Number.isFinite(nums[i])) nonFinite.push(`${op}[${i}]=${String(nums[i])}`);
    }
  };

  const snap = (): SavedState => ({
    m: { ...m }, fillStyle, strokeStyle, lineWidth, lineCap, lineJoin, miterLimit,
    globalAlpha, font, textAlign, textBaseline, lineDash: [...lineDash],
  });

  const rec: CalloutParityRecorder = {
    ctx: null as unknown as CanvasRenderingContext2D,
    paintOps, nonFinite,
    saveCount: 0, restoreCount: 0, fontSetCount: 0, fontGetCount: 0,
    textAlignSetCount: 0, textBaselineSetCount: 0,
    getSaveDepth: () => saveDepth,
    getMinSaveDepth: () => minSaveDepth,
    getStateSnapshot: snap,
    digest: () => crypto.createHash('sha256').update(paintOps.join('\n')).digest('hex').slice(0, 24),
  };

  const ctxObj: Record<string, unknown> = {
    get fillStyle(): string { return fillStyle; },
    set fillStyle(v: string) { fillStyle = String(v); },
    get strokeStyle(): string { return strokeStyle; },
    set strokeStyle(v: string) { strokeStyle = String(v); },
    get lineWidth(): number { return lineWidth; },
    set lineWidth(v: number) { checkNums('lineWidth', [v]); lineWidth = v; },
    get lineCap(): CanvasLineCap { return lineCap; },
    set lineCap(v: CanvasLineCap) { lineCap = v; },
    get lineJoin(): CanvasLineJoin { return lineJoin; },
    set lineJoin(v: CanvasLineJoin) { lineJoin = v; },
    get miterLimit(): number { return miterLimit; },
    set miterLimit(v: number) { checkNums('miterLimit', [v]); miterLimit = v; },
    get globalAlpha(): number { return globalAlpha; },
    set globalAlpha(v: number) { checkNums('globalAlpha', [v]); globalAlpha = v; },
    get font(): string { rec.fontGetCount += 1; return font; },
    set font(v: string) { rec.fontSetCount += 1; font = v; },
    get textAlign(): CanvasTextAlign { return textAlign; },
    set textAlign(v: CanvasTextAlign) { rec.textAlignSetCount += 1; textAlign = v; },
    get textBaseline(): CanvasTextBaseline { return textBaseline; },
    set textBaseline(v: CanvasTextBaseline) { rec.textBaselineSetCount += 1; textBaseline = v; },
    save(): void { saveDepth += 1; rec.saveCount += 1; stack.push(snap()); },
    restore(): void {
      saveDepth -= 1;
      rec.restoreCount += 1;
      if (saveDepth < minSaveDepth) minSaveDepth = saveDepth;
      const p = stack.pop();
      if (p !== undefined) {
        ({ m, fillStyle, strokeStyle, lineWidth, lineCap, lineJoin, miterLimit, globalAlpha, font, textAlign, textBaseline } = p);
        lineDash = [...p.lineDash];
      }
    },
    translate(tx: number, ty: number): void {
      checkNums('translate', [tx, ty]);
      m = { a: m.a, b: m.b, c: m.c, d: m.d, e: m.a * tx + m.c * ty + m.e, f: m.b * tx + m.d * ty + m.f };
    },
    scale(sx: number, sy: number): void {
      checkNums('scale', [sx, sy]);
      m = { a: m.a * sx, b: m.b * sx, c: m.c * sy, d: m.d * sy, e: m.e, f: m.f };
    },
    rotate(rad: number): void {
      checkNums('rotate', [rad]);
      const c = Math.cos(rad);
      const s = Math.sin(rad);
      m = { a: m.a * c + m.c * s, b: m.b * c + m.d * s, c: m.c * c - m.a * s, d: m.d * c - m.b * s, e: m.e, f: m.f };
    },
    setLineDash(segs: readonly number[]): void { checkNums('setLineDash', segs); lineDash = [...segs]; },
    beginPath(): void { pathSegs = []; },
    closePath(): void { pathSegs.push('Z'); },
    moveTo(x: number, y: number): void { checkNums('moveTo', [x, y]); pathSegs.push(`M${xformPt(m, x, y)}`); },
    lineTo(x: number, y: number): void { checkNums('lineTo', [x, y]); pathSegs.push(`L${xformPt(m, x, y)}`); },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      checkNums('quad', [cpx, cpy, x, y]);
      pathSegs.push(`Q${xformPt(m, cpx, cpy)}:${xformPt(m, x, y)}`);
    },
    bezierCurveTo(x1: number, y1: number, x2: number, y2: number, x: number, y: number): void {
      checkNums('bezier', [x1, y1, x2, y2, x, y]);
      pathSegs.push(`C${xformPt(m, x1, y1)}:${xformPt(m, x2, y2)}:${xformPt(m, x, y)}`);
    },
    arc(x: number, y: number, r: number, sa: number, ea: number): void {
      checkNums('arc', [x, y, r, sa, ea]);
      pathSegs.push(`A${xformPt(m, x, y)}:${fmt(r * Math.hypot(m.a, m.b))}:${fmt(sa)}:${fmt(ea)}`);
    },
    rect(x: number, y: number, w: number, h: number): void {
      checkNums('rect', [x, y, w, h]);
      pathSegs.push(`R${xformPt(m, x, y)}:${xformPt(m, x + w, y + h)}`);
    },
    clip(): void {},
    fill(): void { paintOps.push(`F|${fillStyle}|a=${fmt(globalAlpha, 4)}|${pathSegs.join(';')}`); },
    stroke(): void {
      paintOps.push(`S|${strokeStyle}|a=${fmt(globalAlpha, 4)}|w=${fmt(lineWidth, 3)}|c=${lineCap}|j=${lineJoin}|ml=${fmt(miterLimit, 2)}|d=${lineDash.join(',')}|${pathSegs.join(';')}`);
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      checkNums('fillRect', [x, y, w, h]);
      paintOps.push(`FR|${fillStyle}|a=${fmt(globalAlpha, 4)}|${xformPt(m, x, y)}->${xformPt(m, x + w, y + h)}`);
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      checkNums('strokeRect', [x, y, w, h]);
      paintOps.push(`SR|${strokeStyle}|a=${fmt(globalAlpha, 4)}|w=${fmt(lineWidth, 3)}|${xformPt(m, x, y)}->${xformPt(m, x + w, y + h)}`);
    },
    strokeText(text: string, x: number, y: number, maxW?: number): void {
      if (opts?.throwOn === 'strokeText') throw new Error('injected strokeText failure');
      checkNums('strokeText', maxW !== undefined ? [x, y, maxW] : [x, y]);
      paintOps.push(`ST|${text}|${xformPt(m, x, y)}|sc=${fmt(m.a, 4)},${fmt(m.d, 4)}|mw=${maxW !== undefined ? fmt(maxW, 2) : '-'}|f=${font}|ta=${textAlign}|tb=${textBaseline}|${strokeStyle}|w=${fmt(lineWidth, 3)}|c=${lineCap}|j=${lineJoin}|ml=${fmt(miterLimit, 2)}|a=${fmt(globalAlpha, 4)}`);
    },
    fillText(text: string, x: number, y: number, maxW?: number): void {
      if (opts?.throwOn === 'fillText') throw new Error('injected fillText failure');
      checkNums('fillText', maxW !== undefined ? [x, y, maxW] : [x, y]);
      paintOps.push(`FT|${text}|${xformPt(m, x, y)}|sc=${fmt(m.a, 4)},${fmt(m.d, 4)}|mw=${maxW !== undefined ? fmt(maxW, 2) : '-'}|f=${font}|ta=${textAlign}|tb=${textBaseline}|${fillStyle}|a=${fmt(globalAlpha, 4)}`);
    },
    measureText(text: string): TextMetrics {
      const mPx = /(\d+(?:\.\d+)?)px/.exec(font);
      return { width: text.length * (mPx ? Number(mPx[1]) : 16) * 0.62 } as TextMetrics;
    },
    createRadialGradient: () => ({ addColorStop: () => {} }),
  };

  if (!opts?.omitTransformAccess) {
    ctxObj.getTransform = (): Matrix2D => ({ ...m });
    ctxObj.setTransform = (a: number, b: number, c: number, d: number, e: number, f: number): void => {
      checkNums('setTransform', [a, b, c, d, e, f]);
      m = { a, b, c, d, e, f };
    };
  }

  Object.defineProperty(rec, 'ctx', { value: ctxObj as unknown as CanvasRenderingContext2D });
  return rec;
}

function makeEvent(id: string, kind: BattleEventKind, opts?: Partial<Omit<BattleEventView, 'id' | 'kind'>>): BattleEventView {
  return {
    id, kind,
    sourceId: opts?.sourceId ?? 'ally_1',
    targetId: opts?.targetId ?? 'foe_1',
    value: opts?.value !== undefined ? opts.value : 36,
    effectiveness: opts?.effectiveness ?? null,
    label: opts?.label ?? '',
  };
}

function triggerFullCalloutSuite(director: BattleVfxDirector, wave: number): void {
  const foeF = BATTLE_STAGE_SLOTS.foeFront;
  const foeB0 = BATTLE_STAGE_SLOTS.foeBackSlots[0]!;
  const foeB1 = BATTLE_STAGE_SLOTS.foeBackSlots[1]!;
  const allyF = BATTLE_STAGE_SLOTS.allyFront;
  const allyB0 = BATTLE_STAGE_SLOTS.allyBackSlots[0]!;
  const p = `w${wave}`;
  // 3 consecutive AoE hits (identical damage font) + full semantic/clan callout mix
  director.trigger(makeEvent(`${p}_dmg1`, 'hit', { value: 44 + wave, targetId: 'foe_1' }), { sourcePos: allyF, targetPos: foeF, element: 'metal' });
  director.trigger(makeEvent(`${p}_dmg2`, 'hit', { value: 38 + wave, targetId: 'foe_2' }), { sourcePos: allyF, targetPos: foeB0, element: 'metal' });
  director.trigger(makeEvent(`${p}_dmg3`, 'hit', { value: 31 + wave, targetId: 'foe_3' }), { sourcePos: allyF, targetPos: foeB1, element: 'metal' });
  director.trigger(makeEvent(`${p}_adv`, 'hit', { value: 68 + wave, effectiveness: 'advantage', targetId: 'foe_2' }), { sourcePos: allyF, targetPos: foeB0, element: 'fire' });
  director.trigger(makeEvent(`${p}_dis`, 'hit', { value: 19, effectiveness: 'disadvantage', targetId: 'foe_3' }), { sourcePos: allyF, targetPos: foeB1, element: 'water' });
  director.trigger(makeEvent(`${p}_crit`, 'crit', { value: 112 + wave }), { sourcePos: allyF, targetPos: foeF, element: 'wood' });
  director.trigger(makeEvent(`${p}_heal`, 'heal', { value: 32, targetId: 'ally_1' }), { sourcePos: allyB0, targetPos: allyF, element: 'wood' });
  director.trigger(makeEvent(`${p}_shd`, 'hit', { value: 25, targetId: 'ally_2' }), { sourcePos: foeF, targetPos: allyB0, shieldAbsorbed: 18, element: 'earth' });
  director.trigger(makeEvent(`${p}_brk`, 'shield_break', { value: null }), { targetPos: foeF });
  director.trigger(makeEvent(`${p}_cor`, 'corrode_tick', { value: 14, label: '蚀' }), { targetPos: foeF });
  director.trigger(makeEvent(`${p}_seal1`, 'weakness_add', { value: 1, label: '印+1', targetId: 'foe_2' }), { targetPos: foeB0 });
  director.trigger(makeEvent(`${p}_seal2`, 'weakness_add', { value: 1, label: '印+1', targetId: 'foe_3' }), { targetPos: foeB1 });
  director.trigger(makeEvent(`${p}_echo`, 'echo_discharge', { value: 27, label: '余响' }), { targetPos: foeF });
  director.trigger(makeEvent(`${p}_emb`, 'ember_recoil', { value: 16, label: '烬' }), { targetPos: allyF });
  director.trigger(makeEvent(`${p}_bind`, 'bind_success', { value: null }), { targetPos: foeF });
}

interface InternalCalloutMut { ageMs: number; durationMs: number; x: number; y: number; }

describe('VFX Callout Hotpath Parity, Performance & Exception Safety', () => {
  it('1. preserves 100% deterministic Canvas2D parity across damage/crit/heal/shield/corrode/seal/echo/ember/banner callouts, motion modes, relicSynergyHudRect overlap, and boss_intro', () => {
    const scenarios: ReadonlyArray<{
      readonly name: string;
      readonly opts: VfxDirectorOptions;
      readonly relicRect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number } | null;
      readonly matrix?: Matrix2D;
      readonly withBossIntro?: boolean;
    }> = [
      { name: 'full_no_relic', opts: { reducedMotion: false, reducedStimulus: false, maxVisibleCallouts: 24 }, relicRect: null },
      { name: 'full_with_relic_hidpi', opts: { reducedMotion: false, reducedStimulus: false, maxVisibleCallouts: 24 }, relicRect: { x: 460, y: 120, width: 380, height: 92 }, matrix: { a: 2, b: 0, c: 0, d: 2, e: 12, f: -6 }, withBossIntro: true },
      { name: 'reduced_motion_relic', opts: { reducedMotion: true, reducedStimulus: false, maxVisibleCallouts: 24 }, relicRect: { x: 460, y: 120, width: 380, height: 92 } },
      { name: 'reduced_stimulus_clarity', opts: { reducedMotion: false, reducedStimulus: true, calloutClarity: true, maxVisibleCallouts: 24 }, relicRect: null },
    ];

    const digests: Record<string, string> = {};
    for (const sc of scenarios) {
      const fastDir = new BattleVfxDirector(sc.opts);
      const fallbackDir = new BattleVfxDirector(sc.opts);
      if (sc.relicRect !== null) {
        fastDir.setRelicSynergyHudBounds(sc.relicRect);
        fallbackDir.setRelicSynergyHudBounds(sc.relicRect);
      }
      triggerFullCalloutSuite(fastDir, 1);
      triggerFullCalloutSuite(fallbackDir, 1);
      if (sc.withBossIntro) {
        const bossEv = makeEvent('boss_coexist', 'boss_intro', { sourceId: null, targetId: null, value: null, label: '渊蚀守坛' });
        fastDir.trigger(bossEv);
        fallbackDir.trigger(bossEv);
      }
      const fastRec = createCalloutParityRecorder({ matrix: sc.matrix });
      const fallbackRec = createCalloutParityRecorder({ matrix: sc.matrix, omitTransformAccess: true });
      const initialSnap = fastRec.getStateSnapshot();

      for (const dt of [0.02, 0.04, 0.09, 0.25, 0.18]) {
        fastDir.update(dt);
        fallbackDir.update(dt);
        fastDir.draw(fastRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
        fallbackDir.draw(fallbackRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
        expect(fastRec.getSaveDepth()).toBe(0);
        expect(fastRec.getMinSaveDepth()).toBe(0);
        expect(fastRec.getStateSnapshot()).toEqual(initialSnap);
        expect(fallbackRec.getSaveDepth()).toBe(0);
      }
      expect(fastRec.nonFinite).toEqual([]);
      expect(fastRec.fontGetCount).toBe(0);
      expect(fastRec.paintOps.length).toBeGreaterThan(100);
      expect(fastRec.digest(), `${sc.name}: fast vs fallback parity`).toBe(fallbackRec.digest());
      digests[sc.name] = fastRec.digest();
    }

    // Golden SHA-256 parity digests locked on main@50222154 + R69-B7T WCAG AA subtle-minor calloutClarity textPrimary
    expect(digests).toEqual({
      full_no_relic: '34005752bd529f25bdd786e0',
      full_with_relic_hidpi: 'a5c3aa6e2693b193f558c543',
      reduced_motion_relic: 'c318927839cfe8b5d3677ee4',
      reduced_stimulus_clarity: '8b0878453649e77ff94a516f',
    });
  });

  it('2. cuts withAlpha() calls, per-callout ctx.save/restore, and redundant ctx.font writes across 400 callout frames', () => {
    const director = new BattleVfxDirector({ maxVisibleCallouts: 24 });
    const rec = createCalloutParityRecorder();

    withAlphaProbe.calls = 0;
    for (let wave = 0; wave < 10; wave += 1) {
      director.clear();
      triggerFullCalloutSuite(director, wave);
      for (let f = 0; f < 40; f += 1) {
        director.update(0.016);
        director.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      }
    }

    expect(rec.getSaveDepth()).toBe(0);
    expect(rec.fontGetCount).toBe(0);
    expect(rec.paintOps.length).toBeGreaterThan(25000);
    // Baseline HEAD=ba785c94: withAlpha=12780 save=7060 restore=7060 fontSet=5860 alignSet=5860 baselineSet=5860
    const summary = `withAlpha=${withAlphaProbe.calls} save=${rec.saveCount} restore=${rec.restoreCount} fontSet=${rec.fontSetCount} alignSet=${rec.textAlignSetCount} baselineSet=${rec.textBaselineSetCount}`;
    expect(withAlphaProbe.calls, summary).toBeLessThanOrEqual(160);
    expect(rec.saveCount, summary).toBeLessThanOrEqual(1250);
    expect(rec.restoreCount, summary).toBe(rec.saveCount);
    expect(rec.fontSetCount, summary).toBeLessThanOrEqual(4800);
    expect(rec.textAlignSetCount, summary).toBe(400);
    expect(rec.textBaselineSetCount, summary).toBe(400);
  });

  it('3. unwinds saveDepth to 0 on throwing fillText/strokeText and safely handles empty queues and NaN ageMs', () => {
    for (const throwOn of ['fillText', 'strokeText'] as const) {
      for (const omitTransformAccess of [false, true]) {
        for (const withBossIntro of [false, true]) {
          const dir = new BattleVfxDirector({ maxVisibleCallouts: 24 });
          triggerFullCalloutSuite(dir, 1);
          if (withBossIntro) {
            dir.trigger(makeEvent('boss_err', 'boss_intro', { sourceId: null, targetId: null, value: null, label: '渊蚀守坛' }));
          }
          dir.update(0.08);
          const throwRec = createCalloutParityRecorder({ throwOn, omitTransformAccess });
          const initialSnap = throwRec.getStateSnapshot();

          expect(() => dir.draw(throwRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay')).toThrow(`injected ${throwOn} failure`);
          expect(throwRec.getSaveDepth()).toBe(0);
          expect(throwRec.getMinSaveDepth()).toBe(0);
          expect(throwRec.getStateSnapshot()).toEqual(initialSnap);

          const okRec = createCalloutParityRecorder({ omitTransformAccess });
          expect(() => dir.draw(okRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay')).not.toThrow();
          expect(okRec.getSaveDepth()).toBe(0);
          expect(okRec.paintOps.length).toBeGreaterThan(20);
        }
      }
    }

    const emptyDir = new BattleVfxDirector();
    const emptyRec = createCalloutParityRecorder();
    withAlphaProbe.calls = 0;
    emptyDir.draw(emptyRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(withAlphaProbe.calls).toBe(0);
    expect(emptyRec.fontSetCount).toBe(0);
    expect(emptyRec.paintOps).toHaveLength(0);
    expect(emptyRec.getSaveDepth()).toBe(0);

    const nanDir = new BattleVfxDirector({ maxVisibleCallouts: 24 });
    nanDir.trigger(makeEvent('nan_c', 'hit', { value: 21 }), { targetPos: BATTLE_STAGE_SLOTS.foeFront });
    nanDir.trigger(makeEvent('ok_c', 'crit', { value: 88 }), { targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0]!, element: 'fire' });
    nanDir.update(0.05);
    (nanDir as unknown as { callouts: InternalCalloutMut[] }).callouts[0]!.ageMs = Number.NaN;
    const nanRec = createCalloutParityRecorder();
    expect(() => nanDir.draw(nanRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay')).not.toThrow();
    expect(nanRec.nonFinite).toEqual([]);
    expect(nanRec.getSaveDepth()).toBe(0);
    expect(nanRec.paintOps.some((op) => op.includes('88'))).toBe(true);
    expect(nanRec.paintOps.some((op) => op.includes('21'))).toBe(false);
  });

  it('4. enforces static hygiene redlines across src/render/vfx.ts and this test suite', () => {
    const ownedFiles = ['src/render/vfx.ts', 'tests/perf-vfx-callout-hotpath.test.ts'] as const;
    const explicitAnyRegex = new RegExp([':\\s*an', 'y\\b|\\bas\\s+an', 'y\\b|<an', 'y>'].join(''));
    const suppressionsRegex = new RegExp(
      [['@ts', '-ignore'].join(''), ['@ts', '-expect-error'].join(''), ['eslint', '-disable'].join('')].join('|'),
    );
    const blurToken = ['shadow', 'Blur'].join('');
    const pureHexRegex = new RegExp(['#(?:f', 'ff(?:f', 'ff)?|0', '00(?:0', '00)?)\\b'].join(''), 'i');
    const mathRandomToken = ['Math', '.random'].join('');

    for (const relPath of ownedFiles) {
      const src = fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
      const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
      expect(src, `${relPath}: zero explicit any`).not.toMatch(explicitAnyRegex);
      expect(src, `${relPath}: zero lint/ts suppression`).not.toMatch(suppressionsRegex);
      expect(src, `${relPath}: zero shadow blur`).not.toContain(blurToken);
      expect(codeOnly, `${relPath}: zero pure white/black hex`).not.toMatch(pureHexRegex);
      expect(src, `${relPath}: zero non-deterministic rng`).not.toContain(mathRandomToken);
      expect(findForbiddenTerm(src), `${relPath}: zero forbidden term`).toBeNull();
    }

    const vfxSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/render/vfx.ts'), 'utf8');
    expect(vfxSrc).toContain('CALLOUT_BANNER_BG_FILL');
    expect(vfxSrc).toContain('CALLOUT_PILL_BG_MAJOR_FILL');
    expect(vfxSrc).toContain('CALLOUT_EMBLEM_BACKING_FILL');
  });
});
