import { describe, expect, it } from 'vitest';
import { NightcodexAudio } from '../src/audio/synth';
import type { ElementId } from '../src/render/palette';
import { BATTLE_STAGE_SLOTS, VIEWPORT } from '../src/render/coords';
import { PALETTE } from '../src/render/palette';
import { BattleVfxDirector } from '../src/render/vfx';
import type { BattleEventKind, BattleEventView } from '../src/ui/viewModel';

interface RecordedArc {
  readonly worldX: number;
  readonly worldY: number;
  readonly worldRadius: number;
  readonly worldRadiusY?: number;
  readonly startAngle: number;
  readonly endAngle: number;
}

interface RecordedSeg {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

interface PaintOp {
  readonly op: 'fill' | 'stroke' | 'fillRect' | 'strokeRect';
  readonly style: string;
  readonly globalAlpha: number;
  readonly effectiveAlpha: number;
  readonly arcs: readonly RecordedArc[];
  readonly segs: readonly RecordedSeg[];
}

interface Recorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly paints: PaintOp[];
  readonly fills: PaintOp[];
  readonly strokes: PaintOp[];
  readonly nonFiniteCalls: string[];
  readonly saveDepth: () => number;
}

function parseColorAlpha(style: string): number {
  const m = style.match(/rgba\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*,\s*([\d.]+)\s*\)/i);
  return m?.[1] !== undefined ? Number(m[1]) : 1;
}

