import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  disposeCreatureCaches,
  drawCreature,
  prewarmCreatureRenderer,
  type CreatureRenderSpec,
} from '../src/render/creatures';
import { PALETTE, hexToRgb, withAlpha } from '../src/render/palette';

// =============================================================================
// Helpers: Spy Canvas2D Context & Minimal Headless DOM Canvas Stub
// =============================================================================

interface SpyGradientCtx {
  readonly ctx: CanvasRenderingContext2D;
  readonly getLinearGradCalls: () => number;
  readonly getRadialGradCalls: () => number;
  readonly getTotalGradCalls: () => number;
  readonly getClearRectCalls: () => number;
  readonly getDrawOpCalls: () => number;
  readonly getUnclippedDrawOpCalls: () => number;
  readonly getZeroClipCount: () => number;
  readonly getSaveDepth: () => number;
  readonly resetCounters: () => void;
}

function createSpyCanvas2D(): SpyGradientCtx {
  let linearGradCalls = 0;
  let radialGradCalls = 0;
  let clearRectCalls = 0;
  let drawOpCalls = 0;
  let unclippedDrawOpCalls = 0;
  let zeroClipCount = 0;
  let saveDepth = 0;

  let pathHasZeroRect = false;
  let activeZeroClip = false;
  const clipStack: boolean[] = [];

  const noop = (): void => {};
  const recordDrawOp = (): void => {
    drawOpCalls += 1;
    if (!activeZeroClip) {
      unclippedDrawOpCalls += 1;
    }
  };

  const ctx = {
    strokeStyle: '#000000',
    fillStyle: '#000000',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    save(): void {
      saveDepth += 1;
      clipStack.push(activeZeroClip);
    },
    restore(): void {
      saveDepth -= 1;
      const prev = clipStack.pop();
      activeZeroClip = prev ?? false;
    },
    setTransform: noop,
    resetTransform: noop,
    getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
    translate: noop,
    scale: noop,
    rotate: noop,
    clearRect(): void {
      clearRectCalls += 1;
    },
    beginPath(): void {
      pathHasZeroRect = false;
    },
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    quadraticCurveTo: noop,
    bezierCurveTo: noop,
    arc: noop,
    ellipse: noop,
    rect(_x: number, _y: number, w: number, h: number): void {
      if (w === 0 && h === 0) {
        pathHasZeroRect = true;
      }
    },
    clip(): void {
      if (pathHasZeroRect) {
        activeZeroClip = true;
        zeroClipCount += 1;
      }
    },
    fill: recordDrawOp,
    stroke: recordDrawOp,
    fillRect: recordDrawOp,
    strokeRect: recordDrawOp,
    drawImage: recordDrawOp,
    setLineDash: noop,
    createLinearGradient(): CanvasGradient {
      linearGradCalls += 1;
      return { addColorStop: noop } as unknown as CanvasGradient;
    },
    createRadialGradient(): CanvasGradient {
      radialGradCalls += 1;
      return { addColorStop: noop } as unknown as CanvasGradient;
    },
  } as unknown as CanvasRenderingContext2D;

  return {
    ctx,
    getLinearGradCalls: () => linearGradCalls,
    getRadialGradCalls: () => radialGradCalls,
    getTotalGradCalls: () => linearGradCalls + radialGradCalls,
    getClearRectCalls: () => clearRectCalls,
    getDrawOpCalls: () => drawOpCalls,
    getUnclippedDrawOpCalls: () => unclippedDrawOpCalls,
    getZeroClipCount: () => zeroClipCount,
    getSaveDepth: () => saveDepth,
    resetCounters: () => {
      linearGradCalls = 0;
      radialGradCalls = 0;
      clearRectCalls = 0;
      drawOpCalls = 0;
      unclippedDrawOpCalls = 0;
      zeroClipCount = 0;
    },
  };
}

