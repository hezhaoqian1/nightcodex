import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONTENT_PACK } from '../../src/data/content-pack';
import { RUN_STORAGE_KEY, loadRunSave, saveRunState, type StorageLike } from '../../src/save/storage';
import { createRun, stateHash, step, type Direction, type DungeonFloor, type Input as SimInput, type RunState, type SimEvent, type StarterCreatureSpec } from '../../src/sim/index';
import {
  LOW_HZ_NON_COMPARABLE_TAG,
  SHOTS_ON_NON_COMPARABLE_TAG,
  attachMeasuredHzToEnvironment,
  isLowHzFramePacing,
  launchManagedChrome,
  resolvePlaytestEnvironment,
  sleep,
  startViteServer,
  type BrowserErrorEvent,
  type CdpPage,
  type ManagedChromeHandle,
  type ViteServerHandle,
} from './cdp';
import { resolveBattleEntranceTimings, waitForAppReady, waitForDomSync } from './playthrough';
import { beginBattleEntry, collectProbeTelemetry, endBattleEntry, getBattleEntryStatus, installPassiveProbe, markGameplayReadyAndAnchor, pausePerfRecording, readDomSnapshot, resumePerfRecording, verifyCanvasNonBlank, type FramePacingSummary, type LongTaskSummary } from './probe';
import { BattleUiMirror, DIR_TO_KEY, bfsPath, computeBattleTabPresses, decideExploreAction, getActiveSkillSlots, getWuXingMatchup, resolveSkillDispatchTargetIndex, type BotActionPlan } from './strategy';

type CaptureBossId = 'f3_abyss' | 'f3_kiln' | 'f3_fume' | 'f5_warden_brazier' | 'f5_abyss_fume';
interface CaptureBossProfile {
  readonly id: CaptureBossId;
  readonly targetFloor: 3 | 5;
  readonly leadSpeciesId: string;
  readonly party: readonly StarterCreatureSpec[];
  readonly openerSpeciesId: string;
  readonly exploreLeadSpeciesId: string;
  readonly requirePhase3: boolean;
  readonly requireSummon: boolean;
  readonly expectedSummonSpeciesId: string | null;
  readonly requireElementShift: boolean;
  readonly shotPrefix: string;
}
const CAPTURE_BOSS_PROFILES: Readonly<Record<CaptureBossId, CaptureBossProfile>> = {
  f3_abyss: {
    id: 'f3_abyss', targetFloor: 3, leadSpeciesId: 'corrode_abyss',
    party: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_rust' }, { speciesId: 'seal_stele' }],
    openerSpeciesId: 'echo_eave', exploreLeadSpeciesId: 'echo_eave',
    requirePhase3: false, requireSummon: true, expectedSummonSpeciesId: 'corrode_silt', requireElementShift: false, shotPrefix: 'boss-f3-abyss',
  },
  f3_kiln: {
    id: 'f3_kiln', targetFloor: 3, leadSpeciesId: 'ember_kiln',
    party: [{ speciesId: 'echo_eave' }, { speciesId: 'echo_well' }, { speciesId: 'seal_jade' }],
    openerSpeciesId: 'echo_eave', exploreLeadSpeciesId: 'seal_jade',
    requirePhase3: false, requireSummon: false, expectedSummonSpeciesId: null, requireElementShift: true, shotPrefix: 'boss-f3-kiln',
  },
  f3_fume: {
    id: 'f3_fume', targetFloor: 3, leadSpeciesId: 'corrode_fume',
    party: [{ speciesId: 'echo_eave' }, { speciesId: 'echo_well' }, { speciesId: 'seal_jade' }],
    openerSpeciesId: 'echo_eave', exploreLeadSpeciesId: 'echo_well',
    requirePhase3: false, requireSummon: true, expectedSummonSpeciesId: 'corrode_moss', requireElementShift: false, shotPrefix: 'boss-f3-fume',
  },
  f5_warden_brazier: {
    id: 'f5_warden_brazier', targetFloor: 5, leadSpeciesId: 'ember_brazier',
    party: [{ speciesId: 'seal_vermilion' }, { speciesId: 'echo_well' }, { speciesId: 'corrode_thorn' }],
    openerSpeciesId: 'seal_vermilion', exploreLeadSpeciesId: 'echo_well',
    requirePhase3: true, requireSummon: true, expectedSummonSpeciesId: 'ember_candle', requireElementShift: true, shotPrefix: 'boss-f5-brazier',
  },
  f5_abyss_fume: {
    id: 'f5_abyss_fume', targetFloor: 5, leadSpeciesId: 'corrode_fume',
    party: [{ speciesId: 'echo_well' }, { speciesId: 'echo_chime' }, { speciesId: 'corrode_mercury' }],
    openerSpeciesId: 'echo_well', exploreLeadSpeciesId: 'echo_well',
    requirePhase3: true, requireSummon: true, expectedSummonSpeciesId: 'corrode_moss', requireElementShift: true, shotPrefix: 'boss-f5-abyss-fume',
  },
};
const DEFAULT_PORT = 16792;
interface BossMilestones { sawCharge: boolean; sawInterrupt: boolean; sawUltimate: boolean; sawPhase2: boolean; sawPhase3: boolean; sawSummon: boolean; sawElementShift: boolean; sawDefeat: boolean; }

function parseArgs(argv: readonly string[], repoRoot: string) {
  let port = DEFAULT_PORT, seed: number | null = null, outDir = path.join(repoRoot, 'docs', 'screens');
  let boss: CaptureBossId = 'f3_abyss';
  let gpu = false, dryRun = false, json = false, help = false;
  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') help = true;
    else if (arg === '--gpu') gpu = true;
    else if (arg === '--dry-run') dryRun = true;
    else if (arg === '--json') json = true;
    else if (arg.startsWith('--port=')) port = Number.parseInt(arg.slice(7), 10);
    else if (arg.startsWith('--seed=')) seed = Number.parseInt(arg.slice(7), 10);
    else if (arg.startsWith('--out-dir=')) outDir = path.resolve(arg.slice(10));
    else if (arg.startsWith('--boss=')) {
      const b = arg.slice(7);
      if (b !== 'f3_abyss' && b !== 'f3_kiln' && b !== 'f3_fume' && b !== 'f5_warden_brazier' && b !== 'f5_abyss_fume') throw new Error(`Unsupported --boss=${b}`);
      boss = b;
    }
    else throw new Error(`Unknown CLI argument: ${arg}`);
  }
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error(`Invalid --port=${String(port)}`);
  if (seed !== null && (!Number.isInteger(seed) || seed < 0)) throw new Error(`Invalid --seed=${String(seed)}`);
  return { port, seed, boss, outDir, gpu, dryRun, json, help };
}

function formatEvent(ev: SimEvent): string | null {
  switch (ev.type) {
    case 'boss_appeared': return `boss_appeared(F${ev.floor},${ev.speciesId})`;
    case 'boss_charge_started': return `boss_charge_started(${ev.ultimateId},rem=${ev.remainingTurns},+sh=${ev.shieldGained},int=${ev.interruptKinds.join('/')})`;
    case 'boss_charge_interrupted': return `boss_charge_interrupted(${ev.ultimateId},${ev.reason},backlash=-${ev.selfDamage},w+${ev.weaknessApplied},v+${ev.vulnerableApplied})`;
    case 'boss_ultimate_unleashed': return `boss_ultimate_unleashed(${ev.ultimateId},dmg=${ev.totalDamage},hits=${ev.targetsHit})`;
    case 'boss_phase_changed': return `boss_phase_changed(${ev.fromPhase}->${ev.toPhase},+sh=${ev.shieldGained},spd+${ev.spdDelta})`;
    case 'boss_summoned': return `boss_summoned(${ev.speciesId},${ev.row},scale=${ev.scaleBp})`;
    case 'boss_element_shifted': return `boss_element_shifted(${ev.fromElement}->${ev.toElement},p=${ev.phase})`;
    case 'boss_defeated': return `boss_defeated(${ev.archetypeId},p=${ev.finalPhase},${ev.outcome},heal=+${ev.partyHealAmount},relic=${String(ev.relicRewardGranted)})`;
    case 'attack_resolved': return `hit(${ev.skillId},dmg=${ev.damage}${ev.blockedByShield > 0 ? `,sh=${ev.blockedByShield}` : ''}${ev.relation !== 'neutral' ? `,${ev.relation}` : ''})`;
    case 'shield_broken': return `shield_broken(${ev.targetUid})`;
    case 'unit_fainted': return `fainted(${ev.side}:${ev.uid})`;
    case 'active_switched': return `switch(${ev.fromIndex}->${ev.toIndex})`;
    case 'heal_resolved': return `heal(+${ev.amount})`;
    case 'status_damage': return `${ev.statusId}_tick(-${ev.damage})`;
    default: return null;
  }
}