function isWarmIvory(style: string): boolean {
  const s = style.trim().toLowerCase().replace(/\s+/g, '');
  if (s === '#fff6df') return true;
  const rgb = s.match(/^rgba?\((\d+),(\d+),(\d+)/);
  if (rgb?.[1] !== undefined && rgb[2] !== undefined && rgb[3] !== undefined) {
    return Number(rgb[1]) === 255 && Number(rgb[2]) === 246 && Number(rgb[3]) === 223;
  }
  return false;
}

function createCanvasRecorder(): Recorder {
  let fillStyle: string = PALETTE.inkDeep;
  let strokeStyle: string = PALETTE.inkDeep;
  let globalAlpha = 1;
  let lineWidth = 1;
  let mat = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  const stack: Array<{
    fillStyle: string;
    strokeStyle: string;
    globalAlpha: number;
    lineWidth: number;
    mat: typeof mat;
  }> = [];
  let depth = 0;
  let curX = 0;
  let curY = 0;
  let hasCur = false;
  let segs: RecordedSeg[] = [];
  let arcs: RecordedArc[] = [];
  const paints: PaintOp[] = [];
  const fills: PaintOp[] = [];
  const strokes: PaintOp[] = [];
  const nonFiniteCalls: string[] = [];

  const pt = (x: number, y: number) => ({
    x: mat.a * x + mat.c * y + mat.e,
    y: mat.b * x + mat.d * y + mat.f,
  });
  const check = (name: string, vals: readonly number[]) => {
    for (let i = 0; i < vals.length; i += 1) {
      if (!Number.isFinite(vals[i])) nonFiniteCalls.push(`${name}[${i}]=${String(vals[i])}`);
    }
  };
  const pushOp = (op: PaintOp['op'], style: string) => {
    const rec: PaintOp = {
      op,
      style,
      globalAlpha,
      effectiveAlpha: globalAlpha * parseColorAlpha(style),
      arcs: arcs.slice(),
      segs: segs.slice(),
    };
    paints.push(rec);
    if (op === 'fill' || op === 'fillRect') fills.push(rec);
    else strokes.push(rec);
  };

  const ctx = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: string) {
      fillStyle = String(v);
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: string) {
      strokeStyle = String(v);
    },
    get globalAlpha() {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      check('globalAlpha', [v]);
      globalAlpha = v;
    },
    get lineWidth() {
      return lineWidth;
    },
    set lineWidth(v: number) {
      check('lineWidth', [v]);
      lineWidth = v;
    },
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    shadowBlur: 0,
    font: '12px sans-serif',
    textAlign: 'center',
    textBaseline: 'middle',
    save() {
      depth += 1;
      stack.push({ fillStyle, strokeStyle, globalAlpha, lineWidth, mat: { ...mat } });
    },
    restore() {
      depth -= 1;
      const top = stack.pop();
      if (top) {
        fillStyle = top.fillStyle;
        strokeStyle = top.strokeStyle;
        globalAlpha = top.globalAlpha;
        lineWidth = top.lineWidth;
        mat = top.mat;
      }
    },
    translate(x: number, y: number) {
      check('translate', [x, y]);
      mat = {
        ...mat,
        e: mat.a * x + mat.c * y + mat.e,
        f: mat.b * x + mat.d * y + mat.f,
      };
    },
    rotate(rad: number) {
      check('rotate', [rad]);
      const c = Math.cos(rad);
      const s = Math.sin(rad);
      mat = {
        a: mat.a * c + mat.c * s,
        b: mat.b * c + mat.d * s,
        c: mat.c * c - mat.a * s,
        d: mat.d * c - mat.b * s,
        e: mat.e,
        f: mat.f,
      };
    },
    scale(sx: number, sy: number) {
      check('scale', [sx, sy]);
      mat = {
        ...mat,
        a: mat.a * sx,
        b: mat.b * sx,
        c: mat.c * sy,
        d: mat.d * sy,
      };
    },
    beginPath() {
      segs = [];
      arcs = [];
      hasCur = false;
    },
    closePath() {},
    moveTo(x: number, y: number) {
      check('moveTo', [x, y]);
      const p = pt(x, y);
      curX = p.x;
      curY = p.y;
      hasCur = true;
    },
    lineTo(x: number, y: number) {
      check('lineTo', [x, y]);
      const p = pt(x, y);
      if (hasCur) segs.push({ x0: curX, y0: curY, x1: p.x, y1: p.y });
      curX = p.x;
      curY = p.y;
      hasCur = true;
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number) {
      check('quadraticCurveTo', [cpx, cpy, x, y]);
      const p = pt(x, y);
      if (hasCur) segs.push({ x0: curX, y0: curY, x1: p.x, y1: p.y });
      curX = p.x;
      curY = p.y;
      hasCur = true;
    },
    arc(x: number, y: number, r: number, sa: number, ea: number) {
      check('arc', [x, y, r, sa, ea]);
      const p = pt(x, y);
      const sx = Math.hypot(mat.a, mat.b);
      const sy = Math.hypot(mat.c, mat.d);
      arcs.push({ worldX: p.x, worldY: p.y, worldRadius: r * (sx + sy) * 0.5, startAngle: sa, endAngle: ea });
    },
    ellipse(x: number, y: number, rx: number, ry: number) {
      check('ellipse', [x, y, rx, ry]);
      const p = pt(x, y);
      const sx = Math.hypot(mat.a, mat.b);
      const sy = Math.hypot(mat.c, mat.d);
      arcs.push({
        worldX: p.x,
        worldY: p.y,
        worldRadius: rx * sx,
        worldRadiusY: ry * sy,
        startAngle: 0,
        endAngle: Math.PI * 2,
      });
    },
    stroke() {
      pushOp('stroke', strokeStyle);
    },
    fill() {
      pushOp('fill', fillStyle);
    },
    fillRect(x: number, y: number, w: number, h: number) {
      check('fillRect', [x, y, w, h]);
      pushOp('fillRect', fillStyle);
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      check('strokeRect', [x, y, w, h]);
      pushOp('strokeRect', strokeStyle);
    },
    setLineDash() {},
    fillText() {},
    strokeText() {},
    measureText(txt: string) {
      return { width: txt.length * 10 };
    },
    createLinearGradient() {
      return { addColorStop() {} };
    },
    createRadialGradient() {
      return { addColorStop() {} };
    },
  } as unknown as CanvasRenderingContext2D;

  return { ctx, paints, fills, strokes, nonFiniteCalls, saveDepth: () => depth };
}

function makeEvent(
  overrides: Partial<BattleEventView> & { readonly id: string; readonly kind: BattleEventKind },
): BattleEventView {
  return {
    id: overrides.id,
    kind: overrides.kind,
    sourceId: overrides.sourceId !== undefined ? overrides.sourceId : 'ally_1',
    targetId: overrides.targetId !== undefined ? overrides.targetId : 'foe_1',
    value: overrides.value !== undefined ? overrides.value : 32,
    effectiveness: overrides.effectiveness !== undefined ? overrides.effectiveness : 'neutral',
    label: overrides.label !== undefined ? overrides.label : '',
  };
}

