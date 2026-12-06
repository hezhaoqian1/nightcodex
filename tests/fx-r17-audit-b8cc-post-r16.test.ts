import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = {
        exists: () => false,
        remove: () => {},
        createCanvas: () => null,
      };
      public readonly add = { image: () => null };
      public readonly input = {
        on: () => {},
        off: () => {},
        keyboard: { on: () => {}, off: () => {} },
      };
      public readonly events = {
        off: () => {},
        once: () => {},
      };
      public readonly game = { canvas: null };
      constructor(_cfg?: unknown) {}
    },
    Scenes: {
      Events: {
        SHUTDOWN: 'shutdown',
        DESTROY: 'destroy',
      },
    },
  },
}));

import {
  buildElementalCombatVoice,
  type ElementalCombatSfxParams,
} from '../src/audio/elementSfx';
import { NightcodexAudio } from '../src/audio/synth';
import { CONTENT_PACK } from '../src/data/content-pack';
import { BATTLE_STAGE_SLOTS, VIEWPORT } from '../src/render/coords';
import { PALETTE, type ElementId } from '../src/render/palette';
import { BattleVfxDirector } from '../src/render/vfx';
import {
  drawAoeSweepEffect,
  drawEarthStrike,
  drawElementResidue,
  drawWoodStrike,
  type ElementalDrawOptions,
  type ElementalEffectView,
} from '../src/render/vfxElements';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { createRun, type Input, type RunState, type SimEvent } from '../src/sim/index';
import type { BattleEventView, BattleView, UiViewModel, UnitView } from '../src/ui/viewModel';

interface RecordedArc {
  readonly x: number;
  readonly y: number;
  readonly r: number;
  readonly strokeStyle: string;
}

interface RecordedStroke {
  readonly strokeStyle: string;
  readonly lineWidth: number;
  readonly points: ReadonlyArray<{ readonly x: number; readonly y: number }>;
  readonly arcs: readonly RecordedArc[];
}

function createBoundsRecorder() {
  const strokes: RecordedStroke[] = [];
  let tx = 0;
  let ty = 0;
  let rot = 0;
  const stack: Array<{ tx: number; ty: number; rot: number }> = [];
  let curPoints: Array<{ x: number; y: number }> = [];
  let curArcs: RecordedArc[] = [];
  let strokeStyle = '';
  let fillStyle = '';

  const toWorld = (lx: number, ly: number): { x: number; y: number } => {
    const c = Math.cos(rot);
    const s = Math.sin(rot);
    return {
      x: tx + lx * c - ly * s,
      y: ty + lx * s + ly * c,
    };
  };

  const ctx = {
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    globalAlpha: 1,
    font: '14px sans-serif',
    textAlign: 'center',
    textBaseline: 'middle',
    get strokeStyle(): string {
      return strokeStyle;
    },
    set strokeStyle(v: string) {
      strokeStyle = v;
    },
    get fillStyle(): string {
      return fillStyle;
    },
    set fillStyle(v: string) {
      fillStyle = v;
    },
    save(): void {
      stack.push({ tx, ty, rot });
    },
    restore(): void {
      const top = stack.pop();
      if (top !== undefined) {
        tx = top.tx;
        ty = top.ty;
        rot = top.rot;
      }
    },
    translate(dx: number, dy: number): void {
      const p = toWorld(dx, dy);
      tx = p.x;
      ty = p.y;
    },
    rotate(rad: number): void {
      rot += rad;
    },
    scale(): void {
      // no-op for unit-scale recording
    },
    beginPath(): void {
      curPoints = [];
      curArcs = [];
    },
    closePath(): void {},
    moveTo(x: number, y: number): void {
      curPoints.push(toWorld(x, y));
    },
    lineTo(x: number, y: number): void {
      curPoints.push(toWorld(x, y));
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      curPoints.push(toWorld(cpx, cpy), toWorld(x, y));
    },
    bezierCurveTo(
      cp1x: number,
      cp1y: number,
      cp2x: number,
      cp2y: number,
      x: number,
      y: number,
    ): void {
      curPoints.push(toWorld(cp1x, cp1y), toWorld(cp2x, cp2y), toWorld(x, y));
    },
    arc(x: number, y: number, r: number): void {
      const c = toWorld(x, y);
      curArcs.push({ x: c.x, y: c.y, r, strokeStyle });
      curPoints.push(
        { x: c.x - r, y: c.y },
        { x: c.x + r, y: c.y },
        { x: c.x, y: c.y - r },
        { x: c.x, y: c.y + r },
      );
    },
    ellipse(x: number, y: number, rx: number, ry: number): void {
      const c = toWorld(x, y);
      curPoints.push(
        { x: c.x - rx, y: c.y },
        { x: c.x + rx, y: c.y },
        { x: c.x, y: c.y - ry },
        { x: c.x, y: c.y + ry },
      );
    },
    stroke(): void {
      strokes.push({
        strokeStyle,
        lineWidth: ctx.lineWidth,
        points: curPoints.slice(),
        arcs: curArcs.slice(),
      });
    },
    fill(): void {},
    fillText(): void {},
    strokeText(): void {},
    measureText(text: string): { width: number } {
      return { width: text.length * 10 };
    },
    setLineDash(): void {},
    clearRect(): void {},
    fillRect(): void {},
    strokeRect(): void {},
    rect(): void {},
    roundRect(): void {},
    clip(): void {},
    setTransform(): void {},
    resetTransform(): void {},
    drawImage(): void {},
    createLinearGradient: () => ({ addColorStop: () => {} }),
    createRadialGradient: () => ({ addColorStop: () => {} }),
  } as unknown as CanvasRenderingContext2D;

  return { ctx, strokes };
}