function recordBossEvents(
  events: readonly SimEvent[],
  m: BossMilestones,
  expectedSummonSpeciesId: string | null = null,
): { phase2Now: boolean; phase3Now: boolean; defeatedNow: boolean } {
  let phase2Now = false, phase3Now = false, defeatedNow = false;
  for (const ev of events) {
    if (ev.type === 'boss_charge_started') m.sawCharge = true;
    else if (ev.type === 'boss_charge_interrupted') m.sawInterrupt = true;
    else if (ev.type === 'boss_ultimate_unleashed') m.sawUltimate = true;
    else if (ev.type === 'boss_phase_changed' && ev.toPhase === 2) { m.sawPhase2 = true; phase2Now = true; }
    else if (ev.type === 'boss_phase_changed' && ev.toPhase === 3) { m.sawPhase3 = true; phase3Now = true; }
    else if (ev.type === 'boss_summoned' && (expectedSummonSpeciesId === null || ev.speciesId === expectedSummonSpeciesId)) m.sawSummon = true;
    else if (ev.type === 'boss_element_shifted') m.sawElementShift = true;
    else if (ev.type === 'boss_defeated') { m.sawDefeat = true; defeatedNow = true; }
  }
  return { phase2Now, phase3Now, defeatedNow };
}

function scoreBossBattlePreview(
  state: RunState,
  preview: RunState,
  wantsClearAddsNow: boolean,
): { readonly score: number; readonly interruptedNow: boolean } {
  const battle = state.battle;
  if (battle === null) return { score: 0, interruptedNow: false };
  const boss = battle.enemies[0];
  const charging = battle.bossState?.charge ?? null;

  let score = preview.phase === 'gameover' ? -10000 : 0;
  let interruptedNow = false;
  for (const ev of preview.lastEvents) {
    if (ev.type === 'boss_charge_interrupted') {
      score += 2000;
      interruptedNow = true;
    } else if (ev.type === 'boss_ultimate_unleashed') score -= 1200;
    else if (ev.type === 'boss_defeated') score += 1500;
    else if (ev.type === 'boss_phase_changed') score += 500;
    else if (ev.type === 'shield_broken') score += 220;
    else if (ev.type === 'unit_fainted' && ev.side === 'enemy') score += 650;
    else if (ev.type === 'unit_fainted' && ev.side === 'player') score -= 1400;
    else if (ev.type === 'heal_resolved') score += ev.amount * 3;
  }
  if (boss !== undefined && boss.hp > 0) {
    const nb = preview.battle?.enemies[0];
    score +=
      Math.max(0, boss.shield - (nb?.shield ?? 0)) * (charging !== null ? 28 : 8) +
      Math.max(0, boss.hp - (nb?.hp ?? 0)) * 10;
  }
  battle.enemies.forEach((e, i) => {
    if (i > 0 && e.hp > 0) {
      const nextAddHp = preview.battle?.enemies[i]?.hp ?? 0;
      const addDmg = Math.max(0, e.hp - nextAddHp);
      const isHighThreatAdd = e.speciesId === 'ember_candle' || wantsClearAddsNow;
      score += addDmg * (isHighThreatAdd ? 22 : 10);
      if (nextAddHp <= 0) score += isHighThreatAdd ? 500 : 300;
    }
  });
  let hpLost = 0;
  let hpGained = 0;
  state.party.members.forEach((m, idx) => {
    const nextHp = preview.party.members[idx]?.hp ?? 0;
    hpLost += Math.max(0, m.hp - nextHp);
    hpGained += Math.max(0, nextHp - m.hp);
  });
  score -= hpLost * 3;
  score += hpGained * 2;
  return { score, interruptedNow };
}

