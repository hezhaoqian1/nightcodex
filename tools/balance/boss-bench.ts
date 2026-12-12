import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONTENT_PACK } from '../../src/data/content-pack';
import {
  createRun, stateHash, step,
  type CreatureInstance, type Direction, type EncounterNode,
  type Input as SimInput, type RunState, type SimEvent, type SkillDef,
} from '../../src/sim/index';

export type BossCaseId = 'f3_abyss' | 'f3_kiln' | 'f3_fume' | 'f5_warden_brazier' | 'f5_edict' | 'f5_abyss_fume' | 'f5_abyss';
export type BenchProfileId = 'blind' | 'typical' | 'counter';

export interface BossCaseDef {
  readonly id: BossCaseId; readonly floor: 3 | 5; readonly leadSpeciesId: string;
  readonly counterParty: readonly [string, string, string]; readonly counterRelics: readonly string[];
}

export interface BossBenchOptions {
  readonly runs?: number; readonly seed?: number;
  readonly bossIds?: readonly BossCaseId[]; readonly profiles?: readonly BenchProfileId[];
  readonly relicSynergyMode?: boolean;
}

interface BossBenchMetrics {
  readonly wins: number; readonly losses: number; readonly timeouts: number;
  readonly winRate: number; readonly avgTurns: number;
  readonly avgPartyDamage: number; readonly avgPartyFainted: number;
  readonly ultimatesTelegraphed: number; readonly ultimatesInterrupted: number; readonly ultimatesUnleashed: number;
  readonly interruptRate: number;
}

export interface BossBenchRow extends BossBenchMetrics {
  readonly bossId: BossCaseId; readonly floor: 3 | 5; readonly leadSpeciesId: string;
  readonly profile: BenchProfileId; readonly fights: number;
  readonly phase2Rate: number; readonly phase3Rate: number; readonly rowStateHash: string;
}

export interface BossBenchSummary extends BossBenchMetrics {
  readonly totalFights: number; readonly f5Fights: number;
  readonly phase2ReachRate: number; readonly phase3ReachRate: number;
}

export interface BossBenchReport {
  readonly seed: number; readonly runsPerCase: number;
  readonly bossIds: readonly BossCaseId[]; readonly profiles: readonly BenchProfileId[];
  readonly rows: readonly BossBenchRow[]; readonly summary: BossBenchSummary; readonly reportHash: string;
}

type LoadoutSpec = { readonly party: readonly string[]; readonly relics: readonly string[] };
type BossEventAcc = { p2: boolean; p3: boolean; tele: number; inter: number; unl: number };

export const DEFAULT_RUNS = 20;
export const DEFAULT_SEED = 20001;
export const MAX_BATTLE_TURNS = 60;
export const BENCH_PROFILES: readonly BenchProfileId[] = ['blind', 'typical', 'counter'];

export const BOSS_CASES: readonly BossCaseDef[] = [
  { id: 'f3_abyss', floor: 3, leadSpeciesId: 'corrode_abyss', counterParty: ['corrode_salt', 'corrode_rust', 'echo_well'], counterRelics: ['relic_ruin_pestle', 'relic_watch_buckler', 'relic_night_oil_lamp'] },
  { id: 'f3_kiln', floor: 3, leadSpeciesId: 'ember_kiln', counterParty: ['corrode_thorn', 'seal_jade', 'echo_well'], counterRelics: ['relic_wither_staff', 'relic_watch_buckler', 'relic_night_oil_lamp'] },
  { id: 'f3_fume', floor: 3, leadSpeciesId: 'corrode_fume', counterParty: ['ember_phosphor', 'corrode_rust', 'echo_well'], counterRelics: ['relic_abyss_inkstone', 'relic_watch_buckler', 'relic_night_oil_lamp'] },
  { id: 'f5_warden_brazier', floor: 5, leadSpeciesId: 'ember_brazier', counterParty: ['seal_vermilion', 'echo_well', 'corrode_thorn'], counterRelics: ['relic_cinder_flint', 'relic_watch_buckler', 'relic_night_oil_lamp'] },
  { id: 'f5_edict', floor: 5, leadSpeciesId: 'seal_edict', counterParty: ['corrode_thorn', 'seal_jade', 'ember_beacon'], counterRelics: ['relic_wither_staff', 'relic_jade_pendant', 'relic_night_oil_lamp'] },
  { id: 'f5_abyss_fume', floor: 5, leadSpeciesId: 'corrode_fume', counterParty: ['echo_tide', 'echo_chime', 'corrode_mercury'], counterRelics: ['relic_abyss_inkstone', 'relic_watch_buckler', 'relic_night_oil_lamp'] },
  { id: 'f5_abyss', floor: 5, leadSpeciesId: 'corrode_abyss', counterParty: ['seal_edict', 'corrode_rust', 'ember_phosphor'], counterRelics: ['relic_ruin_pestle', 'relic_jade_pendant', 'relic_night_oil_lamp'] },
];

