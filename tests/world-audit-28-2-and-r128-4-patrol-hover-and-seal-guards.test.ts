import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { VIEWPORT, hashVisualSeed, type FogState, type RoomMarker } from '../src/render/coords';
import { FLOOR_THEMES, hashGridSeed } from '../src/render/floorThemes';
import {
  SEAL_COURT_VERDIGRIS_PATINA,
  disposeTileCaches,
  drawDungeonViewport,
  drawFloorRoomSeal,
  drawLanternSconce,
  drawSealCourtAmbientOverlay,
  drawWallRoomSeal,
  type DungeonRenderCell,
  type DungeonRenderView,
  type PatrolLanternRenderItem,
  type TileRenderInput,
} from '../src/render/tiles';

interface RecordedPoint {
  readonly x: number;
  readonly y: number;
}

interface RecordedLightPool {
  readonly cx: number;
  readonly cy: number;
  readonly radius: number;
}

interface RecordedOp {
  readonly op: 'save' | 'restore' | 'clip' | 'fill' | 'stroke' | 'fillRect' | 'clearRect' | 'drawImage';
  readonly style?: string;
  readonly alpha?: number;
  readonly compositeOp?: string;
  readonly points?: readonly RecordedPoint[];
}

interface CtxSnapshot {
  fillStyle: unknown;
  strokeStyle: unknown;
  lineWidth: number;
  lineCap: CanvasLineCap;
  lineJoin: CanvasLineJoin;
  alpha: number;
  globalCompositeOperation: GlobalCompositeOperation;
  tx: number;
  ty: number;
  sx: number;
  sy: number;
}

interface RecordingCtxHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: RecordedOp[];
  readonly lightPools: RecordedLightPool[];
  readonly nonFiniteCalls: string[];
  readonly getSaveDepth: () => number;
}

function createRecordingCtx(): RecordingCtxHandle {
  const ops: RecordedOp[] = [];
  const lightPools: RecordedLightPool[] = [];
  const nonFiniteCalls: string[] = [];
  let saveDepth = 0;
  let fillStyle: unknown = '#000000';
  let strokeStyle: unknown = '#000000';
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let currentAlpha = 1;
  let globalCompositeOperation: GlobalCompositeOperation = 'source-over';
  let pendingPoints: { x: number; y: number }[] = [];
  let tx = 0;
  let ty = 0;
  let sx = 1;
  let sy = 1;
  const stack: CtxSnapshot[] = [];

  const checkFinite = (label: string, vals: readonly number[]): void => {
    for (let i = 0; i < vals.length; i += 1) {
      const v = vals[i];
      if (v === undefined || !Number.isFinite(v)) {
        nonFiniteCalls.push(`${label}(${vals.map((n) => String(n)).join(',')})`);
        return;
      }
    }
  };

  const toStyleLabel = (value: unknown): string => {
    if (typeof value === 'string') return value;
    if (value !== null && typeof value === 'object' && '__kind' in value) {
      return String((value as { __kind: unknown }).__kind);
    }
    return String(value);
  };

  const raw: Record<string, unknown> = {
    canvas: { width: VIEWPORT.width, height: VIEWPORT.height },
    get fillStyle(): unknown {
      return fillStyle;
    },
    set fillStyle(v: unknown) {
      fillStyle = v;
    },
    get strokeStyle(): unknown {
      return strokeStyle;
    },
    set strokeStyle(v: unknown) {
      strokeStyle = v;
    },
    get lineWidth(): number {
      return lineWidth;
    },
    set lineWidth(v: number) {
      checkFinite('lineWidth', [v]);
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
    get globalCompositeOperation(): GlobalCompositeOperation {
      return globalCompositeOperation;
    },
    set globalCompositeOperation(v: GlobalCompositeOperation) {
      globalCompositeOperation = v;
    },
    save(): void {
      saveDepth += 1;
      ops.push({ op: 'save' });
      stack.push({
        fillStyle,
        strokeStyle,
        lineWidth,
        lineCap,
        lineJoin,
        alpha: currentAlpha,
        globalCompositeOperation,
        tx,
        ty,
        sx,
        sy,
      });
    },
    restore(): void {
      saveDepth -= 1;
      ops.push({ op: 'restore' });
      const snap = stack.pop();
      if (snap !== undefined) {
        fillStyle = snap.fillStyle;
        strokeStyle = snap.strokeStyle;
        lineWidth = snap.lineWidth;
        lineCap = snap.lineCap;
        lineJoin = snap.lineJoin;
        currentAlpha = snap.alpha;
        globalCompositeOperation = snap.globalCompositeOperation;
        tx = snap.tx;
        ty = snap.ty;
        sx = snap.sx;
        sy = snap.sy;
      }
    },
    beginPath(): void {
      pendingPoints = [];
    },
    closePath(): void {},
    moveTo(x: number, y: number): void {
      checkFinite('moveTo', [x, y]);
      pendingPoints.push({ x: tx + x * sx, y: ty + y * sy });
    },
    lineTo(x: number, y: number): void {
      checkFinite('lineTo', [x, y]);
      pendingPoints.push({ x: tx + x * sx, y: ty + y * sy });
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
      pendingPoints.push({ x: tx + cpx * sx, y: ty + cpy * sy });
      pendingPoints.push({ x: tx + x * sx, y: ty + y * sy });
    },
    bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number): void {
      checkFinite('bezierCurveTo', [cp1x, cp1y, cp2x, cp2y, x, y]);
    },
    arc(x: number, y: number, r: number, sAngle: number, eAngle: number): void {
      checkFinite('arc', [x, y, r, sAngle, eAngle]);
    },
    rect(x: number, y: number, w: number, h: number): void {
      checkFinite('rect', [x, y, w, h]);
    },
    clip(): void {
      ops.push({ op: 'clip' });
    },
    translate(dx: number, dy: number): void {
      checkFinite('translate', [dx, dy]);
      tx += dx * sx;
      ty += dy * sy;
    },
    scale(kx: number, ky: number): void {
      checkFinite('scale', [kx, ky]);
      sx *= kx;
      sy *= ky;
    },
    rotate(angle: number): void {
      checkFinite('rotate', [angle]);
    },
    setLineDash(): void {},
    fill(): void {
      if (
        globalCompositeOperation === 'lighter' &&
        fillStyle !== null &&
        typeof fillStyle === 'object' &&
        '__cx' in fillStyle &&
        '__cy' in fillStyle &&
        '__r' in fillStyle
      ) {
        const g = fillStyle as { __cx: number; __cy: number; __r: number };
        lightPools.push({ cx: g.__cx, cy: g.__cy, radius: g.__r });
      }
      ops.push({
        op: 'fill',
        style: toStyleLabel(fillStyle),
        alpha: currentAlpha,
        compositeOp: globalCompositeOperation,
        points: pendingPoints.map((pt) => ({ x: pt.x, y: pt.y })),
      });
    },
    stroke(): void {
      ops.push({
        op: 'stroke',
        style: toStyleLabel(strokeStyle),
        alpha: currentAlpha,
        compositeOp: globalCompositeOperation,
        points: pendingPoints.map((pt) => ({ x: pt.x, y: pt.y })),
      });
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      checkFinite('fillRect', [x, y, w, h]);
      ops.push({
        op: 'fillRect',
        style: toStyleLabel(fillStyle),
        alpha: currentAlpha,
        compositeOp: globalCompositeOperation,
      });
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      checkFinite('strokeRect', [x, y, w, h]);
      ops.push({
        op: 'stroke',
        style: toStyleLabel(strokeStyle),
        alpha: currentAlpha,
        compositeOp: globalCompositeOperation,
      });
    },
    clearRect(x: number, y: number, w: number, h: number): void {
      checkFinite('clearRect', [x, y, w, h]);
      ops.push({ op: 'clearRect' });
    },
    drawImage(_img: unknown, dx: number, dy: number, dw?: number, dh?: number): void {
      if (dw !== undefined && dh !== undefined) {
        checkFinite('drawImage', [dx, dy, dw, dh]);
        if (globalCompositeOperation === 'lighter') {
          lightPools.push({ cx: dx + dw * 0.5, cy: dy + dh * 0.5, radius: dw * 0.5 });
        }
      } else {
        checkFinite('drawImage', [dx, dy]);
      }
      ops.push({ op: 'drawImage', alpha: currentAlpha, compositeOp: globalCompositeOperation });
    },
    createRadialGradient(
      x0: number,
      y0: number,
      r0: number,
      x1: number,
      y1: number,
      r1: number,
    ): CanvasGradient {
      checkFinite('createRadialGradient', [x0, y0, r0, x1, y1, r1]);
      const grad = {
        __kind: 'radialGradient',
        __cx: x1,
        __cy: y1,
        __r: r1,
        addColorStop(): void {},
      };
      return grad as unknown as CanvasGradient;
    },
    createLinearGradient(x0: number, y0: number, x1: number, y1: number): CanvasGradient {
      checkFinite('createLinearGradient', [x0, y0, x1, y1]);
      const grad = {
        __kind: 'linearGradient',
        addColorStop(): void {},
      };
      return grad as unknown as CanvasGradient;
    },
  };

  Object.defineProperty(raw, 'global' + 'Alpha', {
    configurable: true,
    enumerable: true,
    get: (): number => currentAlpha,
    set: (v: number): void => {
      checkFinite('alpha', [v]);
      currentAlpha = v;
    },
  });

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    ops,
    lightPools,
    nonFiniteCalls,
    getSaveDepth: () => saveDepth,
  };
}

