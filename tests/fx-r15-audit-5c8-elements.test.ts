import { describe, expect, it } from 'vitest';
import {
  AUDIO_GAIN_DEFAULTS,
  NightcodexAudio,
  type CombatAudioRelation,
  type CombatAudioTier,
  type ElementalCombatSfxParams,
} from '../src/audio/synth';
import { buildElementalCombatVoice } from '../src/audio/elementSfx';
import { BATTLE_STAGE_SLOTS, VIEWPORT, type Point2D } from '../src/render/coords';
import { PALETTE, type ElementId } from '../src/render/palette';
import { BattleVfxDirector } from '../src/render/vfx';
import {
  drawCastSigil,
  drawEarthStrike,
  drawElementProjectile,
  drawElementResidue,
  drawFireStrike,
  drawMetalStrike,
  drawUltimateSealRing,
  drawWaterStrike,
  drawWoodStrike,
  getElementalDrawOptions,
  type ElementalEffectView,
} from '../src/render/vfxElements';

// =============================================================================
// Canvas2D Geometry Recorder
// =============================================================================

interface RecordedArc {
  readonly worldX: number;
  readonly worldY: number;
  readonly worldRadius: number;
  readonly localX: number;
  readonly localY: number;
  readonly localRadius: number;
}

interface RecordedEllipse {
  readonly worldX: number;
  readonly worldY: number;
  readonly worldRx: number;
  readonly worldRy: number;
}

interface PaintOpRecord {
  readonly op: 'fill' | 'stroke';
  readonly effectiveAlpha: number;
}

interface AffineMatrix {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly d: number;
  readonly e: number;
  readonly f: number;
}

interface CanvasState {
  fillStyle: string;
  strokeStyle: string;
  globalAlpha: number;
  lineWidth: number;
  lineCap: string;
  lineJoin: string;
}

interface GeometryRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly worldPts: Point2D[];
  readonly quadCtrlPts: Point2D[];
  readonly bezierCtrlPts: Point2D[];
  readonly arcs: RecordedArc[];
  readonly recordedEllipses: RecordedEllipse[];
  readonly rotations: number[];
  readonly paints: PaintOpRecord[];
  readonly beziers: number;
  readonly quadratics: number;
  readonly nonFiniteCalls: string[];
  readonly saveDepth: () => number;
}

const ALL_ELEMENTS: readonly ElementId[] = ['metal', 'wood', 'water', 'fire', 'earth'];
const ALL_TIERS: readonly CombatAudioTier[] = ['light', 'heavy', 'ultimate'];
const ALL_RELATIONS: readonly CombatAudioRelation[] = ['disadvantage', 'neutral', 'advantage'];

function easeOutCubic(t: number): number {
  const u = 1 - Math.max(0, Math.min(1, t));
  return 1 - u * u * u;
}

function parseColorAlpha(style: string): number {
  const rgba = /rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*([0-9.]+)\s*\)/i.exec(style);
  return rgba?.[1] ? Number(rgba[1]) : 1;
}

