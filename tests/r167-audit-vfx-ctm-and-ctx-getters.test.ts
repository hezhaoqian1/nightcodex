import { describe, expect, it } from 'vitest';

import { BATTLE_STAGE_SLOTS, VIEWPORT } from '../src/render/coords';
import { PALETTE } from '../src/render/palette';
import { BattleVfxDirector } from '../src/render/vfx';
import type { BattleEventKind, BattleEventView } from '../src/ui/viewModel';

interface Matrix2D {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly d: number;
  readonly e: number;
  readonly f: number;
}

interface SavedCanvasState {
  readonly m: Matrix2D;
  readonly fillStyle: string;
  readonly strokeStyle: string;
  readonly lineWidth: number;
  readonly lineCap: CanvasLineCap;
  readonly lineJoin: CanvasLineJoin;
  readonly miterLimit: number;
  readonly globalAlpha: number;
  readonly font: string;
  readonly textAlign: CanvasTextAlign;
  readonly textBaseline: CanvasTextBaseline;
}

interface RecordedTextDraw {
  readonly op: 'fillText' | 'strokeText';
  readonly text: string;
  readonly worldX: number;
  readonly worldY: number;
  readonly scaleX: number;
  readonly scaleY: number;
  readonly font: string;
  readonly textAlign: CanvasTextAlign;
  readonly textBaseline: CanvasTextBaseline;
}

interface MockCanvasOptions {
  readonly matrix?: Matrix2D;
  readonly omitTransformAccess?: boolean;
  readonly setTransformThrowOnCall?: number; // 1-indexed; 1 = throw on 1st call, 2 = throw on 2nd call, etc.
  readonly throwSaveOnCall?: number; // 1-indexed; throws BEFORE incrementing saveDepth/stack
  readonly throwOnTextCall?: {
    readonly op: 'fillText' | 'strokeText';
    readonly onCall: number;
  };
  readonly omitProps?: readonly string[];
  readonly throwingGetters?: readonly string[];
  readonly toctouGetters?: Readonly<Record<string, number>>; // prop -> number of valid reads before throwing
}

interface MockCanvasRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly textDraws: RecordedTextDraw[];
  readonly fillRectCount: () => number;
  readonly strokeCount: () => number;
  readonly arcCount: () => number;
  readonly ellipseCount: () => number;
  readonly setTransformCalls: () => number;
  readonly getSaveDepth: () => number;
  readonly getMinSaveDepth: () => number;
  readonly getSaveCount: () => number;
  readonly getRestoreCount: () => number;
  readonly getMatrix: () => Matrix2D;
  readonly getStateSnapshot: () => SavedCanvasState;
}

