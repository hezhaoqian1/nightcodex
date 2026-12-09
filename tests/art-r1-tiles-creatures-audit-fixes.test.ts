import { afterEach, describe, expect, it } from 'vitest';

import {
  disposeCreatureCaches,
  drawCreature,
  prewarmCreatureRenderer,
  type CreatureRenderSpec,
} from '../src/render/creatures';
import type { FloorNumber } from '../src/render/floorThemes';
import {
  disposeTileCaches,
  drawDungeonViewport,
  drawPlayerToken,
  type DungeonRenderCell,
  type DungeonRenderView,
} from '../src/render/tiles';

interface DrawImageRecord {
  readonly image: unknown;
  readonly width: number;
  readonly height: number;
}

interface AuditCanvasMockOptions {
  readonly omitCreateRadialGradient?: boolean;
  readonly omitSetTransform?: boolean;
  readonly omitDrawImage?: boolean;
  readonly getTransformMode?: 'identity' | 'null' | 'undefined' | 'throw';
}

interface AuditCanvasMock {
  readonly ctx: CanvasRenderingContext2D;
  readonly drawOps: string[];
  readonly drawImages: DrawImageRecord[];
  readonly getSaveDepth: () => number;
  readonly getMinSaveDepth: () => number;
  readonly getRadialGradientCalls: () => number;
  readonly resetCounts: () => void;
}

interface TrackedMockCanvas {
  width: number;
  height: number;
  getContext: (kind: string) => CanvasRenderingContext2D | null;
}

function createAuditCanvasMock(opts: AuditCanvasMockOptions = {}): AuditCanvasMock {
  const drawOps: string[] = [];
  const drawImages: DrawImageRecord[] = [];
  let saveDepth = 0;
  let minSaveDepth = 0;
  let radialGradientCalls = 0;

  const noop = (): void => {};
  const grad = { addColorStop: noop };

  const raw: Record<string, unknown> = {
    fillStyle: '#12192B',
    strokeStyle: '#12192B',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    lineDashOffset: 0,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    font: '600 12px sans-serif',
    textAlign: 'left',
    textBaseline: 'middle',
    save: () => {
      saveDepth += 1;
    },
    restore: () => {
      saveDepth -= 1;
      if (saveDepth < minSaveDepth) {
        minSaveDepth = saveDepth;
      }
    },
    translate: noop,
    scale: noop,
    rotate: noop,
    resetTransform: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    quadraticCurveTo: noop,
    bezierCurveTo: noop,
    arc: noop,
    ellipse: noop,
    rect: noop,
    clip: noop,
    clearRect: noop,
    setLineDash: noop,
    createLinearGradient: () => grad,
    fill: () => {
      drawOps.push('fill');
    },
    stroke: () => {
      drawOps.push('stroke');
    },
    fillRect: () => {
      drawOps.push('fillRect');
    },
    strokeRect: () => {
      drawOps.push('strokeRect');
    },
    fillText: () => {
      drawOps.push('fillText');
    },
    strokeText: () => {
      drawOps.push('strokeText');
    },
    measureText: (text: string) => ({ width: text.length * 8 }),
  };

  if (!opts.omitCreateRadialGradient) {
    raw.createRadialGradient = () => {
      radialGradientCalls += 1;
      return grad;
    };
  }

  if (!opts.omitSetTransform) {
    raw.setTransform = noop;
  }

  if (!opts.omitDrawImage) {
    raw.drawImage = (image: unknown) => {
      const sized = image as { width?: number; height?: number } | null;
      drawImages.push({
        image,
        width: typeof sized?.width === 'number' ? sized.width : -1,
        height: typeof sized?.height === 'number' ? sized.height : -1,
      });
      drawOps.push('drawImage');
    };
  }

  const tfMode = opts.getTransformMode ?? 'identity';
  if (tfMode === 'identity') {
    raw.getTransform = () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
  } else if (tfMode === 'null') {
    raw.getTransform = () => null;
  } else if (tfMode === 'undefined') {
    raw.getTransform = () => undefined;
  } else if (tfMode === 'throw') {
    raw.getTransform = () => {
      throw new Error('injected-getTransform-failure');
    };
  }

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    drawOps,
    drawImages,
    getSaveDepth: () => saveDepth,
    getMinSaveDepth: () => minSaveDepth,
    getRadialGradientCalls: () => radialGradientCalls,
    resetCounts: () => {
      drawOps.length = 0;
      drawImages.length = 0;
      radialGradientCalls = 0;
    },
  };
}

