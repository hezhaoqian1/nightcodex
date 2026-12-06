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
import { resolveNextSettlementUnlockGoal } from '../src/save/unlockGoals';
import { resolveBossArchetype } from '../src/sim/boss';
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
  type UnlockRuleDef,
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
  interface AuthoredTwoSlotElite {
    readonly floor: number;
    readonly encounterId: string;
    readonly frontSpeciesId: string;
    readonly backSpeciesId: string;
    readonly frontScaleBp: number | undefined;
    readonly backScaleBp: number | undefined;
    readonly hasBackEntry: boolean;
  }

  function deriveAuthoredTwoSlotElites(
    floors: readonly number[],
    content: ContentPack = CONTENT_PACK,
  ): readonly AuthoredTwoSlotElite[] {
    const byKey = new Map<string, AuthoredTwoSlotElite>();
    for (const floor of floors) {
      for (const entry of content.encounters) {
        if (entry.tier !== 'elite') continue;
        if (entry.floorMin > floor || entry.floorMax < floor) continue;
        const slots = entry.enemySlots;
        if (slots === undefined || slots.length !== 2) continue;
        const frontSlot = slots[0]!;
        const backSlot = slots[1]!;
        if (frontSlot.row !== 'front' || backSlot.row !== 'back') continue;

        const frontSpeciesId = frontSlot.speciesId.trim();
        const backSpeciesId = backSlot.speciesId.trim();
        const encounterId =
          entry.encounterId !== undefined && entry.encounterId.trim().length > 0
            ? entry.encounterId.trim()
            : `f${String(floor)}_${frontSpeciesId}_${backSpeciesId}`;
        const key = `${String(floor)}|${encounterId}`;
        const isBackEntry = entry.speciesId.trim() === backSpeciesId;
        const existing = byKey.get(key);
        if (existing === undefined) {
          byKey.set(key, {
            floor,
            encounterId,
            frontSpeciesId,
            backSpeciesId,
            frontScaleBp: frontSlot.levelScaleBp,
            backScaleBp: backSlot.levelScaleBp,
            hasBackEntry: isBackEntry,
          });
        } else {
          expect(existing.frontSpeciesId, `${encounterId} front consistency`).toBe(frontSpeciesId);
          expect(existing.backSpeciesId, `${encounterId} back consistency`).toBe(backSpeciesId);
          expect(existing.frontScaleBp, `${encounterId} frontScaleBp consistency`).toBe(
            frontSlot.levelScaleBp,
          );
          expect(existing.backScaleBp, `${encounterId} backScaleBp consistency`).toBe(
            backSlot.levelScaleBp,
          );
          if (isBackEntry && !existing.hasBackEntry) {
            byKey.set(key, { ...existing, hasBackEntry: true });
          }
        }
      }
    }
    return [...byKey.values()];
  }

  it('preserves authored [front, back] enemySlots on non-boss double-rare elite entries even when encounter.speciesId points to the secondary rare co-guardian', () => {
    const authoredElites = deriveAuthoredTwoSlotElites([3, 5]);
    const doubleRareElites = authoredElites.filter((tc) => tc.hasBackEntry);
    expect(doubleRareElites.length).toBeGreaterThanOrEqual(8);
    expect(doubleRareElites.some((tc) => tc.encounterId === 'enc_f3_elite_altar_tarn')).toBe(true);

    const floor3 = descendToFloor(42, 3);
    const floor5 = descendToFloor(42, 5);

    for (const tc of doubleRareElites) {
      const floorState = tc.floor === 3 ? floor3 : floor5;
      const battleFromBackEntry = stepIntoInjectedEncounter(floorState, tc.backSpeciesId, 'elite');
      const enemies = battleFromBackEntry.battle?.enemies ?? [];

      expect(battleFromBackEntry.battle?.isBoss, tc.encounterId).toBe(false);
      expect(enemies, tc.encounterId).toHaveLength(2);
      expect(enemies[0]?.speciesId, `${tc.encounterId} front must stay ${tc.frontSpeciesId}`).toBe(
        tc.frontSpeciesId,
      );
      expect(enemies[0]?.row, `${tc.encounterId} slot[0] row`).toBe('front');
      if (tc.frontScaleBp !== undefined) {
        expect(enemies[0]?.powerScaleBp, `${tc.encounterId} slot[0] scale`).toBe(tc.frontScaleBp);
      }

      expect(enemies[1]?.speciesId, `${tc.encounterId} back must stay ${tc.backSpeciesId}`).toBe(
        tc.backSpeciesId,
      );
      expect(enemies[1]?.row, `${tc.encounterId} slot[1] row`).toBe('back');
      if (tc.backScaleBp !== undefined) {
        expect(enemies[1]?.powerScaleBp, `${tc.encounterId} slot[1] scale`).toBe(tc.backScaleBp);
      }
    }
  });

  it('spawns all live Floor 3 & Floor 5 non-boss elites in canonical authored [front, back] order with matching overworld lead species across seeds', () => {
    const rawF3F5EliteEntries = CONTENT_PACK.encounters.filter(
      (entry) =>
        entry.tier === 'elite' &&
        ((entry.floorMin <= 3 && entry.floorMax >= 3) ||
          (entry.floorMin <= 5 && entry.floorMax >= 5)),
    );
    expect(rawF3F5EliteEntries.length).toBeGreaterThan(0);
    for (const entry of rawF3F5EliteEntries) {
      expect(
        entry.enemySlots,
        `${entry.encounterId ?? entry.speciesId} must author explicit 2-slot [front, back] enemySlots`,
      ).toHaveLength(2);
      expect(entry.enemySlots?.[0]?.row).toBe('front');
      expect(entry.enemySlots?.[1]?.row).toBe('back');
    }

    const authoredElites = deriveAuthoredTwoSlotElites([3, 5]);
    expect(authoredElites.length).toBeGreaterThanOrEqual(8);

    const authoredByFloorFront = new Map<string, AuthoredTwoSlotElite[]>();
    for (const tc of authoredElites) {
      const key = `${String(tc.floor)}|${tc.frontSpeciesId}`;
      const list = authoredByFloorFront.get(key) ?? [];
      list.push(tc);
      authoredByFloorFront.set(key, list);
    }

    const seenAuthoredEliteIds = new Set<string>();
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

        const candidates = authoredByFloorFront.get(`3|${enemies[0]!.speciesId}`);
        expect(
          candidates,
          `seed=${seed} F3 elite ${enc.id} spawned unexpected front ${enemies[0]!.speciesId}`,
        ).toBeDefined();
        const matched = candidates!.find((c) => c.backSpeciesId === enemies[1]?.speciesId);
        expect(
          matched,
          `seed=${seed} F3 elite ${enc.id} spawned unexpected pair [${enemies[0]!.speciesId}, ${enemies[1]?.speciesId ?? 'none'}]`,
        ).toBeDefined();
        expect(enc.speciesId, `seed=${seed} F3 ${enc.id} overworld lead must equal front`).toBe(
          matched!.frontSpeciesId,
        );
        if (matched!.frontScaleBp !== undefined) {
          expect(enemies[0]?.powerScaleBp).toBe(matched!.frontScaleBp);
        }
        if (matched!.backScaleBp !== undefined) {
          expect(enemies[1]?.powerScaleBp).toBe(matched!.backScaleBp);
        }
        seenAuthoredEliteIds.add(matched!.encounterId);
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

          const candidates = authoredByFloorFront.get(`5|${enemies[0]!.speciesId}`);
          expect(
            candidates,
            `seed=${seed} F5 elite ${enc.id} spawned unexpected front ${enemies[0]!.speciesId}`,
          ).toBeDefined();
          const matched = candidates!.find((c) => c.backSpeciesId === enemies[1]?.speciesId);
          expect(
            matched,
            `seed=${seed} F5 elite ${enc.id} spawned unexpected pair [${enemies[0]!.speciesId}, ${enemies[1]?.speciesId ?? 'none'}]`,
          ).toBeDefined();
          expect(enc.speciesId, `seed=${seed} F5 ${enc.id} overworld lead must equal front`).toBe(
            matched!.frontSpeciesId,
          );
          if (matched!.frontScaleBp !== undefined) {
            expect(enemies[0]?.powerScaleBp).toBe(matched!.frontScaleBp);
          }
          if (matched!.backScaleBp !== undefined) {
            expect(enemies[1]?.powerScaleBp).toBe(matched!.backScaleBp);
          }
          seenAuthoredEliteIds.add(matched!.encounterId);
        } else if (enc.tier === 'boss') {
          seenFloor5BossLeads.add(enc.speciesId);
        }
      }
    }

    // Positive control: every authored F3 & F5 2-slot elite (including all double-rare elites) spawned live without weight loss
    for (const tc of authoredElites) {
      expect(
        seenAuthoredEliteIds.has(tc.encounterId),
        `Authored elite ${tc.encounterId} (${tc.frontSpeciesId}/${tc.backSpeciesId}) must remain reachable across live seeds`,
      ).toBe(true);
    }

    // Positive control: Floor 5 boss pool rotates across all rare F5 guardians, canonicalizing
    // registered boss archetypes (e.g. `f5_warden_brazier`: `seal_edict` -> `ember_brazier`) to
    // their authored front lead while unregistered F5 elites still rotate front & back.
    const expectedFloor5BossLeads = new Set(
      CONTENT_PACK.encounters
        .filter((entry) => entry.tier === 'elite' && entry.floorMin <= 5 && entry.floorMax >= 5)
        .map((entry) => {
          const front = entry.enemySlots?.[0];
          const frontId = front?.row === 'front' ? front.speciesId.trim() : '';
          const bossSpec =
            frontId.length > 0
              ? resolveBossArchetype(5, entry.encounterId ?? '', frontId)
              : undefined;
          return bossSpec !== undefined &&
            (bossSpec.leadSpeciesIds.length === 0 || bossSpec.leadSpeciesIds.includes(frontId))
            ? frontId
            : entry.speciesId.trim();
        }),
    );
    expect(expectedFloor5BossLeads.size).toBeGreaterThanOrEqual(2);
    for (const bossLead of expectedFloor5BossLeads) {
      expect(
        seenFloor5BossLeads.has(bossLead),
        `Floor 5 boss pool must include guardian ${bossLead}`,
      ).toBe(true);
    }
    expect(seenFloor5BossLeads.has('seal_edict')).toBe(false);
  });

  it('still promotes Floor 5 Boss secondary leads to front with boss scaling, guards malformed non-front slot[0] on elites, and keeps deterministic 3-export pure kernel', () => {
    expect(Object.keys(simApi).sort()).toEqual(['createRun', 'stateHash', 'step']);

    const floor5 = descendToFloor(42, 5);
    const bossAbyss = stepIntoInjectedEncounter(floor5, 'corrode_abyss', 'boss');
    expect(bossAbyss.battle?.isBoss).toBe(true);
    // Live CONTENT_PACK now has 100% registered 5F Boss archetypes (f5_abyss_fume + f5_warden_brazier),
    // so injecting escort speciesId='corrode_abyss' canonicalizes to front Boss `corrode_fume` (6100bp).
    expect(bossAbyss.battle?.bossState?.archetypeId).toBe('f5_abyss_fume');
    expect(bossAbyss.battle?.enemies[0]?.speciesId).toBe('corrode_fume');
    expect(bossAbyss.battle?.enemies[0]?.row).toBe('front');
    expect(bossAbyss.battle?.enemies[0]?.powerScaleBp).toBe(6100);
    expect(bossAbyss.battle?.enemies[1]?.speciesId).toBe('corrode_abyss');
    expect(bossAbyss.battle?.enemies[1]?.row).toBe('back');
    expect(bossAbyss.battle?.enemies[1]?.powerScaleBp).toBe(5200);

    // Positive control: unregistered Floor 5 Boss secondary leads still promote to front (6100bp)
    const unregisteredF5Pack: ContentPack = {
      ...CONTENT_PACK,
      encounters: [
        ...CONTENT_PACK.encounters.filter(
          (e) => !((e.tier === 'boss' || e.tier === 'elite') && e.floorMin <= 5 && e.floorMax >= 5),
        ),
        {
          encounterId: 'enc_f5_unregistered_secondary',
          floorMin: 5,
          floorMax: 5,
          speciesId: 'corrode_abyss',
          partnerSpeciesId: 'corrode_moss',
          tier: 'elite',
          weight: 20,
          allowEvade: false,
          enemySlots: [
            { speciesId: 'corrode_moss', row: 'front', levelScaleBp: 6100, extraShield: 6 },
            { speciesId: 'corrode_abyss', row: 'back', levelScaleBp: 5200, extraShield: 3 },
          ],
        },
      ],
    };
    const unregisteredBoss = stepIntoInjectedEncounter(
      floor5,
      'corrode_abyss',
      'boss',
      unregisteredF5Pack,
    );
    expect(unregisteredBoss.battle?.isBoss).toBe(true);
    expect(unregisteredBoss.battle?.enemies[0]?.speciesId).toBe('corrode_abyss');
    expect(unregisteredBoss.battle?.enemies[0]?.row).toBe('front');
    expect(unregisteredBoss.battle?.enemies[0]?.powerScaleBp).toBe(6100);
    expect(unregisteredBoss.battle?.enemies[1]?.speciesId).toBe('corrode_moss');
    expect(unregisteredBoss.battle?.enemies[1]?.row).toBe('back');
    expect(unregisteredBoss.battle?.enemies[1]?.powerScaleBp).toBe(5200);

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

describe('R39 Cross-Team Fix #2: DEFAULT_UNLOCK_RULES synced dynamically to full SANCTUARY_UNLOCK_RULES (36+)', () => {
  it('syncs DEFAULT_UNLOCK_RULES with all SANCTUARY_UNLOCK_RULES (>=24 starters / >=9 starting relics / 3 difficulties) while preserving nocturnal ashen copy', () => {
    expect(DEFAULT_UNLOCK_RULES.length).toBeGreaterThanOrEqual(36);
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

    expect(starterCount).toBeGreaterThanOrEqual(24);
    expect(relicCount).toBeGreaterThanOrEqual(9);
    expect(difficultyCount).toBeGreaterThanOrEqual(3);
    expect(starterCount + relicCount + difficultyCount).toBe(SANCTUARY_UNLOCK_RULES.length);

    const ashenRule = DEFAULT_UNLOCK_RULES.find((r) => r.id === 'difficulty_ashen');
    expect(ashenRule?.detail).toBe(
      '解锁深夜试炼「灰烬深夜」：敌强 +12%、初始敌盾 +3、每层起始敌意 +5。',
    );
  });

  it('evaluates all SANCTUARY_UNLOCK_RULES identically when ContentPack.unlockRules is omitted', () => {
    const { unlockRules: _omitted, ...packWithoutUnlockRules } = CONTENT_PACK;
    void _omitted;

    const fallbackRules = resolvePackUnlockRules(packWithoutUnlockRules);
    const packRules = resolvePackUnlockRules(CONTENT_PACK);
    expect(fallbackRules.length).toBeGreaterThanOrEqual(36);
    expect(fallbackRules).toHaveLength(SANCTUARY_UNLOCK_RULES.length);
    expect(fallbackRules.map((r) => r.id)).toEqual(packRules.map((r) => r.id));

    const expectedStarterCount = new Set(
      SANCTUARY_UNLOCK_RULES.flatMap((r) =>
        r.reward.kind === 'starter_species' ? [r.reward.speciesId] : [],
      ),
    ).size;
    const expectedRelicCount = new Set(
      SANCTUARY_UNLOCK_RULES.flatMap((r) =>
        r.reward.kind === 'starting_relic' ? [r.reward.relicId] : [],
      ),
    ).size;

    // Full codex + 1 clear must unlock all rules even without content.unlockRules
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

    expect(evalFallback.unlockedRuleIds.length).toBeGreaterThanOrEqual(36);
    expect(evalFallback.unlockedRuleIds).toHaveLength(SANCTUARY_UNLOCK_RULES.length);
    expect(evalFallback.unlockedRuleIds).toEqual(evalPack.unlockedRuleIds);
    expect(evalFallback.unlockedStarterIds.length).toBeGreaterThanOrEqual(24);
    expect(evalFallback.unlockedStarterIds).toHaveLength(expectedStarterCount);
    expect(evalFallback.unlockedStarterIds).toEqual(evalPack.unlockedStarterIds);
    expect(evalFallback.unlockedStartingRelicIds.length).toBeGreaterThanOrEqual(9);
    expect(evalFallback.unlockedStartingRelicIds).toHaveLength(expectedRelicCount);
    expect(evalFallback.unlockedStartingRelicIds).toEqual(evalPack.unlockedStartingRelicIds);
    expect(evalFallback.unlockedDifficultyIds).toEqual(['standard', 'ashen', 'abyssal']);

    // Intermediate milestone check: 6 corrode species unlocks seal_stele, relic_night_lantern, and corrode_abyss (not waiting for full clan_complete)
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

  it('evaluates cleanly with a simulated 4/5 Run-1 unlock curve (starter_seal_stele=4, relic_start_night_lantern=5) and 38-rule custom ContentPack', () => {
    const existingStarterIds = new Set(
      SANCTUARY_UNLOCK_RULES.flatMap((r) =>
        r.reward.kind === 'starter_species' ? [r.reward.speciesId] : [],
      ),
    );
    const existingRelicIds = new Set(
      SANCTUARY_UNLOCK_RULES.flatMap((r) =>
        r.reward.kind === 'starting_relic' ? [r.reward.relicId] : [],
      ),
    );
    const extraStarter = CONTENT_PACK.species.find((sp) => !existingStarterIds.has(sp.id));
    const extraRelic = CONTENT_PACK.relics.find((rel) => !existingRelicIds.has(rel.id));
    expect(extraStarter).toBeDefined();
    expect(extraRelic).toBeDefined();

    const maxOrder = SANCTUARY_UNLOCK_RULES.reduce((acc, r) => Math.max(acc, r.order), 0);
    const adjustedRules: readonly UnlockRuleDef[] = [
      ...SANCTUARY_UNLOCK_RULES.map((rule): UnlockRuleDef => {
        if (rule.id === 'starter_seal_stele') {
          return {
            ...rule,
            condition: { kind: 'codex_bound_count', count: 4 },
            conditionLabel: '兽谱累计入谱 4 种夜兽',
          };
        }
        if (rule.id === 'relic_start_night_lantern') {
          return {
            ...rule,
            condition: { kind: 'codex_bound_count', count: 5 },
            conditionLabel: '兽谱累计入谱 5 种夜兽',
          };
        }
        return rule;
      }),
      {
        id: 'sim_batch8b_extra_starter',
        order: maxOrder + 2,
        reward: { kind: 'starter_species', speciesId: extraStarter!.id },
        condition: { kind: 'codex_bound_count', count: 54 },
        title: extraStarter!.name,
        conditionLabel: '兽谱累计入谱 54 种夜兽',
      },
      {
        id: 'sim_batch8b_extra_relic',
        order: maxOrder + 4,
        reward: { kind: 'starting_relic', relicId: extraRelic!.id },
        condition: { kind: 'codex_bound_count', count: 60 },
        title: extraRelic!.name,
        conditionLabel: '兽谱累计入谱 60 种夜兽',
      },
    ];
    expect(adjustedRules.length).toBeGreaterThanOrEqual(38);

    const simulatedPack: ContentPack = {
      ...CONTENT_PACK,
      unlockRules: adjustedRules,
    };

    const evalBound = (speciesIds: readonly string[], runsCompleted = 0) =>
      evaluateMetaProgress(
        {
          codex: buildCodex(speciesIds),
          unlockedRelicIds: [],
          bestFloor: runsCompleted > 0 ? 5 : 2,
          runsCompleted,
          runsAttempted: Math.max(1, runsCompleted),
        },
        simulatedPack,
      );

    // 3 bound (Run-1 start): seal_stele is 3/4 (remaining 1), night_lantern is 3/5 (remaining 2)
    const threeBound = ['echo_eave', 'corrode_moss', 'ember_candle'];
    const ev3 = evalBound(threeBound);
    expect(ev3.unlockedStarterIds).not.toContain('seal_stele');
    expect(ev3.unlockedStartingRelicIds).toEqual([]);
    expect(ev3.rules.find((r) => r.rule.id === 'starter_seal_stele')).toMatchObject({
      unlocked: false,
      current: 3,
      target: 4,
      remaining: 1,
      progressLabel: '3/4',
    });
    expect(resolveNextSettlementUnlockGoal(buildCodex(threeBound), simulatedPack, null)).toMatchObject({
      id: 'starter_seal_stele',
      remaining: 1,
    });

    // 4 bound (1 per clan): seal_stele unlocks at 4, night_lantern is 4/5 (remaining 1)
    const fourBound = [...threeBound, 'seal_stele'];
    const ev4 = evalBound(fourBound);
    expect(ev4.unlockedStarterIds).toContain('seal_stele');
    expect(ev4.unlockedStartingRelicIds).toEqual([]);
    expect(ev4.rules.find((r) => r.rule.id === 'relic_start_night_lantern')).toMatchObject({
      unlocked: false,
      current: 4,
      target: 5,
      remaining: 1,
      progressLabel: '4/5',
    });
    expect(resolveNextSettlementUnlockGoal(buildCodex(fourBound), simulatedPack, null)).toMatchObject({
      id: 'relic_start_night_lantern',
      remaining: 1,
    });

    // 5 bound: night_lantern unlocks at exact 5
    const fiveBound = [...fourBound, 'echo_bamboo'];
    const ev5 = evalBound(fiveBound);
    expect(ev5.unlockedStarterIds).toContain('seal_stele');
    expect(ev5.unlockedStartingRelicIds).toEqual(['relic_night_lantern']);

    // Full codex + 1 clear: unlocks all 38+ rules including the 2 appended Batch 8B rules
    const evFull = evalBound(
      CONTENT_PACK.species.map((sp) => sp.id),
      1,
    );
    expect(evFull.unlockedRuleIds).toHaveLength(adjustedRules.length);
    expect(evFull.rules.every((r) => r.unlocked)).toBe(true);
    expect(evFull.unlockedStarterIds).toContain(extraStarter!.id);
    expect(evFull.unlockedStartingRelicIds).toContain(extraRelic!.id);
  });
});