const BLIND_LOADOUT: LoadoutSpec = { party: ['echo_eave', 'corrode_moss', 'ember_candle'], relics: [] };
const TYPICAL_F3: LoadoutSpec = { party: ['echo_eave', 'seal_stele', 'corrode_rust'], relics: ['relic_watch_buckler', 'relic_jade_pendant'] };
const TYPICAL_F5: LoadoutSpec = { party: ['seal_edict', 'corrode_rust', 'ember_phosphor'], relics: ['relic_watch_buckler', 'relic_jade_pendant', 'relic_night_oil_lamp'] };

const SKILL_BY_ID: ReadonlyMap<string, SkillDef> = new Map(CONTENT_PACK.skills.map((sk) => [sk.id, sk]));
const BOSS_CASE_BY_ID: ReadonlyMap<string, BossCaseDef> = new Map(BOSS_CASES.map((c) => [c.id, c]));
const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 }, { dir: 'down', dx: 0, dy: 1 }, { dir: 'left', dx: -1, dy: 0 }, { dir: 'right', dx: 1, dy: 0 },
];
function fnv1aHex(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return hash.toString(16).padStart(8, '0');
}
const safeRate = (num: number, den: number): number => (den > 0 ? num / den : 0);
const isIgnored = (s: RunState): boolean => s.lastEvents.some((ev) => ev.type === 'action_ignored');
const cmpCodeUnits = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const resolveLoadout = (bossCase: BossCaseDef, profile: BenchProfileId): LoadoutSpec =>
  profile === 'blind' ? BLIND_LOADOUT : profile === 'typical' ? (bossCase.floor === 3 ? TYPICAL_F3 : TYPICAL_F5) : { party: bossCase.counterParty, relics: bossCase.counterRelics };

function prepareBossBattle(seed: number, bossCase: BossCaseDef, profile: BenchProfileId, relicSynergyMode = false) {
  const { party, relics } = resolveLoadout(bossCase, profile);
  let state = createRun(seed, { starterParty: party.map((speciesId) => ({ speciesId })), startingRelicIds: relics, content: CONTENT_PACK, maxFloors: 5, ...(relicSynergyMode ? { relicSynergyMode: true } : {}) });
  if (state.relics.length !== relics.length) throw new Error(`Starting relics mismatch for ${bossCase.id}/${profile}`);
  for (let floor = 1; floor < bossCase.floor; floor += 1) {
    const encounters = state.dungeon.encounters.map((e) => (e.tier === 'boss' ? { ...e, resolved: true } : e));
    state = step({ ...state, dungeon: { ...state.dungeon, playerPos: state.dungeon.stairsPos, stairsUnlocked: true, encounters } }, { type: 'interact' }, CONTENT_PACK);
  }
  if (state.floor !== bossCase.floor) throw new Error(`Failed to reach F${String(bossCase.floor)} (at F${String(state.floor)}, seed=${String(seed)})`);
  const rawBoss = state.dungeon.encounters.find((e) => e.tier === 'boss' && !e.resolved);
  if (rawBoss === undefined) throw new Error(`No boss encounter on F${String(bossCase.floor)} (seed=${String(seed)})`);
  const bossNode: EncounterNode = { ...rawBoss, speciesId: bossCase.leadSpeciesId };
  const encounters = state.dungeon.encounters.map((e) => (e.id === bossNode.id ? bossNode : { ...e, resolved: true }));
  const shrines = state.dungeon.shrines.map((s) => ({ ...s, claimed: true }));
  const { width, height, tiles } = state.dungeon;
  for (const d of DIRS) {
    const px = bossNode.pos.x - d.dx, py = bossNode.pos.y - d.dy;
    if (px < 0 || py < 0 || px >= width || py >= height || tiles[py * width + px] === 'wall') continue;
    const entered = step({ ...state, dungeon: { ...state.dungeon, playerPos: { x: px, y: py }, encounters, shrines } }, { type: 'move', dir: d.dir }, CONTENT_PACK);
    if (entered.phase === 'battle' && entered.battle !== null) {
      return { state: entered, baseDamageTaken: state.stats.damageTaken, baseCreaturesLost: state.stats.creaturesLost };
    }
  }
  throw new Error(`Failed to enter boss ${bossCase.id} (seed=${String(seed)})`);
}

