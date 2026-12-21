import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { VIEWPORT } from '../src/render/coords';
import {
  disposeTileCaches,
  drawDungeonViewport,
  type DungeonRenderCell,
  type DungeonRenderView,
} from '../src/render/tiles';

type HostileCompositeMode =
  | 'throwing-getter'
  | 'throwing-setter'
  | 'throwing-getter-and-setter'
  | 'readonly-getter'
  | 'throw-on-restore-write'
  | 'empty-string-getter'
  | 'whitespace-only-getter'
  | 'unknown-op-getter';

interface CompositeHarness {
  readonly ctx: CanvasRenderingContext2D;
  readonly getSaveDepth: () => number;
  readonly getSaveCount: () => number;
  readonly getRestoreCount: () => number;
  readonly getCompositeWrites: () => readonly string[];
}

function createCompositeHarness(mode: HostileCompositeMode): CompositeHarness {
  let saveDepth = 0;
  let saveCount = 0;
  let restoreCount = 0;
  let compositeValue: GlobalCompositeOperation = 'source-over';
  let writeAttemptCount = 0;
  const compositeWrites: string[] = [];

  const base: Record<string, unknown> = {
    canvas: { width: VIEWPORT.width, height: VIEWPORT.height },
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    save(): void {
      saveDepth += 1;
      saveCount += 1;
    },
    restore(): void {
      saveDepth -= 1;
      restoreCount += 1;
    },
    beginPath(): void {},
    closePath(): void {},
    moveTo(): void {},
    lineTo(): void {},
    quadraticCurveTo(): void {},
    bezierCurveTo(): void {},
    arc(): void {},
    rect(): void {},
    clip(): void {},
    clearRect(): void {},
    fillRect(): void {},
    strokeRect(): void {},
    fill(): void {},
    stroke(): void {},
    translate(): void {},
    scale(): void {},
    rotate(): void {},
    drawImage(): void {},
    createLinearGradient() {
      return { addColorStop(): void {} };
    },
    createRadialGradient() {
      return { addColorStop(): void {} };
    },
  };

  if (mode === 'throwing-getter') {
    Object.defineProperty(base, 'globalCompositeOperation', {
      configurable: true,
      enumerable: true,
      get() {
        throw new Error('REVOKED_COMPOSITE_GET');
      },
      set(v: GlobalCompositeOperation) {
        compositeValue = v;
        compositeWrites.push(String(v));
      },
    });
  } else if (mode === 'throwing-setter') {
    Object.defineProperty(base, 'globalCompositeOperation', {
      configurable: true,
      enumerable: true,
      get() {
        return compositeValue;
      },
      set(v: GlobalCompositeOperation) {
        compositeWrites.push(String(v));
        throw new Error('REVOKED_COMPOSITE_SET');
      },
    });
  } else if (mode === 'throwing-getter-and-setter') {
    Object.defineProperty(base, 'globalCompositeOperation', {
      configurable: true,
      enumerable: true,
      get() {
        throw new Error('REVOKED_COMPOSITE_GET');
      },
      set(v: GlobalCompositeOperation) {
        compositeWrites.push(String(v));
        throw new Error('REVOKED_COMPOSITE_SET');
      },
    });
  } else if (mode === 'readonly-getter') {
    Object.defineProperty(base, 'globalCompositeOperation', {
      configurable: true,
      enumerable: true,
      get() {
        return 'screen';
      },
    });
  } else if (mode === 'throw-on-restore-write') {
    compositeValue = 'screen';
    Object.defineProperty(base, 'globalCompositeOperation', {
      configurable: true,
      enumerable: true,
      get() {
        return compositeValue;
      },
      set(v: GlobalCompositeOperation) {
        writeAttemptCount += 1;
        compositeWrites.push(String(v));
        if (writeAttemptCount >= 2) {
          throw new Error('REVOKED_COMPOSITE_RESTORE');
        }
        compositeValue = v;
      },
    });
  } else if (mode === 'whitespace-only-getter' || mode === 'unknown-op-getter') {
    const badInitial = mode === 'whitespace-only-getter' ? '   ' : 'bogus-op';
    let stored: string = badInitial;
    const validOps = new Set([
      'source-over', 'source-in', 'source-out', 'source-atop',
      'destination-over', 'destination-in', 'destination-out', 'destination-atop',
      'lighter', 'copy', 'xor', 'multiply', 'screen', 'overlay', 'darken', 'lighten',
      'color-dodge', 'color-burn', 'hard-light', 'soft-light', 'difference', 'exclusion',
      'hue', 'saturation', 'color', 'luminosity',
    ]);
    Object.defineProperty(base, 'globalCompositeOperation', {
      configurable: true,
      enumerable: true,
      get() {
        return stored;
      },
      set(v: string) {
        compositeWrites.push(String(v));
        if (validOps.has(v)) {
          stored = v;
        }
      },
    });
  } else {
    Object.defineProperty(base, 'globalCompositeOperation', {
      configurable: true,
      enumerable: true,
      get() {
        return '';
      },
      set(v: GlobalCompositeOperation) {
        compositeValue = v;
        compositeWrites.push(String(v));
      },
    });
  }

  return {
    ctx: base as unknown as CanvasRenderingContext2D,
    getSaveDepth: () => saveDepth,
    getSaveCount: () => saveCount,
    getRestoreCount: () => restoreCount,
    getCompositeWrites: () => compositeWrites,
  };
}

