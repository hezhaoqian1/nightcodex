import { describe, expect, it } from 'vitest';
import {
  BATTLE_ENTRANCE_MS,
  BattleEntranceDirector,
  type BattleEntrancePhase,
  type BattleEntranceStartOptions,
} from '../src/render/battleEntrance';
import { VIEWPORT, type Point2D } from '../src/render/coords';

interface RecordedGradientStop {
  readonly offset: number;
  readonly color: string;
}

interface MockGradient {
  readonly kind: 'linear' | 'radial';
  readonly stops: RecordedGradientStop[];
  addColorStop(offset: number, color: string): void;
}

type PaintStyle = string | MockGradient;

interface RecordedFillRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly fillStyle: PaintStyle;
  readonly globalAlpha: number;
}

interface RecordedFill {
  readonly fillStyle: PaintStyle;
  readonly globalAlpha: number;
  readonly pathVertices: number;
}

interface RecordedText {
  readonly op: 'fillText' | 'strokeText';
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly maxWidth: number | undefined;
  readonly font: string;
  readonly fillStyle: PaintStyle;
  readonly strokeStyle: PaintStyle;
  readonly globalAlpha: number;
  readonly lineWidth: number;
}

interface CanvasStateFrame {
  fillStyle: PaintStyle;
  strokeStyle: PaintStyle;
  font: string;
  globalAlpha: number;
  lineWidth: number;
  lineCap: string;
  lineJoin: string;
  miterLimit: number;
  textAlign: string;
  textBaseline: string;
}

interface RecordedCanvas2D {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: string[];
  readonly fonts: string[];
  readonly texts: RecordedText[];
  readonly fillRects: RecordedFillRect[];
  readonly fills: RecordedFill[];
  readonly strokes: number;
  readonly translates: Point2D[];
  readonly nonFiniteCalls: string[];
  readonly domainViolations: string[];
  readonly saveDepth: () => number;
  readonly minSaveDepth: () => number;
}

function describeStyle(style: PaintStyle): string {
  if (typeof style === 'string') {
    return style;
  }
  const stops = style.stops.map((s) => `${s.offset}:${s.color}`).join(',');
  return `${style.kind}Grad(${stops})`;
}

function isPureWhiteStyle(style: PaintStyle): boolean {
  if (typeof style !== 'string') {
    return style.stops.some((stop) => isPureWhiteStyle(stop.color));
  }
  const compact = style.trim().toLowerCase().replace(/\s+/g, '');
  if (
    compact === '#fff' ||
    compact === '#ffff' ||
    compact === '#ffffff' ||
    compact === 'white' ||
    compact === 'rgb(255,255,255)' ||
    compact.startsWith('rgba(255,255,255,') ||
    compact === 'hsl(0,0%,100%)' ||
    compact.startsWith('hsla(0,0%,100%,')
  ) {
    return true;
  }
  if (/^#ffffff[0-9a-f]{2}$/.test(compact)) {
    return true;
  }
  return false;
}

function parseFontPx(font: string): number | null {
  const match = /(?:^|\s)(-?\d+(?:\.\d+)?)px(?:\s|\/|$)/i.exec(font);
  if (!match || match[1] === undefined) {
    return null;
  }
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) ? parsed : null;
}