export function decideBossBattleAction(state: RunState, mirror: BattleUiMirror): BotActionPlan {
  const battle = state.battle;
  if (battle === null) throw new Error('decideBossBattleAction requires active battle');
  const selectedIdx = mirror.resolveSelectedTargetIndex(battle);
  const active = state.party.members[state.party.activeIndex];
  const target = battle.enemies[selectedIdx];
  const boss = battle.enemies[0];
  const charging = battle.bossState?.charge ?? null;

  const pickBench = (): number => {
    let best = -1, bestScore = -Infinity;
    state.party.members.forEach((m, i) => {
      if (i === state.party.activeIndex || m.hp <= 0) return;
      const rel = target !== undefined ? getWuXingMatchup(m.element, target.element) : 'neutral';
      const s = (m.hp / Math.max(1, m.maxHp)) * 100 + (rel === 'advantage' ? 40 : rel === 'disadvantage' ? -25 : 0) + (m.speciesId === 'corrode_rust' && (boss?.shield ?? 0) > 0 ? 35 : 0);
      if (s > bestScore) { bestScore = s; best = i; }
    });
    return best;
  };
  const makeSwitch = (idx: number, tag: string): BotActionPlan => {
    mirror.lastActionWasSwitch = true;
    return { keys: [`Digit${idx + 1}`], simInput: { type: 'switch_active', memberIndex: idx }, reason: `${tag}_${idx + 1}` };
  };

  if (active === undefined || active.hp <= 0) {
    const benchIdx = pickBench();
    if (benchIdx < 0) throw new Error('decideBossBattleAction: no living bench member available');
    return makeSwitch(benchIdx, 'switch_fainted');
  }

  const wantsClearAddsNow =
    charging !== null &&
    charging.interruptKinds.includes('clear_adds') &&
    battle.enemies.some((e, i) => i > 0 && e.hp > 0);
  const livingIndices: number[] = [];
  for (let i = 0; i < battle.enemies.length; i += 1) {
    const foe = battle.enemies[i];
    if (foe != null && Number.isFinite(foe.hp) && foe.hp > 0) livingIndices.push(i);
  }

  let bestPlan: BotActionPlan | null = null;
  let bestNextSelectedIdx = selectedIdx;
  let bestNextManualTarget = mirror.hasManualTargetSelection;
  let bestScore = -Infinity;
  let bestActiveInterruptsNow = false;
  let guardedBestPlan: BotActionPlan | null = null;
  let guardedBestNextSelectedIdx = selectedIdx;
  let guardedBestNextManualTarget = mirror.hasManualTargetSelection;
  let guardedBestScore = -Infinity;

  for (const slot of getActiveSkillSlots(active)) {
    const isTargetIndependent =
      slot.def?.target === 'enemy_all' ||
      slot.def?.target === 'self' ||
      slot.def?.target === 'ally_all' ||
      slot.def?.target === 'ally_active';
    const candidateTargets =
      isTargetIndependent || livingIndices.length <= 1 ? [selectedIdx] : livingIndices;

    for (const desiredTargetIdx of candidateTargets) {
      const targetAttempts: Array<{
        readonly tabCount: number;
        readonly nextManualTarget: boolean;
      }> = [];

      if (isTargetIndependent || livingIndices.length < 2) {
        targetAttempts.push({
          tabCount: 0,
          nextManualTarget: mirror.hasManualTargetSelection,
        });
      } else if (desiredTargetIdx === selectedIdx) {
        targetAttempts.push({
          tabCount: 0,
          nextManualTarget: mirror.hasManualTargetSelection,
        });
        // Mirror `[R105-Play-1]`: when unlocked with `rowTarget === 'back'` and >=2 living foes,
        // evaluate BOTH 0-Tab auto-back-snipe (`nextManualTarget = false`) AND manual-lock via
        // `computeBattleTabPresses` (`1` Tab under front-vs-back divergence, else `livingIndices.length`).
        if (slot.rowTarget === 'back' && !mirror.hasManualTargetSelection) {
          const lockTabCount = computeBattleTabPresses(
            state,
            battle.enemies,
            selectedIdx,
            selectedIdx,
            false,
          );
          if (lockTabCount > 0) {
            targetAttempts.push({
              tabCount: lockTabCount,
              nextManualTarget: true,
            });
          }
        }
      } else {
        const cycleTabCount = computeBattleTabPresses(
          state,
          battle.enemies,
          selectedIdx,
          desiredTargetIdx,
          mirror.hasManualTargetSelection,
        );
        if (cycleTabCount > 0) {
          targetAttempts.push({
            tabCount: cycleTabCount,
            nextManualTarget: true,
          });
        }
      }

      let slotHadLegalZeroTab = false;
      for (const { tabCount, nextManualTarget } of targetAttempts) {
        const isSameTargetBackLock =
          desiredTargetIdx === selectedIdx &&
          slot.rowTarget === 'back' &&
          nextManualTarget &&
          !mirror.hasManualTargetSelection;
        const targetIndex = resolveSkillDispatchTargetIndex({
          ...(slot.rowTarget !== undefined ? { skillRowTarget: slot.rowTarget } : {}),
          selectedTargetIndex: desiredTargetIdx,
          hasManualTargetSelection: nextManualTarget,
        });
        const simInput: SimInput = {
          type: 'use_skill',
          skillIndex: slot.skillIndex,
          ...(targetIndex !== undefined ? { targetIndex } : {}),
        };
        const preview = step(state, simInput, CONTENT_PACK);
        if (preview.lastEvents.some((ev) => ev.type === 'action_ignored')) continue;
        if (tabCount === 0) {
          slotHadLegalZeroTab = true;
        }

        const { score: rawScore, interruptedNow } = scoreBossBattlePreview(
          state,
          preview,
          wantsClearAddsNow,
        );
        // Pressing [Tab] costs 0 turns/HP; keep a small tiebreaker favoring 0-Tab (and fewer Tabs on equal score)
        // without artificially penalizing `[R105-Play-1]` 2-Tab divergence cycles relative to 1-Tab cycles.
        const score = rawScore - (tabCount > 0 ? 2 : 0) - tabCount * 0.01;
        const keys =
          tabCount > 0
            ? [...Array<string>(tabCount).fill('Tab'), slot.keyCode]
            : [slot.keyCode];
        const candidatePlan: BotActionPlan = {
          keys,
          simInput,
          reason:
            tabCount > 0
              ? `tab${tabCount}_cast_${slot.skillId}_${slot.keyCode}`
              : `cast_${slot.skillId}_${slot.keyCode}`,
        };
        // Only spend a manual front-lock on a `rowTarget === 'back'` skill when it is tactically
        // decisive (charging boss, interrupts charge, KOs the locked target, or when 0-Tab auto-snipe
        // was illegal e.g. target-stack payoff like `echo_snap`), so normal turns do not permanently
        // forfeit auto-back-snipe over minor front-shield chip (preserving R8 f3_abyss winrate).
        if (
          isSameTargetBackLock &&
          slotHadLegalZeroTab &&
          charging === null &&
          !interruptedNow &&
          (preview.battle?.enemies[selectedIdx]?.hp ?? 0) > 0
        ) {
          if (score > guardedBestScore) {
            guardedBestScore = score;
            guardedBestNextSelectedIdx = desiredTargetIdx;
            guardedBestNextManualTarget = nextManualTarget;
            guardedBestPlan = candidatePlan;
          }
          continue;
        }
        if (score > bestScore) {
          bestScore = score;
          bestNextSelectedIdx = desiredTargetIdx;
          bestNextManualTarget = nextManualTarget;
          bestActiveInterruptsNow = interruptedNow;
          bestPlan = candidatePlan;
        }
      }
    }
  }

  // Preview-score tactical bench switches against the best skill so we never blindly switch away
  // from an immediate charge interrupt/kill or swap a bench unit into a lethal boss attack.
  if (!mirror.lastActionWasSwitch) {
    const activeHpRatio = active.hp / Math.max(1, active.maxHp);
    const lowActive = activeHpRatio <= 0.42;
    const partyHp = state.party.members.reduce((sum, m) => sum + Math.max(0, m.hp), 0);
    const partyMaxHp = Math.max(1, state.party.members.reduce((sum, m) => sum + Math.max(1, m.maxHp), 0));
    const activeDisadv =
      boss !== undefined &&
      boss.hp > 0 &&
      getWuXingMatchup(active.element, boss.element) === 'disadvantage';
    const considerSwitch =
      lowActive ||
      charging !== null ||
      partyHp / partyMaxHp <= 0.65 ||
      activeDisadv ||
      (battle.bossState?.phase === 2 && active.speciesId === 'seal_stele');

    if (considerSwitch) {
      let bestSwitchIdx = -1;
      let bestSwitchScore = bestScore;
      let bestSwitchTag = 'switch_tactical';
      for (let idx = 0; idx < state.party.members.length; idx += 1) {
        const m = state.party.members[idx];
        if (idx === state.party.activeIndex || m === undefined || m.hp <= 0) continue;
        const afterSwitch = step(state, { type: 'switch_active', memberIndex: idx }, CONTENT_PACK);
        if (
          afterSwitch.phase === 'gameover' ||
          afterSwitch.lastEvents.some((ev) => ev.type === 'action_ignored')
        ) {
          continue;
        }
        let { score } = scoreBossBattlePreview(state, afterSwitch, wantsClearAddsNow);
        score -= 20;
        let tag = 'switch_tactical';
        if (lowActive && m.hp / Math.max(1, m.maxHp) >= 0.5) {
          score += 260;
          tag = 'switch_low_hp';
        }
        if (
          boss !== undefined &&
          boss.hp > 0 &&
          activeDisadv &&
          getWuXingMatchup(m.element, boss.element) === 'advantage'
        ) {
          score += 180;
          tag = 'switch_element_pivot';
        }
        if (
          charging !== null &&
          charging.remainingTurns >= 2 &&
          !bestActiveInterruptsNow &&
          afterSwitch.phase === 'battle' &&
          afterSwitch.battle !== null
        ) {
          const switchedActive = afterSwitch.party.members[afterSwitch.party.activeIndex];
          if (switchedActive !== undefined && switchedActive.hp > 0) {
            const nextLiving: number[] = [];
            for (let ei = 0; ei < afterSwitch.battle.enemies.length; ei += 1) {
              if ((afterSwitch.battle.enemies[ei]?.hp ?? 0) > 0) nextLiving.push(ei);
            }
            const canInterruptNextTurn = getActiveSkillSlots(switchedActive).some((slot) => {
              const isTargetIndep =
                slot.def?.target === 'enemy_all' ||
                slot.def?.target === 'self' ||
                slot.def?.target === 'ally_all' ||
                slot.def?.target === 'ally_active';
              const nextTargets: readonly (number | undefined)[] =
                isTargetIndep || nextLiving.length === 0 ? [undefined] : nextLiving;
              return nextTargets.some((ti) => {
                const nextPreview = step(
                  afterSwitch,
                  {
                    type: 'use_skill',
                    skillIndex: slot.skillIndex,
                    ...(ti !== undefined ? { targetIndex: ti } : {}),
                  },
                  CONTENT_PACK,
                );
                return (
                  nextPreview.phase !== 'gameover' &&
                  nextPreview.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')
                );
              });
            });
            if (canInterruptNextTurn) {
              score += 1800;
              tag = 'switch_lookahead_interrupt';
            }
          }
        }
        if (score > bestSwitchScore) {
          bestSwitchScore = score;
          bestSwitchIdx = idx;
          bestSwitchTag = tag;
        }
      }
      if (bestSwitchIdx >= 0) return makeSwitch(bestSwitchIdx, bestSwitchTag);
    }
  }

  if (bestPlan === null) {
    if (guardedBestPlan !== null) {
      mirror.selectedTargetIndex = guardedBestNextSelectedIdx;
      mirror.hasManualTargetSelection = guardedBestNextManualTarget;
      mirror.lastActionWasSwitch = false;
      return guardedBestPlan;
    }
    const benchIdx = pickBench();
    if (benchIdx >= 0) return makeSwitch(benchIdx, 'switch_fallback');
    const fallbackSlot = getActiveSkillSlots(active)[0];
    if (fallbackSlot !== undefined) {
      const fallbackTargetIndex = resolveSkillDispatchTargetIndex({
        ...(fallbackSlot.rowTarget !== undefined ? { skillRowTarget: fallbackSlot.rowTarget } : {}),
        selectedTargetIndex: selectedIdx,
        hasManualTargetSelection: mirror.hasManualTargetSelection,
      });
      mirror.lastActionWasSwitch = false;
      return {
        keys: [fallbackSlot.keyCode],
        simInput: {
          type: 'use_skill',
          skillIndex: fallbackSlot.skillIndex,
          ...(fallbackTargetIndex !== undefined ? { targetIndex: fallbackTargetIndex } : {}),
        },
        reason: `cast_fallback_${fallbackSlot.skillId}`,
      };
    }
    throw new Error('decideBossBattleAction: no legal skill or living bench member available');
  }
  mirror.selectedTargetIndex = bestNextSelectedIdx;
  mirror.hasManualTargetSelection = bestNextManualTarget;
  mirror.lastActionWasSwitch = false;
  return bestPlan;
}