function makeBattleEvent(overrides: Partial<BattleEventView>): BattleEventView {
  return {
    id: overrides.id ?? 'ev_b8cc_1',
    kind: overrides.kind ?? 'hit',
    sourceId: overrides.sourceId !== undefined ? overrides.sourceId : 'ally_1',
    targetId: overrides.targetId !== undefined ? overrides.targetId : 'foe_1',
    value: overrides.value ?? 18,
    effectiveness: overrides.effectiveness ?? 'neutral',
    label: overrides.label ?? '',
  };
}

interface MockScheduledParam {
  value: number;
  readonly events: Array<{ readonly kind: string; readonly value: number; readonly time: number }>;
  setValueAtTime(v: number, t: number): void;
  linearRampToValueAtTime(v: number, t: number): void;
  exponentialRampToValueAtTime(v: number, t: number): void;
  cancelScheduledValues(t: number): void;
  cancelAndHoldAtTime(t: number): void;
}

function createMockParam(initial: number): MockScheduledParam {
  let current = initial;
  const events: Array<{ readonly kind: string; readonly value: number; readonly time: number }> = [];
  const assertFinite = (v: number): void => {
    if (!Number.isFinite(v)) {
      throw new TypeError(`Non-finite AudioParam float: ${String(v)}`);
    }
  };
  return {
    get value(): number {
      return current;
    },
    set value(v: number) {
      assertFinite(v);
      current = v;
    },
    events,
    setValueAtTime(v: number, t: number): void {
      assertFinite(v);
      assertFinite(t);
      current = v;
      events.push({ kind: 'set', value: v, time: t });
    },
    linearRampToValueAtTime(v: number, t: number): void {
      assertFinite(v);
      assertFinite(t);
      current = v;
      events.push({ kind: 'linear', value: v, time: t });
    },
    exponentialRampToValueAtTime(v: number, t: number): void {
      assertFinite(v);
      assertFinite(t);
      if (v <= 0) {
        throw new RangeError(`Non-positive exp ramp target: ${String(v)}`);
      }
      current = v;
      events.push({ kind: 'exp', value: v, time: t });
    },
    cancelScheduledValues(t: number): void {
      assertFinite(t);
    },
    cancelAndHoldAtTime(t: number): void {
      assertFinite(t);
    },
  };
}

function createMockAudioCtx(initialTimeSec = 2.0, sampleRate = 48000) {
  let now = initialTimeSec;
  const oscillators: Array<{
    type: OscillatorType;
    frequency: MockScheduledParam;
    starts: number[];
    stops: number[];
  }> = [];
  const gains: Array<{ gain: MockScheduledParam }> = [];
  const filters: Array<{ type: BiquadFilterType; frequency: MockScheduledParam; Q: MockScheduledParam }> = [];

  const createGainNode = () => {
    const gain = createMockParam(1);
    const node = {
      gain,
      connect(): void {},
      disconnect(): void {},
    };
    gains.push(node);
    return node as unknown as GainNode;
  };

  const ctx = {
    state: 'running' as AudioContextState,
    sampleRate,
    get currentTime(): number {
      return now;
    },
    destination: {} as AudioDestinationNode,
    resume: vi.fn(() => Promise.resolve()),
    close: vi.fn(() => Promise.resolve()),
    createGain: createGainNode,
    createOscillator(): OscillatorNode {
      const freq = createMockParam(440);
      const starts: number[] = [];
      const stops: number[] = [];
      const osc = {
        type: 'sine' as OscillatorType,
        frequency: freq,
        starts,
        stops,
        onended: null as (() => void) | null,
        connect(): void {},
        disconnect(): void {},
        start(when = 0): void {
          starts.push(when);
        },
        stop(when = 0): void {
          stops.push(when);
        },
      };
      oscillators.push(osc);
      return osc as unknown as OscillatorNode;
    },
    createBiquadFilter(): BiquadFilterNode {
      const filter = {
        type: 'lowpass' as BiquadFilterType,
        frequency: createMockParam(1000),
        Q: createMockParam(1),
        connect(): void {},
        disconnect(): void {},
      };
      filters.push(filter);
      return filter as unknown as BiquadFilterNode;
    },
    createBuffer(channels: number, length: number, rate: number): AudioBuffer {
      const data = new Float32Array(length);
      return {
        numberOfChannels: channels,
        length,
        sampleRate: rate,
        duration: rate > 0 ? length / rate : 0,
        getChannelData: () => data,
      } as unknown as AudioBuffer;
    },
    createBufferSource(): AudioBufferSourceNode {
      return {
        buffer: null,
        loop: false,
        playbackRate: createMockParam(1),
        onended: null as (() => void) | null,
        connect(): void {},
        disconnect(): void {},
        start(): void {},
        stop(): void {},
      } as unknown as AudioBufferSourceNode;
    },
    createDynamicsCompressor(): DynamicsCompressorNode {
      return {
        threshold: createMockParam(-24),
        knee: createMockParam(30),
        ratio: createMockParam(12),
        attack: createMockParam(0.003),
        release: createMockParam(0.25),
        connect(): void {},
        disconnect(): void {},
      } as unknown as DynamicsCompressorNode;
    },
  } as unknown as AudioContext;

  return {
    ctx,
    oscillators,
    gains,
    filters,
    advance(sec: number): void {
      now += sec;
    },
  };
}