function createRecordingCanvas2D(): RecordedCanvas2D {
  const ops: string[] = [];
  const fonts: string[] = [];
  const texts: RecordedText[] = [];
  const fillRects: RecordedFillRect[] = [];
  const fills: RecordedFill[] = [];
  const translates: Point2D[] = [];
  const nonFiniteCalls: string[] = [];
  const domainViolations: string[] = [];

  let depth = 0;
  let minDepth = 0;
  let strokeCount = 0;
  let currentPathVertices = 0;

  let currentState: CanvasStateFrame = {
    fillStyle: '#000000',
    strokeStyle: '#000000',
    font: '12px sans-serif',
    globalAlpha: 1,
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    textAlign: 'start',
    textBaseline: 'alphabetic',
  };
  const stateStack: CanvasStateFrame[] = [];

  const checkFinite = (label: string, values: readonly number[]): void => {
    for (let i = 0; i < values.length; i++) {
      const v = values[i];
      if (v === undefined || !Number.isFinite(v)) {
        nonFiniteCalls.push(`${label}[${i}]=${String(v)}`);
      }
    }
  };

  const makeGrad = (kind: 'linear' | 'radial', coords: readonly number[]): MockGradient => {
    checkFinite(`${kind}Gradient`, coords);
    if (kind === 'radial') {
      const r0 = coords[2] ?? 0;
      const r1 = coords[5] ?? 0;
      if (r0 < 0 || r1 < 0) {
        domainViolations.push(`radialGradient negative radius r0=${r0}, r1=${r1}`);
      }
    }
    const stops: RecordedGradientStop[] = [];
    ops.push(`${kind}Gradient(${coords.join(',')})`);
    return {
      kind,
      stops,
      addColorStop(offset: number, color: string): void {
        checkFinite('addColorStop', [offset]);
        if (offset < 0 || offset > 1) {
          domainViolations.push(`addColorStop out of [0,1]: ${offset}`);
        }
        stops.push({ offset, color });
        ops.push(`addColorStop(${offset},${color})`);
      },
    };
  };

  const mock = {
    get fillStyle(): PaintStyle {
      return currentState.fillStyle;
    },
    set fillStyle(value: PaintStyle) {
      currentState.fillStyle = value;
    },
    get strokeStyle(): PaintStyle {
      return currentState.strokeStyle;
    },
    set strokeStyle(value: PaintStyle) {
      currentState.strokeStyle = value;
    },
    get font(): string {
      return currentState.font;
    },
    set font(value: string) {
      currentState.font = value;
      fonts.push(value);
      ops.push(`font(${value})`);
    },
    get globalAlpha(): number {
      return currentState.globalAlpha;
    },
    set globalAlpha(value: number) {
      checkFinite('globalAlpha', [value]);
      if (value < 0 || value > 1) {
        domainViolations.push(`globalAlpha out of [0,1]: ${value}`);
      }
      currentState.globalAlpha = value;
      ops.push(`globalAlpha(${value.toFixed(4)})`);
    },
    get lineWidth(): number {
      return currentState.lineWidth;
    },
    set lineWidth(value: number) {
      checkFinite('lineWidth', [value]);
      if (value <= 0) {
        domainViolations.push(`lineWidth non-positive: ${value}`);
      }
      currentState.lineWidth = value;
    },
    get lineCap(): string {
      return currentState.lineCap;
    },
    set lineCap(value: string) {
      currentState.lineCap = value;
    },
    get lineJoin(): string {
      return currentState.lineJoin;
    },
    set lineJoin(value: string) {
      currentState.lineJoin = value;
    },
    get miterLimit(): number {
      return currentState.miterLimit;
    },
    set miterLimit(value: number) {
      checkFinite('miterLimit', [value]);
      if (value <= 0) {
        domainViolations.push(`miterLimit non-positive: ${value}`);
      }
      currentState.miterLimit = value;
    },
    get textAlign(): string {
      return currentState.textAlign;
    },
    set textAlign(value: string) {
      currentState.textAlign = value;
    },
    get textBaseline(): string {
      return currentState.textBaseline;
    },
    set textBaseline(value: string) {
      currentState.textBaseline = value;
    },
    save(): void {
      depth += 1;
      stateStack.push({ ...currentState });
      ops.push('save');
    },
    restore(): void {
      depth -= 1;
      if (depth < minDepth) {
        minDepth = depth;
      }
      const prev = stateStack.pop();
      if (prev !== undefined) {
        currentState = prev;
      }
      ops.push('restore');
    },
    translate(x: number, y: number): void {
      checkFinite('translate', [x, y]);
      translates.push({ x, y });
      ops.push(`translate(${x.toFixed(2)},${y.toFixed(2)})`);
    },
    scale(x: number, y: number): void {
      checkFinite('scale', [x, y]);
      ops.push(`scale(${x.toFixed(3)},${y.toFixed(3)})`);
    },
    rotate(a: number): void {
      checkFinite('rotate', [a]);
      ops.push(`rotate(${a.toFixed(3)})`);
    },
    beginPath(): void {
      currentPathVertices = 0;
      ops.push('beginPath');
    },
    closePath(): void {
      ops.push('closePath');
    },
    moveTo(x: number, y: number): void {
      checkFinite('moveTo', [x, y]);
      currentPathVertices += 1;
      ops.push(`moveTo(${x.toFixed(2)},${y.toFixed(2)})`);
    },
    lineTo(x: number, y: number): void {
      checkFinite('lineTo', [x, y]);
      currentPathVertices += 1;
      ops.push(`lineTo(${x.toFixed(2)},${y.toFixed(2)})`);
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
      currentPathVertices += 1;
      ops.push(`quadraticCurveTo(${cpx.toFixed(2)},${cpy.toFixed(2)},${x.toFixed(2)},${y.toFixed(2)})`);
    },
    bezierCurveTo(
      cp1x: number,
      cp1y: number,
      cp2x: number,
      cp2y: number,
      x: number,
      y: number,
    ): void {
      checkFinite('bezierCurveTo', [cp1x, cp1y, cp2x, cp2y, x, y]);
      currentPathVertices += 1;
      ops.push(
        `bezierCurveTo(${cp1x.toFixed(2)},${cp1y.toFixed(2)},${cp2x.toFixed(2)},${cp2y.toFixed(2)},${x.toFixed(2)},${y.toFixed(2)})`,
      );
    },
    arc(
      x: number,
      y: number,
      radius: number,
      startAngle: number,
      endAngle: number,
      counterclockwise?: boolean,
    ): void {
      checkFinite('arc', [x, y, radius, startAngle, endAngle]);
      if (radius < 0) {
        domainViolations.push(`arc negative radius: ${radius}`);
      }
      currentPathVertices += 1;
      ops.push(`arc(${x.toFixed(2)},${y.toFixed(2)},${radius.toFixed(2)},${counterclockwise === true})`);
    },
    rect(x: number, y: number, w: number, h: number): void {
      checkFinite('rect', [x, y, w, h]);
      currentPathVertices += 4;
      ops.push(`rect(${x.toFixed(2)},${y.toFixed(2)},${w.toFixed(2)},${h.toFixed(2)})`);
    },
    clip(): void {
      ops.push('clip');
    },
    stroke(): void {
      strokeCount += 1;
      ops.push(`stroke(${describeStyle(currentState.strokeStyle)},${currentState.lineWidth})`);
    },
    fill(): void {
      fills.push({
        fillStyle: currentState.fillStyle,
        globalAlpha: currentState.globalAlpha,
        pathVertices: currentPathVertices,
      });
      ops.push(`fill(${describeStyle(currentState.fillStyle)})`);
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      checkFinite('strokeRect', [x, y, w, h]);
      strokeCount += 1;
      ops.push(`strokeRect(${x.toFixed(2)},${y.toFixed(2)},${w.toFixed(2)},${h.toFixed(2)})`);
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      checkFinite('fillRect', [x, y, w, h]);
      fillRects.push({
        x,
        y,
        w,
        h,
        fillStyle: currentState.fillStyle,
        globalAlpha: currentState.globalAlpha,
      });
      ops.push(`fillRect(${x.toFixed(2)},${y.toFixed(2)},${w.toFixed(2)},${h.toFixed(2)},${describeStyle(currentState.fillStyle)})`);
    },
    clearRect(x: number, y: number, w: number, h: number): void {
      checkFinite('clearRect', [x, y, w, h]);
      ops.push(`clearRect(${x.toFixed(2)},${y.toFixed(2)},${w.toFixed(2)},${h.toFixed(2)})`);
    },
    setLineDash(segments: readonly number[]): void {
      checkFinite('setLineDash', segments);
      for (const seg of segments) {
        if (seg < 0) {
          domainViolations.push(`setLineDash negative segment: ${seg}`);
        }
      }
      ops.push(`setLineDash(${segments.join(',')})`);
    },
    measureText(text: string): { readonly width: number } {
      const px = parseFontPx(currentState.font) ?? VIEWPORT.minFontPx;
      return { width: text.length * px * 0.65 };
    },
    fillText(text: string, x: number, y: number, maxWidth?: number): void {
      checkFinite('fillText', maxWidth !== undefined ? [x, y, maxWidth] : [x, y]);
      fonts.push(currentState.font);
      texts.push({
        op: 'fillText',
        text,
        x,
        y,
        maxWidth,
        font: currentState.font,
        fillStyle: currentState.fillStyle,
        strokeStyle: currentState.strokeStyle,
        globalAlpha: currentState.globalAlpha,
        lineWidth: currentState.lineWidth,
      });
      ops.push(`fillText(${text},${x.toFixed(2)},${y.toFixed(2)},${currentState.font})`);
    },
    strokeText(text: string, x: number, y: number, maxWidth?: number): void {
      checkFinite('strokeText', maxWidth !== undefined ? [x, y, maxWidth] : [x, y]);
      fonts.push(currentState.font);
      texts.push({
        op: 'strokeText',
        text,
        x,
        y,
        maxWidth,
        font: currentState.font,
        fillStyle: currentState.fillStyle,
        strokeStyle: currentState.strokeStyle,
        globalAlpha: currentState.globalAlpha,
        lineWidth: currentState.lineWidth,
      });
      ops.push(`strokeText(${text},${x.toFixed(2)},${y.toFixed(2)},${currentState.font})`);
    },
    createLinearGradient(x0: number, y0: number, x1: number, y1: number): MockGradient {
      return makeGrad('linear', [x0, y0, x1, y1]);
    },
    createRadialGradient(
      x0: number,
      y0: number,
      r0: number,
      x1: number,
      y1: number,
      r1: number,
    ): MockGradient {
      return makeGrad('radial', [x0, y0, r0, x1, y1, r1]);
    },
  };

  return {
    ctx: mock as unknown as CanvasRenderingContext2D,
    ops,
    fonts,
    texts,
    fillRects,
    fills,
    get strokes() {
      return strokeCount;
    },
    translates,
    nonFiniteCalls,
    domainViolations,
    saveDepth: () => depth,
    minSaveDepth: () => minDepth,
  };
}

