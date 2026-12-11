import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import {
  BattleEntranceDirector,
  disposeBattleEntranceCaches,
  getBattleEntranceFloorTheme,
  resolveEntranceFloor,
  type BattleEntranceFloor,
  type BattleEntranceStartOptions,
} from '../src/render/battleEntrance';
import { VIEWPORT } from '../src/render/coords';
import { PALETTE, withAlpha } from '../src/render/palette';

interface RecordedStyleOp {
  readonly op: 'fill' | 'stroke' | 'fillRect' | 'fillText' | 'strokeText';
  readonly fillStyle: unknown;
  readonly strokeStyle: unknown;
  readonly globalAlpha: number;
  readonly lineWidth: number;
  readonly font: string;
  readonly text?: string;
}

interface MockCanvasConfig {
  readonly initialAlpha?: number;
  readonly restoreAlpha?: boolean;
  readonly createLinearGradientImpl?: () => unknown;
  readonly omitCreateLinearGradient?: boolean;
  readonly throwOnStrokeCount?: number;
  readonly throwOnFillCount?: number;
}

interface TestRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: RecordedStyleOp[];
  readonly nonFinite: string[];
  readonly domainErrors: string[];
  readonly shadowBlurs: number[];
  readonly getSaveDepth: () => number;
  readonly getMinSaveDepth: () => number;
  readonly getLinearGradientCalls: () => number;
}

function createTestRecorder(cfg: MockCanvasConfig = {}): TestRecorder {
  const ops: RecordedStyleOp[] = [];
  const nonFinite: string[] = [];
  const domainErrors: string[] = [];
  const shadowBlurs: number[] = [];
  const restoreAlpha = cfg.restoreAlpha ?? true;

  let saveDepth = 0;
  let minSaveDepth = 0;
  let linearGradientCalls = 0;
  let strokeCount = 0;
  let fillCount = 0;

  let fillStyle: unknown = PALETTE.inkDeep;
  let strokeStyle: unknown = PALETTE.inkDeep;
  let globalAlpha = cfg.initialAlpha ?? 1;
  let lineWidth = 1;
  let font = '700 14px sans-serif';
  let shadowBlur = 0;

  const stack: Array<{
    fillStyle: unknown;
    strokeStyle: unknown;
    globalAlpha: number;
    lineWidth: number;
    font: string;
  }> = [];

  const checkFinite = (label: string, nums: readonly number[]): void => {
    for (const n of nums) {
      if (!Number.isFinite(n)) {
        nonFinite.push(`${label}:${String(n)}`);
      }
    }
  };

  const defaultGrad = {
    addColorStop(offset: number, _color: string): void {
      checkFinite('addColorStop', [offset]);
      if (offset < 0 || offset > 1) {
        domainErrors.push(`addColorStop:${offset}`);
      }
    },
  };

  const raw: Record<string, unknown> = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: unknown) {
      fillStyle = v;
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: unknown) {
      strokeStyle = v;
    },
    get globalAlpha() {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      checkFinite('globalAlpha', [v]);
      if (v < 0 || v > 1) {
        domainErrors.push(`globalAlpha:${v}`);
      }
      globalAlpha = v;
    },
    get lineWidth() {
      return lineWidth;
    },
    set lineWidth(v: number) {
      checkFinite('lineWidth', [v]);
      if (v <= 0) {
        domainErrors.push(`lineWidth:${v}`);
      }
      lineWidth = v;
    },
    get font() {
      return font;
    },
    set font(v: string) {
      font = v;
    },
    get shadowBlur() {
      return shadowBlur;
    },
    set shadowBlur(v: number) {
      shadowBlur = v;
      shadowBlurs.push(v);
    },
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() {
      saveDepth += 1;
      stack.push({ fillStyle, strokeStyle, globalAlpha, lineWidth, font });
    },
    restore() {
      saveDepth -= 1;
      if (saveDepth < minSaveDepth) minSaveDepth = saveDepth;
      const top = stack.pop();
      if (top) {
        fillStyle = top.fillStyle;
        strokeStyle = top.strokeStyle;
        if (restoreAlpha) globalAlpha = top.globalAlpha;
        lineWidth = top.lineWidth;
        font = top.font;
      }
    },
    translate(x: number, y: number) {
      checkFinite('translate', [x, y]);
    },
    scale(x: number, y: number) {
      checkFinite('scale', [x, y]);
    },
    rotate(a: number) {
      checkFinite('rotate', [a]);
    },
    setLineDash(segs: readonly number[]) {
      checkFinite('setLineDash', segs);
    },
    beginPath() {},
    closePath() {},
    moveTo(x: number, y: number) {
      checkFinite('moveTo', [x, y]);
    },
    lineTo(x: number, y: number) {
      checkFinite('lineTo', [x, y]);
    },
    fill() {
      fillCount += 1;
      if (cfg.throwOnFillCount !== undefined && fillCount === cfg.throwOnFillCount) {
        throw new Error('fill failed mid-draw');
      }
      ops.push({ op: 'fill', fillStyle, strokeStyle, globalAlpha, lineWidth, font });
    },
    stroke() {
      strokeCount += 1;
      if (cfg.throwOnStrokeCount !== undefined && strokeCount === cfg.throwOnStrokeCount) {
        throw new Error('stroke failed mid-draw');
      }
      ops.push({ op: 'stroke', fillStyle, strokeStyle, globalAlpha, lineWidth, font });
    },
    fillRect(x: number, y: number, w: number, h: number) {
      checkFinite('fillRect', [x, y, w, h]);
      ops.push({ op: 'fillRect', fillStyle, strokeStyle, globalAlpha, lineWidth, font });
    },
    fillText(text: string, x: number, y: number, maxWidth?: number) {
      checkFinite('fillText', maxWidth !== undefined ? [x, y, maxWidth] : [x, y]);
      ops.push({ op: 'fillText', fillStyle, strokeStyle, globalAlpha, lineWidth, font, text });
    },
    strokeText(text: string, x: number, y: number, maxWidth?: number) {
      checkFinite('strokeText', maxWidth !== undefined ? [x, y, maxWidth] : [x, y]);
      ops.push({ op: 'strokeText', fillStyle, strokeStyle, globalAlpha, lineWidth, font, text });
    },
    measureText(text: string) {
      return { width: text.length * 14 };
    },
  };

  if (!cfg.omitCreateLinearGradient) {
    raw.createLinearGradient = (x0: number, y0: number, x1: number, y1: number) => {
      checkFinite('createLinearGradient', [x0, y0, x1, y1]);
      linearGradientCalls += 1;
      if (cfg.createLinearGradientImpl) {
        return cfg.createLinearGradientImpl();
      }
      return defaultGrad;
    };
  }

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    ops,
    nonFinite,
    domainErrors,
    shadowBlurs,
    getSaveDepth: () => saveDepth,
    getMinSaveDepth: () => minSaveDepth,
    getLinearGradientCalls: () => linearGradientCalls,
  };
}

function makeStartOptions(
  overrides: Partial<BattleEntranceStartOptions> = {},
): BattleEntranceStartOptions {
  return {
    isBoss: false,
    reducedMotion: false,
    enemyWorldPos: { x: 10, y: 6 },
    playerWorldPos: { x: 5, y: 5 },
    enemyName: '渊蚀灵',
    seed: 20261210,
    ...overrides,
  };
}

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}

function isPureBlackOrWhite(style: unknown): boolean {
  if (typeof style !== 'string') return false;
  const s = style.trim().toLowerCase().replace(/\s+/g, '');
  return (
    s === '#000' ||
    s === '#000000' ||
    s === '#fff' ||
    s === '#ffffff' ||
    s.startsWith('rgba(0,0,0,') ||
    s.startsWith('rgba(255,255,255,')
  );
}