describe('[b8cc-1.1][NEW-R16][P1] resisted_deflect mutual exclusion with same-beat crit/heavy/neutral strike_arc', () => {
  it('prunes resisted_deflect when a same-beat strike upgrades to crit or heavy (calm multi-hit and full mode)', () => {
    const dir = new BattleVfxDirector({ reducedStimulus: true, maxParticles: 0 });
    const src = BATTLE_STAGE_SLOTS.allyFront;
    const dst = BATTLE_STAGE_SLOTS.foeFront;

    // Hit 0: light resisted hit spawns resisted_deflect
    dir.trigger(
      makeBattleEvent({ id: 'mh_0', kind: 'hit', effectiveness: 'disadvantage', value: 8 }),
      { sourcePos: src, targetPos: dst, element: 'metal', skillTier: 'light', multiHitIndex: 0, multiHitTotal: 2 },
    );
    const internals = dir as unknown as { stageEffects: Array<{ kind: string; isBackRow?: boolean }> };
    expect(internals.stageEffects.some((fx) => fx.kind === 'resisted_deflect')).toBe(true);

    // Hit 1 (same beat, delayMs = 0 in calm mode): crit upgrades strike_arc -> MUST prune resisted_deflect
    dir.trigger(
      makeBattleEvent({ id: 'mh_1', kind: 'crit', effectiveness: 'disadvantage', value: 24 }),
      { sourcePos: src, targetPos: dst, element: 'metal', skillTier: 'light', multiHitIndex: 1, multiHitTotal: 2 },
    );
    expect(internals.stageEffects.some((fx) => fx.kind === 'resisted_deflect')).toBe(false);

    // Reverse arrival order: heavy neutral strike arrives first, resisted light arrives second -> resisted_deflect skipped
    dir.clear();
    dir.trigger(
      makeBattleEvent({ id: 'rev_0', kind: 'hit', effectiveness: 'neutral', value: 32 }),
      { sourcePos: src, targetPos: dst, element: 'fire', skillTier: 'heavy' },
    );
    dir.trigger(
      makeBattleEvent({ id: 'rev_1', kind: 'hit', effectiveness: 'disadvantage', value: 6 }),
      { sourcePos: src, targetPos: dst, element: 'water', skillTier: 'light' },
    );
    expect(internals.stageEffects.some((fx) => fx.kind === 'resisted_deflect')).toBe(false);
  });
});

describe('[b8cc-1.2][P1] Back-row bind_attempt & bind_fail_rage HUD-clear bounds', () => {
  it('stamps isBackRow and keeps back-row bind_attempt (including age=0, cardinal angles, and stroke half-width) and bind_fail_rage strictly inside y in (288, 384)', () => {
    const backSlot = BATTLE_STAGE_SLOTS.foeBackSlots[0]!; // (966, 334)
    const dir = new BattleVfxDirector({ maxParticles: 0 });
    const internals = dir as unknown as {
      stageEffects: Array<{ kind: string; isBackRow?: boolean; angle: number }>;
    };

    // Sweep multiple event seeds AND explicit cardinal angles at ageMs = 0, 20ms, 250ms, 500ms
    for (let seedIdx = 0; seedIdx < 8; seedIdx += 1) {
      dir.clear();
      dir.trigger(
        makeBattleEvent({
          id: `ba_back_${seedIdx}`,
          kind: 'bind_attempt',
          targetId: 'foe_b0',
          value: 70,
        }),
        { targetPos: backSlot, bindChancePct: 70 },
      );
      const attemptFx = internals.stageEffects.find((fx) => fx.kind === 'bind_attempt');
      expect(attemptFx?.isBackRow).toBe(true);
      if (attemptFx !== undefined && seedIdx < 4) {
        attemptFx.angle = (seedIdx * Math.PI) / 2; // exact cardinal alignment
      }

      for (const dtSec of [0, 0.02, 0.23, 0.25]) {
        if (dtSec > 0) {
          dir.update(dtSec);
        }
        const rec = createBoundsRecorder();
        dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        let minY = Infinity;
        let maxY = -Infinity;
        for (const s of rec.strokes) {
          const halfLw = s.lineWidth * 0.5;
          for (const p of s.points) {
            if (p.y - halfLw < minY) minY = p.y - halfLw;
            if (p.y + halfLw > maxY) maxY = p.y + halfLw;
          }
        }
        expect(minY, `bind_attempt seed=${seedIdx} dt=${dtSec} minY`).toBeGreaterThanOrEqual(288);
        expect(maxY, `bind_attempt seed=${seedIdx} dt=${dtSec} maxY`).toBeLessThanOrEqual(384);
      }
    }

    dir.clear();
    dir.trigger(
      makeBattleEvent({ id: 'bf_back', kind: 'bind_fail_rage', targetId: 'foe_b0', value: 40 }),
      { targetPos: backSlot },
    );
    const failFx = internals.stageEffects.find((fx) => fx.kind === 'bind_fail_rage');
    expect(failFx?.isBackRow).toBe(true);

    for (const dtSec of [0, 0.02, 0.12, 0.11]) {
      if (dtSec > 0) {
        dir.update(dtSec);
      }
      const rec = createBoundsRecorder();
      dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      let minY = Infinity;
      let maxY = -Infinity;
      for (const s of rec.strokes) {
        const halfLw = s.lineWidth * 0.5;
        for (const p of s.points) {
          if (p.y - halfLw < minY) minY = p.y - halfLw;
          if (p.y + halfLw > maxY) maxY = p.y + halfLw;
        }
      }
      expect(minY, `bind_fail_rage backRow dt=${dtSec} minY`).toBeGreaterThanOrEqual(288);
      expect(maxY, `bind_fail_rage backRow dt=${dtSec} maxY`).toBeLessThanOrEqual(384);
    }
  });
});

