import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { CONTENT_PACK } from '../src/data/content-pack';
import { SANCTUARY_UNLOCK_RULES, findForbiddenTerm } from '../src/data/index';
import {
  DEFAULT_UNLOCK_RULES,
  evaluateMetaProgress,
  resolvePackUnlockRules,
  type MetaProgress,
} from '../src/save/progression';
import * as simApi from '../src/sim/index';
import {
  createRun,
  stateHash,
  step,
  type CodexEntry,
  type CodexSnapshot,
  type ContentPack,
  type Direction,
  type EncounterNode,
  type RunState,
} from '../src/sim/index';

const DEFAULT_STARTERS = [
  { speciesId: 'echo_eave' },
  { speciesId: 'corrode_moss' },
  { speciesId: 'ember_candle' },
] as const;

const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

function descendToFloor(
  seed: number,
  targetFloor: number,
  content: ContentPack = CONTENT_PACK,
  maxFloors = 5,
): RunState {
  let state = createRun(seed, {
    starterParty: DEFAULT_STARTERS,
    content,
    maxFloors,
  });
  for (let floor = 1; floor < targetFloor; floor += 1) {
    const ready: RunState = {
      ...state,
      dungeon: {
        ...state.dungeon,
        playerPos: state.dungeon.stairsPos,
        stairsUnlocked: true,
        encounters: state.dungeon.encounters.map((enc) =>
          enc.tier === 'boss' ? { ...enc, resolved: true } : enc,
        ),
      },
    };
    state = step(ready, { type: 'interact' }, content);
    expect(state.floor).toBe(floor + 1);
  }
  return state;
}

function stepIntoEncounter(
  state: RunState,
  encounter: EncounterNode,
  content: ContentPack = CONTENT_PACK,
): RunState {
  const { width, height, tiles, encounters, shrines, sanctuaries, vaults } = state.dungeon;
  const blocked = new Set<string>([
    ...encounters
      .filter((e) => !e.resolved && e.id !== encounter.id)
      .map((e) => `${String(e.pos.x)},${String(e.pos.y)}`),
    ...shrines.filter((s) => !s.claimed).map((s) => `${String(s.pos.x)},${String(s.pos.y)}`),
    ...(sanctuaries ?? [])
      .filter((s) => !s.used)
      .map((s) => `${String(s.pos.x)},${String(s.pos.y)}`),
    ...(vaults ?? [])
      .filter((v) => !v.opened)
      .map((v) => `${String(v.pos.x)},${String(v.pos.y)}`),
  ]);

  for (const d of DIRS) {
    const px = encounter.pos.x - d.dx;
    const py = encounter.pos.y - d.dy;
    if (px < 0 || py < 0 || px >= width || py >= height) continue;
    if (tiles[py * width + px] === 'wall' || blocked.has(`${String(px)},${String(py)}`)) continue;
    const staged: RunState = {
      ...state,
      dungeon: {
        ...state.dungeon,
        playerPos: { x: px, y: py },
      },
    };
    const next = step(staged, { type: 'move', dir: d.dir }, content);
    if (
      next.phase === 'battle' &&
      next.battle !== null &&
      next.battle.encounterId === encounter.id
    ) {
      return next;
    }
  }
  throw new Error(`Could not step into encounter ${encounter.id} (${encounter.speciesId})`);
}

function stepIntoInjectedEncounter(
  baseFloorState: RunState,
  speciesId: string,
  tier: EncounterNode['tier'],
  content: ContentPack = CONTENT_PACK,
): RunState {
  const anchor = baseFloorState.dungeon.encounters[0];
  expect(anchor).toBeDefined();
  const injected: EncounterNode = {
    ...anchor!,
    id: `enc_r39_${tier}_${speciesId}`,
    speciesId,
    tier,
    resolved: false,
  };
  const staged: RunState = {
    ...baseFloorState,
    dungeon: {
      ...baseFloorState.dungeon,
      encounters: [injected, ...baseFloorState.dungeon.encounters.slice(1)],
    },
  };
  return stepIntoEncounter(staged, injected, content);
}

