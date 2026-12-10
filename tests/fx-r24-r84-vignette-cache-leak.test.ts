import { describe, expect, it } from 'vitest';
import { BattleVfxDirector } from '../src/render/vfx';

interface StubCanvas {
  width: number;
  height: number;
  getContext?: (kind: string) => unknown;
}

interface BossVignetteCacheEntry {
  canvas: StubCanvas;
  w: number;
  h: number;
}

interface DirectorVignetteInternals {
  bossVignetteCache: BossVignetteCacheEntry | null;
  bossVignetteCacheUnavailable?: boolean;
}

function getVignetteInternals(director: BattleVfxDirector): DirectorVignetteInternals {
  return director as unknown as DirectorVignetteInternals;
}

function withFakeDocument(createCanvas: () => unknown, run: () => void): void {
  const prevDocDesc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const fakeDocument = {
    createElement(tag: string): unknown {
      if (tag.toLowerCase() === 'canvas') {
        return createCanvas();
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
    run();
  } finally {
    if (prevDocDesc) {
      Object.defineProperty(globalThis, 'document', prevDocDesc);
    } else {
      Reflect.deleteProperty(globalThis, 'document');
    }
  }
}

describe('R84-2 [P1]: ensureBossVignetteCache offscreen canvas leak & unavailable latch', () => {
  it('latches unavailable after 1st null 2D context failure, zeroes offscreen canvas backing store, and preserves latch across clear(false)', () => {
    const created: StubCanvas[] = [];
    withFakeDocument(
      () => {
        const canvas: StubCanvas = {
          width: 0,
          height: 0,
          getContext: () => null,
        };
        created.push(canvas);
        return canvas;
      },
      () => {
        const vfx = new BattleVfxDirector();
        const internals = getVignetteInternals(vfx);

        for (let i = 0; i < 5; i += 1) {
          vfx.prewarm(1280, 720);
        }

        expect(created.length).toBeLessThanOrEqual(1);
        expect(created).toHaveLength(1);
        expect(created[0]?.width).toBe(0);
        expect(created[0]?.height).toBe(0);
        expect(internals.bossVignetteCache).toBeNull();

        // Regular battle clear(false) keeps the unavailable latch intact.
        vfx.clear(false);
        vfx.prewarm(1280, 720);
        vfx.prewarm(1280, 720);
        expect(created).toHaveLength(1);
        expect(internals.bossVignetteCache).toBeNull();
      },
    );
  });

  it('latches unavailable and zeroes offscreen canvas when 2D context lacks createRadialGradient', () => {
    const created: StubCanvas[] = [];
    withFakeDocument(
      () => {
        const canvas: StubCanvas = {
          width: 0,
          height: 0,
          getContext: (kind: string) =>
            kind === '2d'
              ? {
                  fillStyle: '',
                  clearRect() {},
                  fillRect() {},
                }
              : null,
        };
        created.push(canvas);
        return canvas;
      },
      () => {
        const vfx = new BattleVfxDirector();
        const internals = getVignetteInternals(vfx);

        for (let i = 0; i < 5; i += 1) {
          vfx.prewarm(1280, 720);
        }

        expect(created.length).toBeLessThanOrEqual(1);
        expect(created).toHaveLength(1);
        expect(created[0]?.width).toBe(0);
        expect(created[0]?.height).toBe(0);
        expect(internals.bossVignetteCache).toBeNull();
      },
    );
  });

  it('zeroes existing cached canvas, clears bossVignetteCache, and latches unavailable when a subsequent resize fails 2D context/gradient', () => {
    const created: StubCanvas[] = [];
    let allowGradient = true;
    withFakeDocument(
      () => {
        const canvas: StubCanvas = {
          width: 0,
          height: 0,
          getContext: (kind: string) => {
            if (kind !== '2d') return null;
            if (!allowGradient) {
              return {
                fillStyle: '',
                clearRect() {},
                fillRect() {},
              };
            }
            return {
              fillStyle: '',
              clearRect() {},
              fillRect() {},
              createRadialGradient() {
                return { addColorStop() {} };
              },
            };
          },
        };
        created.push(canvas);
        return canvas;
      },
      () => {
        const vfx = new BattleVfxDirector();
        const internals = getVignetteInternals(vfx);

        vfx.prewarm(1280, 720);
        expect(created).toHaveLength(1);
        expect(internals.bossVignetteCache).not.toBeNull();
        expect(created[0]?.width).toBe(1280);
        expect(created[0]?.height).toBe(720);

        allowGradient = false;
        vfx.prewarm(960, 540);
        vfx.prewarm(960, 540);

        expect(created).toHaveLength(1);
        expect(created[0]?.width).toBe(0);
        expect(created[0]?.height).toBe(0);
        expect(internals.bossVignetteCache).toBeNull();
      },
    );
  });

  it('guards missing getContext and throwing getContext/createRadialGradient without leaking backing store or throwing', () => {
    const scenarios: readonly {
      readonly name: string;
      readonly makeCanvas: () => StubCanvas;
    }[] = [
      {
        name: 'missing getContext method',
        makeCanvas: () => ({ width: 0, height: 0 }),
      },
      {
        name: 'throwing getContext',
        makeCanvas: () => ({
          width: 0,
          height: 0,
          getContext: () => {
            throw new Error('context lost');
          },
        }),
      },
      {
        name: 'throwing createRadialGradient',
        makeCanvas: () => ({
          width: 0,
          height: 0,
          getContext: (kind: string) =>
            kind === '2d'
              ? {
                  fillStyle: '',
                  clearRect() {},
                  fillRect() {},
                  createRadialGradient() {
                    throw new Error('gradient unsupported');
                  },
                }
              : null,
        }),
      },
    ];

    for (const scenario of scenarios) {
      const created: StubCanvas[] = [];
      withFakeDocument(
        () => {
          const canvas = scenario.makeCanvas();
          created.push(canvas);
          return canvas;
        },
        () => {
          const vfx = new BattleVfxDirector();
          const internals = getVignetteInternals(vfx);

          for (let i = 0; i < 4; i += 1) {
            expect(() => vfx.prewarm(1280, 720), scenario.name).not.toThrow();
          }

          expect(created, scenario.name).toHaveLength(1);
          expect(created[0]?.width, scenario.name).toBe(0);
          expect(created[0]?.height, scenario.name).toBe(0);
          expect(internals.bossVignetteCache, scenario.name).toBeNull();
        },
      );
    }
  });

  it('clear(true) resets the unavailable latch so later prewarm succeeds cleanly, and subsequent clear(true) zeroes and releases the cached canvas', () => {
    const created: StubCanvas[] = [];
    let contextHealthy = false;
    let radialGradientCalls = 0;
    let fillRectCalls = 0;

    withFakeDocument(
      () => {
        const canvas: StubCanvas = {
          width: 0,
          height: 0,
          getContext: (kind: string) => {
            if (kind !== '2d' || !contextHealthy) return null;
            return {
              fillStyle: '',
              clearRect() {},
              fillRect() {
                fillRectCalls += 1;
              },
              createRadialGradient() {
                radialGradientCalls += 1;
                return { addColorStop() {} };
              },
            };
          },
        };
        created.push(canvas);
        return canvas;
      },
      () => {
        const vfx = new BattleVfxDirector();
        const internals = getVignetteInternals(vfx);

        // 1. First attempts fail and latch unavailable after 1 canvas.
        vfx.prewarm(1280, 720);
        vfx.prewarm(1280, 720);
        expect(created).toHaveLength(1);
        expect(created[0]?.width).toBe(0);
        expect(created[0]?.height).toBe(0);
        expect(internals.bossVignetteCache).toBeNull();

        // 2. Environment recovers, but latch stays set across clear(false).
        contextHealthy = true;
        vfx.clear(false);
        vfx.prewarm(1280, 720);
        expect(created).toHaveLength(1);
        expect(internals.bossVignetteCache).toBeNull();
        expect(radialGradientCalls).toBe(0);

        // 3. clear(true) resets the unavailable latch so prewarm now succeeds & caches cleanly.
        vfx.clear(true);
        vfx.prewarm(1280, 720);
        expect(created).toHaveLength(2);
        expect(radialGradientCalls).toBe(1);
        expect(fillRectCalls).toBe(1);
        expect(internals.bossVignetteCache).not.toBeNull();
        expect(internals.bossVignetteCache?.w).toBe(1280);
        expect(internals.bossVignetteCache?.h).toBe(720);
        expect(created[1]?.width).toBe(1280);
        expect(created[1]?.height).toBe(720);

        // Idempotent prewarm at same dimensions reuses cache without new allocation.
        vfx.prewarm(1280, 720);
        expect(created).toHaveLength(2);
        expect(radialGradientCalls).toBe(1);

        // 4. clear(true) zeroes and releases the cached canvas.
        vfx.clear(true);
        expect(created[1]?.width).toBe(0);
        expect(created[1]?.height).toBe(0);
        expect(internals.bossVignetteCache).toBeNull();
      },
    );
  });
});
