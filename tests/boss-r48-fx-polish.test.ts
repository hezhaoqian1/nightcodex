import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { CONTENT_PACK } from '../src/data/content-pack';
import { BossStageDirector } from '../src/render/bossStage';
import { BATTLE_STAGE_SLOTS } from '../src/render/coords';
import { createRun, step, type RunState } from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

interface ArcCall {
  readonly cx: number;
  readonly cy: number;
  readonly r: number;
}

interface MockCanvas {
  readonly ctx: CanvasRenderingContext2D;
  readonly arcs: ArcCall[];
  readonly strokeRects: number;
  readonly paths: number;
  readonly fillColors: string[];
}

function createMockCanvas(): MockCanvas {
  const arcs: ArcCall[] = [];
  const fillColors: string[] = [];
  let strokeRects = 0;
  let paths = 0;
  let fillStyle = '#0E1422';
  let strokeStyle = '#0E1422';
  const noop = (): void => {};
  const grad = { addColorStop: noop };
  const raw = {
    font: '12px sans-serif',
    textAlign: 'left',
    textBaseline: 'middle',
    lineWidth: 1,
    lineJoin: 'miter',
    lineCap: 'butt',
    miterLimit: 10,
    globalAlpha: 1,
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: string) {
      fillStyle = v;
      if (typeof v === 'string') fillColors.push(v);
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: string) {
      strokeStyle = v;
    },
    save: noop,
    restore: noop,
    translate: noop,
    scale: noop,
    rotate: noop,
    beginPath: () => {
      paths += 1;
    },
    closePath: noop,
    clip: noop,
    fill: noop,
    stroke: noop,
    setLineDash: noop,
    strokeText: noop,
    fillText: noop,
    drawImage: noop,
    clearRect: noop,
    setTransform: noop,
    createLinearGradient: () => grad,
    createRadialGradient: () => grad,
    moveTo: noop,
    lineTo: noop,
    bezierCurveTo: noop,
    quadraticCurveTo: noop,
    arc: (cx: number, cy: number, r: number) => {
      arcs.push({ cx, cy, r });
    },
    ellipse: noop,
    rect: noop,
    fillRect: noop,
    strokeRect: () => {
      strokeRects += 1;
    },
    measureText: (text: string) => ({ width: text.length * 10 }),
  };
  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    arcs,
    get strokeRects() {
      return strokeRects;
    },
    get paths() {
      return paths;
    },
    fillColors,
  };
}