function makeCell(
  x: number,
  y: number,
  opts: {
    readonly walkable?: boolean;
    readonly fog?: FogState;
    readonly marker?: RoomMarker;
    readonly hasLantern?: boolean;
  } = {},
): DungeonRenderCell {
  return {
    x,
    y,
    walkable: opts.walkable ?? true,
    fog: opts.fog ?? 'visible',
    marker: opts.marker ?? 'none',
    hasLantern: opts.hasLantern ?? false,
  };
}

interface EmittedRune {
  readonly gx: number;
  readonly gy: number;
  readonly coord: string;
}

function extractSealCourtRunes(
  ops: readonly RecordedOp[],
  originX: number,
  originY: number,
  tileSize: number,
): EmittedRune[] {
  const out: EmittedRune[] = [];
  for (let i = 0; i < ops.length; i += 1) {
    const op = ops[i];
    if (
      op === undefined ||
      op.op !== 'stroke' ||
      op.style !== SEAL_COURT_VERDIGRIS_PATINA ||
      op.points === undefined ||
      op.points.length === 0
    ) {
      continue;
    }
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (let j = 0; j < op.points.length; j += 1) {
      const pt = op.points[j];
      if (pt === undefined) continue;
      if (pt.x < minX) minX = pt.x;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.y > maxY) maxY = pt.y;
    }
    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;
    const gx = Math.floor((cx - originX) / tileSize);
    const gy = Math.floor((cy - originY) / tileSize);
    out.push({ gx, gy, coord: `${gx},${gy}` });
  }
  return out;
}

function computeViewportLayout(
  gridWidth: number,
  gridHeight: number,
  cameraX: number,
  cameraY: number,
): { readonly tileSize: number; readonly originX: number; readonly originY: number } {
  const rawTileSize = Math.floor(
    Math.min((VIEWPORT.width * 0.72) / gridWidth, (VIEWPORT.height * 0.76) / gridHeight),
  );
  const tileSize = Math.max(48, Math.min(64, rawTileSize));
  const rawOriginX = VIEWPORT.width * 0.5 - (cameraX + 0.5) * tileSize;
  const rawOriginY = VIEWPORT.height * 0.5 - (cameraY + 0.5) * tileSize;
  const isResting =
    Math.abs(cameraX - Math.round(cameraX)) < 1e-4 &&
    Math.abs(cameraY - Math.round(cameraY)) < 1e-4;
  return {
    tileSize,
    originX: isResting ? Math.round(rawOriginX) : rawOriginX,
    originY: isResting ? Math.round(rawOriginY) : rawOriginY,
  };
}