function nextBfsDir(dungeon: DungeonFloor, x: number, y: number, avoidEnemies = true): Direction | null {
  const t = new Set([`${x},${y}`]);
  const route = (avoidEnemies ? bfsPath(dungeon, dungeon.playerPos, t, true) : null) ?? bfsPath(dungeon, dungeon.playerPos, t, false);
  return route !== null && route.length > 0 ? route[0]! : null;
}

export function prepareFloor3BossCheckpoint(explicitSeed: number | null, bossId: CaptureBossId = 'f3_abyss') {
  const prof = CAPTURE_BOSS_PROFILES[bossId];
  const seeds = explicitSeed !== null ? [explicitSeed] : Array.from({ length: prof.targetFloor >= 5 ? 800 : 300 }, (_, i) => i + 1);
  const maxClimbSteps = prof.targetFloor >= 5 ? 960 : 420;
  const maxBossTurns = prof.requirePhase3 ? 45 : 30;
  const avoidTargetFloorEnemies = true;
  let fallback: { readonly seed: number; readonly preBossState: RunState; readonly entryDir: Direction; readonly runSaveJson: string; readonly dryRunTurns: number; readonly dryRunInterrupted: boolean; readonly dryRunMilestones: BossMilestones } | null = null;

  for (const seed of seeds) {
    let cur = createRun(seed, { starterParty: prof.party, content: CONTENT_PACK, maxFloors: 5, shrineChoiceMode: true, sanctuaryMode: true });
    const mirror = new BattleUiMirror();
    const recentClimbPositions: string[] = [];
    for (let g = 0; g < maxClimbSteps && cur.floor < prof.targetFloor && cur.phase !== 'gameover' && cur.phase !== 'victory'; g += 1) {
      const prevF = cur.floor, prevPhase = cur.phase;
      if (cur.phase === 'battle') {
        cur = step(cur, decideBossBattleAction(cur, mirror).simInput, CONTENT_PACK);
        recentClimbPositions.length = 0;
      } else if (cur.pendingShrineOffer != null || cur.pendingSanctuaryId != null) {
        cur = step(cur, decideExploreAction(cur, { stepsOnFloor: g, battlesOnFloor: 1 }).simInput, CONTENT_PACK);
        recentClimbPositions.length = 0;
      } else {
        const posKey = `${cur.dungeon.playerPos.x},${cur.dungeon.playerPos.y}`;
        const isClimbStalled = recentClimbPositions.includes(posKey);
        recentClimbPositions.push(posKey);
        if (recentClimbPositions.length > 6) recentClimbPositions.shift();
        // For Floor 5 runs: farm F1-F2 (avoid=false) for XP/relics, then avoid hallway mobs on F3-F4 (avoid=true).
        // If stalled/oscillating against a chasing mob or tight corridor, fall back cleanly to avoid=false for this step.
        const avoidClimbEnemies = (prof.targetFloor >= 5 ? cur.floor >= 3 : true) && !isClimbStalled;
        const sanc = prof.targetFloor >= 5 && cur.party.members.some((m) => m.hp < m.maxHp * 0.92) ? cur.dungeon.sanctuaries?.find((s) => !s.used) : undefined;
        const sancDir = sanc !== undefined ? nextBfsDir(cur.dungeon, sanc.pos.x, sanc.pos.y, avoidClimbEnemies) : null;
        const shrine = cur.dungeon.shrines.find((s) => !s.claimed);
        const shrineDir = shrine !== undefined ? nextBfsDir(cur.dungeon, shrine.pos.x, shrine.pos.y, avoidClimbEnemies) : null;
        const floorBoss = !cur.dungeon.stairsUnlocked ? cur.dungeon.encounters.find((e) => e.tier === 'boss' && !e.resolved) : undefined;
        const floorBossDir = floorBoss !== undefined ? nextBfsDir(cur.dungeon, floorBoss.pos.x, floorBoss.pos.y, avoidClimbEnemies) : null;
        if (sancDir !== null) cur = step(cur, { type: 'move', dir: sancDir }, CONTENT_PACK);
        else if (shrineDir !== null) cur = step(cur, { type: 'move', dir: shrineDir }, CONTENT_PACK);
        else if (floorBossDir !== null) cur = step(cur, { type: 'move', dir: floorBossDir }, CONTENT_PACK);
        else if (cur.dungeon.playerPos.x === cur.dungeon.stairsPos.x && cur.dungeon.playerPos.y === cur.dungeon.stairsPos.y && cur.dungeon.stairsUnlocked) cur = step(cur, { type: 'interact' }, CONTENT_PACK);
        else { const dir = nextBfsDir(cur.dungeon, cur.dungeon.stairsPos.x, cur.dungeon.stairsPos.y, avoidClimbEnemies); if (dir === null) break; cur = step(cur, { type: 'move', dir }, CONTENT_PACK); }
      }
      if (cur.floor > prevF || (prevPhase === 'battle' && cur.phase !== 'battle')) {
        mirror.reset();
        recentClimbPositions.length = 0;
      }
    }
    const bossNode = cur.floor === prof.targetFloor && cur.phase === 'explore' ? cur.dungeon.encounters.find((e) => e.tier === 'boss' && !e.resolved && e.speciesId === prof.leadSpeciesId) : undefined;
    if (bossNode === undefined) continue;
    const exploreLeadIdx = cur.party.members.findIndex((m) => m.speciesId === prof.exploreLeadSpeciesId && m.hp > 0);
    if (exploreLeadIdx >= 0 && cur.party.activeIndex !== exploreLeadIdx) cur = step(cur, { type: 'switch_active', memberIndex: exploreLeadIdx }, CONTENT_PACK);

    let preBoss: RunState | null = null, entryDir: Direction | null = null, sim: RunState | null = null;
    const recentTargetPositions: string[] = [];
    for (let g = 0; g < 180 && cur.phase !== 'gameover'; g += 1) {
      if (cur.phase === 'battle') {
        cur = step(cur, decideBossBattleAction(cur, mirror).simInput, CONTENT_PACK);
        if (cur.phase !== 'battle') mirror.reset();
        recentTargetPositions.length = 0;
        continue;
      }
      if (cur.pendingShrineOffer != null || cur.pendingSanctuaryId != null) {
        cur = step(cur, decideExploreAction(cur, { stepsOnFloor: g, battlesOnFloor: 1 }).simInput, CONTENT_PACK);
        recentTargetPositions.length = 0;
        continue;
      }
      const posKey = `${cur.dungeon.playerPos.x},${cur.dungeon.playerPos.y}`;
      const isTargetStalled = recentTargetPositions.includes(posKey);
      recentTargetPositions.push(posKey);
      if (recentTargetPositions.length > 6) recentTargetPositions.shift();
      const avoidTarget = avoidTargetFloorEnemies && !isTargetStalled;

      if (prof.targetFloor >= 5) {
        if (cur.party.members.some((m) => m.hp < m.maxHp * 0.92)) {
          const f5Sanc = cur.dungeon.sanctuaries?.find((s) => !s.used);
          const f5SancDir = f5Sanc !== undefined ? nextBfsDir(cur.dungeon, f5Sanc.pos.x, f5Sanc.pos.y, avoidTarget) : null;
          if (f5SancDir !== null) { cur = step(cur, { type: 'move', dir: f5SancDir }, CONTENT_PACK); continue; }
        }
        const f5Shrine = cur.dungeon.shrines.find((s) => !s.claimed);
        const f5ShrineDir = f5Shrine !== undefined ? nextBfsDir(cur.dungeon, f5Shrine.pos.x, f5Shrine.pos.y, avoidTarget) : null;
        if (f5ShrineDir !== null) { cur = step(cur, { type: 'move', dir: f5ShrineDir }, CONTENT_PACK); continue; }
      }
      const liveBoss = cur.dungeon.encounters.find((e) => e.id === bossNode.id && !e.resolved);
      const dir = liveBoss !== undefined ? nextBfsDir(cur.dungeon, liveBoss.pos.x, liveBoss.pos.y, avoidTarget) : null;
      if (dir === null) break;
      const probeNext = step(cur, { type: 'move', dir }, CONTENT_PACK);
      if (probeNext.phase === 'battle' && probeNext.battle?.bossState?.archetypeId === prof.id) {
        const openerIdx = cur.party.members.findIndex((m) => m.speciesId === prof.openerSpeciesId && m.hp > 0);
        const prepared = openerIdx >= 0 && cur.party.activeIndex !== openerIdx ? step(cur, { type: 'switch_active', memberIndex: openerIdx }, CONTENT_PACK) : cur;
        const entered = step(prepared, { type: 'move', dir }, CONTENT_PACK);
        if (entered.phase === 'battle' && entered.battle?.bossState?.archetypeId === prof.id) {
          preBoss = prepared; entryDir = dir; sim = entered; break;
        }
      }
      cur = probeNext;
    }
    if (preBoss === null || entryDir === null || sim === null || !preBoss.party.members.every((m) => m.hp > 0)) continue;

    const bossMirror = new BattleUiMirror();
    const m: BossMilestones = { sawCharge: false, sawInterrupt: false, sawUltimate: false, sawPhase2: false, sawPhase3: false, sawSummon: false, sawElementShift: false, sawDefeat: false };
    const turnStore = new Map<string, string>();
    const turnMem: StorageLike = { getItem: (k) => turnStore.get(k) ?? null, setItem: (k, v) => { turnStore.set(k, v); }, removeItem: (k) => { turnStore.delete(k); } };
    const assertBossDryRunSaveRoundTrip = (state: RunState, stepTurn: number): void => {
      const saveRes = saveRunState(state, turnMem);
      if (state.phase === 'gameover' || state.phase === 'victory') {
        if (!saveRes.ok && saveRes.reason === 'invalid_phase') {
          return;
        }
        const bs = state.battle?.bossState;
        throw new Error(
          `boss-capture terminal save shape validation failed: bossId=${prof.id} seed=${seed} turn=${state.battle?.turn ?? stepTurn} step=${stepTurn} phase=${state.phase} bossPhase=${bs?.phase ?? 'none'} charge=${bs?.charge?.ultimateId ?? 'null'} turnsSinceCharge=${bs?.turnsSinceCharge ?? 'none'} saveOk=${saveRes.ok} saveReason=${saveRes.ok ? 'none' : saveRes.reason}`,
        );
      }
      const loadRes = saveRes.ok ? loadRunSave(turnMem) : null;
      if (!saveRes.ok || loadRes === null || loadRes.status !== 'ok') {
        const bs = state.battle?.bossState;
        throw new Error(
          `boss-capture save/load validation failed: bossId=${prof.id} seed=${seed} turn=${state.battle?.turn ?? stepTurn} step=${stepTurn} phase=${state.phase} bossPhase=${bs?.phase ?? 'none'} charge=${bs?.charge?.ultimateId ?? 'null'} turnsSinceCharge=${bs?.turnsSinceCharge ?? 'none'} saveOk=${saveRes.ok} saveReason=${saveRes.ok ? 'none' : saveRes.reason} loadStatus=${loadRes?.status ?? 'skipped'}`,
        );
      }
    };
    assertBossDryRunSaveRoundTrip(sim, 0);
    let turns = 0;
    while (sim.phase === 'battle' && turns < maxBossTurns) {
      turns += 1;
      sim = step(sim, decideBossBattleAction(sim, bossMirror).simInput, CONTENT_PACK);
      assertBossDryRunSaveRoundTrip(sim, turns);
      recordBossEvents(sim.lastEvents, m, prof.expectedSummonSpeciesId);
    }
    if (!m.sawCharge || !m.sawPhase2 || (prof.requirePhase3 && !m.sawPhase3) || (prof.requireSummon && !m.sawSummon) || (prof.requireElementShift && !m.sawElementShift) || !m.sawDefeat || sim.phase === 'gameover') continue;

    const store = new Map<string, string>();
    const mem: StorageLike = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => { store.set(k, v); }, removeItem: (k) => { store.delete(k); } };
    if (!saveRunState(preBoss, mem).ok || loadRunSave(mem).status !== 'ok') continue;
    const runSaveJson = mem.getItem(RUN_STORAGE_KEY);
    if (runSaveJson === null) continue;
    const cp = { seed, preBossState: preBoss, entryDir, runSaveJson, dryRunTurns: turns, dryRunInterrupted: m.sawInterrupt, dryRunMilestones: m };
    if (m.sawInterrupt) return cp;
    if (fallback === null) fallback = cp;
  }
  if (fallback !== null) return fallback;
  throw new Error(`No deterministic Floor ${prof.targetFloor} ${prof.leadSpeciesId} victory seed found (seed=${String(explicitSeed)})`);
}