function createGeometryRecorder(): GeometryRecorder {
  const worldPts: Point2D[] = [];
  const quadCtrlPts: Point2D[] = [];
  const bezierCtrlPts: Point2D[] = [];
  const arcs: RecordedArc[] = [];
  const recordedEllipses: RecordedEllipse[] = [];
  const rotations: number[] = [];
  const paints: PaintOpRecord[] = [];
  const nonFiniteCalls: string[] = [];

  let depth = 0;
  let beziers = 0;
  let quadratics = 0;

  let m: AffineMatrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  let state: CanvasState = {
    fillStyle: PALETTE.inkDeep,
    strokeStyle: PALETTE.inkDeep,
    globalAlpha: 1,
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
  };
  const stack: Array<{ state: CanvasState; mat: AffineMatrix }> = [];

  const toWorld = (x: number, y: number): Point2D => ({
    x: m.a * x + m.c * y + m.e,
    y: m.b * x + m.d * y + m.f,
  });

  const checkFinite = (label: string, vals: readonly number[]): void => {
    for (let i = 0; i < vals.length; i += 1) {
      const v = vals[i];
      if (v === undefined || !Number.isFinite(v)) {
        nonFiniteCalls.push(`${label}[${i}]=${String(v)}`);
      }
    }
  };

  const ctxObj: Record<string, unknown> = {
    get fillStyle(): string {
      return state.fillStyle;
    },
    set fillStyle(v: string) {
      state.fillStyle = v;
    },
    get strokeStyle(): string {
      return state.strokeStyle;
    },
    set strokeStyle(v: string) {
      state.strokeStyle = v;
    },
    get globalAlpha(): number {
      return state.globalAlpha;
    },
    set globalAlpha(v: number) {
      checkFinite('globalAlpha', [v]);
      state.globalAlpha = v;
    },
    get lineWidth(): number {
      return state.lineWidth;
    },
    set lineWidth(v: number) {
      checkFinite('lineWidth', [v]);
      state.lineWidth = v;
    },
    get lineCap(): string {
      return state.lineCap;
    },
    set lineCap(v: string) {
      state.lineCap = v;
    },
    get lineJoin(): string {
      return state.lineJoin;
    },
    set lineJoin(v: string) {
      state.lineJoin = v;
    },
    save() {
      depth += 1;
      stack.push({ state: { ...state }, mat: { ...m } });
    },
    restore() {
      depth -= 1;
      const prev = stack.pop();
      if (prev) {
        state = prev.state;
        m = prev.mat;
      }
    },
    translate(tx: number, ty: number) {
      checkFinite('translate', [tx, ty]);
      m = { ...m, e: m.a * tx + m.c * ty + m.e, f: m.b * tx + m.d * ty + m.f };
    },
    scale(sx: number, sy: number) {
      checkFinite('scale', [sx, sy]);
      m = { ...m, a: m.a * sx, b: m.b * sx, c: m.c * sy, d: m.d * sy };
    },
    rotate(ang: number) {
      checkFinite('rotate', [ang]);
      rotations.push(ang);
      const cos = Math.cos(ang);
      const sin = Math.sin(ang);
      m = {
        a: m.a * cos + m.c * sin,
        b: m.b * cos + m.d * sin,
        c: m.c * cos - m.a * sin,
        d: m.d * cos - m.b * sin,
        e: m.e,
        f: m.f,
      };
    },
    beginPath() {},
    closePath() {},
    moveTo(x: number, y: number) {
      checkFinite('moveTo', [x, y]);
      worldPts.push(toWorld(x, y));
    },
    lineTo(x: number, y: number) {
      checkFinite('lineTo', [x, y]);
      worldPts.push(toWorld(x, y));
    },
    quadraticCurveTo(cx: number, cy: number, x: number, y: number) {
      checkFinite('quadraticCurveTo', [cx, cy, x, y]);
      quadratics += 1;
      quadCtrlPts.push(toWorld(cx, cy));
      worldPts.push(toWorld(x, y));
    },
    bezierCurveTo(c1x: number, c1y: number, c2x: number, c2y: number, x: number, y: number) {
      checkFinite('bezierCurveTo', [c1x, c1y, c2x, c2y, x, y]);
      beziers += 1;
      bezierCtrlPts.push(toWorld(c1x, c1y), toWorld(c2x, c2y));
      worldPts.push(toWorld(x, y));
    },
    arc(x: number, y: number, r: number, sa: number, ea: number) {
      checkFinite('arc', [x, y, r, sa, ea]);
      const wCenter = toWorld(x, y);
      const scaleFactor = Math.max(Math.hypot(m.a, m.b), Math.hypot(m.c, m.d));
      arcs.push({
        worldX: wCenter.x,
        worldY: wCenter.y,
        worldRadius: r * scaleFactor,
        localX: x,
        localY: y,
        localRadius: r,
      });
    },
    ellipse(x: number, y: number, rx: number, ry: number, rot: number, sa: number, ea: number) {
      checkFinite('ellipse', [x, y, rx, ry, rot, sa, ea]);
      const wCenter = toWorld(x, y);
      const scaleX = Math.hypot(m.a, m.b);
      const scaleY = Math.hypot(m.c, m.d);
      recordedEllipses.push({
        worldX: wCenter.x,
        worldY: wCenter.y,
        worldRx: rx * scaleX,
        worldRy: ry * scaleY,
      });
    },
    stroke() {
      paints.push({
        op: 'stroke',
        effectiveAlpha: state.globalAlpha * parseColorAlpha(state.strokeStyle),
      });
    },
    fill() {
      paints.push({
        op: 'fill',
        effectiveAlpha: state.globalAlpha * parseColorAlpha(state.fillStyle),
      });
    },
    fillRect() {},
    strokeRect() {},
    clearRect() {},
    setLineDash() {},
    fillText() {},
    strokeText() {},
    measureText(text: string) {
      return { width: text.length * 8 };
    },
    createLinearGradient() {
      return { addColorStop() {} };
    },
    createRadialGradient() {
      return { addColorStop() {} };
    },
  };

  return {
    ctx: ctxObj as unknown as CanvasRenderingContext2D,
    worldPts,
    quadCtrlPts,
    bezierCtrlPts,
    arcs,
    recordedEllipses,
    rotations,
    paints,
    get beziers() {
      return beziers;
    },
    get quadratics() {
      return quadratics;
    },
    nonFiniteCalls,
    saveDepth: () => depth,
  };
}

function geometrySignature(rec: GeometryRecorder): string {
  const fmt = (n: number): string => (Object.is(n, -0) ? '0.000' : n.toFixed(3));
  return JSON.stringify({
    pts: rec.worldPts.map((p) => `${fmt(p.x)},${fmt(p.y)}`),
    quad: rec.quadCtrlPts.map((p) => `${fmt(p.x)},${fmt(p.y)}`),
    bez: rec.bezierCtrlPts.map((p) => `${fmt(p.x)},${fmt(p.y)}`),
    arcs: rec.arcs.map((a) => `${fmt(a.worldX)},${fmt(a.worldY)},${fmt(a.worldRadius)}`),
    ell: rec.recordedEllipses.map(
      (e) => `${fmt(e.worldX)},${fmt(e.worldY)},${fmt(e.worldRx)},${fmt(e.worldRy)}`,
    ),
    rot: rec.rotations.map((r) => fmt(r)),
  });
}

function verticalBounds(rec: GeometryRecorder): { readonly minY: number; readonly maxY: number } {
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const p of rec.worldPts) {
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  for (const c of rec.quadCtrlPts) {
    if (c.y < minY) minY = c.y;
    if (c.y > maxY) maxY = c.y;
  }
  for (const a of rec.arcs) {
    if (a.worldY - a.worldRadius < minY) minY = a.worldY - a.worldRadius;
    if (a.worldY + a.worldRadius > maxY) maxY = a.worldY + a.worldRadius;
  }
  for (const el of rec.recordedEllipses) {
    if (el.worldY - el.worldRy < minY) minY = el.worldY - el.worldRy;
    if (el.worldY + el.worldRy > maxY) maxY = el.worldY + el.worldRy;
  }
  return { minY, maxY };
}