function collectYBounds(rec: Recorder): { minY: number; maxY: number } {
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const op of rec.paints) {
    for (const a of op.arcs) {
      const rY = a.worldRadiusY ?? a.worldRadius;
      if (a.worldY - rY < minY) minY = a.worldY - rY;
      if (a.worldY + rY > maxY) maxY = a.worldY + rY;
    }
    for (const s of op.segs) {
      const lo = Math.min(s.y0, s.y1);
      const hi = Math.max(s.y0, s.y1);
      if (lo < minY) minY = lo;
      if (hi > maxY) maxY = hi;
    }
  }
  return { minY, maxY };
}

interface StageEffectMutable {
  kind: string;
  ageMs: number;
  durationMs: number;
  x: number;
  y: number;
  scale: number;
  isBackRow?: boolean;
  suppressCoreFlare?: boolean;
}

interface VfxInternals {
  stageEffects: StageEffectMutable[];
  pendingExternalFlashClocksMs: number[];
}

function createAudioMock(sampleRate = 44100) {
  let fakeTime = 1.0;
  const filterFreqWrites: number[] = [];
  const gainPeaks: number[] = [];
  const oscStarts: number[] = [];
  const makeParam = (init: number, onWrite?: (v: number) => void) => {
    let cur = init;
    return {
      get value() {
        return cur;
      },
      set value(v: number) {
        if (!Number.isFinite(v)) throw new TypeError(`Non-finite param value: ${String(v)}`);
        cur = v;
        onWrite?.(v);
      },
      setValueAtTime(v: number) {
        if (!Number.isFinite(v)) throw new TypeError(`Non-finite setValueAtTime: ${String(v)}`);
        cur = v;
        onWrite?.(v);
      },
      linearRampToValueAtTime(v: number) {
        if (!Number.isFinite(v)) throw new TypeError(`Non-finite linearRamp: ${String(v)}`);
        cur = v;
        onWrite?.(v);
      },
      exponentialRampToValueAtTime(v: number) {
        if (!Number.isFinite(v) || v <= 0) throw new TypeError(`Invalid expRamp: ${String(v)}`);
        cur = v;
        onWrite?.(v);
      },
      cancelScheduledValues() {},
      cancelAndHoldAtTime() {},
    };
  };

  const ctx = {
    state: 'running',
    get currentTime() {
      return fakeTime;
    },
    sampleRate,
    destination: {},
    resume: () => Promise.resolve(),
    createGain: () => ({
      gain: makeParam(1, (v) => {
        if (v > 0.0002) gainPeaks.push(v);
      }),
      connect() {},
      disconnect() {},
    }),
    createBiquadFilter: () => ({
      type: 'lowpass',
      frequency: makeParam(1000, (v) => filterFreqWrites.push(v)),
      Q: makeParam(1),
      connect() {},
      disconnect() {},
    }),
    createOscillator: () => ({
      type: 'sine',
      frequency: makeParam(440),
      detune: makeParam(0),
      connect() {},
      disconnect() {},
      start(t = 0) {
        oscStarts.push(t);
      },
      stop() {},
    }),
    createBuffer: (_c: number, len: number) => ({
      getChannelData: () => new Float32Array(len),
    }),
    createBufferSource: () => ({
      buffer: null,
      loop: false,
      connect() {},
      disconnect() {},
      start() {},
      stop() {},
    }),
    createDynamicsCompressor: () => ({
      threshold: makeParam(-12),
      knee: makeParam(12),
      ratio: makeParam(4),
      attack: makeParam(0.003),
      release: makeParam(0.15),
      connect() {},
      disconnect() {},
    }),
  } as unknown as AudioContext;

  return {
    ctx,
    filterFreqWrites,
    gainPeaks,
    oscStarts,
    advance(sec: number) {
      fakeTime += sec;
    },
  };
}