function getActiveSkillIndices(unit: CreatureInstance): readonly number[] {
  const out = unit.skillIds.flatMap((id, i) => ((SKILL_BY_ID.get(id)?.trigger ?? 'active') === 'active' ? [i] : []));
  return out.length > 0 ? out : [0];
}

function listSkillCandidates(state: RunState, active: CreatureInstance): readonly SimInput[] {
  const living = (state.battle?.enemies ?? []).flatMap((e, i) => (e.hp > 0 ? [i] : []));
  return getActiveSkillIndices(active).flatMap((skillIndex) => {
    const def = SKILL_BY_ID.get(active.skillIds[skillIndex] ?? '');
    return def === undefined || def.target === 'enemy_active'
      ? living.map((targetIndex): SimInput => ({ type: 'use_skill', skillIndex, targetIndex }))
      : [{ type: 'use_skill', skillIndex }];
  });
}

function scorePreview(before: RunState, after: RunState, profile: 'typical' | 'counter'): number {
  if (after.phase === 'gameover') return -10000;
  const battle = before.battle;
  if (battle === null) return 0;
  const bossUid = battle.bossState?.bossUid ?? battle.enemies[0]?.uid ?? '';
  const charging = battle.bossState?.charge ?? null;
  let score = 0, won = after.phase !== 'battle';
  for (const ev of after.lastEvents) {
    if (ev.type === 'boss_charge_interrupted') score += 2000;
    else if (ev.type === 'boss_defeated') won = true;
    else if (ev.type === 'boss_phase_changed') score += 600;
    else if (ev.type === 'shield_broken' && battle.enemies.some((e) => e.uid === ev.targetUid)) score += profile === 'counter' ? 220 : 120;
    else if (ev.type === 'boss_ultimate_unleashed') score -= profile === 'counter' ? 1200 : 700;
  }
  if (won) score += 1500;
  const afterEnemies = after.battle?.enemies ?? [];
  const wantsClearAdds = profile === 'counter' && charging !== null && charging.interruptKinds.includes('clear_adds');
  for (const e of battle.enemies) {
    if (e.hp <= 0) continue;
    const ne = afterEnemies.find((x) => x.uid === e.uid);
    const hpLost = Math.max(0, e.hp - (ne?.hp ?? 0)), shLost = Math.max(0, e.shield - (ne?.shield ?? 0));
    if (e.uid === bossUid) score += shLost * (charging !== null && !wantsClearAdds ? 28 : 8) + hpLost * 10;
    else score += (wantsClearAdds ? shLost * 14 + hpLost * 14 : hpLost * (profile === 'counter' ? 7 : 5)) + (profile === 'counter' && (ne?.hp ?? 0) <= 0 ? 260 : 0);
  }
  let hpLost = 0, hpGained = 0, fainted = 0;
  before.party.members.forEach((m, i) => {
    const nextHp = after.party.members[i]?.hp ?? 0;
    hpLost += Math.max(0, m.hp - nextHp);
    hpGained += Math.max(0, nextHp - m.hp);
    if (m.hp > 0 && nextHp <= 0) fainted += 1;
  });
  return score - hpLost * 2 - fainted * (profile === 'counter' ? 500 : 250) + (profile === 'counter' ? hpGained * 3 : 0);
}

function canInterruptNextTurn(preview: RunState): boolean {
  if (preview.phase !== 'battle') return false;
  const unit = preview.party.members[preview.party.activeIndex];
  if (unit === undefined || unit.hp <= 0) return false;
  return listSkillCandidates(preview, unit).some((n) => step(preview, n, CONTENT_PACK).lastEvents.some((ev) => ev.type === 'boss_charge_interrupted'));
}