function buildLitViewportView(): DungeonRenderView {
  const width = 7;
  const height = 7;
  const cells: DungeonRenderCell[] = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const walkable = x >= 1 && x <= 5 && y >= 1 && y <= 5;
      cells.push({
        x,
        y,
        walkable,
        fog: 'visible',
        marker: x === 2 && y === 2 ? 'relic' : 'none',
        hasLantern: (x === 3 && y === 0) || (x === 4 && y === 4),
      });
    }
  }
  return {
    floor: 1,
    width,
    height,
    playerX: 3,
    playerY: 3,
    cells,
  };
}

afterEach(() => {
  disposeTileCaches();
});

describe('[WORLD-AUD-64.4][P1] Pass 3 drawLightPoolsForClip hostile globalCompositeOperation isolation & save/clip stack unwind', () => {
  it('1. degrades cleanly with saveDepth === 0 and balanced save/restore across all 6 hostile globalCompositeOperation modes', () => {
    const view = buildLitViewportView();
    const modes: readonly HostileCompositeMode[] = [
      'throwing-getter',
      'throwing-setter',
      'throwing-getter-and-setter',
      'readonly-getter',
      'throw-on-restore-write',
      'empty-string-getter',
      'whitespace-only-getter',
      'unknown-op-getter',
    ];

    for (const mode of modes) {
      disposeTileCaches();
      const harness = createCompositeHarness(mode);
      expect(
        () => drawDungeonViewport(harness.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.5),
        `drawDungeonViewport must not throw or leak stack under mode=${mode}`,
      ).not.toThrow();
      expect(harness.getSaveDepth(), `mode=${mode} saveDepth must return to 0`).toBe(0);
      expect(harness.getSaveCount(), `mode=${mode} save/restore counts must match`).toBe(
        harness.getRestoreCount(),
      );
      expect(harness.getSaveCount(), `mode=${mode} must actually enter drawLightPoolsForClip`).toBeGreaterThan(0);

      if (
        mode === 'empty-string-getter' ||
        mode === 'whitespace-only-getter' ||
        mode === 'unknown-op-getter'
      ) {
        expect(harness.getCompositeWrites()).toContain('lighter');
        expect(harness.getCompositeWrites()[harness.getCompositeWrites().length - 1]).toBe(
          'source-over',
        );
        if (mode !== 'empty-string-getter') {
          expect(harness.ctx.globalCompositeOperation).toBe('source-over');
        }
      }
    }
  });

  it('2. keeps ctx.restore() guaranteed even when both a mid-draw arc() AND the finally composite restore throw', () => {
    const view = buildLitViewportView();
    let saveDepth = 0;
    let compositeValue: GlobalCompositeOperation = 'screen';
    let compositeWrites = 0;
    let sawLighterArc = false;

    const hostileObj: Record<string, unknown> = {
      canvas: { width: VIEWPORT.width, height: VIEWPORT.height },
      fillStyle: '#000000',
      strokeStyle: '#000000',
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      miterLimit: 10,
      get globalCompositeOperation() {
        return compositeValue;
      },
      set globalCompositeOperation(v: GlobalCompositeOperation) {
        compositeWrites += 1;
        if (compositeWrites >= 2) {
          throw new Error('COMPOSITE_RESTORE_THROW');
        }
        compositeValue = v;
      },
      save(): void {
        saveDepth += 1;
      },
      restore(): void {
        saveDepth -= 1;
      },
      beginPath(): void {},
      closePath(): void {},
      moveTo(): void {},
      lineTo(): void {},
      quadraticCurveTo(): void {},
      bezierCurveTo(): void {},
      arc(): void {
        if (compositeValue === 'lighter') {
          sawLighterArc = true;
          throw new Error('MID_DRAW_LIGHTER_ARC_FAIL');
        }
      },
      rect(): void {},
      clip(): void {},
      clearRect(): void {},
      fillRect(): void {},
      strokeRect(): void {},
      fill(): void {},
      stroke(): void {},
      translate(): void {},
      scale(): void {},
      rotate(): void {},
      createLinearGradient() {
        return { addColorStop(): void {} };
      },
      createRadialGradient() {
        return { addColorStop(): void {} };
      },
    };

    expect(() =>
      drawDungeonViewport(
        hostileObj as unknown as CanvasRenderingContext2D,
        view,
        VIEWPORT.width,
        VIEWPORT.height,
        0.5,
      ),
    ).toThrow('MID_DRAW_LIGHTER_ARC_FAIL');
    expect(sawLighterArc).toBe(true);
    expect(saveDepth, 'ctx.restore() must still run even if composite restore throws').toBe(0);
  });

  it('3. static source check: drawLightPoolsForClip delegates composite get/set to try/catch helpers with nested finally restore', () => {
    const src = fs.readFileSync(path.resolve('src/render/tiles.ts'), 'utf8');
    expect(src).toContain('function readSafeCompositeOperation(');
    expect(src).toContain('function writeSafeCompositeOperation(');
    const fnStart = src.indexOf('function drawLightPoolsForClip(');
    expect(fnStart).toBeGreaterThan(-1);
    const fnEnd = src.indexOf('function isBellNodalAmbientAnchor(', fnStart);
    expect(fnEnd).toBeGreaterThan(fnStart);
    const body = src.slice(fnStart, fnEnd);
    expect(body).toContain('readSafeCompositeOperation(ctx)');
    expect(body).toContain("writeSafeCompositeOperation(ctx, 'lighter')");
    expect(body).toContain('writeSafeCompositeOperation(ctx, prevCompositeOp)');
    expect(body).not.toContain('ctx.globalCompositeOperation');
  });
});