describe('[b8cc-1.3][P2] & [b8cc-2.2/3.2][P2] vfxElements back-row bounds, suppressed AoE, and calm metal residue', () => {
  const fullOpts: ElementalDrawOptions = { reducedMotion: false, reducedStimulus: false };
  const calmOpts: ElementalDrawOptions = { reducedMotion: false, reducedStimulus: true };

  it('keeps back-row drawWoodStrike ultimate whorl and drawEarthStrike monolith strictly inside +-44px', () => {
    const backSlot = BATTLE_STAGE_SLOTS.foeBackSlots[0]!; // y = 334
    const woodEff: ElementalEffectView = {
      x: backSlot.x,
      y: backSlot.y,
      sourceX: BATTLE_STAGE_SLOTS.allyFront.x,
      sourceY: BATTLE_STAGE_SLOTS.allyFront.y,
      color: PALETTE.elWood,
      secondaryColor: PALETTE.jadeBright,
      ageMs: 90,
      durationMs: 260,
      scale: 1.08,
      angle: 0,
      seedPhase: 0.4,
      isHeavy: true,
      isBackRow: true,
      skillTier: 'ultimate',
      element: 'wood',
    };
    const woodRec = createBoundsRecorder();
    woodRec.ctx.save();
    woodRec.ctx.translate(backSlot.x, backSlot.y);
    drawWoodStrike(woodRec.ctx, woodEff, 0.35, 0.85, 0.9, fullOpts);
    woodRec.ctx.restore();
    for (const s of woodRec.strokes) {
      for (const a of s.arcs) {
        expect(a.r, 'back-row Wood ultimate whorl radius must be <= 44px').toBeLessThanOrEqual(44);
      }
    }

    const earthEff: ElementalEffectView = {
      ...woodEff,
      element: 'earth',
      ageMs: 0,
    };
    const earthRec = createBoundsRecorder();
    earthRec.ctx.save();
    earthRec.ctx.translate(backSlot.x, backSlot.y);
    drawEarthStrike(earthRec.ctx, earthEff, 0.0, 0.0, 1.0, fullOpts);
    earthRec.ctx.restore();
    let minEarthY = Infinity;
    for (const s of earthRec.strokes) {
      for (const p of s.points) {
        if (p.y < minEarthY) minEarthY = p.y;
      }
    }
    expect(minEarthY, 'back-row Earth monolith top must clear [J]/[K] pill (y >= 290)').toBeGreaterThanOrEqual(290);
  });

  it('emits zero #FFF6DF in suppressed Water/Fire drawAoeSweepEffect and calm/suppressed metal drawElementResidue without t=0.35 alpha jump', () => {
    for (const element of ['water', 'fire'] as const) {
      const aoeEff: ElementalEffectView = {
        x: BATTLE_STAGE_SLOTS.foeFront.x,
        y: BATTLE_STAGE_SLOTS.foeFront.y,
        sourceX: BATTLE_STAGE_SLOTS.allyFront.x,
        sourceY: BATTLE_STAGE_SLOTS.allyFront.y,
        spanX: BATTLE_STAGE_SLOTS.foeBackSlots[1]!.x,
        spanY: BATTLE_STAGE_SLOTS.foeBackSlots[1]!.y,
        color: element === 'fire' ? PALETTE.elFire : PALETTE.elWater,
        secondaryColor: PALETTE.amberBright,
        ageMs: 80,
        durationMs: 320,
        scale: 1,
        angle: 0,
        seedPhase: 0.2,
        isHeavy: true,
        skillTier: 'ultimate',
        element,
        suppressCoreFlare: true,
      };
      const rec = createBoundsRecorder();
      drawAoeSweepEffect(rec.ctx, aoeEff, fullOpts);
      const hasIvory = rec.strokes.some((s) => s.strokeStyle.includes('255, 246, 223'));
      expect(hasIvory, `suppressed ${element} AoE sweep must emit 0 #FFF6DF strokes`).toBe(false);
    }

    const metalResBase: ElementalEffectView = {
      x: BATTLE_STAGE_SLOTS.foeFront.x,
      y: BATTLE_STAGE_SLOTS.foeFront.y,
      sourceX: BATTLE_STAGE_SLOTS.allyFront.x,
      sourceY: BATTLE_STAGE_SLOTS.allyFront.y,
      color: PALETTE.elMetal,
      secondaryColor: PALETTE.amberBright,
      ageMs: 171, // effective t = (171 - 55) / (440 - 55) = 0.30 (< 0.35, past fade-in)
      durationMs: 440,
      scale: 1,
      angle: 0,
      seedPhase: 0.3,
      isHeavy: false,
      skillTier: 'heavy',
      element: 'metal',
    };
    const parseAlpha = (rgba: string): number => {
      const m = /rgba\([^,]+,[^,]+,[^,]+,\s*([0-9.]+)\)/.exec(rgba);
      return m !== null && m[1] !== undefined ? Number(m[1]) : 1;
    };

    // Calm mode (reducedStimulus) at t=0.30 vs t=0.40: 0 #FFF6DF and strictly monotonic alpha decay
    const recEarly = createBoundsRecorder();
    drawElementResidue(recEarly.ctx, metalResBase, calmOpts);
    const recLate = createBoundsRecorder();
    drawElementResidue(recLate.ctx, { ...metalResBase, ageMs: 209 }, calmOpts);

    expect(recEarly.strokes.some((s) => s.strokeStyle.includes('255, 246, 223'))).toBe(false);
    const earlyMaxA = Math.max(...recEarly.strokes.map((s) => parseAlpha(s.strokeStyle)));
    const lateMaxA = Math.max(...recLate.strokes.map((s) => parseAlpha(s.strokeStyle)));
    expect(lateMaxA, 'calm metal residue must not pop brighter across t=0.35').toBeLessThanOrEqual(earlyMaxA);
  });
});