function assertCanvasSafetyInvariants(rec: RecordedCanvas2D): void {
  expect(rec.saveDepth()).toBe(0);
  expect(rec.minSaveDepth()).toBe(0);
  expect(rec.nonFiniteCalls).toEqual([]);
  expect(rec.domainViolations).toEqual([]);

  for (const font of rec.fonts) {
    const px = parseFontPx(font);
    expect(px, `Unparseable font: ${font}`).not.toBeNull();
    expect(px ?? 0, `Font size below 12px redline: ${font}`).toBeGreaterThanOrEqual(
      VIEWPORT.minFontPx,
    );
  }

  for (const rect of rec.fillRects) {
    expect(
      isPureWhiteStyle(rect.fillStyle),
      `Forbidden pure-white fillRect detected: ${describeStyle(rect.fillStyle)}`,
    ).toBe(false);
  }

  for (const fill of rec.fills) {
    expect(
      isPureWhiteStyle(fill.fillStyle),
      `Forbidden pure-white path fill detected: ${describeStyle(fill.fillStyle)}`,
    ).toBe(false);
  }
}

function makeStartOptions(
  overrides: Partial<BattleEntranceStartOptions> = {},
): BattleEntranceStartOptions {
  return {
    isBoss: overrides.isBoss ?? false,
    reducedMotion: overrides.reducedMotion ?? false,
    enemyWorldPos: overrides.enemyWorldPos ?? { x: 10, y: 6 },
    playerWorldPos: overrides.playerWorldPos ?? { x: 6, y: 4 },
    enemyName: overrides.enemyName,
    roundLabel: overrides.roundLabel,
    seed: overrides.seed ?? 20261129,
  };
}

describe('BattleEntranceDirector — Timeline, Phases & Total Durations', () => {
  it('exports locked timing constants with boss > normal > reduced', () => {
    expect(BATTLE_ENTRANCE_MS).toEqual({
      normalTotal: 1020,
      bossTotal: 1560,
      reducedTotal: 840,
    });
    expect(BATTLE_ENTRANCE_MS.bossTotal).toBeGreaterThan(BATTLE_ENTRANCE_MS.normalTotal);
    expect(BATTLE_ENTRANCE_MS.normalTotal).toBeGreaterThan(BATTLE_ENTRANCE_MS.reducedTotal);
  });

  it('runs exact alert -> wipe -> arrive -> idle transitions and total durations for normal, boss, and reduced', () => {
    const cases: readonly {
      readonly label: string;
      readonly options: BattleEntranceStartOptions;
      readonly expectedMode: 'normal' | 'boss' | 'reduced';
      readonly expectedTotalMs: number;
    }[] = [
      {
        label: 'normal',
        options: makeStartOptions({ isBoss: false, reducedMotion: false }),
        expectedMode: 'normal',
        expectedTotalMs: BATTLE_ENTRANCE_MS.normalTotal,
      },
      {
        label: 'boss',
        options: makeStartOptions({ isBoss: true, reducedMotion: false, enemyName: '镇碑兽尊' }),
        expectedMode: 'boss',
        expectedTotalMs: BATTLE_ENTRANCE_MS.bossTotal,
      },
      {
        label: 'reduced',
        options: makeStartOptions({ isBoss: false, reducedMotion: true }),
        expectedMode: 'reduced',
        expectedTotalMs: BATTLE_ENTRANCE_MS.reducedTotal,
      },
    ];

    for (const c of cases) {
      const director = new BattleEntranceDirector();
      expect(director.isActive()).toBe(false);
      expect(director.isInputLocked()).toBe(false);
      expect(director.update(0.016)).toBe(false);

      director.start(c.options);
      expect(director.isActive()).toBe(true);
      expect(director.isInputLocked()).toBe(true);

      const initial = director.getSnapshot();
      expect(initial.active).toBe(true);
      expect(initial.mode).toBe(c.expectedMode);
      expect(initial.phase).toBe('alert');
      expect(initial.totalMs).toBe(c.expectedTotalMs);
      expect(initial.elapsedMs).toBe(0);
      expect(initial.renderScene).toBe('explore');
      expect(initial.inputLocked).toBe(true);

      const seenPhases: BattleEntrancePhase[] = [initial.phase];
      let elapsedSimMs = 0;
      let finishFrameReturnedTrue = false;
      const stepMs = 10;

      while (elapsedSimMs < c.expectedTotalMs + 100) {
        const wasActive = director.isActive();
        const needsRedraw = director.update(stepMs / 1000);
        elapsedSimMs += stepMs;
        const snap = director.getSnapshot();

        if (seenPhases[seenPhases.length - 1] !== snap.phase) {
          seenPhases.push(snap.phase);
        }

        if (wasActive && !director.isActive()) {
          finishFrameReturnedTrue = needsRedraw;
          expect(elapsedSimMs).toBe(c.expectedTotalMs);
          expect(snap.elapsedMs).toBe(c.expectedTotalMs);
          expect(snap.phase).toBe('idle');
          expect(snap.inputLocked).toBe(false);
          expect(snap.renderScene).toBe('battle');
          break;
        }
        expect(needsRedraw).toBe(true);
      }

      expect(finishFrameReturnedTrue, `${c.label} must return true on exact finish frame`).toBe(true);
      expect(seenPhases, `${c.label} phase progression`).toEqual(['alert', 'wipe', 'arrive', 'idle']);
      expect(director.isActive()).toBe(false);
      expect(director.isInputLocked()).toBe(false);
      expect(director.update(0.016), `${c.label} must return false once idle`).toBe(false);
    }
  });
});