function createMatrixRecorder(opts: MockCanvasOptions = {}): MockCanvasRecorder {
  let m: Matrix2D = opts.matrix ?? { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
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

  let saveDepth = 0;
  let minSaveDepth = 0;
  let saveCount = 0;
  let saveAttemptCount = 0;
  let restoreCount = 0;
  let fillRectCalls = 0;
  let strokeCalls = 0;
  let arcCalls = 0;
  let ellipseCalls = 0;
  let setTransformCallCount = 0;
  let fillTextCallCount = 0;
  let strokeTextCallCount = 0;

  const stack: SavedCanvasState[] = [];
  const textDraws: RecordedTextDraw[] = [];

  const snap = (): SavedCanvasState => ({
    m: { ...m },
    fillStyle,
    strokeStyle,
    lineWidth,
    lineCap,
    lineJoin,
    miterLimit,
    globalAlpha,
    font,
    textAlign,
    textBaseline,
  });

  const noop = (): void => {};

  const raw: Record<string, unknown> = {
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
    get lineWidth(): number {
      return lineWidth;
    },
    set lineWidth(v: number) {
      lineWidth = v;
    },
    get lineCap(): CanvasLineCap {
      return lineCap;
    },
    set lineCap(v: CanvasLineCap) {
      lineCap = v;
    },
    get lineJoin(): CanvasLineJoin {
      return lineJoin;
    },
    set lineJoin(v: CanvasLineJoin) {
      lineJoin = v;
    },
    get miterLimit(): number {
      return miterLimit;
    },
    set miterLimit(v: number) {
      miterLimit = v;
    },
    get globalAlpha(): number {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      globalAlpha = v;
    },
    get font(): string {
      return font;
    },
    set font(v: string) {
      font = v;
    },
    get textAlign(): CanvasTextAlign {
      return textAlign;
    },
    set textAlign(v: CanvasTextAlign) {
      textAlign = v;
    },
    get textBaseline(): CanvasTextBaseline {
      return textBaseline;
    },
    set textBaseline(v: CanvasTextBaseline) {
      textBaseline = v;
    },
    save(): void {
      saveAttemptCount += 1;
      if (opts.throwSaveOnCall !== undefined && saveAttemptCount === opts.throwSaveOnCall) {
        throw new Error(`injected ctx.save failure #${saveAttemptCount}`);
      }
      saveDepth += 1;
      saveCount += 1;
      stack.push(snap());
    },
    restore(): void {
      saveDepth -= 1;
      restoreCount += 1;
      if (saveDepth < minSaveDepth) {
        minSaveDepth = saveDepth;
      }
      const prev = stack.pop();
      if (prev !== undefined) {
        ({
          m,
          fillStyle,
          strokeStyle,
          lineWidth,
          lineCap,
          lineJoin,
          miterLimit,
          globalAlpha,
          font,
          textAlign,
          textBaseline,
        } = prev);
      }
    },
    translate(tx: number, ty: number): void {
      m = {
        a: m.a,
        b: m.b,
        c: m.c,
        d: m.d,
        e: m.a * tx + m.c * ty + m.e,
        f: m.b * tx + m.d * ty + m.f,
      };
    },
    scale(sx: number, sy: number): void {
      m = {
        a: m.a * sx,
        b: m.b * sx,
        c: m.c * sy,
        d: m.d * sy,
        e: m.e,
        f: m.f,
      };
    },
    rotate(rad: number): void {
      const c = Math.cos(rad);
      const s = Math.sin(rad);
      m = {
        a: m.a * c + m.c * s,
        b: m.b * c + m.d * s,
        c: m.c * c - m.a * s,
        d: m.d * c - m.b * s,
        e: m.e,
        f: m.f,
      };
    },
    setLineDash: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    quadraticCurveTo: noop,
    bezierCurveTo: noop,
    arc(): void {
      arcCalls += 1;
    },
    ellipse(): void {
      ellipseCalls += 1;
    },
    rect: noop,
    clip: noop,
    fill: noop,
    stroke(): void {
      strokeCalls += 1;
    },
    fillRect(): void {
      fillRectCalls += 1;
    },
    strokeRect: noop,
    createRadialGradient: () => ({ addColorStop: noop }),
    measureText(text: string): TextMetrics {
      const match = /(\d+(?:\.\d+)?)px/.exec(font);
      const px = match ? Number(match[1]) : 16;
      return { width: text.length * px * 0.62 } as TextMetrics;
    },
    strokeText(text: string, x: number, y: number): void {
      strokeTextCallCount += 1;
      if (
        opts.throwOnTextCall?.op === 'strokeText' &&
        strokeTextCallCount === opts.throwOnTextCall.onCall
      ) {
        throw new Error('injected strokeText call failure');
      }
      textDraws.push({
        op: 'strokeText',
        text,
        worldX: m.a * x + m.c * y + m.e,
        worldY: m.b * x + m.d * y + m.f,
        scaleX: m.a,
        scaleY: m.d,
        font,
        textAlign,
        textBaseline,
      });
    },
    fillText(text: string, x: number, y: number): void {
      fillTextCallCount += 1;
      if (
        opts.throwOnTextCall?.op === 'fillText' &&
        fillTextCallCount === opts.throwOnTextCall.onCall
      ) {
        throw new Error('injected fillText call failure');
      }
      textDraws.push({
        op: 'fillText',
        text,
        worldX: m.a * x + m.c * y + m.e,
        worldY: m.b * x + m.d * y + m.f,
        scaleX: m.a,
        scaleY: m.d,
        font,
        textAlign,
        textBaseline,
      });
    },
  };

  if (!opts.omitTransformAccess) {
    raw.getTransform = (): Matrix2D => ({ ...m });
    raw.setTransform = (
      a: number,
      b: number,
      c: number,
      d: number,
      e: number,
      f: number,
    ): void => {
      setTransformCallCount += 1;
      if (
        opts.setTransformThrowOnCall !== undefined &&
        setTransformCallCount >= opts.setTransformThrowOnCall
      ) {
        throw new Error(`injected setTransform failure #${setTransformCallCount}`);
      }
      m = { a, b, c, d, e, f };
    };
  }

  for (const prop of opts.omitProps ?? []) {
    delete raw[prop];
  }

  for (const prop of opts.throwingGetters ?? []) {
    Object.defineProperty(raw, prop, {
      configurable: true,
      enumerable: true,
      get() {
        throw new Error(`hostile throwing getter on ctx.${prop}`);
      },
    });
  }

  for (const [prop, allowReads] of Object.entries(opts.toctouGetters ?? {})) {
    const baseVal = raw[prop];
    let reads = 0;
    Object.defineProperty(raw, prop, {
      configurable: true,
      enumerable: true,
      get() {
        reads += 1;
        if (reads > allowReads) {
          throw new Error(`TOCTOU getter exploded on ctx.${prop} read #${reads}`);
        }
        return baseVal;
      },
    });
  }

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    textDraws,
    fillRectCount: () => fillRectCalls,
    strokeCount: () => strokeCalls,
    arcCount: () => arcCalls,
    ellipseCount: () => ellipseCalls,
    setTransformCalls: () => setTransformCallCount,
    getSaveDepth: () => saveDepth,
    getMinSaveDepth: () => minSaveDepth,
    getSaveCount: () => saveCount,
    getRestoreCount: () => restoreCount,
    getMatrix: () => ({ ...m }),
    getStateSnapshot: snap,
  };
}