describe('[b8cc-4.1][P1] & [b8cc-4.2][NEW-R16][P2] Boss pact unlock-chime stagger and shielded resisted deflect exclusion', () => {
  it('staggers unlock-chime >= 250ms past concurrent bind-success while keeping solo unlock-chime unshifted', () => {
    const mock = createMockAudioCtx(2.0);
    const audio = new NightcodexAudio({ createContext: () => mock.ctx });
    expect(audio.unlock()).toBe(true);

    const beforeSoloOsc = mock.oscillators.length;
    expect(audio.playCue('unlock-chime', { delaySec: 0.44 })).toBe(true);
    const soloFirstStart = Math.min(
      ...mock.oscillators.slice(beforeSoloOsc).flatMap((o) => o.starts),
    );
    expect(soloFirstStart).toBeCloseTo(2.44, 3);

    mock.advance(2.0); // now = 4.0
    const beforeBindOsc = mock.oscillators.length;
    expect(audio.playCue('bind-success', { delaySec: 0.44, element: 'fire' })).toBe(true);
    const bindFirstStart = Math.min(
      ...mock.oscillators.slice(beforeBindOsc).flatMap((o) => o.starts),
    );
    const beforePactUnlockOsc = mock.oscillators.length;
    expect(audio.playCue('unlock-chime', { delaySec: 0.44 })).toBe(true);
    const pactUnlockFirstStart = Math.min(
      ...mock.oscillators.slice(beforePactUnlockOsc).flatMap((o) => o.starts),
    );
    expect(
      pactUnlockFirstStart - bindFirstStart,
      'Boss pact unlock-chime must stagger >= 250ms past bind-success onset',
    ).toBeGreaterThanOrEqual(0.25);

    // Second concurrent unlock-chime after bind-success MUST stagger off the committed shifted onset (never 0ms collision)
    const beforeSecondUnlockOsc = mock.oscillators.length;
    expect(audio.playCue('unlock-chime', { delaySec: 0.44 })).toBe(true);
    const secondUnlockFirstStart = Math.min(
      ...mock.oscillators.slice(beforeSecondUnlockOsc).flatMap((o) => o.starts),
    );
    expect(
      secondUnlockFirstStart - pactUnlockFirstStart,
      'Second unlock-chime after bind-success must stagger >= 45ms past the first shifted unlock-chime',
    ).toBeGreaterThanOrEqual(0.045);

    // Follow-up combat cue landing right at bind + 0.26s (0.70s) MUST see the committed unlock-chime onset and stagger
    const beforeFollowupOsc = mock.oscillators.length;
    expect(audio.playCue('hit-light', { delaySec: 0.7 })).toBe(true);
    const followupStart = Math.min(
      ...mock.oscillators.slice(beforeFollowupOsc).flatMap((o) => o.starts),
    );
    expect(
      Math.abs(followupStart - pactUnlockFirstStart),
      'Follow-up cue at bind+0.26s must micro-stagger away from committed unlock-chime onset',
    ).toBeGreaterThanOrEqual(0.018);

    // Dual bind-success entries: unlock-chime must stagger past ALL conflicting bind-success entries (no premature break)
    mock.advance(2.5);
    expect(audio.playCue('bind-success', { delaySec: 0.44, element: 'fire' })).toBe(true);
    const beforeBind2Osc = mock.oscillators.length;
    expect(audio.playCue('bind-success', { delaySec: 0.44, element: 'water' })).toBe(true);
    const bind2Start = Math.min(
      ...mock.oscillators.slice(beforeBind2Osc).flatMap((o) => o.starts),
    );
    const beforeDualUnlockOsc = mock.oscillators.length;
    expect(audio.playCue('unlock-chime', { delaySec: 0.44 })).toBe(true);
    const dualUnlockStart = Math.min(
      ...mock.oscillators.slice(beforeDualUnlockOsc).flatMap((o) => o.starts),
    );
    expect(
      dualUnlockStart - bind2Start,
      'unlock-chime must clear the latest concurrent bind-success entry by >= 250ms',
    ).toBeGreaterThanOrEqual(0.25);

    audio.dispose();
  });

  it('omits appendResistedDeflectLayer when shieldAbsorbed or piercesShield is active while keeping unshielded resisted deflect and LP damping', () => {
    const runBuild = (flags: Partial<ElementalCombatSfxParams>) => {
      const mock = createMockAudioCtx(1.0);
      const sources: AudioScheduledSourceNode[] = [];
      const nodes: AudioNode[] = [];
      const buf = mock.ctx.createBuffer(1, 2048, 48000);
      buildElementalCombatVoice({
        ctx: mock.ctx,
        dest: mock.ctx.createGain(),
        startTimeSec: 1.0,
        params: {
          element: 'metal',
          tier: 'light',
          relation: 'disadvantage',
          isCrit: false,
          ...flags,
        },
        reducedStimulus: false,
        gainScale: 1.0,
        pitchDetuneRatio: 1.0,
        whiteNoiseBuffer: buf,
        pinkNoiseBuffer: buf,
        rng: () => 0.5,
        sources,
        nodes,
      });
      const hasDeflectTri = mock.oscillators.some(
        (o) =>
          o.type === 'triangle' &&
          o.frequency.events.some((ev) => ev.kind === 'set' && Math.abs(ev.value - 185) < 1),
      );
      const maxLpStartHz = Math.max(
        0,
        ...mock.filters
          .filter((f) => f.type === 'lowpass')
          .flatMap((f) => f.frequency.events.filter((e) => e.kind === 'set').map((e) => e.value)),
      );
      return { hasDeflectTri, maxLpStartHz };
    };

    const unshieldedRes = runBuild({ shieldAbsorbed: false, piercesShield: false });
    const shieldedRes = runBuild({ shieldAbsorbed: true, piercesShield: false });
    const piercedRes = runBuild({ shieldAbsorbed: false, piercesShield: true });
    const shieldedNeu = runBuild({ relation: 'neutral', shieldAbsorbed: true, piercesShield: false });

    expect(unshieldedRes.hasDeflectTri).toBe(true);
    expect(shieldedRes.hasDeflectTri).toBe(false);
    expect(piercedRes.hasDeflectTri).toBe(false);
    expect(
      shieldedRes.maxLpStartHz,
      'Shielded resisted hit must still retain softer 0.72x onset LP cutoff vs neutral shielded hit',
    ).toBeLessThan(shieldedNeu.maxLpStartHz);
  });
});