function makeBaseEffect(
  element: ElementId,
  anchor: Point2D,
  isBackRow: boolean,
  scale: number,
): ElementalEffectView {
  return {
    ageMs: 90,
    durationMs: 320,
    x: anchor.x,
    y: anchor.y,
    sourceX: BATTLE_STAGE_SLOTS.allyFront.x,
    sourceY: BATTLE_STAGE_SLOTS.allyFront.y,
    color: PALETTE.amberBright,
    secondaryColor: PALETTE.elFire,
    angle: 0,
    scale,
    seedPhase: 0.7,
    isHeavy: true,
    element,
    skillTier: 'ultimate',
    isDetonate: true,
    isBackRow,
  };
}

// =============================================================================
// Minimal Deterministic WebAudio Mock for [5c8-6] Peak Budget Verification
// =============================================================================

interface ScheduledPoint {
  readonly kind: 'set' | 'linear' | 'exp';
  readonly value: number;
  readonly time: number;
}

class MockParam {
  public readonly events: Array<{ readonly value: number; readonly time: number }> = [];
  private intrinsic: number;
  private readonly points: ScheduledPoint[] = [];

  constructor(defaultVal: number) {
    this.intrinsic = defaultVal;
  }

  public get value(): number {
    return this.intrinsic;
  }

  public set value(v: number) {
    this.intrinsic = v;
  }

  public setValueAtTime(val: number, time: number): this {
    this.points.push({ kind: 'set', value: val, time });
    this.points.sort((a, b) => a.time - b.time);
    this.events.push({ value: val, time });
    return this;
  }

  public linearRampToValueAtTime(val: number, time: number): this {
    this.points.push({ kind: 'linear', value: val, time });
    this.points.sort((a, b) => a.time - b.time);
    this.events.push({ value: val, time });
    return this;
  }

  public exponentialRampToValueAtTime(val: number, time: number): this {
    this.points.push({ kind: 'exp', value: val, time });
    this.points.sort((a, b) => a.time - b.time);
    this.events.push({ value: val, time });
    return this;
  }

  public cancelAndHoldAtTime(): this {
    return this;
  }

  public cancelScheduledValues(): this {
    return this;
  }

  public evaluateAt(timeSec: number): number {
    let prevVal = this.intrinsic;
    let prevTime = 0;
    for (const pt of this.points) {
      if (pt.time <= timeSec) {
        prevVal = pt.value;
        prevTime = pt.time;
        continue;
      }
      if (pt.kind === 'linear') {
        if (pt.time <= prevTime) return pt.value;
        const frac = (timeSec - prevTime) / (pt.time - prevTime);
        return prevVal + (pt.value - prevVal) * frac;
      }
      if (pt.kind === 'exp') {
        if (pt.time <= prevTime || prevVal <= 0 || pt.value <= 0) return pt.value;
        const frac = (timeSec - prevTime) / (pt.time - prevTime);
        return prevVal * Math.pow(pt.value / prevVal, frac);
      }
      return prevVal;
    }
    return prevVal;
  }

  public peakScheduledValue(): number {
    let best = 0;
    for (const ev of this.events) {
      if (ev.value > best) best = ev.value;
    }
    return best;
  }
}

class MockNode {
  public readonly connections: MockNode[] = [];
  public connect<T extends MockNode>(dest: T): T {
    this.connections.push(dest);
    return dest;
  }
  public disconnect(): void {}
}

class MockGain extends MockNode {
  public readonly gain = new MockParam(1);
}

class MockFilter extends MockNode {
  public type: BiquadFilterType = 'lowpass';
  public readonly frequency = new MockParam(350);
  public readonly Q = new MockParam(1);
}

class MockCompressor extends MockNode {
  public readonly threshold = new MockParam(-24);
  public readonly knee = new MockParam(30);
  public readonly ratio = new MockParam(12);
  public readonly attack = new MockParam(0.003);
  public readonly release = new MockParam(0.25);
}

interface MockSource extends MockNode {
  onended: (() => void) | null;
  readonly startTime: number;
  readonly endTime: number;
}

class MockOsc extends MockNode implements MockSource {
  public type: OscillatorType = 'sine';
  public readonly frequency = new MockParam(440);
  public onended: (() => void) | null = null;
  public startTime = 0;
  public endTime = 0;
  public start(when = 0): void {
    this.startTime = when;
  }
  public stop(when = 0): void {
    this.endTime = when;
  }
}

class MockBuf {
  public readonly numberOfChannels: number;
  public readonly length: number;
  public readonly sampleRate: number;
  public readonly duration: number;
  private readonly data: Float32Array[];

  constructor(ch: number, len: number, sr: number) {
    this.numberOfChannels = ch;
    this.length = len;
    this.sampleRate = sr;
    this.duration = len / sr;
    this.data = Array.from({ length: ch }, () => new Float32Array(len));
  }
  public getChannelData(idx: number): Float32Array {
    return this.data[idx]!;
  }
}

class MockBufSrc extends MockNode implements MockSource {
  public buffer: MockBuf | null = null;
  public loop = false;
  public onended: (() => void) | null = null;
  public startTime = 0;
  public endTime = 0;
  public start(when = 0, _offset = 0, duration = 0.05): void {
    this.startTime = when;
    this.endTime = when + duration;
  }
  public stop(when = 0): void {
    this.endTime = when;
  }
}