describe('BattleEntranceDirector — renderScene Flip & Camera Behavior', () => {
  it('keeps renderScene as explore during alert and first half of wipe, then flips to battle at wipeProgress >= 0.5', () => {
    for (const modeCase of [
      { isBoss: false, reducedMotion: false },
      { isBoss: true, reducedMotion: false },
      { isBoss: false, reducedMotion: true },
    ]) {
      const director = new BattleEntranceDirector();
      director.start(makeStartOptions(modeCase));

      let sawAlertExplore = false;
      let sawWipeFirstHalfExplore = false;
      let sawWipeSecondHalfBattle = false;
      let sawArriveBattle = false;
      let flippedToBattle = false;

      for (let i = 0; i < 400; i++) {
        const snap = director.getSnapshot();
        if (snap.phase === 'alert') {
          expect(snap.renderScene).toBe('explore');
          expect(snap.hudAlpha).toBe(0);
          sawAlertExplore = true;
        } else if (snap.phase === 'wipe') {
          if (snap.wipeProgress < 0.5) {
            expect(snap.renderScene).toBe('explore');
            expect(snap.hudAlpha).toBe(0);
            expect(snap.alertProgress).toBeGreaterThan(0);
            expect(flippedToBattle).toBe(false);
            sawWipeFirstHalfExplore = true;
          } else {
            expect(snap.renderScene).toBe('battle');
            expect(snap.alertProgress).toBe(0);
            flippedToBattle = true;
            sawWipeSecondHalfBattle = true;
          }
        } else if (snap.phase === 'arrive') {
          expect(snap.renderScene).toBe('battle');
          expect(snap.alertProgress).toBe(0);
          sawArriveBattle = true;
        } else {
          expect(snap.renderScene).toBe('battle');
          expect(snap.hudAlpha).toBe(1);
          break;
        }
        director.update(0.005);
      }

      expect(sawAlertExplore).toBe(true);
      expect(sawWipeFirstHalfExplore).toBe(true);
      expect(sawWipeSecondHalfBattle).toBe(true);
      expect(sawArriveBattle).toBe(true);
    }
  });

  it('zooms and shifts explore camera 55% toward enemyWorldPos during alert in normal/boss, and locks camera completely in reduced', () => {
    const playerPos: Point2D = { x: 4, y: 8 };
    const enemyPos: Point2D = { x: 14, y: 12 };
    const expectedTargetFocusX = playerPos.x + (enemyPos.x - playerPos.x) * 0.55;
    const expectedTargetFocusY = playerPos.y + (enemyPos.y - playerPos.y) * 0.55;

    // Normal mode
    const normalDir = new BattleEntranceDirector();
    normalDir.start(
      makeStartOptions({
        isBoss: false,
        reducedMotion: false,
        playerWorldPos: playerPos,
        enemyWorldPos: enemyPos,
      }),
    );

    let maxNormalZoom = 1.0;
    let peakNormalFocusX = playerPos.x;
    let peakNormalFocusY = playerPos.y;
    for (let i = 0; i < 250; i++) {
      normalDir.update(0.005);
      const snap = normalDir.getSnapshot();
      if (snap.renderScene === 'explore') {
        if (snap.cameraZoom > maxNormalZoom) maxNormalZoom = snap.cameraZoom;
        if (snap.cameraFocusX > peakNormalFocusX) peakNormalFocusX = snap.cameraFocusX;
        if (snap.cameraFocusY > peakNormalFocusY) peakNormalFocusY = snap.cameraFocusY;
      } else {
        expect(snap.cameraZoom).toBe(1.0);
      }
      if (!snap.active) break;
    }
    expect(maxNormalZoom).toBeGreaterThan(1.1);
    expect(maxNormalZoom).toBeLessThanOrEqual(1.1401);
    expect(peakNormalFocusX).toBeCloseTo(expectedTargetFocusX, 2);
    expect(peakNormalFocusY).toBeCloseTo(expectedTargetFocusY, 2);

    // Boss mode pushes deeper (up to 1.20)
    const bossDir = new BattleEntranceDirector();
    bossDir.start(
      makeStartOptions({
        isBoss: true,
        reducedMotion: false,
        playerWorldPos: playerPos,
        enemyWorldPos: enemyPos,
      }),
    );
    let maxBossZoom = 1.0;
    for (let i = 0; i < 350; i++) {
      bossDir.update(0.005);
      const snap = bossDir.getSnapshot();
      if (snap.renderScene === 'explore' && snap.cameraZoom > maxBossZoom) {
        maxBossZoom = snap.cameraZoom;
      }
      if (snap.renderScene === 'battle') {
        expect(snap.cameraZoom).toBe(1.0);
      }
      if (!snap.active) break;
    }
    expect(maxBossZoom).toBeGreaterThan(maxNormalZoom);
    expect(maxBossZoom).toBeGreaterThan(1.16);
    expect(maxBossZoom).toBeLessThanOrEqual(1.2001);

    // Reduced mode: strictly cameraZoom === 1.0 & zero camera focus shift
    const reducedDir = new BattleEntranceDirector();
    reducedDir.start(
      makeStartOptions({
        isBoss: true,
        reducedMotion: true,
        playerWorldPos: playerPos,
        enemyWorldPos: enemyPos,
      }),
    );
    for (let i = 0; i < 80; i++) {
      const snap = reducedDir.getSnapshot();
      expect(snap.cameraZoom).toBe(1.0);
      expect(snap.cameraFocusX).toBe(playerPos.x);
      expect(snap.cameraFocusY).toBe(playerPos.y);
      if (!reducedDir.update(0.005)) break;
    }
  });

  it('keeps cameraFocusX/Y strictly finite across elapsed=0 and all update frames for extreme finite world coordinates (convex lerp)', () => {
    const playerWorldPos: Point2D = { x: -1e308, y: 1e308 };
    const enemyWorldPos: Point2D = { x: 1e308, y: -1e308 };

    for (const modeCase of [
      { label: 'normal', isBoss: false, reducedMotion: false },
      { label: 'boss', isBoss: true, reducedMotion: false },
      { label: 'reduced', isBoss: false, reducedMotion: true },
    ]) {
      const director = new BattleEntranceDirector();
      director.start(
        makeStartOptions({
          isBoss: modeCase.isBoss,
          reducedMotion: modeCase.reducedMotion,
          playerWorldPos,
          enemyWorldPos,
        }),
      );

      // Frame 0 (elapsed = 0): focusBlend === 0 must never produce Infinity * 0 = NaN
      const initial = director.getSnapshot();
      expect(initial.elapsedMs, `${modeCase.label} elapsed=0`).toBe(0);
      expect(
        Number.isFinite(initial.cameraFocusX),
        `${modeCase.label} elapsed=0 cameraFocusX=${String(initial.cameraFocusX)}`,
      ).toBe(true);
      expect(
        Number.isFinite(initial.cameraFocusY),
        `${modeCase.label} elapsed=0 cameraFocusY=${String(initial.cameraFocusY)}`,
      ).toBe(true);
      expect(initial.cameraFocusX).toBe(playerWorldPos.x);
      expect(initial.cameraFocusY).toBe(playerWorldPos.y);

      let sawAlertAfterZero = false;
      let sawWipeFirstHalf = false;
      let sawWipeSecondHalf = false;
      let sawArrive = false;
      let sawIdle = false;

      // Step through the full entrance lifecycle across alert, wipe (both halves), arrive, and idle
      for (let step = 0; step < 120; step++) {
        const stepped = director.update(0.02);
        const snap = director.getSnapshot();

        expect(
          Number.isFinite(snap.cameraFocusX),
          `${modeCase.label} step=${step} phase=${snap.phase} elapsed=${snap.elapsedMs} cameraFocusX=${String(snap.cameraFocusX)}`,
        ).toBe(true);
        expect(
          Number.isFinite(snap.cameraFocusY),
          `${modeCase.label} step=${step} phase=${snap.phase} elapsed=${snap.elapsedMs} cameraFocusY=${String(snap.cameraFocusY)}`,
        ).toBe(true);

        if (modeCase.reducedMotion) {
          expect(snap.cameraFocusX).toBe(playerWorldPos.x);
          expect(snap.cameraFocusY).toBe(playerWorldPos.y);
        }

        if (snap.phase === 'alert' && snap.elapsedMs > 0) {
          sawAlertAfterZero = true;
        } else if (snap.phase === 'wipe' && snap.renderScene === 'explore') {
          sawWipeFirstHalf = true;
          if (!modeCase.reducedMotion) {
            // Convex blend at CAMERA_FOCUS_BLEND_MAX (0.55) crosses 0 toward enemyWorldPos
            expect(snap.cameraFocusX).toBeGreaterThan(0);
            expect(snap.cameraFocusY).toBeLessThan(0);
          }
        } else if (snap.phase === 'wipe' && snap.renderScene === 'battle') {
          sawWipeSecondHalf = true;
        } else if (snap.phase === 'arrive') {
          sawArrive = true;
        } else if (snap.phase === 'idle') {
          sawIdle = true;
          break;
        }

        if (!stepped) break;
      }

      expect(sawAlertAfterZero, `${modeCase.label} must observe alert elapsed>0`).toBe(true);
      expect(sawWipeFirstHalf, `${modeCase.label} must observe wipe first half`).toBe(true);
      expect(sawWipeSecondHalf, `${modeCase.label} must observe wipe second half`).toBe(true);
      expect(sawArrive, `${modeCase.label} must observe arrive`).toBe(true);
      expect(sawIdle, `${modeCase.label} must settle to idle`).toBe(true);
    }
  });
});