function makeEvent(
  id: string,
  kind: BattleEventKind,
  overrides: Partial<Omit<BattleEventView, 'id' | 'kind'>> = {},
): BattleEventView {
  return {
    id,
    kind,
    sourceId: overrides.sourceId !== undefined ? overrides.sourceId : 'ally_1',
    targetId: overrides.targetId !== undefined ? overrides.targetId : 'foe_1',
    value: overrides.value !== undefined ? overrides.value : 42,
    effectiveness: overrides.effectiveness ?? null,
    label: overrides.label ?? '',
  };
}

function seedThreeHitCallouts(dir: BattleVfxDirector): void {
  dir.trigger(makeEvent('r167_hit_0', 'hit', { targetId: 'foe_1', value: 111 }), {
    sourcePos: BATTLE_STAGE_SLOTS.allyFront,
    targetPos: { x: 200, y: 150 },
  });
  dir.trigger(makeEvent('r167_hit_1', 'hit', { targetId: 'foe_2', value: 222 }), {
    sourcePos: BATTLE_STAGE_SLOTS.allyFront,
    targetPos: { x: 400, y: 250 },
  });
  dir.trigger(makeEvent('r167_hit_2', 'hit', { targetId: 'foe_3', value: 333 }), {
    sourcePos: BATTLE_STAGE_SLOTS.allyFront,
    targetPos: { x: 600, y: 350 },
  });
  dir.update(0.05);
}