function decideBattleAction(state: RunState, profile: BenchProfileId, lastSwitched: boolean): SimInput {
  const active = state.party.members[state.party.activeIndex];
  if (active === undefined || active.hp <= 0) {
    const idx = state.party.members.findIndex((m) => m.hp > 0);
    return idx >= 0 ? { type: 'switch_active', memberIndex: idx } : { type: 'use_skill', skillIndex: 0 };
  }
  if (profile === 'blind') {
    const slots = [...getActiveSkillIndices(active)].reverse();
    for (const skillIndex of slots) {
      const input: SimInput = { type: 'use_skill', skillIndex };
      if (!isIgnored(step(state, input, CONTENT_PACK))) return input;
    }
    return { type: 'use_skill', skillIndex: slots[slots.length - 1] ?? 0 };
  }

  let bestInput: SimInput | null = null, bestScore = -Infinity, bestSkillCritical = false;
  for (const input of listSkillCandidates(state, active)) {
    const preview = step(state, input, CONTENT_PACK);
    if (isIgnored(preview)) continue;
    const score = scorePreview(state, preview, profile);
    if (score > bestScore) {
      bestScore = score; bestInput = input;
      bestSkillCritical = (preview.phase !== 'battle' && preview.phase !== 'gameover') || preview.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted');
    }
  }

  const activeMax = Math.max(1, active.maxHp);
  const charging = state.battle?.bossState?.charge ?? null;
  if (!lastSwitched) {
    if (profile === 'typical' && active.hp * 10 <= activeMax * 3 && !bestSkillCritical) {
      let bestBench = -1, bestHp = active.hp, bestMax = activeMax;
      state.party.members.forEach((m, i) => {
        const mMax = Math.max(1, m.maxHp);
        if (i !== state.party.activeIndex && m.hp > 0 && m.hp * 2 >= mMax && m.hp * bestMax > bestHp * mMax) {
          bestHp = m.hp; bestMax = mMax; bestBench = i;
        }
      });
      if (bestBench >= 0) return { type: 'switch_active', memberIndex: bestBench };
    }
    const partyHp = state.party.members.reduce((s, m) => s + Math.max(0, m.hp), 0);
    const partyMaxHp = Math.max(1, state.party.members.reduce((s, m) => s + Math.max(1, m.maxHp), 0));
    const lowActive = active.hp * 20 <= activeMax * 7;
    if (profile === 'counter' && (lowActive || charging !== null || partyHp * 20 <= partyMaxHp * 13)) {
      state.party.members.forEach((m, idx) => {
        if (idx === state.party.activeIndex || m.hp <= 0) return;
        const sw: SimInput = { type: 'switch_active', memberIndex: idx };
        const preview = step(state, sw, CONTENT_PACK);
        if (isIgnored(preview)) return;
        let score = scorePreview(state, preview, 'counter') - 20;
        if (lowActive && m.hp * 2 >= Math.max(1, m.maxHp)) score += 160;
        if (charging !== null && charging.remainingTurns >= 2 && canInterruptNextTurn(preview)) score += 1500;
        if (score > bestScore) { bestScore = score; bestInput = sw; }
      });
    }
  }
  return bestInput ?? { type: 'use_skill', skillIndex: getActiveSkillIndices(active)[0] ?? 0 };
}

function recordBossEvents(events: readonly SimEvent[], phase: number | undefined, acc: BossEventAcc): void {
  if (phase !== undefined && phase >= 2) acc.p2 = true;
  if (phase !== undefined && phase >= 3) acc.p3 = true;
  for (const ev of events) {
    if (ev.type === 'boss_phase_changed') { if (ev.toPhase >= 2) acc.p2 = true; if (ev.toPhase >= 3) acc.p3 = true; }
    else if (ev.type === 'boss_defeated') { if (ev.finalPhase >= 2) acc.p2 = true; if (ev.finalPhase >= 3) acc.p3 = true; }
    else if (ev.type === 'boss_charge_started') acc.tele += 1;
    else if (ev.type === 'boss_charge_interrupted') acc.inter += 1;
    else if (ev.type === 'boss_ultimate_unleashed') acc.unl += 1;
  }
}

function simulateBossFight(seed: number, bossCase: BossCaseDef, profile: BenchProfileId, relicSynergyMode = false) {
  const prep = prepareBossBattle(seed, bossCase, profile, relicSynergyMode);
  let state = prep.state, turns = 0, lastSwitched = false;
  const acc: BossEventAcc = { p2: false, p3: false, tele: 0, inter: 0, unl: 0 };
  recordBossEvents(state.lastEvents, state.battle?.bossState?.phase, acc);
  while (state.phase === 'battle' && turns < MAX_BATTLE_TURNS) {
    const input = decideBattleAction(state, profile, lastSwitched);
    lastSwitched = input.type === 'switch_active';
    state = step(state, input, CONTENT_PACK);
    turns += 1;
    recordBossEvents(state.lastEvents, state.battle?.bossState?.phase, acc);
  }
  const outcome: 'win' | 'loss' | 'timeout' = state.phase === 'gameover' ? 'loss' : state.phase === 'battle' ? 'timeout' : 'win';
  return {
    outcome, turns, acc, terminalHash: stateHash(state),
    partyDamage: Math.max(0, state.stats.damageTaken - prep.baseDamageTaken),
    partyFainted: Math.max(0, state.stats.creaturesLost - prep.baseCreaturesLost),
  };
}

