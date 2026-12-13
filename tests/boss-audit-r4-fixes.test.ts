import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  BossStageDirector,
  drawBossEntranceWarning,
} from '../src/render/bossStage';
import { saveRunState, type StorageLike } from '../src/save/storage';
import { resolveBossBattleTacticalHint } from '../src/scenes/sceneHelpers';
import { getBossArchetypeSpec } from '../src/sim/boss';
import {
  createRun,
  step,
  type Direction,
  type EncounterNode,
  type RunState,
  type SkillDef,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

class MemoryStorage implements StorageLike {
  private readonly map = new Map<string, string>();
  public getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  public setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  public removeItem(key: string): void {
    this.map.delete(key);
  }
}

const SKILL_BY_ID: ReadonlyMap<string, SkillDef> = new Map(
  CONTENT_PACK.skills.map((s) => [s.id, s]),
);

const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

function enterFloor3Boss(
  seed: number,
  leadSpeciesId: 'corrode_abyss' | 'ember_kiln' | 'corrode_fume',
  partySpeciesIds: readonly string[],
  relicSynergyMode = false,
): RunState {
  let state = createRun(seed, {
    starterParty: partySpeciesIds.map((speciesId) => ({ speciesId })),
    content: CONTENT_PACK,
    maxFloors: 5,
    ...(relicSynergyMode ? { relicSynergyMode: true } : {}),
  });
  for (let floor = 1; floor < 3; floor += 1) {
    const encounters = state.dungeon.encounters.map((e) =>
      e.tier === 'boss' ? { ...e, resolved: true } : e,
    );
    state = step(
      {
        ...state,
        dungeon: {
          ...state.dungeon,
          playerPos: state.dungeon.stairsPos,
          stairsUnlocked: true,
          encounters,
        },
      },
      { type: 'interact' },
      CONTENT_PACK,
    );
  }
  const rawBoss = state.dungeon.encounters.find((e) => e.tier === 'boss' && !e.resolved);
  if (rawBoss === undefined) {
    throw new Error(`No Floor 3 boss encounter for seed=${seed}`);
  }
  const bossNode: EncounterNode = { ...rawBoss, speciesId: leadSpeciesId };
  const encounters = state.dungeon.encounters.map((e) =>
    e.id === bossNode.id ? bossNode : { ...e, resolved: true },
  );
  const shrines = state.dungeon.shrines.map((s) => ({ ...s, claimed: true }));
  const { width, height, tiles } = state.dungeon;
  for (const d of DIRS) {
    const px = bossNode.pos.x - d.dx;
    const py = bossNode.pos.y - d.dy;
    if (px < 0 || py < 0 || px >= width || py >= height || tiles[py * width + px] === 'wall') {
      continue;
    }
    const entered = step(
      {
        ...state,
        dungeon: {
          ...state.dungeon,
          playerPos: { x: px, y: py },
          encounters,
          shrines,
        },
      },
      { type: 'move', dir: d.dir },
      CONTENT_PACK,
    );
    if (entered.phase === 'battle' && entered.battle !== null) {
      return entered;
    }
  }
  throw new Error(`Could not enter Floor 3 boss ${leadSpeciesId} on seed=${seed}`);
}

interface MockCanvasRec {
  readonly ctx: CanvasRenderingContext2D;
  readonly texts: string[];
  minY: number;
  maxY: number;
}

function createMockCanvasRec(): MockCanvasRec {
  const texts: string[] = [];
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  const trackY = (y: number): void => {
    if (Number.isFinite(y)) {
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  };
  let curTx = 0;
  let curTy = 0;
  const stack: Array<{ tx: number; ty: number }> = [];
  const ctx = {
    globalAlpha: 1,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '14px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save: () => {
      stack.push({ tx: curTx, ty: curTy });
    },
    restore: () => {
      const top = stack.pop();
      if (top) {
        curTx = top.tx;
        curTy = top.ty;
      }
    },
    translate: (x: number, y: number) => {
      curTx += x;
      curTy += y;
    },
    scale: () => {},
    rotate: () => {},
    setLineDash: () => {},
    beginPath: () => {},
    closePath: () => {},
    moveTo: (_x: number, y: number) => trackY(y + curTy),
    lineTo: (_x: number, y: number) => trackY(y + curTy),
    arc: (_x: number, y: number, r: number) => {
      trackY(y + curTy - r);
      trackY(y + curTy + r);
    },
    fill: () => {},
    stroke: () => {},
    fillRect: (_x: number, y: number, _w: number, h: number) => {
      trackY(y + curTy);
      trackY(y + curTy + h);
    },
    strokeRect: (_x: number, y: number, _w: number, h: number) => {
      trackY(y + curTy);
      trackY(y + curTy + h);
    },
    fillText: (text: string, _x: number, y: number) => {
      texts.push(String(text));
      trackY(y + curTy);
    },
    strokeText: (_text: string, _x: number, y: number) => trackY(y + curTy),
    measureText: (text: string) => ({ width: String(text).length * 10 }),
  } as unknown as CanvasRenderingContext2D;

  return {
    ctx,
    texts,
    get minY() {
      return minY;
    },
    set minY(v: number) {
      minY = v;
    },
    get maxY() {
      return maxY;
    },
    set maxY(v: number) {
      maxY = v;
    },
  };
}

describe('Red Team 5-Class Audit R4 (63bfd214) & Live-16792 Regression Suite', () => {
  it('#1 [P0] f3_kiln defeats 0-relic ember_candle-lead blind [L->K->J], seal_jade pure [J], and seal_vermilion blind [L->K->J] while preserving closed-bugs-r8 p2Sh=22 & backlash=800', () => {
    const kilnSpec = getBossArchetypeSpec('f3_kiln');
    expect(kilnSpec?.phaseTransitions[0]?.shieldGain).toBe(22);
    expect(kilnSpec?.phaseCharges[1]?.backlashDamageBp).toBe(800);
    expect(kilnSpec?.phaseCharges[2]?.backlashDamageBp).toBe(800);

    const runPolicy = (
      party: readonly string[],
      mode: 'LKJ' | 'J',
      synergy: boolean,
    ): number => {
      let wins = 0;
      for (let i = 0; i < 5; i += 1) {
        let cur = enterFloor3Boss(20001 + i, 'ember_kiln', party, synergy);
        for (let t = 0; t < 25 && cur.phase === 'battle'; t += 1) {
          const active = cur.party.members[cur.party.activeIndex]!;
          if (active.hp <= 0) {
            const bench = cur.party.members.findIndex(
              (m, idx) => idx !== cur.party.activeIndex && m.hp > 0,
            );
            if (bench < 0) break;
            cur = step(cur, { type: 'switch_active', memberIndex: bench }, CONTENT_PACK);
            continue;
          }
          if (mode === 'J') {
            cur = step(cur, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
          } else {
            const slots = active.skillIds
              .flatMap((id, idx) => ((SKILL_BY_ID.get(id)?.trigger ?? 'active') === 'active' ? [idx] : []))
              .reverse();
            let chosen = cur;
            for (const si of slots) {
              const cand = step(cur, { type: 'use_skill', skillIndex: si }, CONTENT_PACK);
              if (!cand.lastEvents.some((e) => e.type === 'action_ignored')) {
                chosen = cand;
                break;
              }
            }
            cur = chosen;
          }
        }
        if (cur.phase !== 'gameover' && cur.phase !== 'battle') {
          wins += 1;
        }
      }
      return wins;
    };

    for (const syn of [false, true]) {
      expect(
        runPolicy(['ember_candle', 'corrode_moss', 'echo_eave'], 'LKJ', syn),
        `ember_candle blind LKJ (synergy=${String(syn)})`,
      ).toBeLessThanOrEqual(1);
      expect(
        runPolicy(['seal_jade', 'corrode_moss', 'echo_well'], 'J', syn),
        `seal_jade pure J (synergy=${String(syn)})`,
      ).toBeLessThanOrEqual(1);
      expect(
        runPolicy(['seal_vermilion', 'corrode_rust', 'echo_well'], 'LKJ', syn),
        `seal_vermilion blind LKJ (synergy=${String(syn)})`,
      ).toBeLessThanOrEqual(1);
    }
  });

  it('#2 [P1] storage.ts rejects forged Phase-1 boss_defeated (outcome=pacted) on f3_abyss/f3_fume and out-of-bounds boss_charge_interrupted.phase', () => {
    // 2a. Forged explore-phase save claiming Phase-1 pacted boss_defeated on f3_abyss & f3_fume
    for (const [lead, archId] of [
      ['corrode_abyss', 'f3_abyss'] as const,
      ['corrode_fume', 'f3_fume'] as const,
    ]) {
      let exploreF3 = createRun(20001, {
        starterParty: [
          { speciesId: 'corrode_moss' },
          { speciesId: 'echo_eave' },
          { speciesId: 'ember_candle' },
        ],
        content: CONTENT_PACK,
        maxFloors: 5,
      });
      for (let floor = 1; floor < 3; floor += 1) {
        exploreF3 = step(
          {
            ...exploreF3,
            dungeon: {
              ...exploreF3.dungeon,
              playerPos: exploreF3.dungeon.stairsPos,
              stairsUnlocked: true,
              encounters: exploreF3.dungeon.encounters.map((e) =>
                e.tier === 'boss' ? { ...e, resolved: true } : e,
              ),
            },
          },
          { type: 'interact' },
          CONTENT_PACK,
        );
      }
      const rawBoss = exploreF3.dungeon.encounters.find((e) => e.tier === 'boss' && !e.resolved)!;
      const makeExploreDefeat = (finalPhase: 1 | 2): RunState => ({
        ...exploreF3,
        dungeon: {
          ...exploreF3.dungeon,
          stairsUnlocked: true,
          encounters: exploreF3.dungeon.encounters.map((e) =>
            e.id === rawBoss.id
              ? { ...e, speciesId: lead, resolved: true }
              : { ...e, resolved: true },
          ),
        },
        stats: {
          ...exploreF3.stats,
          battlesWon: 1,
          pactsAttempted: 1,
          pactsSucceeded: 1,
        },
        lastEvents: [
          {
            type: 'boss_defeated',
            bossUid: `boss_${archId}_f3`,
            archetypeId: archId,
            floor: 3,
            finalPhase,
            outcome: 'pacted',
            partyHealAmount: 0,
            relicRewardGranted: false,
          },
        ],
      });
      // Positive control: legitimate Phase-2 pacted boss_defeated passes save validation
      expect(
        saveRunState(makeExploreDefeat(2), new MemoryStorage()).ok,
        `${archId} legitimate Phase-2 pacted boss_defeated must pass save`,
      ).toBe(true);
      // Tamper: forged Phase-1 pacted boss_defeated MUST be rejected
      expect(
        saveRunState(makeExploreDefeat(1), new MemoryStorage()).ok,
        `${archId} forged Phase-1 pacted boss_defeated must fail save`,
      ).toBe(false);
    }

    // 2b. Phase-1 f3_abyss real Turn-3 post-interrupt save: phase = 1 passes (positive control), phase = 2 or 3 rejected
    const abyssStart = enterFloor3Boss(20001, 'corrode_abyss', ['corrode_rust', 'echo_eave', 'seal_jade']);
    // Turn 1: boss telegraphs abyss_deluge at EOT (remainingTurns=2); Turn 2: seal_jade breaks low shield cleanly in Phase 1!
    const abyssT2 = step(abyssStart, { type: 'switch_active', memberIndex: 2 }, CONTENT_PACK);
    const abyssT2Ready: RunState = {
      ...abyssT2,
      battle: {
        ...abyssT2.battle!,
        enemies: abyssT2.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, shield: 8, hp: e.maxHp } : e,
        ),
      },
    };
    const abyssInterrupted = step(abyssT2Ready, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
    expect(abyssInterrupted.battle?.bossState?.phase).toBe(1);
    expect(abyssInterrupted.battle?.bossState?.charge).toBeNull();
    expect(abyssInterrupted.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(true);
    const bossUid = abyssInterrupted.battle!.enemies[0]!.uid;
    expect(
      saveRunState(abyssInterrupted, new MemoryStorage()).ok,
      'f3_abyss Phase-1 save with boss_charge_interrupted.phase=1 must pass',
    ).toBe(true);
    for (const badPhase of [2, 3] as const) {
      const forgedInterrupt: RunState = {
        ...abyssInterrupted,
        lastEvents: abyssInterrupted.lastEvents.map((ev) =>
          ev.type === 'boss_charge_interrupted' ? { ...ev, phase: badPhase } : ev,
        ),
      };
      expect(
        saveRunState(forgedInterrupt, new MemoryStorage()).ok,
        `f3_abyss Phase-1 save with boss_charge_interrupted.phase=${String(badPhase)} must fail`,
      ).toBe(false);
    }
  });

  it('#3 [P1] tactical coach avoids Phase-1 pact-lock contradiction, calls out ready bench charge_lock on f3_fume T2, and drops 破防 at sceneHelpers.ts:1667', () => {
    // 3a. Phase-1 f3_fume with weakness >= 2 (species condition met, phase-locked):
    // coach MUST guide pressing into final phase (终阶) and NOT tell player to stack weakness again!
    const fumeStart = enterFloor3Boss(20001, 'corrode_fume', ['echo_eave', 'echo_well', 'seal_jade']);
    const boss0 = fumeStart.battle!.enemies[0]!;
    const p1WeakMet: RunState = {
      ...fumeStart,
      battle: {
        ...fumeStart.battle!,
        enemies: [{ ...boss0, weakness: 2, shield: 0 }, ...fumeStart.battle!.enemies.slice(1)],
        enemyShieldBroken: true,
        pactFactors: {
          ...fumeStart.battle!.pactFactors,
          weakness: 2,
          conditionMet: false,
        },
      },
    };
    const vmWeakMet = projectRunStateToViewModel(p1WeakMet, { content: CONTENT_PACK });
    const hintWeakMet = resolveBossBattleTacticalHint(p1WeakMet, vmWeakMet, CONTENT_PACK);
    expect(hintWeakMet).not.toBeNull();
    expect(hintWeakMet!.text).toContain('终阶');
    expect(hintWeakMet!.text).not.toContain('请先叠「虚弱」');
    expect(hintWeakMet!.text).not.toContain('破防');

    // 3b. f3_fume Turn 2 (remainingTurns: 2, targetRow: 'back', adds dead, echo_eave active, echo_well/seal_jade bench with ready charge_lock):
    // coach MUST recommend switching to ready bench charge_lock interrupter instead of meatshield rotation!
    const fumeTurn2Base = step(fumeStart, { type: 'use_skill', skillIndex: 1 }, CONTENT_PACK);
    const fumeT2NoAdds: RunState = {
      ...fumeTurn2Base,
      party: {
        ...fumeTurn2Base.party,
        activeIndex: 0,
        members: fumeTurn2Base.party.members.map((m, idx) => ({
          ...m,
          hp: m.maxHp,
          charge: idx === 1 ? 4 : idx === 2 ? 2 : m.charge,
        })),
      },
      battle: {
        ...fumeTurn2Base.battle!,
        enemies: fumeTurn2Base.battle!.enemies.map((e, idx) =>
          idx === 0 ? e : { ...e, hp: 0, shield: 0 },
        ),
      },
    };
    const vmT2 = projectRunStateToViewModel(fumeT2NoAdds, { content: CONTENT_PACK });
    const hintT2 = resolveBossBattleTacticalHint(fumeT2NoAdds, vmT2, CONTENT_PACK);
    expect(hintT2).not.toBeNull();
    expect(hintT2!.text).toMatch(/封能|虚弱|切出/);
    expect(hintT2!.text).not.toContain('调换后排承伤位');

    // 3c. sceneHelpers.ts boss charge counter hint (L1667) must not use modern slang 破防
    const sceneHelpersSrc = readFileSync(resolve(process.cwd(), 'src/scenes/sceneHelpers.ts'), 'utf8');
    expect(sceneHelpersSrc).not.toContain('压盾破防');
  });

  it('#4 [P1] BossStageDirector clamps unleash delayMs to <=800, honors suppressFlash (<3Hz with ExploreScene), and drawBossEntranceWarning clears ◎ target lock pill at 1280x720', () => {
    const dir = new BossStageDirector();
    dir.triggerUltimateUnleashed({
      archetypeId: 'f3_abyss',
      ultimateId: 'abyss_deluge',
      element: 'water',
      totalDamage: 40,
      targetsHit: 3,
      delayMs: 1200,
    });
    // Delay must be clamped to <= 800ms (matching vfx.ts:1602), so after 820ms unleash banner is visible!
    dir.update(820);
    const recDelay = createMockCanvasRec();
    dir.drawOverlay(recDelay.ctx, 1280, 720);
    expect(recDelay.texts.some((t) => t.includes('绝技倾泻'))).toBe(true);

    // Explicit suppressFlash: true must suppress unleash flash even at t=0 in normal mode
    const dirSup = new BossStageDirector();
    dirSup.triggerUltimateUnleashed({
      archetypeId: 'f3_abyss',
      ultimateId: 'abyss_deluge',
      element: 'water',
      totalDamage: 40,
      targetsHit: 3,
      delayMs: 200,
      suppressFlash: true,
    });
    dirSup.update(200);
    expect(
      (dirSup as unknown as { unleash: { suppressFlash: boolean } }).unleash.suppressFlash,
    ).toBe(true);

    // ExploreScene must consult vfx.wouldExceedFlashRateAt before firing boss ultimate flash
    const exploreSrc = readFileSync(resolve(process.cwd(), 'src/scenes/ExploreScene.ts'), 'utf8');
    expect(exploreSrc).toContain('wouldExceedFlashRateAt');

    // Turn-1 entrance warning at 1280x720 must sit strictly above foeFront ◎ target lock pill (drawTargetLockPill pillY = 397)
    // and strictly below arrive banner bottom (<312), aligned with ExploreScene warningTop = 354
    const recWarn = createMockCanvasRec();
    drawBossEntranceWarning(recWarn.ctx, 'f3_fume', 0.5, false, 1280, 720, 1);
    expect(recWarn.minY).toBeGreaterThanOrEqual(324);
    expect(recWarn.maxY).toBeLessThanOrEqual(396);
  });

  it('#5 [P2] liveAdapter formatWhisperForEvent survives sparse null entries in lastEvents and battle.enemies', () => {
    const base = enterFloor3Boss(20001, 'corrode_abyss', ['echo_eave', 'corrode_rust', 'seal_jade']);
    const bossUid = base.battle!.enemies[0]!.uid;
    const sparseInterruptState = {
      ...base,
      battle: {
        ...base.battle!,
        enemies: [null, base.battle!.enemies[0]!] as unknown as RunState['battle'] extends infer B
          ? B extends { enemies: infer E }
            ? E
            : never
          : never,
      },
      lastEvents: [
        null,
        {
          type: 'boss_charge_interrupted',
          bossUid,
          ultimateId: 'abyss_deluge',
          reason: 'shield_break',
          selfDamage: 7,
          weaknessApplied: 2,
          vulnerableApplied: 2,
          phase: 1,
        },
      ] as unknown as RunState['lastEvents'],
    } as RunState;
    expect(() => projectRunStateToViewModel(sparseInterruptState, { content: CONTENT_PACK })).not.toThrow();

    const sparseUltState = {
      ...base,
      lastEvents: [
        null,
        {
          type: 'boss_ultimate_unleashed',
          bossUid,
          ultimateId: 'abyss_deluge',
          element: 'water',
          totalDamage: 48,
          targetsHit: 3,
          phase: 1,
          targetRow: 'all',
        },
      ] as unknown as RunState['lastEvents'],
    } as RunState;
    expect(() => projectRunStateToViewModel(sparseUltState, { content: CONTENT_PACK })).not.toThrow();
  });

  it('#6 [P1] BossStageDirector clears stale prior-turn unleash/interrupt banners on triggerBossDefeated and triggerPhaseChange (live-16792 fix)', () => {
    // 6a. Prior-turn unleash banner (ageMs > 0) MUST clear when boss_defeated triggers
    const dirDefeat = new BossStageDirector();
    dirDefeat.triggerUltimateUnleashed({
      archetypeId: 'f3_fume',
      ultimateId: 'fume_blight',
      element: 'fire',
      totalDamage: 72,
      targetsHit: 2,
    });
    dirDefeat.update(240);
    dirDefeat.triggerBossDefeated({
      isFinalBoss: false,
      outcome: 'slain',
      bossName: '赤瘴荆坛 · 瘴蚀兽',
      rewardSummary: '全队回血 +33 · 获赠「沉香契炉」',
      viewportWidth: 1280,
      viewportHeight: 720,
    });
    dirDefeat.update(120);
    const recDefeat = createMockCanvasRec();
    dirDefeat.drawOverlay(recDefeat.ctx, 1280, 720);
    const defeatText = recDefeat.texts.join(' | ');
    expect(defeatText).toContain('镇守伏诛');
    expect(defeatText).not.toContain('绝技倾泻');

    // 6b. Prior-turn interrupt banner (ageMs > 0) MUST clear when a later turn triggers phase change
    const dirPhase = new BossStageDirector();
    dirPhase.triggerChargeInterrupt({
      ultimateName: '赤瘴狙阵',
      selfDamage: 6,
      vulnerableApplied: 2,
      bossPos: { x: 760, y: 312 },
    });
    dirPhase.update(240);
    dirPhase.triggerPhaseChange({
      fromPhase: 1,
      toPhase: 2,
      phaseTitle: '焦瘴合围',
      detailTag: '护盾 +58 · 速度 +1',
      viewportWidth: 1280,
      viewportHeight: 720,
    });
    dirPhase.update(180);
    const recPhase = createMockCanvasRec();
    dirPhase.drawOverlay(recPhase.ctx, 1280, 720);
    const phaseText = recPhase.texts.join(' | ');
    expect(phaseText).toContain('焦瘴合围');
    expect(phaseText).not.toContain('打断成功');
  });

  it('#7 [P2] boss-capture.ts pauses/resumes rAF perf probe around verifyCanvasNonBlank', () => {
    const captureSrc = readFileSync(resolve(process.cwd(), 'tools/playtest/boss-capture.ts'), 'utf8');
    const idx = captureSrc.indexOf('verifyCanvasNonBlank(livePage)');
    expect(idx).toBeGreaterThan(-1);
    const around = captureSrc.slice(Math.max(0, idx - 220), idx + 220);
    expect(around).toContain('pausePerfRecording');
    expect(around).toContain('resumePerfRecording');
  });
});