describe('[WORLD-AUD-28.2] 3F collectSealCourtVisiblePatrolLanterns Pass 3 hover-offset parity', () => {
  afterEach(() => {
    disposeTileCaches();
  });

  it('1. exact 3F repro: hovered altar patrol lantern at (5,5) shifts Pass 3 light center to (5.885, 5.135), excluding lit (6,2)/(8,4) and admitting truly dark (3,7)', () => {
    const t = 1.15;
    const gridW = 12;
    const gridH = 10;
    const cameraX = 5;
    const cameraY = 5;
    const layout = computeViewportLayout(gridW, gridH, cameraX, cameraY);

    // Exact repro cell set: 12x10 viewport centered on (5,5), player at (1,1),
    // patrol lantern at (5,5) on an 'altar' tile (lightRadius=3 -> effectiveR=2.16),
    // 4 walkable cardinal flanks (4,5),(6,5),(5,4),(5,6),
    // 2 landmarks (1,3) 'vault' & (1,4) 'sanctuary',
    // plus even-parity bare tiles (6,2), (8,4), and (3,7).
    const buildCells = (
      centerOpts: { readonly marker?: RoomMarker; readonly hasLantern?: boolean },
    ): DungeonRenderCell[] => [
      makeCell(5, 5, centerOpts),
      makeCell(4, 5),
      makeCell(6, 5),
      makeCell(5, 4),
      makeCell(5, 6),
      makeCell(1, 3, { marker: 'vault' }),
      makeCell(1, 4, { marker: 'sanctuary' }),
      makeCell(1, 1),
      makeCell(6, 2),
      makeCell(8, 4),
      makeCell(3, 7),
    ];

    const lanterns: readonly PatrolLanternRenderItem[] = [{ x: 5, y: 5, lightRadius: 3 }];

    // 1a. Hovered 'altar' lantern via drawDungeonViewport: verify BOTH Pass 3 light pool center AND Pass 2a-seal runes!
    const hoveredView: DungeonRenderView = {
      floor: 3,
      width: gridW,
      height: gridH,
      playerX: 1,
      playerY: 1,
      cells: buildCells({ marker: 'altar', hasLantern: false }),
      patrolLanterns: lanterns,
    };
    const recHovered = createRecordingCtx();
    drawDungeonViewport(recHovered.ctx, hoveredView, VIEWPORT.width, VIEWPORT.height, t, {
      cameraX,
      cameraY,
      skipPlayerToken: true,
    });
    expect(recHovered.getSaveDepth()).toBe(0);
    expect(recHovered.nonFiniteCalls).toHaveLength(0);

    // Verify Pass 3 actually drew the patrol lantern light pool centered at (5.885, 5.135) in tile space
    const expectedPass3Cx = layout.originX + 5.885 * layout.tileSize;
    const expectedPass3Cy = layout.originY + 5.135 * layout.tileSize;
    const matchedPass3Pool = recHovered.lightPools.find(
      (p) => Math.abs(p.cx - expectedPass3Cx) < 1e-3 && Math.abs(p.cy - expectedPass3Cy) < 1e-3,
    );
    expect(
      matchedPass3Pool,
      'Pass 3 warm light disk must be centered at hovered (5.885, 5.135)',
    ).toBeDefined();

    const hoveredCoords = extractSealCourtRunes(
      recHovered.ops,
      layout.originX,
      layout.originY,
      layout.tileSize,
    ).map((r) => r.coord);
    expect(hoveredCoords, 'Pass 3 lit (6,2) must be excluded from dark-hall plinths').not.toContain(
      '6,2',
    );
    expect(hoveredCoords, 'Pass 3 lit (8,4) must be excluded from dark-hall plinths').not.toContain(
      '8,4',
    );
    expect(
      hoveredCoords,
      'Truly dark (3,7) [dist=2.6517 > 2.16] must receive dark-hall plinth runes',
    ).toContain('3,7');

    // 1b. Direct drawSealCourtAmbientOverlay parity for exact same hovered 'altar' scenario
    const recDirectHovered = createRecordingCtx();
    drawSealCourtAmbientOverlay(
      recDirectHovered.ctx,
      hoveredView.cells,
      layout.originX,
      layout.originY,
      layout.tileSize,
      FLOOR_THEMES[3],
      t,
      1,
      1,
      VIEWPORT.width,
      VIEWPORT.height,
      lanterns,
    );
    expect(recDirectHovered.getSaveDepth()).toBe(0);
    const directHoveredCoords = extractSealCourtRunes(
      recDirectHovered.ops,
      layout.originX,
      layout.originY,
      layout.tileSize,
    ).map((r) => r.coord);
    expect(directHoveredCoords).toEqual(hoveredCoords);

    // 1c. Non-hovered baseline parity: bare tile (5,5) has NO hover shift -> (6,2) is dark (admitted) & (3,7) is lit (excluded)!
    const bareView: DungeonRenderView = {
      floor: 3,
      width: gridW,
      height: gridH,
      playerX: 1,
      playerY: 1,
      cells: buildCells({ marker: 'none', hasLantern: false }),
      patrolLanterns: lanterns,
    };
    const recBare = createRecordingCtx();
    drawDungeonViewport(recBare.ctx, bareView, VIEWPORT.width, VIEWPORT.height, t, {
      cameraX,
      cameraY,
      skipPlayerToken: true,
    });
    expect(recBare.getSaveDepth()).toBe(0);
    const bareCoords = extractSealCourtRunes(
      recBare.ops,
      layout.originX,
      layout.originY,
      layout.tileSize,
    ).map((r) => r.coord);
    expect(bareCoords, 'Un-hovered baseline: (6,2) is outside unshifted disk and receives runes').toContain(
      '6,2',
    );
    expect(bareCoords, 'Un-hovered baseline: (3,7) is inside unshifted disk and is excluded').not.toContain(
      '3,7',
    );
  });

  it('2. mirrors Pass 3 hover across player-hover (+0.385,-0.365), marked/player+sconce-hover (-0.385,-0.365), and bare-sconce-only (no hover)', () => {
    const t = 1.15;
    const gridW = 15;
    const gridH = 12;
    const cameraX = 7;
    const cameraY = 6;
    const layout = computeViewportLayout(gridW, gridH, cameraX, cameraY);

    // At (7,6) with lightRadius=6 (effectiveR=4.32, strictly beyond player light radius 3.4*1.04=3.536):
    // Verified 3F plinth anchors strictly outside player light at (7,6) (all dP >= 4.3012 > 3.536):
    // - (9,1) & (12,4): right-hover (+0.385,-0.365) LIT (4.2827 / 4.2687 <= 4.32), left-hover DARK
    // - (5,1) & (2,6):  left-hover (-0.385,-0.365) LIT (4.2827 / 4.1150 <= 4.32), right-hover DARK
    // - (4,10): un-hovered LIT (4.3012 <= 4.32), BOTH right-hover (4.8230) & left-hover (4.4058) DARK
    const r6Lanterns: readonly PatrolLanternRenderItem[] = [{ x: 7, y: 6, lightRadius: 6 }];

    const makeR6Cells = (
      centerOpts: { readonly marker?: RoomMarker; readonly hasLantern?: boolean },
    ): DungeonRenderCell[] => [
      makeCell(7, 6, centerOpts),
      makeCell(6, 6),
      makeCell(8, 6),
      makeCell(7, 5),
      makeCell(7, 7),
      makeCell(0, 1, { marker: 'vault' }),
      makeCell(0, 2, { marker: 'sanctuary' }),
      makeCell(9, 1), // right-hover lit, left-hover dark
      makeCell(12, 4), // right-hover lit, left-hover dark
      makeCell(5, 1), // left-hover lit, right-hover dark
      makeCell(2, 6), // left-hover lit, right-hover dark
      makeCell(4, 10), // un-hovered lit, BOTH right-hover & left-hover dark
    ];

    // 2a. Player-hover (marker='none', hasLantern=false, player=(7,6)) -> shifts (+0.385, -0.365)
    const recPlayerHover = createRecordingCtx();
    drawDungeonViewport(
      recPlayerHover.ctx,
      {
        floor: 3,
        width: gridW,
        height: gridH,
        playerX: 7,
        playerY: 6,
        cells: makeR6Cells({ marker: 'none', hasLantern: false }),
        patrolLanterns: r6Lanterns,
      },
      VIEWPORT.width,
      VIEWPORT.height,
      t,
      { cameraX, cameraY, skipPlayerToken: true },
    );
    expect(recPlayerHover.getSaveDepth()).toBe(0);
    const playerHoverCoords = extractSealCourtRunes(
      recPlayerHover.ops,
      layout.originX,
      layout.originY,
      layout.tileSize,
    ).map((r) => r.coord);
    expect(playerHoverCoords, 'Player-hover (+X,-Y): lit (9,1) excluded').not.toContain('9,1');
    expect(playerHoverCoords, 'Player-hover (+X,-Y): lit (12,4) excluded').not.toContain('12,4');
    expect(playerHoverCoords, 'Player-hover (+X,-Y): dark (5,1) & (2,6) fill reserved dark slots').toEqual(
      expect.arrayContaining(['5,1', '2,6']),
    );

    // 2b. Player + floor sconce hover (marker='none', hasLantern=true, player=(7,6)) -> flips to (-0.385, -0.365)!
    const recPlayerSconce = createRecordingCtx();
    drawDungeonViewport(
      recPlayerSconce.ctx,
      {
        floor: 3,
        width: gridW,
        height: gridH,
        playerX: 7,
        playerY: 6,
        cells: makeR6Cells({ marker: 'none', hasLantern: true }),
        patrolLanterns: r6Lanterns,
      },
      VIEWPORT.width,
      VIEWPORT.height,
      t,
      { cameraX, cameraY, skipPlayerToken: true },
    );
    expect(recPlayerSconce.getSaveDepth()).toBe(0);
    const playerSconceCoords = extractSealCourtRunes(
      recPlayerSconce.ops,
      layout.originX,
      layout.originY,
      layout.tileSize,
    ).map((r) => r.coord);
    expect(playerSconceCoords, 'Player+sconce (-X,-Y): lit (5,1) excluded').not.toContain('5,1');
    expect(playerSconceCoords, 'Player+sconce (-X,-Y): lit (2,6) excluded').not.toContain('2,6');
    expect(playerSconceCoords, 'Player+sconce (-X,-Y): dark (9,1) & (12,4) admitted').toEqual(
      expect.arrayContaining(['9,1', '12,4']),
    );

    // 2c. Marked + floor sconce hover (marker='altar', hasLantern=true, player elsewhere) -> flips to (-0.385, -0.365)!
    //     At r=3 (eff=2.16): (4,2) is LIT by left-hover (2.1381 <= 2.16) while (6,2) is DARK (2.3112 > 2.16) and (3,7) is DARK (2.1729 > 2.16)!
    const altarSconceCells: DungeonRenderCell[] = [
      makeCell(5, 5, { marker: 'altar', hasLantern: true }),
      makeCell(4, 5),
      makeCell(6, 5),
      makeCell(5, 4),
      makeCell(5, 6),
      makeCell(0, 1, { marker: 'vault' }),
      makeCell(0, 2, { marker: 'sanctuary' }),
      makeCell(4, 2), // LIT under sconce-flipped left-hover (2.1381 <= 2.16)
      makeCell(6, 2), // DARK under sconce-flipped left-hover (2.3112 > 2.16)
      makeCell(3, 7), // DARK under sconce-flipped left-hover (2.1729 > 2.16)
    ];
    const recAltarSconce = createRecordingCtx();
    drawDungeonViewport(
      recAltarSconce.ctx,
      {
        floor: 3,
        width: gridW,
        height: gridH,
        playerX: 1,
        playerY: 1,
        cells: altarSconceCells,
        patrolLanterns: [{ x: 5, y: 5, lightRadius: 3 }],
      },
      VIEWPORT.width,
      VIEWPORT.height,
      t,
      { cameraX, cameraY, skipPlayerToken: true },
    );
    expect(recAltarSconce.getSaveDepth()).toBe(0);
    const altarSconceCoords = extractSealCourtRunes(
      recAltarSconce.ops,
      layout.originX,
      layout.originY,
      layout.tileSize,
    ).map((r) => r.coord);
    expect(altarSconceCoords, 'Altar+sconce (-X,-Y): lit (4,2) excluded').not.toContain('4,2');
    expect(altarSconceCoords, 'Altar+sconce (-X,-Y): dark (6,2) & (3,7) admitted').toEqual(
      expect.arrayContaining(['6,2', '3,7']),
    );

    // 2d. Bare floor tile with sconce ONLY (marker='none', hasLantern=true, player elsewhere) -> NO hover shift in Pass 3!
    const bareSconceCells: DungeonRenderCell[] = [
      makeCell(5, 5, { marker: 'none', hasLantern: true }),
      makeCell(4, 5),
      makeCell(6, 5),
      makeCell(5, 4),
      makeCell(5, 6),
      makeCell(0, 1, { marker: 'vault' }),
      makeCell(0, 2, { marker: 'sanctuary' }),
      makeCell(4, 2), // un-hovered DARK (2.5495 > 2.16)
      makeCell(6, 2), // un-hovered DARK (2.5495 > 2.16)
      makeCell(3, 7), // un-hovered LIT (2.1213 <= 2.16)
    ];
    const recBareSconce = createRecordingCtx();
    drawSealCourtAmbientOverlay(
      recBareSconce.ctx,
      bareSconceCells,
      0,
      0,
      48,
      FLOOR_THEMES[3],
      t,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      [{ x: 5, y: 5, lightRadius: 3 }],
    );
    expect(recBareSconce.getSaveDepth()).toBe(0);
    const bareSconceCoords = extractSealCourtRunes(recBareSconce.ops, 0, 0, 48).map((r) => r.coord);
    expect(bareSconceCoords, 'Bare sconce-only tile matches Pass 3 (no hover shift): (4,2) & (6,2) dark').toEqual(
      expect.arrayContaining(['4,2', '6,2']),
    );
    expect(bareSconceCoords, 'Bare sconce-only tile matches Pass 3 (no hover shift): (3,7) lit').not.toContain(
      '3,7',
    );
  });

  it('3. gliding same-tile hovered lanterns stay order-independent, merge exact hover-center duplicates, and never double-read host cell getters', () => {
    const theme3 = FLOOR_THEMES[3];
    const ts = 48;
    const t = 1.15;

    // On 'altar' (5,5) with r=3 (effectiveR=2.16):
    // - L1=(4.6, 5) hovers to (4.7556, 4.9276): lights (3,7), NOT (6,2) or (2,6)
    // - L2=(5.2, 5) hovers to (5.3748, 4.6552): lights (6,2), NOT (3,7) or (2,6)
    // Un-hovered L1/L2 would falsely light (2,6) and miss (6,2)!
    const l1: PatrolLanternRenderItem = { x: 4.6, y: 5, lightRadius: 3 };
    const l2: PatrolLanternRenderItem = { x: 5.2, y: 5, lightRadius: 3 };

    const runWithOrder = (
      lanterns: readonly PatrolLanternRenderItem[],
    ): {
      readonly coords: readonly string[];
      readonly markerReads: number;
      readonly sconceReads: number;
    } => {
      let markerReads = 0;
      let sconceReads = 0;
      const hostCell: DungeonRenderCell = {
        x: 5,
        y: 5,
        walkable: true,
        fog: 'visible',
        get marker(): RoomMarker {
          markerReads += 1;
          return 'altar';
        },
        get hasLantern(): boolean {
          sconceReads += 1;
          return false;
        },
      };
      const cells: readonly DungeonRenderCell[] = [
        hostCell,
        makeCell(4, 5),
        makeCell(6, 5),
        makeCell(5, 4),
        makeCell(5, 6),
        makeCell(0, 1, { marker: 'vault' }),
        makeCell(0, 2, { marker: 'sanctuary' }),
        makeCell(6, 2), // LIT only by hovered L2
        makeCell(3, 7), // LIT only by hovered L1
        makeCell(2, 6), // DARK under BOTH hovered L1 & L2 (falsely lit by un-hovered L1)
        makeCell(10, 4), // second dark backup plinth
      ];
      const rec = createRecordingCtx();
      drawSealCourtAmbientOverlay(
        rec.ctx,
        cells,
        0,
        0,
        ts,
        theme3,
        t,
        undefined,
        undefined,
        VIEWPORT.width,
        VIEWPORT.height,
        lanterns,
      );
      expect(rec.getSaveDepth()).toBe(0);
      return {
        coords: extractSealCourtRunes(rec.ops, 0, 0, ts).map((r) => r.coord),
        markerReads,
        sconceReads,
      };
    };

    const resSingle = runWithOrder([l1]);
    const res12 = runWithOrder([l1, l2]);
    const res21 = runWithOrder([l2, l1]);

    expect(res12.coords).toEqual(res21.coords);
    expect(res12.coords, 'Hovered L2 must exclude (6,2)').not.toContain('6,2');
    expect(res12.coords, 'Hovered L1 must exclude (3,7)').not.toContain('3,7');
    expect(res12.coords, 'Hovered [L1,L2] must admit dark (2,6) and (10,4)').toEqual([
      '4,5',
      '6,5',
      '5,4',
      '5,6',
      '0,1',
      '0,2',
      '2,6',
      '10,4',
    ]);

    // Strict single-read TOCTOU hygiene: 2nd gliding lantern on same tile (5,5) MUST add 0 host-cell reads!
    expect(res12.sconceReads).toBe(1);
    expect(res21.sconceReads).toBe(1);
    expect(res12.markerReads).toBe(resSingle.markerReads);
    expect(res21.markerReads).toBe(resSingle.markerReads);

    // Inner-hover deadzone exact-center deduplication: (4.95, 5, r=2) & (5.0, 5, r=3) both hover
    // to exact (5.385, 4.635) and merge to max effectiveR = 2.16 in both orders.
    const dzSmall: PatrolLanternRenderItem = { x: 4.95, y: 5, lightRadius: 2 };
    const dzLarge: PatrolLanternRenderItem = { x: 5.0, y: 5, lightRadius: 3 };
    const dzSL = runWithOrder([dzSmall, dzLarge]);
    const dzLS = runWithOrder([dzLarge, dzSmall]);
    expect(dzSL.coords).toEqual(dzLS.coords);
    expect(dzSL.coords).not.toContain('6,2');
    expect(dzSL.coords).toContain('3,7');
    expect(dzSL.sconceReads).toBe(1);
    expect(dzLS.sconceReads).toBe(1);
  });
});