function safeFormatValue(val: unknown): string {
  if (typeof val === 'string') return val;
  if (
    typeof val === 'number' ||
    typeof val === 'boolean' ||
    typeof val === 'bigint' ||
    val === null ||
    val === undefined
  ) {
    return String(val);
  }
  if (typeof val === 'symbol') return val.toString();
  if (typeof val === 'object') {
    try {
      return Object.getPrototypeOf(val) === null ? '[Object: null prototype]' : '[object]';
    } catch {
      return '[Unprintable Object]';
    }
  }
  return typeof val;
}

function isValidArrayLength(len: unknown): len is number {
  return typeof len === 'number' && Number.isSafeInteger(len) && len >= 0 && len <= 0xffffffff;
}

export function summarizeBossBenchRows(rows: readonly BossBenchRow[]): BossBenchSummary {
  if (!Array.isArray(rows)) throw new RangeError('rows must be an array');
  const assertFiniteNonNeg = (val: unknown, label: string, idx: number): number => {
    if (typeof val !== 'number' || !Number.isFinite(val) || val < 0) {
      throw new RangeError(`Invalid ${label} at row index ${String(idx)}: ${safeFormatValue(val)}`);
    }
    return val;
  };
  const assertNonNegInt = (val: unknown, label: string, idx: number): number => {
    if (typeof val !== 'number' || !Number.isSafeInteger(val) || val < 0) {
      throw new RangeError(`Invalid ${label} at row index ${String(idx)}: ${safeFormatValue(val)}`);
    }
    return val;
  };
  const rowCount = rows.length;
  if (!isValidArrayLength(rowCount) || rowCount > 10_000) {
    throw new RangeError(`Invalid rows length: ${safeFormatValue(rowCount)}. Expected <= 10000.`);
  }
  let totalFights = 0, f5Fights = 0, wins = 0, losses = 0, timeouts = 0;
  let turns = 0, dmg = 0, fainted = 0, p2 = 0, f5P3 = 0, tele = 0, inter = 0, unl = 0;
  for (let i = 0; i < rowCount; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(rows, i)) {
      throw new RangeError(`Invalid row at index ${String(i)}`);
    }
    const r = rows[i];
    if (r === null || r === undefined || typeof r !== 'object' || Array.isArray(r)) {
      throw new RangeError(`Invalid row at index ${String(i)}`);
    }
    const rFights = assertNonNegInt(r.fights, 'fights', i);
    const rWins = assertNonNegInt(r.wins, 'wins', i);
    const rLosses = assertNonNegInt(r.losses, 'losses', i);
    const rTimeouts = assertNonNegInt(r.timeouts, 'timeouts', i);
    if (rWins + rLosses + rTimeouts !== rFights) {
      throw new RangeError(
        `Inconsistent outcome counts at row index ${String(i)}: wins(${String(rWins)})+losses(${String(rLosses)})+timeouts(${String(rTimeouts)}) !== fights(${String(rFights)})`,
      );
    }
    const rAvgTurns = assertFiniteNonNeg(r.avgTurns, 'avgTurns', i);
    const rAvgDmg = assertFiniteNonNeg(r.avgPartyDamage, 'avgPartyDamage', i);
    const rAvgFainted = assertFiniteNonNeg(r.avgPartyFainted, 'avgPartyFainted', i);
    const rP2 = assertFiniteNonNeg(r.phase2Rate, 'phase2Rate', i);
    const rP3 = assertFiniteNonNeg(r.phase3Rate, 'phase3Rate', i);
    if (rP2 > 1) {
      throw new RangeError(`Invalid phase2Rate at row index ${String(i)}: ${String(rP2)}`);
    }
    if (rP3 > 1) {
      throw new RangeError(`Invalid phase3Rate at row index ${String(i)}: ${String(rP3)}`);
    }
    const rTele = assertNonNegInt(r.ultimatesTelegraphed, 'ultimatesTelegraphed', i);
    const rInter = assertNonNegInt(r.ultimatesInterrupted, 'ultimatesInterrupted', i);
    const rUnl = assertNonNegInt(r.ultimatesUnleashed, 'ultimatesUnleashed', i);
    if (rInter + rUnl > rTele) {
      throw new RangeError(
        `Inconsistent ultimate counts at row index ${String(i)}: interrupted(${String(rInter)})+unleashed(${String(rUnl)}) > telegraphed(${String(rTele)})`,
      );
    }
    const rFloor = r.floor;
    if (rFloor !== 3 && rFloor !== 5) {
      throw new RangeError(`Invalid floor at row index ${String(i)}: ${safeFormatValue(rFloor)}`);
    }
    totalFights += rFights; wins += rWins; losses += rLosses; timeouts += rTimeouts;
    turns += rAvgTurns * rFights; dmg += rAvgDmg * rFights; fainted += rAvgFainted * rFights;
    p2 += rP2 * rFights;
    if (rFloor === 5) { f5Fights += rFights; f5P3 += rP3 * rFights; }
    tele += rTele; inter += rInter; unl += rUnl;
    if (
      !Number.isSafeInteger(totalFights) ||
      !Number.isSafeInteger(wins) ||
      !Number.isSafeInteger(losses) ||
      !Number.isSafeInteger(timeouts) ||
      !Number.isSafeInteger(tele) ||
      !Number.isSafeInteger(inter) ||
      !Number.isSafeInteger(unl) ||
      !Number.isSafeInteger(inter + unl) ||
      !Number.isFinite(turns) ||
      !Number.isFinite(dmg) ||
      !Number.isFinite(fainted) ||
      !Number.isFinite(p2) ||
      !Number.isFinite(f5P3)
    ) {
      throw new RangeError(`Numeric overflow while summarizing row index ${String(i)}`);
    }
  }
  return {
    totalFights, f5Fights, wins, losses, timeouts,
    winRate: safeRate(wins, totalFights), avgTurns: safeRate(turns, totalFights),
    avgPartyDamage: safeRate(dmg, totalFights), avgPartyFainted: safeRate(fainted, totalFights),
    phase2ReachRate: safeRate(p2, totalFights), phase3ReachRate: safeRate(f5P3, f5Fights),
    ultimatesTelegraphed: tele, ultimatesInterrupted: inter, ultimatesUnleashed: unl,
    interruptRate: safeRate(inter, inter + unl),
  };
}

