import { describe, expect, it } from 'vitest';
import type { FogState, RoomMarker } from '../src/render/coords';
import { drawCreature, type CreatureRenderSpec } from '../src/render/creatures';
import type { ClanId, ElementId } from '../src/render/palette';
import {
  drawDungeonTile,
  drawDungeonViewport,
  drawPlayerToken,
  type DungeonRenderCell,
  type DungeonRenderView,
} from '../src/render/tiles';

interface MockGradient {
  addColorStop(offset: number, color: string): void;
}

interface RecordedCtx {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: string[];
  readonly saveDepth: () => number;
}

function createRecordingCanvas2D(): RecordedCtx {
  const ops: string[] = [];
  let depth = 0;

  const makeGrad = (): MockGradient => ({
    addColorStop() {
      // no-op
    },
  });

  const mock = {
    strokeStyle: '',
    fillStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    save(): void {
      depth += 1;
      ops.push('save');
    },
    restore(): void {
      depth -= 1;
      ops.push('restore');
    },
    translate(x: number, y: number): void {
      ops.push(`translate(${x.toFixed(1)},${y.toFixed(1)})`);
    },
    scale(x: number, y: number): void {
      ops.push(`scale(${x.toFixed(2)},${y.toFixed(2)})`);
    },
    rotate(a: number): void {
      ops.push(`rotate(${a.toFixed(2)})`);
    },
    beginPath(): void {
      ops.push('beginPath');
    },
    closePath(): void {
      ops.push('closePath');
    },
    moveTo(x: number, y: number): void {
      ops.push(`moveTo(${x.toFixed(1)},${y.toFixed(1)})`);
    },
    lineTo(x: number, y: number): void {
      ops.push(`lineTo(${x.toFixed(1)},${y.toFixed(1)})`);
    },
    arc(): void {
      ops.push('arc');
    },
    ellipse(): void {
      ops.push('ellipse');
    },
    bezierCurveTo(): void {
      ops.push('bezierCurveTo');
    },
    quadraticCurveTo(): void {
      ops.push('quadraticCurveTo');
    },
    rect(): void {
      ops.push('rect');
    },
    clip(): void {
      ops.push('clip');
    },
    stroke(): void {
      ops.push('stroke');
    },
    fill(): void {
      ops.push('fill');
    },
    strokeRect(): void {
      ops.push('strokeRect');
    },
    fillRect(): void {
      ops.push('fillRect');
    },
    clearRect(): void {
      ops.push('clearRect');
    },
    setLineDash(segments: readonly number[]): void {
      ops.push(`setLineDash(${segments.length})`);
    },
    createLinearGradient: makeGrad,
    createRadialGradient: makeGrad,
    getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
  };

  return {
    ctx: mock as unknown as CanvasRenderingContext2D,
    ops,
    saveDepth: () => depth,
  };
}