export const prepareBossCheckpoint = prepareFloor3BossCheckpoint;
export const prepareFloor3AbyssCheckpoint = (explicitSeed: number | null) => prepareFloor3BossCheckpoint(explicitSeed, 'f3_abyss');

export interface PausedPerfFramePage {
  waitAnimationFrame(): Promise<void>;
}

export async function runPausedPerfAction<T>(
  page: PausedPerfFramePage,
  action: () => Promise<T>,
  hooks: {
    readonly pause: () => Promise<void>;
    readonly resume: () => Promise<void>;
  },
): Promise<T> {
  await hooks.pause();
  try {
    const result = await action();
    await page.waitAnimationFrame();
    return result;
  } finally {
    try {
      await hooks.resume();
    } catch {
      /* closed */
    }
  }
}

export interface BossCaptureSettleTiming {
  readonly phaseWaitMs: number;
  readonly phase3WaitMs: number;
  readonly defeatWaitMs: number;
}

export function resolveBossCaptureSettleMs(params: {
  readonly phase2Now: boolean;
  readonly phase3Now: boolean;
  readonly defeatedNow: boolean;
  readonly hasEotKill: boolean;
}): BossCaptureSettleTiming {
  const sameTurnDoublePhase = params.phase2Now && params.phase3Now;
  return {
    // Coalesced same-turn P1->P2->P3 staggers the P2->P3 banner by 260ms after attack impact;
    // wait 420ms so phase.png captures the coalesced phase banner & 五行转相 badge cleanly instead of mid-projectile.
    phaseWaitMs: sameTurnDoublePhase ? 420 : 260,
    phase3WaitMs: sameTurnDoublePhase ? 100 : 260,
    // Multi-beat EOT / switch-kill defeats delay bossDefeatCueDelayMs (~260-480ms); wait 580ms so defeat.png captures
    // both the slain boss fade and the climax victory banner.
    defeatWaitMs: params.hasEotKill ? 580 : 420,
  };
}

export interface BossCaptureTelemetryError {
  readonly source: string;
  readonly message: string;
  readonly detail?: string;
  readonly timestampMs: number;
}

export interface BossCaptureTelemetryInput {
  readonly errors?: readonly BossCaptureTelemetryError[] | null;
  readonly framePacing?: Partial<FramePacingSummary> | null;
  readonly longTasks?: Partial<LongTaskSummary> | null;
  readonly resumeTimeoutCount?: number | null;
}

export interface BossCaptureTelemetryGateOptions {
  readonly gpu: boolean;
}