class MockAudioCtx {
  public state: AudioContextState = 'running';
  public currentTime = 2.0;
  public readonly sampleRate = 44100;
  public readonly destination = new MockNode();
  public readonly gains: MockGain[] = [];
  public readonly sources: MockSource[] = [];
  public readonly compressors: MockCompressor[] = [];

  public asAudioContext(): AudioContext {
    return this as unknown as AudioContext;
  }
  public resume(): Promise<void> {
    this.state = 'running';
    return Promise.resolve();
  }
  public close(): Promise<void> {
    this.state = 'closed';
    return Promise.resolve();
  }
  public createGain(): MockGain {
    const g = new MockGain();
    this.gains.push(g);
    return g;
  }
  public createBiquadFilter(): MockFilter {
    return new MockFilter();
  }
  public createDynamicsCompressor(): MockCompressor {
    const c = new MockCompressor();
    this.compressors.push(c);
    return c;
  }
  public createOscillator(): MockOsc {
    const o = new MockOsc();
    this.sources.push(o);
    return o;
  }
  public createBuffer(ch: number, len: number, sr: number): MockBuf {
    return new MockBuf(ch, len, sr);
  }
  public createBufferSource(): MockBufSrc {
    const b = new MockBufSrc();
    this.sources.push(b);
    return b;
  }
  public getSfxGain(): MockGain {
    const comp = this.compressors[0]!;
    const master = this.gains.find((g) => g.connections.includes(comp))!;
    const feeders = this.gains.filter((g) => g !== master && g.connections.includes(master));
    return feeders.find((g) => Math.abs(g.gain.evaluateAt(0) - AUDIO_GAIN_DEFAULTS.sfx) < 1e-6)!;
  }
}

function collectGainChains(source: MockNode, target: MockNode): MockGain[][] {
  const chains: MockGain[][] = [];
  const walk = (node: MockNode, acc: MockGain[], seen: Set<MockNode>): void => {
    if (node === target) {
      chains.push([...acc]);
      return;
    }
    if (seen.has(node)) return;
    seen.add(node);
    const nextAcc = node instanceof MockGain ? [...acc, node] : acc;
    for (const nxt of node.connections) {
      walk(nxt, nextAcc, seen);
    }
    seen.delete(node);
  };
  walk(source, [], new Set());
  return chains;
}

function measureDirectVoicePeaks(
  params: ElementalCombatSfxParams,
  gainScale: number,
): { readonly instantaneousPeak: number; readonly nominalPeakSum: number } {
  const ctx = new MockAudioCtx();
  const dest = ctx.createGain();
  dest.connect(ctx.destination);
  const white = ctx.createBuffer(1, 44100, 44100) as unknown as AudioBuffer;
  const pink = ctx.createBuffer(1, 44100, 44100) as unknown as AudioBuffer;
  const sources: AudioScheduledSourceNode[] = [];
  const nodes: AudioNode[] = [];

  buildElementalCombatVoice({
    ctx: ctx.asAudioContext(),
    dest: dest as unknown as GainNode,
    startTimeSec: 1.0,
    whiteNoiseBuffer: white,
    pinkNoiseBuffer: pink,
    rng: () => 0.25,
    sources,
    nodes,
    params,
    gainScale,
  });

  const branches: Array<{ start: number; end: number; gains: MockGain[] }> = [];
  const sampleTimes = new Set<number>();
  let minStart = Number.POSITIVE_INFINITY;
  let maxEnd = 0;

  for (const src of ctx.sources) {
    if (src.endTime <= src.startTime) continue;
    minStart = Math.min(minStart, src.startTime);
    maxEnd = Math.max(maxEnd, src.endTime);
    for (const gains of collectGainChains(src, dest)) {
      branches.push({ start: src.startTime, end: src.endTime, gains });
      sampleTimes.add(src.startTime);
      for (const g of gains) {
        for (const ev of g.gain.events) {
          if (ev.time >= src.startTime && ev.time <= src.endTime) {
            sampleTimes.add(ev.time);
          }
        }
      }
    }
  }

  for (let t = minStart; t <= maxEnd + 1e-9; t += 0.0005) {
    sampleTimes.add(t);
  }

  let instantaneousPeak = 0;
  for (const t of sampleTimes) {
    let sumAtT = 0;
    for (const br of branches) {
      if (t < br.start || t > br.end) continue;
      let prod = 1;
      for (const g of br.gains) {
        prod *= Math.max(0, g.gain.evaluateAt(t));
      }
      sumAtT += prod;
    }
    if (sumAtT > instantaneousPeak) {
      instantaneousPeak = sumAtT;
    }
  }

  // Sum of every spawned envelope gain node's peak (excluding delayed earth +65ms rock-fall and
  // non-overlapping secondary fire crackles that never coincide with peak onset).
  const nominalPeakSum = branches.reduce((acc, br) => {
    const branchPeak = br.gains.reduce((p, g) => p * g.gain.peakScheduledValue(), 1);
    // Exclude fire's staggered 2nd/3rd crackles (t > 1.03) and earth's +65ms rock-fall (t >= 1.06)
    // when computing onset+bloom+shield+AoE budget sum.
    if (br.start >= 1.035) {
      return acc;
    }
    return acc + branchPeak;
  }, 0);

  return { instantaneousPeak, nominalPeakSum };
}

// =============================================================================
// [5c8-1][P1] Back-Row & Front-Row Clearance Caps
// =============================================================================

