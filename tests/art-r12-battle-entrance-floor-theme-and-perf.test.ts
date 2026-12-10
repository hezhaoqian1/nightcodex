import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import {
  BattleEntranceDirector,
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

    // Warm ONLY the 2 banner gradient half-heights (no-subtitle and with-subtitle) once on `rec.ctx`
    const warmDir = new FreshDirector();
    warmDir.prewarm(rec.ctx, VIEWPORT.width, VIEWPORT.height);
    warmDir.start(makeStartOptions({ isBoss: false, enemyName: '' }));
    warmDir.update(0.7);
    warmDir.drawOverlay(rec.ctx, VIEWPORT.width, VIEWPORT.height);

    // Now spy on Map.prototype.set, Map.prototype.delete, and Number.prototype.toFixed
    // across 60+ frames covering alert, wipe (mid-sweep + seam + motes), and arrive for normal, boss, and all 5 floors!
    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    const mapDeleteSpy = vi.spyOn(Map.prototype, 'delete');
    const toFixedSpy = vi.spyOn(Number.prototype, 'toFixed');

    try {
      const cases: ReadonlyArray<Partial<BattleEntranceStartOptions>> = [
        { isBoss: false, floor: undefined, seed: 1001 },
        { isBoss: true, floor: undefined, seed: 1002 },
        { isBoss: false, floor: 1, seed: 1011 },
        { isBoss: false, floor: 2, seed: 1012 },
        { isBoss: false, floor: 3, seed: 1013 },
        { isBoss: false, floor: 4, seed: 1014 },
        { isBoss: false, floor: 5, seed: 1015 },
        { isBoss: true, floor: 3, seed: 1023 },
        { isBoss: true, floor: 5, seed: 1025 },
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
