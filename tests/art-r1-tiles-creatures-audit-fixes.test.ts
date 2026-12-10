import { afterEach, describe, expect, it } from 'vitest';

import {
  disposeCreatureCaches,
  drawCreature,
  prewarmCreatureRenderer,
  type CreatureRenderSpec,
} from '../src/render/creatures';
import { FLOOR_THEMES, type FloorNumber } from '../src/render/floorThemes';
import { PALETTE } from '../src/render/palette';
import {
  disposeTileCaches,
  drawCorridorDepthPass,
  drawDungeonTile,
  drawDungeonViewport,
  drawPatrolLanternBeacon,
  drawPlayerToken,
  type DungeonRenderCell,
  type DungeonRenderView,
} from '../src/render/tiles';

interface DrawImageRecord {
  readonly image: unknown;
  readonly width: number;
  readonly height: number;
  readonly dx: number | undefined;
  readonly dy: number | undefined;
  readonly dw: number | undefined;
  readonly dh: number | undefined;
}

interface DrawCompositeRecord {
  readonly op: 'fill' | 'stroke' | 'fillRect';
  readonly composite: string;
  readonly alpha: number;
}

interface AuditCanvasMockOptions {
  readonly omitCreateRadialGradient?: boolean;
  readonly nullCreateRadialGradient?: boolean;
  readonly malformedCreateRadialGradient?: boolean;
  readonly throwOnCreateRadialGradient?: boolean;
  readonly throwOnRadialAddColorStop?: boolean;
  readonly omitCreateLinearGradient?: boolean;
  readonly nullCreateLinearGradient?: boolean;
  readonly malformedCreateLinearGradient?: boolean;
  readonly throwOnCreateLinearGradient?: boolean;
  readonly throwOnLinearAddColorStop?: boolean;
  readonly omitSetTransform?: boolean;
  readonly omitDrawImage?: boolean;
  readonly omitClearRect?: boolean;
  readonly omitSave?: boolean;
  readonly omitRestore?: boolean;
  readonly omitFillRect?: boolean;
  readonly omitTranslate?: boolean;
  readonly throwOnDrawImage?: boolean;
  readonly throwOnFillRect?: boolean;
  readonly throwOnClearRect?: boolean;
  readonly getTransformMode?: 'identity' | 'null' | 'undefined' | 'throw';
}