interface FakeCanvasRecord {
  width: number;
  height: number;
  maxWidth: number;
  maxHeight: number;
  readonly spy: SpyGradientCtx;
  getContext(kind: string): CanvasRenderingContext2D | null;
}

interface InstalledCanvasDom {
  readonly createdCanvases: FakeCanvasRecord[];
  readonly restore: () => void;
}

function installCanvasDom(): InstalledCanvasDom {
  const prevDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const createdCanvases: FakeCanvasRecord[] = [];

  const fakeDocument = {
    createElement(tag: string): FakeCanvasRecord {
      if (tag.toLowerCase() !== 'canvas') {
        throw new Error(`Unexpected tag in test DOM: ${tag}`);
      }
      const spy = createSpyCanvas2D();
      let _w = 0;
      let _h = 0;
      const rec: FakeCanvasRecord = {
        get width() {
          return _w;
        },
        set width(v: number) {
          _w = v;
          if (v > this.maxWidth) this.maxWidth = v;
        },
        get height() {
          return _h;
        },
        set height(v: number) {
          _h = v;
          if (v > this.maxHeight) this.maxHeight = v;
        },
        maxWidth: 0,
        maxHeight: 0,
        spy,
        getContext(kind: string) {
          return kind === '2d' ? spy.ctx : null;
        },
      };
      createdCanvases.push(rec);
      return rec;
    },
  };

  Object.defineProperty(globalThis, 'document', {
    value: fakeDocument,
    configurable: true,
    writable: true,
  });

  return {
    createdCanvases,
    restore: () => {
      if (prevDoc === undefined) {
        Reflect.deleteProperty(globalThis, 'document');
      } else {
        Object.defineProperty(globalThis, 'document', prevDoc);
      }
    },
  };
}

function formatHex(n: number): string {
  return `#${(n & 0xffffff).toString(16).padStart(6, '0').toUpperCase()}`;
}

let activeDom: InstalledCanvasDom | null = null;

afterEach(() => {
  disposeCreatureCaches();
  vi.restoreAllMocks();
  if (activeDom !== null) {
    activeDom.restore();
    activeDom = null;
  }
});

// =============================================================================
// [P2] 2.3 Memoize hexToRgb() & withAlpha() in src/render/palette.ts
// =============================================================================