// =============================================================================
// Minimal Headless DOM Harness for Runtime ExploreScene Behavioral Tests
// =============================================================================

interface FakeDomEl {
  tagName: string;
  className: string;
  id: string;
  textContent: string;
  innerHTML: string;
  dataset: Record<string, string>;
  style: Record<string, string>;
  children: FakeDomEl[];
  parentNode: FakeDomEl | null;
  classList: {
    add: (...tokens: string[]) => void;
    remove: (...tokens: string[]) => void;
    toggle: (token: string, force?: boolean) => boolean;
    contains: (token: string) => boolean;
  };
  appendChild: (child: FakeDomEl) => FakeDomEl;
  removeChild: (child: FakeDomEl) => FakeDomEl;
  replaceChildren: (...nodes: Array<FakeDomEl | string>) => void;
  insertBefore: (child: FakeDomEl, ref: FakeDomEl | null) => FakeDomEl;
  remove: () => void;
  focus: () => void;
  blur: () => void;
  setAttribute: (k: string, v: string) => void;
  removeAttribute: (k: string) => void;
  getAttribute: (k: string) => string | null;
  addEventListener: () => void;
  removeEventListener: () => void;
  querySelector: () => null;
  querySelectorAll: () => never[];
  getBoundingClientRect: () => DOMRect;
  getContext?: () => CanvasRenderingContext2D;
  width?: number;
  height?: number;
}