describe('R15 5-Category Audit 5c806948 Fixes (vfx.ts + synth.ts)', () => {
  it('[5c8-1][P1] keeps drawCritImpactOverlay, drawFrostRing, and drawDefeatRing within back-row ([J]/[K] >288, mini-plate <384) and front-row (foePrimaryPlate >219, target-lock <382) clearances', () => {
    // 1. drawFrostRing on foeBack & foeFront at giant scale=2.0
    for (const cfg of [
      { label: 'foeBack', pos: BATTLE_STAGE_SLOTS.foeBackSlots[0], minY: 288, maxY: 384 },
      { label: 'foeFront', pos: BATTLE_STAGE_SLOTS.foeFront, minY: 219, maxY: 382 },
    ] as const) {
      const dir = new BattleVfxDirector({ maxParticles: 0 });
      dir.trigger(makeEvent({ id: `f_${cfg.label}`, kind: 'shield_break', value: null }), {
        targetPos: cfg.pos,
      });
      const internals = dir as unknown as VfxInternals;
      internals.stageEffects = internals.stageEffects.filter((e) => e.kind === 'frost_ring');
      expect(internals.stageEffects.length).toBe(1);
      internals.stageEffects[0]!.ageMs = internals.stageEffects[0]!.durationMs * 0.85;
      internals.stageEffects[0]!.scale = 2.0;
      const rec = createCanvasRecorder();
      dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      const bounds = collectYBounds(rec);
      expect(bounds.minY, `frost_ring ${cfg.label} top > ${cfg.minY}`).toBeGreaterThan(cfg.minY);
      expect(bounds.maxY, `frost_ring ${cfg.label} bottom < ${cfg.maxY}`).toBeLessThan(cfg.maxY);
    }

    // 2. drawCritImpactOverlay (untyped crit isolates overlay + slash cleanly) on foeBack & foeFront
    for (const cfg of [
      { label: 'foeBack', pos: BATTLE_STAGE_SLOTS.foeBackSlots[0], minY: 288, maxY: 384 },
      { label: 'foeFront', pos: BATTLE_STAGE_SLOTS.foeFront, minY: 219, maxY: 382 },
    ] as const) {
      const dir = new BattleVfxDirector({ maxParticles: 0 });
      dir.trigger(
        makeEvent({ id: `c_${cfg.label}`, kind: 'crit', value: 55, effectiveness: 'advantage' }),
        { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: cfg.pos },
      );
      const internals = dir as unknown as VfxInternals;
      internals.stageEffects = internals.stageEffects.filter((e) => e.kind === 'strike_arc');
      expect(internals.stageEffects.length).toBe(1);
      internals.stageEffects[0]!.ageMs = internals.stageEffects[0]!.durationMs * 0.85;
      const rec = createCanvasRecorder();
      dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      const bounds = collectYBounds(rec);
      expect(bounds.minY, `crit overlay ${cfg.label} top > ${cfg.minY}`).toBeGreaterThan(cfg.minY);
      expect(bounds.maxY, `crit overlay ${cfg.label} bottom < ${cfg.maxY}`).toBeLessThan(cfg.maxY);
    }

    // 3. drawDefeatRing on foeBack, foeBackBoss, allyBack[1], & foeFrontBoss clears top AND bottom HUD bands
    for (const cfg of [
      { label: 'foeBack', pos: BATTLE_STAGE_SLOTS.foeBackSlots[0], isBoss: false, minY: 288, maxY: 384 },
      { label: 'foeBackBoss', pos: BATTLE_STAGE_SLOTS.foeBackSlots[0], isBoss: true, minY: 288, maxY: 384 },
      { label: 'allyBack1', pos: BATTLE_STAGE_SLOTS.allyBackSlots[1], isBoss: true, minY: 270, maxY: 370 },
      { label: 'foeFrontBoss', pos: BATTLE_STAGE_SLOTS.foeFront, isBoss: true, minY: 219, maxY: 382 },
    ] as const) {
      const dir = new BattleVfxDirector({ maxParticles: 0 });
      dir.triggerUnitDefeat('foe_1', cfg.pos, 0, { isBoss: cfg.isBoss });
      const internals = dir as unknown as VfxInternals;
      internals.stageEffects = internals.stageEffects.filter((e) => e.kind === 'defeat_ring');
      expect(internals.stageEffects.length).toBe(1);
      internals.stageEffects[0]!.ageMs = internals.stageEffects[0]!.durationMs * 0.85;
      const rec = createCanvasRecorder();
      dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      expect(rec.paints.length, `defeat_ring ${cfg.label} must emit paints`).toBeGreaterThan(0);
      const bounds = collectYBounds(rec);
      expect(Number.isFinite(bounds.minY) && Number.isFinite(bounds.maxY)).toBe(true);
      expect(bounds.minY, `defeat_ring ${cfg.label} top > ${cfg.minY}`).toBeGreaterThan(cfg.minY);
      expect(bounds.maxY, `defeat_ring ${cfg.label} bottom < ${cfg.maxY}`).toBeLessThan(cfg.maxY);
    }
  });

  it('[5c8-2][P1] honors suppressCoreFlare in drawLevelUp and drawBindSuccess and includes both kinds in recordExternalFlash', () => {
    // 1. level_up & bind_success toggled reducedMotion false -> true -> false must emit 0 #FFF6DF strokes
    const dir = new BattleVfxDirector({ maxParticles: 0 });
    dir.triggerLevelUp(4, BATTLE_STAGE_SLOTS.allyFront);
    dir.trigger(makeEvent({ id: 'bs_1', kind: 'bind_success', value: null }), {
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
    });
    dir.setReducedMotion(true);
    dir.setReducedMotion(false);

    const internals = dir as unknown as VfxInternals;
    const targetEffects = internals.stageEffects.filter(
      (e) => e.kind === 'level_up' || e.kind === 'bind_success',
    );
    expect(targetEffects.length).toBe(2);
    for (const fx of targetEffects) {
      expect(fx.suppressCoreFlare).toBe(true);
      fx.ageMs = fx.durationMs * 0.35;
    }

    const rec = createCanvasRecorder();
    dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    expect(rec.paints.length).toBeGreaterThan(0);
    const ivoryPaints = rec.paints.filter((p) => isWarmIvory(p.style));
    expect(ivoryPaints, 'suppressed level_up & bind_success must emit 0 #FFF6DF paints').toEqual([]);

    // 2. recordExternalFlash suppresses delayed level_up & bind_success inside refractory window
    const extDir = new BattleVfxDirector({ maxParticles: 0 });
    extDir.triggerLevelUp(4, BATTLE_STAGE_SLOTS.allyFront, undefined, 120);
    extDir.trigger(makeEvent({ id: 'bs_2', kind: 'bind_success', value: null }), {
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      delayMs: 120,
    });
    extDir.recordExternalFlash(0);
    const extInternals = extDir as unknown as VfxInternals;
    for (const fx of extInternals.stageEffects) {
      if (fx.kind === 'level_up' || fx.kind === 'bind_success') {
        expect(fx.suppressCoreFlare, `recordExternalFlash must stamp suppressCoreFlare on ${fx.kind}`).toBe(true);
      }
    }
  });

  it('[5c8-3][P1] clears pendingExternalFlashClocksMs in setReducedStimulus(true) so cancelled delayed Boss Unleash flashes never poison <3Hz clock', () => {
    const dir = new BattleVfxDirector({ maxParticles: 0 });
    dir.recordExternalFlash(400);
    const internals = dir as unknown as VfxInternals;
    expect(internals.pendingExternalFlashClocksMs.length).toBe(1);

    dir.setReducedStimulus(true);
    expect(internals.pendingExternalFlashClocksMs.length).toBe(0);

    // Toggle back to false at t=200ms and advance past t=400ms: must NOT suppress a fresh flash at t=450ms
    dir.setReducedStimulus(false);
    dir.update(0.45);
    dir.trigger(makeEvent({ id: 'post_cancel_crit', kind: 'crit', value: 42 }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'fire',
    });
    expect(
      internals.stageEffects.some((e) => e.kind === 'impact_flash'),
      'cancelled external flash must not falsely block subsequent full-mode flash at t=450ms',
    ).toBe(true);
  });

  it('[5c8-4][P1] freezes drawStrikeArc and drawCritImpactOverlay expansion geometry statically under reducedStimulus (without reducedMotion)', () => {
    const dir = new BattleVfxDirector({
      reducedMotion: false,
      reducedStimulus: true,
      maxParticles: 0,
    });
    dir.trigger(makeEvent({ id: 'rs_crit', kind: 'crit', value: 45 }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
    });
    const internals = dir as unknown as VfxInternals;
    internals.stageEffects = internals.stageEffects.filter((e) => e.kind === 'strike_arc');
    expect(internals.stageEffects.length).toBe(1);
    const eff = internals.stageEffects[0]!;

    eff.ageMs = eff.durationMs * 0.15;
    const early = createCanvasRecorder();
    dir.draw(early.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

    eff.ageMs = eff.durationMs * 0.45;
    const late = createCanvasRecorder();
    dir.draw(late.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

    const sig = (r: Recorder) =>
      r.strokes
        .flatMap((s) => [
          ...s.arcs.map((a) => `A:${a.worldRadius.toFixed(2)}:${(a.endAngle - a.startAngle).toFixed(2)}`),
          ...s.segs.map((g) => `S:${g.x0.toFixed(1)},${g.y0.toFixed(1)}->${g.x1.toFixed(1)},${g.y1.toFixed(1)}`),
        ])
        .join('|');

    expect(sig(early).length).toBeGreaterThan(0);
    expect(sig(late), 'reducedStimulus strike_arc + crit overlay geometry must stay statically frozen').toBe(
      sig(early),
    );
  });

  it('[5c8-5][P1] protects card-flip with anti-stack micro-stagger, gain attenuation, and 3-voice window cap without throttling back-to-back flips', () => {
    const mock = createAudioMock(44100);
    const audio = new NightcodexAudio({ createContext: () => mock.ctx });
    audio.unlock();

    const results: boolean[] = [];
    for (let i = 0; i < 5; i += 1) {
      results.push(audio.playCue('card-flip'));
    }
    // Back-to-back calls 1..3 succeed (micro-staggered), 4th & 5th capped inside 160ms window
    expect(results).toEqual([true, true, true, false, false]);
    // 3 voices x 2 oscillators = 6 starts, strictly staggered on distinct timestamps
    expect(mock.oscStarts.length).toBe(6);
    expect(mock.oscStarts[2]!).toBeGreaterThan(mock.oscStarts[0]! + 0.03);
    expect(mock.oscStarts[4]!).toBeGreaterThan(mock.oscStarts[2]! + 0.03);
    audio.dispose();
  });

  it('[5c8-7][P2] clamps high filter cutoffs below Nyquist (0.45 * sampleRate) on 8kHz/16kHz Bluetooth HFP AudioContexts', () => {
    for (const sr of [8000, 16000] as const) {
      const mock = createAudioMock(sr);
      const audio = new NightcodexAudio({ createContext: () => mock.ctx });
      audio.unlock();

      mock.filterFreqWrites.length = 0;
      expect(audio.playCue('shield-break', { element: 'metal' })).toBe(true);
      mock.advance(1.0);
      expect(audio.playCue('unit-swap', { element: 'metal' })).toBe(true);
      mock.advance(1.0);
      expect(audio.playCue('unlock-chime')).toBe(true);

      const nyqCap = sr * 0.45;
      expect(mock.filterFreqWrites.length).toBeGreaterThan(0);
      for (const hz of mock.filterFreqWrites) {
        expect(hz, `sampleRate=${sr}: filter frequency ${hz} must stay <= ${nyqCap}`).toBeLessThanOrEqual(
          nyqCap + 1e-6,
        );
      }
      audio.dispose();
    }
  });

  it('[5c8-8][P2] applies reducedStimulus (isCalm) gain softening to footstep and ui-click cues', () => {
    for (const cue of ['footstep', 'ui-click'] as const) {
      const fullMock = createAudioMock(44100);
      const fullAudio = new NightcodexAudio({
        createContext: () => fullMock.ctx,
        reducedStimulus: false,
      });
      fullAudio.unlock();
      fullMock.gainPeaks.length = 0;
      expect(fullAudio.playCue(cue, cue === 'ui-click' ? { variant: 'confirm' } : undefined)).toBe(true);
      const fullMax = Math.max(0, ...fullMock.gainPeaks);
      fullAudio.dispose();

      const calmMock = createAudioMock(44100);
      const calmAudio = new NightcodexAudio({
        createContext: () => calmMock.ctx,
        reducedStimulus: true,
      });
      calmAudio.unlock();
      calmMock.gainPeaks.length = 0;
      expect(calmAudio.playCue(cue, cue === 'ui-click' ? { variant: 'confirm' } : undefined)).toBe(true);
      const calmMax = Math.max(0, ...calmMock.gainPeaks);
      calmAudio.dispose();

      expect(fullMax).toBeGreaterThan(0);
      expect(
        calmMax / fullMax,
        `${cue} calm/full peak ratio (${calmMax.toFixed(4)}/${fullMax.toFixed(4)}) must be <= 0.80`,
      ).toBeLessThanOrEqual(0.8);
    }
  });

  it('[R57-3][P2] normalizes malformed element strings to "none" in planCueAntiStack so hit-heavy cannot bypass its 3-voice single-element cap', () => {
    const mock = createAudioMock(44100);
    const audio = new NightcodexAudio({ createContext: () => mock.ctx });
    audio.unlock();

    const badElements = [
      '__proto__',
      'constructor',
      'toString',
      'invalid_a',
      'invalid_b',
    ] as unknown as ElementId[];
    const results: boolean[] = [];
    for (const badEl of badElements) {
      results.push(audio.playCue('hit-heavy', { element: badEl }));
    }
    // All 5 malformed strings share normalized elementKey='none' -> capped strictly at 3 voices (not 5!)
    expect(results).toEqual([true, true, true, false, false]);
    audio.dispose();
  });
});