describe('Cross-team BossStage FX P1-2/P2-3 & Core R48-2 liveAdapter parity', () => {
  it('#1 [FX P1-2] BossStageDirector.setReducedMotion(true) purges pending delayed unleash flash & 6px shake so toggling back false never resurrects them', () => {
    const dir = new BossStageDirector({ reducedMotion: false, reducedStimulus: false });
    dir.triggerUltimateUnleashed({
      archetypeId: 'f5_warden_brazier',
      ultimateId: 'brazier_cataclysm',
      element: 'fire',
      totalDamage: 48,
      targetsHit: 3,
      delayMs: 240,
    });

    // Mid-delay: player toggles reducedMotion ON, then back OFF before delayMs (240ms) elapses.
    dir.update(80);
    dir.setReducedMotion(true);
    dir.setReducedMotion(false);

    // Advance past delayMs (80 + 200 = 280ms >= 240ms).
    dir.update(200);

    // Delayed 6px shake MUST stay cancelled (never resurrected after reducedMotion toggled true).
    expect(dir.getShakeOffset()).toEqual({ x: 0, y: 0 });

    // Unleash visual MUST stay suppressed to the calm ring (arc drawn) instead of the full wave flash.
    const rec = createMockCanvas();
    dir.drawOverlay(rec.ctx, 1280, 720);
    expect(rec.arcs.length).toBeGreaterThan(0);
  });

  it('#2 [FX P1-2b] BossStageDirector.setReducedStimulus(true) cancels pending delayed unleash flash so toggling back false never resurrects full wave flash', () => {
    const dir = new BossStageDirector({ reducedMotion: false, reducedStimulus: false });
    dir.triggerUltimateUnleashed({
      archetypeId: 'f3_abyss',
      ultimateId: 'abyss_deluge',
      element: 'water',
      totalDamage: 40,
      targetsHit: 2,
      delayMs: 240,
    });

    dir.update(60);
    dir.setReducedStimulus(true);
    dir.setReducedStimulus(false);
    dir.update(220);

    const rec = createMockCanvas();
    dir.drawOverlay(rec.ctx, 1280, 720);
    // Because suppressFlash was locked true when reducedStimulus engaged, calm ring (arc) is drawn instead of full wave.
    expect(rec.arcs.length).toBeGreaterThan(0);
  });

  it('#3 [FX P2-3] reducedStimulus freezes element-shift ring & unleash calm-ring radius statically across frames (zero radius expansion) while rate-throttled full motion still animates', () => {
    // (a) Element shift ring under reducedStimulus: static radius across early & late frames
    const shiftStim = new BossStageDirector({ reducedMotion: false, reducedStimulus: true });
    shiftStim.triggerElementShift({
      fromElement: 'metal',
      toElement: 'fire',
      bossPos: BATTLE_STAGE_SLOTS.foeFront,
      seed: 17,
    });
    shiftStim.update(40);
    const shiftEarly = createMockCanvas();
    shiftStim.drawOverlay(shiftEarly.ctx, 1280, 720);
    shiftStim.update(340);
    const shiftLate = createMockCanvas();
    shiftStim.drawOverlay(shiftLate.ctx, 1280, 720);
    expect(shiftEarly.arcs.length).toBe(1);
    expect(shiftLate.arcs.length).toBe(1);
    expect(shiftEarly.arcs[0]!.r).toBe(shiftLate.arcs[0]!.r);

    // (b) Unleash calm ring under reducedStimulus: static radius across early & late frames
    const unleashStim = new BossStageDirector({ reducedMotion: false, reducedStimulus: true });
    unleashStim.triggerUltimateUnleashed({
      archetypeId: 'f5_warden_brazier',
      ultimateId: 'brazier_cataclysm',
      element: 'earth',
      totalDamage: 52,
      targetsHit: 3,
    });
    unleashStim.update(40);
    const ultEarly = createMockCanvas();
    unleashStim.drawOverlay(ultEarly.ctx, 1280, 720);
    unleashStim.update(320);
    const ultLate = createMockCanvas();
    unleashStim.drawOverlay(ultLate.ctx, 1280, 720);
    expect(ultEarly.arcs.length).toBe(1);
    expect(ultLate.arcs.length).toBe(1);
    expect(ultEarly.arcs[0]!.r).toBe(ultLate.arcs[0]!.r);

    // (c) Full motion with explicit suppressFlash (rate-throttled, NOT reducedStimulus) still expands smoothly
    const unleashThrottled = new BossStageDirector({ reducedMotion: false, reducedStimulus: false });
    unleashThrottled.triggerUltimateUnleashed({
      archetypeId: 'f3_abyss',
      ultimateId: 'abyss_deluge',
      element: 'water',
      totalDamage: 35,
      targetsHit: 2,
      suppressFlash: true,
    });
    unleashThrottled.update(40);
    const thrEarly = createMockCanvas();
    unleashThrottled.drawOverlay(thrEarly.ctx, 1280, 720);
    unleashThrottled.update(320);
    const thrLate = createMockCanvas();
    unleashThrottled.drawOverlay(thrLate.ctx, 1280, 720);
    expect(thrEarly.arcs.length).toBe(1);
    expect(thrLate.arcs.length).toBe(1);
    expect(thrLate.arcs[0]!.r).toBeGreaterThan(thrEarly.arcs[0]!.r + 5);
  });

  it('#4 [Core R48-2] liveAdapter switchForecast runs resolveSimBossPostAction() inside afterSwitchIntents matching combat.ts when slower enemy #1 crosses boss phase threshold before enemy #2', () => {
    const base = createRun(42, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'seal_stele' }],
      content: CONTENT_PACK,
    });
    const m0 = base.party.members[0]!;
    const m1 = base.party.members[1]!;

    // Fast active member (spd=16) switches into slower bench unit (seal_stele with uni_rubble_ward on_hit -> +7 shield).
    // Both enemies are strictly slower than activeMember (spd=10 and spd=8), so BOTH run in afterSwitchIntents!
    // Enemy #1 (Boss f3_kiln, P1 earth, hp=34/60, charge=null) casts ember_furnace (11% self recoil -> drops 34 -> 30 <= 50% threshold) ->
    // resolveSimBossPostAction() runs IMMEDIATELY inside afterSwitchIntents (transitions P1->P2 earth->fire, +48 shield, +8 DEF) before Enemy #2 acts.
    const boss = {
      ...m0,
      uid: 'foe_boss_kiln',
      speciesId: 'ember_kiln',
      clan: 'ember' as const,
      element: 'earth' as const,
      row: 'front' as const,
      hp: 34,
      maxHp: 60,
      atk: 14,
      def: 12,
      spd: 10,
      shield: 0,
      charge: 0,
      weakness: 0,
      powerScaleBp: 10000,
      skillIds: ['ember_kindle', 'ember_furnace', 'ember_pyre'],
      statuses: [],
    };
    const escort = {
      ...m0,
      uid: 'foe_add_candle',
      speciesId: 'ember_candle',
      clan: 'ember' as const,
      element: 'fire' as const,
      row: 'back' as const,
      hp: 38,
      maxHp: 38,
      atk: 12,
      def: 8,
      spd: 8,
      shield: 0,
      charge: 0,
      weakness: 0,
      powerScaleBp: 10000,
      skillIds: ['ember_kindle', 'ember_sear', 'ember_pyre'],
      statuses: [],
    };
    const state: RunState = {
      ...base,
      floor: 3,
      phase: 'battle',
      party: {
        ...base.party,
        activeIndex: 0,
        members: [
          { ...m0, element: 'earth', row: 'front', hp: 70, maxHp: 84, def: 12, spd: 16, shield: 0, statuses: [] },
          {
            ...m1,
            element: 'earth',
            row: 'back',
            hp: 90,
            maxHp: 110,
            def: 12,
            spd: 7,
            shield: 0,
            skillIds: ['seal_ward', 'seal_stamp', 'uni_rubble_ward'],
            statuses: [],
          },
        ],
      },
      battle: {
        encounterId: 'enc_f3_boss_kiln',
        turn: 2,
        awaitingAction: 'player',
        enemies: [boss, escort],
        enemyIntents: [
          {
            actorUid: 'foe_boss_kiln',
            skillId: 'ember_furnace',
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: 34,
          },
          {
            actorUid: 'foe_add_candle',
            skillId: 'ember_sear',
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: 27,
          },
        ],
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        skillCooldowns: {},
        pactTargetUid: 'foe_boss_kiln',
        pactAttempts: 0,
        maxPactAttempts: 2,
        enemyEnrageStacks: 0,
        pactFactors: {
          weakness: 0,
          sameClanCount: 0,
          hostility: 15,
          chanceBp: 2000,
          breakdown: { baseBp: 2500, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 500 },
          bondCondition: { kind: 'min_weakness', value: 3 },
          conditionMet: false,
        },
        isBoss: true,
        bossState: {
          archetypeId: 'f3_kiln',
          bossUid: 'foe_boss_kiln',
          phase: 1,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 1,
          summonCount: 0,
          charge: null,
        },
      },
    };

    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    const benchView = vm.party[1];
    expect(benchView?.switchForecast).toBeDefined();

    // Execute real sim switch_active(1) and assert exact parity with liveAdapter switchForecast!
    const next = step(state, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(next.lastEvents.some((e) => e.type === 'boss_phase_changed' && e.toPhase === 2)).toBe(true);
    expect(
      next.lastEvents.some(
        (e) => e.type === 'boss_element_shifted' && e.fromElement === 'earth' && e.toElement === 'fire',
      ),
    ).toBe(true);

    const actualBenchAfter = next.party.members[1]!;
    const actualDamageTaken = state.party.members[1]!.hp - actualBenchAfter.hp;
    expect(benchView!.switchForecast!.estimatedNetDamage).toBe(actualDamageTaken);
    expect(benchView!.switchForecast!.lethalRisk).toBe(actualBenchAfter.hp <= 0);

    // Structural guard for [R48-2]: resolveSimBossPostAction() MUST stay inside for (const entry of afterSwitchIntents)
    const liveAdapterSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/ui/liveAdapter.ts'), 'utf8');
    const afterLoopIdx = liveAdapterSrc.indexOf('for (const entry of afterSwitchIntents)');
    expect(afterLoopIdx).toBeGreaterThan(-1);
    const loopSlice = liveAdapterSrc.slice(afterLoopIdx, afterLoopIdx + 300);
    expect(loopSlice).toMatch(/applyEnemyIntent\(entry\);\s*resolveSimBossPostAction\(\);/);
  });
});