let savedDocumentDescriptor: PropertyDescriptor | undefined;
let documentPatched = false;

function installDocument(value: unknown): void {
  if (!documentPatched) {
    savedDocumentDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');
    documentPatched = true;
  }
  Object.defineProperty(globalThis, 'document', {
    value,
    configurable: true,
    writable: true,
  });
}

afterEach(() => {
  disposeTileCaches();
  disposeCreatureCaches();
  if (documentPatched) {
    if (savedDocumentDescriptor === undefined) {
      Reflect.deleteProperty(globalThis, 'document');
    } else {
      Object.defineProperty(globalThis, 'document', savedDocumentDescriptor);
    }
    savedDocumentDescriptor = undefined;
    documentPatched = false;
  }
});

function makeEmptyDungeon(floor: FloorNumber = 1): DungeonRenderView {
  return {
    width: 0,
    height: 0,
    floor,
    playerX: 0,
    playerY: 0,
    cells: [],
  };
}

function makeSmallDungeon(floor: FloorNumber = 1, toggleVis = false): DungeonRenderView {
  const cells: DungeonRenderCell[] = [];
  for (let y = 0; y < 5; y += 1) {
    for (let x = 0; x < 5; x += 1) {
      const isWall = x === 0 || y === 0 || x === 4 || y === 4;
      cells.push({
        x,
        y,
        walkable: !isWall,
        fog: toggleVis && x === 1 && y === 1 ? 'explored' : 'visible',
        marker: x === 3 && y === 2 ? 'exit' : 'none',
        hasLantern: (x === 1 && y === 2) || (x === 2 && y === 0),
      });
    }
  }
  return {
    width: 5,
    height: 5,
    floor,
    playerX: 2,
    playerY: 2,
    cells,
  };
}

function makeFlashingSpec(): CreatureRenderSpec {
  return {
    speciesId: 'audit_flash_corrode_01',
    clan: 'corrode',
    element: 'water',
    facing: 'right',
    isBoss: false,
    hitFlash: 0.75,
  };
}