describe('R16 [P2] 2.3: palette.ts hexToRgb() & withAlpha() bounded memoization', () => {
  it('returns cached frozen RgbTuple references for repeated hexToRgb() calls with zero re-parsing', () => {
    const sampleHex = '#3A7B9C';
    const first = hexToRgb(sampleHex);
    expect(first).toEqual({ r: 0x3a, g: 0x7b, b: 0x9c });
    expect(Object.isFrozen(first)).toBe(true);

    const parseSpy = vi.spyOn(Number, 'parseInt');
    const second = hexToRgb(sampleHex);
    const third = hexToRgb(sampleHex);
    expect(second).toBe(first);
    expect(third).toBe(first);
    expect(parseSpy).not.toHaveBeenCalled();

    // Non-# prefixed hex still works identically and caches independently
    const bareFirst = hexToRgb('3A7B9C');
    expect(bareFirst).toEqual({ r: 0x3a, g: 0x7b, b: 0x9c });
    expect(Object.isFrozen(bareFirst)).toBe(true);
    expect(hexToRgb('3A7B9C')).toBe(bareFirst);
  });

  it('bounds hexToRgb() cache to 256 entries via single-entry oldest-key eviction (never full clear)', () => {
    // Insert 256 distinct hex colors to fill the cache cleanly from any prior state
    const base = 0x100000;
    const refs = new Array<ReturnType<typeof hexToRgb>>(256);
    for (let i = 0; i < 256; i += 1) {
      refs[i] = hexToRgb(formatHex(base + i));
    }

    // All 256 entries are currently cached
    expect(hexToRgb(formatHex(base))).toBe(refs[0]);
    expect(hexToRgb(formatHex(base + 1))).toBe(refs[1]);
    expect(hexToRgb(formatHex(base + 255))).toBe(refs[255]);

    // Insert the 257th distinct entry -> evicts ONLY the oldest entry (base + 0), NOT the whole map
    const extra = hexToRgb(formatHex(base + 256));
    expect(extra).toEqual({ r: 0x10, g: 0x01, b: 0x00 });

    // Entries 1..255 MUST STILL be exact cached references (proving no full cache.clear())
    for (let i = 1; i < 256; i += 1) {
      expect(hexToRgb(formatHex(base + i))).toBe(refs[i]);
    }
    expect(hexToRgb(formatHex(base + 256))).toBe(extra);

    // Entry 0 was evicted -> re-calling allocates a new frozen RgbTuple with identical values
    const reloaded0 = hexToRgb(formatHex(base));
    expect(reloaded0).toEqual(refs[0]);
    expect(reloaded0).not.toBe(refs[0]);
    expect(Object.isFrozen(reloaded0)).toBe(true);
  });

  it('produces 100% bit-identical withAlpha() strings and bypasses hexToRgb/parseInt on cache hits', () => {
    const paletteValues = Object.values(PALETTE);
    const alphas = [-1.5, -0, 0, 0.001, 0.1455, 0.25, 0.5, 0.72, 0.9994, 1, 2.5];

    for (const hex of paletteValues) {
      const clean = hex.startsWith('#') ? hex.slice(1) : hex;
      const num = Number.parseInt(clean, 16);
      const r = (num >> 16) & 0xff;
      const g = (num >> 8) & 0xff;
      const b = num & 0xff;

      for (const a of alphas) {
        const expected = `rgba(${r}, ${g}, ${b}, ${Math.max(0, Math.min(1, a)).toFixed(3)})`;
        expect(withAlpha(hex, a)).toBe(expected);
      }
    }

    // Clamped & rounded equivalents share the same cached key and invoke 0 parseInt calls
    const freshHex = '#6C4F8D';
    expect(withAlpha(freshHex, 0.5)).toBe('rgba(108, 79, 141, 0.500)');
    expect(withAlpha(freshHex, 0)).toBe('rgba(108, 79, 141, 0.000)');
    expect(withAlpha(freshHex, 1)).toBe('rgba(108, 79, 141, 1.000)');

    // Flush HEX_TO_RGB_CACHE (256 entries) without touching WITH_ALPHA_CACHE
    for (let i = 0; i < 260; i += 1) {
      hexToRgb(formatHex(0x200000 + i));
    }

    // Even though freshHex is no longer in HEX_TO_RGB_CACHE, WITH_ALPHA_CACHE serves hits directly!
    const parseSpy = vi.spyOn(Number, 'parseInt');
    for (let i = 0; i < 200; i += 1) {
      expect(withAlpha(freshHex, 0.5)).toBe('rgba(108, 79, 141, 0.500)');
      expect(withAlpha(freshHex, 0.5002)).toBe('rgba(108, 79, 141, 0.500)');
      expect(withAlpha(freshHex, -3)).toBe('rgba(108, 79, 141, 0.000)');
      expect(withAlpha(freshHex, 9)).toBe('rgba(108, 79, 141, 1.000)');
    }
    expect(parseSpy).not.toHaveBeenCalled();
  });

  it('bounds withAlpha() cache to 1024 entries via single-entry oldest-key eviction (never full clear)', () => {
    const base = 0x300000;
    // Fill WITH_ALPHA_CACHE with 1024 distinct entries
    for (let i = 0; i < 1024; i += 1) {
      withAlpha(formatHex(base + i), 0.375);
    }

    // Insert 1025th entry -> evicts ONLY entry 0 (base + 0), keeping entries 1..1024
    withAlpha(formatHex(base + 1024), 0.375);

    // Flush HEX_TO_RGB_CACHE so any WITH_ALPHA_CACHE miss MUST call Number.parseInt
    for (let i = 0; i < 260; i += 1) {
      hexToRgb(formatHex(0x400000 + i));
    }

    const parseSpy = vi.spyOn(Number, 'parseInt');

    // Entry 1 and entry 512 and entry 1024 MUST still hit WITH_ALPHA_CACHE (0 parseInt calls)
    expect(withAlpha(formatHex(base + 1), 0.375)).toBe('rgba(48, 0, 1, 0.375)');
    expect(withAlpha(formatHex(base + 512), 0.375)).toBe('rgba(48, 2, 0, 0.375)');
    expect(withAlpha(formatHex(base + 1024), 0.375)).toBe('rgba(48, 4, 0, 0.375)');
    expect(parseSpy).not.toHaveBeenCalled();

    // Entry 0 was evicted -> re-calling misses WITH_ALPHA_CACHE and parses hex once
    expect(withAlpha(formatHex(base), 0.375)).toBe('rgba(48, 0, 0, 0.375)');
    expect(parseSpy).toHaveBeenCalledTimes(1);
  });

  it('uses bounded Map caches with oldest-key eviction and zero .clear() calls in src/render/palette.ts', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../src/render/palette.ts'), 'utf8');
    expect(src).toContain('HEX_TO_RGB_CACHE');
    expect(src).toContain('WITH_ALPHA_CACHE');
    expect(src).not.toMatch(/\.clear\s*\(\s*\)/);
    expect(src).toContain('.keys().next().value');
  });
});