function makeFakeEl(tag: string): FakeDomEl {
  const classes = new Set<string>();
  const attrs = new Map<string, string>();
  const el: FakeDomEl = {
    tagName: tag.toUpperCase(),
    className: '',
    id: '',
    textContent: '',
    innerHTML: '',
    dataset: {},
    style: {},
    children: [],
    parentNode: null,
    classList: {
      add: (...tokens: string[]) => {
        for (const t of tokens) classes.add(t);
      },
      remove: (...tokens: string[]) => {
        for (const t of tokens) classes.delete(t);
      },
      toggle: (token: string, force?: boolean) => {
        const next = force !== undefined ? force : !classes.has(token);
        if (next) classes.add(token);
        else classes.delete(token);
        return next;
      },
      contains: (token: string) => classes.has(token),
    },
    appendChild(child: FakeDomEl): FakeDomEl {
      child.parentNode = el;
      el.children.push(child);
      return child;
    },
    removeChild(child: FakeDomEl): FakeDomEl {
      const idx = el.children.indexOf(child);
      if (idx >= 0) el.children.splice(idx, 1);
      child.parentNode = null;
      return child;
    },
    replaceChildren(...nodes: Array<FakeDomEl | string>): void {
      for (const existing of el.children) {
        existing.parentNode = null;
      }
      el.children.length = 0;
      for (const n of nodes) {
        if (typeof n !== 'string') {
          n.parentNode = el;
          el.children.push(n);
        }
      }
    },
    insertBefore(child: FakeDomEl, ref: FakeDomEl | null): FakeDomEl {
      child.parentNode = el;
      const idx = ref !== null ? el.children.indexOf(ref) : -1;
      if (idx >= 0) el.children.splice(idx, 0, child);
      else el.children.push(child);
      return child;
    },
    remove(): void {
      if (el.parentNode !== null) el.parentNode.removeChild(el);
    },
    focus(): void {},
    blur(): void {},
    setAttribute: (k: string, v: string) => {
      attrs.set(k, v);
    },
    removeAttribute: (k: string) => {
      attrs.delete(k);
    },
    getAttribute: (k: string) => attrs.get(k) ?? null,
    addEventListener: () => {},
    removeEventListener: () => {},
    querySelector: () => null,
    querySelectorAll: () => [],
    getBoundingClientRect: () =>
      ({
        left: 0,
        top: 0,
        right: 1280,
        bottom: 720,
        width: 1280,
        height: 720,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect,
  };
  if (tag.toLowerCase() === 'canvas') {
    el.width = 1280;
    el.height = 720;
    el.getContext = () => createBoundsRecorder().ctx;
  }
  return el;
}

const RUNTIME_DOM_KEYS = ['document', 'window', 'localStorage'] as const;
let restoreRuntimeDom: (() => void) | null = null;

afterEach(() => {
  if (restoreRuntimeDom !== null) {
    restoreRuntimeDom();
    restoreRuntimeDom = null;
  }
});

interface BootedSceneInternals {
  create(): void;
  dispose(): void;
  audio: NightcodexAudio;
  vfx: BattleVfxDirector;
  currentVm: UiViewModel;
  runState: RunState | null;
  openBaseCampFromSettlement(): void;
  launchHubRun(options?: { readonly ensureMeta?: boolean }): void;
  teardownResources(disposeAudio: boolean): void;
  updatePresentationState(
    input: Input,
    prevState: RunState,
    nextState: RunState,
    prevBattleView?: BattleView | null,
  ): void;
  triggerFeedbackForStep(
    state: RunState,
    vm: UiViewModel,
    prevBattleView?: BattleView | null,
  ): void;
}

function bootExploreSceneRuntime(): BootedSceneInternals {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const k of RUNTIME_DOM_KEYS) {
    saved.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
  }
  const host = makeFakeEl('div');
  const body = makeFakeEl('body');
  const head = makeFakeEl('head');
  body.appendChild(host);
  const store = new Map<string, string>();
  const fakeStorage = {
    get length(): number {
      return store.size;
    },
    key: (i: number) => Array.from(store.keys())[i] ?? null,
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => {
      store.clear();
    },
  };
  const fakeDoc = {
    body,
    head,
    hidden: false,
    createElement: (tag: string) => makeFakeEl(tag),
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const fakeWin = {
    location: { search: '', href: 'http://127.0.0.1:16791/' },
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener: () => {},
    removeEventListener: () => {},
    setTimeout: () => 1,
    clearTimeout: () => {},
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    localStorage: fakeStorage,
  };
  Object.defineProperty(globalThis, 'document', { value: fakeDoc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: fakeWin, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'localStorage', { value: fakeStorage, configurable: true, writable: true });
  restoreRuntimeDom = () => {
    for (const k of RUNTIME_DOM_KEYS) {
      const desc = saved.get(k);
      if (desc === undefined) Reflect.deleteProperty(globalThis, k);
      else Object.defineProperty(globalThis, k, desc);
    }
  };
  const scene = new ExploreScene({
    uiContainer: host as unknown as HTMLElement,
  }) as unknown as BootedSceneInternals;
  scene.create();
  return scene;
}

function makeSceneUnit(overrides: Partial<UnitView>): UnitView {
  return {
    instanceId: overrides.instanceId ?? 'a0',
    speciesId: overrides.speciesId ?? 'echo_eave',
    name: overrides.name ?? '檐鸣兽',
    clan: overrides.clan ?? 'echo',
    element: overrides.element ?? 'metal',
    side: overrides.side ?? 'ally',
    row: overrides.row ?? 'front',
    isActive: overrides.isActive ?? true,
    isBoss: overrides.isBoss ?? false,
    hp: overrides.hp ?? 60,
    maxHp: overrides.maxHp ?? 80,
    shield: overrides.shield ?? 0,
    weakness: overrides.weakness ?? 0,
    hostility: overrides.hostility ?? 0,
    charge: overrides.charge ?? 0,
    maxCharge: overrides.maxCharge ?? null,
    spd: overrides.spd ?? 12,
    affixes: overrides.affixes ?? [],
    statuses: overrides.statuses ?? [],
  };
}

describe('[b8cc-4.3][NEW-R16][P2] & [cd71-4/#9a/b8cc-5.1] ExploreScene runtime wiring', () => {
  it('resolves bind_success captured foe element (via targetUid / speciesId fallback) over ally sourceId at runtime', () => {
    const scene = bootExploreSceneRuntime();
    try {
      const playEventSpy = vi.spyOn(scene.audio, 'playBattleEvent');
      const vfxTriggerSpy = vi.spyOn(scene.vfx, 'trigger');
      const baseRun = createRun(20261206, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });

      // Ally a0 is metal; back-row foe f1 is ember_candle (fire); prevBattle.binding is null and bind_success has sourceId: 'a0', targetId: null
      const battleView: BattleView = {
        turn: 2,
        isBoss: false,
        allies: [makeSceneUnit({ instanceId: 'a0', speciesId: 'echo_eave', element: 'metal', side: 'ally', row: 'front' })],
        foes: [
          makeSceneUnit({ instanceId: 'f0', speciesId: 'seal_stele', element: 'earth', side: 'foe', row: 'front' }),
          makeSceneUnit({ instanceId: 'f1', speciesId: 'ember_candle', element: 'fire', side: 'foe', row: 'back', isActive: false }),
        ],
        activeSkills: [],
        binding: null,
        recentEvents: [
          {
            id: 'sim_10_1',
            kind: 'bind_success',
            sourceId: 'a0',
            targetId: null,
            value: 75,
            effectiveness: 'neutral',
            label: '结契成功',
          },
        ],
      };

      // Case A: pact_attempted carries targetUid = 'f1' (fire) & pact_resolved carries speciesId = 'ember_candle' (fire)
      const eventsCaseA: SimEvent[] = [
        { type: 'pact_attempted', speciesId: 'ember_candle', targetUid: 'f1', chanceBp: 7500 },
        {
          type: 'pact_resolved',
          speciesId: 'ember_candle',
          succeeded: true,
          chanceBp: 7500,
          enraged: false,
        },
      ];
      scene.triggerFeedbackForStep(
        { ...baseRun, tick: 10, phase: 'battle', lastEvents: eventsCaseA },
        { ...scene.currentVm, phase: 'battle', battle: battleView },
        battleView,
      );
      const bindAudioCallA = playEventSpy.mock.calls.find(([ev]) => ev.kind === 'bind_success');
      const bindVfxCallA = vfxTriggerSpy.mock.calls.find(([ev]) => ev.kind === 'bind_success');
      expect(bindAudioCallA?.[1]).toBe<ElementId>('fire');
      expect(bindVfxCallA?.[1]?.element).toBe<ElementId>('fire');
      // Target position must resolve to back-row foe f1 (x > 900), not front foe (x = 780)
      expect(bindVfxCallA?.[1]?.targetPos?.x ?? 0).toBeGreaterThan(900);

      // Case B: no pact_attempted, binding === null, targetId === null -> speciesId fallback resolves 'water' over ally 'metal'
      playEventSpy.mockClear();
      vfxTriggerSpy.mockClear();
      const waterSpecies = CONTENT_PACK.species.find((s) => s.element === 'water')!;
      const eventsCaseB: SimEvent[] = [
        {
          type: 'pact_resolved',
          speciesId: waterSpecies.id,
          succeeded: true,
          chanceBp: 8000,
          enraged: false,
        },
      ];
      const battleViewCaseB: BattleView = {
        ...battleView,
        recentEvents: [
          {
            id: 'sim_11_0',
            kind: 'bind_success',
            sourceId: 'a0',
            targetId: null,
            value: 80,
            effectiveness: 'neutral',
            label: '结契成功',
          },
        ],
      };
      scene.triggerFeedbackForStep(
        { ...baseRun, tick: 11, phase: 'battle', lastEvents: eventsCaseB },
        { ...scene.currentVm, phase: 'battle', battle: battleViewCaseB },
        battleViewCaseB,
      );
      const bindAudioCallB = playEventSpy.mock.calls.find(([ev]) => ev.kind === 'bind_success');
      expect(bindAudioCallB?.[1]).toBe<ElementId>('water');
    } finally {
      scene.dispose();
    }
  });

  it('invokes audio.stopAllSfx() on openBaseCampFromSettlement, launchHubRun, restart, and teardownResources(false) and clears pending external flashes on boss reset', () => {
    const scene = bootExploreSceneRuntime();
    try {
      const stopAllSfxSpy = vi.spyOn(scene.audio, 'stopAllSfx');
      const clearExtFlashSpy = vi.spyOn(scene.vfx, 'clearPendingExternalFlashes');

      // 1. openBaseCampFromSettlement -> stopAllSfx()
      scene.openBaseCampFromSettlement();
      expect(stopAllSfxSpy).toHaveBeenCalledTimes(1);

      // 2. launchHubRun -> stopAllSfx()
      scene.launchHubRun({ ensureMeta: true });
      expect(stopAllSfxSpy).toHaveBeenCalledTimes(2);

      // 3. restart transition -> stopAllSfx()
      const prevRun = scene.runState!;
      const freshRun = createRun(20261207, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });
      scene.updatePresentationState({ type: 'restart' }, prevRun, freshRun, null);
      expect(stopAllSfxSpy).toHaveBeenCalledTimes(3);

      // 4. Queued external flash cleared by stale prior-turn boss banner reset (boss_phase_changed)
      scene.vfx.recordExternalFlash(260);
      const vfxInternals = scene.vfx as unknown as { pendingExternalFlashClocksMs: number[] };
      expect(vfxInternals.pendingExternalFlashClocksMs.length).toBe(1);
      const phaseEvents: SimEvent[] = [
        {
          type: 'boss_phase_changed',
          bossUid: 'f0',
          archetypeId: 'f3_abyss',
          fromPhase: 1,
          toPhase: 2,
          shieldGained: 40,
          spdDelta: 2,
        },
      ];
      scene.triggerFeedbackForStep(
        { ...freshRun, tick: 20, phase: 'battle', lastEvents: phaseEvents },
        { ...scene.currentVm, phase: 'battle', battle: null },
        null,
      );
      expect(clearExtFlashSpy).toHaveBeenCalled();
      expect(vfxInternals.pendingExternalFlashClocksMs.length).toBe(0);

      // 5. Non-boss battle flee exit clears queued external flashes AND stops lingering battle SFX
      scene.vfx.recordExternalFlash(300);
      expect(vfxInternals.pendingExternalFlashClocksMs.length).toBe(1);
      scene.updatePresentationState(
        { type: 'flee' },
        { ...freshRun, tick: 21, phase: 'battle' },
        { ...freshRun, tick: 22, phase: 'explore', battle: null, lastEvents: [] },
        null,
      );
      expect(vfxInternals.pendingExternalFlashClocksMs.length).toBe(0);
      expect(stopAllSfxSpy).toHaveBeenCalledTimes(4);

      // 6. teardownResources(false) (non-disposing scene shutdown) -> stopAllSfx()
      scene.teardownResources(false);
      expect(stopAllSfxSpy).toHaveBeenCalledTimes(5);
    } finally {
      scene.dispose();
    }
  });
});