export interface BossCaptureTelemetryGateResult {
  readonly ok: boolean;
  readonly p99Pass: boolean;
  readonly longTaskPass: boolean;
  readonly longTasksSupported: boolean;
  readonly gameplayLongTasks: number | null;
  readonly gameplayLongTaskMaxMs: number | null;
  readonly resumeTimeoutCount: number | null;
  readonly consoleErrors: readonly BrowserErrorEvent[];
  readonly pageErrors: readonly BrowserErrorEvent[];
  readonly probeErrors: readonly BrowserErrorEvent[];
  readonly otherErrors: readonly BossCaptureTelemetryError[];
  readonly telemetryErrors: readonly string[];
}

function isFiniteNonNeg(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0;
}

function isFiniteNonNegInt(v: unknown): v is number {
  return isFiniteNonNeg(v) && Number.isInteger(v);
}

/**
 * Fail-closed telemetry verdict for `boss-capture.ts`:
 * - Surfaces `'probe-error'` and any unclassified error sources (never silently dropped).
 * - Requires `longTasks.supported === true` plus finite `gameplayCount === 0` and
 *   `gameplayMaxMs === 0` so an unsupported/broken/malformed LongTask observer can NEVER pass.
 * - Enforces frame pacing (`gpu`: `maxFrameMs <= 100`; canonical software: `p99Ms <= 17`,
 *   `over50ms === 0`, `effectiveHz >= 50`) and `resumeTimeoutCount === 0`.
 */
export function evaluateBossCaptureTelemetryGate(
  telemetry: BossCaptureTelemetryInput | null | undefined,
  options: BossCaptureTelemetryGateOptions,
): BossCaptureTelemetryGateResult {
  const consoleErrors: BrowserErrorEvent[] = [];
  const pageErrors: BrowserErrorEvent[] = [];
  const probeErrors: BrowserErrorEvent[] = [];
  const otherErrors: BossCaptureTelemetryError[] = [];
  const telemetryErrors: string[] = [];

  let errorsArrayValid = true;
  if (telemetry == null || !Array.isArray(telemetry.errors)) {
    errorsArrayValid = false;
    telemetryErrors.push(
      'boss-capture telemetry missing or malformed errors array — cannot verify 0 browser/probe errors',
    );
  } else {
    for (const err of telemetry.errors) {
      if (err == null || typeof err !== 'object') {
        errorsArrayValid = false;
        telemetryErrors.push('boss-capture telemetry contains malformed error entry');
        continue;
      }
      if (err.source === 'console-error' || err.source === 'log-error') {
        consoleErrors.push({
          source: err.source,
          message: err.message,
          ...(err.detail !== undefined ? { detail: err.detail } : {}),
          timestampMs: err.timestampMs,
        });
      } else if (
        err.source === 'runtime-exception' ||
        err.source === 'window-error' ||
        err.source === 'unhandledrejection'
      ) {
        pageErrors.push({
          source: err.source,
          message: err.message,
          ...(err.detail !== undefined ? { detail: err.detail } : {}),
          timestampMs: err.timestampMs,
        });
      } else if (err.source === 'probe-error') {
        const probeErr: BrowserErrorEvent = {
          source: 'probe-error',
          message: err.message,
          ...(err.detail !== undefined ? { detail: err.detail } : {}),
          timestampMs: err.timestampMs,
        };
        probeErrors.push(probeErr);
        telemetryErrors.push(
          `probe-error: ${probeErr.message}${probeErr.detail ? ` (${probeErr.detail})` : ''}`,
        );
      } else {
        otherErrors.push(err);
        telemetryErrors.push(
          `unclassified telemetry error (${String(err.source)}): ${String(err.message)}${err.detail ? ` (${err.detail})` : ''}`,
        );
      }
    }
  }

  let longTasksSupported = false;
  let gameplayLongTasks: number | null = null;
  let gameplayLongTaskMaxMs: number | null = null;
  const lt = telemetry?.longTasks;
  if (lt == null || typeof lt !== 'object') {
    telemetryErrors.push(
      'LongTask telemetry missing or malformed — cannot verify 0 gameplay LongTasks',
    );
  } else {
    longTasksSupported = lt.supported === true;
    if (!longTasksSupported) {
      telemetryErrors.push(
        `LongTask observer unsupported or failed (supported=${String(lt.supported)}) — cannot verify 0 gameplay LongTasks`,
      );
    }
    if (isFiniteNonNegInt(lt.gameplayCount)) {
      gameplayLongTasks = lt.gameplayCount;
    } else {
      telemetryErrors.push(
        `LongTask gameplayCount missing or invalid (${String(lt.gameplayCount)}) — cannot verify 0 gameplay LongTasks`,
      );
    }
    if (isFiniteNonNeg(lt.gameplayMaxMs)) {
      gameplayLongTaskMaxMs = lt.gameplayMaxMs;
    } else {
      telemetryErrors.push(
        `LongTask gameplayMaxMs missing or invalid (${String(lt.gameplayMaxMs)}) — cannot verify 0 gameplay LongTasks`,
      );
    }
    if (gameplayLongTasks !== null && gameplayLongTasks > 0) {
      telemetryErrors.push(
        `Detected ${gameplayLongTasks} gameplay LongTask(s) (max=${gameplayLongTaskMaxMs !== null ? `${gameplayLongTaskMaxMs}ms` : String(lt.gameplayMaxMs)})`,
      );
    } else if (
      gameplayLongTasks === 0 &&
      gameplayLongTaskMaxMs !== null &&
      gameplayLongTaskMaxMs > 0
    ) {
      telemetryErrors.push(
        `Inconsistent LongTask telemetry: gameplayCount=0 but gameplayMaxMs=${gameplayLongTaskMaxMs}ms > 0`,
      );
    }
  }

  const longTaskPass =
    longTasksSupported &&
    gameplayLongTasks === 0 &&
    gameplayLongTaskMaxMs === 0 &&
    probeErrors.length === 0 &&
    errorsArrayValid;

  let resumeTimeoutCount: number | null = 0;
  const rawResumeTimeoutCount = telemetry?.resumeTimeoutCount;
  if (rawResumeTimeoutCount !== undefined) {
    if (isFiniteNonNegInt(rawResumeTimeoutCount)) {
      resumeTimeoutCount = rawResumeTimeoutCount;
      if (rawResumeTimeoutCount > 0) {
        telemetryErrors.push(
          `Probe pause-resume rAF drain timed out ${rawResumeTimeoutCount} time(s)`,
        );
      }
    } else {
      resumeTimeoutCount = null;
      telemetryErrors.push(`Invalid resumeTimeoutCount (${String(rawResumeTimeoutCount)})`);
    }
  }
  const resumeTimeoutPass = resumeTimeoutCount === 0;

  let framePacingPass = false;
  const fp = telemetry?.framePacing;
  if (fp == null || typeof fp !== 'object') {
    telemetryErrors.push('Frame pacing telemetry missing or malformed');
  } else if (options.gpu) {
    const framesOk = isFiniteNonNegInt(fp.totalFrames) && fp.totalFrames > 0;
    const maxFrameOk = isFiniteNonNeg(fp.maxFrameMs) && fp.maxFrameMs <= 100;
    framePacingPass = framesOk && maxFrameOk;
    if (!framesOk) {
      telemetryErrors.push(`Unmeasured GPU frame pacing (totalFrames=${String(fp.totalFrames)})`);
    }
    if (!maxFrameOk) {
      telemetryErrors.push(`GPU frame pacing failed (maxFrameMs=${String(fp.maxFrameMs)} > 100ms)`);
    }
  } else {
    const framesOk = isFiniteNonNegInt(fp.totalFrames) && fp.totalFrames > 0;
    const p99Ok = isFiniteNonNeg(fp.p99Ms) && fp.p99Ms <= 17;
    const over50Ok = isFiniteNonNegInt(fp.over50ms) && fp.over50ms === 0;
    const hzOk = isFiniteNonNeg(fp.effectiveHz) && fp.effectiveHz >= 50;
    framePacingPass = framesOk && p99Ok && over50Ok && hzOk;
    if (!framesOk) {
      telemetryErrors.push(
        `Unmeasured canonical frame pacing (totalFrames=${String(fp.totalFrames)})`,
      );
    }
    if (!p99Ok) {
      telemetryErrors.push(`Canonical frame pacing failed (p99Ms=${String(fp.p99Ms)} > 17ms)`);
    }
    if (!over50Ok) {
      telemetryErrors.push(`Canonical frame pacing had >50ms frames (over50ms=${String(fp.over50ms)})`);
    }
    if (!hzOk) {
      telemetryErrors.push(
        `Canonical 60Hz requirement violated (effectiveHz=${String(fp.effectiveHz)}Hz < 50Hz)`,
      );
    }
  }

  const p99Pass = framePacingPass && longTaskPass && resumeTimeoutPass;
  const ok =
    p99Pass &&
    longTaskPass &&
    errorsArrayValid &&
    consoleErrors.length === 0 &&
    pageErrors.length === 0 &&
    probeErrors.length === 0 &&
    otherErrors.length === 0;

  return {
    ok,
    p99Pass,
    longTaskPass,
    longTasksSupported,
    gameplayLongTasks,
    gameplayLongTaskMaxMs,
    resumeTimeoutCount,
    consoleErrors,
    pageErrors,
    probeErrors,
    otherErrors,
    telemetryErrors,
  };
}