describe('BattleEntranceDirector — Arrival Slides, Stagger, Plates, Banner & Skip', () => {
  it('animates allySlideX < 0, foeSlideX > 0, 55ms back stagger, plateOffsetY < 0, and bannerAlpha > 0 during arrive, settling to 0/1 on finish', () => {
    for (const isBoss of [false, true]) {
      const director = new BattleEntranceDirector();
      director.start(
        makeStartOptions({
          isBoss,
          reducedMotion: false,
          enemyName: isBoss ? '镇碑兽尊' : '苔蚀幼傀',
        }),
      );

      // Step into early 'arrive' (~60ms into arrive so front has started moving and back is staggered behind)
      let arriveElapsedMs = 0;
      let checkedEarlyArrive = false;
      let checkedPeakBanner = false;

      for (let i = 0; i < 400; i++) {
        director.update(0.005);
        const snap = director.getSnapshot();

        if (snap.phase === 'arrive') {
          arriveElapsedMs += 5;

          if (!checkedEarlyArrive && arriveElapsedMs >= 40) {
            checkedEarlyArrive = true;
            expect(snap.allySlideX).toBeLessThan(0);
            expect(snap.allyBackSlideX).toBeLessThan(snap.allySlideX);
            expect(snap.foeSlideX).toBeGreaterThan(0);
            expect(snap.foeBackSlideX).toBeGreaterThan(snap.foeSlideX);
            expect(snap.plateOffsetY).toBeLessThan(0);
            expect(snap.plateAlpha).toBeGreaterThan(0);
            expect(snap.plateAlpha).toBeLessThan(1);
            expect(snap.unitAlpha).toBeGreaterThan(0);
            expect(snap.hudAlpha).toBeGreaterThan(0);
            expect(snap.bannerAlpha).toBeGreaterThan(0);
            expect(snap.bannerScale).toBeGreaterThan(1.0);
            expect(snap.bannerScale).toBeLessThanOrEqual(1.1801);
          }

          if (!checkedPeakBanner && arriveElapsedMs >= 180) {
            checkedPeakBanner = true;
            expect(snap.bannerAlpha).toBeGreaterThan(0.9);
            expect(snap.bannerScale).toBeCloseTo(1.0, 2);
          }
        }

        if (!snap.active) {
          expect(snap.phase).toBe('idle');
          expect(snap.allySlideX).toBe(0);
          expect(snap.allyBackSlideX).toBe(0);
          expect(snap.foeSlideX).toBe(0);
          expect(snap.foeBackSlideX).toBe(0);
          expect(snap.unitAlpha).toBe(1);
          expect(snap.plateOffsetY).toBe(0);
          expect(snap.plateAlpha).toBe(1);
          expect(snap.bannerAlpha).toBe(0);
          expect(snap.bannerScale).toBe(1);
          expect(snap.hudAlpha).toBe(1);
          expect(snap.cameraZoom).toBe(1);
          expect(snap.alertProgress).toBe(0);
          expect(snap.wipeProgress).toBe(0);
          break;
        }
      }

      expect(checkedEarlyArrive).toBe(true);
      expect(checkedPeakBanner).toBe(true);
    }
  });

  it('keeps slide offsets and plate offset strictly at 0 during reduced arrive while still fading cleanly', () => {
    const director = new BattleEntranceDirector();
    director.start(makeStartOptions({ reducedMotion: true }));

    let sawArrive = false;
    let sawBanner = false;
    for (let i = 0; i < 220; i++) {
      director.update(0.005);
      const snap = director.getSnapshot();
      expect(snap.allySlideX).toBe(0);
      expect(snap.allyBackSlideX).toBe(0);
      expect(snap.foeSlideX).toBe(0);
      expect(snap.foeBackSlideX).toBe(0);
      expect(snap.plateOffsetY).toBe(0);
      expect(snap.bannerScale).toBe(1);

      if (snap.phase === 'arrive') {
        sawArrive = true;
        if (snap.bannerAlpha > 0) sawBanner = true;
      }
      if (!snap.active) break;
    }

    expect(sawArrive).toBe(true);
    expect(sawBanner).toBe(true);
    const settled = director.getSnapshot();
    expect(settled.unitAlpha).toBe(1);
    expect(settled.plateAlpha).toBe(1);
    expect(settled.hudAlpha).toBe(1);
    expect(settled.bannerAlpha).toBe(0);
  });

  it('skip() immediately unlocks input, settles to idle/battle, returns true once then false, and reuses snapshot reference', () => {
    const director = new BattleEntranceDirector();
    expect(director.skip()).toBe(false);

    const snapRef = director.getSnapshot();
    director.start(makeStartOptions({ isBoss: true }));
    expect(director.getSnapshot()).toBe(snapRef);

    director.update(0.15);
    expect(director.isActive()).toBe(true);
    expect(director.isInputLocked()).toBe(true);
    expect(director.getSnapshot().renderScene).toBe('explore');

    expect(director.skip()).toBe(true);
    expect(director.skip()).toBe(false);
    expect(director.isActive()).toBe(false);
    expect(director.isInputLocked()).toBe(false);

    const afterSkip = director.getSnapshot();
    expect(afterSkip).toBe(snapRef);
    expect(afterSkip.active).toBe(false);
    expect(afterSkip.phase).toBe('idle');
    expect(afterSkip.renderScene).toBe('battle');
    expect(afterSkip.inputLocked).toBe(false);
    expect(afterSkip.cameraZoom).toBe(1);
    expect(afterSkip.allySlideX).toBe(0);
    expect(afterSkip.foeSlideX).toBe(0);
    expect(afterSkip.plateOffsetY).toBe(0);
    expect(afterSkip.unitAlpha).toBe(1);
    expect(afterSkip.plateAlpha).toBe(1);
    expect(afterSkip.hudAlpha).toBe(1);
    expect(afterSkip.bannerAlpha).toBe(0);
    expect(director.update(0.016)).toBe(false);

    director.reset();
    expect(director.getSnapshot().elapsedMs).toBe(0);
    expect(director.getSnapshot().totalMs).toBe(0);
  });
});