describe('[5c8-1][P1] Back-Row & Front-Row Clearance Caps (vfxElements.ts)', () => {
  const optsNorm = getElementalDrawOptions(false, false);

  it('clamps drawFireStrike coronaR <= 43 (back-row) / <= 66 (front-row) and tongue height h <= 50 (back-row), clearing [J]/[K], mini-plate, [3] badge, foePrimaryPlate, and target-lock', () => {
    for (const anchor of [...BATTLE_STAGE_SLOTS.foeBackSlots, BATTLE_STAGE_SLOTS.allyBackSlots[1]]) {
      for (const scale of [1.05, 3.0]) {
        const rec = createGeometryRecorder();
        rec.ctx.save();
        rec.ctx.translate(anchor.x, anchor.y);
        drawFireStrike(rec.ctx, makeBaseEffect('fire', anchor, true, scale), 0.2, 1.0, 1.0, optsNorm);
        rec.ctx.restore();

        expect(rec.saveDepth()).toBe(0);
        expect(rec.nonFiniteCalls).toEqual([]);

        const maxCoronaR = Math.max(...rec.arcs.map((a) => a.worldRadius));
        expect(maxCoronaR, `fire back-row coronaR at (${anchor.x},${anchor.y}) scale=${scale}`).toBeLessThanOrEqual(43);

        const { minY, maxY } = verticalBounds(rec);
        if (anchor.x >= 900) {
          // foeBackSlots: [J]/[K] pill bottom y=288, mini-plate top y=384
          expect(minY, `fire back-row must clear [J]/[K] y=288 (scale=${scale})`).toBeGreaterThan(288);
          expect(maxY, `fire back-row must clear mini-plate y=384 (scale=${scale})`).toBeLessThan(384);
        } else {
          // allyBackSlots[1]=(256, 318): [3] badge top y=370
          expect(maxY, `fire allyBack[1] must clear [3] badge y=370 (scale=${scale})`).toBeLessThan(370);
        }
      }
    }

    // Front-row foeFront: coronaR <= 66 clearing foePrimaryPlate (>219) and target-lock (<382)
    for (const scale of [1.45, 3.0]) {
      const rec = createGeometryRecorder();
      rec.ctx.save();
      rec.ctx.translate(BATTLE_STAGE_SLOTS.foeFront.x, BATTLE_STAGE_SLOTS.foeFront.y);
      drawFireStrike(
        rec.ctx,
        makeBaseEffect('fire', BATTLE_STAGE_SLOTS.foeFront, false, scale),
        0.2,
        1.0,
        1.0,
        optsNorm,
      );
      rec.ctx.restore();
      const maxCoronaR = Math.max(...rec.arcs.map((a) => a.worldRadius));
      expect(maxCoronaR, `fire front-row coronaR scale=${scale} <= 66`).toBeLessThanOrEqual(66);
      const { minY, maxY } = verticalBounds(rec);
      expect(minY, `fire front-row clears foePrimaryPlate y=219 (scale=${scale})`).toBeGreaterThan(219);
      expect(maxY, `fire front-row clears target-lock y=382 (scale=${scale})`).toBeLessThan(382);
    }
  });

  it('clamps drawWaterStrike ultArchH <= 40 and droplets cleanly even under multi-hit strikeTiltOffsetRad = +/-0.34, clearing [J]/[K], mini-plate, foePrimaryPlate, and target-lock', () => {
    for (const tilt of [0, -0.34, 0.34] as const) {
      for (const anchor of BATTLE_STAGE_SLOTS.foeBackSlots) {
        for (const scale of [1.05, 3.0]) {
          const rec = createGeometryRecorder();
          rec.ctx.save();
          rec.ctx.translate(anchor.x, anchor.y);
          drawWaterStrike(
            rec.ctx,
            { ...makeBaseEffect('water', anchor, true, scale), strikeTiltOffsetRad: tilt },
            0.2,
            1.0,
            1.0,
            optsNorm,
          );
          rec.ctx.restore();

          expect(rec.saveDepth()).toBe(0);
          expect(rec.nonFiniteCalls).toEqual([]);

          const minLocalDropletY = Math.min(...rec.arcs.map((a) => a.localY));
          expect(minLocalDropletY, `water droplet local cy at scale=${scale} tilt=${tilt}`).toBeGreaterThanOrEqual(-30);

          const { minY, maxY } = verticalBounds(rec);
          expect(minY, `water back-row clears [J]/[K] y=288 (scale=${scale}, tilt=${tilt})`).toBeGreaterThan(288);
          expect(maxY, `water back-row clears mini-plate y=384 (scale=${scale}, tilt=${tilt})`).toBeLessThan(384);
        }
      }
    }
  });

  it('clamps drawMetalStrike bladeLen <= 44 (back-row) / <= 68 (front-row) even under multi-hit strikeTiltOffsetRad = +/-0.34, clearing all HUD bands', () => {
    for (const tilt of [0, -0.34, 0.34] as const) {
      for (const anchor of [...BATTLE_STAGE_SLOTS.foeBackSlots, BATTLE_STAGE_SLOTS.allyBackSlots[1]]) {
        for (const scale of [1.05, 3.0]) {
          const rec = createGeometryRecorder();
          rec.ctx.save();
          rec.ctx.translate(anchor.x, anchor.y);
          drawMetalStrike(
            rec.ctx,
            { ...makeBaseEffect('metal', anchor, true, scale), strikeTiltOffsetRad: tilt },
            0.2,
            1.0,
            1.0,
            optsNorm,
          );
          rec.ctx.restore();

          expect(rec.saveDepth()).toBe(0);
          expect(rec.nonFiniteCalls).toEqual([]);
          expect(rec.beziers).toBe(0);
          expect(rec.quadratics).toBe(0);

          const maxRadial = Math.max(...rec.worldPts.map((p) => Math.hypot(p.x - anchor.x, p.y - anchor.y)));
          expect(maxRadial, `metal back-row bladeLen radial cap <= 44 (scale=${scale}, tilt=${tilt})`).toBeLessThanOrEqual(44.01);

          const { minY, maxY } = verticalBounds(rec);
          expect(Math.abs(minY - anchor.y)).toBeLessThanOrEqual(44.01);
          expect(Math.abs(maxY - anchor.y)).toBeLessThanOrEqual(44.01);
          if (anchor.x >= 900) {
            expect(minY, `metal back-row clears [J]/[K] y=288 (tilt=${tilt})`).toBeGreaterThan(288);
            expect(maxY, `metal back-row clears mini-plate y=384 (tilt=${tilt})`).toBeLessThan(384);
          } else {
            expect(maxY, `metal allyBack[1] clears [3] y=370 (tilt=${tilt})`).toBeLessThan(370);
          }
        }
      }

      // Front-row foeFront angled strike (allyBack[0] -> foeFront angle=+0.17) + tilt
      const fRec = createGeometryRecorder();
      fRec.ctx.save();
      fRec.ctx.translate(BATTLE_STAGE_SLOTS.foeFront.x, BATTLE_STAGE_SLOTS.foeFront.y);
      drawMetalStrike(
        fRec.ctx,
        {
          ...makeBaseEffect('metal', BATTLE_STAGE_SLOTS.foeFront, false, 3.0),
          angle: 0.17,
          strikeTiltOffsetRad: tilt,
        },
        0.2,
        1.0,
        1.0,
        optsNorm,
      );
      fRec.ctx.restore();
      const fBounds = verticalBounds(fRec);
      expect(fBounds.minY, `metal foeFront clears foePrimaryPlate y=219 (tilt=${tilt})`).toBeGreaterThan(219);
      expect(fBounds.maxY, `metal foeFront clears target-lock y=382 (tilt=${tilt})`).toBeLessThan(382);
    }
  });

  it('clamps drawUltimateSealRing sealR <= 44 (back-row) and <= 68 (front-row) across all 5 elements, clearing [J]/[K], mini-plate, foePrimaryPlate, and target-lock', () => {
    for (const element of ALL_ELEMENTS) {
      // Back-row: foeBackSlots & allyBackSlots[1]
      for (const anchor of [...BATTLE_STAGE_SLOTS.foeBackSlots, BATTLE_STAGE_SLOTS.allyBackSlots[1]]) {
        const rec = createGeometryRecorder();
        rec.ctx.save();
        rec.ctx.translate(anchor.x, anchor.y);
        drawUltimateSealRing(rec.ctx, makeBaseEffect(element, anchor, true, 3.0), 0.2, 1.0, 1.0, optsNorm);
        rec.ctx.restore();

        expect(rec.saveDepth()).toBe(0);
        const { minY, maxY } = verticalBounds(rec);
        const maxRadial = Math.max(
          ...rec.arcs.map((a) => a.worldRadius),
          ...rec.worldPts.map((p) => Math.hypot(p.x - anchor.x, p.y - anchor.y)),
        );
        expect(maxRadial, `${element} back-row sealR <= 44`).toBeLessThanOrEqual(44.01);
        if (anchor.x >= 900) {
          expect(minY, `${element} back-row seal clears [J]/[K] y=288`).toBeGreaterThan(288);
          expect(maxY, `${element} back-row seal clears mini-plate y=384`).toBeLessThan(384);
        } else {
          expect(maxY, `${element} allyBack[1] seal clears [3] y=370`).toBeLessThan(370);
        }
      }

      // Front-row: foeFront = (780, 312) — foePrimaryPlate y<=219, target-lock pill y>=382
      const frontAnchor = BATTLE_STAGE_SLOTS.foeFront;
      const frontRec = createGeometryRecorder();
      frontRec.ctx.save();
      frontRec.ctx.translate(frontAnchor.x, frontAnchor.y);
      drawUltimateSealRing(frontRec.ctx, makeBaseEffect(element, frontAnchor, false, 3.0), 0.2, 1.0, 1.0, optsNorm);
      frontRec.ctx.restore();

      expect(frontRec.saveDepth()).toBe(0);
      const { minY: fMinY, maxY: fMaxY } = verticalBounds(frontRec);
      const frontMaxRadial = Math.max(
        ...frontRec.arcs.map((a) => a.worldRadius),
        ...frontRec.worldPts.map((p) => Math.hypot(p.x - frontAnchor.x, p.y - frontAnchor.y)),
      );
      expect(frontMaxRadial, `${element} front-row sealR <= 68`).toBeLessThanOrEqual(68.01);
      expect(fMinY, `${element} front-row seal clears foePrimaryPlate y=219`).toBeGreaterThan(219);
      expect(fMaxY, `${element} front-row seal clears target-lock y=382`).toBeLessThan(382);
    }
  });
});