export function runBossBenchmark(options: BossBenchOptions = {}): BossBenchReport {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new RangeError('options must be a non-null plain object');
  }
  const runsPerCase = options.runs ?? DEFAULT_RUNS;
  const rawSeed = options.seed ?? DEFAULT_SEED;
  if (!Number.isSafeInteger(runsPerCase) || runsPerCase < 1 || runsPerCase > 0xffffffff) throw new RangeError(`Invalid runs: ${safeFormatValue(runsPerCase)}`);
  if (!Number.isSafeInteger(rawSeed) || rawSeed < 0 || rawSeed + runsPerCase - 1 > 0xffffffff) throw new RangeError(`Invalid seed range: ${safeFormatValue(rawSeed)}+${safeFormatValue(runsPerCase)}`);
  const seed = rawSeed === 0 ? 0 : rawSeed;
  const rawBossIds: readonly BossCaseId[] = options.bossIds ?? BOSS_CASES.map((c) => c.id);
  const rawProfiles: readonly BenchProfileId[] = options.profiles ?? BENCH_PROFILES;
  if (!Array.isArray(rawBossIds)) {
    throw new RangeError('bossIds must be a non-empty array of unique BossCaseIds');
  }
  const bossCount = rawBossIds.length;
  if (!isValidArrayLength(bossCount) || bossCount === 0 || bossCount > BOSS_CASES.length) {
    throw new RangeError('bossIds must be a non-empty array of unique BossCaseIds');
  }
  if (!Array.isArray(rawProfiles)) {
    throw new RangeError('profiles must be a non-empty array of unique BenchProfileIds');
  }
  const profileCount = rawProfiles.length;
  if (!isValidArrayLength(profileCount) || profileCount === 0 || profileCount > BENCH_PROFILES.length) {
    throw new RangeError('profiles must be a non-empty array of unique BenchProfileIds');
  }
  const bossIds: BossCaseId[] = [];
  const profiles: BenchProfileId[] = [];
  const seenBoss = new Set<string>(), seenProf = new Set<string>();
  for (let i = 0; i < bossCount; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(rawBossIds, i)) {
      throw new RangeError(`Invalid/duplicate bossId at index ${String(i)}`);
    }
    const id = rawBossIds[i]!;
    if (typeof id !== 'string' || !BOSS_CASE_BY_ID.has(id) || seenBoss.has(id)) {
      throw new RangeError(`Invalid/duplicate bossId: ${typeof id === 'string' ? id : typeof id}`);
    }
    seenBoss.add(id);
    bossIds.push(id as BossCaseId);
  }
  for (let i = 0; i < profileCount; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(rawProfiles, i)) {
      throw new RangeError(`Invalid/duplicate profile at index ${String(i)}`);
    }
    const p = rawProfiles[i]!;
    if (typeof p !== 'string' || !BENCH_PROFILES.includes(p as BenchProfileId) || seenProf.has(p)) {
      throw new RangeError(`Invalid/duplicate profile: ${typeof p === 'string' ? p : typeof p}`);
    }
    seenProf.add(p);
    profiles.push(p as BenchProfileId);
  }

  const relicSynergyMode = options.relicSynergyMode === true;
  const rows: BossBenchRow[] = [];
  for (const bossId of bossIds) {
    const bossCase = BOSS_CASE_BY_ID.get(bossId)!;
    for (const profile of profiles) {
      let wins = 0, losses = 0, timeouts = 0, turns = 0, dmg = 0, fainted = 0, p2 = 0, p3 = 0, tele = 0, inter = 0, unl = 0;
      const hashes: string[] = [];
      for (let i = 0; i < runsPerCase; i += 1) {
        const res = simulateBossFight(seed + i, bossCase, profile, relicSynergyMode);
        if (res.outcome === 'win') wins += 1; else if (res.outcome === 'loss') losses += 1; else timeouts += 1;
        turns += res.turns; dmg += res.partyDamage; fainted += res.partyFainted;
        if (res.acc.p2) p2 += 1; if (res.acc.p3) p3 += 1;
        tele += res.acc.tele; inter += res.acc.inter; unl += res.acc.unl;
        hashes.push(res.terminalHash);
      }
      rows.push({
        bossId, floor: bossCase.floor, leadSpeciesId: bossCase.leadSpeciesId, profile,
        fights: runsPerCase, wins, losses, timeouts,
        winRate: safeRate(wins, runsPerCase), avgTurns: safeRate(turns, runsPerCase),
        avgPartyDamage: safeRate(dmg, runsPerCase), avgPartyFainted: safeRate(fainted, runsPerCase),
        phase2Rate: safeRate(p2, runsPerCase), phase3Rate: safeRate(p3, runsPerCase),
        ultimatesTelegraphed: tele, ultimatesInterrupted: inter, ultimatesUnleashed: unl,
        interruptRate: safeRate(inter, inter + unl), rowStateHash: fnv1aHex(hashes.join(',')),
      });
    }
  }
  const summary = summarizeBossBenchRows(rows);
  const canonical = [...rows].sort((a, b) => (a.bossId === b.bossId ? cmpCodeUnits(a.profile, b.profile) : cmpCodeUnits(a.bossId, b.bossId)));
  const payload = canonical.map((r) => [r.bossId, r.profile, r.fights, r.wins, r.losses, r.timeouts, r.avgTurns.toFixed(6), r.avgPartyDamage.toFixed(6), r.avgPartyFainted.toFixed(6), r.phase2Rate.toFixed(6), r.phase3Rate.toFixed(6), r.ultimatesTelegraphed, r.ultimatesInterrupted, r.ultimatesUnleashed, r.rowStateHash].join('|')).join('\n');
  const synTag = relicSynergyMode ? ';syn=1' : '';
  return { seed, runsPerCase, bossIds, profiles, rows, summary, reportHash: fnv1aHex(`s=${String(seed)};n=${String(runsPerCase)}${synTag}\n${payload}`) };
}