// =============================================================================
// [P2] 2.1 Fix creatures.ts gradient cache full-wipe thrash & throwaway prewarm
// =============================================================================

describe('R16 [P2] 2.1: creatures.ts bounded LRU gradient cache & targetCtx prewarm', () => {
  const battleSquad: readonly CreatureRenderSpec[] = [
    { speciesId: 'r16_corrode_lead', clan: 'corrode', element: 'wood', facing: 'right' },
    { speciesId: 'r16_seal_guard', clan: 'seal', element: 'earth', facing: 'right' },
    { speciesId: 'r16_echo_chime', clan: 'echo', element: 'metal', facing: 'left' },
    { speciesId: 'r16_ember_boss', clan: 'ember', element: 'fire', facing: 'left', isBoss: true },
  ];

  it('retains active battle gradients past >96 entries without wiping (cap raised to 512)', () => {
    disposeCreatureCaches();
    const spy = createSpyCanvas2D();

    // Draw active battle squad at 128px
    for (const spec of battleSquad) {
      drawCreature(spy.ctx, spec, 128, 128, 128, 0.25);
    }
    const squadGrads = spy.getTotalGradCalls();
    expect(squadGrads).toBeGreaterThan(8);

    // Draw many other species/sizes to accumulate >150 unique gradients (well above old 96 wipe cliff)
    const clans = ['corrode', 'seal', 'echo', 'ember'] as const;
    const elements = ['metal', 'wood', 'water', 'fire', 'earth'] as const;
    for (let i = 0; i < 60; i += 1) {
      const size = 48 + (i % 11) * 10;
      drawCreature(
        spy.ctx,
        {
          speciesId: `r16_floor_sp_${i}`,
          clan: clans[i % clans.length]!,
          element: elements[i % elements.length]!,
          isBoss: i % 10 === 0,
        },
        128,
        128,
        size,
        0,
      );
    }
    expect(spy.getTotalGradCalls()).toBeGreaterThan(150);

    // Re-drawing active battle squad must hit cache with ZERO mid-combat gradient rebuilds!
    const beforeRedraw = spy.getTotalGradCalls();
    for (const spec of battleSquad) {
      drawCreature(spy.ctx, spec, 128, 128, 128, 0.75);
    }
    expect(spy.getTotalGradCalls()).toBe(beforeRedraw);
  });

  it('evicts only single oldest gradient entries at cap 512 (preserving hot & recent gradients, never full wipe)', () => {
    disposeCreatureCaches();
    const spy = createSpyCanvas2D();

    // Cold species drawn first (will become oldest once we exceed 512 gradients)
    const coldSpec: CreatureRenderSpec = {
      speciesId: 'r16_cold_ancient_ember',
      clan: 'ember',
      element: 'fire',
    };
    drawCreature(spy.ctx, coldSpec, 128, 128, 137, 0);
    expect(spy.getTotalGradCalls()).toBeGreaterThan(0);

    // Hot battle squad drawn and periodically refreshed
    for (const spec of battleSquad) {
      drawCreature(spy.ctx, spec, 128, 128, 128, 0);
    }

    // Flood well past 512 unique gradients (>600 total) across varied sizes & ember/seal/corrode species
    const recentSpecs: Array<{ spec: CreatureRenderSpec; size: number }> = [];
    const elements = ['metal', 'wood', 'water', 'fire', 'earth'] as const;
    let idx = 0;
    while (spy.getTotalGradCalls() < 620) {
      const size = 50 + (idx % 120) * 3;
      const spec: CreatureRenderSpec = {
        speciesId: `r16_flood_${idx}`,
        clan: idx % 2 === 0 ? 'ember' : 'seal',
        element: elements[idx % elements.length]!,
        isBoss: idx % 15 === 0,
      };
      drawCreature(spy.ctx, spec, 128, 128, size, 0);
      recentSpecs.push({ spec, size });

      // Periodically redraw battleSquad mid-flood to simulate active combat
      if (idx % 40 === 0) {
        for (const active of battleSquad) {
          drawCreature(spy.ctx, active, 128, 128, 128, idx * 0.05);
        }
      }
      idx += 1;
    }

    // 1. Active battle squad remained hot via LRU refresh -> 0 gradient rebuilds!
    const beforeHotCheck = spy.getTotalGradCalls();
    for (const active of battleSquad) {
      drawCreature(spy.ctx, active, 128, 128, 128, 1.5);
    }
    expect(spy.getTotalGradCalls()).toBe(beforeHotCheck);

    // 2. Last 15 flood creatures drawn right before/after crossing 512 MUST still be cached (proves no cache.clear())
    const tail = recentSpecs.slice(-15);
    const beforeTailCheck = spy.getTotalGradCalls();
    for (const entry of tail) {
      drawCreature(spy.ctx, entry.spec, 128, 128, entry.size, 0.4);
    }
    expect(spy.getTotalGradCalls()).toBe(beforeTailCheck);

    // 3. The very first cold creature from >600 gradients ago WAS evicted -> cache stays bounded at 512!
    const beforeColdCheck = spy.getTotalGradCalls();
    drawCreature(spy.ctx, coldSpec, 128, 128, 137, 0);
    expect(spy.getTotalGradCalls()).toBeGreaterThan(beforeColdCheck);
  });

  it('warms targetCtx gradientCache directly under a 0x0 clip with zero throwaway canvases and zero runtime rebuilds', () => {
    activeDom = installCanvasDom();
    disposeCreatureCaches();

    const stageSpy = createSpyCanvas2D();
    const sizes = [42, 64, 84, 128] as const;

    const warmed = prewarmCreatureRenderer(battleSquad, sizes, stageSpy.ctx);
    expect(warmed).toBe(battleSquad.length * sizes.length);
    // Zero throwaway offscreen canvases allocated when targetCtx is supplied
    expect(activeDom.createdCanvases).toHaveLength(0);
    // Visible bitmap untouched: every draw op happened inside a 0x0 clip and save/restore stayed balanced
    expect(stageSpy.getZeroClipCount()).toBeGreaterThanOrEqual(1);
    expect(stageSpy.getUnclippedDrawOpCalls()).toBe(0);
    expect(stageSpy.getSaveDepth()).toBe(0);
    expect(stageSpy.getTotalGradCalls()).toBeGreaterThan(0);

    // Subsequent runtime draws on stageCtx across ALL 4 species x 4 sizes create ZERO new gradients!
    const gradsAfterPrewarm = stageSpy.getTotalGradCalls();
    for (const spec of battleSquad) {
      for (const size of sizes) {
        drawCreature(stageSpy.ctx, spec, 200, 200, size, 0.35);
      }
    }
    expect(stageSpy.getTotalGradCalls()).toBe(gradsAfterPrewarm);
  });

  it('works with targetCtx even in non-DOM environments without requiring document', () => {
    disposeCreatureCaches();
    expect(typeof document).toBe('undefined');

    const targetSpy = createSpyCanvas2D();
    const warmed = prewarmCreatureRenderer(battleSquad, [42, 128], targetSpy.ctx);
    expect(warmed).toBe(battleSquad.length * 2);
    expect(targetSpy.getSaveDepth()).toBe(0);
    expect(targetSpy.getUnclippedDrawOpCalls()).toBe(0);

    const gradsAfterPrewarm = targetSpy.getTotalGradCalls();
    for (const spec of battleSquad) {
      drawCreature(targetSpy.ctx, spec, 100, 100, 42, 0.2);
      drawCreature(targetSpy.ctx, spec, 100, 100, 128, 0.2);
    }
    expect(targetSpy.getTotalGradCalls()).toBe(gradsAfterPrewarm);
  });

  it('runs only a single minimal offscreen pass (not 4 redundant sizes) for legacy 2-arg callers and releases scratch canvas cleanly', () => {
    activeDom = installCanvasDom();
    disposeCreatureCaches();

    const specsWithDuplicate: readonly CreatureRenderSpec[] = [
      ...battleSquad,
      // Duplicate spec with opposite facing must still dedupe
      { ...battleSquad[0]!, facing: 'left' },
    ];
    const warmed = prewarmCreatureRenderer(specsWithDuplicate, [42, 64, 84, 128]);

    // 4 unique specs x 1 minimal size pass = 4 (NOT 16!)
    expect(warmed).toBe(4);
    expect(activeDom.createdCanvases).toHaveLength(1);

    const scratch = activeDom.createdCanvases[0]!;
    // Sized for minimalSize=42 (ceil(42 * 1.15) = 49), NOT maxSize=128 (148)
    expect(scratch.maxWidth).toBe(Math.ceil(42 * 1.15));
    expect(scratch.maxHeight).toBe(Math.ceil(42 * 1.15));
    // Only 4 single-size offscreen draws, not 16
    expect(scratch.spy.getClearRectCalls()).toBe(4);
    // Released cleanly after prewarm
    expect(scratch.width).toBe(0);
    expect(scratch.height).toBe(0);
  });

  it('supports 1-arg prewarmCreatureRenderer(specs), preserves non-DOM 0 return without targetCtx, and guards invalid inputs', () => {
    // Non-DOM without targetCtx still returns 0
    expect(prewarmCreatureRenderer(battleSquad, [42, 128])).toBe(0);
    expect(prewarmCreatureRenderer(battleSquad)).toBe(0);

    activeDom = installCanvasDom();
    // Empty specs or invalid sizes cleanly return 0 without allocating canvases
    expect(prewarmCreatureRenderer([], [42, 64])).toBe(0);
    expect(prewarmCreatureRenderer(battleSquad, [])).toBe(0);
    expect(prewarmCreatureRenderer(battleSquad, [0, -16, Number.NaN])).toBe(0);
    expect(activeDom.createdCanvases).toHaveLength(0);

    // 1-arg call with DOM warms each unique spec once and releases scratch canvas
    const warmed1Arg = prewarmCreatureRenderer(battleSquad);
    expect(warmed1Arg).toBe(battleSquad.length);
    expect(activeDom.createdCanvases).toHaveLength(1);
    expect(activeDom.createdCanvases[0]!.width).toBe(0);
    expect(activeDom.createdCanvases[0]!.height).toBe(0);
  });

  it('strips hitFlash and undiscovered in targetCtx prewarm so sharedFlashScratch is never spawned and full-pass gradients are warmed', () => {
    activeDom = installCanvasDom();
    disposeCreatureCaches();

    const flashedSpecs: readonly CreatureRenderSpec[] = [
      {
        speciesId: 'r16_flash_ember',
        clan: 'ember',
        element: 'fire',
        hitFlash: 0.8,
        undiscovered: true,
      },
      {
        speciesId: 'r16_flash_seal',
        clan: 'seal',
        element: 'earth',
        hitFlash: 0.8,
      },
    ];

    const stageSpy = createSpyCanvas2D();
    const warmedTarget = prewarmCreatureRenderer(flashedSpecs, [64, 128], stageSpy.ctx);
    expect(warmedTarget).toBe(4);
    expect(activeDom.createdCanvases).toHaveLength(0);
    expect(stageSpy.getTotalGradCalls()).toBeGreaterThan(0);

    // Subsequent discovered, non-flashing drawCreature calls must hit prewarmed targetCtx gradients with 0 rebuilds
    const gradsAfterTargetPrewarm = stageSpy.getTotalGradCalls();
    for (const spec of flashedSpecs) {
      const normalSpec: CreatureRenderSpec = {
        speciesId: spec.speciesId,
        clan: spec.clan,
        element: spec.element,
      };
      drawCreature(stageSpy.ctx, normalSpec, 100, 100, 64, 0.2);
      drawCreature(stageSpy.ctx, normalSpec, 100, 100, 128, 0.2);
    }
    expect(stageSpy.getTotalGradCalls()).toBe(gradsAfterTargetPrewarm);
  });

  it('strips hitFlash and undiscovered in fallback no-targetCtx prewarm so sharedFlashScratch is never spawned or leaked', () => {
    activeDom = installCanvasDom();
    disposeCreatureCaches();

    const flashedSpecs: readonly CreatureRenderSpec[] = [
      {
        speciesId: 'r16_fallback_flash_ember',
        clan: 'ember',
        element: 'fire',
        hitFlash: 0.8,
        undiscovered: true,
      },
      {
        speciesId: 'r16_fallback_flash_seal',
        clan: 'seal',
        element: 'earth',
        hitFlash: 0.8,
      },
    ];

    const warmedFallback = prewarmCreatureRenderer(flashedSpecs, [42, 64, 128]);
    expect(warmedFallback).toBe(2);
    // Must allocate ONLY the single temporary scratch canvas (zeroed on exit), NEVER sharedFlashScratch!
    expect(activeDom.createdCanvases).toHaveLength(1);
    const scratch = activeDom.createdCanvases[0]!;
    expect(scratch.width).toBe(0);
    expect(scratch.height).toBe(0);
    // Full-pass gradients were exercised on scratch (undiscovered: true would skip ink/jade/rim gradients)
    expect(scratch.spy.getTotalGradCalls()).toBeGreaterThan(0);
  });

  it('enforces MAX_CACHED_GRADIENTS_PER_CTX >= 512 and single-entry eviction (no cache.clear()) in src/render/creatures.ts', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../src/render/creatures.ts'), 'utf8');
    const maxMatch = /const\s+MAX_CACHED_GRADIENTS_PER_CTX\s*=\s*(\d+)/.exec(src);
    expect(maxMatch).not.toBeNull();
    expect(Number(maxMatch![1])).toBeGreaterThanOrEqual(512);

    const fnStart = src.indexOf('function storeCachedGradient(');
    expect(fnStart).toBeGreaterThan(-1);
    const fnEnd = src.indexOf('\nfunction ', fnStart + 1);
    const fnSlice = src.slice(fnStart, fnEnd > fnStart ? fnEnd : fnStart + 900);
    expect(fnSlice).not.toMatch(/cache\.clear\s*\(\s*\)/);
    expect(fnSlice).toContain('cache.keys().next().value');
    expect(src).toContain('function lookupCachedGradient(');
  });
});