export function formatBossCaptureRafLine(params: {
  readonly fp: FramePacingSummary;
  readonly gpu: boolean;
  readonly p99Pass: boolean;
  readonly longTasksSupported: boolean;
  readonly gameplayLongTasks: number | null;
  readonly longTaskPass: boolean;
  readonly resumeTimeoutCount: number | null;
  readonly screenshotsEnabled: boolean;
}): string {
  const { fp, gpu, p99Pass, longTasksSupported, gameplayLongTasks, longTaskPass, resumeTimeoutCount, screenshotsEnabled } = params;
  const gateTag = gpu ? `gpu<=100ms:${String(p99Pass)}` : `<=17ms:${String(p99Pass)}`;
  const longTaskSuffix = longTasksSupported ? '' : ' [UNSUPPORTED]';
  const lowHzSuffix = isLowHzFramePacing(fp) ? ` ${LOW_HZ_NON_COMPARABLE_TAG}` : '';
  const shotsSuffix = screenshotsEnabled ? ` ${SHOTS_ON_NON_COMPARABLE_TAG}` : '';
  return `rAF: frames=${fp.totalFrames} hz=${fp.effectiveHz}Hz median=${fp.medianMs}ms p95=${fp.p95Ms}ms p99=${fp.p99Ms}ms (${gateTag}) max=${fp.maxFrameMs}ms >20ms=${fp.over20ms} >50ms=${fp.over50ms} longTasks=${String(gameplayLongTasks)}${longTaskSuffix} (pass=${String(longTaskPass)}) resumeTimeouts=${resumeTimeoutCount}${lowHzSuffix}${shotsSuffix}`;
}