export function formatBossBenchMarkdown(report: BossBenchReport): string {
  const pct = (v: number): string => `${(v * 100).toFixed(1)}%`;
  const s = report.summary;
  return [
    `# Nightcodex Boss Benchmark (seed=${String(report.seed)}, runs=${String(report.runsPerCase)}, hash=${report.reportHash})`, '',
    '| Boss | Floor | Profile | WinRate | W/L/T | AvgTurns | AvgDmg | AvgFaint | P2% | P3% | Ult(T/I/U) | IntRate |',
    '| --- | ---: | --- | ---: | :---: | ---: | ---: | ---: | ---: | ---: | :---: | ---: |',
    ...report.rows.map((r) => `| ${r.bossId} | F${String(r.floor)} | ${r.profile} | ${pct(r.winRate)} | ${String(r.wins)}/${String(r.losses)}/${String(r.timeouts)} | ${r.avgTurns.toFixed(1)} | ${r.avgPartyDamage.toFixed(1)} | ${r.avgPartyFainted.toFixed(2)} | ${pct(r.phase2Rate)} | ${pct(r.phase3Rate)} | ${String(r.ultimatesTelegraphed)}/${String(r.ultimatesInterrupted)}/${String(r.ultimatesUnleashed)} | ${pct(r.interruptRate)} |`),
    '',
    `Summary: fights=${String(s.totalFights)} (F5=${String(s.f5Fights)}), winRate=${pct(s.winRate)}, avgTurns=${s.avgTurns.toFixed(1)}, avgDmg=${s.avgPartyDamage.toFixed(1)}, P2=${pct(s.phase2ReachRate)}, F5-P3=${pct(s.phase3ReachRate)}, ult=${String(s.ultimatesTelegraphed)}/${String(s.ultimatesInterrupted)}/${String(s.ultimatesUnleashed)} (intRate=${pct(s.interruptRate)})`,
  ].join('\n');
}