describe('[@mon-core R128-4] Direct seal/sconce malformed marker & gridX/gridY guards, TOCTOU hygiene, and hashGridSeed safety', () => {
  afterEach(() => {
    disposeTileCaches();
  });

  it('4. hashGridSeed never throws on Symbol / Object.create(null) / throwing-toPrimitive inputs and stays 100% bit-identical for normal inputs', () => {
    const nullProto = Object.create(null) as unknown;
    const symA = Symbol('x');
    const symB = Symbol('y');
    const symSalt = Symbol('salt');
    const throwingObj = {
      [Symbol.toPrimitive](): never {
        throw new Error('hostile toPrimitive');
      },
    };

    const badCalls: readonly [unknown, unknown, unknown, unknown][] = [
      [symA, nullProto, symB, symSalt],
      [0, 'marker:', symA, nullProto],
      [0, 'marker:', nullProto, symB],
      [0, 'lantern:', throwingObj, 3],
      [0, symSalt, 1, 2],
      [nullProto, 'floor:f3:', 4, 5],
      [symA, 'floor:f3:', 4, 5],
      [throwingObj, throwingObj, throwingObj, throwingObj],
    ];

    for (const [seed, prefix, a, b] of badCalls) {
      let h = -1;
      expect(() => {
        h = hashGridSeed(
          seed as number,
          prefix as string,
          a as number,
          b as number,
        );
      }).not.toThrow();
      expect(Number.isInteger(h)).toBe(true);
      expect(h).toBeGreaterThanOrEqual(0);
      expect(h).toBeLessThanOrEqual(0xffffffff);
    }

    // 100+ normal coordinate parity checks (safe integers + negative + zero + fractional + non-finite)
    const prefixes = [
      'floor:f1:',
      'floor:f2:plaque:',
      'floor:f3:plinth:',
      'marker:',
      'lantern:',
    ] as const;
    let checked = 0;
    for (const prefix of prefixes) {
      const prefixSeed = hashVisualSeed(prefix);
      for (let i = 0; i < 20; i += 1) {
        const x = i - 7;
        const y = i * 3 - 11;
        expect(hashGridSeed(prefixSeed, prefix, x, y)).toBe(
          hashVisualSeed(`${prefix}${x}:${y}`),
        );
        checked += 1;
      }
      for (const [fx, fy] of [
        [1.5, 2.25],
        [-0.75, 4.5],
        [Number.NaN, 3],
        [Number.POSITIVE_INFINITY, -1],
      ] as const) {
        expect(hashGridSeed(prefixSeed, prefix, fx, fy)).toBe(
          hashVisualSeed(`${prefix}${fx}:${fy}`),
        );
        checked += 1;
      }
    }
    expect(checked).toBe(120);
  });

  it('5. drawFloorRoomSeal, drawWallRoomSeal, and drawLanternSconce never throw on malformed marker/gridX/gridY/floor or nullish/throwing tiles, keeping saveDepth === 0', () => {
    const nullProto = Object.create(null) as unknown;
    const symMarker = Symbol('m');
    const symX = Symbol('x');
    const symY = Symbol('y');
    const symFloor = Symbol('f');
    const throwingObj = {
      [Symbol.toPrimitive](): never {
        throw new Error('hostile toPrimitive');
      },
    };

    const throwingTileProxy = new Proxy(
      {},
      {
        get(): never {
          throw new Error('hostile tile getter');
        },
      },
    );

    const malformedTiles: readonly { readonly label: string; readonly tile: unknown }[] = [
      { label: 'null tile', tile: null },
      { label: 'undefined tile', tile: undefined },
      { label: 'primitive tile', tile: 42 },
      { label: 'throwing tile Proxy', tile: throwingTileProxy },
      {
        label: 'marker = Object.create(null)',
        tile: { floor: 3, gridX: 2, gridY: 3, walkable: true, fog: 'visible', marker: nullProto, hasLantern: true },
      },
      {
        label: 'marker = Symbol(m)',
        tile: { floor: 3, gridX: 2, gridY: 3, walkable: true, fog: 'visible', marker: symMarker, hasLantern: true },
      },
      {
        label: 'marker = throwingObj',
        tile: { floor: 3, gridX: 2, gridY: 3, walkable: false, fog: 'visible', marker: throwingObj, hasLantern: true },
      },
      {
        label: 'gridX/gridY = Symbol / Object.create(null) on boss seal',
        tile: { floor: 3, gridX: symX, gridY: nullProto, walkable: true, fog: 'visible', marker: 'boss', hasLantern: true },
      },
      {
        label: 'gridX/gridY = Object.create(null) / Symbol on secret wall seal',
        tile: { floor: 3, gridX: nullProto, gridY: symY, walkable: false, fog: 'visible', marker: 'secret', hasLantern: true },
      },
      {
        label: 'gridX/gridY = throwingObj on exit seal',
        tile: { floor: 4, gridX: throwingObj, gridY: throwingObj, walkable: true, fog: 'visible', marker: 'exit', hasLantern: true },
      },
      {
        label: 'floor = Symbol / Object.create(null)',
        tile: { floor: symFloor, gridX: 1, gridY: 1, walkable: true, fog: 'visible', marker: 'altar', hasLantern: true },
      },
      {
        label: 'floor = Object.create(null)',
        tile: { floor: nullProto, gridX: 1, gridY: 1, walkable: false, fog: 'visible', marker: 'vault', hasLantern: true },
      },
    ];

    for (const { label, tile } of malformedTiles) {
      for (const [fnName, invoke] of [
        [
          'drawFloorRoomSeal',
          (ctx: CanvasRenderingContext2D) =>
            drawFloorRoomSeal(ctx, tile as TileRenderInput, 16, 24, 48, 0.75),
        ],
        [
          'drawWallRoomSeal',
          (ctx: CanvasRenderingContext2D) =>
            drawWallRoomSeal(ctx, tile as TileRenderInput, 16, 24, 48, 0.75),
        ],
        [
          'drawLanternSconce',
          (ctx: CanvasRenderingContext2D) =>
            drawLanternSconce(ctx, tile as TileRenderInput, 16, 24, 48, 0.75),
        ],
      ] as const) {
        const rec = createRecordingCtx();
        expect(() => invoke(rec.ctx), `${fnName} (${label}) must not throw`).not.toThrow();
        expect(rec.getSaveDepth(), `${fnName} (${label}): saveDepth === 0`).toBe(0);
        expect(rec.nonFiniteCalls, `${fnName} (${label}): 0 non-finite canvas args`).toHaveLength(0);
      }
    }
  });

  it('6. enforces strict single-read TOCTOU hygiene on tile.marker & tile.walkable across drawFloorRoomSeal, drawWallRoomSeal, and drawLanternSconce', () => {
    const nullProto = Object.create(null) as unknown;

    // 6a. drawFloorRoomSeal: non-idempotent tile.marker returning 'boss' (or 'altar'/'vault') 1st,
    //     then returning 'none' / Object.create(null) / throwing on 2nd read!
    for (const firstMarker of ['altar', 'boss', 'vault'] as const) {
      const refTile: TileRenderInput = {
        floor: 3,
        gridX: 4,
        gridY: 5,
        walkable: true,
        fog: 'visible',
        marker: firstMarker,
        hasLantern: true,
      };
      const refRec = createRecordingCtx();
      drawFloorRoomSeal(refRec.ctx, refTile, 16, 24, 48, 0.85);
      expect(refRec.ops.length).toBeGreaterThan(0);

      for (const mode of ['none', 'nullProto', 'throw'] as const) {
        let markerReads = 0;
        let fogReads = 0;
        let gxReads = 0;
        let gyReads = 0;
        let floorReads = 0;
        const toctouTile: TileRenderInput = {
          get floor(): number {
            floorReads += 1;
            if (floorReads > 1) throw new Error('second floor read');
            return 3;
          },
          get gridX(): number {
            gxReads += 1;
            if (gxReads > 1) throw new Error('second gridX read');
            return 4;
          },
          get gridY(): number {
            gyReads += 1;
            if (gyReads > 1) throw new Error('second gridY read');
            return 5;
          },
          walkable: true,
          get fog(): FogState {
            fogReads += 1;
            if (fogReads > 1) throw new Error('second fog read');
            return 'visible';
          },
          get marker(): RoomMarker {
            markerReads += 1;
            if (markerReads === 1) return firstMarker;
            if (mode === 'none') return 'none';
            if (mode === 'nullProto') return nullProto as RoomMarker;
            throw new Error('second marker read');
          },
          hasLantern: true,
        };

        const rec = createRecordingCtx();
        expect(() => drawFloorRoomSeal(rec.ctx, toctouTile, 16, 24, 48, 0.85)).not.toThrow();
        expect(rec.getSaveDepth()).toBe(0);
        expect(markerReads, `drawFloorRoomSeal(${firstMarker}, ${mode}): marker read once`).toBe(1);
        expect(fogReads).toBe(1);
        expect(gxReads).toBe(1);
        expect(gyReads).toBe(1);
        expect(floorReads).toBe(1);
        expect(rec.ops).toEqual(refRec.ops);
      }
    }

    // 6b. drawWallRoomSeal: non-idempotent tile.marker returning 'secret'/'boss'/'vault' 1st,
    //     then mutating or throwing on 2nd read!
    for (const firstMarker of ['secret', 'boss', 'vault'] as const) {
      const refTile: TileRenderInput = {
        floor: 3,
        gridX: 4,
        gridY: 5,
        walkable: false,
        fog: 'visible',
        marker: firstMarker,
        hasLantern: true,
      };
      const refRec = createRecordingCtx();
      drawWallRoomSeal(refRec.ctx, refTile, 16, 24, 48, 0.85);
      expect(refRec.ops.length).toBeGreaterThan(0);

      for (const mode of ['none', 'nullProto', 'throw'] as const) {
        let markerReads = 0;
        let fogReads = 0;
        let gxReads = 0;
        let gyReads = 0;
        let floorReads = 0;
        const toctouTile: TileRenderInput = {
          get floor(): number {
            floorReads += 1;
            if (floorReads > 1) throw new Error('second floor read');
            return 3;
          },
          get gridX(): number {
            gxReads += 1;
            if (gxReads > 1) throw new Error('second gridX read');
            return 4;
          },
          get gridY(): number {
            gyReads += 1;
            if (gyReads > 1) throw new Error('second gridY read');
            return 5;
          },
          walkable: false,
          get fog(): FogState {
            fogReads += 1;
            if (fogReads > 1) throw new Error('second fog read');
            return 'visible';
          },
          get marker(): RoomMarker {
            markerReads += 1;
            if (markerReads === 1) return firstMarker;
            if (mode === 'none') return 'none';
            if (mode === 'nullProto') return nullProto as RoomMarker;
            throw new Error('second marker read');
          },
          hasLantern: true,
        };

        const rec = createRecordingCtx();
        expect(() => drawWallRoomSeal(rec.ctx, toctouTile, 16, 24, 48, 0.85)).not.toThrow();
        expect(rec.getSaveDepth()).toBe(0);
        expect(markerReads, `drawWallRoomSeal(${firstMarker}, ${mode}): marker read once`).toBe(1);
        expect(fogReads).toBe(1);
        expect(gxReads).toBe(1);
        expect(gyReads).toBe(1);
        expect(floorReads).toBe(1);
        expect(rec.ops).toEqual(refRec.ops);
      }
    }

    // 6c. drawLanternSconce: non-idempotent tile.walkable & tile.marker getters read strictly once!
    const refSconceTile: TileRenderInput = {
      floor: 3,
      gridX: 4,
      gridY: 5,
      walkable: true,
      fog: 'visible',
      marker: 'altar',
      hasLantern: true,
    };
    const refSconceRec = createRecordingCtx();
    drawLanternSconce(refSconceRec.ctx, refSconceTile, 16, 24, 48, 0.85);
    expect(refSconceRec.ops.length).toBeGreaterThan(0);

    let sconceMarkerReads = 0;
    let sconceWalkableReads = 0;
    let sconceFogReads = 0;
    let sconceGxReads = 0;
    let sconceGyReads = 0;
    let sconceFloorReads = 0;
    const toctouSconceTile: TileRenderInput = {
      get floor(): number {
        sconceFloorReads += 1;
        if (sconceFloorReads > 1) throw new Error('second floor read');
        return 3;
      },
      get gridX(): number {
        sconceGxReads += 1;
        if (sconceGxReads > 1) throw new Error('second gridX read');
        return 4;
      },
      get gridY(): number {
        sconceGyReads += 1;
        if (sconceGyReads > 1) throw new Error('second gridY read');
        return 5;
      },
      get walkable(): boolean {
        sconceWalkableReads += 1;
        if (sconceWalkableReads > 1) throw new Error('second walkable read');
        return true;
      },
      get fog(): FogState {
        sconceFogReads += 1;
        if (sconceFogReads > 1) throw new Error('second fog read');
        return 'visible';
      },
      get marker(): RoomMarker {
        sconceMarkerReads += 1;
        if (sconceMarkerReads > 1) throw new Error('second marker read');
        return 'altar';
      },
      hasLantern: true,
    };
    const recSconce = createRecordingCtx();
    expect(() => drawLanternSconce(recSconce.ctx, toctouSconceTile, 16, 24, 48, 0.85)).not.toThrow();
    expect(recSconce.getSaveDepth()).toBe(0);
    expect(sconceMarkerReads).toBe(1);
    expect(sconceWalkableReads).toBe(1);
    expect(sconceFogReads).toBe(1);
    expect(sconceGxReads).toBe(1);
    expect(sconceGyReads).toBe(1);
    expect(sconceFloorReads).toBe(1);
    expect(recSconce.ops).toEqual(refSconceRec.ops);
  });

  it('7. [Static Redlines & Zero-Alloc Hygiene] verifies zero redlines across touched helpers and this test file', () => {
    const tilesSrc = readFileSync(resolve(process.cwd(), 'src/render/tiles.ts'), 'utf8').replace(
      /\r\n/g,
      '\n',
    );
    const themesSrc = readFileSync(
      resolve(process.cwd(), 'src/render/floorThemes.ts'),
      'utf8',
    ).replace(/\r\n/g, '\n');
    const testSrc = readFileSync(
      resolve(
        process.cwd(),
        'tests/world-audit-28-2-and-r128-4-patrol-hover-and-seal-guards.test.ts',
      ),
      'utf8',
    ).replace(/\r\n/g, '\n');

    const forbiddenShadowToken = 'shadow' + 'Blur';
    const forbiddenBareAlphaToken = '.' + 'global' + 'Alpha';
    const forbiddenGlobalAlphaRe = new RegExp('\\.' + 'global' + 'Alpha\\b');
    const forbiddenSuppressRe = new RegExp(
      '@ts-' + 'ignore|@ts-' + 'expect-error|eslint-' + 'disable',
    );
    const forbiddenNonNullRe = new RegExp('[\\w)\\]]' + '!\\s*[.[,;)]');

    expect(testSrc.includes(forbiddenShadowToken), 'test file: zero shadow blur').toBe(false);
    expect(testSrc.includes(forbiddenBareAlphaToken), 'test file: zero bare global alpha').toBe(
      false,
    );
    expect(testSrc, 'test file: zero suppressions').not.toMatch(forbiddenSuppressRe);
    expect(testSrc, 'test file: zero explicit any').not.toMatch(/:\s*any\b|\bas\s+any\b/);
    expect(testSrc, 'test file: zero postfix non-null assertions').not.toMatch(forbiddenNonNullRe);

    const targets: readonly {
      readonly src: string;
      readonly file: string;
      readonly sig: string;
      readonly forbidWithAlpha: boolean;
    }[] = [
      {
        src: tilesSrc,
        file: 'src/render/tiles.ts',
        sig: 'function hasKnownRoomMarkerStyle(',
        forbidWithAlpha: true,
      },
      {
        src: tilesSrc,
        file: 'src/render/tiles.ts',
        sig: 'export function drawFloorRoomSeal(',
        forbidWithAlpha: false,
      },
      {
        src: tilesSrc,
        file: 'src/render/tiles.ts',
        sig: 'export function drawWallRoomSeal(',
        forbidWithAlpha: false,
      },
      {
        src: tilesSrc,
        file: 'src/render/tiles.ts',
        sig: 'export function drawLanternSconce(',
        forbidWithAlpha: false,
      },
      {
        src: tilesSrc,
        file: 'src/render/tiles.ts',
        sig: 'function collectSealCourtVisiblePatrolLanterns(',
        forbidWithAlpha: true,
      },
      {
        src: themesSrc,
        file: 'src/render/floorThemes.ts',
        sig: 'export function hashGridSeed(',
        forbidWithAlpha: true,
      },
    ];

    for (const target of targets) {
      const start = target.src.indexOf(target.sig);
      expect(start, `${target.file} must define ${target.sig}`).toBeGreaterThan(-1);
      const end = target.src.indexOf('\n}\n', start + 1);
      expect(end, `failed to find closing brace for ${target.sig}`).toBeGreaterThan(start);
      const body = target.src.slice(start, end + 2);
      expect(body, `${target.sig}: zero shadow blur`).not.toContain(forbiddenShadowToken);
      const codeOnly = body
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/[^\n]*/g, '');
      expect(codeOnly, `${target.sig}: zero bare global alpha`).not.toMatch(
        forbiddenGlobalAlphaRe,
      );
      if (target.forbidWithAlpha) {
        expect(codeOnly, `${target.sig}: zero withAlpha`).not.toContain('withAlpha');
      }
      expect(codeOnly, `${target.sig}: zero ts/lint suppressions`).not.toMatch(forbiddenSuppressRe);
      expect(codeOnly, `${target.sig}: zero explicit any`).not.toMatch(/:\s*any\b|\bas\s+any\b/);
      expect(codeOnly, `${target.sig}: zero postfix non-null assertions`).not.toMatch(
        forbiddenNonNullRe,
      );
      expect(codeOnly, `${target.sig}: zero per-frame heap container allocs`).not.toMatch(
        /\bnew\s+(Map|Set|Array|Object)\b|\.(slice|map|filter|concat|sort)\s*\(/,
      );
    }
  });
});