describe('Procedural ink-and-jade creature renderer', () => {
  const clans: readonly ClanId[] = ['corrode', 'seal', 'echo', 'ember'];
  const elements: readonly ElementId[] = ['metal', 'wood', 'water', 'fire', 'earth'];

  it('draws deterministically across all 4 clans, 5 elements, and sizes 32/64/128', () => {
    for (const clan of clans) {
      for (const element of elements) {
        const spec: CreatureRenderSpec = {
          speciesId: `test_${clan}_${element}`,
          clan,
          element,
          affixes: ['affix_a', 'affix_b'],
        };
        for (const size of [32, 64, 128]) {
          const recA = createRecordingCanvas2D();
          const recB = createRecordingCanvas2D();
          drawCreature(recA.ctx, spec, size / 2, size / 2, size, 1.25);
          drawCreature(recB.ctx, spec, size / 2, size / 2, size, 1.25);
          expect(recA.saveDepth()).toBe(0);
          expect(recA.ops.length).toBeGreaterThan(20);
          expect(recA.ops).toEqual(recB.ops);
        }
      }
    }
  });

  it('produces structurally distinct draw sequences across all 4 clans at 32px and 128px', () => {
    for (const size of [32, 128]) {
      const signatures = new Set<string>();
      for (const clan of clans) {
        const rec = createRecordingCanvas2D();
        drawCreature(
          rec.ctx,
          { speciesId: 'shared_seed_01', clan, element: 'water' },
          size / 2,
          size / 2,
          size,
          0.5,
        );
        signatures.add(rec.ops.join('|'));
      }
      expect(signatures.size).toBe(4);
    }
  });

  it('alters geometry meaningfully for isBoss, undiscovered, facing="left", and hitFlash states', () => {
    for (const clan of clans) {
      const baseSpec: CreatureRenderSpec = {
        speciesId: `variant_${clan}_01`,
        clan,
        element: 'metal',
      };
      const base = createRecordingCanvas2D();
      drawCreature(base.ctx, baseSpec, 64, 64, 128, 0.5);
      expect(base.saveDepth()).toBe(0);
      expect(base.ops).not.toContain('scale(-1.00,1.00)');

      const boss = createRecordingCanvas2D();
      drawCreature(boss.ctx, { ...baseSpec, isBoss: true }, 64, 64, 128, 0.5);
      expect(boss.saveDepth()).toBe(0);
      expect(boss.ops.length).toBeGreaterThan(base.ops.length);

      const hidden = createRecordingCanvas2D();
      drawCreature(hidden.ctx, { ...baseSpec, undiscovered: true }, 64, 64, 128, 0.5);
      expect(hidden.saveDepth()).toBe(0);
      expect(hidden.ops).not.toEqual(base.ops);
      expect(hidden.ops.some((op) => op === 'setLineDash(2)')).toBe(true);

      const flipped = createRecordingCanvas2D();
      drawCreature(flipped.ctx, { ...baseSpec, facing: 'left' }, 64, 64, 128, 0.5);
      expect(flipped.saveDepth()).toBe(0);
      expect(flipped.ops).toContain('scale(-1.00,1.00)');

      const flashed = createRecordingCanvas2D();
      drawCreature(flashed.ctx, { ...baseSpec, hitFlash: 0.8 }, 64, 64, 128, 0.5);
      expect(flashed.saveDepth()).toBe(0);
      expect(flashed.ops.length).toBeGreaterThan(base.ops.length);

      if (clan === 'echo') {
        const baseArcs = base.ops.filter((op) => op === 'arc').length;
        const flashArcs = flashed.ops.filter((op) => op === 'arc').length;
        // Echo vector fallback flash covers outer ring, inner jade ring, and flanking waves.
        expect(flashArcs).toBeGreaterThanOrEqual(baseArcs + 2);
      }
    }
  });

  it('safely guards degenerate sizes and non-finite coordinates', () => {
    const rec = createRecordingCanvas2D();
    drawCreature(rec.ctx, { speciesId: 'x', clan: 'seal', element: 'earth' }, 16, 16, 0);
    drawCreature(rec.ctx, { speciesId: 'x', clan: 'seal', element: 'earth' }, 16, 16, -12);
    drawCreature(rec.ctx, { speciesId: 'x', clan: 'seal', element: 'earth' }, Number.NaN, 16, 32);
    expect(rec.saveDepth()).toBe(0);
    expect(rec.ops.length).toBe(0);
  });
});