describe('BattleEntranceDirector — Canvas2D Rendering, Prewarm & Safety Redlines', () => {
  it('drawExploreAlert emits Eastern seal-diamond geometry, "!" text >= 12px, boss double ring, safe clamping, and zero white fill', () => {
    const normalDir = new BattleEntranceDirector();
    normalDir.start(makeStartOptions({ isBoss: false }));
    normalDir.update(0.09);

    const recNormal = createRecordingCanvas2D();
    normalDir.drawExploreAlert(recNormal.ctx, 640, 360, 48, VIEWPORT.width, VIEWPORT.height);
    assertCanvasSafetyInvariants(recNormal);
    expect(recNormal.fills.length).toBeGreaterThanOrEqual(1);
    expect(recNormal.strokes).toBeGreaterThanOrEqual(4);
    expect(recNormal.texts.some((t) => t.text === '!')).toBe(true);

    // Boss alert renders extra double-ring detail compared to normal
    const bossDir = new BattleEntranceDirector();
    bossDir.start(makeStartOptions({ isBoss: true }));
    bossDir.update(0.12);

    const recBoss = createRecordingCanvas2D();
    bossDir.drawExploreAlert(recBoss.ctx, 640, 360, 48, VIEWPORT.width, VIEWPORT.height);
    assertCanvasSafetyInvariants(recBoss);
    expect(recBoss.texts.some((t) => t.text === '!')).toBe(true);
    expect(recBoss.strokes).toBeGreaterThan(recNormal.strokes);

    // Edge clamping near top-left corner stays inside VIEWPORT.safePadding
    const recEdge = createRecordingCanvas2D();
    normalDir.drawExploreAlert(recEdge.ctx, 2, 2, 48, VIEWPORT.width, VIEWPORT.height);
    assertCanvasSafetyInvariants(recEdge);
    const firstTranslate = recEdge.translates[0];
    expect(firstTranslate).toBeDefined();
    expect(firstTranslate!.x).toBeGreaterThanOrEqual(VIEWPORT.safePadding);
    expect(firstTranslate!.y).toBeGreaterThanOrEqual(VIEWPORT.safePadding);
  });

  it('drawOverlay emits stylized 7-band ink curtain + swirling ash motes in wipe, 100% opaque coverage at 0.5, and clean single curtain in reduced', () => {
    // Normal wipe: mid-sweep (jagged bands + ash motes) and seam (wipeProgress === 0.5)
    const dir = new BattleEntranceDirector();
    dir.start(makeStartOptions({ isBoss: false, seed: 4242 }));

    // Advance into wipe-in (~300ms -> wipeProgress ~0.21)
    dir.update(0.31);
    expect(dir.getSnapshot().phase).toBe('wipe');
    const recSweep = createRecordingCanvas2D();
    dir.drawOverlay(recSweep.ctx, VIEWPORT.width, VIEWPORT.height);
    assertCanvasSafetyInvariants(recSweep);
    // Must draw 7 calligraphic ink bands plus swirling ash motes (far more than a single alpha rect)
    expect(recSweep.fills.length).toBeGreaterThanOrEqual(20);

    // Advance right to wipe seam (wipeProgress ~0.5)
    while (dir.getSnapshot().phase === 'wipe' && dir.getSnapshot().wipeProgress < 0.5) {
      dir.update(0.005);
    }
    expect(dir.getSnapshot().phase).toBe('wipe');
    expect(dir.getSnapshot().wipeProgress).toBeGreaterThanOrEqual(0.5);
    expect(dir.getSnapshot().renderScene).toBe('battle');

    const recSeam = createRecordingCanvas2D();
    dir.drawOverlay(recSeam.ctx, VIEWPORT.width, VIEWPORT.height);
    assertCanvasSafetyInvariants(recSeam);
    const hasFullOpaqueSeam = recSeam.fillRects.some(
      (r) =>
        r.x <= 0 &&
        r.y <= 0 &&
        r.w >= VIEWPORT.width &&
        r.h >= VIEWPORT.height &&
        r.globalAlpha === 1,
    );
    expect(hasFullOpaqueSeam, 'Wipe seam at wipeProgress=0.5 must guarantee 100% opaque coverage').toBe(
      true,
    );

    // Reduced mode wipe at seam: clean single curtain with zero particle flood
    const redDir = new BattleEntranceDirector();
    redDir.start(makeStartOptions({ reducedMotion: true }));
    while (redDir.getSnapshot().phase !== 'wipe' || redDir.getSnapshot().wipeProgress < 0.5) {
      redDir.update(0.005);
    }
    const recReduced = createRecordingCanvas2D();
    redDir.drawOverlay(recReduced.ctx, VIEWPORT.width, VIEWPORT.height);
    assertCanvasSafetyInvariants(recReduced);
    expect(recReduced.fills.length).toBe(0);
    expect(
      recReduced.fillRects.some(
        (r) =>
          r.x <= 0 &&
          r.y <= 0 &&
          r.w >= VIEWPORT.width &&
          r.h >= VIEWPORT.height &&
          r.globalAlpha === 1,
      ),
    ).toBe(true);
  });

  it('drawOverlay emits ceremonial "第 1 回合" and boss "镇守遭遇 · 第 1 回合" + subtitle banners during arrive with >= 22px serif title and >= 12px subtitle', () => {
    // Normal arrive banner
    const normalDir = new BattleEntranceDirector();
    normalDir.start(makeStartOptions({ isBoss: false }));
    normalDir.update(0.75);
    expect(normalDir.getSnapshot().phase).toBe('arrive');
    expect(normalDir.getSnapshot().bannerAlpha).toBeGreaterThan(0.5);

    const recNormal = createRecordingCanvas2D();
    normalDir.drawOverlay(recNormal.ctx, VIEWPORT.width, VIEWPORT.height);
    assertCanvasSafetyInvariants(recNormal);
    const normalTitle = recNormal.texts.find((t) => t.op === 'fillText' && t.text === '第 1 回合');
    expect(normalTitle).toBeDefined();
    expect(parseFontPx(normalTitle!.font) ?? 0).toBeGreaterThanOrEqual(22);
    expect(recNormal.texts.some((t) => t.op === 'strokeText' && t.text === '第 1 回合')).toBe(true);

    // Boss arrive banner + subtitle
    const bossDir = new BattleEntranceDirector();
    bossDir.start(makeStartOptions({ isBoss: true, enemyName: '镇碑兽尊' }));
    bossDir.update(1.1);
    expect(bossDir.getSnapshot().phase).toBe('arrive');
    expect(bossDir.getSnapshot().bannerAlpha).toBeGreaterThan(0.5);

    const recBoss = createRecordingCanvas2D();
    bossDir.drawOverlay(recBoss.ctx, VIEWPORT.width, VIEWPORT.height);
    assertCanvasSafetyInvariants(recBoss);
    const bossTitle = recBoss.texts.find(
      (t) => t.op === 'fillText' && t.text === '镇守遭遇 · 第 1 回合',
    );
    const bossSub = recBoss.texts.find((t) => t.op === 'fillText' && t.text === '镇碑兽尊');
    expect(bossTitle).toBeDefined();
    expect(parseFontPx(bossTitle!.font) ?? 0).toBeGreaterThanOrEqual(22);
    expect(bossSub).toBeDefined();
    expect(parseFontPx(bossSub!.font) ?? 0).toBeGreaterThanOrEqual(12);
    expect(
      recBoss.texts.some((t) => t.op === 'strokeText' && t.text === '镇守遭遇 · 第 1 回合'),
    ).toBe(true);
  });

  it('produces deterministic Canvas2D output for identical seeds and exercises all paths cleanly in prewarm()', () => {
    const a = new BattleEntranceDirector();
    const b = new BattleEntranceDirector();
    const opts = makeStartOptions({ isBoss: false, seed: 987654321 });
    a.start(opts);
    b.start(opts);
    a.update(0.32);
    b.update(0.32);

    const recA = createRecordingCanvas2D();
    const recB = createRecordingCanvas2D();
    a.drawOverlay(recA.ctx, VIEWPORT.width, VIEWPORT.height);
    b.drawOverlay(recB.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(recA.ops).toEqual(recB.ops);

    // prewarm exercises alert, wipe, and arrive banner cleanly without mutating idle state
    const warmDir = new BattleEntranceDirector();
    const recWarm = createRecordingCanvas2D();
    warmDir.prewarm(recWarm.ctx, VIEWPORT.width, VIEWPORT.height);
    assertCanvasSafetyInvariants(recWarm);
    expect(recWarm.texts.some((t) => t.text === '!')).toBe(true);
    expect(recWarm.texts.some((t) => t.text === '镇守遭遇 · 第 1 回合')).toBe(true);
    expect(recWarm.fills.length).toBeGreaterThanOrEqual(20);
    expect(warmDir.isActive()).toBe(false);
    expect(warmDir.isInputLocked()).toBe(false);
    expect(warmDir.getSnapshot().phase).toBe('idle');
  });

  it('handles degenerate sizes, NaN/Infinity/negative inputs without NaN Canvas calls or throwing', () => {
    const dir = new BattleEntranceDirector();
    dir.start(
      makeStartOptions({
        enemyWorldPos: { x: Number.NaN, y: Number.POSITIVE_INFINITY },
        playerWorldPos: { x: Number.NEGATIVE_INFINITY, y: Number.NaN },
        seed: Number.NaN,
      }),
    );

    expect(dir.update(Number.NaN)).toBe(true);
    expect(dir.update(-1)).toBe(true);
    expect(dir.update(Number.POSITIVE_INFINITY)).toBe(true);
    const snap = dir.getSnapshot();
    expect(Number.isFinite(snap.elapsedMs)).toBe(true);
    expect(Number.isFinite(snap.cameraFocusX)).toBe(true);
    expect(Number.isFinite(snap.cameraFocusY)).toBe(true);
    expect(Number.isFinite(snap.cameraZoom)).toBe(true);

    const rec = createRecordingCanvas2D();
    for (const [w, h, tile] of [
      [0, 0, 48],
      [-100, 720, 48],
      [1280, -1, 48],
      [Number.NaN, 720, 48],
      [1280, Number.POSITIVE_INFINITY, 48],
      [1280, 720, 0],
      [1280, 720, -16],
      [1280, 720, Number.NaN],
    ] as const) {
      dir.drawExploreAlert(rec.ctx, Number.NaN, 100, tile, w, h);
      dir.drawOverlay(rec.ctx, w, h);
      dir.prewarm(rec.ctx, w, h);
    }

    assertCanvasSafetyInvariants(rec);
  });

  it('maintains Canvas2D safety invariants and custom roundLabel across every 16ms frame of normal, boss, and reduced lifecycles', () => {
    for (const modeCfg of [
      { isBoss: false, reducedMotion: false, roundLabel: '秘境遭遇 · 第 1 回合', enemyName: '苔蚀幼傀' },
      { isBoss: true, reducedMotion: false, roundLabel: undefined, enemyName: '镇碑兽尊' },
      { isBoss: true, reducedMotion: true, roundLabel: undefined, enemyName: '镇碑兽尊' },
    ]) {
      const dir = new BattleEntranceDirector();
      dir.start(makeStartOptions(modeCfg));
      const expectedLabel =
        modeCfg.roundLabel ?? (modeCfg.isBoss ? '镇守遭遇 · 第 1 回合' : '第 1 回合');

      let sawLabel = false;
      let sawAlert = false;
      for (let frame = 0; frame < 140; frame++) {
        const rec = createRecordingCanvas2D();
        dir.drawExploreAlert(rec.ctx, 520, 310, 48, VIEWPORT.width, VIEWPORT.height);
        dir.drawOverlay(rec.ctx, VIEWPORT.width, VIEWPORT.height);
        assertCanvasSafetyInvariants(rec);

        if (rec.texts.some((t) => t.text === '!')) sawAlert = true;
        if (rec.texts.some((t) => t.text === expectedLabel)) sawLabel = true;

        const snap = dir.getSnapshot();
        expect(Object.is(snap.allySlideX, -0)).toBe(false);
        expect(Object.is(snap.allyBackSlideX, -0)).toBe(false);
        expect(Object.is(snap.plateOffsetY, -0)).toBe(false);

        if (!dir.update(0.016)) {
          break;
        }
      }

      expect(sawAlert).toBe(true);
      expect(sawLabel).toBe(true);
      expect(dir.isActive()).toBe(false);
    }
  });
});