async function main(): Promise<void> {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const opts = parseArgs(process.argv.slice(2), repoRoot);
  const prof = CAPTURE_BOSS_PROFILES[opts.boss];
  if (opts.help) { console.log('Usage: node --import ./tools/balance/ts-loader.mjs tools/playtest/boss-capture.ts [--boss=f3_abyss|f3_kiln|f3_fume|f5_warden_brazier|f5_abyss_fume] [--port=16792] [--seed=<int>] [--out-dir=docs/screens] [--gpu] [--dry-run] [--json]'); return; }
  const cp = prepareFloor3BossCheckpoint(opts.seed, opts.boss);
  if (opts.dryRun) { console.log(JSON.stringify({ ok: true, dryRun: true, boss: prof.id, floor: prof.targetFloor, seed: cp.seed, entryDir: cp.entryDir, dryRunTurns: cp.dryRunTurns, dryRunInterrupted: cp.dryRunInterrupted, milestones: cp.dryRunMilestones, preBossHash: stateHash(cp.preBossState) }, null, 2)); return; }

  let vite: ViteServerHandle | null = null, chrome: ManagedChromeHandle | null = null, page: CdpPage | null = null;
  const ac = new AbortController();
  const onSig = (): void => { ac.abort(); };
  process.once('SIGINT', onSig); process.once('SIGTERM', onSig);

  try {
    vite = await startViteServer({ repoRoot, port: opts.port, signal: ac.signal });
    chrome = await launchManagedChrome({ disableGpu: !opts.gpu, signal: ac.signal });
    const baseEnvironment = resolvePlaytestEnvironment({
      repoRoot,
      chromeVersion: chrome.chromeVersion,
      gpuDisabled: chrome.gpuDisabled,
      viewport: '1280x720',
      devicePixelRatio: 1,
    });
    page = await chrome.browser.createIsolatedPage({ width: 1280, height: 720 });
    const livePage = page;
    const desyncErrors: string[] = [];
    const captureRawShot = async (name: string): Promise<string> => {
      const outPath = path.join(opts.outDir, name);
      await livePage.captureScreenshot(outPath);
      const size = fs.existsSync(outPath) ? fs.statSync(outPath).size : 0;
      if (size <= 2048) desyncErrors.push(`screenshot ${name} too small (${size}B <= 2048B)`);
      return outPath;
    };
    const shot = async (name: string): Promise<string> =>
      runPausedPerfAction(livePage, () => captureRawShot(name), {
        pause: () => pausePerfRecording(livePage),
        resume: () => resumePerfRecording(livePage),
      });

    await installPassiveProbe(livePage);
    await livePage.setReducedMotionMedia(false);
    await livePage.addScriptOnNewDocument(`if (location.origin === ${JSON.stringify(vite.url)} && !localStorage.getItem(${JSON.stringify(RUN_STORAGE_KEY)})) { localStorage.setItem(${JSON.stringify(RUN_STORAGE_KEY)}, ${JSON.stringify(cp.runSaveJson)}); }`);
    await livePage.navigate(`${vite.url}/?resume=1`);
    await waitForAppReady(livePage);
    await sleep(60);

    let shadow = cp.preBossState;
    desyncErrors.push(...(await waitForDomSync(livePage, shadow, { checkCoords: true, context: `boss-f${prof.targetFloor}-boot` })).errors);
    const gameplayAnchored = await markGameplayReadyAndAnchor(livePage);
    if (!gameplayAnchored) desyncErrors.push(`boss-f${prof.targetFloor}-boot: markGameplayReadyAndAnchor timed out`);

    shadow = step(shadow, { type: 'move', dir: cp.entryDir }, CONTENT_PACK);
    const timing = resolveBattleEntranceTimings('normal', true);
    await beginBattleEntry(livePage, timing.expectedTotalMs, timing.exactHudThresholdMs, {
      floor: shadow.floor, isBoss: true, speciesId: shadow.battle?.enemies[0]?.speciesId ?? prof.leadSpeciesId, expectedInputUnlockMs: timing.expectedInputUnlockMs,
    });
    await livePage.pressKey(DIR_TO_KEY[cp.entryDir]);

    const shots: Record<'entrance' | 'charge' | 'phase' | 'phase3' | 'defeat', string | null> = { entrance: null, charge: null, phase: null, phase3: null, defeat: null };
    let entranceTimedOut = true;
    for (const deadline = Date.now() + 7000; Date.now() < deadline;) {
      const st = await getBattleEntryStatus(livePage);
      if (st.readyForInput) { entranceTimedOut = false; break; }
      await sleep(25);
    }
    if (entranceTimedOut) desyncErrors.push('boss-enter: timed out waiting for battle entrance readyForInput');
    await endBattleEntry(livePage);
    let canvasNonBlank = false;
    shots.entrance = await runPausedPerfAction(
      livePage,
      async () => {
        const outPath = await captureRawShot(`${prof.shotPrefix}-entrance.png`);
        canvasNonBlank = await verifyCanvasNonBlank(livePage);
        return outPath;
      },
      { pause: () => pausePerfRecording(livePage), resume: () => resumePerfRecording(livePage) },
    );
    if (!canvasNonBlank) desyncErrors.push('boss-enter: canvas detected blank');
    desyncErrors.push(...(await waitForDomSync(livePage, shadow, { checkCoords: false, checkBindingChance: true, context: 'boss-enter' })).errors);

    const mirror = new BattleUiMirror();
    const milestones: BossMilestones = { sawCharge: false, sawInterrupt: false, sawUltimate: false, sawPhase2: false, sawPhase3: false, sawSummon: false, sawElementShift: false, sawDefeat: false };
    const turns: Array<{ readonly turn: number; readonly action: string; readonly keys: readonly string[]; readonly bossPhase: number; readonly bossHp: number; readonly bossMaxHp: number; readonly bossShield: number; readonly chargeActive: boolean; readonly events: readonly string[] }> = [];
    const maxLiveTurns = prof.requirePhase3 ? 45 : 30;

    for (let i = 0; i < maxLiveTurns && shadow.phase === 'battle'; i += 1) {
      if (shots.charge === null && shadow.battle?.bossState?.charge != null) shots.charge = await shot(`${prof.shotPrefix}-charge.png`);
      const turnNum = shadow.battle?.turn ?? i + 1;
      const plan = decideBossBattleAction(shadow, mirror);
      for (const key of plan.keys) { await livePage.pressKey(key); await livePage.waitAnimationFrame(); }
      shadow = step(shadow, plan.simInput, CONTENT_PACK);

      const { phase2Now, phase3Now, defeatedNow } = recordBossEvents(shadow.lastEvents, milestones, prof.expectedSummonSpeciesId);
      const b = shadow.battle?.enemies[0];
      turns.push({
        turn: turnNum, action: plan.reason, keys: plan.keys, bossPhase: shadow.battle?.bossState?.phase ?? (milestones.sawPhase3 ? 3 : milestones.sawPhase2 ? 2 : 1),
        bossHp: b?.hp ?? 0, bossMaxHp: b?.maxHp ?? 0, bossShield: b?.shield ?? 0, chargeActive: shadow.battle?.bossState?.charge != null,
        events: shadow.lastEvents.map(formatEvent).filter((s): s is string => s !== null),
      });
      const hasEotKill =
        defeatedNow &&
        (shadow.lastEvents.some(
          (ev) =>
            ev.type === 'status_damage' ||
            ev.type === 'active_switched' ||
            ev.type === 'boss_charge_interrupted',
        ) ||
          shadow.lastEvents.filter((ev) => ev.type === 'attack_resolved').length >= 2);
      const settle = resolveBossCaptureSettleMs({ phase2Now, phase3Now, defeatedNow, hasEotKill });
      if (phase2Now && shots.phase === null) { await sleep(settle.phaseWaitMs); shots.phase = await shot(`${prof.shotPrefix}-phase.png`); }
      if (phase3Now && shots.phase3 === null) { await sleep(settle.phase3WaitMs); shots.phase3 = await shot(`${prof.shotPrefix}-phase3.png`); }
      if (defeatedNow && shots.defeat === null) { await sleep(settle.defeatWaitMs); shots.defeat = await shot(`${prof.shotPrefix}-defeat.png`); }
      if (shadow.phase === 'battle') {
        const syncedTargetIdx =
          shadow.battle !== null && mirror.hasManualTargetSelection
            ? mirror.resolveSelectedTargetIndex(shadow.battle)
            : undefined;
        desyncErrors.push(
          ...(
            await waitForDomSync(livePage, shadow, {
              checkCoords: false,
              checkBindingChance: true,
              ...(syncedTargetIdx !== undefined ? { selectedTargetIndex: syncedTargetIdx } : {}),
              context: `turn#${turnNum}`,
            })
          ).errors,
        );
        await sleep(220);
      }
    }

    if (shadow.phase === 'explore') {
      for (const deadline = Date.now() + 4500; Date.now() < deadline;) { const dom = await readDomSnapshot(livePage); if (!dom.minimapHidden && !dom.bindingBarVisible) break; await sleep(30); }
      desyncErrors.push(...(await waitForDomSync(livePage, shadow, { checkCoords: true, context: 'boss-post-victory' })).errors);
    }

    const telemetry = await collectProbeTelemetry(livePage);
    const telemetryGate = evaluateBossCaptureTelemetryGate(telemetry, { gpu: opts.gpu });
    const {
      consoleErrors,
      pageErrors,
      probeErrors,
      otherErrors,
      telemetryErrors,
      p99Pass,
      longTaskPass,
      longTasksSupported,
      gameplayLongTasks,
      resumeTimeoutCount,
    } = telemetryGate;
    const fp = telemetry.framePacing;
    const environment = attachMeasuredHzToEnvironment(
      baseEnvironment,
      Number.isFinite(fp.effectiveHz) && fp.effectiveHz > 0 ? fp.effectiveHz : null,
    );
    const requiredShotKeys: readonly ('entrance' | 'charge' | 'phase' | 'phase3' | 'defeat')[] = prof.requirePhase3
      ? ['entrance', 'charge', 'phase', 'phase3', 'defeat']
      : ['entrance', 'charge', 'phase', 'defeat'];
    const shotsValid = requiredShotKeys.every((k) => {
      const p = shots[k];
      return p !== null && fs.existsSync(p) && fs.statSync(p).size > 2048;
    });
    const ok = telemetryGate.ok && desyncErrors.length === 0 &&
      canvasNonBlank && !entranceTimedOut && shotsValid &&
      milestones.sawCharge && milestones.sawInterrupt && milestones.sawPhase2 &&
      (!prof.requirePhase3 || milestones.sawPhase3) &&
      (!prof.requireSummon || milestones.sawSummon) &&
      (!prof.requireElementShift || milestones.sawElementShift) &&
      milestones.sawDefeat &&
      shots.entrance !== null && shots.charge !== null && shots.phase !== null && (!prof.requirePhase3 || shots.phase3 !== null) && shots.defeat !== null;
    const report = {
      ok, boss: prof.id, floor: prof.targetFloor, port: opts.port, seed: cp.seed,
      environment, screenshotsEnabled: true,
      party: shadow.party.members.map((m) => `${m.speciesId}(${m.hp}/${m.maxHp})`),
      relics: shadow.relics.map((r) => r.id), finalPhase: shadow.phase, finalStateHash: stateHash(shadow),
      canvasNonBlank, entranceTimedOut, shotsValid, milestones, screenshots: shots,
      framePacing: fp, longTasks: telemetry.longTasks, longTasksSupported, longTaskPass, resumeTimeoutCount, p99Pass,
      consoleErrors, pageErrors, probeErrors, otherErrors, telemetryErrors, desyncErrors, turns,
    };

    if (!opts.json) {
      console.log(`=== Nightcodex Floor ${prof.targetFloor} Boss (${prof.id}) Live Capture [${ok ? 'PASS' : 'FAIL'}] ===`);
      console.log(`seed=${report.seed} port=${report.port} party=[${report.party.join(', ')}] relics=[${report.relics.join(', ')}]`);
      console.log(formatBossCaptureRafLine({ fp, gpu: opts.gpu, p99Pass, longTasksSupported, gameplayLongTasks, longTaskPass, resumeTimeoutCount, screenshotsEnabled: report.screenshotsEnabled }));
      console.log(`errors: console=${consoleErrors.length} page=${pageErrors.length} probe=${probeErrors.length} other=${otherErrors.length} desync=${desyncErrors.length}`);
      for (const errMsg of telemetryErrors) console.log(`  ! [telemetry] ${errMsg}`);
      for (const t of turns) console.log(`  T${t.turn} [${t.keys.join('+')} ${t.action}] P${t.bossPhase} boss=${t.bossHp}/${t.bossMaxHp} sh=${t.bossShield}${t.chargeActive ? ' [CHARGING]' : ''} :: ${t.events.join(' | ')}`);
      console.log(`shots: entrance=${String(shots.entrance)} charge=${String(shots.charge)} phase=${String(shots.phase)}${prof.requirePhase3 ? ` phase3=${String(shots.phase3)}` : ''} defeat=${String(shots.defeat)}`);
    }
    console.log(JSON.stringify(report, null, 2));
    if (!ok) process.exitCode = 1;
  } finally {
    process.removeListener('SIGINT', onSig); process.removeListener('SIGTERM', onSig);
    if (page !== null) try { await page.close(); } catch { /* ignore */ }
    if (chrome !== null) try { await chrome.close(); } catch { /* ignore */ }
    if (vite !== null) try { await vite.stop(); } catch { /* ignore */ }
  }
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err: unknown) => { console.error(err instanceof Error ? err.stack ?? err.message : String(err)); process.exitCode = 1; });
}