describe('Procedural nocturnal ruin dungeon tile renderer', () => {
  it('draws all fog states, walkable/wall masonry, floor & wall lanterns, and markers deterministically', () => {
    const fogs: readonly FogState[] = ['hidden', 'explored', 'visible'];
    const markers: readonly RoomMarker[] = [
      'none',
      'entrance',
      'encounter',
      'relic',
      'sanctuary',
      'exit',
      'boss',
    ];

    for (const fog of fogs) {
      for (const walkable of [false, true]) {
        for (const hasLantern of [false, true]) {
          for (const marker of markers) {
            const tile = { gridX: 3, gridY: 4, walkable, fog, marker, hasLantern };
            const recA = createRecordingCanvas2D();
            const recB = createRecordingCanvas2D();
            drawDungeonTile(recA.ctx, tile, 0, 0, 48, 1.1);
            drawDungeonTile(recB.ctx, tile, 0, 0, 48, 1.1);
            expect(recA.saveDepth()).toBe(0);
            expect(recA.ops.length).toBeGreaterThan(2);
            expect(recA.ops).toEqual(recB.ops);
          }
        }
      }
    }
  });

  it('suppresses markers and lanterns under hidden fog and distinguishes explored vs visible tiles', () => {
    const hiddenPlain = createRecordingCanvas2D();
    const hiddenBossLantern = createRecordingCanvas2D();
    drawDungeonTile(
      hiddenPlain.ctx,
      { gridX: 2, gridY: 3, walkable: true, fog: 'hidden', marker: 'none', hasLantern: false },
      0,
      0,
      48,
      1.0,
    );
    drawDungeonTile(
      hiddenBossLantern.ctx,
      { gridX: 2, gridY: 3, walkable: false, fog: 'hidden', marker: 'boss', hasLantern: true },
      0,
      0,
      48,
      1.0,
    );
    expect(hiddenBossLantern.ops).toEqual(hiddenPlain.ops);

    const visibleTile = createRecordingCanvas2D();
    const exploredTile = createRecordingCanvas2D();
    drawDungeonTile(
      visibleTile.ctx,
      { gridX: 2, gridY: 3, walkable: true, fog: 'visible', marker: 'relic', hasLantern: false },
      0,
      0,
      48,
      1.0,
    );
    drawDungeonTile(
      exploredTile.ctx,
      { gridX: 2, gridY: 3, walkable: true, fog: 'explored', marker: 'relic', hasLantern: false },
      0,
      0,
      48,
      1.0,
    );
    expect(exploredTile.ops).not.toEqual(visibleTile.ops);
    expect(exploredTile.ops.filter((op) => op === 'fillRect').length).toBeGreaterThan(
      visibleTile.ops.filter((op) => op === 'fillRect').length,
    );

    // Wall-mounted lantern adds sconce operations over an unlit wall.
    const darkWall = createRecordingCanvas2D();
    const litWall = createRecordingCanvas2D();
    drawDungeonTile(
      darkWall.ctx,
      { gridX: 1, gridY: 1, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
      0,
      0,
      48,
      1.0,
    );
    drawDungeonTile(
      litWall.ctx,
      { gridX: 1, gridY: 1, walkable: false, fog: 'visible', marker: 'none', hasLantern: true },
      0,
      0,
      48,
      1.0,
    );
    expect(litWall.ops.length).toBeGreaterThan(darkWall.ops.length);
  });

  it('renders a complete dungeon viewport and player token deterministically and guards degenerate inputs', () => {
    const cells: DungeonRenderCell[] = [];
    for (let y = 0; y < 5; y++) {
      for (let x = 0; x < 5; x++) {
        const isBorder = x === 0 || y === 0 || x === 4 || y === 4;
        cells.push({
          x,
          y,
          walkable: !isBorder,
          fog: x === 0 ? 'hidden' : y === 4 ? 'explored' : 'visible',
          marker: x === 3 && y === 2 ? 'exit' : x === 1 && y === 2 ? 'relic' : 'none',
          hasLantern: (x === 1 && y === 0) || (x === 1 && y === 1),
        });
      }
    }
    const dungeon: DungeonRenderView = {
      width: 5,
      height: 5,
      playerX: 2,
      playerY: 2,
      cells,
    };

    const vpA = createRecordingCanvas2D();
    const vpB = createRecordingCanvas2D();
    drawDungeonViewport(vpA.ctx, dungeon, 1280, 720, 0.9);
    drawDungeonViewport(vpB.ctx, dungeon, 1280, 720, 0.9);
    expect(vpA.saveDepth()).toBe(0);
    expect(vpA.ops.length).toBeGreaterThan(100);
    expect(vpA.ops).toEqual(vpB.ops);

    const tokenA = createRecordingCanvas2D();
    const tokenB = createRecordingCanvas2D();
    drawPlayerToken(tokenA.ctx, 100, 100, 48, 0.9);
    drawPlayerToken(tokenB.ctx, 100, 100, 48, 0.9);
    expect(tokenA.saveDepth()).toBe(0);
    expect(tokenA.ops.length).toBeGreaterThan(10);
    expect(tokenA.ops).toEqual(tokenB.ops);

    // Degenerate inputs cleanly no-op without throwing or leaking save state.
    const deg = createRecordingCanvas2D();
    drawDungeonTile(
      deg.ctx,
      { gridX: 0, gridY: 0, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
      0,
      0,
      0,
    );
    drawDungeonTile(
      deg.ctx,
      { gridX: 0, gridY: 0, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
      Number.NaN,
      0,
      48,
    );
    drawPlayerToken(deg.ctx, 10, 10, -4);
    drawDungeonViewport(deg.ctx, dungeon, 0, 720);
    expect(deg.ops.length).toBe(0);
    expect(deg.saveDepth()).toBe(0);
  });
});