interface AuditCanvasMock {
  readonly ctx: CanvasRenderingContext2D;
  readonly drawOps: string[];
  readonly drawImages: DrawImageRecord[];
  readonly fillStyles: unknown[];
  readonly drawComposites: DrawCompositeRecord[];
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
  const fillStyles: unknown[] = [];
  const drawComposites: DrawCompositeRecord[] = [];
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
    setLineDash: noop,
    fill: () => {
      fillStyles.push(raw.fillStyle);
      drawComposites.push({
        op: 'fill',
        composite: String(raw.globalCompositeOperation),
        alpha: Number(raw.globalAlpha),
      });
      drawOps.push('fill');
    },
    stroke: () => {
      drawComposites.push({
        op: 'stroke',
        composite: String(raw.globalCompositeOperation),
        alpha: Number(raw.globalAlpha),
      });
      drawOps.push('stroke');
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

  if (!opts.omitSave) {
    raw.save = () => {
      saveDepth += 1;
    };
  }
  if (!opts.omitRestore) {
    raw.restore = () => {
      saveDepth -= 1;
      if (saveDepth < minSaveDepth) {
        minSaveDepth = saveDepth;
      }
    };
  }
  if (!opts.omitTranslate) {
    raw.translate = noop;
  }
  if (!opts.omitClearRect) {
    raw.clearRect = () => {
      if (opts.throwOnClearRect) {
        throw new Error('injected-clearRect-failure');
      }
    };
  }
  if (!opts.omitFillRect) {
    raw.fillRect = () => {
      if (opts.throwOnFillRect) {
        throw new Error('injected-fillRect-failure');
      }
      drawComposites.push({
        op: 'fillRect',
        composite: String(raw.globalCompositeOperation),
        alpha: Number(raw.globalAlpha),
      });
      drawOps.push('fillRect');
    };
  }

  if (!opts.omitCreateLinearGradient) {
    raw.createLinearGradient = () => {
      if (opts.throwOnCreateLinearGradient) {
        throw new Error('injected-createLinearGradient-failure');
      }
      if (opts.nullCreateLinearGradient) return null;
      if (opts.malformedCreateLinearGradient) return {};
      if (opts.throwOnLinearAddColorStop) {
        return {
          addColorStop: () => {
            throw new Error('injected-linear-addColorStop-failure');
          },
        };
      }
      return grad;
    };
  }

  if (!opts.omitCreateRadialGradient) {
    raw.createRadialGradient = () => {
      radialGradientCalls += 1;
      if (opts.throwOnCreateRadialGradient) {
        throw new Error('injected-createRadialGradient-failure');
      }
      if (opts.nullCreateRadialGradient) return null;
      if (opts.malformedCreateRadialGradient) return {};
      if (opts.throwOnRadialAddColorStop) {
        return {
          addColorStop: () => {
            throw new Error('injected-radial-addColorStop-failure');
          },
        };
      }
      return grad;
    };
  }

  if (!opts.omitSetTransform) {
    raw.setTransform = noop;
  }

  if (!opts.omitDrawImage) {
    raw.drawImage = (image: unknown, ...args: number[]) => {
      if (opts.throwOnDrawImage) {
        throw new Error('injected-drawImage-failure');
      }
      const sized = image as { width?: number; height?: number } | null;
      let dx: number | undefined;
      let dy: number | undefined;
      let dw: number | undefined;
      let dh: number | undefined;
      if (args.length >= 8) {
        dx = args[4];
        dy = args[5];
        dw = args[6];
        dh = args[7];
      } else if (args.length >= 4) {
        dx = args[0];
        dy = args[1];
        dw = args[2];
        dh = args[3];
      } else if (args.length >= 2) {
        dx = args[0];
        dy = args[1];
      }
      drawImages.push({
        image,
        width: typeof sized?.width === 'number' ? sized.width : -1,
        height: typeof sized?.height === 'number' ? sized.height : -1,
        dx,
        dy,
        dw,
        dh,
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
    fillStyles,
    drawComposites,
    getSaveDepth: () => saveDepth,
    getMinSaveDepth: () => minSaveDepth,
    getRadialGradientCalls: () => radialGradientCalls,
    resetCounts: () => {
      drawOps.length = 0;
      drawImages.length = 0;
      fillStyles.length = 0;
      drawComposites.length = 0;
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

  describe('Deep audit f3be14ab closures (tiles.ts & creatures.ts)', () => {
    describe('[P1-1] (@mon-core [R83-4]) drawDungeonViewport offscreen staticCtx undefined/incomplete/hostile guards', () => {
      it('2-frame getContext("2d") === undefined: Frame 1 zeroes canvas & draws directly; Frame 2 state change never throws or blits unpainted canvas', () => {
        const created: Array<{ width: number; height: number; getContext: () => unknown }> = [];
        installDocument({
          createElement: () => {
            const canvas = {
              width: 0,
              height: 0,
              getContext: () => undefined,
            };
            created.push(canvas);
            return canvas;
          },
        });

        const main = createAuditCanvasMock();

        // Frame 1: must NOT misclassify undefined as valid staticCtx, must zero canvas and draw directly
        expect(() => drawDungeonViewport(main.ctx, makeSmallDungeon(1, false), 640, 480, 0.1)).not.toThrow();
        expect(created.length).toBeGreaterThanOrEqual(1);
        for (const c of created) {
          expect(c.width).toBe(0);
          expect(c.height).toBe(0);
        }
        expect(main.drawImages).toHaveLength(0);
        expect(main.drawOps.length).toBeGreaterThan(20);
        expect(main.getSaveDepth()).toBe(0);
        expect(main.getMinSaveDepth()).toBe(0);

        // Frame 2: state change must NOT throw (previously crashed in tryIncrementalStaticPatch with undefined staticCtx)
        main.resetCounts();
        expect(() => drawDungeonViewport(main.ctx, makeSmallDungeon(1, true), 640, 480, 0.2)).not.toThrow();
        for (const c of created) {
          expect(c.width).toBe(0);
          expect(c.height).toBe(0);
        }
        expect(main.drawImages).toHaveLength(0);
        expect(main.drawOps.length).toBeGreaterThan(20);
        expect(main.getSaveDepth()).toBe(0);
        expect(main.getMinSaveDepth()).toBe(0);
      });

      it('stale-cache Frame 3b: calling makeSmallDungeon(1, false) after failed null/undefined resize or content invalidation never blits wiped 0x0 cache', () => {
        for (const failReturn of [null, undefined] as const) {
          disposeTileCaches();
          const created: Array<{ width: number; height: number; getContext: (k: string) => unknown }> = [];
          let failStatic = false;
          installDocument({
            createElement: () => {
              const idx = created.length;
              const offCtx = createAuditCanvasMock();
              const canvas = {
                width: 0,
                height: 0,
                getContext: (kind: string) => {
                  if (kind !== '2d') return null;
                  if (idx === 0 && failStatic) return failReturn;
                  return offCtx.ctx;
                },
              };
              created.push(canvas);
              return canvas;
            },
          });

          const main = createAuditCanvasMock();
          // Frame 1: populate valid cache for makeSmallDungeon(1, false) at 640x480
          drawDungeonViewport(main.ctx, makeSmallDungeon(1, false), 640, 480, 0);
          expect(created[0]!.width).toBeGreaterThan(640);
          expect(created[0]!.height).toBeGreaterThan(480);

          // Frame 2: viewport resize (800x600) while staticCanvas.getContext returns null/undefined -> zeroes canvas & clears cache
          failStatic = true;
          main.resetCounts();
          expect(() => drawDungeonViewport(main.ctx, makeSmallDungeon(1, true), 800, 600, 0)).not.toThrow();
          expect(created[0]!.width, `${String(failReturn)}: resized failed static canvas width`).toBe(0);
          expect(created[0]!.height, `${String(failReturn)}: resized failed static canvas height`).toBe(0);
          expect(
            main.drawImages.some((rec) => rec.image === created[0]),
            `${String(failReturn)}: must not blit failed resized canvas`,
          ).toBe(false);

          // Frame 3b: return to Frame 1's exact makeSmallDungeon(1, false) at 640x480 -> must NOT hit stale cache or blit 0x0 canvas
          main.resetCounts();
          expect(() => drawDungeonViewport(main.ctx, makeSmallDungeon(1, false), 640, 480, 0)).not.toThrow();
          expect(
            main.drawImages.some((rec) => rec.image === created[0] && (rec.width === 0 || rec.height === 0)),
            `${String(failReturn)}: Frame 3b must never blit wiped 0x0 canvas`,
          ).toBe(false);
          expect(main.getSaveDepth()).toBe(0);
        }
      });

      it('drawDungeonViewport catches throwing/null/malformed createElement and rejects staticCtx lacking save/restore/fillRect', () => {
        const scenarios: readonly { readonly label: string; readonly createElement: () => unknown }[] = [
          {
            label: 'createElement throws',
            createElement: () => {
              throw new Error('injected-createElement-failure');
            },
          },
          {
            label: 'createElement returns null',
            createElement: () => null,
          },
          {
            label: 'createElement returns object lacking getContext',
            createElement: () => ({ width: 0, height: 0 }),
          },
          {
            label: 'staticCtx lacks save',
            createElement: () => {
              const badCtx = createAuditCanvasMock({ omitSave: true });
              return { width: 0, height: 0, getContext: () => badCtx.ctx };
            },
          },
          {
            label: 'staticCtx lacks restore',
            createElement: () => {
              const badCtx = createAuditCanvasMock({ omitRestore: true });
              return { width: 0, height: 0, getContext: () => badCtx.ctx };
            },
          },
          {
            label: 'staticCtx lacks fillRect',
            createElement: () => {
              const badCtx = createAuditCanvasMock({ omitFillRect: true });
              return { width: 0, height: 0, getContext: () => badCtx.ctx };
            },
          },
        ];

        for (const sc of scenarios) {
          disposeTileCaches();
          installDocument({ createElement: sc.createElement });
          const main = createAuditCanvasMock();
          expect(
            () => drawDungeonViewport(main.ctx, makeSmallDungeon(1, false), 640, 480, 0.25),
            `${sc.label}: must fall back cleanly without throwing`,
          ).not.toThrow();
          expect(main.getSaveDepth(), `${sc.label}: saveDepth`).toBe(0);
          expect(main.getMinSaveDepth(), `${sc.label}: minSaveDepth`).toBe(0);
          expect(main.drawOps.length, `${sc.label}: direct draw ops`).toBeGreaterThan(20);
        }
      });
    });

    describe('[P1-2] getCachedPlayerCloakGradient & drawPlayerToken linear-gradient fallback', () => {
      it('drawPlayerToken and default drawDungeonViewport fall back to solid PALETTE.bgPanel when createLinearGradient is missing, null, or malformed', () => {
        const modes: readonly { readonly label: string; readonly opts: AuditCanvasMockOptions }[] = [
          { label: 'omitCreateLinearGradient', opts: { omitCreateLinearGradient: true, omitDrawImage: true } },
          { label: 'nullCreateLinearGradient', opts: { nullCreateLinearGradient: true, omitDrawImage: true } },
          { label: 'malformedCreateLinearGradient', opts: { malformedCreateLinearGradient: true, omitDrawImage: true } },
        ];

        for (const mode of modes) {
          disposeTileCaches();
          const tokenMock = createAuditCanvasMock(mode.opts);
          expect(
            () => drawPlayerToken(tokenMock.ctx, 120, 120, 48, 0.3),
            `${mode.label}: drawPlayerToken must not throw`,
          ).not.toThrow();
          expect(tokenMock.getSaveDepth(), `${mode.label}: token saveDepth`).toBe(0);
          expect(tokenMock.getMinSaveDepth(), `${mode.label}: token minSaveDepth`).toBe(0);
          expect(
            tokenMock.fillStyles,
            `${mode.label}: cloak must fall back to solid PALETTE.bgPanel`,
          ).toContain(PALETTE.bgPanel);

          const vpMock = createAuditCanvasMock(mode.opts);
          expect(
            () => drawDungeonViewport(vpMock.ctx, makeSmallDungeon(1, false), 640, 480, 0.3),
            `${mode.label}: default drawDungeonViewport (with Pass 5 player token) must not throw`,
          ).not.toThrow();
          expect(vpMock.getSaveDepth(), `${mode.label}: viewport saveDepth`).toBe(0);
          expect(vpMock.getMinSaveDepth(), `${mode.label}: viewport minSaveDepth`).toBe(0);
          expect(
            vpMock.fillStyles,
            `${mode.label}: viewport Pass 5 player cloak must fall back to PALETTE.bgPanel`,
          ).toContain(PALETTE.bgPanel);
        }
      });
    });

    describe('[P1-6] tryDrawWithSourceAtopFlash rim-aware pad, crash resilience, and stale source-atop reset', () => {
      it('sizes logicalDim with rim-aware padding so ember bodyForm 1/2 mitered rim backer never clips at size=32 (-18.34px) or size=24 (-14.42px)', () => {
        const emberSpecs: readonly CreatureRenderSpec[] = [
          { speciesId: 'ember_rim_probe_17', clan: 'ember', element: 'fire', facing: 'right', hitFlash: 0.8 },
          { speciesId: 'ember_rim_probe_1', clan: 'ember', element: 'fire', facing: 'right', hitFlash: 0.8 },
        ];
        const testCases: readonly { readonly size: number; readonly minHalfDim: number; readonly expectedDim: number }[] = [
          { size: 24, minHalfDim: 17, expectedDim: 34 },
          { size: 32, minHalfDim: 21, expectedDim: 42 },
        ];

        for (const tc of testCases) {
          for (const spec of emberSpecs) {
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

            const main = createAuditCanvasMock();
            drawCreature(main.ctx, spec, 64, 64, tc.size, 0);
            expect(main.drawImages).toHaveLength(1);
            const rec = main.drawImages[0]!;
            expect(rec.dw, `${spec.speciesId} @ ${tc.size}px logicalDim`).toBe(tc.expectedDim);
            expect(rec.dh, `${spec.speciesId} @ ${tc.size}px logicalDim height`).toBe(tc.expectedDim);
            expect((rec.dw ?? 0) / 2, `${spec.speciesId} @ ${tc.size}px halfDim clears miter apex`).toBeGreaterThanOrEqual(
              tc.minHalfDim,
            );
            expect(rec.dx).toBe(-tc.expectedDim / 2);
            expect(rec.dy).toBe(-tc.expectedDim / 2);
            expect(main.getSaveDepth()).toBe(0);
          }
        }
      });

      it('catches createElement/hostile-setter/missing-sCtx-methods/mid-render-throw/ctx.drawImage-throw and falls back cleanly to vector flash', () => {
        const scenarios: readonly {
          readonly label: string;
          readonly createElement: () => unknown;
          readonly mainOpts?: AuditCanvasMockOptions;
        }[] = [
          {
            label: 'createElement throws',
            createElement: () => {
              throw new Error('injected-flash-createElement');
            },
          },
          {
            label: 'createElement returns null',
            createElement: () => null,
          },
          {
            label: 'createElement returns stub without getContext',
            createElement: () => ({ width: 0, height: 0 }),
          },
          {
            label: 'sCtx omits save',
            createElement: () => {
              const sMock = createAuditCanvasMock({ omitSave: true });
              return { width: 0, height: 0, getContext: () => sMock.ctx };
            },
          },
          {
            label: 'sCtx omits restore',
            createElement: () => {
              const sMock = createAuditCanvasMock({ omitRestore: true });
              return { width: 0, height: 0, getContext: () => sMock.ctx };
            },
          },
          {
            label: 'sCtx omits clearRect',
            createElement: () => {
              const sMock = createAuditCanvasMock({ omitClearRect: true });
              return { width: 0, height: 0, getContext: () => sMock.ctx };
            },
          },
          {
            label: 'sCtx omits fillRect',
            createElement: () => {
              const sMock = createAuditCanvasMock({ omitFillRect: true });
              return { width: 0, height: 0, getContext: () => sMock.ctx };
            },
          },
          {
            label: 'sCtx omits translate',
            createElement: () => {
              const sMock = createAuditCanvasMock({ omitTranslate: true });
              return { width: 0, height: 0, getContext: () => sMock.ctx };
            },
          },
          {
            label: 'hostile width/height setters throw',
            createElement: () => ({
              get width() {
                return 0;
              },
              set width(_v: number) {
                throw new Error('hostile-width-setter');
              },
              get height() {
                return 0;
              },
              set height(_v: number) {
                throw new Error('hostile-height-setter');
              },
              getContext: () => createAuditCanvasMock().ctx,
            }),
          },
          {
            label: 'sCtx.clearRect throws mid-render',
            createElement: () => {
              const sMock = createAuditCanvasMock({ throwOnClearRect: true });
              return { width: 0, height: 0, getContext: () => sMock.ctx };
            },
          },
          {
            label: 'sCtx.fillRect throws during source-atop overlay',
            createElement: () => {
              const sMock = createAuditCanvasMock({ throwOnFillRect: true });
              return { width: 0, height: 0, getContext: () => sMock.ctx };
            },
          },
          {
            label: 'ctx.drawImage throws on final blit',
            createElement: () => {
              const sMock = createAuditCanvasMock();
              return { width: 0, height: 0, getContext: () => sMock.ctx };
            },
            mainOpts: { throwOnDrawImage: true },
          },
        ];

        for (const sc of scenarios) {
          disposeCreatureCaches();
          installDocument({ createElement: sc.createElement });
          const main = createAuditCanvasMock(sc.mainOpts);
          expect(
            () => drawCreature(main.ctx, makeFlashingSpec(), 64, 64, 96, 0.2),
            `${sc.label}: drawCreature must fall back to vector flash without throwing`,
          ).not.toThrow();
          expect(main.getSaveDepth(), `${sc.label}: saveDepth`).toBe(0);
          expect(main.getMinSaveDepth(), `${sc.label}: minSaveDepth`).toBe(0);
          expect(main.drawImages, `${sc.label}: must not succeed drawImage`).toHaveLength(0);
          expect(main.drawOps.length, `${sc.label}: vector flash fallback must paint`).toBeGreaterThan(5);
        }
      });

      it('resets sCtx.globalCompositeOperation to source-over before renderCreatureLayers and in finally across consecutive hitFlash frames on non-snapshotting mocks', () => {
        // createAuditCanvasMock().restore() intentionally does NOT snapshot/restore globalCompositeOperation.
        const scratchCtx = createAuditCanvasMock();
        installDocument({
          createElement: () => ({
            width: 0,
            height: 0,
            getContext: (kind: string) => (kind === '2d' ? scratchCtx.ctx : null),
          }),
        });

        const main = createAuditCanvasMock();

        // Frame 1
        drawCreature(main.ctx, makeFlashingSpec(), 64, 64, 96, 0.1);
        const frame1LayerOps = scratchCtx.drawComposites.filter((c) => c.op === 'fill' || c.op === 'stroke');
        const frame1OverlayOps = scratchCtx.drawComposites.filter((c) => c.op === 'fillRect');
        expect(frame1LayerOps.length).toBeGreaterThan(0);
        expect(frame1LayerOps.every((c) => c.composite === 'source-over')).toBe(true);
        expect(frame1OverlayOps.some((c) => c.composite === 'source-atop')).toBe(true);
        expect(scratchCtx.ctx.globalCompositeOperation).toBe('source-over');

        // Frame 2 (reuses sharedFlashScratch): creature layers must STILL paint in source-over, NOT stale source-atop!
        scratchCtx.resetCounts();
        drawCreature(main.ctx, makeFlashingSpec(), 64, 64, 96, 0.2);
        const frame2LayerOps = scratchCtx.drawComposites.filter((c) => c.op === 'fill' || c.op === 'stroke');
        const frame2OverlayOps = scratchCtx.drawComposites.filter((c) => c.op === 'fillRect');
        expect(frame2LayerOps.length).toBeGreaterThan(0);
        expect(frame2LayerOps.every((c) => c.composite === 'source-over')).toBe(true);
        expect(frame2OverlayOps.some((c) => c.composite === 'source-atop')).toBe(true);
        expect(scratchCtx.ctx.globalCompositeOperation).toBe('source-over');
        expect(main.getSaveDepth()).toBe(0);
      });
    });

    describe('[P2-2] tiles.ts & creatures.ts secondary radial-gradient, vignette, and prewarm guards', () => {
      it('tiles.ts guards null/malformed createRadialGradient across drawPlayerToken, getLanternGlowSprite, drawLanternLightPool, and fillViewportVignetteGradient', () => {
        for (const mode of [
          { label: 'nullCreateRadialGradient', opts: { nullCreateRadialGradient: true, omitDrawImage: true } },
          { label: 'malformedCreateRadialGradient', opts: { malformedCreateRadialGradient: true, omitDrawImage: true } },
        ] as const) {
          disposeTileCaches();
          const mock = createAuditCanvasMock(mode.opts);
          expect(() => drawPlayerToken(mock.ctx, 120, 120, 48, 0.3), `${mode.label}: drawPlayerToken`).not.toThrow();
          expect(() => drawDungeonViewport(mock.ctx, makeEmptyDungeon(1), 640, 480, 0), `${mode.label}: vignette`).not.toThrow();
          expect(() => drawDungeonViewport(mock.ctx, makeSmallDungeon(1, false), 640, 480, 0.3), `${mode.label}: dungeon`).not.toThrow();
          expect(mock.getSaveDepth()).toBe(0);
          expect(mock.getMinSaveDepth()).toBe(0);

          // Offscreen getLanternGlowSprite when sCtx.createRadialGradient returns null/malformed -> must zero 128x128 sprite & fall back
          disposeTileCaches();
          const createdSprites: TrackedMockCanvas[] = [];
          installDocument({
            createElement: () => {
              const badGradCtx = createAuditCanvasMock({
                nullCreateRadialGradient: mode.opts.nullCreateRadialGradient,
                malformedCreateRadialGradient: mode.opts.malformedCreateRadialGradient,
              });
              const canvas: TrackedMockCanvas = {
                width: 0,
                height: 0,
                getContext: (kind: string) => (kind === '2d' ? badGradCtx.ctx : null),
              };
              createdSprites.push(canvas);
              return canvas;
            },
          });
          const main = createAuditCanvasMock();
          expect(() => drawPlayerToken(main.ctx, 120, 120, 48, 0.3), `${mode.label}: sprite fallback`).not.toThrow();
          expect(createdSprites).toHaveLength(1);
          expect(createdSprites[0]!.width).toBe(0);
          expect(createdSprites[0]!.height).toBe(0);
          expect(main.drawImages).toHaveLength(0);
          expect(main.getSaveDepth()).toBe(0);
        }
      });

      it('tiles.ts drawViewportVignette & getLanternGlowSprite guard throwing createElement, missing vCtx.clearRect, and throwing vignette rasterization', () => {
        // 1. Throwing createElement
        installDocument({
          createElement: () => {
            throw new Error('injected-tiles-createElement-failure');
          },
        });
        const m1 = createAuditCanvasMock();
        expect(() => drawPlayerToken(m1.ctx, 120, 120, 48, 0.2)).not.toThrow();
        expect(() => drawDungeonViewport(m1.ctx, makeEmptyDungeon(1), 640, 480, 0)).not.toThrow();
        expect(m1.getRadialGradientCalls()).toBeGreaterThanOrEqual(2);
        expect(m1.getSaveDepth()).toBe(0);

        // 2. vCtx omitting clearRect -> vignette still rasterizes cleanly
        disposeTileCaches();
        installDocument({
          createElement: () => {
            const noClearCtx = createAuditCanvasMock({ omitClearRect: true });
            return {
              width: 0,
              height: 0,
              getContext: (kind: string) => (kind === '2d' ? noClearCtx.ctx : null),
            };
          },
        });
        const m2 = createAuditCanvasMock();
        expect(() => drawDungeonViewport(m2.ctx, makeEmptyDungeon(1), 640, 480, 0)).not.toThrow();
        expect(m2.drawImages).toHaveLength(1);
        expect(m2.getSaveDepth()).toBe(0);

        // 3. Throwing vignette fillRect -> zeroes canvas, clears cachedViewportVignette, falls back to ctx
        disposeTileCaches();
        const vigCanvases: TrackedMockCanvas[] = [];
        installDocument({
          createElement: () => {
            const throwingVCtx = createAuditCanvasMock({ throwOnFillRect: true });
            const canvas: TrackedMockCanvas = {
              width: 0,
              height: 0,
              getContext: (kind: string) => (kind === '2d' ? throwingVCtx.ctx : null),
            };
            vigCanvases.push(canvas);
            return canvas;
          },
        });
        const m3 = createAuditCanvasMock();
        expect(() => drawDungeonViewport(m3.ctx, makeEmptyDungeon(1), 640, 480, 0)).not.toThrow();
        expect(vigCanvases).toHaveLength(1);
        expect(vigCanvases[0]!.width).toBe(0);
        expect(vigCanvases[0]!.height).toBe(0);
        expect(m3.drawImages).toHaveLength(0);
        expect(m3.getRadialGradientCalls()).toBe(1);
        expect(m3.getSaveDepth()).toBe(0);
      });

      it('creatures.ts prewarmCreatureRenderer guards throwing/null/malformed createElement and optional ctx.clearRect', () => {
        // 1. Throwing createElement -> returns 0 cleanly
        installDocument({
          createElement: () => {
            throw new Error('injected-prewarm-createElement');
          },
        });
        expect(prewarmCreatureRenderer([makeFlashingSpec()], [64])).toBe(0);

        // 2. Null or stub without getContext -> returns 0 cleanly
        installDocument({ createElement: () => null });
        expect(prewarmCreatureRenderer([makeFlashingSpec()], [64])).toBe(0);

        installDocument({ createElement: () => ({ width: 0, height: 0 }) });
        expect(prewarmCreatureRenderer([makeFlashingSpec()], [64])).toBe(0);

        // 3. Valid 2D ctx without clearRect -> warms cleanly without throwing and zeroes scratch
        const created: TrackedMockCanvas[] = [];
        installDocument({
          createElement: () => {
            const noClearCtx = createAuditCanvasMock({ omitClearRect: true });
            const canvas: TrackedMockCanvas = {
              width: 0,
              height: 0,
              getContext: (kind: string) => (kind === '2d' ? noClearCtx.ctx : null),
            };
            created.push(canvas);
            return canvas;
          },
        });
        expect(prewarmCreatureRenderer([makeFlashingSpec()], [64])).toBe(1);
        expect(created).toHaveLength(1);
        expect(created[0]!.width).toBe(0);
        expect(created[0]!.height).toBe(0);
      });
    });

    describe('Quality closure P2 regressions (62ab881f [P2-2] & 86dc8f1c [P2-1/P2-2])', () => {
      it('[62ab881f P2-2] disposeTileCaches() nulls all 3 module cache refs first and survives hostile width/height setters without aborting teardown', () => {
        interface HostileTileCanvas {
          width: number;
          height: number;
          setHostileZero(opts: { width?: boolean; height?: boolean }): void;
          getContext(kind: string): CanvasRenderingContext2D | null;
        }
        const created: HostileTileCanvas[] = [];
        installDocument({
          createElement: () => {
            const offCtx = createAuditCanvasMock();
            let w = 0;
            let h = 0;
            let throwZeroW = false;
            let throwZeroH = false;
            const canvas: HostileTileCanvas = {
              get width() {
                return w;
              },
              set width(v: number) {
                if (v === 0 && throwZeroW) {
                  throw new Error('hostile-tile-width-zero');
                }
                w = v;
              },
              get height() {
                return h;
              },
              set height(v: number) {
                if (v === 0 && throwZeroH) {
                  throw new Error('hostile-tile-height-zero');
                }
                h = v;
              },
              setHostileZero(opts) {
                throwZeroW = opts.width === true;
                throwZeroH = opts.height === true;
              },
              getContext: (kind: string) => (kind === '2d' ? offCtx.ctx : null),
            };
            created.push(canvas);
            return canvas;
          },
        });

        const main = createAuditCanvasMock();
        // Populate all 3 tile caches: staticDungeon, lanternGlowSprite, viewportVignette
        drawDungeonViewport(main.ctx, makeSmallDungeon(1, false), 640, 480, 0.25);
        expect(created).toHaveLength(3);
        for (const c of created) {
          expect(c.width).toBeGreaterThan(0);
          expect(c.height).toBeGreaterThan(0);
        }

        // Make ALL 3 canvases hostile in varied ways (including lantern glow, which is released first!)
        created[0]!.setHostileZero({ width: true, height: false });
        created[1]!.setHostileZero({ width: true, height: true });
        created[2]!.setHostileZero({ width: false, height: false });

        expect(() => disposeTileCaches()).not.toThrow();

        // Canvas 0 threw on width=0 -> height=0 still ran; Canvas 2 zeroed cleanly in full
        expect(created[0]!.height).toBe(0);
        expect(created[2]!.width).toBe(0);
        expect(created[2]!.height).toBe(0);

        // Next frame with document=null must NOT reuse any detached/stale hostile canvas
        installDocument(null);
        main.resetCounts();
        expect(() => drawDungeonViewport(main.ctx, makeSmallDungeon(1, false), 640, 480, 0.25)).not.toThrow();
        expect(main.drawImages).toHaveLength(0);
        expect(main.getSaveDepth()).toBe(0);
      });

      it('[86dc8f1c P2-1] tryIncrementalStaticPatch guards optional staticCtx.clearRect in both clipped and unclipped paths', () => {
        for (const omitClip of [false, true] as const) {
          disposeTileCaches();
          installDocument({
            createElement: () => {
              const staticMock = createAuditCanvasMock({ omitClearRect: true });
              if (omitClip) {
                Reflect.deleteProperty(staticMock.ctx as unknown as Record<string, unknown>, 'clip');
                Reflect.deleteProperty(staticMock.ctx as unknown as Record<string, unknown>, 'rect');
              }
              return {
                width: 0,
                height: 0,
                getContext: (kind: string) => (kind === '2d' ? staticMock.ctx : null),
              };
            },
          });

          const main = createAuditCanvasMock();
          // Frame 1: builds cachedStaticDungeon
          expect(() => drawDungeonViewport(main.ctx, makeSmallDungeon(1, false), 640, 480, 0)).not.toThrow();
          expect(main.drawImages.length).toBeGreaterThanOrEqual(1);

          // Frame 2: mutates 1 cell fog -> triggers tryIncrementalStaticPatch dirty-cell clear/repaint
          main.resetCounts();
          expect(
            () => drawDungeonViewport(main.ctx, makeSmallDungeon(1, true), 640, 480, 0),
            `omitClip=${String(omitClip)} incremental patch must not throw without staticCtx.clearRect`,
          ).not.toThrow();
          expect(main.drawImages.length).toBeGreaterThanOrEqual(1);
          expect(main.getSaveDepth()).toBe(0);
          expect(main.getMinSaveDepth()).toBe(0);
        }
      });

      it('[86dc8f1c P2-2] prewarmCreatureRenderer zeroes scratch.width in finally even when scratch.height = dim throws', () => {
        let recordedW = -1;
        let zeroedW = false;
        installDocument({
          createElement: () => ({
            get width() {
              return recordedW;
            },
            set width(v: number) {
              recordedW = v;
              if (v === 0) zeroedW = true;
            },
            get height() {
              return 0;
            },
            set height(v: number) {
              if (v > 0) {
                throw new Error('injected-prewarm-height-setter');
              }
            },
            getContext: () => createAuditCanvasMock().ctx,
          }),
        });

        expect(() => prewarmCreatureRenderer([makeFlashingSpec()], [64])).toThrow(
          'injected-prewarm-height-setter',
        );
        expect(zeroedW).toBe(true);
        expect(recordedW).toBe(0);
      });
    });

    describe('Audit R87-4/9 closures (tiles.ts 2D-context latches, prevCache/canvas cleanup, and 8/8 gradient guards)', () => {
      it('[R87-4a] latches getLanternGlowSprite, drawViewportVignette, and drawDungeonViewport after bounded consecutive failures while allowing transient recovery & disposeTileCaches reset', () => {
        // 1) Transient 1-2 failures recover on the SAME document.createElement without disposeTileCaches()
        let transientFail = true;
        let transientAllocCount = 0;
        const transientCreateElement = () => {
          transientAllocCount += 1;
          const offCtx = createAuditCanvasMock();
          return {
            width: 0,
            height: 0,
            getContext: (kind: string) => {
              if (kind !== '2d') return null;
              return transientFail ? null : offCtx.ctx;
            },
          };
        };
        installDocument({ createElement: transientCreateElement });

        const main = createAuditCanvasMock();
        // Frame 1: transient failure on all 3 tile caches
        expect(() => drawDungeonViewport(main.ctx, makeSmallDungeon(1, false), 640, 480, 0.2)).not.toThrow();
        expect(main.drawImages).toHaveLength(0);
        expect(main.getSaveDepth()).toBe(0);

        // Frame 2: same createElement recovers -> all 3 caches build & blit cleanly
        transientFail = false;
        main.resetCounts();
        expect(() => drawDungeonViewport(main.ctx, makeSmallDungeon(1, false), 640, 480, 0.3)).not.toThrow();
        expect(main.drawImages.length).toBeGreaterThanOrEqual(3);
        expect(main.getSaveDepth()).toBe(0);

        // 2) Permanently degraded environments (null getContext, throwing getContext, throwing createElement)
        // stop allocating after bounded probes (<= 5 per cache) and recover after disposeTileCaches()!
        for (const mode of ['null-ctx', 'throw-ctx', 'throw-createElement'] as const) {
          disposeTileCaches();
          let createCalls = 0;
          let degraded = true;
          const created: TrackedMockCanvas[] = [];
          const sharedCreateElement = () => {
            createCalls += 1;
            if (degraded && mode === 'throw-createElement') {
              throw new Error('permanently-broken-createElement');
            }
            const okCtx = createAuditCanvasMock();
            const canvas: TrackedMockCanvas = {
              width: 0,
              height: 0,
              getContext: (kind: string) => {
                if (kind !== '2d') return null;
                if (degraded) {
                  if (mode === 'null-ctx') return null;
                  throw new Error('permanently-broken-getContext');
                }
                return okCtx.ctx;
              },
            };
            created.push(canvas);
            return canvas;
          };
          installDocument({ createElement: sharedCreateElement });

          // 2a. Lantern glow sprite alone (drawPlayerToken x 15 frames)
          const tokenRec = createAuditCanvasMock();
          for (let i = 0; i < 15; i += 1) {
            expect(() => drawPlayerToken(tokenRec.ctx, 120, 120, 48, i * 0.1)).not.toThrow();
            expect(tokenRec.getSaveDepth()).toBe(0);
          }
          expect(createCalls, `${mode}: lantern probes bounded <= 5`).toBeGreaterThanOrEqual(3);
          expect(createCalls, `${mode}: lantern probes bounded <= 5`).toBeLessThanOrEqual(5);
          const afterLanternBurst = createCalls;
          for (let i = 0; i < 10; i += 1) {
            drawPlayerToken(tokenRec.ctx, 120, 120, 48, i * 0.1);
          }
          expect(createCalls, `${mode}: lantern latched -> 0 new allocations`).toBe(afterLanternBurst);

          // 2b. Viewport vignette alone (empty dungeon x 15 frames)
          const vigRec = createAuditCanvasMock();
          const beforeVig = createCalls;
          for (let i = 0; i < 15; i += 1) {
            expect(() => drawDungeonViewport(vigRec.ctx, makeEmptyDungeon(1), 640, 480, 0)).not.toThrow();
            expect(vigRec.getSaveDepth()).toBe(0);
          }
          const vigAllocs = createCalls - beforeVig;
          expect(vigAllocs, `${mode}: vignette probes bounded <= 5`).toBeGreaterThanOrEqual(3);
          expect(vigAllocs, `${mode}: vignette probes bounded <= 5`).toBeLessThanOrEqual(5);
          const afterVigBurst = createCalls;
          for (let i = 0; i < 10; i += 1) {
            drawDungeonViewport(vigRec.ctx, makeEmptyDungeon(1), 640, 480, 0);
          }
          expect(createCalls, `${mode}: vignette latched -> 0 new allocations`).toBe(afterVigBurst);

          // 2c. Static dungeon cache (full dungeon x 15 frames — lantern & vignette already latched!)
          const vpRec = createAuditCanvasMock();
          const beforeStatic = createCalls;
          for (let i = 0; i < 15; i += 1) {
            expect(() => drawDungeonViewport(vpRec.ctx, makeSmallDungeon(1, i % 2 === 1), 640, 480, i * 0.1)).not.toThrow();
            expect(vpRec.getSaveDepth()).toBe(0);
          }
          const staticAllocs = createCalls - beforeStatic;
          expect(staticAllocs, `${mode}: static dungeon probes bounded <= 5`).toBeGreaterThanOrEqual(3);
          expect(staticAllocs, `${mode}: static dungeon probes bounded <= 5`).toBeLessThanOrEqual(5);
          const afterStaticBurst = createCalls;
          for (let i = 0; i < 10; i += 1) {
            drawDungeonViewport(vpRec.ctx, makeSmallDungeon(1, i % 2 === 0), 640, 480, i * 0.1);
          }
          expect(createCalls, `${mode}: all 3 tile caches latched -> 0 new allocations`).toBe(afterStaticBurst);

          for (const c of created) {
            expect(c.width).toBe(0);
            expect(c.height).toBe(0);
          }

          // 2d. disposeTileCaches() clears all 3 latches so the SAME createElement caches again when healthy
          degraded = false;
          disposeTileCaches();
          const recoveredRec = createAuditCanvasMock();
          expect(() => drawDungeonViewport(recoveredRec.ctx, makeSmallDungeon(1, false), 640, 480, 0.2)).not.toThrow();
          expect(recoveredRec.drawImages.length, `${mode}: recovered after disposeTileCaches()`).toBeGreaterThanOrEqual(3);
          expect(recoveredRec.getSaveDepth()).toBe(0);
        }
        expect(transientAllocCount).toBeGreaterThan(0);
      });

      it('[R87-4b/4c] cleans up prevCache & backing store safely when cached static/vignette canvas loses getContext or has hostile width=0 setter', () => {
        // 1) Static dungeon prevCache loses getContext before a cache-miss frame, with hostile width=0 setter
        interface MutableTileCanvas {
          width: number;
          height: number;
          getContext?: (kind: string) => CanvasRenderingContext2D | null;
          setHostileZeroWidth: (flag: boolean) => void;
        }
        const createdStatic: MutableTileCanvas[] = [];
        installDocument({
          createElement: () => {
            const offCtx = createAuditCanvasMock();
            let w = 0;
            let h = 0;
            let hostileZeroW = false;
            const canvas: MutableTileCanvas = {
              get width() {
                return w;
              },
              set width(v: number) {
                if (v === 0 && hostileZeroW) {
                  throw new Error('hostile-static-width-zero');
                }
                w = v;
              },
              get height() {
                return h;
              },
              set height(v: number) {
                h = v;
              },
              setHostileZeroWidth(flag: boolean) {
                hostileZeroW = flag;
              },
              getContext: (kind: string) => (kind === '2d' ? offCtx.ctx : null),
            };
            createdStatic.push(canvas);
            return canvas;
          },
        });

        const main = createAuditCanvasMock();
        const dungeonA = makeSmallDungeon(1, false);
        const dungeonB = makeSmallDungeon(1, true);

        // Frame 1: builds cachedStaticDungeon (canvas[0]), lantern glow (canvas[1]), vignette (canvas[2])
        drawDungeonViewport(main.ctx, dungeonA, 640, 480, 0.2);
        expect(createdStatic.length).toBe(3);
        const staticCanvas0 = createdStatic[0]!;
        expect(staticCanvas0.width).toBeGreaterThan(640);
        expect(staticCanvas0.height).toBeGreaterThan(480);

        // Corrupt prevCache.canvas by removing getContext AND enabling hostile width=0 setter!
        delete staticCanvas0.getContext;
        staticCanvas0.setHostileZeroWidth(true);

        // Frame 2 (dungeonB -> cache miss): MUST NOT throw, MUST release prevCache.canvas (height=0 ran!) & clear cachedStaticDungeon
        main.resetCounts();
        expect(() => drawDungeonViewport(main.ctx, dungeonB, 640, 480, 0.2)).not.toThrow();
        expect(staticCanvas0.height, 'prevCache.canvas height must be zeroed even when width=0 throws').toBe(0);
        expect(
          main.drawImages.some((rec) => rec.image === staticCanvas0),
          'Frame 2 must not blit corrupted prevCache.canvas',
        ).toBe(false);
        expect(main.getSaveDepth()).toBe(0);

        // Frame 3: returning to Frame 1's exact dungeonA MUST NOT hit stale prevCache or blit corrupted staticCanvas0!
        main.resetCounts();
        expect(() => drawDungeonViewport(main.ctx, dungeonA, 640, 480, 0.2)).not.toThrow();
        expect(
          main.drawImages.some((rec) => rec.image === staticCanvas0),
          'Frame 3 must never blit detached/corrupted prevCache.canvas on dungeonA return',
        ).toBe(false);
        expect(main.getSaveDepth()).toBe(0);

        // 2) Cached vignette canvas loses getContext before resize -> must release backing safely & clear cachedViewportVignette
        disposeTileCaches();
        const createdVig: MutableTileCanvas[] = [];
        installDocument({
          createElement: () => {
            const offCtx = createAuditCanvasMock();
            let w = 0;
            let h = 0;
            let hostileZeroW = false;
            const canvas: MutableTileCanvas = {
              get width() {
                return w;
              },
              set width(v: number) {
                if (v === 0 && hostileZeroW) {
                  throw new Error('hostile-vignette-width-zero');
                }
                w = v;
              },
              get height() {
                return h;
              },
              set height(v: number) {
                h = v;
              },
              setHostileZeroWidth(flag: boolean) {
                hostileZeroW = flag;
              },
              getContext: (kind: string) => (kind === '2d' ? offCtx.ctx : null),
            };
            createdVig.push(canvas);
            return canvas;
          },
        });

        const vigMain = createAuditCanvasMock();
        drawDungeonViewport(vigMain.ctx, makeEmptyDungeon(1), 640, 480, 0);
        expect(createdVig).toHaveLength(1);
        const vigCanvas0 = createdVig[0]!;
        expect(vigCanvas0.width).toBe(640);
        expect(vigCanvas0.height).toBe(480);

        delete vigCanvas0.getContext;
        vigCanvas0.setHostileZeroWidth(true);
        vigMain.resetCounts();
        expect(() => drawDungeonViewport(vigMain.ctx, makeEmptyDungeon(1), 800, 600, 0)).not.toThrow();
        expect(vigCanvas0.height, 'corrupted vignette canvas height must be zeroed safely').toBe(0);
        expect(vigMain.drawImages).toHaveLength(0);
        expect(vigMain.getRadialGradientCalls()).toBe(1);
        expect(vigMain.getSaveDepth()).toBe(0);
      });

      it('[R87-9] guards all 8 createLinearGradient / createRadialGradient / addColorStop sites in tiles.ts against throws without leaking saveDepth, globalAlpha, or poisoning caches', () => {
        installDocument(null);
        const faultModes: readonly { readonly label: string; readonly opts: AuditCanvasMockOptions }[] = [
          {
            label: 'throwing createRadialGradient + createLinearGradient',
            opts: {
              omitDrawImage: true,
              throwOnCreateRadialGradient: true,
              throwOnCreateLinearGradient: true,
            },
          },
          {
            label: 'throwing radial + linear addColorStop',
            opts: {
              omitDrawImage: true,
              throwOnRadialAddColorStop: true,
              throwOnLinearAddColorStop: true,
            },
          },
        ];

        for (const mode of faultModes) {
          disposeTileCaches();
          const rec = createAuditCanvasMock(mode.opts);
          rec.ctx.globalAlpha = 0.65;
          rec.ctx.globalCompositeOperation = 'screen';

          // 1. drawFloorRoomSeal (exit + boss) & drawWallRoomSeal (exit + boss) & drawLanternSconce (floor + wall)
          const sealTiles = [
            { floor: 1 as const, gridX: 1, gridY: 1, walkable: true, fog: 'visible' as const, marker: 'exit' as const, hasLantern: false },
            { floor: 2 as const, gridX: 2, gridY: 1, walkable: true, fog: 'visible' as const, marker: 'boss' as const, hasLantern: true },
            { floor: 1 as const, gridX: 1, gridY: 0, walkable: false, fog: 'visible' as const, marker: 'exit' as const, hasLantern: false },
            { floor: 3 as const, gridX: 2, gridY: 0, walkable: false, fog: 'visible' as const, marker: 'boss' as const, hasLantern: true },
          ];
          for (const tile of sealTiles) {
            expect(
              () => drawDungeonTile(rec.ctx, tile, 0, 0, 48, 0.3),
              `${mode.label}: drawDungeonTile(${tile.walkable ? 'floor' : 'wall'}/${tile.marker})`,
            ).not.toThrow();
            expect(rec.getSaveDepth()).toBe(0);
            expect(rec.getMinSaveDepth()).toBe(0);
            expect(rec.ctx.globalAlpha).toBeCloseTo(0.65, 6);
          }

          // 2. drawPlayerToken (aura radial + cloak linear fallback to PALETTE.bgPanel + core radial)
          rec.resetCounts();
          expect(
            () => drawPlayerToken(rec.ctx, 120, 120, 48, 0.35),
            `${mode.label}: drawPlayerToken`,
          ).not.toThrow();
          expect(rec.fillStyles, `${mode.label}: cloak falls back to PALETTE.bgPanel`).toContain(PALETTE.bgPanel);
          expect(rec.getSaveDepth()).toBe(0);
          expect(rec.getMinSaveDepth()).toBe(0);
          expect(rec.ctx.globalAlpha).toBeCloseTo(0.65, 6);

          // 3. drawViewportVignette / fillViewportVignetteGradient across floors 1, 2, 5
          for (const fl of [1, 2, 5] as const) {
            expect(
              () => drawDungeonViewport(rec.ctx, makeEmptyDungeon(fl), 640, 480, 0),
              `${mode.label}: empty viewport vignette floor ${fl}`,
            ).not.toThrow();
            expect(rec.getSaveDepth()).toBe(0);
            expect(rec.ctx.globalAlpha).toBeCloseTo(0.65, 6);
          }

          // 4. Full drawDungeonViewport (walls + drawCorridorDepthPass + drawLanternLightPool + player token + vignette)
          for (const fl of [1, 2, 5] as const) {
            const dun = makeSmallDungeon(fl, false);
            expect(
              () => drawDungeonViewport(rec.ctx, dun, 640, 480, 0.4),
              `${mode.label}: full drawDungeonViewport floor ${fl}`,
            ).not.toThrow();
            expect(rec.getSaveDepth()).toBe(0);
            expect(rec.getMinSaveDepth()).toBe(0);
            expect(rec.ctx.globalAlpha).toBeCloseTo(0.65, 6);
            expect(rec.ctx.globalCompositeOperation).toBe('screen');

            // Also direct drawCorridorDepthPass
            expect(
              () => drawCorridorDepthPass(rec.ctx, dun.cells, dun.cells, 5, 5, null, 0, 0, 48, fl),
              `${mode.label}: drawCorridorDepthPass floor ${fl}`,
            ).not.toThrow();
            expect(rec.getSaveDepth()).toBe(0);
          }
        }

        // 5. Transient addColorStop throw must NOT poison playerCloakGradByCtx / tileLinearGradByCtx
        disposeTileCaches();
        let failStop = true;
        const goodGrad = { addColorStop: () => {} };
        const badGrad = {
          addColorStop: () => {
            throw new Error('transient-addColorStop-fault');
          },
        };
        const recoveryMock = createAuditCanvasMock({ omitDrawImage: true });
        (recoveryMock.ctx as unknown as Record<string, unknown>).createLinearGradient = () =>
          failStop ? badGrad : goodGrad;

        expect(() => drawPlayerToken(recoveryMock.ctx, 120, 120, 48, 0.2)).not.toThrow();
        expect(recoveryMock.fillStyles).toContain(PALETTE.bgPanel);
        expect(recoveryMock.fillStyles).not.toContain(badGrad);

        failStop = false;
        recoveryMock.resetCounts();
        expect(() => drawPlayerToken(recoveryMock.ctx, 120, 120, 48, 0.2)).not.toThrow();
        expect(recoveryMock.fillStyles).toContain(goodGrad);
      });
    });

    describe('Audit e72b8f8a final closures ([e72b-P1-4] tiles static cache guards & [e72b-P2-8] drawPlayerToken chest core alpha)', () => {
      it('[e72b-P1-4a] tryIncrementalStaticPatch catches throwing staticCtx.drawImage on shifted viewport, unwinds staticCtx saveDepth, releases prevCache cleanly, and falls back to full rebuild', () => {
        // Build a 16x10 dungeon so shifting cameraX by 4 tiles (> pad of 2 tiles, < bufW) exercises hasShift=true in tryIncrementalStaticPatch!
        const makeWideDungeon = (): DungeonRenderView => {
          const w = 16;
          const h = 10;
          const cells: DungeonRenderCell[] = [];
          for (let y = 0; y < h; y += 1) {
            for (let x = 0; x < w; x += 1) {
              const isWall = x === 0 || y === 0 || x === w - 1 || y === h - 1;
              cells.push({
                x,
                y,
                walkable: !isWall,
                fog: 'visible',
                marker: 'none',
                hasLantern: x === 4 && y === 4,
              });
            }
          }
          return { width: w, height: h, floor: 1, playerX: 4, playerY: 5, cells };
        };

        let throwStaticDrawImage = false;
        let staticDrawImageCalls = 0;
        const createdStaticCanvases: Array<{
          width: number;
          height: number;
          offMock: AuditCanvasMock;
        }> = [];
        installDocument({
          createElement: () => {
            const offMock = createAuditCanvasMock();
            const rawOff = offMock.ctx as unknown as Record<string, unknown>;
            const origDrawImage = rawOff.drawImage as (...args: unknown[]) => void;
            rawOff.drawImage = (...args: unknown[]) => {
              staticDrawImageCalls += 1;
              if (throwStaticDrawImage) {
                throw new Error('injected-staticCtx-drawImage-shift-failure');
              }
              return origDrawImage(...args);
            };
            const canvas = {
              width: 0,
              height: 0,
              offMock,
              getContext: (kind: string) => (kind === '2d' ? offMock.ctx : null),
            };
            createdStaticCanvases.push(canvas);
            return canvas;
          },
        });

        const dun = makeWideDungeon();
        const main = createAuditCanvasMock();

        // Frame 1: builds cachedStaticDungeon (canvas[0]), lantern glow (canvas[1]), vignette (canvas[2])
        expect(() =>
          drawDungeonViewport(main.ctx, dun, 640, 480, 0.2, { cameraX: 4, cameraY: 5 }),
        ).not.toThrow();
        const staticCanvas0 = createdStaticCanvases[0]!;
        expect(staticCanvas0.width).toBeGreaterThan(640);
        expect(staticCanvas0.height).toBeGreaterThan(480);

        // Frame 2: shift cameraX by 4 tiles (> 2-tile pad, < bufW) while staticCtx.drawImage throws
        throwStaticDrawImage = true;
        main.resetCounts();
        expect(() =>
          drawDungeonViewport(main.ctx, dun, 640, 480, 0.3, { cameraX: 8, cameraY: 5 }),
        ).not.toThrow();
        expect(staticDrawImageCalls, 'Frame 2 must have exercised shifted staticCtx.drawImage').toBeGreaterThanOrEqual(1);
        expect(staticCanvas0.offMock.getSaveDepth(), 'staticCtx saveDepth must unwind to 0').toBe(0);
        expect(staticCanvas0.width, 'prevCache.canvas width must be zeroed via releaseStaticDungeonCache').toBe(0);
        expect(staticCanvas0.height, 'prevCache.canvas height must be zeroed via releaseStaticDungeonCache').toBe(0);
        expect(
          main.drawImages.some((rec) => rec.image === staticCanvas0),
          'Frame 2 must not blit released prevCache.canvas',
        ).toBe(false);
        expect(main.drawOps.length, 'Frame 2 must fall back cleanly to full rebuild').toBeGreaterThan(20);
        expect(main.getSaveDepth()).toBe(0);

        // Frame 3: recover cleanly on fresh canvas (never touching zeroed staticCanvas0)
        throwStaticDrawImage = false;
        main.resetCounts();
        const countBeforeFrame3 = createdStaticCanvases.length;
        expect(() =>
          drawDungeonViewport(main.ctx, dun, 640, 480, 0.4, { cameraX: 8, cameraY: 5 }),
        ).not.toThrow();
        expect(createdStaticCanvases.length).toBeGreaterThan(countBeforeFrame3);
        const freshStaticCanvas = createdStaticCanvases[countBeforeFrame3]!;
        expect(freshStaticCanvas.width).toBeGreaterThan(640);
        expect(main.drawImages.some((rec) => rec.image === freshStaticCanvas)).toBe(true);
        expect(main.drawImages.some((rec) => rec.image === staticCanvas0)).toBe(false);
        expect(main.getSaveDepth()).toBe(0);
      });

      it('[e72b-P1-4b] drawDungeonViewport rejects shallow staticCtx ({ save, restore, fillRect } or missing vector primitives), releases canvas & prevCache, latches after 5 probes, and falls back directly', () => {
        // 1) Shallow { save, restore, fillRect } staticCtx -> rejected cleanly, canvas zeroed, latches at 5 probes
        const createdShallow: TrackedMockCanvas[] = [];
        let createCalls = 0;
        const shallowCreateElement = () => {
          createCalls += 1;
          const canvas: TrackedMockCanvas = {
            width: 0,
            height: 0,
            getContext: (kind: string) =>
              kind === '2d'
                ? ({
                    save: () => {},
                    restore: () => {},
                    fillRect: () => {},
                  } as unknown as CanvasRenderingContext2D)
                : null,
          };
          createdShallow.push(canvas);
          return canvas;
        };
        installDocument({ createElement: shallowCreateElement });

        const dun = makeSmallDungeon(1, false);
        const main = createAuditCanvasMock();
        for (let i = 0; i < 12; i += 1) {
          main.resetCounts();
          expect(() => drawDungeonViewport(main.ctx, dun, 640, 480, i * 0.1)).not.toThrow();
          expect(main.drawOps.length).toBeGreaterThan(20);
          expect(main.getSaveDepth()).toBe(0);
        }
        // Static + lantern + vignette all latch within 5 probes each (<= 15 total)
        const afterBurst = createCalls;
        for (let i = 0; i < 10; i += 1) {
          drawDungeonViewport(main.ctx, dun, 640, 480, i * 0.1);
        }
        expect(createCalls, 'latched shallow staticCtx allocates 0 new canvases').toBe(afterBurst);
        for (const c of createdShallow) {
          expect(c.width).toBe(0);
          expect(c.height).toBe(0);
        }

        // 2) Omitting each individual vector/transform/strokeRect primitive required on staticCtx
        //    (dungeon includes walls + explored lantern so static pass exercises wall strokeRect & explored sconce ellipse/transform)
        const staticProbeCells: DungeonRenderCell[] = makeSmallDungeon(1, false).cells.map((cell) =>
          cell.x === 1 && cell.y === 2 ? { ...cell, fog: 'explored', hasLantern: true } : cell,
        );
        const staticProbeDun: DungeonRenderView = {
          ...makeSmallDungeon(1, false),
          cells: staticProbeCells,
        };
        const requiredStaticPrimitives = [
          'beginPath',
          'moveTo',
          'lineTo',
          'closePath',
          'fill',
          'stroke',
          'arc',
          'translate',
          'scale',
          'strokeRect',
        ] as const;
        for (const missingKey of requiredStaticPrimitives) {
          disposeTileCaches();
          const createdOne: TrackedMockCanvas[] = [];
          installDocument({
            createElement: () => {
              const offMock = createAuditCanvasMock();
              const raw = offMock.ctx as unknown as Record<string, unknown>;
              delete raw[missingKey];
              const c: TrackedMockCanvas = {
                width: 0,
                height: 0,
                getContext: (kind: string) =>
                  kind === '2d' ? (raw as unknown as CanvasRenderingContext2D) : null,
              };
              createdOne.push(c);
              return c;
            },
          });
          const rec = createAuditCanvasMock();
          expect(
            () => drawDungeonViewport(rec.ctx, staticProbeDun, 640, 480, 0.2),
            `staticCtx missing ${missingKey} must not throw`,
          ).not.toThrow();
          expect(createdOne[0]!.width, `staticCtx missing ${missingKey}: static canvas zeroed`).toBe(0);
          expect(createdOne[0]!.height, `staticCtx missing ${missingKey}: static canvas zeroed`).toBe(0);
          expect(rec.drawOps.length).toBeGreaterThan(20);
          expect(rec.getSaveDepth()).toBe(0);
        }

        // 3) Healthy prevCache whose getContext later returns shallow { save, restore, fillRect } releases prevCache cleanly
        disposeTileCaches();
        let degradePrev = false;
        const createdUpgrade: TrackedMockCanvas[] = [];
        installDocument({
          createElement: () => {
            const fullOff = createAuditCanvasMock();
            const c: TrackedMockCanvas = {
              width: 0,
              height: 0,
              getContext: (kind: string) => {
                if (kind !== '2d') return null;
                if (degradePrev) {
                  return {
                    save: () => {},
                    restore: () => {},
                    fillRect: () => {},
                  } as unknown as CanvasRenderingContext2D;
                }
                return fullOff.ctx;
              },
            };
            createdUpgrade.push(c);
            return c;
          },
        });
        const dunA = makeSmallDungeon(1, false);
        const dunB = makeSmallDungeon(1, true);
        const recPrev = createAuditCanvasMock();
        drawDungeonViewport(recPrev.ctx, dunA, 640, 480, 0.2);
        const staticCanvas0 = createdUpgrade[0]!;
        expect(staticCanvas0.width).toBeGreaterThan(640);

        degradePrev = true;
        recPrev.resetCounts();
        expect(() => drawDungeonViewport(recPrev.ctx, dunB, 640, 480, 0.3)).not.toThrow();
        expect(staticCanvas0.width, 'degraded prevCache.canvas width zeroed').toBe(0);
        expect(staticCanvas0.height, 'degraded prevCache.canvas height zeroed').toBe(0);
        expect(recPrev.drawOps.length).toBeGreaterThan(20);
        expect(recPrev.getSaveDepth()).toBe(0);

        // Returning to dunA must never blit released staticCanvas0
        recPrev.resetCounts();
        expect(() => drawDungeonViewport(recPrev.ctx, dunA, 640, 480, 0.4)).not.toThrow();
        expect(recPrev.drawImages.some((rec) => rec.image === staticCanvas0)).toBe(false);
        expect(recPrev.getSaveDepth()).toBe(0);
      });

      it('[e72b-P1-4c] drawDungeonViewport guards all 3 static-cache ctx.drawImage blits (fresh-build, cache-hit, incremental-patch) without caching unblittable surfaces and falls back cleanly to direct ctx draw', () => {
        const makeCanvasFactory = () => {
          const canvases: TrackedMockCanvas[] = [];
          const createElement = () => {
            const offMock = createAuditCanvasMock();
            const c: TrackedMockCanvas = {
              width: 0,
              height: 0,
              getContext: (kind: string) => (kind === '2d' ? offMock.ctx : null),
            };
            canvases.push(c);
            return c;
          };
          return { canvases, createElement };
        };

        const dunA = makeSmallDungeon(1, false);
        const dunB = makeSmallDungeon(1, true);

        // 1) Fresh-build ctx.drawImage throw: must NOT throw, must NOT cache unblittable canvas, zeroes backing, falls back directly, and recovers on next healthy ctx
        {
          disposeTileCaches();
          const { canvases, createElement } = makeCanvasFactory();
          installDocument({ createElement });

          const badMain = createAuditCanvasMock({ throwOnDrawImage: true });
          expect(() => drawDungeonViewport(badMain.ctx, dunA, 640, 480, 0.2)).not.toThrow();
          const unblittableStatic = canvases[0]!;
          expect(unblittableStatic.width, 'fresh-build failed static canvas width zeroed').toBe(0);
          expect(unblittableStatic.height, 'fresh-build failed static canvas height zeroed').toBe(0);
          expect(badMain.drawImages).toHaveLength(0);
          expect(badMain.drawOps.length, 'fresh-build fallback draws directly to ctx').toBeGreaterThan(20);
          expect(badMain.getSaveDepth()).toBe(0);

          // Next healthy frame on SAME dunA must NOT hit unblittableStatic -> must allocate & blit a fresh static canvas
          const countAfterBad = canvases.length;
          const goodMain = createAuditCanvasMock();
          expect(() => drawDungeonViewport(goodMain.ctx, dunA, 640, 480, 0.3)).not.toThrow();
          expect(canvases.length).toBeGreaterThan(countAfterBad);
          const freshStatic = canvases[countAfterBad]!;
          expect(freshStatic.width).toBeGreaterThan(640);
          expect(goodMain.drawImages.some((rec) => rec.image === freshStatic)).toBe(true);
          expect(goodMain.drawImages.some((rec) => rec.image === unblittableStatic)).toBe(false);
          expect(goodMain.getSaveDepth()).toBe(0);
        }

        // 2) Cache-hit ctx.drawImage throw: releases stale cache backing, allocates 0 extra static canvases during failed frame, falls back directly, and recovers on next healthy frame
        {
          disposeTileCaches();
          const { canvases, createElement } = makeCanvasFactory();
          installDocument({ createElement });

          const goodMain = createAuditCanvasMock();
          drawDungeonViewport(goodMain.ctx, dunA, 640, 480, 0.2);
          const hitStatic0 = canvases[0]!;
          expect(hitStatic0.width).toBeGreaterThan(640);
          const countBeforeHitThrow = canvases.length;

          const badMain = createAuditCanvasMock({ throwOnDrawImage: true });
          expect(() => drawDungeonViewport(badMain.ctx, dunA, 640, 480, 0.3)).not.toThrow();
          expect(hitStatic0.width, 'cache-hit failed static canvas width zeroed').toBe(0);
          expect(hitStatic0.height, 'cache-hit failed static canvas height zeroed').toBe(0);
          expect(canvases.length, 'cache-hit throw must not allocate a replacement offscreen canvas on same frame').toBe(
            countBeforeHitThrow,
          );
          expect(badMain.drawOps.length, 'cache-hit fallback draws directly to ctx').toBeGreaterThan(20);
          expect(badMain.getSaveDepth()).toBe(0);

          // Subsequent healthy frame rebuilds cleanly
          goodMain.resetCounts();
          expect(() => drawDungeonViewport(goodMain.ctx, dunA, 640, 480, 0.4)).not.toThrow();
          expect(canvases.length).toBeGreaterThan(countBeforeHitThrow);
          const rebuiltStatic = canvases[countBeforeHitThrow]!;
          expect(goodMain.drawImages.some((rec) => rec.image === rebuiltStatic)).toBe(true);
          expect(goodMain.drawImages.some((rec) => rec.image === hitStatic0)).toBe(false);
          expect(goodMain.getSaveDepth()).toBe(0);
        }

        // 3) Incremental-patch ctx.drawImage throw: does NOT publish patched cache, releases backing, falls back directly, and recovers on next healthy frame
        {
          disposeTileCaches();
          const { canvases, createElement } = makeCanvasFactory();
          installDocument({ createElement });

          const goodMain = createAuditCanvasMock();
          drawDungeonViewport(goodMain.ctx, dunA, 640, 480, 0.2);
          const patchStatic0 = canvases[0]!;
          expect(patchStatic0.width).toBeGreaterThan(640);
          const countBeforePatchThrow = canvases.length;

          const badMain = createAuditCanvasMock({ throwOnDrawImage: true });
          expect(() => drawDungeonViewport(badMain.ctx, dunB, 640, 480, 0.3)).not.toThrow();
          expect(patchStatic0.width, 'incremental-patch failed static canvas width zeroed').toBe(0);
          expect(patchStatic0.height, 'incremental-patch failed static canvas height zeroed').toBe(0);
          expect(badMain.drawOps.length, 'incremental-patch fallback draws directly to ctx').toBeGreaterThan(20);
          expect(badMain.getSaveDepth()).toBe(0);

          // Subsequent healthy frame on dunB must rebuild fresh canvas (never hit unblittable patchStatic0)
          goodMain.resetCounts();
          expect(() => drawDungeonViewport(goodMain.ctx, dunB, 640, 480, 0.4)).not.toThrow();
          expect(canvases.length).toBeGreaterThan(countBeforePatchThrow);
          const rebuiltAfterPatch = canvases[countBeforePatchThrow]!;
          expect(goodMain.drawImages.some((rec) => rec.image === rebuiltAfterPatch)).toBe(true);
          expect(goodMain.drawImages.some((rec) => rec.image === patchStatic0)).toBe(false);
          expect(goodMain.getSaveDepth()).toBe(0);
        }

        // 4) 5 consecutive fresh-build ctx.drawImage throws latch static cache (0 new static allocations after 5) & recover after disposeTileCaches()
        {
          disposeTileCaches();
          const { canvases, createElement } = makeCanvasFactory();
          installDocument({ createElement });

          for (let i = 0; i < 12; i += 1) {
            const badMain = createAuditCanvasMock({ throwOnDrawImage: true });
            expect(() => drawDungeonViewport(badMain.ctx, i % 2 === 0 ? dunA : dunB, 640, 480, i * 0.1)).not.toThrow();
            expect(badMain.drawOps.length).toBeGreaterThan(20);
            expect(badMain.getSaveDepth()).toBe(0);
          }
          const countAfterLatch = canvases.length;
          // 5 static probes + 1 cached lantern glow + 1 cached vignette = 7 total canvases across 12 frames
          expect(countAfterLatch).toBeLessThanOrEqual(7);
          const badMain13 = createAuditCanvasMock({ throwOnDrawImage: true });
          drawDungeonViewport(badMain13.ctx, dunA, 640, 480, 1.3);
          expect(canvases.length, 'latched static cache allocates 0 canvases').toBe(countAfterLatch);

          disposeTileCaches();
          const recoveredMain = createAuditCanvasMock();
          drawDungeonViewport(recoveredMain.ctx, dunA, 640, 480, 1.4);
          expect(recoveredMain.drawImages.length).toBeGreaterThanOrEqual(3);
          expect(recoveredMain.getSaveDepth()).toBe(0);
        }
      });

      it('[e72b-P2-8] drawPlayerToken never writes NaN or undefined to ctx.globalAlpha during chest core glow sprite blit when ctx.globalAlpha reads undefined or NaN', () => {
        // Provide a working offscreen canvas so getLanternGlowSprite() caches a non-null glow sprite
        installDocument({
          createElement: () => {
            const offMock = createAuditCanvasMock();
            return {
              width: 0,
              height: 0,
              getContext: (kind: string) => (kind === '2d' ? offMock.ctx : null),
            };
          },
        });

        for (const badAlphaValue of [undefined, Number.NaN] as const) {
          disposeTileCaches();
          const base = createAuditCanvasMock();
          const alphaWrites: unknown[] = [];
          const drawImageAlphas: unknown[] = [];
          let lastWrittenAlpha: unknown = badAlphaValue;
          const raw = base.ctx as unknown as Record<string, unknown>;
          const origDrawImage = raw.drawImage as (...args: unknown[]) => void;

          // Simulate a minimal/non-standard mock whose globalAlpha getter always returns undefined / NaN
          Object.defineProperty(raw, 'globalAlpha', {
            configurable: true,
            enumerable: true,
            get: () => badAlphaValue,
            set: (v: unknown) => {
              lastWrittenAlpha = v;
              alphaWrites.push(v);
            },
          });
          raw.drawImage = (...args: unknown[]) => {
            drawImageAlphas.push(lastWrittenAlpha);
            return origDrawImage(...args);
          };

          expect(
            () => drawPlayerToken(base.ctx, 120, 120, 48, 0.25),
            `globalAlpha=${String(badAlphaValue)} must not throw`,
          ).not.toThrow();

          // Both aura sprite and chest core sprite blits must have executed
          expect(drawImageAlphas.length, `globalAlpha=${String(badAlphaValue)}: aura + core blits`).toBe(2);
          for (const written of alphaWrites) {
            expect(
              typeof written === 'number' && Number.isFinite(written),
              `globalAlpha=${String(badAlphaValue)}: wrote non-finite alpha ${String(written)}`,
            ).toBe(true);
          }
          for (const blitAlpha of drawImageAlphas) {
            expect(
              typeof blitAlpha === 'number' && Number.isFinite(blitAlpha) && blitAlpha > 0,
              `globalAlpha=${String(badAlphaValue)}: drawImage ran with non-finite alpha ${String(blitAlpha)}`,
            ).toBe(true);
          }
          expect(drawImageAlphas[1]).toBeCloseTo(0.95, 6);
          expect(base.getSaveDepth()).toBe(0);
        }
      });

      it('[e72b-R2 P1-1] fresh-build ctx.drawImage throw after irregular-grid dimension change preserves aliased cellLookup so 3F patrol lanterns and 4F corrodeTide match direct no-document render', () => {
        const makeIrregularDungeon = (
          dim: number,
          floor: FloorNumber,
          extra?: Partial<DungeonRenderView>,
        ): DungeonRenderView => {
          const cells: DungeonRenderCell[] = [
            // Out-of-bounds cell forces !validGrid so cachedStaticDungeon stores a PackedCellLookup
            { x: -1, y: 0, walkable: false, fog: 'hidden', marker: 'none', hasLantern: false },
          ];
          for (let y = 0; y < dim; y += 1) {
            for (let x = 0; x < dim; x += 1) {
              const isWall = x === 0 || y === 0 || x === dim - 1 || y === dim - 1;
              cells.push({
                x,
                y,
                walkable: !isWall,
                fog: 'visible',
                marker: x === 2 && y === 2 ? 'sanctuary' : 'none',
                hasLantern: x === 1 && y === 1,
              });
            }
          }
          return {
            width: dim,
            height: dim,
            floor,
            playerX: 2,
            playerY: 3,
            cells,
            ...extra,
          };
        };

        const frame1Irregular5x5 = makeIrregularDungeon(5, 1);
        const frame2Configs: readonly { readonly label: string; readonly view: DungeonRenderView }[] = [
          {
            label: '3F patrolLanterns (6x6 irregular)',
            view: makeIrregularDungeon(6, 3, {
              patrolLanterns: [
                { x: 2, y: 2, lightRadius: 2.6 },
                { x: 3, y: 2, lightRadius: 2.6 },
              ],
            }),
          },
          {
            label: '4F corrodeTide surge (6x6 irregular)',
            view: makeIrregularDungeon(6, 4, {
              corrodeTide: {
                phase: 'surge',
                floodedMask: Array.from(
                  { length: 36 },
                  (_, idx) => idx === 2 * 6 + 2 || idx === 2 * 6 + 3 || idx === 3 * 6 + 2,
                ),
              },
            }),
          },
        ];

        const normalizeFillStyles = (styles: readonly unknown[]): string[] =>
          styles.map((s) => (typeof s === 'string' ? s : '<gradient>'));

        for (const cfg of frame2Configs) {
          // 1) Reference direct no-document render
          disposeTileCaches();
          installDocument(null);
          const refMain = createAuditCanvasMock();
          drawDungeonViewport(refMain.ctx, cfg.view, 640, 480, 0.4);
          expect(refMain.getSaveDepth()).toBe(0);

          // 2) Frame 1 (5x5 irregular -> caches prevCache.cellLookup) -> Frame 2 (6x6 irregular -> reuseSource === null,
          //    aliases prevCache.cellLookup, then fresh-build ctx.drawImage throws!)
          disposeTileCaches();
          const created: TrackedMockCanvas[] = [];
          installDocument({
            createElement: () => {
              const offMock = createAuditCanvasMock();
              const c: TrackedMockCanvas = {
                width: 0,
                height: 0,
                getContext: (kind: string) => (kind === '2d' ? offMock.ctx : null),
              };
              created.push(c);
              return c;
            },
          });

          const goodMain = createAuditCanvasMock();
          drawDungeonViewport(goodMain.ctx, frame1Irregular5x5, 640, 480, 0.2);
          const staticCanvas0 = created[0]!;
          expect(staticCanvas0.width).toBeGreaterThan(640);

          const badMain = createAuditCanvasMock({ throwOnDrawImage: true });
          expect(
            () => drawDungeonViewport(badMain.ctx, cfg.view, 640, 480, 0.4),
            `${cfg.label}: throwing fresh-build drawImage must not throw`,
          ).not.toThrow();
          expect(staticCanvas0.width, `${cfg.label}: failed static canvas zeroed`).toBe(0);
          expect(staticCanvas0.height, `${cfg.label}: failed static canvas zeroed`).toBe(0);
          expect(badMain.getSaveDepth()).toBe(0);
          expect(badMain.drawOps, `${cfg.label}: fallback ops must match direct no-document render`).toEqual(
            refMain.drawOps,
          );
          expect(
            normalizeFillStyles(badMain.fillStyles),
            `${cfg.label}: fallback fillStyles must match direct no-document render`,
          ).toEqual(normalizeFillStyles(refMain.fillStyles));
        }
      });

      it('[5f42-P1-3] public tiles.ts entry points cleanly no-op before ctx.save() on primitive, nullish, and { save, restore }-only stub contexts', () => {
        const dun = makeSmallDungeon(3, false);
        const sampleTile = {
          floor: 1 as const,
          gridX: 1,
          gridY: 1,
          walkable: true,
          fog: 'visible' as const,
          marker: 'exit' as const,
          hasLantern: true,
        };

        const invalidPrimitives: readonly unknown[] = [null, undefined, 'bad', 42, true, {}];
        for (const bad of invalidPrimitives) {
          const badCtx = bad as CanvasRenderingContext2D;
          expect(() => drawDungeonTile(badCtx, sampleTile, 0, 0, 48, 0.2)).not.toThrow();
          expect(() => drawPlayerToken(badCtx, 100, 100, 48, 0.2)).not.toThrow();
          expect(() => drawPatrolLanternBeacon(badCtx, 100, 100, 48, FLOOR_THEMES[3], 0.2, 0, 1)).not.toThrow();
          expect(() => drawDungeonViewport(badCtx, dun, 640, 480, 0.2)).not.toThrow();
        }

        const makeSaveRestoreOnlyStub = () => {
          let saves = 0;
          let restores = 0;
          const ctx = {
            save() {
              saves += 1;
            },
            restore() {
              restores += 1;
            },
          } as unknown as CanvasRenderingContext2D;
          return { ctx, getSaves: () => saves, getRestores: () => restores };
        };

        const tileStub = makeSaveRestoreOnlyStub();
        expect(() => drawDungeonTile(tileStub.ctx, sampleTile, 0, 0, 48, 0.2)).not.toThrow();
        expect(tileStub.getSaves()).toBe(0);
        expect(tileStub.getRestores()).toBe(0);

        const tokenStub = makeSaveRestoreOnlyStub();
        expect(() => drawPlayerToken(tokenStub.ctx, 100, 100, 48, 0.2)).not.toThrow();
        expect(tokenStub.getSaves()).toBe(0);
        expect(tokenStub.getRestores()).toBe(0);

        const beaconStub = makeSaveRestoreOnlyStub();
        expect(() =>
          drawPatrolLanternBeacon(beaconStub.ctx, 100, 100, 48, FLOOR_THEMES[3], 0.2, 0, 1),
        ).not.toThrow();
        expect(beaconStub.getSaves()).toBe(0);
        expect(beaconStub.getRestores()).toBe(0);

        const vpStub = makeSaveRestoreOnlyStub();
        expect(() => drawDungeonViewport(vpStub.ctx, dun, 640, 480, 0.2)).not.toThrow();
        expect(vpStub.getSaves()).toBe(0);
        expect(vpStub.getRestores()).toBe(0);
      });

      it('[A9B-2.1] drawPlayerToken and drawPatrolLanternBeacon reject contexts with ellipse that lack scale or translate before ctx.save()', () => {
        const makeInstrumentedCtx = (omitKeys: readonly string[], ensureEllipse = true) => {
          const base = createAuditCanvasMock();
          const raw = base.ctx as unknown as Record<string, unknown>;
          let saves = 0;
          let restores = 0;
          const origSave = raw.save as () => void;
          const origRestore = raw.restore as () => void;
          raw.save = () => {
            saves += 1;
            origSave();
          };
          raw.restore = () => {
            restores += 1;
            origRestore();
          };
          if (ensureEllipse) {
            raw.ellipse = () => {};
          }
          for (const key of omitKeys) {
            delete raw[key];
          }
          return {
            ctx: raw as unknown as CanvasRenderingContext2D,
            drawOps: base.drawOps,
            getSaves: () => saves,
            getRestores: () => restores,
          };
        };

        // drawPlayerToken: ellipse present, scale missing -> previously bypassed guard and crashed inside fillScaledEllipse
        const tokenNoScale = makeInstrumentedCtx(['scale'], true);
        expect(() => drawPlayerToken(tokenNoScale.ctx, 120, 120, 48, 0.25)).not.toThrow();
        expect(tokenNoScale.getSaves()).toBe(0);
        expect(tokenNoScale.getRestores()).toBe(0);
        expect(tokenNoScale.drawOps).toHaveLength(0);

        const tokenNoTranslate = makeInstrumentedCtx(['translate'], true);
        expect(() => drawPlayerToken(tokenNoTranslate.ctx, 120, 120, 48, 0.25)).not.toThrow();
        expect(tokenNoTranslate.getSaves()).toBe(0);
        expect(tokenNoTranslate.getRestores()).toBe(0);
        expect(tokenNoTranslate.drawOps).toHaveLength(0);

        // drawPatrolLanternBeacon: ellipse present, missing scale / translate / both -> previously bypassed guard and crashed in fillScaledEllipse
        for (const omitted of [['scale'], ['translate'], ['translate', 'scale']] as const) {
          const beaconRec = makeInstrumentedCtx(omitted, true);
          expect(
            () => drawPatrolLanternBeacon(beaconRec.ctx, 120, 120, 48, FLOOR_THEMES[3], 0.25, 0, 1),
            `drawPatrolLanternBeacon with ellipse missing ${omitted.join('+')}`,
          ).not.toThrow();
          expect(beaconRec.getSaves(), `beacon missing ${omitted.join('+')}: 0 saves`).toBe(0);
          expect(beaconRec.getRestores(), `beacon missing ${omitted.join('+')}: 0 restores`).toBe(0);
          expect(beaconRec.drawOps, `beacon missing ${omitted.join('+')}: 0 drawOps`).toHaveLength(0);
        }
      });

      it('[A9B-2.2] drawDungeonTile (1F wall & lantern tiles) and drawDungeonViewport no-op before ctx.save() without closePath/arc and degrade cleanly without throwing when strokeRect/translate/scale are omitted ([WORLD-AUD-5.4] fallback parity)', () => {
        const wallTiles1F = [0, 1, 2, 3].map((gx) => ({
          floor: 1 as const,
          gridX: gx,
          gridY: 0,
          walkable: false,
          fog: 'visible' as const,
          marker: 'none' as const,
          hasLantern: false,
        }));
        const lanternFloorTile1F = {
          floor: 1 as const,
          gridX: 1,
          gridY: 2,
          walkable: true,
          fog: 'visible' as const,
          marker: 'none' as const,
          hasLantern: true,
        };
        const lanternWallTile2F = {
          floor: 2 as const,
          gridX: 2,
          gridY: 0,
          walkable: false,
          fog: 'visible' as const,
          marker: 'none' as const,
          hasLantern: true,
        };
        const dun = makeSmallDungeon(1, false);
        const requiredMissing = ['closePath', 'arc'] as const;
        const optionalFallbackMissing = ['strokeRect', 'translate', 'scale'] as const;

        const makeMissingKeyCtx = (missingKey: string) => {
          const base = createAuditCanvasMock();
          const raw = base.ctx as unknown as Record<string, unknown>;
          let saves = 0;
          let restores = 0;
          const origSave = raw.save as () => void;
          const origRestore = raw.restore as () => void;
          raw.save = () => {
            saves += 1;
            origSave();
          };
          raw.restore = () => {
            restores += 1;
            origRestore();
          };
          delete raw[missingKey];
          return {
            ctx: raw as unknown as CanvasRenderingContext2D,
            drawOps: base.drawOps,
            getSaves: () => saves,
            getRestores: () => restores,
            getMinSaveDepth: base.getMinSaveDepth,
          };
        };

        installDocument(null);
        const probeTiles = [
          ...wallTiles1F.map((t, i) => [`1F wall[${i}]`, t] as const),
          ['1F lantern floor', lanternFloorTile1F] as const,
          ['2F lantern wall', lanternWallTile2F] as const,
        ];
        for (const missingKey of requiredMissing) {
          for (const [label, tile] of probeTiles) {
            const tileRec = makeMissingKeyCtx(missingKey);
            expect(
              () => drawDungeonTile(tileRec.ctx, tile, 0, 0, 48, 0.25),
              `drawDungeonTile(${label}) missing ${missingKey}`,
            ).not.toThrow();
            expect(tileRec.getSaves(), `drawDungeonTile(${label}) missing ${missingKey}: 0 saves`).toBe(0);
            expect(tileRec.getRestores(), `drawDungeonTile(${label}) missing ${missingKey}: 0 restores`).toBe(0);
            expect(tileRec.drawOps, `drawDungeonTile(${label}) missing ${missingKey}: 0 drawOps`).toHaveLength(0);
          }

          const vpRec = makeMissingKeyCtx(missingKey);
          expect(
            () => drawDungeonViewport(vpRec.ctx, dun, 640, 480, 0.25),
            `drawDungeonViewport missing ${missingKey}`,
          ).not.toThrow();
          expect(vpRec.getSaves(), `drawDungeonViewport missing ${missingKey}: 0 saves`).toBe(0);
          expect(vpRec.getRestores(), `drawDungeonViewport missing ${missingKey}: 0 restores`).toBe(0);
          expect(vpRec.drawOps, `drawDungeonViewport missing ${missingKey}: 0 drawOps`).toHaveLength(0);
        }
        for (const missingKey of optionalFallbackMissing) {
          for (const [label, tile] of probeTiles) {
            const tileRec = makeMissingKeyCtx(missingKey);
            expect(
              () => drawDungeonTile(tileRec.ctx, tile, 0, 0, 48, 0.25),
              `drawDungeonTile(${label}) missing optional ${missingKey}`,
            ).not.toThrow();
            expect(
              tileRec.getSaves(),
              `drawDungeonTile(${label}) missing optional ${missingKey}: balanced save/restore`,
            ).toBe(tileRec.getRestores());
            expect(tileRec.getMinSaveDepth()).toBe(0);
            expect(
              tileRec.drawOps.length,
              `drawDungeonTile(${label}) missing optional ${missingKey}: fallback drawOps > 0`,
            ).toBeGreaterThan(0);
          }

          const vpRec = makeMissingKeyCtx(missingKey);
          expect(
            () => drawDungeonViewport(vpRec.ctx, dun, 640, 480, 0.25),
            `drawDungeonViewport missing optional ${missingKey}`,
          ).not.toThrow();
          expect(
            vpRec.getSaves(),
            `drawDungeonViewport missing optional ${missingKey}: balanced save/restore`,
          ).toBe(vpRec.getRestores());
          expect(vpRec.getMinSaveDepth()).toBe(0);
          expect(
            vpRec.drawOps.length,
            `drawDungeonViewport missing optional ${missingKey}: fallback drawOps > 0`,
          ).toBeGreaterThan(0);
        }
      });

      it('[A9B-2.4] drawCreature cleanly no-ops before ctx.save() on { save, restore }-only stubs and single-missing-primitive contexts', () => {
        const directSpec: CreatureRenderSpec = {
          speciesId: 'a9b_2_4_probe',
          clan: 'corrode',
          element: 'water',
          facing: 'right',
          hitFlash: 0,
        };
        const flashSpec = makeFlashingSpec();

        // 1) { save, restore }-only stub (direct size=96, cache-eligible size=48, and hitFlash)
        for (const [label, spec, size] of [
          ['direct 96px', directSpec, 96],
          ['cache-eligible 48px', directSpec, 48],
          ['hitFlash 96px', flashSpec, 96],
        ] as const) {
          let saves = 0;
          let restores = 0;
          const stubCtx = {
            save() {
              saves += 1;
            },
            restore() {
              restores += 1;
            },
          } as unknown as CanvasRenderingContext2D;
          expect(
            () => drawCreature(stubCtx, spec, 64, 64, size, 0.2),
            `drawCreature({save,restore}, ${label})`,
          ).not.toThrow();
          expect(saves, `drawCreature({save,restore}, ${label}): 0 saves`).toBe(0);
          expect(restores, `drawCreature({save,restore}, ${label}): 0 restores`).toBe(0);
        }

        // 2) Full mock omitting each required creature drawing primitive one at a time
        const requiredCreaturePrimitives = [
          'translate',
          'scale',
          'rotate',
          'beginPath',
          'moveTo',
          'lineTo',
          'closePath',
          'fill',
          'stroke',
          'arc',
        ] as const;
        for (const missingKey of requiredCreaturePrimitives) {
          const base = createAuditCanvasMock();
          const raw = base.ctx as unknown as Record<string, unknown>;
          let saves = 0;
          let restores = 0;
          const origSave = raw.save as () => void;
          const origRestore = raw.restore as () => void;
          raw.save = () => {
            saves += 1;
            origSave();
          };
          raw.restore = () => {
            restores += 1;
            origRestore();
          };
          delete raw[missingKey];

          const partialCtx = raw as unknown as CanvasRenderingContext2D;
          expect(
            () => drawCreature(partialCtx, directSpec, 64, 64, 96, 0.2),
            `drawCreature direct missing ${missingKey}`,
          ).not.toThrow();
          expect(
            () => drawCreature(partialCtx, flashSpec, 64, 64, 96, 0.2),
            `drawCreature hitFlash missing ${missingKey}`,
          ).not.toThrow();
          expect(saves, `drawCreature missing ${missingKey}: 0 saves`).toBe(0);
          expect(restores, `drawCreature missing ${missingKey}: 0 restores`).toBe(0);
          expect(base.drawOps, `drawCreature missing ${missingKey}: 0 drawOps`).toHaveLength(0);
        }
      });
    });
  });
});