function snapshotValidBossBenchCliArgs(argv: unknown): readonly string[] {
  if (!Array.isArray(argv)) {
    throw new RangeError('Invalid argv: expected a dense array of string arguments.');
  }
  const len = argv.length;
  if (!isValidArrayLength(len) || len > 1024) {
    throw new RangeError('Invalid argv: expected a dense array of string arguments.');
  }
  const out: string[] = [];
  for (let i = 0; i < len; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(argv, i)) {
      throw new RangeError(`Invalid argv[${String(i)}]: expected a string.`);
    }
    const arg = argv[i];
    if (typeof arg !== 'string') {
      throw new RangeError(`Invalid argv[${String(i)}]: expected a string.`);
    }
    out.push(arg);
  }
  return out;
}

export function parseCliArgs(argv: readonly string[]): { readonly options: BossBenchOptions; readonly json: boolean; readonly help: boolean } {
  const safeArgv = snapshotValidBossBenchCliArgs(argv);
  let runs = DEFAULT_RUNS, seed = DEFAULT_SEED, json = false, help = false, relicSynergyMode = false;
  let bossIds: BossCaseId[] | undefined, profiles: BenchProfileId[] | undefined;
  const parseUintFlag = (raw: string, flag: string, min: number): number => {
    if (!/^\d+$/.test(raw)) throw new RangeError(`Invalid ${flag}: ${raw}`);
    const val = Number(raw);
    if (!Number.isSafeInteger(val) || val < min || val > 0xffffffff) throw new RangeError(`Out-of-range ${flag}: ${raw}`);
    return val;
  };
  const parseCsv = <T extends string>(raw: string, flag: string, lookup: (id: string) => T | undefined): T[] => {
    const parts = raw.split(',').map((s) => s.trim()), seen = new Set<string>(), out: T[] = [];
    if (parts.length === 0 || parts.some((p) => p.length === 0)) throw new RangeError(`Malformed ${flag}: ${raw}`);
    for (const id of parts) {
      const found = lookup(id);
      if (found === undefined || seen.has(found)) throw new RangeError(`Invalid/duplicate ${flag} id: ${id}`);
      seen.add(found); out.push(found);
    }
    return out;
  };
  for (const arg of safeArgv) {
    if (arg === '--help' || arg === '-h') help = true;
    else if (arg === '--json') json = true;
    else if (arg === '--synergy') relicSynergyMode = true;
    else if (arg.startsWith('--runs=')) runs = parseUintFlag(arg.slice(7), '--runs', 1);
    else if (arg.startsWith('--seed=')) seed = parseUintFlag(arg.slice(7), '--seed', 0);
    else if (arg.startsWith('--boss=')) bossIds = parseCsv(arg.slice(7), '--boss', (id) => BOSS_CASE_BY_ID.get(id)?.id);
    else if (arg.startsWith('--profile=')) profiles = parseCsv(arg.slice(10), '--profile', (id) => BENCH_PROFILES.find((p) => p === id));
    else throw new RangeError(`Unknown argument: ${arg}`);
  }
  if (seed + runs - 1 > 0xffffffff) throw new RangeError(`Seed range overflow: ${String(seed)}+${String(runs)}`);
  return { options: { runs, seed, ...(relicSynergyMode ? { relicSynergyMode: true } : {}), ...(bossIds !== undefined ? { bossIds } : {}), ...(profiles !== undefined ? { profiles } : {}) }, json, help };
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { options, json, help } = parseCliArgs(process.argv.slice(2));
  if (help) console.log('Usage: node --import ./tools/balance/ts-loader.mjs tools/balance/boss-bench.ts [--runs=20] [--seed=20001] [--boss=<csv>] [--profile=<csv>] [--synergy] [--json] [--help]');
  else { const report = runBossBenchmark(options); console.log(json ? JSON.stringify(report, null, 2) : formatBossBenchMarkdown(report)); }
}