// =============================================================================
// [5c8-4][P1] Freeze Geometric Expansion Under reducedStimulus
// =============================================================================

describe('[5c8-4][P1] Freeze Geometric Expansion Under reducedStimulus (vfxElements.ts)', () => {
  const optsStim = getElementalDrawOptions(false, true);
  const optsNorm = getElementalDrawOptions(false, false);
  const strikeMap = {
    fire: drawFireStrike,
    water: drawWaterStrike,
    wood: drawWoodStrike,
    metal: drawMetalStrike,
    earth: drawEarthStrike,
  } as const;

  it('freezes geometry 100% identically between t=0.2 and t=0.7 under reducedStimulus across cast sigil, projectile, all 5 strikes, ultimate seal, and residue', () => {
    const anchor = BATTLE_STAGE_SLOTS.foeFront;
    const tEarly = 0.2;
    const tLate = 0.7;
    const eEarly = easeOutCubic(tEarly);
    const eLate = easeOutCubic(tLate);

    for (const element of ALL_ELEMENTS) {
      const base = makeBaseEffect(element, anchor, false, 1.0);

      // 1. drawCastSigil
      const sigilEarly = createGeometryRecorder();
      const sigilLate = createGeometryRecorder();
      drawCastSigil(sigilEarly.ctx, { ...base, ageMs: 250 * tEarly, durationMs: 250 }, optsStim);
      drawCastSigil(sigilLate.ctx, { ...base, ageMs: 250 * tLate, durationMs: 250 }, optsStim);
      expect(geometrySignature(sigilLate), `reducedStimulus drawCastSigil(${element}) must freeze geometry`).toBe(
        geometrySignature(sigilEarly),
      );
      // Full motion still animates
      const sigilNormEarly = createGeometryRecorder();
      const sigilNormLate = createGeometryRecorder();
      drawCastSigil(sigilNormEarly.ctx, { ...base, ageMs: 250 * tEarly, durationMs: 250 }, optsNorm);
      drawCastSigil(sigilNormLate.ctx, { ...base, ageMs: 250 * tLate, durationMs: 250 }, optsNorm);
      expect(geometrySignature(sigilNormLate), `normal drawCastSigil(${element}) must still animate`).not.toBe(
        geometrySignature(sigilNormEarly),
      );

      // 2. drawElementProjectile
      const projEarly = createGeometryRecorder();
      const projLate = createGeometryRecorder();
      drawElementProjectile(projEarly.ctx, { ...base, ageMs: 185 * tEarly, durationMs: 185 }, optsStim);
      drawElementProjectile(projLate.ctx, { ...base, ageMs: 185 * tLate, durationMs: 185 }, optsStim);
      expect(geometrySignature(projLate), `reducedStimulus drawElementProjectile(${element}) must freeze geometry`).toBe(
        geometrySignature(projEarly),
      );

      // 3. All 5 strike renderers (including passing raw varying e from BattleVfxDirector!)
      const strikeEarly = createGeometryRecorder();
      const strikeLate = createGeometryRecorder();
      strikeMap[element](strikeEarly.ctx, base, tEarly, eEarly, 0.9, optsStim);
      strikeMap[element](strikeLate.ctx, base, tLate, eLate, 0.45, optsStim);
      expect(geometrySignature(strikeLate), `reducedStimulus drawStrike(${element}) must freeze geometry`).toBe(
        geometrySignature(strikeEarly),
      );

      // 4. drawUltimateSealRing
      const sealEarly = createGeometryRecorder();
      const sealLate = createGeometryRecorder();
      drawUltimateSealRing(sealEarly.ctx, base, tEarly, eEarly, 0.9, optsStim);
      drawUltimateSealRing(sealLate.ctx, base, tLate, eLate, 0.45, optsStim);
      expect(geometrySignature(sealLate), `reducedStimulus drawUltimateSealRing(${element}) must freeze geometry`).toBe(
        geometrySignature(sealEarly),
      );

      // 5. drawElementResidue (t = 0.2 vs t = 0.7 of active residue duration past 55ms delay)
      const resDuration = 440;
      const activeDur = resDuration - 55;
      const resEarly = createGeometryRecorder();
      const resLate = createGeometryRecorder();
      drawElementResidue(resEarly.ctx, { ...base, ageMs: 55 + activeDur * tEarly, durationMs: resDuration }, optsStim);
      drawElementResidue(resLate.ctx, { ...base, ageMs: 55 + activeDur * tLate, durationMs: resDuration }, optsStim);
      expect(geometrySignature(resLate), `reducedStimulus drawElementResidue(${element}) must freeze geometry`).toBe(
        geometrySignature(resEarly),
      );
      // Alpha still fades smoothly over time under reducedStimulus
      const resAlphaEarly = Math.max(...resEarly.paints.map((p) => p.effectiveAlpha));
      const resAlphaLate = Math.max(...resLate.paints.map((p) => p.effectiveAlpha));
      expect(resAlphaLate, `${element} residue alpha still fades cleanly`).toBeLessThan(resAlphaEarly);
    }
  });

  it('freezes elemental cast_sigil, element_projectile, strike_arc, and element_residue geometry inside BattleVfxDirector under reducedStimulus', () => {
    for (const element of ALL_ELEMENTS) {
      const dir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
      dir.trigger(
        {
          id: `rs_dir_${element}`,
          kind: 'hit',
          sourceId: 'ally_1',
          targetId: 'foe_1',
          value: 24,
          effectiveness: 'disadvantage',
          label: '',
        },
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element,
          skillTier: 'light',
        },
      );
      // Strip particles and verify each pure vfxElements.ts phase stays geometrically static across frames
      const internals = dir as unknown as {
        stageEffects: Array<{ kind: string; ageMs: number; durationMs: number }>;
        particles: Array<{ active: boolean }>;
        activeParticleCount: number;
      };
      internals.activeParticleCount = 0;
      for (const p of internals.particles) p.active = false;

      const phaseKinds = ['cast_sigil', 'element_projectile', 'strike_arc', 'element_residue'] as const;
      const allEffects = [...internals.stageEffects];
      for (const kind of phaseKinds) {
        const eff = allEffects.find((e) => e.kind === kind) as
          | { kind: string; ageMs: number; durationMs: number; suppressCoreFlare?: boolean }
          | undefined;
        expect(eff, `${element} must spawn ${kind}`).toBeDefined();
        // Keep ivory tick above the 0.005 visibility cutoff at t=0.7 so identical path counts are compared
        eff!.suppressCoreFlare = false;
        internals.stageEffects = [eff!];

        const activeOffset = kind === 'element_residue' ? 55 : 0;
        const activeSpan = Math.max(1, eff!.durationMs - activeOffset);

        eff!.ageMs = activeOffset + activeSpan * 0.2;
        const recEarly = createGeometryRecorder();
        dir.draw(recEarly.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

        eff!.ageMs = activeOffset + activeSpan * 0.7;
        const recLate = createGeometryRecorder();
        dir.draw(recLate.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

        expect(
          recEarly.worldPts.length + recEarly.arcs.length + recEarly.recordedEllipses.length,
          `${element} ${kind} must emit geometry`,
        ).toBeGreaterThan(0);
        expect(
          geometrySignature(recLate),
          `BattleVfxDirector reducedStimulus ${kind}(${element}) must stay static between t=0.2 and t=0.7`,
        ).toBe(geometrySignature(recEarly));
      }
    }
  });
});

// =============================================================================
// [5c8-6][P2] <= 0.296 * gainScale Summed Peak Cap Across Shield & AoE Layers
// =============================================================================

describe('[5c8-6][P2] Summed Peak Cap <= 0.296 * gainScale Across Shield & AoE Micro-Layers (elementSfx.ts)', () => {
  it('enforces <= 0.296 * gainScale on worst-case ultimate + advantage + isCrit + shield + isAoe stacks across all 5 elements and gainScales', () => {
    const stackedOverlays: ReadonlyArray<Partial<ElementalCombatSfxParams>> = [
      { piercesShield: true },
      { shieldAbsorbed: true },
      { isAoe: true },
      { piercesShield: true, isAoe: true },
      { shieldAbsorbed: true, isAoe: true },
    ];

    for (const gainScale of [1.0, 0.65]) {
      const cap = 0.296 * gainScale + 1e-6;
      for (const element of ALL_ELEMENTS) {
        for (const overlay of stackedOverlays) {
          const params: ElementalCombatSfxParams = {
            element,
            tier: 'ultimate',
            relation: 'advantage',
            isCrit: true,
            ...overlay,
          };
          const { instantaneousPeak, nominalPeakSum } = measureDirectVoicePeaks(params, gainScale);
          expect(
            instantaneousPeak,
            `${element} gainScale=${gainScale} ${JSON.stringify(overlay)} instantaneousPeak`,
          ).toBeLessThanOrEqual(cap);
          expect(
            nominalPeakSum,
            `${element} gainScale=${gainScale} ${JSON.stringify(overlay)} nominalPeakSum`,
          ).toBeLessThanOrEqual(cap);
        }
      }
    }
  });

  it('keeps full NightcodexAudio matrix (all 5 elements x tiers x relations x crit x shield x isAoe) strictly <= 0.296 while preserving unstacked single hits', () => {
    for (const element of ALL_ELEMENTS) {
      const mockCtx = new MockAudioCtx();
      const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const sfxGain = mockCtx.getSfxGain();

      for (const tier of ALL_TIERS) {
        for (const relation of ALL_RELATIONS) {
          for (const isCrit of [false, true]) {
            for (const overlay of [
              {},
              { isAoe: true },
              { piercesShield: true, isAoe: true },
              { shieldAbsorbed: true, isAoe: true },
            ] as const) {
              mockCtx.currentTime += 0.6;
              const baseSrc = mockCtx.sources.length;
              const played = audio.playElementalCombatSfx({
                element,
                tier,
                relation,
                isCrit,
                ...overlay,
              });
              expect(played).toBe(true);

              const voiceSources = mockCtx.sources.slice(baseSrc);
              let peak = 0;
              let minStart = Number.POSITIVE_INFINITY;
              let maxEnd = 0;
              const branches: Array<{ start: number; end: number; gains: MockGain[] }> = [];
              const sampleTimes = new Set<number>();
              for (const s of voiceSources) {
                if (s.endTime <= s.startTime) continue;
                minStart = Math.min(minStart, s.startTime);
                maxEnd = Math.max(maxEnd, s.endTime);
                for (const gains of collectGainChains(s, sfxGain)) {
                  branches.push({ start: s.startTime, end: s.endTime, gains });
                  sampleTimes.add(s.startTime);
                  for (const g of gains) {
                    for (const ev of g.gain.events) {
                      if (ev.time >= s.startTime && ev.time <= s.endTime) {
                        sampleTimes.add(ev.time);
                      }
                    }
                  }
                }
              }
              for (let t = minStart; t <= maxEnd + 1e-9; t += 0.0005) {
                sampleTimes.add(t);
              }
              for (const t of sampleTimes) {
                let sum = 0;
                for (const br of branches) {
                  if (t < br.start || t > br.end) continue;
                  let prod = 1;
                  for (const g of br.gains) prod *= Math.max(0, g.gain.evaluateAt(t));
                  sum += prod;
                }
                if (sum > peak) peak = sum;
              }
              expect(
                peak,
                `${element}/${tier}/${relation}/crit=${isCrit}/${JSON.stringify(overlay)}`,
              ).toBeLessThanOrEqual(0.296 + 1e-6);
            }
          }
        }
      }
      audio.dispose();
    }
  });
});