describe('Stage 7 R10 — Zero Per-Frame withAlpha Churn & Gradient Circuit Breaker', () => {
  it('hoists all static withAlpha calls to module load and uses zero withAlpha calls inside runtime methods', () => {
    const src = fs.readFileSync(
      path.resolve(process.cwd(), 'src/render/battleEntrance.ts'),
      'utf8',
    );
    const code = stripComments(src);

    // Render redlines
    expect(code).not.toMatch(/shadowBlur/i);
    expect(code).not.toContain('Math.random');
    expect(code).not.toMatch(/#000000|#ffffff/i);
    expect(code).not.toMatch(/setLineDash\s*\(\s*\[/);

    // Runtime functions/methods must contain ZERO withAlpha(...) calls
    const runtimeBoundary = code.indexOf('function getCachedBannerBgGradient(');
    expect(runtimeBoundary).toBeGreaterThan(0);
    const runtimeSection = code.slice(runtimeBoundary);
    expect(runtimeSection).not.toMatch(/\bwithAlpha\s*\(/);
  });

  it('produces zero dynamic rgba cache churn (0 Map.set/delete & 0 toFixed) across 60 frames of alert + wipe + arrive for normal, boss, and all 5 floors', async () => {
    // Isolate module graph so PALETTE_ALPHA_TABLES has NOT been warmed by prior tests!
    vi.resetModules();
    const freshMod = await import('../src/render/battleEntrance');
    const FreshDirector = freshMod.BattleEntranceDirector;

    const rec = createTestRecorder();

    // prewarm() alone must warm BOTH banner gradient half-heights (halfH=42 subtitled & halfH=29 subtitle-less)
    const warmDir = new FreshDirector();
    warmDir.prewarm(rec.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(rec.getLinearGradientCalls()).toBe(2);

    // Now spy on Map.prototype.set, Map.prototype.delete, and Number.prototype.toFixed
    // across 60+ frames covering alert, wipe (mid-sweep + seam + motes), and arrive for normal, boss, subtitle-less, and all 5 floors!
    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    const mapDeleteSpy = vi.spyOn(Map.prototype, 'delete');
    const toFixedSpy = vi.spyOn(Number.prototype, 'toFixed');

    try {
      const cases: ReadonlyArray<Partial<BattleEntranceStartOptions>> = [
        { isBoss: false, floor: undefined, seed: 1001 },
        { isBoss: false, floor: undefined, enemyName: '', seed: 1003 },
        { isBoss: true, floor: undefined, seed: 1002 },
        { isBoss: true, floor: undefined, enemyName: '', seed: 1004 },
        { isBoss: false, floor: 1, seed: 1011 },
        { isBoss: false, floor: 2, seed: 1012 },
        { isBoss: false, floor: 3, seed: 1013 },
        { isBoss: false, floor: 4, seed: 1014 },
        { isBoss: false, floor: 5, seed: 1015 },
        { isBoss: true, floor: 3, seed: 1023 },
        { isBoss: true, floor: 5, seed: 1025 },
        { isBoss: true, floor: 5, enemyName: '', seed: 1026 },
      ];

      let totalFrames = 0;
      const dir = new FreshDirector();
      for (const c of cases) {
        dir.start(makeStartOptions(c));
        for (let frame = 0; frame < 65 && dir.isActive(); frame += 1) {
          dir.update(0.024);
          dir.drawExploreAlert(rec.ctx, 640, 360, 48, VIEWPORT.width, VIEWPORT.height);
          dir.drawOverlay(rec.ctx, VIEWPORT.width, VIEWPORT.height);
          totalFrames += 1;
        }
      }

      expect(totalFrames).toBeGreaterThanOrEqual(400);
      expect(rec.getLinearGradientCalls()).toBe(2);
      expect(mapSetSpy).not.toHaveBeenCalled();
      expect(mapDeleteSpy).not.toHaveBeenCalled();
      expect(toFixedSpy).not.toHaveBeenCalled();
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.getMinSaveDepth()).toBe(0);
      expect(rec.nonFinite).toEqual([]);
      expect(rec.domainErrors).toEqual([]);
      expect(rec.shadowBlurs).toEqual([]);
    } finally {
      mapSetSpy.mockRestore();
      mapDeleteSpy.mockRestore();
      toFixedSpy.mockRestore();
    }
  });

  it('uses solid hex + globalAlpha modulation (never dynamic rgba) for alert pulse ring, wipe peak seam streaks, and swirling motes while restoring baseAlpha on normal draw and mid-draw throw', () => {
    // 1. Alert expanding diamond pulse ring
    const alertDir = new BattleEntranceDirector();
    alertDir.start(makeStartOptions({ isBoss: false, floor: 3 }));
    alertDir.update(0.08); // alertProgress = 0.4 -> ringAlpha = 0.6 * 0.72 = 0.432
    const alertRec = createTestRecorder({ initialAlpha: 0.5, restoreAlpha: false });
    alertDir.drawExploreAlert(alertRec.ctx, 640, 360, 48, VIEWPORT.width, VIEWPORT.height);

    const pulseStroke = alertRec.ops.find((o) => o.op === 'stroke');
    expect(pulseStroke).toBeDefined();
    expect(pulseStroke!.strokeStyle).toBe(PALETTE.amberPrimary);
    expect(pulseStroke!.globalAlpha).toBeCloseTo(0.5 * 0.6 * 0.72, 4);
    // Subsequent strokes must draw at full baseAlpha (0.5), not leaked pulse alpha!
    const subsequentStrokes = alertRec.ops.filter((o) => o.op === 'stroke').slice(1);
    expect(subsequentStrokes.length).toBeGreaterThanOrEqual(3);
    for (const s of subsequentStrokes) {
      expect(s.globalAlpha).toBeCloseTo(0.5, 5);
    }
    expect(alertRec.ctx.globalAlpha).toBeCloseTo(0.5, 6);
    expect(alertRec.getSaveDepth()).toBe(0);

    // Mid-pulse throw restores baseAlpha & saveDepth cleanly
    const alertThrowRec = createTestRecorder({
      initialAlpha: 0.5,
      restoreAlpha: false,
      throwOnStrokeCount: 1,
    });
    expect(() =>
      alertDir.drawExploreAlert(alertThrowRec.ctx, 640, 360, 48, VIEWPORT.width, VIEWPORT.height),
    ).toThrow('stroke failed mid-draw');
    expect(alertThrowRec.ctx.globalAlpha).toBeCloseTo(0.5, 6);
    expect(alertThrowRec.getSaveDepth()).toBe(0);

    // 2. Wipe peak seam streaks & swirling motes
    const wipeDir = new BattleEntranceDirector();
    wipeDir.start(makeStartOptions({ isBoss: false, floor: 4 }));
    // Normal wipe: alertEnd=200, wipeEnd=560 -> elapsed=380ms => wp = 0.5 (peak seam + peak motes)
    wipeDir.update(0.38);
    expect(wipeDir.getSnapshot().phase).toBe('wipe');
    expect(wipeDir.getSnapshot().wipeProgress).toBeCloseTo(0.5, 3);

    const wipeRec = createTestRecorder({ initialAlpha: 0.6, restoreAlpha: false });
    wipeDir.drawOverlay(wipeRec.ctx, VIEWPORT.width, VIEWPORT.height);

    // Seam streaks: solid canonical 4F (蚀渊暗渠) floor hexes (clanCorrode & elWater) modulated by globalAlpha
    const seamPrimary = wipeRec.ops.find(
      (o) => o.op === 'stroke' && o.strokeStyle === PALETTE.clanCorrode && o.globalAlpha < 0.6,
    );
    const seamSecondary = wipeRec.ops.find(
      (o) => o.op === 'stroke' && o.strokeStyle === PALETTE.elWater && o.globalAlpha < 0.6,
    );
    expect(seamPrimary).toBeDefined();
    expect(seamPrimary!.globalAlpha).toBeCloseTo(0.6 * 0.26, 4);
    expect(seamSecondary).toBeDefined();
    expect(seamSecondary!.globalAlpha).toBeCloseTo(0.6 * 0.24, 4);

    // Swirling motes: ALL mote fills after the 7 ink bands use solid hex (#RRGGBB) + attenuated globalAlpha (never rgba(...))
    const moteFills = wipeRec.ops.filter((o) => o.op === 'fill' && o.globalAlpha < 0.6 - 1e-4);
    expect(moteFills.length).toBeGreaterThanOrEqual(15);
    for (const mf of moteFills) {
      expect(typeof mf.fillStyle).toBe('string');
      expect(String(mf.fillStyle)).toMatch(/^#[0-9A-Fa-f]{6}$/);
      expect(mf.globalAlpha).toBeGreaterThan(0);
      expect(mf.globalAlpha).toBeLessThanOrEqual(0.6);
    }
    expect(wipeRec.ctx.globalAlpha).toBeCloseTo(0.6, 6);
    expect(wipeRec.getSaveDepth()).toBe(0);

    // Mid-mote throw restores baseAlpha & unwinds both inner and outer save() frames
    const wipeThrowRec = createTestRecorder({
      initialAlpha: 0.6,
      restoreAlpha: false,
      throwOnFillCount: 10, // strictly inside the mote loop (bands occupy fills 1..7)
    });
    expect(() =>
      wipeDir.drawOverlay(wipeThrowRec.ctx, VIEWPORT.width, VIEWPORT.height),
    ).toThrow('fill failed mid-draw');
    expect(wipeThrowRec.ctx.globalAlpha).toBeCloseTo(0.6, 6);
    expect(wipeThrowRec.getSaveDepth()).toBe(0);
  });

  it('latches getCachedBannerBgGradient after 5 consecutive failures per ctx without affecting other healthy contexts, and recovers from 1..4 transient failures', () => {
    const failureModes: ReadonlyArray<{
      readonly label: string;
      readonly impl: () => unknown;
    }> = [
      { label: 'returns null', impl: () => null },
      { label: 'missing addColorStop', impl: () => ({}) },
      {
        label: 'createLinearGradient throws',
        impl: () => {
          throw new Error('gradient exploded');
        },
      },
      {
        label: 'addColorStop throws',
        impl: () => ({
          addColorStop: () => {
            throw new Error('stop exploded');
          },
        }),
      },
    ];

    for (const mode of failureModes) {
      const dir = new BattleEntranceDirector();
      dir.start(makeStartOptions({ isBoss: true, enemyName: '镇碑兽尊', floor: 5 }));
      dir.update(1.1);
      expect(dir.getSnapshot().phase).toBe('arrive');
      expect(dir.getSnapshot().bannerAlpha).toBeGreaterThan(0.5);

      const brokenRec = createTestRecorder({ createLinearGradientImpl: mode.impl });
      // 5 consecutive failures hit createLinearGradient and fall back to PALETTE.bgPanel
      for (let i = 0; i < 5; i += 1) {
        expect(() =>
          dir.drawOverlay(brokenRec.ctx, VIEWPORT.width, VIEWPORT.height),
        ).not.toThrow();
      }
      expect(brokenRec.getLinearGradientCalls(), `${mode.label}: 5 attempts before latch`).toBe(5);

      // Next 10 frames MUST short-circuit with ZERO additional createLinearGradient calls
      for (let i = 0; i < 10; i += 1) {
        expect(() =>
          dir.drawOverlay(brokenRec.ctx, VIEWPORT.width, VIEWPORT.height),
        ).not.toThrow();
      }
      expect(brokenRec.getLinearGradientCalls(), `${mode.label}: latched at 5`).toBe(5);
      expect(
        brokenRec.ops.some((o) => o.op === 'fill' && o.fillStyle === PALETTE.bgPanel),
        `${mode.label}: falls back to solid PALETTE.bgPanel`,
      ).toBe(true);
      expect(brokenRec.getSaveDepth(), mode.label).toBe(0);

      // Separate healthy ctx MUST remain completely unaffected (per-ctx WeakMap isolation)
      const healthyRec = createTestRecorder();
      dir.drawOverlay(healthyRec.ctx, VIEWPORT.width, VIEWPORT.height);
      dir.drawOverlay(healthyRec.ctx, VIEWPORT.width, VIEWPORT.height);
      expect(
        healthyRec.getLinearGradientCalls(),
        `${mode.label}: healthy ctx creates once and caches`,
      ).toBe(1);
    }

    // Transient recovery: 4 consecutive failures then 5th succeeds -> caches & resets failure counter
    let remainingFailures = 4;
    const validGrad = { addColorStop() {} };
    const transientRec = createTestRecorder({
      createLinearGradientImpl: () => {
        if (remainingFailures > 0) {
          remainingFailures -= 1;
          throw new Error('transient ctx fault');
        }
        return validGrad;
      },
    });
    const recoverDir = new BattleEntranceDirector();
    recoverDir.start(makeStartOptions({ isBoss: false, enemyName: '蚀苔灵' }));
    recoverDir.update(0.7);

    for (let i = 0; i < 4; i += 1) {
      recoverDir.drawOverlay(transientRec.ctx, VIEWPORT.width, VIEWPORT.height);
    }
    expect(transientRec.getLinearGradientCalls()).toBe(4);

    // Attempt #5 recovers & caches
    recoverDir.drawOverlay(transientRec.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(transientRec.getLinearGradientCalls()).toBe(5);

    // Attempt #6 hits cache (0 extra createLinearGradient calls)
    recoverDir.drawOverlay(transientRec.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(transientRec.getLinearGradientCalls()).toBe(5);
  });
});

describe('Stage 7 R10 — Optional 1F–5F Floor-Themed Battle Entrance Palette', () => {
  it('resolveEntranceFloor sanitizes undefined -> null, non-finite -> 1, and clamps Math.floor(floor) to [1..5]', () => {
    expect(resolveEntranceFloor(undefined)).toBeNull();
    expect(resolveEntranceFloor(Number.NaN)).toBe(1);
    expect(resolveEntranceFloor(Number.POSITIVE_INFINITY)).toBe(1);
    expect(resolveEntranceFloor(Number.NEGATIVE_INFINITY)).toBe(1);
    expect(resolveEntranceFloor(-4)).toBe(1);
    expect(resolveEntranceFloor(0)).toBe(1);
    expect(resolveEntranceFloor(0.9)).toBe(1);
    expect(resolveEntranceFloor(1)).toBe(1);
    expect(resolveEntranceFloor(1.8)).toBe(1);
    expect(resolveEntranceFloor(2)).toBe(2);
    expect(resolveEntranceFloor(2.99)).toBe(2);
    expect(resolveEntranceFloor(3)).toBe(3);
    expect(resolveEntranceFloor(4.4)).toBe(4);
    expect(resolveEntranceFloor(5)).toBe(5);
    expect(resolveEntranceFloor(6)).toBe(5);
    expect(resolveEntranceFloor(99)).toBe(5);
  });

  it('exports frozen, PALETTE-backed 1F–5F floor entrance themes aligned to canonical FLOOR_THEMES with zero #000000/#FFFFFF and 5/5 pairwise distinct channels', () => {
    const floors: readonly BattleEntranceFloor[] = [1, 2, 3, 4, 5];
    const themes = floors.map((f) => getBattleEntranceFloorTheme(f));
    const signatures = new Set<string>();

    for (let i = 0; i < floors.length; i += 1) {
      const f = floors[i]!;
      const theme = themes[i]!;
      expect(Object.isFrozen(theme)).toBe(true);
      expect(theme.floor).toBe(f);
      for (const val of Object.values(theme)) {
        if (typeof val === 'string') {
          expect(isPureBlackOrWhite(val), `F${f} pure black/white forbidden: ${val}`).toBe(false);
        }
      }
      signatures.add(JSON.stringify(theme));
    }
    expect(signatures.size).toBe(5);

    // Every primary & Boss-blended channel must be 5/5 pairwise distinct across 1F–5F
    const channels = [
      'alertInnerLine',
      'bandRimPrimary',
      'bandRimSecondary',
      'seamPrimaryHex',
      'seamSecondaryHex',
      'moteGlintHex',
      'bannerSecondaryRim',
      'bannerInnerHairline',
      'bannerDividerStroke',
    ] as const;
    for (const ch of channels) {
      expect(new Set(themes.map((t) => t[ch])).size, `channel ${ch} must be 5/5 distinct`).toBe(5);
    }

    // Canonical 3F 镇碑古庭 / 4F 蚀渊暗渠 / 5F 幽鸣钟廊 token alignment
    expect(getBattleEntranceFloorTheme(3).seamPrimaryHex).toBe(PALETTE.elEarth);
    expect(getBattleEntranceFloorTheme(3).seamSecondaryHex).toBe(PALETTE.foeOchre);
    expect(getBattleEntranceFloorTheme(4).seamPrimaryHex).toBe(PALETTE.clanCorrode);
    expect(getBattleEntranceFloorTheme(4).seamSecondaryHex).toBe(PALETTE.elWater);
    expect(getBattleEntranceFloorTheme(5).seamPrimaryHex).toBe(PALETTE.weaknessViolet);
    expect(getBattleEntranceFloorTheme(5).seamSecondaryHex).toBe(PALETTE.clanEcho);
  });

  it('preserves 100% backward-compatible default palette & seed when options.floor is undefined', () => {
    const dir = new BattleEntranceDirector();
    expect(dir.getFloor()).toBeNull();

    // Non-boss with floor omitted
    dir.start(makeStartOptions({ isBoss: false, floor: undefined }));
    expect(dir.getFloor()).toBeNull();

    // Alert inner hairline = withAlpha(PALETTE.jadeMid, 0.7)
    dir.update(0.08);
    const alertRec = createTestRecorder();
    dir.drawExploreAlert(alertRec.ctx, 640, 360, 48, VIEWPORT.width, VIEWPORT.height);
    expect(
      alertRec.ops.some(
        (o) => o.op === 'stroke' && o.strokeStyle === withAlpha(PALETTE.jadeMid, 0.7),
      ),
    ).toBe(true);

    // Wipe seam streaks = amberPrimary + jadeMid
    dir.update(0.3); // total 380ms -> wp = 0.5
    const wipeRec = createTestRecorder();
    dir.drawOverlay(wipeRec.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(wipeRec.ops.some((o) => o.op === 'stroke' && o.strokeStyle === PALETTE.amberPrimary)).toBe(
      true,
    );
    expect(wipeRec.ops.some((o) => o.op === 'stroke' && o.strokeStyle === PALETTE.jadeMid)).toBe(
      true,
    );

    // Arrive banner secondary rim = jadeMid, inner hairline = jadeMid@0.74, divider = jadeMid@0.55
    dir.update(0.32); // total 700ms -> arrive
    const bannerRec = createTestRecorder();
    dir.drawOverlay(bannerRec.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(bannerRec.ops.some((o) => o.op === 'stroke' && o.strokeStyle === PALETTE.jadeMid)).toBe(
      true,
    );
    expect(
      bannerRec.ops.some(
        (o) => o.op === 'stroke' && o.strokeStyle === withAlpha(PALETTE.jadeMid, 0.74),
      ),
    ).toBe(true);
    expect(
      bannerRec.ops.some(
        (o) => o.op === 'stroke' && o.strokeStyle === withAlpha(PALETTE.jadeMid, 0.55),
      ),
    ).toBe(true);
  });

  it('renders pairwise distinct canonical 1F–5F floor-themed alert, wipe bands/seams/motes, and arrive banner palettes in non-boss fights', () => {
    const floors: readonly BattleEntranceFloor[] = [1, 2, 3, 4, 5];
    const perFloorSignatures = new Map<BattleEntranceFloor, string>();

    // Canonical FLOOR_THEMES alignment:
    // 1F 残灯外庭 (amberPrimary/jadeMid), 2F 残碑回廊 (jadeBright/textSecondary),
    // 3F 镇碑古庭 (elEarth/foeOchre), 4F 蚀渊暗渠 (clanCorrode/elWater), 5F 幽鸣钟廊 (weaknessViolet/clanEcho)
    const expectedSeamPrimary: Readonly<Record<BattleEntranceFloor, string>> = {
      1: PALETTE.amberPrimary,
      2: PALETTE.jadeBright,
      3: PALETTE.elEarth,
      4: PALETTE.clanCorrode,
      5: PALETTE.weaknessViolet,
    };
    const expectedSeamSecondary: Readonly<Record<BattleEntranceFloor, string>> = {
      1: PALETTE.jadeMid,
      2: PALETTE.textSecondary,
      3: PALETTE.foeOchre,
      4: PALETTE.elWater,
      5: PALETTE.clanEcho,
    };

    for (const floor of floors) {
      const dir = new BattleEntranceDirector();
      dir.start(makeStartOptions({ isBoss: false, floor, seed: 55555 }));
      expect(dir.getFloor()).toBe(floor);

      const alertRec = createTestRecorder();
      dir.update(0.08);
      dir.drawExploreAlert(alertRec.ctx, 640, 360, 48, VIEWPORT.width, VIEWPORT.height);

      // Mid-sweep (shows band glints)
      const sweepRec = createTestRecorder();
      dir.update(0.22); // elapsed = 300ms
      dir.drawOverlay(sweepRec.ctx, VIEWPORT.width, VIEWPORT.height);

      // Peak seam + motes
      const seamRec = createTestRecorder();
      dir.update(0.08); // elapsed = 380ms -> wp = 0.5
      dir.drawOverlay(seamRec.ctx, VIEWPORT.width, VIEWPORT.height);

      // Arrive banner
      const bannerRec = createTestRecorder();
      dir.update(0.32); // elapsed = 700ms -> arrive
      dir.drawOverlay(bannerRec.ctx, VIEWPORT.width, VIEWPORT.height);

      expect(
        seamRec.ops.some((o) => o.op === 'stroke' && o.strokeStyle === expectedSeamPrimary[floor]),
        `F${floor} expected canonical seam primary ${expectedSeamPrimary[floor]}`,
      ).toBe(true);
      expect(
        seamRec.ops.some((o) => o.op === 'stroke' && o.strokeStyle === expectedSeamSecondary[floor]),
        `F${floor} expected canonical seam secondary ${expectedSeamSecondary[floor]}`,
      ).toBe(true);

      const allOps = [...alertRec.ops, ...sweepRec.ops, ...seamRec.ops, ...bannerRec.ops];
      for (const op of allOps) {
        expect(isPureBlackOrWhite(op.fillStyle)).toBe(false);
        expect(isPureBlackOrWhite(op.strokeStyle)).toBe(false);
      }

      const styleSummary = allOps
        .map((o) => `${o.op}:${String(o.strokeStyle)}|${String(o.fillStyle)}`)
        .join(';');
      perFloorSignatures.set(floor, styleSummary);
    }

    expect(new Set(perFloorSignatures.values()).size).toBe(5);
  });

  it('preserves crimson-gold Boss authority while blending floor secondary accents so all 5 floor Bosses (including 3F vs 5F) are distinct', () => {
    const floors: readonly BattleEntranceFloor[] = [1, 2, 3, 4, 5];
    const bossSignatures = new Map<BattleEntranceFloor, string>();

    for (const floor of floors) {
      const dir = new BattleEntranceDirector();
      dir.start(
        makeStartOptions({
          isBoss: true,
          floor,
          enemyName: `镇守-${floor}F`,
          seed: 77777,
        }),
      );

      // Boss mid-sweep (alertEnd=340, wipeEnd=880 -> elapsed=510ms -> wp~0.315)
      const sweepRec = createTestRecorder();
      dir.update(0.51);
      dir.drawOverlay(sweepRec.ctx, VIEWPORT.width, VIEWPORT.height);

      // Boss peak seam (wipeMidMs = 610ms -> wp = 0.5)
      const seamRec = createTestRecorder();
      dir.update(0.1);
      dir.drawOverlay(seamRec.ctx, VIEWPORT.width, VIEWPORT.height);

      // Boss arrive banner (wipeEnd=880 -> elapsed=1100ms)
      const bannerRec = createTestRecorder();
      dir.update(0.49);
      dir.drawOverlay(bannerRec.ctx, VIEWPORT.width, VIEWPORT.height);

      // Preserved crimson-gold Boss authority:
      expect(
        seamRec.ops.some((o) => o.op === 'stroke' && o.strokeStyle === PALETTE.dangerCoral),
        `F${floor} Boss keeps crimson primary seam`,
      ).toBe(true);
      expect(
        bannerRec.ops.some((o) => o.op === 'stroke' && o.strokeStyle === PALETTE.dangerCoral),
        `F${floor} Boss keeps crimson primary banner rim`,
      ).toBe(true);
      expect(
        bannerRec.ops.some((o) => o.op === 'stroke' && o.strokeStyle === PALETTE.amberBright),
        `F${floor} Boss keeps gilded secondary banner rim`,
      ).toBe(true);
      expect(
        bannerRec.ops.some(
          (o) => o.op === 'fillText' && o.fillStyle === PALETTE.amberBright,
        ),
        `F${floor} Boss keeps gilded title`,
      ).toBe(true);

      // Blended floor secondary accent on band rim & secondary seam streak:
      const theme = getBattleEntranceFloorTheme(floor);
      expect(
        sweepRec.ops.some((o) => o.op === 'stroke' && o.strokeStyle === theme.bandRimSecondary),
        `F${floor} Boss blends floor bandRimSecondary`,
      ).toBe(true);
      expect(
        seamRec.ops.some((o) => o.op === 'stroke' && o.strokeStyle === theme.seamSecondaryHex),
        `F${floor} Boss blends floor seamSecondaryHex`,
      ).toBe(true);

      const sig = [...sweepRec.ops, ...seamRec.ops]
        .map((o) => `${o.op}:${String(o.strokeStyle)}|${String(o.fillStyle)}`)
        .join(';');
      bossSignatures.set(floor, sig);
    }

    expect(new Set(bossSignatures.values()).size).toBe(5);
    expect(bossSignatures.get(3)).not.toBe(bossSignatures.get(5));
  });

  it('maintains deterministic fallback seeds per floor, keeps reduced wipe strictly calm PALETTE.bgAbyss, and restores floor cleanly across prewarm() and reset()', () => {
    // 1. Determinism without explicit seed: same floor -> identical ops; different floors -> distinct seeds/ops
    const makeAutoSeedOps = (floor: BattleEntranceFloor | undefined): string[] => {
      const d = new BattleEntranceDirector();
      d.start({
        isBoss: false,
        reducedMotion: false,
        enemyWorldPos: { x: 9, y: 4 },
        playerWorldPos: { x: 4, y: 4 },
        enemyName: '测试灵',
        floor,
      });
      d.update(0.31);
      const r = createTestRecorder();
      d.drawOverlay(r.ctx, VIEWPORT.width, VIEWPORT.height);
      return r.ops.map(
        (o) => `${o.op}|${String(o.fillStyle)}|${String(o.strokeStyle)}|${o.globalAlpha.toFixed(4)}`,
      );
    };

    expect(makeAutoSeedOps(3)).toEqual(makeAutoSeedOps(3));
    expect(makeAutoSeedOps(undefined)).toEqual(makeAutoSeedOps(undefined));
    expect(makeAutoSeedOps(1)).not.toEqual(makeAutoSeedOps(3));

    // 2. Reduced wipe with floor 1..5 stays strictly calm PALETTE.bgAbyss with 0 particles / 0 path fills
    for (const floor of [1, 2, 3, 4, 5] as const) {
      const redDir = new BattleEntranceDirector();
      redDir.start(makeStartOptions({ reducedMotion: true, floor }));
      redDir.update(0.23); // reduced wipeMidMs = 230ms -> wp = 0.5
      expect(redDir.getSnapshot().phase).toBe('wipe');
      const redRec = createTestRecorder();
      redDir.drawOverlay(redRec.ctx, VIEWPORT.width, VIEWPORT.height);
      expect(redRec.ops.filter((o) => o.op === 'fill')).toHaveLength(0);
      expect(redRec.ops.filter((o) => o.op === 'stroke')).toHaveLength(0);
      expect(redRec.ops).toHaveLength(1);
      expect(redRec.ops[0]!.op).toBe('fillRect');
      expect(redRec.ops[0]!.fillStyle).toBe(PALETTE.bgAbyss);
      expect(redRec.ops[0]!.globalAlpha).toBe(1);
    }

    // 3. prewarm() saves & restores this.floor (both normally and on throw); reset() clears to null
    const dir = new BattleEntranceDirector();
    dir.start(makeStartOptions({ isBoss: false, floor: 4 }));
    expect(dir.getFloor()).toBe(4);

    const warmRec = createTestRecorder();
    dir.prewarm(warmRec.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(dir.getFloor()).toBe(4);
    expect(dir.isActive()).toBe(true);

    const throwRec = createTestRecorder({ throwOnStrokeCount: 1 });
    expect(() => dir.prewarm(throwRec.ctx, VIEWPORT.width, VIEWPORT.height)).toThrow(
      'stroke failed mid-draw',
    );
    expect(dir.getFloor()).toBe(4);
    expect(throwRec.getSaveDepth()).toBe(0);

    dir.reset();
    expect(dir.getFloor()).toBeNull();
  });
});

describe('Finding 2 (P1) — Safe globalAlpha Read/Write & Balanced ctx.save()/restore() Under Hostile Mocks', () => {
  interface DrawPathCase {
    readonly label: string;
    readonly run: (ctx: CanvasRenderingContext2D) => void;
  }

  function buildDrawPathCases(): readonly DrawPathCase[] {
    return [
      {
        label: 'drawExploreAlert (normal)',
        run(ctx) {
          const dir = new BattleEntranceDirector();
          dir.start(makeStartOptions({ isBoss: false, reducedMotion: false, floor: 3 }));
          dir.update(0.08); // alertProgress = 0.4 (pulse ring active)
          expect(dir.getSnapshot().phase).toBe('alert');
          dir.drawExploreAlert(ctx, 640, 360, 48, VIEWPORT.width, VIEWPORT.height);
        },
      },
      {
        label: 'drawExploreAlert (reduced)',
        run(ctx) {
          const dir = new BattleEntranceDirector();
          dir.start(makeStartOptions({ isBoss: false, reducedMotion: true, floor: 2 }));
          dir.update(0.06); // alertProgress = 0.5
          expect(dir.getSnapshot().phase).toBe('alert');
          dir.drawExploreAlert(ctx, 640, 360, 48, VIEWPORT.width, VIEWPORT.height);
        },
      },
      {
        label: 'drawOverlay (ink-wash wipe at wp=0.5)',
        run(ctx) {
          const dir = new BattleEntranceDirector();
          dir.start(makeStartOptions({ isBoss: false, reducedMotion: false, floor: 4 }));
          dir.update(0.38); // wipeMidMs = 380ms -> wp = 0.5 (peak seam + 26 motes)
          expect(dir.getSnapshot().phase).toBe('wipe');
          expect(dir.getSnapshot().wipeProgress).toBeCloseTo(0.5, 4);
          dir.drawOverlay(ctx, VIEWPORT.width, VIEWPORT.height);
        },
      },
      {
        label: 'drawOverlay (reduced wipe at wp=0.5)',
        run(ctx) {
          const dir = new BattleEntranceDirector();
          dir.start(makeStartOptions({ isBoss: false, reducedMotion: true, floor: 1 }));
          dir.update(0.23); // reduced wipeMidMs = 230ms -> wp = 0.5
          expect(dir.getSnapshot().phase).toBe('wipe');
          expect(dir.getSnapshot().wipeProgress).toBeCloseTo(0.5, 4);
          dir.drawOverlay(ctx, VIEWPORT.width, VIEWPORT.height);
        },
      },
      {
        label: 'drawOverlay (arrive banner)',
        run(ctx) {
          const dir = new BattleEntranceDirector();
          dir.start(
            makeStartOptions({
              isBoss: true,
              reducedMotion: false,
              floor: 5,
              enemyName: '镇碑兽尊',
            }),
          );
          dir.update(1.1); // arrive phase with bannerAlpha > 0.5
          expect(dir.getSnapshot().phase).toBe('arrive');
          expect(dir.getSnapshot().bannerAlpha).toBeGreaterThan(0.5);
          dir.drawOverlay(ctx, VIEWPORT.width, VIEWPORT.height);
        },
      },
      {
        label: 'prewarm()',
        run(ctx) {
          const dir = new BattleEntranceDirector();
          dir.start(makeStartOptions({ isBoss: false, reducedMotion: false, floor: 3 }));
          dir.prewarm(ctx, VIEWPORT.width, VIEWPORT.height);
          expect(dir.getFloor()).toBe(3);
          expect(dir.isActive()).toBe(true);
        },
      },
    ];
  }

  it('degrades cleanly without throwing or leaking ctx.save() on a getter-only (read-only) globalAlpha mock across all draw paths and prewarm()', () => {
    for (const c of buildDrawPathCases()) {
      const rec = createTestRecorder();
      delete (rec.ctx as unknown as Record<string, unknown>).globalAlpha;
      Object.defineProperty(rec.ctx, 'globalAlpha', {
        get: () => 0.8,
        configurable: true,
      });
      expect(Object.getOwnPropertyDescriptor(rec.ctx, 'globalAlpha')?.set).toBeUndefined();

      expect(() => c.run(rec.ctx), `${c.label} should not throw on getter-only globalAlpha`).not.toThrow();
      expect(rec.getSaveDepth(), `${c.label}: saveDepth`).toBe(0);
      expect(rec.getMinSaveDepth(), `${c.label}: minSaveDepth`).toBe(0);
      expect(rec.ops.length, `${c.label}: non-zero paint ops`).toBeGreaterThan(0);
      expect(rec.nonFinite, `${c.label}: finite draw args`).toEqual([]);
      expect(rec.domainErrors, `${c.label}: domain bounds`).toEqual([]);
    }
  });

  it('degrades cleanly without throwing or leaking ctx.save() on a throwing globalAlpha getter (both writable and throwing setter) across all draw paths and prewarm()', () => {
    for (const throwOnSet of [false, true]) {
      const modeTag = throwOnSet ? 'throwing getter + throwing setter' : 'throwing getter';
      for (const c of buildDrawPathCases()) {
        const rec = createTestRecorder();
        let writtenAlpha = 1;
        Object.defineProperty(rec.ctx, 'globalAlpha', {
          get() {
            throw new Error('globalAlpha getter exploded');
          },
          set(v: number) {
            if (throwOnSet) {
              throw new Error('globalAlpha setter exploded');
            }
            expect(Number.isFinite(v)).toBe(true);
            expect(v).toBeGreaterThanOrEqual(0);
            expect(v).toBeLessThanOrEqual(1);
            writtenAlpha = v;
          },
          configurable: true,
        });

        expect(
          () => c.run(rec.ctx),
          `${c.label} (${modeTag}) should not throw`,
        ).not.toThrow();
        expect(rec.getSaveDepth(), `${c.label} (${modeTag}): saveDepth`).toBe(0);
        expect(rec.getMinSaveDepth(), `${c.label} (${modeTag}): minSaveDepth`).toBe(0);
        expect(rec.ops.length, `${c.label} (${modeTag}): non-zero paint ops`).toBeGreaterThan(0);
        if (!throwOnSet) {
          // Fallback baseAlpha = 1 restored on exit
          expect(writtenAlpha, `${c.label} (${modeTag}): restores fallback baseAlpha=1`).toBe(1);
        }
      }
    }
  });

  it('unwinds inner and outer ctx.save() cleanly when globalAlpha setter throws on the Nth write inside the ink-wash mote loop or in other draw paths', () => {
    const dir = new BattleEntranceDirector();
    dir.start(makeStartOptions({ isBoss: false, reducedMotion: false, floor: 4 }));
    dir.update(0.38); // wp = 0.5: 11 writes before mote loop (1 backdrop + 7 bands + 3 seam), writes 12+ inside mote loop
    expect(dir.getSnapshot().phase).toBe('wipe');
    expect(dir.getSnapshot().wipeProgress).toBeCloseTo(0.5, 4);

    // Single-shot throws inside the mote loop:
    // write 12 = 1st mote try, write 13 = 1st mote inner finally,
    // write 16 = 3rd mote try, write 17 = 3rd mote inner finally
    for (const throwAtWrite of [12, 13, 16, 17]) {
      const rec = createTestRecorder();
      let currentAlpha = 0.75;
      let writeCount = 0;
      Object.defineProperty(rec.ctx, 'globalAlpha', {
        get: () => currentAlpha,
        set(v: number) {
          writeCount += 1;
          if (writeCount === throwAtWrite) {
            throw new Error(`globalAlpha setter failed on write #${writeCount}`);
          }
          expect(Number.isFinite(v)).toBe(true);
          expect(v).toBeGreaterThanOrEqual(0);
          expect(v).toBeLessThanOrEqual(1);
          currentAlpha = v;
        },
        configurable: true,
      });

      expect(
        () => dir.drawOverlay(rec.ctx, VIEWPORT.width, VIEWPORT.height),
        `mote-loop throw on write #${throwAtWrite}`,
      ).not.toThrow();
      expect(writeCount, `must reach write #${throwAtWrite}`).toBeGreaterThan(throwAtWrite);
      expect(rec.getSaveDepth(), `write #${throwAtWrite}: saveDepth`).toBe(0);
      expect(rec.getMinSaveDepth(), `write #${throwAtWrite}: minSaveDepth`).toBe(0);
      expect(rec.ops.length, `write #${throwAtWrite}: non-zero paint ops`).toBeGreaterThan(20);
      expect(currentAlpha, `write #${throwAtWrite}: restores baseAlpha`).toBeCloseTo(0.75, 6);
    }

    // Sustained setter failure starting inside the mote loop (write >= 14):
    // triggers throws in mote try, inner finally, and outer finally (would leak saveDepth === +2 if unguarded!)
    {
      const rec = createTestRecorder();
      let currentAlpha = 0.75;
      let writeCount = 0;
      Object.defineProperty(rec.ctx, 'globalAlpha', {
        get: () => currentAlpha,
        set(v: number) {
          writeCount += 1;
          if (writeCount >= 14) {
            throw new Error(`globalAlpha setter permanently failed at write #${writeCount}`);
          }
          currentAlpha = v;
        },
        configurable: true,
      });

      expect(() =>
        dir.drawOverlay(rec.ctx, VIEWPORT.width, VIEWPORT.height),
      ).not.toThrow();
      expect(writeCount).toBeGreaterThan(20);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.getMinSaveDepth()).toBe(0);
      expect(rec.ops.length).toBeGreaterThan(20);
    }

    // Nth-write setter throws on alert (normal & reduced), reduced wipe, arrive banner, and prewarm()
    for (const c of buildDrawPathCases()) {
      for (const throwAtWrite of [1, 2, 3]) {
        const rec = createTestRecorder();
        let currentAlpha = 0.9;
        let writeCount = 0;
        Object.defineProperty(rec.ctx, 'globalAlpha', {
          get: () => currentAlpha,
          set(v: number) {
            writeCount += 1;
            if (writeCount === throwAtWrite) {
              throw new Error(`globalAlpha setter failed on write #${writeCount}`);
            }
            expect(Number.isFinite(v)).toBe(true);
            expect(v).toBeGreaterThanOrEqual(0);
            expect(v).toBeLessThanOrEqual(1);
            currentAlpha = v;
          },
          configurable: true,
        });

        expect(
          () => c.run(rec.ctx),
          `${c.label} write #${throwAtWrite} should not throw`,
        ).not.toThrow();
        expect(writeCount, `${c.label}: performed globalAlpha writes`).toBeGreaterThanOrEqual(1);
        expect(rec.getSaveDepth(), `${c.label} write #${throwAtWrite}: saveDepth`).toBe(0);
        expect(rec.getMinSaveDepth(), `${c.label} write #${throwAtWrite}: minSaveDepth`).toBe(0);
        expect(rec.ops.length, `${c.label} write #${throwAtWrite}: non-zero ops`).toBeGreaterThan(0);
      }
    }
  });
});

describe('Stage 7 R14 — 1F–5F Boss Battle Entrance Floor-Crest Distinctness', () => {
  interface GeomRecordedOp extends RecordedStyleOp {
    readonly rect?: { readonly x: number; readonly y: number; readonly w: number; readonly h: number };
    readonly pathBounds?: {
      readonly minX: number;
      readonly maxX: number;
      readonly minY: number;
      readonly maxY: number;
      readonly vertexCount: number;
    };
  }

  interface GeomRecorder {
    readonly ctx: CanvasRenderingContext2D;
    readonly ops: GeomRecordedOp[];
    readonly nonFinite: string[];
    readonly domainErrors: string[];
    readonly shadowBlurs: number[];
    readonly getSaveDepth: () => number;
    readonly getMinSaveDepth: () => number;
    readonly getOverallBounds: () => {
      readonly minX: number;
      readonly maxX: number;
      readonly minY: number;
      readonly maxY: number;
    };
  }

  function createGeomRecorder(initialAlpha = 1): GeomRecorder {
    const ops: GeomRecordedOp[] = [];
    const nonFinite: string[] = [];
    const domainErrors: string[] = [];
    const shadowBlurs: number[] = [];

    let saveDepth = 0;
    let minSaveDepth = 0;
    let fillStyle: unknown = PALETTE.inkDeep;
    let strokeStyle: unknown = PALETTE.inkDeep;
    let globalAlpha = initialAlpha;
    let lineWidth = 1;
    let font = '700 14px sans-serif';
    let shadowBlur = 0;
    let tx = 0;
    let ty = 0;
    let sx = 1;
    let sy = 1;

    let pathMinX = Number.POSITIVE_INFINITY;
    let pathMaxX = Number.NEGATIVE_INFINITY;
    let pathMinY = Number.POSITIVE_INFINITY;
    let pathMaxY = Number.NEGATIVE_INFINITY;
    let pathVertexCount = 0;

    let overallMinX = Number.POSITIVE_INFINITY;
    let overallMaxX = Number.NEGATIVE_INFINITY;
    let overallMinY = Number.POSITIVE_INFINITY;
    let overallMaxY = Number.NEGATIVE_INFINITY;

    const stack: Array<{
      fillStyle: unknown;
      strokeStyle: unknown;
      globalAlpha: number;
      lineWidth: number;
      font: string;
      tx: number;
      ty: number;
      sx: number;
      sy: number;
    }> = [];

    const checkFinite = (label: string, nums: readonly number[]): void => {
      for (const n of nums) {
        if (!Number.isFinite(n)) nonFinite.push(`${label}:${String(n)}`);
      }
    };

    const recordVertex = (x: number, y: number): void => {
      const wx = tx + x * sx;
      const wy = ty + y * sy;
      if (wx < pathMinX) pathMinX = wx;
      if (wx > pathMaxX) pathMaxX = wx;
      if (wy < pathMinY) pathMinY = wy;
      if (wy > pathMaxY) pathMaxY = wy;
      pathVertexCount += 1;
    };

    const commitPathBounds = (): GeomRecordedOp['pathBounds'] => {
      if (pathVertexCount === 0) return undefined;
      if (pathMinX < overallMinX) overallMinX = pathMinX;
      if (pathMaxX > overallMaxX) overallMaxX = pathMaxX;
      if (pathMinY < overallMinY) overallMinY = pathMinY;
      if (pathMaxY > overallMaxY) overallMaxY = pathMaxY;
      return {
        minX: pathMinX,
        maxX: pathMaxX,
        minY: pathMinY,
        maxY: pathMaxY,
        vertexCount: pathVertexCount,
      };
    };

    const grad = {
      addColorStop(offset: number, _color: string): void {
        checkFinite('addColorStop', [offset]);
        if (offset < 0 || offset > 1) domainErrors.push(`addColorStop:${offset}`);
      },
    };

    const raw: Record<string, unknown> = {
      get fillStyle() {
        return fillStyle;
      },
      set fillStyle(v: unknown) {
        fillStyle = v;
      },
      get strokeStyle() {
        return strokeStyle;
      },
      set strokeStyle(v: unknown) {
        strokeStyle = v;
      },
      get globalAlpha() {
        return globalAlpha;
      },
      set globalAlpha(v: number) {
        checkFinite('globalAlpha', [v]);
        if (v < 0 || v > 1) domainErrors.push(`globalAlpha:${v}`);
        globalAlpha = v;
      },
      get lineWidth() {
        return lineWidth;
      },
      set lineWidth(v: number) {
        checkFinite('lineWidth', [v]);
        if (v <= 0) domainErrors.push(`lineWidth:${v}`);
        lineWidth = v;
      },
      get font() {
        return font;
      },
      set font(v: string) {
        font = v;
      },
      get shadowBlur() {
        return shadowBlur;
      },
      set shadowBlur(v: number) {
        shadowBlur = v;
        shadowBlurs.push(v);
      },
      lineCap: 'butt',
      lineJoin: 'miter',
      miterLimit: 10,
      textAlign: 'left',
      textBaseline: 'alphabetic',
      save() {
        saveDepth += 1;
        stack.push({ fillStyle, strokeStyle, globalAlpha, lineWidth, font, tx, ty, sx, sy });
      },
      restore() {
        saveDepth -= 1;
        if (saveDepth < minSaveDepth) minSaveDepth = saveDepth;
        const top = stack.pop();
        if (top) {
          fillStyle = top.fillStyle;
          strokeStyle = top.strokeStyle;
          globalAlpha = top.globalAlpha;
          lineWidth = top.lineWidth;
          font = top.font;
          tx = top.tx;
          ty = top.ty;
          sx = top.sx;
          sy = top.sy;
        }
      },
      translate(x: number, y: number) {
        checkFinite('translate', [x, y]);
        tx += x * sx;
        ty += y * sy;
      },
      scale(x: number, y: number) {
        checkFinite('scale', [x, y]);
        sx *= x;
        sy *= y;
      },
      rotate(a: number) {
        checkFinite('rotate', [a]);
      },
      setLineDash(segs: readonly number[]) {
        checkFinite('setLineDash', segs);
      },
      beginPath() {
        pathMinX = Number.POSITIVE_INFINITY;
        pathMaxX = Number.NEGATIVE_INFINITY;
        pathMinY = Number.POSITIVE_INFINITY;
        pathMaxY = Number.NEGATIVE_INFINITY;
        pathVertexCount = 0;
      },
      closePath() {},
      moveTo(x: number, y: number) {
        checkFinite('moveTo', [x, y]);
        recordVertex(x, y);
      },
      lineTo(x: number, y: number) {
        checkFinite('lineTo', [x, y]);
        recordVertex(x, y);
      },
      fill() {
        ops.push({
          op: 'fill',
          fillStyle,
          strokeStyle,
          globalAlpha,
          lineWidth,
          font,
          pathBounds: commitPathBounds(),
        });
      },
      stroke() {
        ops.push({
          op: 'stroke',
          fillStyle,
          strokeStyle,
          globalAlpha,
          lineWidth,
          font,
          pathBounds: commitPathBounds(),
        });
      },
      fillRect(x: number, y: number, w: number, h: number) {
        checkFinite('fillRect', [x, y, w, h]);
        ops.push({
          op: 'fillRect',
          fillStyle,
          strokeStyle,
          globalAlpha,
          lineWidth,
          font,
          rect: { x, y, w, h },
        });
      },
      fillText(text: string, x: number, y: number, maxWidth?: number) {
        checkFinite('fillText', maxWidth !== undefined ? [x, y, maxWidth] : [x, y]);
        ops.push({ op: 'fillText', fillStyle, strokeStyle, globalAlpha, lineWidth, font, text });
      },
      strokeText(text: string, x: number, y: number, maxWidth?: number) {
        checkFinite('strokeText', maxWidth !== undefined ? [x, y, maxWidth] : [x, y]);
        ops.push({ op: 'strokeText', fillStyle, strokeStyle, globalAlpha, lineWidth, font, text });
      },
      measureText(text: string) {
        return { width: text.length * 14 };
      },
      createLinearGradient(x0: number, y0: number, x1: number, y1: number) {
        checkFinite('createLinearGradient', [x0, y0, x1, y1]);
        return grad;
      },
    };

    return {
      ctx: raw as unknown as CanvasRenderingContext2D,
      ops,
      nonFinite,
      domainErrors,
      shadowBlurs,
      getSaveDepth: () => saveDepth,
      getMinSaveDepth: () => minSaveDepth,
      getOverallBounds: () => ({
        minX: overallMinX,
        maxX: overallMaxX,
        minY: overallMinY,
        maxY: overallMaxY,
      }),
    };
  }

  it('produces 5/5 pairwise-distinct Boss drawArriveBanner floor-crest inlays & divider accents across 1F–5F on desktop 1280x720 and mobile 360x640 while preserving crimson-gold Boss authority', () => {
    const floors: readonly BattleEntranceFloor[] = [1, 2, 3, 4, 5];
    const desktopSigs = new Map<BattleEntranceFloor, string>();
    const mobileSigs = new Map<BattleEntranceFloor, string>();
    const mobileNoSubSigs = new Map<BattleEntranceFloor, string>();
    const compactNoSubStudlessSigs = new Map<BattleEntranceFloor, string>();

    const bossInnerHairline = withAlpha(PALETTE.amberBright, 0.78);
    const bossDividerStroke = withAlpha(PALETTE.dangerCoral, 0.55);

    for (const floor of floors) {
      const theme = getBattleEntranceFloorTheme(floor);

      // 1. Desktop 1280x720 Boss arrive banner (settled scale = 1.0, elapsed = 1100ms)
      const deskDir = new BattleEntranceDirector();
      deskDir.start(
        makeStartOptions({
          isBoss: true,
          floor,
          enemyName: '镇守尊灵',
          seed: 20261214,
        }),
      );
      deskDir.update(1.1);
      expect(deskDir.getSnapshot().phase).toBe('arrive');
      expect(deskDir.getSnapshot().bannerAlpha).toBeCloseTo(1, 3);

      const deskRec = createGeomRecorder();
      deskDir.drawOverlay(deskRec.ctx, VIEWPORT.width, VIEWPORT.height);
      expect(deskRec.getSaveDepth()).toBe(0);
      expect(deskRec.getMinSaveDepth()).toBe(0);
      expect(deskRec.nonFinite).toEqual([]);
      expect(deskRec.domainErrors).toEqual([]);
      expect(deskRec.shadowBlurs).toEqual([]);

      // Unmistakable crimson-gold Boss authority preserved:
      expect(
        deskRec.ops.some((o) => o.op === 'stroke' && o.strokeStyle === PALETTE.dangerCoral),
        `F${floor} desktop Boss keeps crimson outer rim`,
      ).toBe(true);
      expect(
        deskRec.ops.some((o) => o.op === 'stroke' && o.strokeStyle === PALETTE.amberBright),
        `F${floor} desktop Boss keeps gilded flanking rim`,
      ).toBe(true);
      expect(
        deskRec.ops.some((o) => o.op === 'stroke' && o.strokeStyle === bossInnerHairline),
        `F${floor} desktop Boss keeps BANNER_INNER_HAIRLINE_BOSS`,
      ).toBe(true);
      expect(
        deskRec.ops.some((o) => o.op === 'stroke' && o.strokeStyle === bossDividerStroke),
        `F${floor} desktop Boss keeps BANNER_DIVIDER_BOSS`,
      ).toBe(true);
      expect(
        deskRec.ops.some((o) => o.op === 'fillText' && o.fillStyle === PALETTE.amberBright),
        `F${floor} desktop Boss keeps gilded title`,
      ).toBe(true);

      // Carved inner floor-crest inlays inside BOTH left & right studs (r = 2.6) + centered divider micro-diamond:
      const crestFills = deskRec.ops.filter(
        (o) => o.op === 'fill' && o.fillStyle === theme.bannerSecondaryRim,
      );
      expect(
        crestFills.length,
        `F${floor} desktop Boss must paint 2 stud inlays + 1 divider micro-diamond in ${theme.bannerSecondaryRim}`,
      ).toBeGreaterThanOrEqual(3);
      // Verify both left & right stud inlays have compact r=2.6 (width & height ~ 5.2px) and symmetric X offsets
      const studInlays = crestFills.filter(
        (o) => o.pathBounds !== undefined && Math.abs((o.pathBounds.minX + o.pathBounds.maxX) * 0.5 - 640) > 60,
      );
      expect(studInlays.length, `F${floor} desktop Boss left+right stud inlays`).toBe(2);
      for (const inlay of studInlays) {
        const b = inlay.pathBounds!;
        expect(b.maxX - b.minX).toBeCloseTo(5.2, 2);
        expect(b.maxY - b.minY).toBeCloseTo(5.2, 2);
      }

      // Centered divider flanking ticks stroked in floorTheme.bannerDividerStroke:
      expect(
        deskRec.ops.some((o) => o.op === 'stroke' && o.strokeStyle === theme.bannerDividerStroke),
        `F${floor} desktop Boss paints floor divider flanking ticks in ${theme.bannerDividerStroke}`,
      ).toBe(true);

      const deskBounds = deskRec.getOverallBounds();
      expect(deskBounds.minX).toBeGreaterThanOrEqual(VIEWPORT.safePadding);
      expect(deskBounds.maxX).toBeLessThanOrEqual(VIEWPORT.width - VIEWPORT.safePadding);
      expect(deskBounds.minY).toBeGreaterThanOrEqual(VIEWPORT.safePadding);
      expect(deskBounds.maxY).toBeLessThanOrEqual(VIEWPORT.height - VIEWPORT.safePadding);

      for (const op of deskRec.ops) {
        expect(isPureBlackOrWhite(op.fillStyle)).toBe(false);
        expect(isPureBlackOrWhite(op.strokeStyle)).toBe(false);
      }

      desktopSigs.set(
        floor,
        deskRec.ops.map((o) => `${o.op}:${String(o.strokeStyle)}|${String(o.fillStyle)}`).join(';'),
      );

      // 2. Mobile 360x640 Boss arrive banner (both peak arrival scale ~1.18 and settled scale = 1.0)
      for (const [label, advanceSec] of [
        ['peak', 0.9],
        ['settled', 1.1],
      ] as const) {
        const mobDir = new BattleEntranceDirector();
        mobDir.start(
          makeStartOptions({
            isBoss: true,
            floor,
            enemyName: '镇守尊灵',
            seed: 20261214,
          }),
        );
        mobDir.update(advanceSec);
        expect(mobDir.getSnapshot().phase).toBe('arrive');

        const mobRec = createGeomRecorder();
        mobDir.drawOverlay(mobRec.ctx, 360, 640);
        expect(mobRec.getSaveDepth()).toBe(0);
        expect(mobRec.nonFinite).toEqual([]);
        expect(mobRec.domainErrors).toEqual([]);
        expect(mobRec.shadowBlurs).toEqual([]);

        // Mobile bounds stay cleanly inside 360x640 without overflow
        const mobBounds = mobRec.getOverallBounds();
        expect(mobBounds.minX, `F${floor} mobile ${label} minX`).toBeGreaterThanOrEqual(0);
        expect(mobBounds.maxX, `F${floor} mobile ${label} maxX`).toBeLessThanOrEqual(360);
        expect(mobBounds.minY, `F${floor} mobile ${label} minY`).toBeGreaterThanOrEqual(0);
        expect(mobBounds.maxY, `F${floor} mobile ${label} maxY`).toBeLessThanOrEqual(640);

        if (label === 'settled') {
          expect(mobBounds.minX).toBeGreaterThanOrEqual(VIEWPORT.safePadding);
          expect(mobBounds.maxX).toBeLessThanOrEqual(360 - VIEWPORT.safePadding);
          expect(
            mobRec.ops.some((o) => o.op === 'stroke' && o.strokeStyle === PALETTE.dangerCoral),
          ).toBe(true);
          expect(
            mobRec.ops.some((o) => o.op === 'fillText' && o.fillStyle === PALETTE.amberBright),
          ).toBe(true);
          expect(
            mobRec.ops.some((o) => o.op === 'fill' && o.fillStyle === theme.bannerSecondaryRim),
            `F${floor} mobile Boss renders divider floor-crest micro-diamond`,
          ).toBe(true);
          expect(
            mobRec.ops.some((o) => o.op === 'stroke' && o.strokeStyle === theme.bannerDividerStroke),
            `F${floor} mobile Boss renders divider floor flanking ticks`,
          ).toBe(true);
          mobileSigs.set(
            floor,
            mobRec.ops.map((o) => `${o.op}:${String(o.strokeStyle)}|${String(o.fillStyle)}`).join(';'),
          );
        }
      }

      // 3. Mobile 360x640 Boss arrive banner WITHOUT subtitle (enemyName: '')
      const mobNoSubDir = new BattleEntranceDirector();
      mobNoSubDir.start(
        makeStartOptions({
          isBoss: true,
          floor,
          enemyName: '',
          seed: 20261214,
        }),
      );
      mobNoSubDir.update(1.1);
      const mobNoSubRec = createGeomRecorder();
      mobNoSubDir.drawOverlay(mobNoSubRec.ctx, 360, 640);
      expect(mobNoSubRec.getSaveDepth()).toBe(0);
      expect(mobNoSubRec.nonFinite).toEqual([]);
      // Must paint both flanking stud inlays AND the centered top-rail floor-crest micro-diamond (>= 3 fills) + flanking ticks stroke
      const mobNoSubCrestFills = mobNoSubRec.ops.filter(
        (o) => o.op === 'fill' && o.fillStyle === theme.bannerSecondaryRim,
      );
      expect(
        mobNoSubCrestFills.length,
        `F${floor} mobile no-subtitle Boss must paint 2 stud inlays + top-rail floor-crest inlay`,
      ).toBeGreaterThanOrEqual(3);
      expect(
        mobNoSubRec.ops.some((o) => o.op === 'stroke' && o.strokeStyle === theme.bannerDividerStroke),
        `F${floor} mobile no-subtitle Boss paints top-rail flanking ticks in ${theme.bannerDividerStroke}`,
      ).toBe(true);
      // Verify top-rail backing diamond cleanly clears inner edge of the 2.4px crimson outer border (cy - 27.8)
      const tabletOuterRim = mobNoSubRec.ops.find(
        (o) =>
          o.op === 'stroke' &&
          o.strokeStyle === PALETTE.dangerCoral &&
          o.lineWidth === 2.4 &&
          o.pathBounds !== undefined &&
          o.pathBounds.maxX - o.pathBounds.minX >= 200 &&
          o.pathBounds.maxY - o.pathBounds.minY >= 50,
      );
      expect(tabletOuterRim?.pathBounds).toBeDefined();
      const innerHairline = mobNoSubRec.ops.find(
        (o) =>
          o.op === 'stroke' &&
          o.strokeStyle === bossInnerHairline &&
          o.pathBounds !== undefined,
      );
      expect(innerHairline?.pathBounds).toBeDefined();
      const topRailBacking = mobNoSubRec.ops.find(
        (o) =>
          o.op === 'fill' &&
          o.fillStyle === PALETTE.inkDeep &&
          o.pathBounds !== undefined &&
          Math.abs((o.pathBounds.minX + o.pathBounds.maxX) * 0.5 - 180) < 1,
      );
      expect(topRailBacking?.pathBounds).toBeDefined();
      const topRailTicks = mobNoSubRec.ops.find(
        (o) =>
          o.op === 'stroke' &&
          o.strokeStyle === theme.bannerDividerStroke &&
          o.pathBounds !== undefined,
      );
      expect(topRailTicks?.pathBounds).toBeDefined();
      const topRailInlay = mobNoSubCrestFills.find(
        (o) =>
          o.pathBounds !== undefined &&
          Math.abs((o.pathBounds.minX + o.pathBounds.maxX) * 0.5 - 180) < 1,
      );
      expect(topRailInlay?.pathBounds).toBeDefined();
      expect(topRailBacking!.pathBounds!.minY).toBeGreaterThan(
        tabletOuterRim!.pathBounds!.minY + 1.2 + 0.5,
      );

      // [F3]/[F6] Explicit vertical clearance between subtitle-less top-rail crest + flanking ticks
      // and BOTH BANNER_INNER_HAIRLINE_BOSS (-halfH + 4 + 0.55) AND Boss title outline upper bound (-14.1)
      const tabletCy =
        (tabletOuterRim!.pathBounds!.minY + tabletOuterRim!.pathBounds!.maxY) * 0.5;
      const tabletHalfH =
        (tabletOuterRim!.pathBounds!.maxY - tabletOuterRim!.pathBounds!.minY) * 0.5;
      expect(tabletHalfH).toBeCloseTo(29, 3);
      const innerHairlineLowerLocalY = -tabletHalfH + 4 + innerHairline!.lineWidth * 0.5;
      const bossTitleUpperLocalY = -14.1;
      expect(
        topRailBacking!.pathBounds!.minY - tabletCy,
        `F${floor} top-rail backing clears BANNER_INNER_HAIRLINE_BOSS by > 1.0px`,
      ).toBeGreaterThan(innerHairlineLowerLocalY + 1.0);
      expect(
        topRailInlay!.pathBounds!.minY - tabletCy,
        `F${floor} top-rail inlay clears BANNER_INNER_HAIRLINE_BOSS by > 1.0px`,
      ).toBeGreaterThan(innerHairlineLowerLocalY + 1.0);
      expect(
        topRailTicks!.pathBounds!.minY - topRailTicks!.lineWidth * 0.5 - tabletCy,
        `F${floor} top-rail flanking ticks clear BANNER_INNER_HAIRLINE_BOSS by > 1.0px`,
      ).toBeGreaterThan(innerHairlineLowerLocalY + 1.0);
      expect(
        topRailBacking!.pathBounds!.maxY - tabletCy,
        `F${floor} top-rail backing clears Boss title upper bound (-14.1) by > 1.0px`,
      ).toBeLessThan(bossTitleUpperLocalY - 1.0);
      expect(
        topRailInlay!.pathBounds!.maxY - tabletCy,
        `F${floor} top-rail inlay clears Boss title upper bound (-14.1) by > 1.0px`,
      ).toBeLessThan(bossTitleUpperLocalY - 1.0);
      expect(
        topRailTicks!.pathBounds!.maxY + topRailTicks!.lineWidth * 0.5 - tabletCy,
        `F${floor} top-rail flanking ticks clear Boss title upper bound (-14.1) by > 1.0px`,
      ).toBeLessThan(bossTitleUpperLocalY - 1.0);
      const noSubBounds = mobNoSubRec.getOverallBounds();
      expect(noSubBounds.minX).toBeGreaterThanOrEqual(VIEWPORT.safePadding);
      expect(noSubBounds.maxX).toBeLessThanOrEqual(360 - VIEWPORT.safePadding);
      mobileNoSubSigs.set(
        floor,
        mobNoSubRec.ops
          .map((o) => `${o.op}:${String(o.strokeStyle)}|${String(o.fillStyle)}`)
          .join(';'),
      );

      // 4. Compact 320x640 Boss arrive banner WITHOUT subtitle while flankLen <= 8 (studs strictly suppressed):
      //    proves all 5 floors remain pairwise distinct via the top-rail floor crest alone!
      const compactNoSubDir = new BattleEntranceDirector();
      compactNoSubDir.start(
        makeStartOptions({
          isBoss: true,
          floor,
          enemyName: '',
          seed: 20261214,
        }),
      );
      compactNoSubDir.update(0.9); // peak arrival scale ~1.12 -> availFlank <= 0 -> flankLen <= 8
      const compactNoSubRec = createGeomRecorder();
      compactNoSubDir.drawOverlay(compactNoSubRec.ctx, 320, 640);
      expect(compactNoSubRec.getSaveDepth()).toBe(0);
      expect(compactNoSubRec.nonFinite).toEqual([]);
      expect(
        compactNoSubRec.ops.some((o) => o.op === 'stroke' && o.strokeStyle === PALETTE.amberBright),
        `F${floor} compact 320x640 suppresses flanking lines & studs when flankLen <= 8`,
      ).toBe(false);
      expect(
        compactNoSubRec.ops.filter((o) => o.op === 'fill' && o.fillStyle === theme.bannerSecondaryRim)
          .length,
        `F${floor} compact 320x640 no-subtitle Boss paints centered top-rail floor crest alone`,
      ).toBe(1);
      expect(
        compactNoSubRec.ops.some(
          (o) => o.op === 'stroke' && o.strokeStyle === theme.bannerDividerStroke,
        ),
        `F${floor} compact 320x640 no-subtitle Boss paints top-rail flanking ticks`,
      ).toBe(true);
      const compactOuterRim = compactNoSubRec.ops.find(
        (o) =>
          o.op === 'stroke' &&
          o.strokeStyle === PALETTE.dangerCoral &&
          o.lineWidth === 2.4 &&
          o.pathBounds !== undefined &&
          o.pathBounds.maxY - o.pathBounds.minY >= 50,
      );
      const compactBacking = compactNoSubRec.ops.find(
        (o) =>
          o.op === 'fill' &&
          o.fillStyle === PALETTE.inkDeep &&
          o.pathBounds !== undefined &&
          Math.abs((o.pathBounds.minX + o.pathBounds.maxX) * 0.5 - 160) < 1,
      );
      const compactTicks = compactNoSubRec.ops.find(
        (o) =>
          o.op === 'stroke' &&
          o.strokeStyle === theme.bannerDividerStroke &&
          o.pathBounds !== undefined,
      );
      expect(compactOuterRim?.pathBounds).toBeDefined();
      expect(compactBacking?.pathBounds).toBeDefined();
      expect(compactTicks?.pathBounds).toBeDefined();
      const compactCy =
        (compactOuterRim!.pathBounds!.minY + compactOuterRim!.pathBounds!.maxY) * 0.5;
      const compactScale =
        (compactOuterRim!.pathBounds!.maxY - compactOuterRim!.pathBounds!.minY) / 58;
      expect(
        (compactBacking!.pathBounds!.minY - compactCy) / compactScale,
        `F${floor} compact studless top-rail backing clears BANNER_INNER_HAIRLINE_BOSS`,
      ).toBeGreaterThan(-29 + 4 + 0.55 + 1.0);
      expect(
        (compactTicks!.pathBounds!.minY - compactCy) / compactScale - compactTicks!.lineWidth * 0.5,
        `F${floor} compact studless top-rail ticks clear BANNER_INNER_HAIRLINE_BOSS`,
      ).toBeGreaterThan(-29 + 4 + 0.55 + 1.0);
      expect(
        (compactBacking!.pathBounds!.maxY - compactCy) / compactScale,
        `F${floor} compact studless top-rail backing clears Boss title upper bound`,
      ).toBeLessThan(-14.1 - 1.0);
      expect(
        (compactTicks!.pathBounds!.maxY - compactCy) / compactScale + compactTicks!.lineWidth * 0.5,
        `F${floor} compact studless top-rail ticks clear Boss title upper bound`,
      ).toBeLessThan(-14.1 - 1.0);

      const compactBounds = compactNoSubRec.getOverallBounds();
      expect(compactBounds.minX).toBeGreaterThanOrEqual(0);
      expect(compactBounds.maxX).toBeLessThanOrEqual(320);
      compactNoSubStudlessSigs.set(
        floor,
        compactNoSubRec.ops
          .map((o) => `${o.op}:${String(o.strokeStyle)}|${String(o.fillStyle)}`)
          .join(';'),
      );
    }

    expect(new Set(desktopSigs.values()).size, '5/5 distinct desktop Boss arrive banners').toBe(5);
    expect(new Set(mobileSigs.values()).size, '5/5 distinct mobile Boss arrive banners').toBe(5);
    expect(
      new Set(mobileNoSubSigs.values()).size,
      '5/5 distinct mobile no-subtitle Boss arrive banners',
    ).toBe(5);
    expect(
      new Set(compactNoSubStudlessSigs.values()).size,
      '5/5 distinct compact 320x640 studless no-subtitle Boss arrive banners',
    ).toBe(5);
  });

  it('produces 5/5 pairwise-distinct Boss curtain wipe palettes (bandRim1, seamSecondaryHex, and floor-themed motes) across 1F–5F while keeping crimson-gold Boss streaks and seamLeakPx === 0 at wp === 0.5', () => {
    const floors: readonly BattleEntranceFloor[] = [1, 2, 3, 4, 5];
    const sweepSigs = new Map<BattleEntranceFloor, string>();
    const seamSigs = new Map<BattleEntranceFloor, string>();
    const moteOnlySigs = new Map<BattleEntranceFloor, string>();

    const bossCrimsonRim = withAlpha(PALETTE.dangerCoral, 0.76);
    const bossGildedRim = withAlpha(PALETTE.amberPrimary, 0.72);

    for (const floor of floors) {
      const theme = getBattleEntranceFloorTheme(floor);
      const dir = new BattleEntranceDirector();
      dir.start(
        makeStartOptions({
          isBoss: true,
          floor,
          enemyName: '镇守尊灵',
          seed: 20261214,
        }),
      );

      // Mid-sweep (elapsed = 450ms -> wp ~ 0.204, all 7 bands actively sweeping with rim glints)
      dir.update(0.45);
      expect(dir.getSnapshot().phase).toBe('wipe');
      const sweepRec = createGeomRecorder();
      dir.drawOverlay(sweepRec.ctx, VIEWPORT.width, VIEWPORT.height);
      expect(sweepRec.getSaveDepth()).toBe(0);
      expect(sweepRec.nonFinite).toEqual([]);
      expect(sweepRec.domainErrors).toEqual([]);
      expect(sweepRec.shadowBlurs).toEqual([]);

      // Boss crimson + gilded primary brush rims preserved, alongside floor bandRimSecondary:
      expect(
        sweepRec.ops.some((o) => o.op === 'stroke' && o.strokeStyle === bossCrimsonRim),
        `F${floor} Boss keeps BOSS_BAND_RIM_CRIMSON`,
      ).toBe(true);
      expect(
        sweepRec.ops.some((o) => o.op === 'stroke' && o.strokeStyle === bossGildedRim),
        `F${floor} Boss keeps gilded primary band rim`,
      ).toBe(true);
      expect(
        sweepRec.ops.some((o) => o.op === 'stroke' && o.strokeStyle === theme.bandRimSecondary),
        `F${floor} Boss paints floor bandRimSecondary`,
      ).toBe(true);

      sweepSigs.set(
        floor,
        sweepRec.ops.map((o) => `${o.op}:${String(o.strokeStyle)}|${String(o.fillStyle)}`).join(';'),
      );

      // Peak seam (elapsed = 610ms -> wp === 0.5) on desktop 1280x720 AND mobile 360x640
      dir.update(0.16);
      expect(dir.getSnapshot().wipeProgress).toBeCloseTo(0.5, 4);

      for (const [vpW, vpH] of [
        [VIEWPORT.width, VIEWPORT.height],
        [360, 640],
      ] as const) {
        const seamRec = createGeomRecorder();
        dir.drawOverlay(seamRec.ctx, vpW, vpH);
        expect(seamRec.getSaveDepth()).toBe(0);
        expect(seamRec.nonFinite).toEqual([]);
        expect(seamRec.domainErrors).toEqual([]);

        // seamLeakPx === 0 guarantee at wp === 0.5:
        const fullOpaqueSeam = seamRec.ops.some(
          (o) =>
            o.op === 'fillRect' &&
            o.fillStyle === PALETTE.bgAbyss &&
            o.globalAlpha === 1 &&
            o.rect !== undefined &&
            o.rect.x <= 0 &&
            o.rect.y <= 0 &&
            o.rect.w >= vpW &&
            o.rect.h >= vpH,
        );
        expect(fullOpaqueSeam, `F${floor} Boss ${vpW}x${vpH} seamLeakPx === 0 at wp=0.5`).toBe(true);

        if (vpW === VIEWPORT.width) {
          // Crimson Boss primary seam + floor secondary seam:
          expect(
            seamRec.ops.some((o) => o.op === 'stroke' && o.strokeStyle === PALETTE.dangerCoral),
          ).toBe(true);
          expect(
            seamRec.ops.some((o) => o.op === 'stroke' && o.strokeStyle === theme.seamSecondaryHex),
          ).toBe(true);

          // Motes: keep gilded amberBright + fiery elFire Boss motes AND emit floor-themed mineral motes (solid hex + globalAlpha):
          const moteFills = seamRec.ops.filter((o) => o.op === 'fill' && o.globalAlpha < 0.999);
          expect(moteFills.length).toBeGreaterThanOrEqual(15);
          for (const mf of moteFills) {
            expect(String(mf.fillStyle)).toMatch(/^#[0-9A-Fa-f]{6}$/);
            expect(isPureBlackOrWhite(mf.fillStyle)).toBe(false);
          }
          expect(
            moteFills.some((m) => m.fillStyle === PALETTE.amberBright),
            `F${floor} Boss keeps gilded amberBright motes`,
          ).toBe(true);
          expect(
            moteFills.some((m) => m.fillStyle === PALETTE.elFire),
            `F${floor} Boss keeps fiery elFire motes`,
          ).toBe(true);
          expect(
            moteFills.some((m) => m.fillStyle === theme.seamSecondaryHex),
            `F${floor} Boss emits floor-themed mineral motes (${theme.seamSecondaryHex})`,
          ).toBe(true);

          seamSigs.set(
            floor,
            seamRec.ops
              .map((o) => `${o.op}:${String(o.strokeStyle)}|${String(o.fillStyle)}`)
              .join(';'),
          );
          moteOnlySigs.set(
            floor,
            moteFills.map((m) => String(m.fillStyle)).join(','),
          );
        }
      }
    }

    expect(new Set(sweepSigs.values()).size, '5/5 distinct Boss mid-sweep curtain palettes').toBe(5);
    expect(new Set(seamSigs.values()).size, '5/5 distinct Boss peak-seam curtain palettes').toBe(5);
    expect(new Set(moteOnlySigs.values()).size, '5/5 distinct Boss swirling-mote palettes').toBe(5);
  });

  it('preserves 100% bit-exact legacy behavior for isBoss: true with floor: undefined (no floor-crest stud inlays, no divider crest, legacy ash motes)', () => {
    const runLegacyBoss = (): {
      readonly alertOps: readonly RecordedStyleOp[];
      readonly sweepOps: readonly RecordedStyleOp[];
      readonly seamOps: readonly RecordedStyleOp[];
      readonly bannerOps: readonly RecordedStyleOp[];
    } => {
      const dir = new BattleEntranceDirector();
      dir.start(
        makeStartOptions({
          isBoss: true,
          floor: undefined,
          enemyName: '镇碑兽尊',
          seed: 424242,
        }),
      );
      expect(dir.getFloor()).toBeNull();

      dir.update(0.14);
      const alertRec = createTestRecorder();
      dir.drawExploreAlert(alertRec.ctx, 640, 360, 48, VIEWPORT.width, VIEWPORT.height);

      dir.update(0.37); // elapsed = 510ms
      const sweepRec = createTestRecorder();
      dir.drawOverlay(sweepRec.ctx, VIEWPORT.width, VIEWPORT.height);

      dir.update(0.1); // elapsed = 610ms -> wp = 0.5
      const seamRec = createTestRecorder();
      dir.drawOverlay(seamRec.ctx, VIEWPORT.width, VIEWPORT.height);

      dir.update(0.49); // elapsed = 1100ms -> arrive
      const bannerRec = createTestRecorder();
      dir.drawOverlay(bannerRec.ctx, VIEWPORT.width, VIEWPORT.height);

      return {
        alertOps: alertRec.ops,
        sweepOps: sweepRec.ops,
        seamOps: seamRec.ops,
        bannerOps: bannerRec.ops,
      };
    };

    const serializeOps = (ops: readonly RecordedStyleOp[]): string[] =>
      ops.map(
        (o) =>
          `${o.op}|${typeof o.fillStyle === 'string' ? o.fillStyle : '[grad]'}|${typeof o.strokeStyle === 'string' ? o.strokeStyle : '[grad]'}|${o.globalAlpha.toFixed(4)}|${o.lineWidth}|${o.font}|${o.text ?? ''}`,
      );

    const runA = runLegacyBoss();
    const runB = runLegacyBoss();
    expect(serializeOps(runA.alertOps)).toEqual(serializeOps(runB.alertOps));
    expect(serializeOps(runA.sweepOps)).toEqual(serializeOps(runB.sweepOps));
    expect(serializeOps(runA.seamOps)).toEqual(serializeOps(runB.seamOps));
    expect(serializeOps(runA.bannerOps)).toEqual(serializeOps(runB.bannerOps));

    // Legacy Boss banner has exact 4 fills: left stud (inkDeep), right stud (inkDeep), shadow, tablet body (gradient)
    // and ZERO floor-crest inlay fills in any floor's bannerSecondaryRim!
    const legacyBannerFills = runA.bannerOps.filter((o) => o.op === 'fill');
    expect(legacyBannerFills).toHaveLength(4);
    for (const f of [1, 2, 3, 4, 5] as const) {
      const theme = getBattleEntranceFloorTheme(f);
      expect(
        legacyBannerFills.some((o) => o.fillStyle === theme.bannerSecondaryRim),
        `legacy Boss banner must not inject F${f} crest fill`,
      ).toBe(false);
    }

    // Legacy Boss banner has exact 7 strokes (primary flank, secondary flank, left stud rim, right stud rim, outer tablet rim, inner hairline, single Boss divider)
    const legacyBannerStrokes = runA.bannerOps.filter((o) => o.op === 'stroke');
    expect(legacyBannerStrokes).toHaveLength(7);
    expect(legacyBannerStrokes[6]!.strokeStyle).toBe(withAlpha(PALETTE.dangerCoral, 0.55));

    // Legacy Boss curtain wipe keeps PALETTE.textMuted ash motes (not overridden by floor seamSecondaryHex)
    const legacyMoteFills = runA.seamOps.filter((o) => o.op === 'fill' && o.globalAlpha < 0.999);
    expect(legacyMoteFills.some((o) => o.fillStyle === PALETTE.textMuted)).toBe(true);
    expect(legacyMoteFills.some((o) => o.fillStyle === PALETTE.jadeMid)).toBe(false);
  });

  it('maintains zero Map.set/delete & zero toFixed churn across 300+ frames of 1F–5F Boss entrances and stays safe under hostile globalAlpha mocks on desktop & mobile', async () => {
    vi.resetModules();
    const freshMod = await import('../src/render/battleEntrance');
    const FreshDirector = freshMod.BattleEntranceDirector;

    const rec = createTestRecorder();
    const warmDir = new FreshDirector();
    // prewarm() alone must warm BOTH halfH=42 (subtitled) and halfH=29 (subtitle-less) gradients
    warmDir.prewarm(rec.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(rec.getLinearGradientCalls()).toBe(2);

    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    const mapDeleteSpy = vi.spyOn(Map.prototype, 'delete');
    const toFixedSpy = vi.spyOn(Number.prototype, 'toFixed');

    try {
      let totalFrames = 0;
      const dir = new FreshDirector();
      const floors: ReadonlyArray<BattleEntranceFloor | undefined> = [1, 2, 3, 4, 5, undefined];
      for (const floor of floors) {
        for (const enemyName of [`镇守-${floor ?? 'legacy'}`, '']) {
          dir.start(
            makeStartOptions({
              isBoss: true,
              floor,
              enemyName,
              seed: 90000 + (floor ?? 0) + (enemyName.length === 0 ? 100 : 0),
            }),
          );
          for (let frame = 0; frame < 70 && dir.isActive(); frame += 1) {
            dir.update(0.025);
            const vpW = frame % 2 === 0 ? VIEWPORT.width : 360;
            const vpH = frame % 2 === 0 ? VIEWPORT.height : 640;
            dir.drawExploreAlert(rec.ctx, vpW * 0.5, vpH * 0.5, 48, vpW, vpH);
            dir.drawOverlay(rec.ctx, vpW, vpH);
            totalFrames += 1;
          }
        }
      }

      expect(totalFrames).toBeGreaterThanOrEqual(300);
      expect(rec.getLinearGradientCalls()).toBe(2);
      expect(mapSetSpy).not.toHaveBeenCalled();
      expect(mapDeleteSpy).not.toHaveBeenCalled();
      expect(toFixedSpy).not.toHaveBeenCalled();
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.getMinSaveDepth()).toBe(0);
      expect(rec.nonFinite).toEqual([]);
      expect(rec.domainErrors).toEqual([]);
      expect(rec.shadowBlurs).toEqual([]);
    } finally {
      mapSetSpy.mockRestore();
      mapDeleteSpy.mockRestore();
      toFixedSpy.mockRestore();
    }

    // Hostile globalAlpha getter/setter safety across 1F–5F Boss wipe + arrive banner on 1280x720 & 360x640
    for (const floor of [1, 2, 3, 4, 5] as const) {
      for (const [vpW, vpH] of [
        [VIEWPORT.width, VIEWPORT.height],
        [360, 640],
      ] as const) {
        for (const mode of ['getter-only', 'throw-get-and-set'] as const) {
          const hostileRec = createTestRecorder();
          delete (hostileRec.ctx as unknown as Record<string, unknown>).globalAlpha;
          if (mode === 'getter-only') {
            Object.defineProperty(hostileRec.ctx, 'globalAlpha', {
              get: () => 0.85,
              configurable: true,
            });
          } else {
            Object.defineProperty(hostileRec.ctx, 'globalAlpha', {
              get() {
                throw new Error('hostile getter');
              },
              set() {
                throw new Error('hostile setter');
              },
              configurable: true,
            });
          }

          const dir = new BattleEntranceDirector();
          dir.start(
            makeStartOptions({
              isBoss: true,
              floor,
              enemyName: '镇守尊灵',
              seed: 20261214,
            }),
          );
          dir.update(0.61); // Boss wipe peak
          expect(() => dir.drawOverlay(hostileRec.ctx, vpW, vpH)).not.toThrow();
          dir.update(0.49); // Boss arrive banner
          expect(() => dir.drawOverlay(hostileRec.ctx, vpW, vpH)).not.toThrow();

          expect(hostileRec.getSaveDepth()).toBe(0);
          expect(hostileRec.getMinSaveDepth()).toBe(0);
          expect(hostileRec.ops.length).toBeGreaterThan(20);
          expect(hostileRec.nonFinite).toEqual([]);
          expect(hostileRec.domainErrors).toEqual([]);
        }
      }
    }
  });
});

describe('Audit 1aa2dcae [F7] (P2) — Partial/Empty Canvas2D Stub & Extreme Dimension Boundary Guards', () => {
  it('cleanly no-ops on {} and partial Canvas2D stubs omitting required draw primitives across prewarm(), drawExploreAlert(), and drawOverlay()', () => {
    const requiredPrimitives = [
      'save',
      'restore',
      'translate',
      'scale',
      'rotate',
      'beginPath',
      'closePath',
      'moveTo',
      'lineTo',
      'fill',
      'stroke',
      'fillRect',
      'fillText',
      'strokeText',
    ] as const;

    const emptyStub = {} as unknown as CanvasRenderingContext2D;
    const prewarmDir = new BattleEntranceDirector();
    prewarmDir.start(makeStartOptions({ isBoss: true, floor: 4, enemyName: '镇碑兽尊' }));
    expect(() => prewarmDir.prewarm(emptyStub, VIEWPORT.width, VIEWPORT.height)).not.toThrow();
    expect(prewarmDir.isActive()).toBe(true);
    expect(prewarmDir.getFloor()).toBe(4);

    // Alert phase on {} stub
    prewarmDir.update(0.1);
    expect(prewarmDir.getSnapshot().phase).toBe('alert');
    expect(() =>
      prewarmDir.drawExploreAlert(emptyStub, 640, 360, 48, VIEWPORT.width, VIEWPORT.height),
    ).not.toThrow();

    // Wipe phase on {} stub
    prewarmDir.update(0.45);
    expect(prewarmDir.getSnapshot().phase).toBe('wipe');
    expect(() =>
      prewarmDir.drawOverlay(emptyStub, VIEWPORT.width, VIEWPORT.height),
    ).not.toThrow();

    // Arrive phase on {} stub
    prewarmDir.update(0.55);
    expect(prewarmDir.getSnapshot().phase).toBe('arrive');
    expect(() =>
      prewarmDir.drawOverlay(emptyStub, VIEWPORT.width, VIEWPORT.height),
    ).not.toThrow();

    // Omitting ANY single required primitive must cleanly no-op with 0 save() calls
    for (const omitted of requiredPrimitives) {
      let saveCalls = 0;
      const partial: Record<string, unknown> = {
        save: () => {
          saveCalls += 1;
        },
        restore: () => {},
        translate: () => {},
        scale: () => {},
        rotate: () => {},
        beginPath: () => {},
        closePath: () => {},
        moveTo: () => {},
        lineTo: () => {},
        fill: () => {},
        stroke: () => {},
        fillRect: () => {},
        fillText: () => {},
        strokeText: () => {},
      };
      delete partial[omitted];
      const stubCtx = partial as unknown as CanvasRenderingContext2D;

      const d = new BattleEntranceDirector();
      expect(() => d.prewarm(stubCtx, VIEWPORT.width, VIEWPORT.height), `prewarm omit ${omitted}`).not.toThrow();

      d.start(makeStartOptions({ isBoss: true, floor: 3, enemyName: '镇守尊灵' }));
      d.update(0.1);
      expect(
        () => d.drawExploreAlert(stubCtx, 640, 360, 48, VIEWPORT.width, VIEWPORT.height),
        `alert omit ${omitted}`,
      ).not.toThrow();

      d.update(0.45);
      expect(d.getSnapshot().phase).toBe('wipe');
      expect(
        () => d.drawOverlay(stubCtx, VIEWPORT.width, VIEWPORT.height),
        `wipe omit ${omitted}`,
      ).not.toThrow();

      d.update(0.55);
      expect(d.getSnapshot().phase).toBe('arrive');
      expect(
        () => d.drawOverlay(stubCtx, VIEWPORT.width, VIEWPORT.height),
        `arrive omit ${omitted}`,
      ).not.toThrow();

      expect(saveCalls, `omit ${omitted} must never call ctx.save()`).toBe(0);
    }
  });

  it('cleanly no-ops without non-finite draw args or throwing when width or height overflows width*1.25 / height*1.25 (e.g., Number.MAX_VALUE)', () => {
    const extremeDims: ReadonlyArray<readonly [number, number]> = [
      [Number.MAX_VALUE, 720],
      [1280, Number.MAX_VALUE],
      [Number.MAX_VALUE, Number.MAX_VALUE],
      [Number.MAX_VALUE * 0.9, 720],
    ];

    for (const [w, h] of extremeDims) {
      const rec = createTestRecorder();
      const dir = new BattleEntranceDirector();

      expect(() => dir.prewarm(rec.ctx, w, h), `prewarm(${w}, ${h})`).not.toThrow();

      // Normal ink-wash wipe mid-sweep (wp ~ 0.31) & peak seam (wp = 0.5)
      dir.start(makeStartOptions({ isBoss: false, floor: 4 }));
      dir.update(0.08);
      expect(dir.getSnapshot().phase).toBe('alert');
      expect(() => dir.drawExploreAlert(rec.ctx, 640, 360, 48, w, h)).not.toThrow();

      dir.update(0.23); // elapsed = 310ms -> wipe mid-sweep where span = width + maxTooth*2 + 8 would overflow
      expect(dir.getSnapshot().phase).toBe('wipe');
      expect(() => dir.drawOverlay(rec.ctx, w, h)).not.toThrow();

      dir.update(0.07); // elapsed = 380ms -> wp = 0.5
      expect(dir.getSnapshot().phase).toBe('wipe');
      expect(() => dir.drawOverlay(rec.ctx, w, h)).not.toThrow();

      dir.update(0.32); // elapsed = 700ms -> arrive
      expect(dir.getSnapshot().phase).toBe('arrive');
      expect(() => dir.drawOverlay(rec.ctx, w, h)).not.toThrow();

      // Reduced wipe
      const redDir = new BattleEntranceDirector();
      redDir.start(makeStartOptions({ reducedMotion: true, floor: 2 }));
      redDir.update(0.23);
      expect(redDir.getSnapshot().phase).toBe('wipe');
      expect(() => redDir.drawOverlay(rec.ctx, w, h)).not.toThrow();

      expect(rec.nonFinite, `(${w}, ${h}): zero non-finite draw args`).toEqual([]);
      expect(rec.domainErrors, `(${w}, ${h}): zero domain errors`).toEqual([]);
      expect(rec.ops, `(${w}, ${h}): cleanly no-ops`).toHaveLength(0);
      expect(rec.getSaveDepth(), `(${w}, ${h}): saveDepth === 0`).toBe(0);
    }
  });
});

describe('Audit d1c1deba [P2-3] — Throwing-Getter Safety for Optional ctx Properties (setLineDash, createLinearGradient, measureText)', () => {
  type ThrowingOptionalProp = 'setLineDash' | 'createLinearGradient' | 'measureText';

  function defineThrowingGetters(
    ctx: CanvasRenderingContext2D,
    props: readonly ThrowingOptionalProp[],
  ): Map<ThrowingOptionalProp, () => number> {
    const counts = new Map<ThrowingOptionalProp, () => number>();
    for (const prop of props) {
      let calls = 0;
      delete (ctx as unknown as Record<string, unknown>)[prop];
      Object.defineProperty(ctx, prop, {
        get() {
          calls += 1;
          throw new Error(`hostile ${prop} getter boom`);
        },
        configurable: true,
      });
      counts.set(prop, () => calls);
    }
    return counts;
  }

  const throwingGetterCases: ReadonlyArray<{
    readonly label: string;
    readonly props: readonly ThrowingOptionalProp[];
  }> = [
    { label: 'throwing setLineDash getter', props: ['setLineDash'] },
    { label: 'throwing createLinearGradient getter', props: ['createLinearGradient'] },
    { label: 'throwing measureText getter', props: ['measureText'] },
    {
      label: 'all 3 throwing getters combined (setLineDash + createLinearGradient + measureText)',
      props: ['setLineDash', 'createLinearGradient', 'measureText'],
    },
  ];

  it.each(throwingGetterCases)(
    'degrades cleanly with zero throw and saveDepth === 0 across prewarm(), drawExploreAlert(), and drawOverlay() (alert, wipe, arrive): $label',
    ({ label, props }) => {
      // 1. prewarm() on a fresh hostile ctx preserves prior director state and leaves saveDepth === 0
      const prewarmRec = createTestRecorder();
      const prewarmCounts = defineThrowingGetters(prewarmRec.ctx, props);
      const prewarmDir = new BattleEntranceDirector();
      prewarmDir.start(makeStartOptions({ isBoss: true, floor: 4, enemyName: '镇碑兽尊' }));
      expect(
        () => prewarmDir.prewarm(prewarmRec.ctx, VIEWPORT.width, VIEWPORT.height),
        `${label}: prewarm()`,
      ).not.toThrow();
      expect(prewarmDir.isActive(), `${label}: prewarm preserves active`).toBe(true);
      expect(prewarmDir.getFloor(), `${label}: prewarm preserves floor`).toBe(4);
      expect(prewarmRec.getSaveDepth(), `${label}: prewarm saveDepth`).toBe(0);
      expect(prewarmRec.getMinSaveDepth(), `${label}: prewarm minSaveDepth`).toBe(0);
      expect(prewarmRec.ops.length, `${label}: prewarm still paints`).toBeGreaterThan(0);
      expect(prewarmRec.nonFinite, `${label}: prewarm finite args`).toEqual([]);
      expect(prewarmRec.domainErrors, `${label}: prewarm domain bounds`).toEqual([]);
      for (const prop of props) {
        expect(prewarmCounts.get(prop)!(), `${label}: prewarm exercised ${prop} getter`).toBeGreaterThan(0);
      }

      // 2. Active boss entrance stepping through alert -> wipe -> arrive on a fresh hostile ctx
      const rec = createTestRecorder();
      const counts = defineThrowingGetters(rec.ctx, props);
      const dir = new BattleEntranceDirector();
      dir.start(makeStartOptions({ isBoss: true, floor: 5, enemyName: '镇碑兽尊' }));

      // Phase: 'alert' — both drawExploreAlert() and drawOverlay()
      dir.update(0.14);
      expect(dir.getSnapshot().phase).toBe('alert');
      expect(
        () => dir.drawExploreAlert(rec.ctx, 640, 360, 48, VIEWPORT.width, VIEWPORT.height),
        `${label}: drawExploreAlert (alert)`,
      ).not.toThrow();
      expect(rec.getSaveDepth(), `${label}: alert drawExploreAlert saveDepth`).toBe(0);
      expect(rec.getMinSaveDepth(), `${label}: alert drawExploreAlert minSaveDepth`).toBe(0);
      expect(rec.ops.length, `${label}: alert drawExploreAlert painted`).toBeGreaterThan(0);

      const opsBeforeAlertOverlay = rec.ops.length;
      expect(
        () => dir.drawOverlay(rec.ctx, VIEWPORT.width, VIEWPORT.height),
        `${label}: drawOverlay (alert)`,
      ).not.toThrow();
      expect(rec.ops.length, `${label}: alert drawOverlay is a clean no-op`).toBe(opsBeforeAlertOverlay);
      expect(rec.getSaveDepth(), `${label}: alert drawOverlay saveDepth`).toBe(0);
      expect(rec.getMinSaveDepth(), `${label}: alert drawOverlay minSaveDepth`).toBe(0);

      // Phase: 'wipe' — ink-wash wipe at peak seam (elapsed = 610ms -> wp = 0.5)
      dir.update(0.47);
      expect(dir.getSnapshot().phase).toBe('wipe');
      expect(dir.getSnapshot().wipeProgress).toBeCloseTo(0.5, 4);
      const opsBeforeWipe = rec.ops.length;
      expect(
        () => dir.drawOverlay(rec.ctx, VIEWPORT.width, VIEWPORT.height),
        `${label}: drawOverlay (wipe)`,
      ).not.toThrow();
      expect(rec.ops.length, `${label}: wipe drawOverlay painted`).toBeGreaterThan(opsBeforeWipe);
      expect(rec.getSaveDepth(), `${label}: wipe drawOverlay saveDepth`).toBe(0);
      expect(rec.getMinSaveDepth(), `${label}: wipe drawOverlay minSaveDepth`).toBe(0);

      // Phase: 'arrive' — subtitled Boss banner (elapsed = 1100ms)
      dir.update(0.49);
      expect(dir.getSnapshot().phase).toBe('arrive');
      expect(dir.getSnapshot().bannerAlpha).toBeGreaterThan(0.5);
      const opsBeforeArrive = rec.ops.length;
      expect(
        () => dir.drawOverlay(rec.ctx, VIEWPORT.width, VIEWPORT.height),
        `${label}: drawOverlay (arrive)`,
      ).not.toThrow();
      expect(rec.ops.length, `${label}: arrive drawOverlay painted`).toBeGreaterThan(opsBeforeArrive);
      expect(rec.getSaveDepth(), `${label}: arrive drawOverlay saveDepth`).toBe(0);
      expect(rec.getMinSaveDepth(), `${label}: arrive drawOverlay minSaveDepth`).toBe(0);

      const arriveOps = rec.ops.slice(opsBeforeArrive);
      if (props.includes('createLinearGradient')) {
        expect(
          arriveOps.some((o) => o.op === 'fill' && o.fillStyle === PALETTE.bgPanel),
          `${label}: arrive banner falls back to solid PALETTE.bgPanel`,
        ).toBe(true);
      }
      if (props.includes('measureText')) {
        expect(
          arriveOps.some((o) => o.op === 'fillText' && o.text === '镇碑兽尊'),
          `${label}: arrive banner still renders subtitle text via fallback width`,
        ).toBe(true);
      }
      for (const prop of props) {
        expect(counts.get(prop)!(), `${label}: lifecycle exercised ${prop} getter`).toBeGreaterThan(0);
      }
      expect(rec.nonFinite, `${label}: lifecycle finite args`).toEqual([]);
      expect(rec.domainErrors, `${label}: lifecycle domain bounds`).toEqual([]);

      // 3. Reduced-motion wipe + subtitle-less arrive on a fresh hostile ctx
      const redRec = createTestRecorder();
      defineThrowingGetters(redRec.ctx, props);
      const redDir = new BattleEntranceDirector();
      redDir.start(makeStartOptions({ isBoss: false, reducedMotion: true, floor: 2, enemyName: '' }));
      redDir.update(0.23); // reduced wipeMidMs = 230ms
      expect(redDir.getSnapshot().phase).toBe('wipe');
      expect(
        () => redDir.drawOverlay(redRec.ctx, VIEWPORT.width, VIEWPORT.height),
        `${label}: drawOverlay (reduced wipe)`,
      ).not.toThrow();
      redDir.update(0.2); // elapsed = 430ms -> reduced arrive
      expect(redDir.getSnapshot().phase).toBe('arrive');
      expect(
        () => redDir.drawOverlay(redRec.ctx, VIEWPORT.width, VIEWPORT.height),
        `${label}: drawOverlay (reduced arrive subtitle-less)`,
      ).not.toThrow();
      expect(redRec.getSaveDepth(), `${label}: reduced saveDepth`).toBe(0);
      expect(redRec.getMinSaveDepth(), `${label}: reduced minSaveDepth`).toBe(0);
      expect(redRec.nonFinite, `${label}: reduced finite args`).toEqual([]);
      expect(redRec.domainErrors, `${label}: reduced domain bounds`).toEqual([]);
    },
  );

  it('latches the banner gradient circuit breaker after 5 throwing createLinearGradient getter invocations without affecting healthy contexts', () => {
    const dir = new BattleEntranceDirector();
    dir.start(makeStartOptions({ isBoss: true, floor: 3, enemyName: '镇碑兽尊' }));
    dir.update(1.1);
    expect(dir.getSnapshot().phase).toBe('arrive');
    expect(dir.getSnapshot().bannerAlpha).toBeGreaterThan(0.5);

    const hostileRec = createTestRecorder();
    const counts = defineThrowingGetters(hostileRec.ctx, ['createLinearGradient']);
    const getGetterCalls = counts.get('createLinearGradient')!;

    for (let i = 0; i < 5; i += 1) {
      expect(() => dir.drawOverlay(hostileRec.ctx, VIEWPORT.width, VIEWPORT.height)).not.toThrow();
    }
    expect(getGetterCalls()).toBe(5);

    for (let i = 0; i < 10; i += 1) {
      expect(() => dir.drawOverlay(hostileRec.ctx, VIEWPORT.width, VIEWPORT.height)).not.toThrow();
    }
    expect(getGetterCalls()).toBe(5);
    expect(hostileRec.getSaveDepth()).toBe(0);
    expect(hostileRec.getMinSaveDepth()).toBe(0);
    expect(hostileRec.ops.some((o) => o.op === 'fill' && o.fillStyle === PALETTE.bgPanel)).toBe(true);

    const healthyRec = createTestRecorder();
    dir.drawOverlay(healthyRec.ctx, VIEWPORT.width, VIEWPORT.height);
    dir.drawOverlay(healthyRec.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(healthyRec.getLinearGradientCalls()).toBe(1);
    expect(healthyRec.getSaveDepth()).toBe(0);
  });
});

describe('R102-3 [P2] — Per-Context & Global BattleEntrance Cache Disposal (disposeBattleEntranceCaches & invalidateRenderCaches)', () => {
  it('disposeBattleEntranceCaches(ctxA) clears ctxA cached banner gradients (clearing its inner Map first) and resets ctxA 5-failure circuit breaker while leaving ctxB intact', () => {
    const dir = new BattleEntranceDirector();
    dir.start(makeStartOptions({ isBoss: true, floor: 3, enemyName: '镇碑兽尊' }));
    dir.update(1.1);
    expect(dir.getSnapshot().phase).toBe('arrive');
    expect(dir.getSnapshot().bannerAlpha).toBeGreaterThan(0.5);

    const recA = createTestRecorder();
    const recB = createTestRecorder();

    // Warm both contexts and confirm caching
    dir.drawOverlay(recA.ctx, VIEWPORT.width, VIEWPORT.height);
    dir.drawOverlay(recA.ctx, VIEWPORT.width, VIEWPORT.height);
    dir.drawOverlay(recB.ctx, VIEWPORT.width, VIEWPORT.height);
    dir.drawOverlay(recB.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(recA.getLinearGradientCalls()).toBe(1);
    expect(recB.getLinearGradientCalls()).toBe(1);

    // Per-context disposal clears ctxA inner Map before deleting ctxA, leaving ctxB cached
    const mapClearSpy = vi.spyOn(Map.prototype, 'clear');
    try {
      disposeBattleEntranceCaches(recA.ctx);
      expect(mapClearSpy).toHaveBeenCalledTimes(1);
    } finally {
      mapClearSpy.mockRestore();
    }

    dir.drawOverlay(recA.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(recA.getLinearGradientCalls()).toBe(2);
    dir.drawOverlay(recA.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(recA.getLinearGradientCalls()).toBe(2);

    // ctxB must remain cached with 0 new createLinearGradient calls
    dir.drawOverlay(recB.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(recB.getLinearGradientCalls()).toBe(1);

    // Circuit-breaker latch reset is also strictly per-ctx isolated
    let failA = true;
    let failB = true;
    const validGradA = { addColorStop() {} };
    const validGradB = { addColorStop() {} };
    const latchRecA = createTestRecorder({
      createLinearGradientImpl: () => {
        if (failA) {
          throw new Error('ctxA lost');
        }
        return validGradA;
      },
    });
    const latchRecB = createTestRecorder({
      createLinearGradientImpl: () => {
        if (failB) {
          throw new Error('ctxB lost');
        }
        return validGradB;
      },
    });

    for (let i = 0; i < 6; i += 1) {
      dir.drawOverlay(latchRecA.ctx, VIEWPORT.width, VIEWPORT.height);
      dir.drawOverlay(latchRecB.ctx, VIEWPORT.width, VIEWPORT.height);
    }
    expect(latchRecA.getLinearGradientCalls()).toBe(5);
    expect(latchRecB.getLinearGradientCalls()).toBe(5);

    // Simulate context restore on both; without disposal both stay latched at 5
    failA = false;
    failB = false;
    dir.drawOverlay(latchRecA.ctx, VIEWPORT.width, VIEWPORT.height);
    dir.drawOverlay(latchRecB.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(latchRecA.getLinearGradientCalls()).toBe(5);
    expect(latchRecB.getLinearGradientCalls()).toBe(5);

    // Disposing only latchRecA resets latchRecA's circuit breaker while latchRecB stays latched & recB stays cached
    disposeBattleEntranceCaches(latchRecA.ctx);
    const opsBeforeRecover = latchRecA.ops.length;
    dir.drawOverlay(latchRecA.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(latchRecA.getLinearGradientCalls()).toBe(6);
    expect(
      latchRecA.ops.slice(opsBeforeRecover).some((o) => o.op === 'fill' && o.fillStyle === validGradA),
    ).toBe(true);
    // Subsequent draw hits newly cached gradient
    dir.drawOverlay(latchRecA.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(latchRecA.getLinearGradientCalls()).toBe(6);

    // latchRecB remains latched and recB remains cached
    dir.drawOverlay(latchRecB.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(latchRecB.getLinearGradientCalls()).toBe(5);
    dir.drawOverlay(recB.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(recB.getLinearGradientCalls()).toBe(1);
    expect(recA.getSaveDepth()).toBe(0);
    expect(recB.getSaveDepth()).toBe(0);
    expect(latchRecA.getSaveDepth()).toBe(0);
    expect(latchRecB.getSaveDepth()).toBe(0);
  });

  it('disposeBattleEntranceCaches() with no args (and with null) clears all contexts caches and circuit-breaker latches', () => {
    const dir = new BattleEntranceDirector();
    dir.start(makeStartOptions({ isBoss: true, floor: 5, enemyName: '镇碑兽尊' }));
    dir.update(1.1);

    const recA = createTestRecorder();
    const recB = createTestRecorder();
    let failA = true;
    let failB = true;
    const validGrad = { addColorStop() {} };
    const latchRecA = createTestRecorder({
      createLinearGradientImpl: () => {
        if (failA) throw new Error('ctxA fault');
        return validGrad;
      },
    });
    const latchRecB = createTestRecorder({
      createLinearGradientImpl: () => {
        if (failB) throw new Error('ctxB fault');
        return validGrad;
      },
    });

    dir.drawOverlay(recA.ctx, VIEWPORT.width, VIEWPORT.height);
    dir.drawOverlay(recB.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(recA.getLinearGradientCalls()).toBe(1);
    expect(recB.getLinearGradientCalls()).toBe(1);

    for (let i = 0; i < 6; i += 1) {
      dir.drawOverlay(latchRecA.ctx, VIEWPORT.width, VIEWPORT.height);
      dir.drawOverlay(latchRecB.ctx, VIEWPORT.width, VIEWPORT.height);
    }
    expect(latchRecA.getLinearGradientCalls()).toBe(5);
    expect(latchRecB.getLinearGradientCalls()).toBe(5);

    failA = false;
    failB = false;

    // Global disposal (no args) clears BOTH healthy caches and BOTH failure latches
    disposeBattleEntranceCaches();

    dir.drawOverlay(recA.ctx, VIEWPORT.width, VIEWPORT.height);
    dir.drawOverlay(recB.ctx, VIEWPORT.width, VIEWPORT.height);
    dir.drawOverlay(latchRecA.ctx, VIEWPORT.width, VIEWPORT.height);
    dir.drawOverlay(latchRecB.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(recA.getLinearGradientCalls()).toBe(2);
    expect(recB.getLinearGradientCalls()).toBe(2);
    expect(latchRecA.getLinearGradientCalls()).toBe(6);
    expect(latchRecB.getLinearGradientCalls()).toBe(6);

    // Subsequent draws re-hit caches (0 extra calls)
    dir.drawOverlay(recA.ctx, VIEWPORT.width, VIEWPORT.height);
    dir.drawOverlay(recB.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(recA.getLinearGradientCalls()).toBe(2);
    expect(recB.getLinearGradientCalls()).toBe(2);

    // Passing null also clears all contexts cleanly
    disposeBattleEntranceCaches(null as unknown as CanvasRenderingContext2D);
    dir.drawOverlay(recA.ctx, VIEWPORT.width, VIEWPORT.height);
    dir.drawOverlay(recB.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(recA.getLinearGradientCalls()).toBe(3);
    expect(recB.getLinearGradientCalls()).toBe(3);
  });

  it('disposeBattleEntranceCaches never throws on null, undefined, primitives, or hostile/revoked proxies and preserves healthy caches on non-object invalid values', () => {
    const dir = new BattleEntranceDirector();
    dir.start(makeStartOptions({ isBoss: false, floor: 2, enemyName: '蚀苔灵' }));
    dir.update(0.7);

    const healthyRec = createTestRecorder();
    dir.drawOverlay(healthyRec.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(healthyRec.getLinearGradientCalls()).toBe(1);

    const throwingProxy = new Proxy(
      {},
      {
        get() {
          throw new Error('hostile proxy get');
        },
        has() {
          throw new Error('hostile proxy has');
        },
        getPrototypeOf() {
          throw new Error('hostile proxy proto');
        },
      },
    );
    const revocable = Proxy.revocable({}, {});
    revocable.revoke();

    const invalidInputs: readonly unknown[] = [
      42,
      'bad',
      true,
      false,
      Symbol('hostile'),
      Symbol.for('global-hostile'),
      throwingProxy,
      revocable.proxy,
    ];

    for (const invalid of invalidInputs) {
      expect(() =>
        disposeBattleEntranceCaches(invalid as unknown as CanvasRenderingContext2D),
      ).not.toThrow();
    }

    // Invalid primitive / unrelated hostile proxy inputs must NOT wipe healthyRec's cache
    dir.drawOverlay(healthyRec.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(healthyRec.getLinearGradientCalls()).toBe(1);

    // undefined and null never throw and cleanly perform global reset
    expect(() => disposeBattleEntranceCaches(undefined)).not.toThrow();
    expect(() =>
      disposeBattleEntranceCaches(null as unknown as CanvasRenderingContext2D),
    ).not.toThrow();
    dir.drawOverlay(healthyRec.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(healthyRec.getLinearGradientCalls()).toBe(2);
  });

  it('BattleEntranceDirector.invalidateRenderCaches clears bannerMeasureCtx and measured text widths without interrupting an active entrance sequence', () => {
    const dir = new BattleEntranceDirector();
    dir.start(makeStartOptions({ isBoss: true, floor: 4, enemyName: '镇碑兽尊' }));
    dir.update(1.1);
    const snapBefore = { ...dir.getSnapshot() };
    expect(snapBefore.active).toBe(true);
    expect(snapBefore.phase).toBe('arrive');
    expect(dir.getFloor()).toBe(4);

    const recA = createTestRecorder();
    const recB = createTestRecorder();
    const measureSpyA = vi.spyOn(recA.ctx, 'measureText');

    // First draw measures title + subtitle (2 calls); second draw uses cache (still 2 calls)
    dir.drawOverlay(recA.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(measureSpyA).toHaveBeenCalledTimes(2);
    dir.drawOverlay(recA.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(measureSpyA).toHaveBeenCalledTimes(2);

    // Invalidating a different ctx (recB) or hostile primitives must leave recA's measure cache intact
    dir.invalidateRenderCaches(recB.ctx);
    expect(() => dir.invalidateRenderCaches(42 as unknown as CanvasRenderingContext2D)).not.toThrow();
    expect(() => dir.invalidateRenderCaches('bad' as unknown as CanvasRenderingContext2D)).not.toThrow();
    dir.drawOverlay(recA.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(measureSpyA).toHaveBeenCalledTimes(2);

    // Invalidating matching ctxA clears measure cache while preserving active animation state
    dir.invalidateRenderCaches(recA.ctx);
    expect(dir.isActive()).toBe(true);
    expect(dir.getFloor()).toBe(4);
    expect(dir.getSnapshot().phase).toBe(snapBefore.phase);
    expect(dir.getSnapshot().elapsedMs).toBe(snapBefore.elapsedMs);

    dir.drawOverlay(recA.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(measureSpyA).toHaveBeenCalledTimes(4);
    dir.drawOverlay(recA.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(measureSpyA).toHaveBeenCalledTimes(4);

    // No-arg invalidateRenderCaches() also clears bannerMeasureCtx while preserving active animation state
    dir.invalidateRenderCaches();
    expect(dir.isActive()).toBe(true);
    expect(dir.getFloor()).toBe(4);
    expect(dir.getSnapshot().phase).toBe(snapBefore.phase);
    expect(dir.getSnapshot().elapsedMs).toBe(snapBefore.elapsedMs);

    dir.drawOverlay(recA.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(measureSpyA).toHaveBeenCalledTimes(6);
    expect(recA.getSaveDepth()).toBe(0);
  });
});

describe('Audit f8541d75 [P2-2] — Unified Cache Invalidation & Re-Entrancy Epoch Guard', () => {
  it('director.invalidateRenderCaches(ctxA) clears BOTH bannerMeasureCtx widths AND ctxA cached gradients & 5-failure latch while preserving ctxB and active entrance state', () => {
    const dir = new BattleEntranceDirector();
    dir.start(makeStartOptions({ isBoss: true, floor: 4, enemyName: '镇碑兽尊' }));
    dir.update(1.1);
    const snapBefore = { ...dir.getSnapshot() };
    expect(snapBefore.active).toBe(true);
    expect(snapBefore.phase).toBe('arrive');
    expect(snapBefore.bannerAlpha).toBeGreaterThan(0.5);
    expect(dir.getFloor()).toBe(4);

    const recA = createTestRecorder();
    const recB = createTestRecorder();
    const measureSpyA = vi.spyOn(recA.ctx, 'measureText');

    // Warm ctxB first, then ctxA (so bannerMeasureCtx === recA.ctx)
    dir.drawOverlay(recB.ctx, VIEWPORT.width, VIEWPORT.height);
    dir.drawOverlay(recB.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(recB.getLinearGradientCalls()).toBe(1);

    dir.drawOverlay(recA.ctx, VIEWPORT.width, VIEWPORT.height);
    dir.drawOverlay(recA.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(measureSpyA).toHaveBeenCalledTimes(2);
    expect(recA.getLinearGradientCalls()).toBe(1);

    // Invalidating ctxA must clear BOTH ctxA measure cache AND ctxA gradient cache,
    // while keeping ctxB's cached gradient and active entrance state intact.
    dir.invalidateRenderCaches(recA.ctx);
    expect(dir.isActive()).toBe(true);
    expect(dir.getFloor()).toBe(4);
    expect(dir.getSnapshot().active).toBe(true);
    expect(dir.getSnapshot().phase).toBe(snapBefore.phase);
    expect(dir.getSnapshot().elapsedMs).toBe(snapBefore.elapsedMs);

    dir.drawOverlay(recA.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(measureSpyA).toHaveBeenCalledTimes(4);
    expect(recA.getLinearGradientCalls()).toBe(2);
    // Subsequent draw on ctxA re-hits both caches
    dir.drawOverlay(recA.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(measureSpyA).toHaveBeenCalledTimes(4);
    expect(recA.getLinearGradientCalls()).toBe(2);

    // ctxB's cached gradient remains untouched
    dir.drawOverlay(recB.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(recB.getLinearGradientCalls()).toBe(1);

    // 5-failure circuit-breaker latch reset via director.invalidateRenderCaches(ctx) is also per-ctx isolated
    let failA = true;
    let failB = true;
    const validGradA = { addColorStop() {} };
    const validGradB = { addColorStop() {} };
    const latchRecA = createTestRecorder({
      createLinearGradientImpl: () => {
        if (failA) throw new Error('ctxA context lost');
        return validGradA;
      },
    });
    const latchRecB = createTestRecorder({
      createLinearGradientImpl: () => {
        if (failB) throw new Error('ctxB context lost');
        return validGradB;
      },
    });
    const measureSpyLatchA = vi.spyOn(latchRecA.ctx, 'measureText');

    for (let i = 0; i < 6; i += 1) {
      dir.drawOverlay(latchRecB.ctx, VIEWPORT.width, VIEWPORT.height);
      dir.drawOverlay(latchRecA.ctx, VIEWPORT.width, VIEWPORT.height);
    }
    expect(latchRecA.getLinearGradientCalls()).toBe(5);
    expect(latchRecB.getLinearGradientCalls()).toBe(5);

    // Context restores on both, but both remain latched until invalidated
    failA = false;
    failB = false;
    dir.drawOverlay(latchRecB.ctx, VIEWPORT.width, VIEWPORT.height);
    dir.drawOverlay(latchRecA.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(latchRecA.getLinearGradientCalls()).toBe(5);
    expect(latchRecB.getLinearGradientCalls()).toBe(5);

    // Confirm latchRecA measureText is cached before invalidation
    const measureCallsBeforeInvalidate = measureSpyLatchA.mock.calls.length;
    dir.drawOverlay(latchRecA.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(measureSpyLatchA).toHaveBeenCalledTimes(measureCallsBeforeInvalidate);

    // Invalidate ONLY latchRecA via director.invalidateRenderCaches(latchRecA.ctx)
    dir.invalidateRenderCaches(latchRecA.ctx);
    expect(dir.isActive()).toBe(true);
    expect(dir.getFloor()).toBe(4);
    expect(dir.getSnapshot().active).toBe(true);
    expect(dir.getSnapshot().phase).toBe(snapBefore.phase);
    expect(dir.getSnapshot().elapsedMs).toBe(snapBefore.elapsedMs);

    const opsBeforeLatchRecover = latchRecA.ops.length;
    dir.drawOverlay(latchRecA.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(measureSpyLatchA).toHaveBeenCalledTimes(measureCallsBeforeInvalidate + 2);
    expect(latchRecA.getLinearGradientCalls()).toBe(6);
    expect(
      latchRecA.ops
        .slice(opsBeforeLatchRecover)
        .some((o) => o.op === 'fill' && o.fillStyle === validGradA),
    ).toBe(true);

    // latchRecB stays latched and recB stays cached
    dir.drawOverlay(latchRecB.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(latchRecB.getLinearGradientCalls()).toBe(5);
    dir.drawOverlay(recB.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(recB.getLinearGradientCalls()).toBe(1);

    // Global director.invalidateRenderCaches() clears ALL remaining contexts' gradients & latches while preserving state
    dir.invalidateRenderCaches();
    expect(dir.isActive()).toBe(true);
    expect(dir.getFloor()).toBe(4);
    expect(dir.getSnapshot().active).toBe(true);
    expect(dir.getSnapshot().phase).toBe(snapBefore.phase);
    expect(dir.getSnapshot().elapsedMs).toBe(snapBefore.elapsedMs);

    dir.drawOverlay(recB.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(recB.getLinearGradientCalls()).toBe(2);
    dir.drawOverlay(latchRecB.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(latchRecB.getLinearGradientCalls()).toBe(6);
    expect(recA.getSaveDepth()).toBe(0);
    expect(recB.getSaveDepth()).toBe(0);
    expect(latchRecA.getSaveDepth()).toBe(0);
    expect(latchRecB.getSaveDepth()).toBe(0);
  });

  it('does not cache a gradient into a disposed cache when disposeBattleEntranceCaches(ctx) is invoked re-entrantly inside createLinearGradient or addColorStop', () => {
    const dir = new BattleEntranceDirector();
    dir.start(makeStartOptions({ isBoss: true, floor: 3, enemyName: '镇碑兽尊' }));
    dir.update(1.1);
    expect(dir.getSnapshot().phase).toBe('arrive');
    expect(dir.getSnapshot().bannerAlpha).toBeGreaterThan(0.5);

    // 1. Re-entrant disposeBattleEntranceCaches(ctx) inside createLinearGradient (no prior Map for ctx)
    let disposeInCreate = true;
    const grad1 = { addColorStop() {} };
    const grad2 = { addColorStop() {} };
    let rec1Ref: TestRecorder | null = null;
    const rec1 = createTestRecorder({
      createLinearGradientImpl: () => {
        if (disposeInCreate) {
          disposeInCreate = false;
          disposeBattleEntranceCaches(rec1Ref!.ctx);
          return grad1;
        }
        return grad2;
      },
    });
    rec1Ref = rec1;

    const mapSetSpy1 = vi.spyOn(Map.prototype, 'set');
    try {
      dir.drawOverlay(rec1.ctx, VIEWPORT.width, VIEWPORT.height);
      expect(rec1.getLinearGradientCalls()).toBe(1);
      expect(mapSetSpy1).not.toHaveBeenCalled();
    } finally {
      mapSetSpy1.mockRestore();
    }
    expect(rec1.ops.some((o) => o.op === 'fill' && o.fillStyle === grad1)).toBe(true);

    // Next draw MUST call createLinearGradient fresh (grad1 was NOT cached across disposal epoch)
    const opsBeforeFresh1 = rec1.ops.length;
    dir.drawOverlay(rec1.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(rec1.getLinearGradientCalls()).toBe(2);
    expect(rec1.ops.slice(opsBeforeFresh1).some((o) => o.op === 'fill' && o.fillStyle === grad2)).toBe(
      true,
    );
    // Third draw now hits the post-disposal cached grad2
    dir.drawOverlay(rec1.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(rec1.getLinearGradientCalls()).toBe(2);
    expect(rec1.getSaveDepth()).toBe(0);

    // 2. Re-entrant disposeBattleEntranceCaches(ctx) inside addColorStop when an existing Map already existed for ctx
    //    (must NOT write back into the detached/cleared Map reference!)
    let disposeInAddColorStop = false;
    const gradSublessA = { addColorStop() {} };
    const gradSubtitledDisposed = {
      addColorStop() {
        if (disposeInAddColorStop) {
          disposeInAddColorStop = false;
          disposeBattleEntranceCaches(rec2Ref!.ctx);
        }
      },
    };
    const gradSubtitledFresh = { addColorStop() {} };
    const gradSublessFresh = { addColorStop() {} };
    const queue = [gradSublessA, gradSubtitledDisposed, gradSubtitledFresh, gradSublessFresh];
    let queueIdx = 0;
    let rec2Ref: TestRecorder | null = null;
    const rec2 = createTestRecorder({
      createLinearGradientImpl: () => queue[queueIdx++] ?? gradSublessFresh,
    });
    rec2Ref = rec2;

    // Warm an existing Map for rec2 with subtitle-less banner (halfH = 29)
    const sublessDir = new BattleEntranceDirector();
    sublessDir.start(makeStartOptions({ isBoss: true, floor: 3, enemyName: '' }));
    sublessDir.update(1.1);
    sublessDir.drawOverlay(rec2.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(rec2.getLinearGradientCalls()).toBe(1);

    // Now draw subtitled banner (halfH = 42): existingCache is non-undefined, and addColorStop disposes it mid-call!
    disposeInAddColorStop = true;
    const mapSetSpy2 = vi.spyOn(Map.prototype, 'set');
    try {
      dir.drawOverlay(rec2.ctx, VIEWPORT.width, VIEWPORT.height);
      expect(rec2.getLinearGradientCalls()).toBe(2);
      expect(mapSetSpy2).not.toHaveBeenCalled();
    } finally {
      mapSetSpy2.mockRestore();
    }

    // Next subtitled draw MUST call createLinearGradient fresh (not cached in disposed epoch)
    const opsBeforeFresh2 = rec2.ops.length;
    dir.drawOverlay(rec2.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(rec2.getLinearGradientCalls()).toBe(3);
    expect(
      rec2.ops.slice(opsBeforeFresh2).some((o) => o.op === 'fill' && o.fillStyle === gradSubtitledFresh),
    ).toBe(true);
    // And subtitle-less key (banner:29) was also evicted by the disposal so it re-creates fresh too
    sublessDir.drawOverlay(rec2.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(rec2.getLinearGradientCalls()).toBe(4);
    expect(rec2.getSaveDepth()).toBe(0);

    // 3. Re-entrant director.invalidateRenderCaches(ctx) inside createLinearGradient also advances epoch
    //    and leaves neither stale gradient nor stale measureText cache
    let invalidateInCreate = true;
    const gradInv1 = { addColorStop() {} };
    const gradInv2 = { addColorStop() {} };
    let rec3Ref: TestRecorder | null = null;
    const rec3 = createTestRecorder({
      createLinearGradientImpl: () => {
        if (invalidateInCreate) {
          invalidateInCreate = false;
          dir.invalidateRenderCaches(rec3Ref!.ctx);
          return gradInv1;
        }
        return gradInv2;
      },
    });
    rec3Ref = rec3;
    const measureSpy3 = vi.spyOn(rec3.ctx, 'measureText');

    dir.drawOverlay(rec3.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(rec3.getLinearGradientCalls()).toBe(1);
    expect(measureSpy3).toHaveBeenCalledTimes(2);

    dir.drawOverlay(rec3.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(rec3.getLinearGradientCalls()).toBe(2);
    expect(measureSpy3).toHaveBeenCalledTimes(4);

    // Steady-state draw after recovery hits both caches
    dir.drawOverlay(rec3.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(rec3.getLinearGradientCalls()).toBe(2);
    expect(measureSpy3).toHaveBeenCalledTimes(4);
    expect(rec3.getSaveDepth()).toBe(0);
  });
});

describe('Audit c721e482 [P1-6][P2-1] — Bidirectional Measure Cache Sync & Sanitized Seed Resolution', () => {
  it('disposeBattleEntranceCaches(ctxA) invalidates active directors bound to ctxA without hurting ctxB, global dispose invalidates all active directors, and re-entrant measureText disposal does not write back stale width or ctx', () => {
    const dirA = new BattleEntranceDirector();
    const dirA2 = new BattleEntranceDirector();
    const dirB = new BattleEntranceDirector();

    dirA.start(makeStartOptions({ isBoss: true, floor: 4, enemyName: '镇碑兽尊' }));
    dirA.update(1.1);
    dirA2.start(makeStartOptions({ isBoss: false, floor: 2, enemyName: '蚀苔灵' }));
    dirA2.update(0.7);
    dirB.start(makeStartOptions({ isBoss: true, floor: 5, enemyName: '幽钟尊者' }));
    dirB.update(1.1);

    const snapABefore = { ...dirA.getSnapshot() };
    expect(snapABefore.active).toBe(true);
    expect(snapABefore.phase).toBe('arrive');
    expect(dirA2.getSnapshot().phase).toBe('arrive');
    expect(dirB.getSnapshot().phase).toBe('arrive');

    const recA = createTestRecorder();
    const recB = createTestRecorder();
    const measureSpyA = vi.spyOn(recA.ctx, 'measureText');
    const measureSpyB = vi.spyOn(recB.ctx, 'measureText');

    // Warm dirA & dirA2 on ctxA, and dirB on ctxB
    dirA.drawOverlay(recA.ctx, VIEWPORT.width, VIEWPORT.height);
    dirA.drawOverlay(recA.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(measureSpyA).toHaveBeenCalledTimes(2);

    dirA2.drawOverlay(recA.ctx, VIEWPORT.width, VIEWPORT.height);
    dirA2.drawOverlay(recA.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(measureSpyA).toHaveBeenCalledTimes(4);

    dirB.drawOverlay(recB.ctx, VIEWPORT.width, VIEWPORT.height);
    dirB.drawOverlay(recB.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(measureSpyB).toHaveBeenCalledTimes(2);

    // Invalid primitive inputs must not disturb either ctxA or ctxB caches
    disposeBattleEntranceCaches(42 as unknown as CanvasRenderingContext2D);
    disposeBattleEntranceCaches('bad' as unknown as CanvasRenderingContext2D);
    disposeBattleEntranceCaches(Symbol('x') as unknown as CanvasRenderingContext2D);
    dirA.drawOverlay(recA.ctx, VIEWPORT.width, VIEWPORT.height);
    dirA2.drawOverlay(recA.ctx, VIEWPORT.width, VIEWPORT.height);
    dirB.drawOverlay(recB.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(measureSpyA).toHaveBeenCalledTimes(4);
    expect(measureSpyB).toHaveBeenCalledTimes(2);

    // 1. Direct per-ctx disposeBattleEntranceCaches(ctxA) invalidates BOTH dirA and dirA2
    //    without hurting dirB bound to ctxB or interrupting active animation state.
    disposeBattleEntranceCaches(recA.ctx);
    expect(dirA.isActive()).toBe(true);
    expect(dirA.getSnapshot().phase).toBe(snapABefore.phase);
    expect(dirA.getSnapshot().elapsedMs).toBe(snapABefore.elapsedMs);

    dirA.drawOverlay(recA.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(measureSpyA).toHaveBeenCalledTimes(6);
    dirA.drawOverlay(recA.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(measureSpyA).toHaveBeenCalledTimes(6);

    dirA2.drawOverlay(recA.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(measureSpyA).toHaveBeenCalledTimes(8);
    dirA2.drawOverlay(recA.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(measureSpyA).toHaveBeenCalledTimes(8);

    // dirB on ctxB stays cached!
    dirB.drawOverlay(recB.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(measureSpyB).toHaveBeenCalledTimes(2);
    expect(recB.getLinearGradientCalls()).toBe(1);

    // 2. Direct global disposeBattleEntranceCaches() invalidates ALL active directors (ctxA & ctxB)
    disposeBattleEntranceCaches();
    dirA.drawOverlay(recA.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(measureSpyA).toHaveBeenCalledTimes(10);
    dirA2.drawOverlay(recA.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(measureSpyA).toHaveBeenCalledTimes(12);
    dirB.drawOverlay(recB.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(measureSpyB).toHaveBeenCalledTimes(4);

    // Steady-state draws after global dispose re-hit caches
    dirA.drawOverlay(recA.ctx, VIEWPORT.width, VIEWPORT.height);
    dirA2.drawOverlay(recA.ctx, VIEWPORT.width, VIEWPORT.height);
    dirB.drawOverlay(recB.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(measureSpyA).toHaveBeenCalledTimes(12);
    expect(measureSpyB).toHaveBeenCalledTimes(4);

    // Global dispose with null also invalidates all active directors
    disposeBattleEntranceCaches(null);
    dirA.drawOverlay(recA.ctx, VIEWPORT.width, VIEWPORT.height);
    dirB.drawOverlay(recB.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(measureSpyA).toHaveBeenCalledTimes(14);
    expect(measureSpyB).toHaveBeenCalledTimes(6);

    // 3a. Re-entrant disposeBattleEntranceCaches(ctx) inside title measureText must NOT write back stale width/ctx
    const reentrantTitleDir = new BattleEntranceDirector();
    reentrantTitleDir.start(makeStartOptions({ isBoss: true, floor: 3, enemyName: '镇碑兽尊' }));
    reentrantTitleDir.update(1.1);
    const recReTitle = createTestRecorder();
    let titleMeasureCall = 0;
    const measureSpyReTitle = vi.spyOn(recReTitle.ctx, 'measureText').mockImplementation(() => {
      titleMeasureCall += 1;
      if (titleMeasureCall === 1) {
        disposeBattleEntranceCaches(recReTitle.ctx);
        return { width: 520 } as TextMetrics;
      }
      return { width: 120 } as TextMetrics;
    });

    reentrantTitleDir.drawOverlay(recReTitle.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(measureSpyReTitle).toHaveBeenCalledTimes(2);
    expect(Reflect.get(reentrantTitleDir, 'bannerMeasureCtx')).toBeNull();
    expect(Reflect.get(reentrantTitleDir, 'bannerMainWidth')).toBe(-1);
    expect(Reflect.get(reentrantTitleDir, 'bannerSubWidth')).toBe(-1);

    // Next draw MUST re-measure both title & subtitle fresh and then cache cleanly
    reentrantTitleDir.drawOverlay(recReTitle.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(measureSpyReTitle).toHaveBeenCalledTimes(4);
    expect(Reflect.get(reentrantTitleDir, 'bannerMeasureCtx')).toBe(recReTitle.ctx);
    expect(Reflect.get(reentrantTitleDir, 'bannerMainWidth')).toBe(120);
    expect(Reflect.get(reentrantTitleDir, 'bannerSubWidth')).toBe(120);

    reentrantTitleDir.drawOverlay(recReTitle.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(measureSpyReTitle).toHaveBeenCalledTimes(4);

    // 3b. Re-entrant disposeBattleEntranceCaches(ctx) inside subtitle measureText must NOT keep stale title width or ctx
    const reentrantSubDir = new BattleEntranceDirector();
    reentrantSubDir.start(makeStartOptions({ isBoss: true, floor: 3, enemyName: '镇碑兽尊' }));
    reentrantSubDir.update(1.1);
    const recReSub = createTestRecorder();
    let subMeasureCall = 0;
    const measureSpyReSub = vi.spyOn(recReSub.ctx, 'measureText').mockImplementation(() => {
      subMeasureCall += 1;
      if (subMeasureCall === 1) {
        return { width: 500 } as TextMetrics;
      }
      if (subMeasureCall === 2) {
        disposeBattleEntranceCaches(recReSub.ctx);
        return { width: 480 } as TextMetrics;
      }
      return { width: 110 } as TextMetrics;
    });

    reentrantSubDir.drawOverlay(recReSub.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(measureSpyReSub).toHaveBeenCalledTimes(2);
    expect(Reflect.get(reentrantSubDir, 'bannerMeasureCtx')).toBeNull();
    expect(Reflect.get(reentrantSubDir, 'bannerMainWidth')).toBe(-1);
    expect(Reflect.get(reentrantSubDir, 'bannerSubWidth')).toBe(-1);

    // Next draw re-measures both title & subtitle with post-disposal width (110), then caches
    reentrantSubDir.drawOverlay(recReSub.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(measureSpyReSub).toHaveBeenCalledTimes(4);
    expect(Reflect.get(reentrantSubDir, 'bannerMeasureCtx')).toBe(recReSub.ctx);
    expect(Reflect.get(reentrantSubDir, 'bannerMainWidth')).toBe(110);
    expect(Reflect.get(reentrantSubDir, 'bannerSubWidth')).toBe(110);

    reentrantSubDir.drawOverlay(recReSub.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(measureSpyReSub).toHaveBeenCalledTimes(4);

    // 3c. Re-entrant global disposeBattleEntranceCaches() inside measureText also prevents stale write-back
    const reentrantGlobalDir = new BattleEntranceDirector();
    reentrantGlobalDir.start(makeStartOptions({ isBoss: false, floor: 1, enemyName: '渊蚀灵' }));
    reentrantGlobalDir.update(0.7);
    const recReGlobal = createTestRecorder();
    let globalMeasureCall = 0;
    const measureSpyReGlobal = vi.spyOn(recReGlobal.ctx, 'measureText').mockImplementation(() => {
      globalMeasureCall += 1;
      if (globalMeasureCall === 1) {
        disposeBattleEntranceCaches();
        return { width: 460 } as TextMetrics;
      }
      return { width: 105 } as TextMetrics;
    });

    reentrantGlobalDir.drawOverlay(recReGlobal.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(measureSpyReGlobal).toHaveBeenCalledTimes(2);
    expect(Reflect.get(reentrantGlobalDir, 'bannerMeasureCtx')).toBeNull();
    expect(Reflect.get(reentrantGlobalDir, 'bannerMainWidth')).toBe(-1);
    expect(Reflect.get(reentrantGlobalDir, 'bannerSubWidth')).toBe(-1);

    reentrantGlobalDir.drawOverlay(recReGlobal.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(measureSpyReGlobal).toHaveBeenCalledTimes(4);
    reentrantGlobalDir.drawOverlay(recReGlobal.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(measureSpyReGlobal).toHaveBeenCalledTimes(4);

    expect(recA.getSaveDepth()).toBe(0);
    expect(recB.getSaveDepth()).toBe(0);
    expect(recReTitle.getSaveDepth()).toBe(0);
    expect(recReSub.getSaveDepth()).toBe(0);
    expect(recReGlobal.getSaveDepth()).toBe(0);
  });

  it('BattleEntranceDirector.start sanitizes non-string/Symbol/null-proto/throwing enemyName before resolveSeed and enters active state cleanly without throwing', () => {
    const nullProto = Object.create(null) as unknown;
    const throwingToString = {
      toString() {
        throw new Error('boom');
      },
    };
    const throwingToPrimitive = {
      [Symbol.toPrimitive]() {
        throw new Error('boom-primitive');
      },
    };

    const hostileEnemyNames: ReadonlyArray<{ readonly label: string; readonly value: unknown }> = [
      { label: 'Symbol', value: Symbol('x') },
      { label: 'Object.create(null)', value: nullProto },
      { label: 'throwing toString()', value: throwingToString },
      { label: 'throwing Symbol.toPrimitive', value: throwingToPrimitive },
      { label: 'number', value: 12345 },
      { label: 'plain object', value: { name: 'foo' } },
    ];

    // Baseline director with empty enemyName and auto-resolved seed for determinism comparison
    const baseline = new BattleEntranceDirector();
    baseline.start({
      ...makeStartOptions({ seed: undefined }),
      enemyName: '',
    });
    const baselineSeed = Reflect.get(baseline, 'seed');

    for (const entry of hostileEnemyNames) {
      const director = new BattleEntranceDirector();
      expect(
        () =>
          director.start({
            ...makeStartOptions({ seed: undefined }),
            enemyName: entry.value as unknown as string,
          }),
        `${entry.label} with omitted seed must not throw`,
      ).not.toThrow();

      expect(director.isActive(), `${entry.label}: isActive()`).toBe(true);
      expect(director.getSnapshot().active, `${entry.label}: snapshot.active`).toBe(true);
      expect(Reflect.get(director, 'seed'), `${entry.label}: deterministic fallback seed`).toBe(
        baselineSeed,
      );

      // Step through alert -> wipe -> arrive and draw cleanly without throwing or non-finite values
      const rec = createTestRecorder();
      director.update(0.08);
      expect(() =>
        director.drawExploreAlert(rec.ctx, 640, 360, 48, VIEWPORT.width, VIEWPORT.height),
      ).not.toThrow();
      director.update(0.3);
      expect(() => director.drawOverlay(rec.ctx, VIEWPORT.width, VIEWPORT.height)).not.toThrow();
      director.update(0.32);
      expect(() => director.drawOverlay(rec.ctx, VIEWPORT.width, VIEWPORT.height)).not.toThrow();
      expect(rec.nonFinite).toEqual([]);
      expect(rec.domainErrors).toEqual([]);
      expect(rec.getSaveDepth()).toBe(0);

      // Also verify non-finite seed (NaN) falls through to resolveSeed safely
      const nanSeedDir = new BattleEntranceDirector();
      expect(
        () =>
          nanSeedDir.start({
            ...makeStartOptions({ seed: Number.NaN }),
            enemyName: entry.value as unknown as string,
          }),
        `${entry.label} with NaN seed must not throw`,
      ).not.toThrow();
      expect(nanSeedDir.isActive()).toBe(true);
      expect(nanSeedDir.getSnapshot().active).toBe(true);
    }
  });
});