describe('Audit fixes for tiles.ts & creatures.ts (fe52a5fd)', () => {
  describe('[P1-1] document === null and missing createElement guards', () => {
    it('tiles.ts: drawPlayerToken (getLanternGlowSprite) handles document === null without throwing and falls back to direct radial gradient', () => {
      installDocument(null);
      const mock = createAuditCanvasMock();

      expect(() => drawPlayerToken(mock.ctx, 120, 120, 48, 0.25)).not.toThrow();
      expect(mock.getSaveDepth()).toBe(0);
      expect(mock.getMinSaveDepth()).toBe(0);
      expect(mock.drawImages).toHaveLength(0);
      expect(mock.getRadialGradientCalls()).toBeGreaterThanOrEqual(1);
      expect(mock.drawOps.length).toBeGreaterThan(0);
    });

    it('tiles.ts: drawViewportVignette handles document === null without throwing and falls back to direct radial gradient', () => {
      installDocument(null);
      const mock = createAuditCanvasMock();

      expect(() => drawDungeonViewport(mock.ctx, makeEmptyDungeon(1), 640, 480, 0)).not.toThrow();
      expect(mock.getSaveDepth()).toBe(0);
      expect(mock.getMinSaveDepth()).toBe(0);
      expect(mock.drawImages).toHaveLength(0);
      expect(mock.getRadialGradientCalls()).toBe(1);
    });

    it('tiles.ts: drawDungeonViewport (canUseStaticViewportCache + full dungeon pass) handles document === null without throwing', () => {
      installDocument(null);
      const mock = createAuditCanvasMock();

      expect(() => drawDungeonViewport(mock.ctx, makeSmallDungeon(1), 640, 480, 0.3)).not.toThrow();
      expect(mock.getSaveDepth()).toBe(0);
      expect(mock.getMinSaveDepth()).toBe(0);
      expect(mock.drawImages).toHaveLength(0);
      expect(mock.drawOps.length).toBeGreaterThan(20);
    });

    it('creatures.ts: drawCreature with hitFlash falls back cleanly to vector flash when document === null', () => {
      installDocument(null);
      const mock = createAuditCanvasMock();

      expect(() => drawCreature(mock.ctx, makeFlashingSpec(), 64, 64, 96, 0.2)).not.toThrow();
      expect(mock.getSaveDepth()).toBe(0);
      expect(mock.getMinSaveDepth()).toBe(0);
      expect(mock.drawImages).toHaveLength(0);
      expect(mock.drawOps.length).toBeGreaterThan(5);
    });

    it('creatures.ts: drawCreature with hitFlash falls back cleanly to vector flash when document === {} (missing createElement)', () => {
      installDocument({});
      const mock = createAuditCanvasMock();

      expect(() => drawCreature(mock.ctx, makeFlashingSpec(), 64, 64, 96, 0.2)).not.toThrow();
      expect(mock.getSaveDepth()).toBe(0);
      expect(mock.getMinSaveDepth()).toBe(0);
      expect(mock.drawImages).toHaveLength(0);
      expect(mock.drawOps.length).toBeGreaterThan(5);
    });

    it('creatures.ts: prewarmCreatureRenderer returns 0 without throwing when document === null', () => {
      installDocument(null);

      let warmed = -1;
      expect(() => {
        warmed = prewarmCreatureRenderer([makeFlashingSpec()], [64]);
      }).not.toThrow();
      expect(warmed).toBe(0);
    });
  });

  describe('[P1-3] tiles.ts vignette cache corruption & unzeroed abandoned canvases', () => {
    it('drawViewportVignette refuses to cache a blank canvas when vCtx lacks createRadialGradient, zeroes canvas, and falls back to ctx', () => {
      const createdCanvases: TrackedMockCanvas[] = [];
      installDocument({
        createElement: () => {
          const incompleteVignetteCtx = createAuditCanvasMock({ omitCreateRadialGradient: true });
          const canvas: TrackedMockCanvas = {
            width: 0,
            height: 0,
            getContext: (kind: string) => (kind === '2d' ? incompleteVignetteCtx.ctx : null),
          };
          createdCanvases.push(canvas);
          return canvas;
        },
      });

      const main = createAuditCanvasMock();
      drawDungeonViewport(main.ctx, makeEmptyDungeon(1), 1280, 720, 0);

      expect(createdCanvases).toHaveLength(1);
      expect(createdCanvases[0]!.width).toBe(0);
      expect(createdCanvases[0]!.height).toBe(0);
      expect(main.drawImages).toHaveLength(0);
      expect(main.getRadialGradientCalls()).toBe(1);

      // Second frame must still fall back directly (must NOT blit a blank cached canvas)
      main.resetCounts();
      drawDungeonViewport(main.ctx, makeEmptyDungeon(1), 1280, 720, 0);
      expect(main.drawImages).toHaveLength(0);
      expect(main.getRadialGradientCalls()).toBe(1);
      expect(main.getSaveDepth()).toBe(0);
    });

    it('drawViewportVignette resize (1280x720 -> 1024x640) with null, incomplete, or throwing getContext zeroes canvas, clears stale cache, and never blits wiped buffer on return to 1280x720', () => {
      for (const failureMode of ['null', 'no-radial-grad', 'throw'] as const) {
        disposeTileCaches();
        const createdCanvases: TrackedMockCanvas[] = [];
        let failNextGetContext = false;

        installDocument({
          createElement: () => {
            const fullVCtx = createAuditCanvasMock();
            const noGradVCtx = createAuditCanvasMock({ omitCreateRadialGradient: true });
            const canvas: TrackedMockCanvas = {
              width: 0,
              height: 0,
              getContext: (kind: string) => {
                if (kind !== '2d') return null;
                if (failNextGetContext) {
                  if (failureMode === 'null') return null;
                  if (failureMode === 'no-radial-grad') return noGradVCtx.ctx;
                  throw new Error('vignette-getContext-lost');
                }
                return fullVCtx.ctx;
              },
            };
            createdCanvases.push(canvas);
            return canvas;
          },
        });

        const main = createAuditCanvasMock();

        // Frame 1: populate valid 1280x720 vignette cache
        drawDungeonViewport(main.ctx, makeEmptyDungeon(1), 1280, 720, 0);
        expect(createdCanvases).toHaveLength(1);
        expect(createdCanvases[0]!.width).toBe(1280);
        expect(createdCanvases[0]!.height).toBe(720);
        expect(main.drawImages).toHaveLength(1);
        expect(main.getRadialGradientCalls()).toBe(0);

        // Frame 2: resize to 1024x640 while getContext fails -> must zero canvas, clear cache, fall back directly
        main.resetCounts();
        failNextGetContext = true;
        expect(() => drawDungeonViewport(main.ctx, makeEmptyDungeon(1), 1024, 640, 0)).not.toThrow();
        expect(createdCanvases[0]!.width, `${failureMode}: abandoned resized canvas width`).toBe(0);
        expect(createdCanvases[0]!.height, `${failureMode}: abandoned resized canvas height`).toBe(0);
        expect(main.drawImages, `${failureMode}: must not blit failed resize canvas`).toHaveLength(0);
        expect(main.getRadialGradientCalls(), `${failureMode}: must fall back to ctx gradient`).toBe(1);

        // Frame 3: return to 1280x720 while getContext still fails -> must NOT hit stale 1280x720 cache or blit wiped canvas
        main.resetCounts();
        expect(() => drawDungeonViewport(main.ctx, makeEmptyDungeon(1), 1280, 720, 0)).not.toThrow();
        expect(main.drawImages, `${failureMode}: must not blit stale wiped canvas on 1280x720`).toHaveLength(0);
        expect(main.getRadialGradientCalls(), `${failureMode}: must fall back directly on 1280x720`).toBe(1);
        for (const c of createdCanvases) {
          expect(c.width).toBe(0);
          expect(c.height).toBe(0);
        }
        expect(main.getSaveDepth()).toBe(0);
      }
    });

    it('getLanternGlowSprite zeroes abandoned 128x128 canvas when getContext returns null or lacks createRadialGradient', () => {
      for (const mode of ['null', 'no-radial-grad'] as const) {
        disposeTileCaches();
        const createdCanvases: TrackedMockCanvas[] = [];
        installDocument({
          createElement: () => {
            const noGradCtx = createAuditCanvasMock({ omitCreateRadialGradient: true });
            const canvas: TrackedMockCanvas = {
              width: 0,
              height: 0,
              getContext: (kind: string) => {
                if (kind !== '2d') return null;
                return mode === 'null' ? null : noGradCtx.ctx;
              },
            };
            createdCanvases.push(canvas);
            return canvas;
          },
        });

        const main = createAuditCanvasMock();
        expect(() => drawPlayerToken(main.ctx, 120, 120, 48, 0.25)).not.toThrow();
        expect(createdCanvases).toHaveLength(1);
        expect(createdCanvases[0]!.width, `${mode}: sprite canvas width must be zeroed`).toBe(0);
        expect(createdCanvases[0]!.height, `${mode}: sprite canvas height must be zeroed`).toBe(0);
        expect(main.drawImages).toHaveLength(0);
        expect(main.getRadialGradientCalls()).toBeGreaterThanOrEqual(1);
        expect(main.getSaveDepth()).toBe(0);
      }
    });

    it('drawDungeonViewport zeroes abandoned staticCanvas when staticCanvas.getContext("2d") returns null (initial & after cache invalidation)', () => {
      // Sub-case A: initial staticCanvas getContext('2d') returns null
      const createdInitial: TrackedMockCanvas[] = [];
      installDocument({
        createElement: () => {
          const canvas: TrackedMockCanvas = {
            width: 0,
            height: 0,
            getContext: () => null,
          };
          createdInitial.push(canvas);
          return canvas;
        },
      });

      const mainA = createAuditCanvasMock();
      expect(() => drawDungeonViewport(mainA.ctx, makeSmallDungeon(1), 640, 480, 0.2)).not.toThrow();
      expect(createdInitial.length).toBeGreaterThanOrEqual(1);
      for (const c of createdInitial) {
        expect(c.width).toBe(0);
        expect(c.height).toBe(0);
      }
      expect(mainA.drawImages).toHaveLength(0);
      expect(mainA.drawOps.length).toBeGreaterThan(20);
      expect(mainA.getSaveDepth()).toBe(0);

      // Sub-case B: Frame 1 succeeds, Frame 2 content changes at same viewport size & getContext('2d') returns null
      disposeTileCaches();
      const createdReuse: TrackedMockCanvas[] = [];
      let staticFail = false;
      installDocument({
        createElement: () => {
          const idx = createdReuse.length;
          const offscreenCtx = createAuditCanvasMock();
          const canvas: TrackedMockCanvas = {
            width: 0,
            height: 0,
            getContext: (kind: string) => {
              if (kind !== '2d') return null;
              if (idx === 0 && staticFail) return null;
              return offscreenCtx.ctx;
            },
          };
          createdReuse.push(canvas);
          return canvas;
        },
      });

      const mainB = createAuditCanvasMock();
      drawDungeonViewport(mainB.ctx, makeSmallDungeon(1, false), 640, 480, 0);
      expect(createdReuse[0]!.width).toBeGreaterThan(640);
      expect(createdReuse[0]!.height).toBeGreaterThan(480);

      // Mutate cell fog at same viewport dimensions while staticCanvas.getContext returns null
      staticFail = true;
      expect(() => drawDungeonViewport(mainB.ctx, makeSmallDungeon(1, true), 640, 480, 0)).not.toThrow();
      expect(createdReuse[0]!.width).toBe(0);
      expect(createdReuse[0]!.height).toBe(0);

      // Frame 3 with same dungeon must NOT blit the zeroed 0x0 static canvas
      mainB.resetCounts();
      expect(() => drawDungeonViewport(mainB.ctx, makeSmallDungeon(1, true), 640, 480, 0)).not.toThrow();
      expect(
        mainB.drawImages.some((rec) => rec.image === createdReuse[0] && (rec.width === 0 || rec.height === 0)),
      ).toBe(false);
      expect(mainB.getSaveDepth()).toBe(0);
    });
  });

  describe('[P2-3] creatures.ts getTransform, setTransform & prewarm scratch cleanup', () => {
    it('tryDrawWithSourceAtopFlash catches throwing ctx.getTransform() and falls back cleanly to vector flash', () => {
      installDocument({
        createElement: () => {
          const sMock = createAuditCanvasMock();
          return {
            width: 0,
            height: 0,
            getContext: (kind: string) => (kind === '2d' ? sMock.ctx : null),
          };
        },
      });

      const main = createAuditCanvasMock({ getTransformMode: 'throw' });
      expect(() => drawCreature(main.ctx, makeFlashingSpec(), 64, 64, 96, 0.2)).not.toThrow();
      expect(main.getSaveDepth()).toBe(0);
      expect(main.getMinSaveDepth()).toBe(0);
      expect(main.drawImages).toHaveLength(0);
      expect(main.drawOps.length).toBeGreaterThan(5);
    });

    it('tryDrawWithSourceAtopFlash guards null and undefined ctx.getTransform() results and renders source-atop flash at 1x scale', () => {
      for (const tfMode of ['null', 'undefined'] as const) {
        disposeCreatureCaches();
        installDocument({
          createElement: () => {
            const sMock = createAuditCanvasMock();
            return {
              width: 0,
              height: 0,
              getContext: (kind: string) => (kind === '2d' ? sMock.ctx : null),
            };
          },
        });

        const main = createAuditCanvasMock({ getTransformMode: tfMode });
        expect(() => drawCreature(main.ctx, makeFlashingSpec(), 64, 64, 96, 0.2)).not.toThrow();
        expect(main.getSaveDepth()).toBe(0);
        expect(main.getMinSaveDepth()).toBe(0);
        expect(main.drawImages).toHaveLength(1);
      }
    });

    it('tryDrawWithSourceAtopFlash guards missing sCtx.setTransform, zeroes scratch, and falls back to vector flash', () => {
      const createdScratch: TrackedMockCanvas[] = [];
      installDocument({
        createElement: () => {
          const noSetTransformMock = createAuditCanvasMock({ omitSetTransform: true });
          const canvas: TrackedMockCanvas = {
            width: 0,
            height: 0,
            getContext: (kind: string) => (kind === '2d' ? noSetTransformMock.ctx : null),
          };
          createdScratch.push(canvas);
          return canvas;
        },
      });

      const main = createAuditCanvasMock();
      expect(() => drawCreature(main.ctx, makeFlashingSpec(), 64, 64, 96, 0.2)).not.toThrow();
      expect(main.getSaveDepth()).toBe(0);
      expect(main.getMinSaveDepth()).toBe(0);
      expect(main.drawImages).toHaveLength(0);
      expect(main.drawOps.length).toBeGreaterThan(5);
      expect(createdScratch).toHaveLength(1);
      expect(createdScratch[0]!.width).toBe(0);
      expect(createdScratch[0]!.height).toBe(0);
    });

    it('prewarmCreatureRenderer zeroes dim x dim scratch canvas in finally when scratch.getContext("2d") throws', () => {
      const createdScratch: TrackedMockCanvas[] = [];
      installDocument({
        createElement: () => {
          const canvas: TrackedMockCanvas = {
            width: 0,
            height: 0,
            getContext: () => {
              throw new Error('injected-prewarm-getContext-failure');
            },
          };
          createdScratch.push(canvas);
          return canvas;
        },
      });

      expect(() => prewarmCreatureRenderer([makeFlashingSpec()], [64])).toThrow(
        'injected-prewarm-getContext-failure',
      );
      expect(createdScratch).toHaveLength(1);
      expect(createdScratch[0]!.width).toBe(0);
      expect(createdScratch[0]!.height).toBe(0);
    });
  });
});