describe('[R167-4][P1] Canvas2D CTM corruption on throwing ctx.setTransform in callout batch', () => {
  it('avoids CTM compounding on 3 hit callouts at (200,150), (400,250), (600,350) when setTransform throws on callout #1', () => {
    const dirRef = new BattleVfxDirector({ maxVisibleCallouts: 16 });
    const dirThrow = new BattleVfxDirector({ maxVisibleCallouts: 16 });
    seedThreeHitCallouts(dirRef);
    seedThreeHitCallouts(dirThrow);

    const refRec = createMatrixRecorder({ omitTransformAccess: true });
    const throwRec = createMatrixRecorder({ setTransformThrowOnCall: 1 });
    const initialSnap = throwRec.getStateSnapshot();

    dirRef.draw(refRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    dirThrow.draw(throwRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');

    expect(throwRec.setTransformCalls()).toBe(1);
    expect(throwRec.getSaveDepth()).toBe(0);
    expect(throwRec.getMinSaveDepth()).toBe(0);
    expect(throwRec.getSaveCount()).toBe(throwRec.getRestoreCount());
    expect(throwRec.getStateSnapshot()).toEqual(initialSnap);

    const refFills = refRec.textDraws.filter((d) => d.op === 'fillText');
    const throwFills = throwRec.textDraws.filter((d) => d.op === 'fillText');
    expect(refFills).toHaveLength(3);
    expect(throwFills).toHaveLength(3);

    for (let i = 0; i < 3; i += 1) {
      const expected = refFills[i]!;
      const actual = throwFills[i]!;
      expect(actual.text).toBe(expected.text);
      expect(actual.worldX, `callout #${i} worldX must not compound`).toBeCloseTo(
        expected.worldX,
        6,
      );
      expect(actual.worldY, `callout #${i} worldY must not compound`).toBeCloseTo(
        expected.worldY,
        6,
      );
      expect(actual.scaleX, `callout #${i} scaleX must match fallback`).toBeCloseTo(
        expected.scaleX,
        6,
      );
      expect(actual.scaleY, `callout #${i} scaleY must match fallback`).toBeCloseTo(
        expected.scaleY,
        6,
      );
      expect(actual.font).toBe(expected.font);
      expect(actual.textAlign).toBe('center');
      expect(actual.textBaseline).toBe('middle');
    }

    // Explicitly verify callouts #1 and #2 stay near their own anchors, nowhere near compounded off-screen coordinates
    expect(throwFills[1]!.worldX).toBeLessThan(550);
    expect(throwFills[2]!.worldX).toBeLessThan(650);
  });

  it('restores CTM cleanly when setTransform throws at end-of-batch (last callout) both with and without boss_intro and HiDPI base transform', () => {
    const hiDpi: Matrix2D = { a: 2, b: 0, c: 0, d: 2, e: 12, f: -6 };

    for (const withBossIntro of [false, true]) {
      const dirRef = new BattleVfxDirector({ maxVisibleCallouts: 16 });
      const dirThrow = new BattleVfxDirector({ maxVisibleCallouts: 16 });
      if (withBossIntro) {
        const bossEv = makeEvent('r167_boss', 'boss_intro', {
          sourceId: null,
          targetId: null,
          value: null,
          label: '渊蚀守坛',
        });
        dirRef.trigger(bossEv);
        dirThrow.trigger(bossEv);
        for (let step = 0; step < 8; step += 1) {
          dirRef.update(0.05);
          dirThrow.update(0.05);
        }
      }
      seedThreeHitCallouts(dirRef);
      seedThreeHitCallouts(dirThrow);

      // setTransform succeeds on callout #1 (call #1), then throws on callout #2 (end-of-batch, call #2)
      const refRec = createMatrixRecorder({ matrix: hiDpi, omitTransformAccess: true });
      const throwRec = createMatrixRecorder({ matrix: hiDpi, setTransformThrowOnCall: 2 });
      const initialSnap = throwRec.getStateSnapshot();

      dirRef.draw(refRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      dirThrow.draw(throwRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');

      expect(throwRec.setTransformCalls()).toBe(2);
      expect(throwRec.getSaveDepth()).toBe(0);
      expect(throwRec.getMinSaveDepth()).toBe(0);
      expect(throwRec.getMatrix()).toEqual(hiDpi);
      expect(throwRec.getStateSnapshot()).toEqual(initialSnap);

      const refFills = refRec.textDraws.filter((d) => d.op === 'fillText');
      const throwFills = throwRec.textDraws.filter((d) => d.op === 'fillText');
      expect(throwFills.length).toBe(refFills.length);

      for (let i = 0; i < refFills.length; i += 1) {
        const expected = refFills[i]!;
        const actual = throwFills[i]!;
        expect(actual.text).toBe(expected.text);
        expect(actual.worldX, `withBossIntro=${withBossIntro} draw #${i} worldX`).toBeCloseTo(
          expected.worldX,
          6,
        );
        expect(actual.worldY, `withBossIntro=${withBossIntro} draw #${i} worldY`).toBeCloseTo(
          expected.worldY,
          6,
        );
        expect(actual.scaleX).toBeCloseTo(expected.scaleX, 6);
        expect(actual.scaleY).toBeCloseTo(expected.scaleY, 6);
      }
    }
  });

  it('still propagates throwing fillText/strokeText calls while unwinding saveDepth to 0 after setTransform throw recovery', () => {
    for (const textOp of ['fillText', 'strokeText'] as const) {
      for (const failOnCallout of [2, 3] as const) {
        const dir = new BattleVfxDirector({ maxVisibleCallouts: 16 });
        seedThreeHitCallouts(dir);
        const rec = createMatrixRecorder({
          setTransformThrowOnCall: 1,
          throwOnTextCall: { op: textOp, onCall: failOnCallout },
        });
        const initialSnap = rec.getStateSnapshot();

        expect(() => dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay')).toThrow(
          `injected ${textOp} call failure`,
        );
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.getMinSaveDepth()).toBe(0);
        expect(rec.getSaveCount()).toBe(rec.getRestoreCount());
        expect(rec.getStateSnapshot()).toEqual(initialSnap);
      }
    }
  });
});

describe('[R167-5][P1] Uncaught throwing ctx.* getters in world swap ribbon and overlay draw paths', () => {
  it('handles throwing ctx.ellipse getter on swap trajectory ribbon (layer=world, t >= 0.32) with 0 throws and balanced saveDepth', () => {
    const dir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
    dir.trigger(
      makeEvent('r167_swap', 'swap', {
        sourceId: 'ally_2',
        targetId: 'ally_1',
        value: null,
      }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[0]!,
        targetPos: BATTLE_STAGE_SLOTS.allyFront,
        element: 'wood',
      },
    );
    // SWAP_SEAL_MS = 340ms -> 160ms gives t ~= 0.47 >= 0.32
    dir.update(0.16);

    const rec = createMatrixRecorder({ throwingGetters: ['ellipse'] });
    expect(() => dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world')).not.toThrow();
    expect(rec.strokeCount()).toBeGreaterThan(0);
    expect(rec.getSaveDepth()).toBe(0);
    expect(rec.getMinSaveDepth()).toBe(0);
    expect(rec.getSaveCount()).toBe(rec.getRestoreCount());
  });

  it('handles throwing ctx.beginPath getter on hit callout and boss_intro (layer=overlay) with 0 throws and balanced saveDepth', () => {
    const dir = new BattleVfxDirector({ maxVisibleCallouts: 16 });
    dir.trigger(
      makeEvent('r167_boss_bp', 'boss_intro', {
        sourceId: null,
        targetId: null,
        value: null,
        label: '镇庭古兽',
      }),
    );
    for (let step = 0; step < 9; step += 1) {
      dir.update(0.05);
    }
    dir.trigger(makeEvent('r167_hit_bp', 'hit', { value: 77, targetId: 'foe_1' }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'fire',
    });
    dir.update(0.03);

    const rec = createMatrixRecorder({ throwingGetters: ['beginPath'] });
    expect(() => dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay')).not.toThrow();
    expect(rec.textDraws.some((d) => d.op === 'fillText' && d.text.includes('77'))).toBe(true);
    expect(rec.textDraws.some((d) => d.op === 'fillText' && d.text === '镇庭首领')).toBe(true);
    expect(rec.textDraws.some((d) => d.op === 'fillText' && d.text === '镇庭古兽')).toBe(true);
    expect(rec.getSaveDepth()).toBe(0);
    expect(rec.getMinSaveDepth()).toBe(0);
    expect(rec.getSaveCount()).toBe(rec.getRestoreCount());
  });

  it('handles omitted moveTo + throwing ctx.arc getter on hit callout (with element) and boss_intro (layer=overlay) with 0 throws and balanced saveDepth', () => {
    const dir = new BattleVfxDirector({ maxVisibleCallouts: 16 });
    dir.trigger(
      makeEvent('r167_boss_arc', 'boss_intro', {
        sourceId: null,
        targetId: null,
        value: null,
        label: '玄甲灵主',
      }),
    );
    for (let step = 0; step < 9; step += 1) {
      dir.update(0.05);
    }
    dir.trigger(makeEvent('r167_hit_arc', 'hit', { value: 93, targetId: 'foe_1' }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'water',
    });
    dir.update(0.03);

    const recOmitMoveTo = createMatrixRecorder({
      omitProps: ['moveTo'],
      throwingGetters: ['arc'],
    });
    expect(() =>
      dir.draw(recOmitMoveTo.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay'),
    ).not.toThrow();
    expect(recOmitMoveTo.textDraws.some((d) => d.op === 'fillText' && d.text.includes('93'))).toBe(
      true,
    );
    expect(
      recOmitMoveTo.textDraws.some((d) => d.op === 'fillText' && d.text === '镇庭首领'),
    ).toBe(true);
    expect(
      recOmitMoveTo.textDraws.some((d) => d.op === 'fillText' && d.text === '玄甲灵主'),
    ).toBe(true);
    expect(recOmitMoveTo.getSaveDepth()).toBe(0);
    expect(recOmitMoveTo.getMinSaveDepth()).toBe(0);
    expect(recOmitMoveTo.getSaveCount()).toBe(recOmitMoveTo.getRestoreCount());

    // Also verify overlay rendering stays resilient when moveTo IS present and ctx.arc getter throws
    const recWithMoveTo = createMatrixRecorder({
      throwingGetters: ['arc'],
    });
    expect(() =>
      dir.draw(recWithMoveTo.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay'),
    ).not.toThrow();
    expect(recWithMoveTo.textDraws.some((d) => d.op === 'fillText' && d.text.includes('93'))).toBe(
      true,
    );
    expect(
      recWithMoveTo.textDraws.some((d) => d.op === 'fillText' && d.text === '玄甲灵主'),
    ).toBe(true);
    expect(recWithMoveTo.getSaveDepth()).toBe(0);
    expect(recWithMoveTo.getMinSaveDepth()).toBe(0);
    expect(recWithMoveTo.getSaveCount()).toBe(recWithMoveTo.getRestoreCount());
  });

  it('handles throwing ctx.arc getter on arc-free defeat_ring (water element) and throwing ctx.ellipse getter on layer=all with omitted arc', () => {
    const dir = new BattleVfxDirector({ maxVisibleCallouts: 16 });
    dir.triggerUnitDefeat('foe_1', BATTLE_STAGE_SLOTS.foeFront, 0, { element: 'water' });
    dir.trigger(makeEvent('r167_hit_all', 'hit', { value: 55, targetId: 'foe_2' }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0]!,
      element: 'metal',
    });
    dir.update(0.08);

    const recWaterDefeat = createMatrixRecorder({ throwingGetters: ['arc'] });
    expect(() =>
      dir.draw(recWaterDefeat.ctx, VIEWPORT.width, VIEWPORT.height, 'world'),
    ).not.toThrow();
    expect(recWaterDefeat.getSaveDepth()).toBe(0);
    expect(recWaterDefeat.getMinSaveDepth()).toBe(0);

    const recAllThrowEllipse = createMatrixRecorder({
      omitProps: ['arc'],
      throwingGetters: ['ellipse'],
    });
    expect(() =>
      dir.draw(recAllThrowEllipse.ctx, VIEWPORT.width, VIEWPORT.height, 'all'),
    ).not.toThrow();
    expect(
      recAllThrowEllipse.textDraws.some((d) => d.op === 'fillText' && d.text.includes('55')),
    ).toBe(true);
    expect(recAllThrowEllipse.getSaveDepth()).toBe(0);
    expect(recAllThrowEllipse.getMinSaveDepth()).toBe(0);
  });
});

describe('[R167-R2] Red-team hardening: save-stack underflow guard, single-read TOCTOU elimination, and swap settle ring arc fallback', () => {
  it('1. [P1] never underflows saveDepth below 0 when ctx.save() throws during setTransform catch recovery (with or without boss_intro)', () => {
    for (const withBossIntro of [false, true]) {
      // Without boss_intro: save #1 = draw(), save #2 = catch re-push, save #3 = per-callout fallback save
      // With boss_intro: save #1 = draw(), save #2 = isolateBatchForBoss, save #3 = catch re-push, save #4 = per-callout fallback save
      const throwCalls = withBossIntro ? [2, 3, 4] : [2, 3];
      for (const throwSaveOnCall of throwCalls) {
        const dir = new BattleVfxDirector({ maxVisibleCallouts: 16 });
        if (withBossIntro) {
          dir.trigger(
            makeEvent('r167_r2_boss_save', 'boss_intro', {
              sourceId: null,
              targetId: null,
              value: null,
              label: '镇庭古兽',
            }),
          );
          for (let step = 0; step < 8; step += 1) {
            dir.update(0.05);
          }
        }
        seedThreeHitCallouts(dir);

        const rec = createMatrixRecorder({
          setTransformThrowOnCall: 1,
          throwSaveOnCall,
        });
        const initialSnap = rec.getStateSnapshot();

        expect(
          () => dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay'),
          `withBossIntro=${withBossIntro} throwSaveOnCall=${throwSaveOnCall}`,
        ).toThrow(`injected ctx.save failure #${throwSaveOnCall}`);
        expect(
          rec.getSaveDepth(),
          `saveDepth must unwind to 0 (withBossIntro=${withBossIntro}, throwSaveOnCall=${throwSaveOnCall})`,
        ).toBe(0);
        expect(
          rec.getMinSaveDepth(),
          `minSaveDepth must never underflow below 0 (withBossIntro=${withBossIntro}, throwSaveOnCall=${throwSaveOnCall})`,
        ).toBe(0);
        expect(rec.getSaveCount()).toBe(rec.getRestoreCount());
        expect(rec.getStateSnapshot()).toEqual(initialSnap);

        // Verify subsequent clean draw still works without stale outerSaveRestored state
        const cleanRec = createMatrixRecorder();
        expect(() => dir.draw(cleanRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay')).not.toThrow();
        expect(cleanRec.getSaveDepth()).toBe(0);
        expect(cleanRec.getMinSaveDepth()).toBe(0);
        expect(cleanRec.getSaveCount()).toBe(cleanRec.getRestoreCount());
      }
    }
  });

  it('2. [P2] eliminates TOCTOU double-reads on arc, beginPath, moveTo, fill, stroke, and fillRect getters across world and overlay paths', () => {
    // (a) Overlay callouts (major + minor with rails + banner + element emblem) + boss_intro under flipping TOCTOU getters
    const buildOverlayDir = (): BattleVfxDirector => {
      const dir = new BattleVfxDirector({ maxVisibleCallouts: 16 });
      dir.trigger(
        makeEvent('r167_r2_boss_toctou', 'boss_intro', {
          sourceId: null,
          targetId: null,
          value: null,
          label: '玄甲灵主',
        }),
      );
      for (let step = 0; step < 9; step += 1) {
        dir.update(0.05);
      }
      dir.trigger(makeEvent('r167_r2_hit_el', 'hit', { value: 64, targetId: 'foe_1' }), {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
      });
      dir.trigger(
        makeEvent('r167_r2_minor', 'weakness_add', { value: 1, label: '印+1', targetId: 'foe_2' }),
        { targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0]! },
      );
      dir.trigger(makeEvent('r167_r2_banner', 'bind_success', { value: null }), {
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
      });
      dir.update(0.03);
      return dir;
    };

    // Flip each optional/probed getter right after capability probe or initial read (allowReads = 1..4)
    for (const prop of ['arc', 'beginPath', 'moveTo', 'lineTo', 'closePath', 'fill', 'stroke', 'fillRect'] as const) {
      for (const allowReads of [1, 2, 3, 4]) {
        const dir = buildOverlayDir();
        const rec = createMatrixRecorder({ toctouGetters: { [prop]: allowReads } });
        expect(
          () => dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay'),
          `overlay TOCTOU ctx.${prop} allowReads=${allowReads} must not throw`,
        ).not.toThrow();
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.getMinSaveDepth()).toBe(0);
        expect(rec.getSaveCount()).toBe(rec.getRestoreCount());
      }
    }

    // (b) World calm water hit-tick (drawCalmElementalHitTick) & water defeat_ring (drawDefeatElementalAccent) TOCTOU on ctx.arc
    // hasVfxCanvasContext reads ctx.arc once (read #1), drawCalmElementalHitTick / drawDefeatElementalAccent reads ctx.arc once (read #2) -> must NOT re-read on read #3!
    const calmWaterDir = new BattleVfxDirector({
      reducedMotion: true,
      reducedStimulus: false,
      maxParticles: 0,
    });
    calmWaterDir.trigger(
      makeEvent('r167_r2_calm_water', 'hit', { value: 28, targetId: 'foe_1' }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
      },
    );
    calmWaterDir.update(0.04);
    // 1 read in hasVfxCanvasContext + 6 reads in vfxElements.ts + 1 single read in drawCalmElementalHitTick
    // (which invokes its captured waterArc 4 times without re-reading ctx.arc; unfixed code required 12 reads)
    const calmRec = createMatrixRecorder({ toctouGetters: { arc: 8 } });
    expect(() => calmWaterDir.draw(calmRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world')).not.toThrow();
    expect(calmRec.arcCount()).toBeGreaterThanOrEqual(4);
    expect(calmRec.getSaveDepth()).toBe(0);
    expect(calmRec.getMinSaveDepth()).toBe(0);

    const waterDefeatDir = new BattleVfxDirector({ maxParticles: 0 });
    waterDefeatDir.triggerUnitDefeat('foe_1', BATTLE_STAGE_SLOTS.foeFront, 0, { element: 'water' });
    waterDefeatDir.update(0.08);
    // Read #1 = hasVfxCanvasContext(world), Read #2 = drawDefeatElementalAccent -> 4 arc calls from 1 captured ref
    const defeatRec = createMatrixRecorder({ toctouGetters: { arc: 2 } });
    expect(() =>
      waterDefeatDir.draw(defeatRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world'),
    ).not.toThrow();
    expect(defeatRec.arcCount()).toBe(4);
    expect(defeatRec.getSaveDepth()).toBe(0);
    expect(defeatRec.getMinSaveDepth()).toBe(0);
  });

  it('3. [P2] swap landing settle ring (t >= 0.32) actually falls back to scaled ctx.arc when ctx.ellipse throws and reads ctx.ellipse only once', () => {
    const makeSwapDir = (elapsedSec: number): BattleVfxDirector => {
      const dir = new BattleVfxDirector({
        reducedMotion: false,
        reducedStimulus: false,
        maxParticles: 0,
      });
      dir.trigger(
        makeEvent('r167_r2_swap_settle', 'swap', {
          sourceId: 'ally_2',
          targetId: 'ally_1',
          value: null,
        }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[0]!,
          targetPos: BATTLE_STAGE_SLOTS.allyFront,
          element: 'wood',
        },
      );
      dir.update(elapsedSec);
      return dir;
    };

    // Baseline before landing half (t = 0.08 / 0.34 ~= 0.235 < 0.32): settle ring not drawn yet
    const earlyDir = makeSwapDir(0.08);
    const earlyRec = createMatrixRecorder({ throwingGetters: ['ellipse'] });
    expect(() => earlyDir.draw(earlyRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world')).not.toThrow();
    expect(earlyRec.arcCount()).toBe(0);

    // Landing half (t = 0.16 / 0.34 ~= 0.47 >= 0.32): throwing ctx.ellipse MUST fall back to scaled ctx.arc and stroke the settle ring
    const lateDir = makeSwapDir(0.16);
    const lateRec = createMatrixRecorder({ throwingGetters: ['ellipse'] });
    expect(() => lateDir.draw(lateRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world')).not.toThrow();
    expect(lateRec.arcCount(), 'settle ring must actually invoke ctx.arc fallback when ctx.ellipse throws').toBeGreaterThan(0);
    expect(lateRec.strokeCount()).toBeGreaterThan(earlyRec.strokeCount());
    expect(lateRec.getSaveDepth()).toBe(0);
    expect(lateRec.getMinSaveDepth()).toBe(0);
    expect(lateRec.getSaveCount()).toBe(lateRec.getRestoreCount());

    // Single-read TOCTOU: ctx.ellipse returns valid fn on read #1 (settle ring), throws on read #2 (never re-read by settle ring)
    const toctouDir = makeSwapDir(0.16);
    const toctouRec = createMatrixRecorder({ toctouGetters: { ellipse: 1 } });
    expect(() =>
      toctouDir.draw(toctouRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world'),
    ).not.toThrow();
    expect(toctouRec.ellipseCount()).toBe(1);
    expect(toctouRec.getSaveDepth()).toBe(0);
    expect(toctouRec.getMinSaveDepth()).toBe(0);
  });
});