function buildCodex(speciesIds: readonly string[]): CodexSnapshot {
  const entries: Record<string, CodexEntry> = {};
  for (const id of speciesIds) {
    entries[id] = {
      speciesId: id,
      seenCount: 2,
      pactedCount: 1,
      discoveredAffixes: [],
    };
  }
  const count = Object.keys(entries).length;
  const total = Math.max(CONTENT_PACK.species.length, count);
  return {
    entries,
    pactedSpeciesCount: count,
    totalSpeciesCount: total,
    globalBonusBp: Math.min(1000, Math.floor((count * 1000) / total)),
  };
}

describe('R39 Cross-Team Fix #1: Double-rare non-boss elite enemySlots formation & boss alignment parity', () => {
  const DOUBLE_RARE_ELITES: ReadonlyArray<{
    readonly floor: number;
    readonly encounterId: string;
    readonly frontSpeciesId: string;
    readonly backSpeciesId: string;
    readonly frontScaleBp: number;
    readonly backScaleBp: number;
  }> = [
    {
      floor: 3,
      encounterId: 'enc_f3_elite_kiln_tide',
      frontSpeciesId: 'ember_kiln',
      backSpeciesId: 'echo_tide',
      frontScaleBp: 5800,
      backScaleBp: 5000,
    },
    {
      floor: 3,
      encounterId: 'enc_f3_elite_double_rare',
      frontSpeciesId: 'seal_script',
      backSpeciesId: 'echo_chime',
      frontScaleBp: 5800,
      backScaleBp: 5000,
    },
    {
      floor: 3,
      encounterId: 'enc_f3_elite_brand_sheng',
      frontSpeciesId: 'seal_brand',
      backSpeciesId: 'corrode_fume',
      frontScaleBp: 5800,
      backScaleBp: 5000,
    },
    {
      floor: 3,
      encounterId: 'enc_f3_elite_rime_torch',
      frontSpeciesId: 'seal_rime',
      backSpeciesId: 'echo_torch',
      frontScaleBp: 5800,
      backScaleBp: 5000,
    },
    {
      floor: 3,
      encounterId: 'enc_f3_elite_cypress_kettle',
      frontSpeciesId: 'seal_cypress',
      backSpeciesId: 'ember_kettle',
      frontScaleBp: 5800,
      backScaleBp: 5000,
    },
    {
      floor: 5,
      encounterId: 'enc_f5_elite_abyss_fume',
      frontSpeciesId: 'corrode_fume',
      backSpeciesId: 'corrode_abyss',
      frontScaleBp: 6100,
      backScaleBp: 5200,
    },
    {
      floor: 5,
      encounterId: 'enc_f5_elite_warden_brazier',
      frontSpeciesId: 'ember_brazier',
      backSpeciesId: 'seal_edict',
      frontScaleBp: 6100,
      backScaleBp: 5200,
    },
  ];

  it('preserves authored [front, back] enemySlots on non-boss double-rare elite entries even when encounter.speciesId points to the secondary rare co-guardian', () => {
    const floor3 = descendToFloor(42, 3);
    const floor5 = descendToFloor(42, 5);

    for (const tc of DOUBLE_RARE_ELITES) {
      const floorState = tc.floor === 3 ? floor3 : floor5;
      const battleFromBackEntry = stepIntoInjectedEncounter(floorState, tc.backSpeciesId, 'elite');
      const enemies = battleFromBackEntry.battle?.enemies ?? [];

      expect(battleFromBackEntry.battle?.isBoss, tc.encounterId).toBe(false);
      expect(enemies, tc.encounterId).toHaveLength(2);
      expect(enemies[0]?.speciesId, `${tc.encounterId} front must stay ${tc.frontSpeciesId}`).toBe(
        tc.frontSpeciesId,
      );
      expect(enemies[0]?.row, `${tc.encounterId} slot[0] row`).toBe('front');
      expect(enemies[0]?.powerScaleBp, `${tc.encounterId} slot[0] scale`).toBe(tc.frontScaleBp);

      expect(enemies[1]?.speciesId, `${tc.encounterId} back must stay ${tc.backSpeciesId}`).toBe(
        tc.backSpeciesId,
      );
      expect(enemies[1]?.row, `${tc.encounterId} slot[1] row`).toBe('back');
      expect(enemies[1]?.powerScaleBp, `${tc.encounterId} slot[1] scale`).toBe(tc.backScaleBp);
    }
  });

  it('spawns all live Floor 3 & Floor 5 non-boss elites in canonical authored [front, back] order with matching overworld lead species across seeds', () => {
    const authoredFrontToBack = new Map<string, { readonly id: string; readonly back: string }>();
    for (const tc of DOUBLE_RARE_ELITES) {
      authoredFrontToBack.set(`${String(tc.floor)}|${tc.frontSpeciesId}`, {
        id: tc.encounterId,
        back: tc.backSpeciesId,
      });
    }

    const seenDoubleRareEliteIds = new Set<string>();
    const seenFloor5BossLeads = new Set<string>();

    for (let seed = 1; seed <= 80; seed += 1) {
      const floor3 = descendToFloor(seed, 3);
      for (const enc of floor3.dungeon.encounters) {
        if (enc.resolved || enc.tier !== 'elite') continue;
        const battle = stepIntoEncounter(floor3, enc);
        const enemies = battle.battle?.enemies ?? [];
        expect(enemies).toHaveLength(2);
        expect(enemies[0]?.speciesId, `seed=${seed} F3 ${enc.id} overworld lead`).toBe(
          enc.speciesId,
        );
        expect(enemies[0]?.row).toBe('front');
        expect(enemies[1]?.row).toBe('back');

        const expected = authoredFrontToBack.get(`3|${enemies[0]!.speciesId}`);
        expect(
          expected,
          `seed=${seed} F3 elite ${enc.id} spawned unexpected front ${enemies[0]!.speciesId}`,
        ).toBeDefined();
        expect(enemies[1]?.speciesId).toBe(expected!.back);
        seenDoubleRareEliteIds.add(expected!.id);
      }

      const floor5 = descendToFloor(seed, 5);
      for (const enc of floor5.dungeon.encounters) {
        if (enc.resolved) continue;
        if (enc.tier === 'elite') {
          const battle = stepIntoEncounter(floor5, enc);
          const enemies = battle.battle?.enemies ?? [];
          expect(enemies).toHaveLength(2);
          expect(enemies[0]?.speciesId, `seed=${seed} F5 ${enc.id} overworld lead`).toBe(
            enc.speciesId,
          );
          expect(enemies[0]?.row).toBe('front');
          expect(enemies[1]?.row).toBe('back');
          const expected = authoredFrontToBack.get(`5|${enemies[0]!.speciesId}`);
          expect(expected).toBeDefined();
          expect(enemies[1]?.speciesId).toBe(expected!.back);
          seenDoubleRareEliteIds.add(expected!.id);
        } else if (enc.tier === 'boss') {
          seenFloor5BossLeads.add(enc.speciesId);
        }
      }
    }

    // Positive control: every double-rare elite on F3 & F5 spawned live without weight loss
    for (const tc of DOUBLE_RARE_ELITES) {
      expect(
        seenDoubleRareEliteIds.has(tc.encounterId),
        `Double-rare elite ${tc.encounterId} must remain reachable across live seeds`,
      ).toBe(true);
    }

    // Positive control: Floor 5 boss pool still rotates across all 4 rare F5 guardians (both front & promoted back)
    expect(seenFloor5BossLeads.has('corrode_fume')).toBe(true);
    expect(seenFloor5BossLeads.has('corrode_abyss')).toBe(true);
    expect(seenFloor5BossLeads.has('ember_brazier')).toBe(true);
    expect(seenFloor5BossLeads.has('seal_edict')).toBe(true);
  });

  it('still promotes Floor 5 Boss secondary leads to front with boss scaling, guards malformed non-front slot[0] on elites, and keeps deterministic 3-export pure kernel', () => {
    expect(Object.keys(simApi).sort()).toEqual(['createRun', 'stateHash', 'step']);

    const floor5 = descendToFloor(42, 5);
    const bossAbyss = stepIntoInjectedEncounter(floor5, 'corrode_abyss', 'boss');
    expect(bossAbyss.battle?.isBoss).toBe(true);
    expect(bossAbyss.battle?.enemies[0]?.speciesId).toBe('corrode_abyss');
    expect(bossAbyss.battle?.enemies[0]?.row).toBe('front');
    expect(bossAbyss.battle?.enemies[0]?.powerScaleBp).toBe(6100);
    expect(bossAbyss.battle?.enemies[1]?.speciesId).toBe('corrode_fume');
    expect(bossAbyss.battle?.enemies[1]?.row).toBe('back');
    expect(bossAbyss.battle?.enemies[1]?.powerScaleBp).toBe(5200);

    // Malformed elite enemySlots where slot[0] is 'back' still falls back to alignEncounterSlotsToLead
    const malformedElitePack: ContentPack = {
      ...CONTENT_PACK,
      encounters: [
        {
          floorMin: 1,
          floorMax: 1,
          speciesId: 'echo_tide',
          tier: 'elite',
          weight: 20,
          encounterId: 'enc_malformed_back_first',
          enemySlots: [
            { speciesId: 'ember_kiln', row: 'back', levelScaleBp: 5800, extraShield: 5 },
            { speciesId: 'echo_tide', row: 'front', levelScaleBp: 5000, extraShield: 2 },
          ],
        },
      ],
    };
    const floor1Malformed = createRun(777, {
      starterParty: DEFAULT_STARTERS,
      content: malformedElitePack,
      maxFloors: 1,
    });
    const malformedBattle = stepIntoInjectedEncounter(
      floor1Malformed,
      'echo_tide',
      'elite',
      malformedElitePack,
    );
    expect(malformedBattle.battle?.enemies[0]?.row).toBe('front');
    expect(malformedBattle.battle?.enemies[0]?.speciesId).toBe('echo_tide');

    // Replay determinism on Floor 3
    const f3A = descendToFloor(20261202, 3);
    const f3B = descendToFloor(20261202, 3);
    expect(stateHash(f3A)).toBe(stateHash(f3B));

    // Pure kernel hygiene check on src/sim/index.ts
    const repoRoot = path.resolve(import.meta.dirname, '..');
    const simSrc = fs.readFileSync(path.join(repoRoot, 'src/sim/index.ts'), 'utf8');
    expect(/[\u4e00-\u9fff]/.test(simSrc)).toBe(false);
    expect(/\bMath\.random\b|\bDate\.now\b|\blocaleCompare\b/.test(simSrc)).toBe(false);
    expect(/from\s+['"]\.\.\/data\b/.test(simSrc)).toBe(false);
    expect(findForbiddenTerm(simSrc)).toBeNull();
  });
});

describe('R39 Cross-Team Fix #2: DEFAULT_UNLOCK_RULES synced to full 36 SANCTUARY_UNLOCK_RULES', () => {
  it('syncs DEFAULT_UNLOCK_RULES with all 36 SANCTUARY_UNLOCK_RULES (24 starters / 9 starting relics / 3 difficulties) while preserving nocturnal ashen copy', () => {
    expect(DEFAULT_UNLOCK_RULES).toHaveLength(36);
    expect(DEFAULT_UNLOCK_RULES).toHaveLength(SANCTUARY_UNLOCK_RULES.length);
    expect(DEFAULT_UNLOCK_RULES.map((r) => r.id)).toEqual(SANCTUARY_UNLOCK_RULES.map((r) => r.id));

    let starterCount = 0;
    let relicCount = 0;
    let difficultyCount = 0;

    for (let i = 0; i < SANCTUARY_UNLOCK_RULES.length; i += 1) {
      const defRule = DEFAULT_UNLOCK_RULES[i]!;
      const authRule = SANCTUARY_UNLOCK_RULES[i]!;
      expect(defRule.order, defRule.id).toBe(authRule.order);
      expect(defRule.reward, defRule.id).toEqual(authRule.reward);
      expect(defRule.condition, defRule.id).toEqual(authRule.condition);
      expect(defRule.title, defRule.id).toBe(authRule.title);
      expect(defRule.conditionLabel, defRule.id).toBe(authRule.conditionLabel);

      if (defRule.reward.kind === 'starter_species') starterCount += 1;
      else if (defRule.reward.kind === 'starting_relic') relicCount += 1;
      else difficultyCount += 1;

      expect(findForbiddenTerm(defRule.title)).toBeNull();
      expect(findForbiddenTerm(defRule.conditionLabel)).toBeNull();
      expect(findForbiddenTerm(defRule.detail ?? '')).toBeNull();
    }

    expect(starterCount).toBe(24);
    expect(relicCount).toBe(9);
    expect(difficultyCount).toBe(3);

    const ashenRule = DEFAULT_UNLOCK_RULES.find((r) => r.id === 'difficulty_ashen');
    expect(ashenRule?.detail).toBe(
      '解锁深夜试炼「灰烬深夜」：敌强 +12%、初始敌盾 +3、每层起始敌意 +5。',
    );
  });

  it('evaluates all 36 unlock rules identically when ContentPack.unlockRules is omitted', () => {
    const { unlockRules: _omitted, ...packWithoutUnlockRules } = CONTENT_PACK;
    void _omitted;

    const fallbackRules = resolvePackUnlockRules(packWithoutUnlockRules);
    const packRules = resolvePackUnlockRules(CONTENT_PACK);
    expect(fallbackRules).toHaveLength(36);
    expect(fallbackRules.map((r) => r.id)).toEqual(packRules.map((r) => r.id));

    // Full codex + 1 clear must unlock all 36 rules even without content.unlockRules
    const allSpeciesIds = CONTENT_PACK.species.map((sp) => sp.id);
    const fullMeta: MetaProgress = {
      codex: buildCodex(allSpeciesIds),
      unlockedRelicIds: [],
      bestFloor: 5,
      runsCompleted: 1,
      runsAttempted: 1,
    };

    const evalFallback = evaluateMetaProgress(fullMeta, packWithoutUnlockRules);
    const evalPack = evaluateMetaProgress(fullMeta, CONTENT_PACK);

    expect(evalFallback.unlockedRuleIds).toHaveLength(36);
    expect(evalFallback.unlockedRuleIds).toEqual(evalPack.unlockedRuleIds);
    expect(evalFallback.unlockedStarterIds).toHaveLength(24);
    expect(evalFallback.unlockedStarterIds).toEqual(evalPack.unlockedStarterIds);
    expect(evalFallback.unlockedStartingRelicIds).toHaveLength(9);
    expect(evalFallback.unlockedStartingRelicIds).toEqual(evalPack.unlockedStartingRelicIds);
    expect(evalFallback.unlockedDifficultyIds).toEqual(['standard', 'ashen', 'abyssal']);

    // Intermediate milestone check: 5 bound species unlocks seal_stele; 6 corrode species unlocks corrode_abyss (not waiting for full 18-species clan_complete)
    const sixCorrodeIds = CONTENT_PACK.species
      .filter((sp) => sp.clan === 'corrode')
      .slice(0, 6)
      .map((sp) => sp.id);
    const midMeta: MetaProgress = {
      codex: buildCodex(sixCorrodeIds),
      unlockedRelicIds: [],
      bestFloor: 3,
      runsCompleted: 0,
      runsAttempted: 2,
    };
    const midEvalFallback = evaluateMetaProgress(midMeta, packWithoutUnlockRules);
    const midEvalPack = evaluateMetaProgress(midMeta, CONTENT_PACK);
    expect(midEvalFallback.unlockedRuleIds).toEqual(midEvalPack.unlockedRuleIds);
    expect(midEvalFallback.unlockedStarterIds).toContain('seal_stele');
    expect(midEvalFallback.unlockedStarterIds).toContain('corrode_abyss');
    expect(midEvalFallback.unlockedStartingRelicIds).toContain('relic_night_lantern');

    // Originality redline on src/save/progression.ts
    const repoRoot = path.resolve(import.meta.dirname, '..');
    const progSrc = fs.readFileSync(path.join(repoRoot, 'src/save/progression.ts'), 'utf8');
    expect(findForbiddenTerm(progSrc)).toBeNull();
  });
});
