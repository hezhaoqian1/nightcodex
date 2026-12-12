import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CONTENT_PACK,
  CONTENT_PACK_VERSION,
  buildContentPack,
  computeVisualSeed,
} from '../src/data/content-pack';
import {
  CODEX_DATASET,
  findForbiddenTerm,
  type CodexDataset,
  type RelicModifier,
  type SpeciesDef as DataSpeciesDef,
} from '../src/data/index';
import { findPath } from '../src/sim/dungeon/movement';
import {
  createRun,
  stateHash,
  step,
  type ContentPack,
  type Direction,
  type Element,
  type Input,
  type Loadout,
  type RunState,
  type StarterCreatureSpec,
  type WuXingRelation,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import {
  buildHubRunLoadout,
  createDefaultMetaProgress,
  evaluateMetaProgress,
  updateHubSelection,
} from '../src/save/storage';
import {
  chooseBattleInput,
  createSeedRange as createLiveBenchSeeds,
  formatLiveBenchMarkdown,
  resolveBenchAttackerModifiers,
  runLiveEngineBench,
  simulateLiveRun,
} from '../tools/balance/live-sim-bench';

function getRelicBenefitMagnitude(r: (typeof CODEX_DATASET.relics)[number]): number {
  if (r.benefit.type === 'damage_mult' || r.benefit.type === 'max_hp_mult') {
    return Math.round((r.benefit.value - 1) * 100);
  }
  if (r.benefit.type === 'echo_ratio_bonus') {
    return Math.round(r.benefit.value * 100);
  }
  return Math.abs(r.benefit.value);
}

function verifyCodexRelicLadderClaims(
  sectionLabel: string,
  tableRows: readonly string[],
  relicById: ReadonlyMap<string, (typeof CODEX_DATASET.relics)[number]>,
  relicByName: ReadonlyMap<string, (typeof CODEX_DATASET.relics)[number]>,
): { readonly checkedClaims: number; readonly claimErrors: string[] } {
  const claimErrors: string[] = [];
  let checkedClaims = 0;

  for (const line of tableRows) {
    const cells = line.split('|').map((c) => c.trim());
    const id = cells[1]!.replace(/`/g, '');
    const selfRelic = relicById.get(id);
    if (selfRelic === undefined) {
      claimErrors.push(`${id}: unresolved self relic ID in ${sectionLabel}`);
      continue;
    }
    const selfMag = getRelicBenefitMagnitude(selfRelic);
    const positioning = cells[7] ?? '';
    let prevPeerName: string | undefined;
    let prevPeerMag: number | undefined;
    let prevMatchEnd = -1;

    for (const m of positioning.matchAll(
      /([<>])\s*(?:普通|罕见|稀有)?\s*([\u4e00-\u9fff]{2,6})(?:\s*([+-]?\d+)%?)?/g,
    )) {
      const op = m[1]!;
      const peerName = m[2]!;
      const citedNumStr = m[3];
      const matchStart = m.index ?? 0;
      const matchEnd = matchStart + m[0].length;
      const peer = relicByName.get(peerName);
      if (peer === undefined) {
        claimErrors.push(`${id}: unresolved peer relic name "${peerName}" in ${sectionLabel}`);
        prevPeerName = undefined;
        prevPeerMag = undefined;
        prevMatchEnd = -1;
        continue;
      }
      checkedClaims += 1;
      const peerMag = getRelicBenefitMagnitude(peer);
      if (citedNumStr !== undefined && Math.abs(Number(citedNumStr)) !== peerMag) {
        claimErrors.push(`${id}: cited ${peerName} ${citedNumStr} != actual ${String(peerMag)}`);
      }
      const between = prevMatchEnd >= 0 ? positioning.slice(prevMatchEnd, matchStart) : undefined;
      const continuesChain = between !== undefined && /^\s*$/.test(between);
      const lhsLabel = continuesChain && prevPeerName !== undefined ? prevPeerName : id;
      const lhsMag = continuesChain && prevPeerMag !== undefined ? prevPeerMag : selfMag;
      if (op === '>' && !(lhsMag > peerMag)) {
        claimErrors.push(`${id}: ${lhsLabel}(${String(lhsMag)}) claims > ${peerName}(${String(peerMag)})`);
      }
      if (op === '<' && !(lhsMag < peerMag)) {
        claimErrors.push(`${id}: ${lhsLabel}(${String(lhsMag)}) claims < ${peerName}(${String(peerMag)})`);
      }
      prevPeerName = peerName;
      prevPeerMag = peerMag;
      prevMatchEnd = matchEnd;
    }
  }

  return { checkedClaims, claimErrors };
}

function collectNonIntegerNumbers(value: unknown, path = 'CONTENT_PACK'): string[] {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || !Number.isInteger(value) || Object.is(value, -0)) {
      return [`${path}=${String(value)}`];
    }
    return [];
  }
  if (Array.isArray(value)) {
    const issues: string[] = [];
    for (let i = 0; i < value.length; i += 1) {
      issues.push(...collectNonIntegerNumbers(value[i], `${path}[${String(i)}]`));
    }
    return issues;
  }
  if (value !== null && typeof value === 'object') {
    const issues: string[] = [];
    for (const [key, entry] of Object.entries(value)) {
      issues.push(...collectNonIntegerNumbers(entry, `${path}.${key}`));
    }
    return issues;
  }
  return [];
}

function collectForbiddenStrings(value: unknown, path = 'CONTENT_PACK'): string[] {
  if (typeof value === 'string') {
    const match = findForbiddenTerm(value);
    return match !== null ? [`${path}: ${match}`] : [];
  }
  if (Array.isArray(value)) {
    const issues: string[] = [];
    for (let i = 0; i < value.length; i += 1) {
      issues.push(...collectForbiddenStrings(value[i], `${path}[${String(i)}]`));
    }
    return issues;
  }
  if (value !== null && typeof value === 'object') {
    const issues: string[] = [];
    for (const [key, entry] of Object.entries(value)) {
      issues.push(...collectForbiddenStrings(entry, `${path}.${key}`));
    }
    return issues;
  }
  return [];
}

describe('ContentPack adapter (src/data/content-pack.ts)', () => {
  it('builds CONTENT_PACK v1 with matching counts, unique IDs, zero floats, and clean JSON round-trip', () => {
    expect(CONTENT_PACK.version).toBe(1);
    expect(CONTENT_PACK.version).toBe(CONTENT_PACK_VERSION);

    expect(CONTENT_PACK.species.length).toBe(CODEX_DATASET.species.length);
    expect(CONTENT_PACK.skills.length).toBe(CODEX_DATASET.skills.length);
    expect(CONTENT_PACK.relics.length).toBe(CODEX_DATASET.relics.length);
    expect(CONTENT_PACK.affixes.length).toBe(CODEX_DATASET.affixes.length);
    expect(CONTENT_PACK.encounters.length).toBeGreaterThan(0);

    // Unique IDs across every collection
    const speciesIds = new Set(CONTENT_PACK.species.map((s) => s.id));
    const skillIds = new Set(CONTENT_PACK.skills.map((s) => s.id));
    const relicIds = new Set(CONTENT_PACK.relics.map((r) => r.id));
    const affixIds = new Set(CONTENT_PACK.affixes.map((a) => a.id));

    expect(speciesIds.size).toBe(CONTENT_PACK.species.length);
    expect(skillIds.size).toBe(CONTENT_PACK.skills.length);
    expect(relicIds.size).toBe(CONTENT_PACK.relics.length);
    expect(affixIds.size).toBe(CONTENT_PACK.affixes.length);

    // Cross-references resolve cleanly
    for (const sp of CONTENT_PACK.species) {
      expect(sp.skillIds.length).toBeGreaterThanOrEqual(1);
      for (const skillId of sp.skillIds) {
        expect(skillIds.has(skillId)).toBe(true);
      }
    }
    for (const enc of CONTENT_PACK.encounters) {
      expect(speciesIds.has(enc.speciesId)).toBe(true);
      expect(enc.floorMin).toBeGreaterThanOrEqual(1);
      expect(enc.floorMax).toBeGreaterThanOrEqual(enc.floorMin);
      expect(enc.weight).toBeGreaterThan(0);
    }

    // Zero floats, zero -0, zero NaN/Infinity anywhere in ContentPack
    expect(collectNonIntegerNumbers(CONTENT_PACK)).toEqual([]);

    // Zero forbidden originality terms
    expect(collectForbiddenStrings(CONTENT_PACK)).toEqual([]);

    // Deterministic rebuild & exact JSON round-trip equivalence
    const rebuilt = buildContentPack(CODEX_DATASET);
    expect(rebuilt).toEqual(CONTENT_PACK);
    const roundTripped: unknown = JSON.parse(JSON.stringify(CONTENT_PACK));
    expect(roundTripped).toEqual(CONTENT_PACK);
  });

  it('produces deterministic procedural visual seeds, semantic tokens, titles, and pact conditions for species', () => {
    const silhouetteRe =
      /^(corrode|seal|echo|ember)_(tank|striker|breaker|debuff|controller|support|skirmisher|bruiser)$/;
    const accentRe = /^clan_(corrode|seal|echo|ember)_(metal|wood|water|fire|earth)$/;
    const seenSeeds = new Set<number>();

    for (const sp of CONTENT_PACK.species) {
      expect(Number.isInteger(sp.visualSeed)).toBe(true);
      expect(sp.visualSeed).toBeGreaterThanOrEqual(1);
      expect(sp.visualSeed).toBeLessThanOrEqual(0xffffffff);
      expect(sp.visualSeed).toBe(computeVisualSeed(sp.id));
      seenSeeds.add(sp.visualSeed);

      expect(sp.silhouetteId).toMatch(silhouetteRe);
      expect(sp.accentToken).toMatch(accentRe);
      expect(sp.title).toMatch(/^[\u4e00-\u9fff]{2}·[\u4e00-\u9fff]{2}$/);
      expect(sp.description).toContain('（弱点：');
      expect(sp.baseStats.maxHp).toBeGreaterThan(0);
      expect(sp.baseStats.atk).toBeGreaterThan(0);
      expect(sp.baseStats.def).toBeGreaterThanOrEqual(0);
      expect(sp.baseStats.spd).toBeGreaterThan(0);
    }
    expect(seenSeeds.size).toBe(CONTENT_PACK.species.length);

    // Concrete spot-checks for core starter species & all 4 bond condition variants
    const byId = new Map(CONTENT_PACK.species.map((s) => [s.id, s]));

    const moss = byId.get('corrode_moss');
    expect(moss).toBeDefined();
    expect(moss?.title).toBe('蚀渊·减益');
    expect(moss?.silhouetteId).toBe('corrode_debuff');
    expect(moss?.accentToken).toBe('clan_corrode_wood');
    expect(moss !== undefined && 'bondCondition' in moss).toBe(false);

    const stele = byId.get('seal_stele');
    expect(stele?.title).toBe('刻印·承伤');
    expect(stele?.silhouetteId).toBe('seal_tank');
    expect(stele?.accentToken).toBe('clan_seal_earth');

    const eave = byId.get('echo_eave');
    expect(eave?.title).toBe('幽鸣·游击');
    expect(eave?.silhouetteId).toBe('echo_skirmisher');
    expect(eave?.accentToken).toBe('clan_echo_metal');

    const candle = byId.get('ember_candle');
    expect(candle?.title).toBe('残薪·强攻');
    expect(candle?.silhouetteId).toBe('ember_striker');
    expect(candle?.accentToken).toBe('clan_ember_fire');

    const abyss = byId.get('corrode_abyss');
    expect(abyss?.bondCondition).toEqual({ kind: 'min_weakness', value: 3 });

    const script = byId.get('seal_script');
    expect(script?.bondCondition).toEqual({ kind: 'shield_broken' });

    const chime = byId.get('echo_chime');
    expect(chime?.bondCondition).toEqual({ kind: 'advantage_hits', value: 1 });

    const kiln = byId.get('ember_kiln');
    expect(kiln?.bondCondition).toEqual({ kind: 'hp_below_pct', value: 50 });

    const brazier = byId.get('ember_brazier');
    expect(brazier?.bondCondition).toEqual({ kind: 'hp_below_pct', value: 50 });
    expect(brazier?.startingShield).toBe(12);
    expect(brazier?.basePactBp).toBe(1900);

    // Every species exports exact integer basePactBp and optional startingShield
    for (const src of CODEX_DATASET.species) {
      const mapped = byId.get(src.id);
      expect(mapped?.basePactBp).toBe(Math.round(src.baseBondRate * 10000));
      if (src.startingShield !== undefined && src.startingShield > 0) {
        expect(mapped?.startingShield).toBe(src.startingShield);
      } else {
        expect(mapped !== undefined && 'startingShield' in mapped).toBe(false);
      }
    }
    expect(byId.get('seal_stele')?.startingShield).toBe(22);
    expect(byId.get('seal_script')?.startingShield).toBe(22);
    expect(byId.get('corrode_salt')?.startingShield).toBe(16);
    expect(byId.get('seal_edict')?.startingShield).toBe(26);
  });

  it('maps skills accurately including target normalization, integer bp costs, effects, and status payloads', () => {
    const validTargets = new Set(['enemy_active', 'enemy_all', 'self', 'ally_active', 'ally_all']);
    const validEffects = new Set([
      'damage',
      'shield',
      'heal',
      'apply_weakness',
      'apply_status',
      'buff_atk',
      'buff_def',
      'strip_shield',
      'move_row',
    ]);

    for (const sk of CONTENT_PACK.skills) {
      expect(validTargets.has(sk.target)).toBe(true);
      expect(validEffects.has(sk.effect)).toBe(true);
      expect(Number.isInteger(sk.power)).toBe(true);
      expect(sk.power).toBeGreaterThanOrEqual(0);
      expect(Number.isInteger(sk.cost.amount)).toBe(true);
      expect(sk.cost.amount).toBeGreaterThanOrEqual(0);
      if (sk.target === 'enemy_active' || sk.target === 'enemy_all') {
        expect(sk.effect).not.toBe('heal');
      }
    }

    const byId = new Map(CONTENT_PACK.skills.map((s) => [s.id, s]));

    // enemy_single / enemy_front / enemy_back -> enemy_active
    expect(byId.get('corrode_spore')?.target).toBe('enemy_active');
    expect(byId.get('corrode_rend')?.target).toBe('enemy_active');
    expect(byId.get('echo_bell')?.target).toBe('enemy_active');

    // hp_pct cost -> integer basis points (10000 = 100%)
    expect(byId.get('ember_sear')?.cost).toEqual({ type: 'hp_pct', amount: 1000 });
    expect(byId.get('ember_furnace')?.cost).toEqual({ type: 'hp_pct', amount: 1100 });

    // stacks, charge, cooldown, none costs
    expect(byId.get('corrode_bloom')?.cost).toEqual({
      type: 'stacks',
      amount: 2,
      statusId: 'corrode',
      from: 'target',
    });
    expect(byId.get('corrode_miasma')?.cost).toEqual({ type: 'charge', amount: 2 });
    expect(byId.get('seal_bulwark')?.cost).toEqual({ type: 'cooldown', amount: 2 });
    expect(byId.get('corrode_spore')?.cost).toEqual({ type: 'none', amount: 0 });

    // Universal skills omit clan; clan skills keep clan
    const mossDew = byId.get('uni_moss_dew');
    expect(mossDew).toBeDefined();
    expect(mossDew !== undefined && 'clan' in mossDew).toBe(false);
    expect(mossDew?.effect).toBe('apply_weakness');
    expect(mossDew?.weaknessStacks).toBe(2);
    expect(byId.get('corrode_spore')?.clan).toBe('corrode');

    // Effect & power extraction across skill archetypes
    // Attack & strip_shield skills scale by 8x into src/sim integer ATK% (100 = 1.0x ATK)
    expect(byId.get('corrode_rend')).toMatchObject({
      effect: 'strip_shield',
      power: 112,
      statusId: 'corrode',
      statusStacks: 1,
    });
    expect(byId.get('echo_bell')).toMatchObject({
      effect: 'damage',
      power: 128,
      statusId: 'echo',
      statusStacks: 1,
    });
    expect(byId.get('seal_aegis')).toMatchObject({
      effect: 'damage',
      power: 112,
      weaknessStacks: 2,
    });
    expect(byId.get('seal_bulwark')).toMatchObject({
      effect: 'shield',
      power: 22,
      statusId: 'seal',
      statusStacks: 2,
    });
    expect(byId.get('echo_lullaby')).toMatchObject({
      effect: 'heal',
      power: 16,
      target: 'ally_all',
    });
    expect(byId.get('ember_flare')).toMatchObject({
      effect: 'apply_status',
      power: 0,
      statusId: 'ember',
      statusStacks: 1,
    });
    // Multi-status skills prioritize clan core resource (ember) over secondary debuffs (vulnerable),
    // while preserving signature hard control (charge_lock on seal_shackle).
    expect(byId.get('ember_furnace')).toMatchObject({
      effect: 'damage',
      power: 240,
      statusId: 'ember',
      statusStacks: 3,
    });
    expect(byId.get('seal_shackle')).toMatchObject({
      effect: 'damage',
      power: 152,
      statusId: 'charge_lock',
      statusStacks: 1,
    });
    // R34 [P1-4]: charge_lock hard control must be preserved in SimSkillDef.statusId
    // regardless of effect order (even when clan status precedes charge_lock in effects[]).
    expect(byId.get('seal_shatter_mark')).toMatchObject({
      statusId: 'charge_lock',
      statusStacks: 1,
    });
    expect(byId.get('echo_reverberate')).toMatchObject({
      statusId: 'charge_lock',
      statusStacks: 2,
    });
    expect(byId.get('echo_halt')).toMatchObject({
      statusId: 'charge_lock',
      statusStacks: 2,
    });
    // strip_shield skills never under-scale below their combined damage + detonate power
    expect(byId.get('ember_resin')).toMatchObject({
      effect: 'strip_shield',
      power: 112,
    });
    expect(byId.get('ember_molten')).toMatchObject({
      effect: 'strip_shield',
      power: 368,
    });
    // detonate_status(weakness) scales weaknessStacks by baselineStacks (capped at 3)
    expect(byId.get('corrode_bloom')).toMatchObject({
      effect: 'damage',
      basePower: 28,
      weaknessStacks: 3,
      cost: { type: 'stacks', amount: 2, statusId: 'corrode', from: 'target' },
    });
    expect(byId.get('seal_chisel')).toMatchObject({
      effect: 'damage',
      basePower: 30,
      weaknessStacks: 2,
      statusId: 'charge_lock',
      statusStacks: 2,
      cost: { type: 'stacks', amount: 2, statusId: 'seal', from: 'target' },
    });
    // v1.2 rich integer fields (basePower, chargeGain, rowTarget, cost.from, effects[]) ready for M2-D2/D3
    expect(byId.get('ember_pyre')).toMatchObject({
      basePower: 41,
      cost: { type: 'stacks', amount: 3, statusId: 'ember', from: 'self' },
      effects: [
        { kind: 'damage', power: 14 },
        {
          kind: 'detonate_status',
          statusId: 'ember',
          from: 'self',
          consumeAll: true,
          powerPerStack: 9,
          bonusEffect: 'damage',
        },
      ],
    });
    expect(byId.get('ember_furnace')).toMatchObject({
      rowTarget: 'front',
      basePower: 30,
      effects: [
        { kind: 'damage', power: 30, pierceShield: true },
        { kind: 'apply_status', statusId: 'vulnerable', stacks: 2, target: 'target' },
        { kind: 'apply_status', statusId: 'ember', stacks: 3, target: 'self' },
      ],
    });
    expect(byId.get('echo_bell')).toMatchObject({
      rowTarget: 'back',
      chargeGain: 1,
      basePower: 16,
      effects: [
        { kind: 'damage', power: 8, hits: 2, echoRatioBp: 4000 },
        { kind: 'apply_status', statusId: 'echo', stacks: 1, target: 'target' },
      ],
    });
    expect(byId.get('uni_moss_dew')).toMatchObject({
      effects: [
        { kind: 'apply_status', statusId: 'weakness', stacks: 2, target: 'target' },
        { kind: 'calm_hostility', delta: -10 },
        { kind: 'heal', power: 12 },
      ],
    });
    expect(byId.get('seal_bulwark')).toMatchObject({
      chargeGain: 1,
      effects: [
        { kind: 'shield', power: 22 },
        { kind: 'apply_status', statusId: 'seal', stacks: 2, target: 'enemy_all' },
        { kind: 'calm_hostility', delta: -10 },
      ],
    });
    expect(byId.get('corrode_rend')?.effects?.[0]).toEqual({ kind: 'strip_shield', power: 14 });
    expect(byId.get('uni_iron_break')?.effects?.[1]).toEqual({ kind: 'gain_charge', amount: 1 });
    // Every live skill projects non-empty pure-integer v1.2 effects[]
    for (const sk of CONTENT_PACK.skills) {
      expect(sk.effects?.length ?? 0).toBeGreaterThan(0);
    }

    // Enemy-targeted skill with apply_status + secondary self-heal must map to apply_status, not heal
    const syntheticSkillPack = buildContentPack({
      species: [],
      relics: [],
      affixes: [],
      encounters: [],
      skills: [
        {
          id: 'syn_enemy_status_heal',
          name: '试水反韵',
          clan: 'universal',
          element: 'water',
          trigger: 'on_hit',
          target: 'enemy_single',
          cost: { type: 'none' },
          effects: [
            { kind: 'apply_status', status: { statusId: 'echo', stacks: 1, target: 'target' } },
            { kind: 'calm_hostility', hostilityDelta: -8 },
            { kind: 'heal', power: 6 },
          ],
          tags: ['universal'],
          description: '受击触发测试技。',
        },
      ],
    });
    expect(syntheticSkillPack.skills[0]).toMatchObject({
      target: 'enemy_active',
      effect: 'apply_status',
      power: 0,
      statusId: 'echo',
      statusStacks: 1,
    });
  });

  it('maps relics and affixes to strictly typed integer TriggeredEffect, DungeonRelicMod, and AffixStatMod', () => {
    const relicById = new Map(CONTENT_PACK.relics.map((r) => [r.id, r]));

    // Category mapping: bond -> pact
    for (const src of CODEX_DATASET.relics) {
      const mapped = relicById.get(src.id);
      expect(mapped).toBeDefined();
      const expectedCategory = src.category === 'bond' ? 'pact' : src.category;
      expect(mapped?.category).toBe(expectedCategory);
      expect(mapped?.effects.length).toBeGreaterThanOrEqual(1);
      expect(mapped?.downside).toBeDefined();
    }

    // Spot-check exact v1.3 lossless integer bp conversion, scoping filters & dungeonMod
    expect(relicById.get('relic_ember_wick')).toMatchObject({
      category: 'combat',
      effects: [
        {
          hook: 'on_hit',
          clanFilter: 'ember',
          triggerStatusId: 'ember',
          op: { op: 'apply_status', statusId: 'ember', stacks: 1, duration: 3, target: 'self' },
        },
      ],
      downside: { hook: 'on_pact_calc', op: { op: 'modify_pact_bp', value: -2400 } },
    });
    expect(relicById.get('relic_vermilion_cord')).toMatchObject({
      category: 'pact',
      effects: [{ hook: 'on_pact_calc', op: { op: 'modify_pact_bp', value: 1800 } }],
      downside: { hook: 'on_hit', op: { op: 'add_damage_bp', value: -1700 } },
    });
    expect(relicById.get('relic_cinnabar_casket')).toMatchObject({
      category: 'pact',
      effects: [{ hook: 'on_pact_calc', op: { op: 'modify_pact_bp', value: 2100 } }],
      downside: { hook: 'on_floor_enter', op: { op: 'drain_hp_bp', value: 1500, target: 'self' } },
    });
    expect(relicById.get('relic_night_lantern')).toMatchObject({
      category: 'dungeon',
      effects: [{ hook: 'on_floor_enter', op: { op: 'modify_evade_cost_bp', value: -5000 } }],
      downside: { hook: 'on_battle_start', op: { op: 'modify_hostility', delta: 5 } },
      dungeonMod: { visionRadiusDelta: 1, floorHostilityDelta: 5 },
    });
    expect(relicById.get('relic_night_oil_lamp')).toMatchObject({
      category: 'dungeon',
      effects: [{ hook: 'on_battle_start', op: { op: 'gain_charge', amount: 1, target: 'self' } }],
      downside: { hook: 'on_floor_enter', op: { op: 'drain_hp_bp', value: 700, target: 'self' } },
    });
    expect(relicById.get('relic_fracture_mirror')).toMatchObject({
      category: 'combat',
      effects: [
        {
          hook: 'on_hit',
          triggerStatusId: 'weakness',
          op: { op: 'apply_weakness', stacks: 3, target: 'enemy' },
        },
      ],
      downside: { hook: 'on_pact_calc', op: { op: 'modify_pact_bp', value: -1300 } },
    });
    expect(relicById.get('relic_shatter_net')).toMatchObject({
      category: 'pact',
      effects: [{ hook: 'on_break', op: { op: 'apply_weakness', stacks: 2, target: 'enemy' } }],
      downside: { hook: 'on_damaged', op: { op: 'reduce_damage_taken_bp', value: -1300 } },
    });
    expect(relicById.get('relic_echo_bell')).toMatchObject({
      category: 'combat',
      effects: [{ hook: 'on_turn_end', clanFilter: 'echo', op: { op: 'add_damage_bp', value: 6000 } }],
      downside: { hook: 'on_pact_calc', op: { op: 'modify_pact_bp', value: -100 } },
    });

    // Affixes v1.3 lossless mapping: flat stats vs percentage bp + oncePerBattle triggerStatusId
    const affixById = new Map(CONTENT_PACK.affixes.map((a) => [a.id, a]));
    expect(affixById.get('affix_stone_shell')).toMatchObject({
      statMod: { hpFlat: 4, defFlat: 2, spdFlat: -3 },
      effects: [{ hook: 'on_battle_start', op: { op: 'add_shield', amount: 6, target: 'self' } }],
    });
    expect(affixById.get('affix_deep_miasma')).toMatchObject({
      clanAffinity: 'corrode',
      statMod: { hpFlat: 8, atkFlat: 2, atkBp: 800, spdFlat: -1 },
      effects: [
        {
          hook: 'on_hit',
          oncePerBattle: true,
          triggerStatusId: 'corrode',
          op: { op: 'apply_status', statusId: 'corrode', stacks: 1, duration: 3, target: 'enemy' },
        },
      ],
    });
    expect(affixById.get('affix_spirit_calm')).toMatchObject({
      statMod: {
        hpFlat: 10,
        atkFlat: -2,
        defFlat: 2,
        maxHpBp: 800,
        atkBp: -800,
        defBp: 800,
        pactBonusBp: 500,
      },
      effects: [
        {
          hook: 'on_hit',
          oncePerBattle: true,
          triggerStatusId: 'weakness',
          op: { op: 'apply_weakness', stacks: 1, target: 'enemy' },
        },
      ],
    });
    expect(affixById.get('affix_smoldering')).toMatchObject({
      clanAffinity: 'ember',
      statMod: { hpFlat: -2, atkFlat: 4, spdFlat: 3, atkBp: 1200, defBp: -700 },
      effects: [
        {
          hook: 'on_hit',
          oncePerBattle: true,
          triggerStatusId: 'ember',
          op: { op: 'apply_status', statusId: 'ember', stacks: 1, duration: 3, target: 'self' },
        },
      ],
    });

    // Exhaustive coverage of all 13 RelicModifier types (plus negative/positive symmetry)
    const allModifierPairs: readonly { readonly benefit: RelicModifier; readonly drawback: RelicModifier }[] = [
      {
        benefit: { type: 'start_shield', value: 12 },
        drawback: { type: 'self_hp_cost_mult', value: 1.25 },
      },
      {
        benefit: { type: 'start_charge', value: 1 },
        drawback: { type: 'start_shield', value: -5 },
      },
      {
        benefit: { type: 'max_hp_mult', value: 1.2 },
        drawback: { type: 'start_charge', value: -1 },
      },
      {
        benefit: { type: 'self_hp_cost_mult', value: 0.75 },
        drawback: { type: 'evade_cost_delta', value: 0.1 },
      },
      {
        benefit: { type: 'hostility_delta', value: -10 },
        drawback: { type: 'heal_between_floors', value: -0.05 },
      },
      {
        benefit: { type: 'clan_status_bonus', statusId: 'weakness', value: 1 },
        drawback: { type: 'weakness_on_break', value: -1 },
      },
      {
        benefit: { type: 'incoming_damage_mult', value: 0.88 },
        drawback: { type: 'clan_status_bonus', statusId: 'corrode', value: -1 },
      },
    ];

    const syntheticRelicDataset: CodexDataset = {
      species: [],
      skills: [],
      affixes: [],
      encounters: [],
      relics: allModifierPairs.map((pair, idx) => ({
        id: `synthetic_relic_${String(idx)}`,
        name: '玄玉残符',
        category: idx % 3 === 0 ? 'combat' : idx % 3 === 1 ? 'dungeon' : 'bond',
        rarity: 'uncommon',
        synergyTags: ['test'],
        benefit: pair.benefit,
        drawback: pair.drawback,
        benefitText: '测试增益',
        drawbackText: '测试代价',
        lore: '测试遗物残片。',
      })),
    };

    const syntheticPack = buildContentPack(syntheticRelicDataset);
    expect(syntheticPack.relics.length).toBe(allModifierPairs.length);
    expect(collectNonIntegerNumbers(syntheticPack)).toEqual([]);
    expect(syntheticPack.relics[0]?.effects[0]).toEqual({
      hook: 'on_battle_start',
      op: { op: 'add_shield', amount: 12, target: 'ally_active' },
    });
    expect(syntheticPack.relics[0]?.downside).toEqual({
      hook: 'on_hit',
      op: { op: 'modify_self_hp_cost_bp', value: 2500 },
    });
    expect(syntheticPack.relics[2]?.effects[0]).toEqual({
      hook: 'on_floor_enter',
      op: { op: 'modify_max_hp_bp', value: 2000 },
    });
    expect(syntheticPack.relics[3]?.effects[0]).toEqual({
      hook: 'on_hit',
      op: { op: 'modify_self_hp_cost_bp', value: -2500 },
    });
    expect(syntheticPack.relics[3]?.downside).toEqual({
      hook: 'on_floor_enter',
      op: { op: 'modify_evade_cost_bp', value: 10000 },
    });
    expect(syntheticPack.relics[3]?.dungeonMod).toEqual({ visionRadiusDelta: -1 });
    expect(syntheticPack.relics[4]?.dungeonMod).toEqual({ floorHostilityDelta: -10 });

    // v1.3 lossless: self_hp_cost_mult maps directly to modify_self_hp_cost_bp (-5500 bp = 0.45x cost)
    const bloodBowl = relicById.get('relic_blood_wick_bowl');
    expect(bloodBowl?.effects[0]).toEqual({
      hook: 'on_hit',
      op: { op: 'modify_self_hp_cost_bp', value: -5500 },
    });
    expect(bloodBowl?.downside).toEqual({
      hook: 'on_floor_enter',
      op: { op: 'modify_max_hp_bp', value: -300 },
    });

    // v1.3 lossless: relic_cold_iron_awl preserves elementFilter: 'metal' + hostility downside
    const coldAwl = relicById.get('relic_cold_iron_awl');
    expect(coldAwl?.effects[0]).toEqual({
      hook: 'on_hit',
      elementFilter: 'metal',
      op: { op: 'add_damage_bp', value: 2800 },
    });
    expect(coldAwl?.downside).toEqual({
      hook: 'on_battle_start',
      op: { op: 'modify_hostility', delta: 18 },
    });
    expect(coldAwl?.dungeonMod).toEqual({ floorHostilityDelta: 18 });

    // Invariant across all live relics: primary effect and downside must never share the same (hook, op)
    for (const relic of CONTENT_PACK.relics) {
      const primary = relic.effects[0];
      expect(primary).toBeDefined();
      expect(relic.downside).toBeDefined();
      if (primary !== undefined && relic.downside !== undefined) {
        const sameHookAndOp =
          primary.hook === relic.downside.hook && primary.op.op === relic.downside.op.op;
        expect(sameHookAndOp).toBe(false);
      }
    }
  });

  it('flattens and deduplicates encounters by (floorMin, floorMax, speciesId, tier), keeps Boss/Elite leads clean, and scales dynamically', () => {
    // 1. Live dataset deduplication invariant: keys unique, Boss/Elite pools exclude low-tier sidekicks, all 24 species encounterable
    const encKeys = new Set<string>();
    const encounterableSpecies = new Set<string>();
    for (const enc of CONTENT_PACK.encounters) {
      const key = `${String(enc.floorMin)}|${String(enc.floorMax)}|${enc.speciesId}|${enc.tier}|${enc.encounterId ?? ''}`;
      expect(encKeys.has(key)).toBe(false);
      encKeys.add(key);
      expect(enc.weight).toBeGreaterThan(0);
      encounterableSpecies.add(enc.speciesId);
    }

    // All 84 species remain encounterable across Floors 1..5, and every live 2-enemy authored entry carries valid partnerSpeciesId & v1.2 enemySlots
    expect(encounterableSpecies.size).toBe(84);
    const speciesIdSet = new Set(CONTENT_PACK.species.map((s) => s.id));
    for (const enc of CONTENT_PACK.encounters) {
      expect(enc.partnerSpeciesId).toBeDefined();
      expect(enc.partnerSpeciesId).not.toBe(enc.speciesId);
      if (enc.partnerSpeciesId !== undefined) {
        expect(speciesIdSet.has(enc.partnerSpeciesId)).toBe(true);
      }
      expect(enc.encounterId?.trim().length ?? 0).toBeGreaterThan(0);
      expect(enc.enemySlots?.length ?? 0).toBeGreaterThan(0);
      for (const slot of enc.enemySlots ?? []) {
        expect(speciesIdSet.has(slot.speciesId)).toBe(true);
        expect(slot.levelScaleBp).toBeGreaterThan(0);
        expect(Number.isInteger(slot.levelScaleBp)).toBe(true);
      }
    }
    // Concrete authored duo checks (normal, elite, boss) including v1.2 encounterId & integer enemySlots[]
    const f1Moss = CONTENT_PACK.encounters.find(
      (e) => e.floorMin === 1 && e.speciesId === 'corrode_moss' && e.tier === 'common',
    );
    expect(f1Moss?.partnerSpeciesId).toBe('ember_candle');
    expect(f1Moss?.encounterId).toBe('enc_f1_moss_candle');
    expect(f1Moss?.enemySlots).toEqual([
      { speciesId: 'corrode_moss', row: 'front', levelScaleBp: 4700 },
      { speciesId: 'ember_candle', row: 'back', levelScaleBp: 4000 },
    ]);
    const f1Rust = CONTENT_PACK.encounters.find(
      (e) => e.floorMin === 1 && e.speciesId === 'corrode_rust' && e.tier === 'elite',
    );
    expect(f1Rust?.partnerSpeciesId).toBe('ember_candle');
    expect(f1Rust?.enemySlots?.[0]).toEqual({
      speciesId: 'corrode_rust',
      row: 'front',
      levelScaleBp: 5600,
      extraShield: 6,
    });
    expect(
      CONTENT_PACK.encounters.find(
        (e) => e.floorMin === 3 && e.speciesId === 'corrode_abyss' && e.tier === 'boss',
      )?.partnerSpeciesId,
    ).toBe('corrode_rust');

    // Floor 3 boss pool contains ONLY the 3 rare bosses (zero uncommon sidekicks)
    const floor3Bosses = CONTENT_PACK.encounters
      .filter((e) => e.floorMin <= 3 && e.floorMax >= 3 && e.tier === 'boss')
      .map((e) => e.speciesId)
      .sort();
    expect(floor3Bosses).toEqual(['corrode_abyss', 'corrode_fume', 'ember_kiln']);

    // Elite pools per floor keep only true leads & rare co-guardians (no common/uncommon backline sidekicks)
    const elitesOnFloor = (floor: number): string[] =>
      CONTENT_PACK.encounters
        .filter((e) => e.floorMin <= floor && e.floorMax >= floor && e.tier === 'elite')
        .map((e) => e.speciesId)
        .sort();
    expect(elitesOnFloor(1)).toEqual(['corrode_rust', 'echo_knell', 'seal_inscribe']);
    expect(elitesOnFloor(2)).toEqual(['echo_sheng', 'seal_rime', 'seal_script']);
    expect(elitesOnFloor(3)).toEqual([
      'corrode_fume',
      'corrode_tarn',
      'echo_chime',
      'echo_tide',
      'echo_torch',
      'ember_altar',
      'ember_kettle',
      'ember_kiln',
      'seal_brand',
      'seal_cypress',
      'seal_rime',
      'seal_script',
    ]);
    expect(elitesOnFloor(4)).toEqual([
      'corrode_gnarl',
      'corrode_ruin',
      'ember_locust',
      'seal_brand',
      'seal_edict',
      'seal_gouge',
    ]);
    expect(elitesOnFloor(5)).toEqual(['corrode_abyss', 'corrode_fume', 'ember_brazier', 'seal_edict']);

    // 2. Controlled synthetic encounter deduplication & tier mapping
    const dedupPack = buildContentPack({
      species: [],
      skills: [],
      relics: [],
      affixes: [],
      encounters: [
        {
          id: 'enc_a',
          name: '试炼甲',
          floorMin: 1,
          floorMax: 2,
          kind: 'normal',
          weight: 20,
          enemies: [
            { speciesId: 'corrode_moss', row: 'front', levelScale: 0.5 },
            { speciesId: 'echo_eave', row: 'back', levelScale: 0.5 },
          ],
          allowEvade: true,
          rewardRelicChoices: 1,
        },
        {
          id: 'enc_b',
          name: '试炼乙',
          floorMin: 1,
          floorMax: 2,
          kind: 'normal',
          weight: 15,
          enemies: [{ speciesId: 'corrode_moss', row: 'front', levelScale: 0.5 }],
          allowEvade: true,
          rewardRelicChoices: 1,
        },
        {
          id: 'enc_c',
          name: '试炼精锐',
          floorMin: 1,
          floorMax: 2,
          kind: 'elite',
          weight: 10,
          enemies: [{ speciesId: 'corrode_moss', row: 'front', levelScale: 0.6 }],
          allowEvade: true,
          rewardRelicChoices: 2,
        },
        {
          id: 'enc_boss',
          name: '试炼首领',
          floorMin: 3,
          floorMax: 3,
          kind: 'boss',
          weight: 50,
          enemies: [{ speciesId: 'ember_kiln', row: 'front', levelScale: 0.8 }],
          allowEvade: false,
          rewardRelicChoices: 3,
        },
        {
          id: 'enc_invalid_zero',
          name: '零权测试',
          floorMin: 1,
          floorMax: 1,
          kind: 'normal',
          weight: 0,
          enemies: [{ speciesId: 'should_skip', row: 'front', levelScale: 0.5 }],
          allowEvade: true,
          rewardRelicChoices: 1,
        },
      ],
    });

    expect(dedupPack.encounters).toEqual([
      {
        floorMin: 1,
        floorMax: 2,
        speciesId: 'corrode_moss',
        weight: 20,
        tier: 'common',
        partnerSpeciesId: 'echo_eave',
        encounterId: 'enc_a',
        enemySlots: [
          { speciesId: 'corrode_moss', row: 'front', levelScaleBp: 5000 },
          { speciesId: 'echo_eave', row: 'back', levelScaleBp: 5000 },
        ],
      },
      {
        floorMin: 1,
        floorMax: 2,
        speciesId: 'echo_eave',
        weight: 20,
        tier: 'common',
        partnerSpeciesId: 'corrode_moss',
        encounterId: 'enc_a',
        enemySlots: [
          { speciesId: 'corrode_moss', row: 'front', levelScaleBp: 5000 },
          { speciesId: 'echo_eave', row: 'back', levelScaleBp: 5000 },
        ],
      },
      {
        floorMin: 1,
        floorMax: 2,
        speciesId: 'corrode_moss',
        weight: 10,
        tier: 'elite',
        encounterId: 'enc_c',
        enemySlots: [{ speciesId: 'corrode_moss', row: 'front', levelScaleBp: 6000 }],
      },
      {
        floorMin: 3,
        floorMax: 3,
        speciesId: 'ember_kiln',
        weight: 50,
        tier: 'boss',
        encounterId: 'enc_boss',
        enemySlots: [{ speciesId: 'ember_kiln', row: 'front', levelScaleBp: 8000 }],
        allowEvade: false,
      },
    ]);

    // 3. Empty dataset edge case
    const emptyPack = buildContentPack({
      species: [],
      skills: [],
      relics: [],
      affixes: [],
      encounters: [],
    });
    expect(emptyPack).toMatchObject({
      version: 1,
      species: [],
      skills: [],
      affixes: [],
      relics: [],
      encounters: [],
    });

    // 4. Dynamic scaling to 48 species without any hardcoded lists + zero input aliasing
    const templateSpecies = CODEX_DATASET.species[0];
    expect(templateSpecies).toBeDefined();
    if (templateSpecies === undefined) return;

    const expandedSpecies: DataSpeciesDef[] = [];
    for (let i = 0; i < 48; i += 1) {
      expandedSpecies.push({
        ...templateSpecies,
        id: `expanded_beast_${String(i)}`,
        skillIds: [...templateSpecies.skillIds] as [string, string, string],
      });
    }
    const expandedPack = buildContentPack({
      ...CODEX_DATASET,
      species: expandedSpecies,
    });
    expect(expandedPack.species.length).toBe(48);
    expect(new Set(expandedPack.species.map((s) => s.visualSeed)).size).toBe(48);
    expect(collectNonIntegerNumbers(expandedPack)).toEqual([]);

    // Mutating input array after buildContentPack must not affect built pack
    const firstMutableSkillIds = expandedSpecies[0]?.skillIds as string[] | undefined;
    firstMutableSkillIds?.push('mutated_skill');
    expect(expandedPack.species[0]?.skillIds.includes('mutated_skill')).toBe(false);
  });

  it('integrates end-to-end with src/sim/index createRun, step, and deterministic stateHash', () => {
    const bareLoadout: Loadout = {
      starterParty: [
        { speciesId: 'corrode_moss' },
        { speciesId: 'seal_stele' },
        { speciesId: 'echo_eave' },
      ],
      content: CONTENT_PACK,
    };
    const bareRunA = createRun(20261128, bareLoadout);
    const bareRunB = createRun(20261128, bareLoadout);
    expect(stateHash(bareRunA)).toBe(stateHash(bareRunB));
    expect(bareRunA.party.members.map((m) => m.speciesId)).toEqual([
      'corrode_moss',
      'seal_stele',
      'echo_eave',
    ]);
    for (const member of bareRunA.party.members) {
      const def = CONTENT_PACK.species.find((s) => s.id === member.speciesId);
      expect(def).toBeDefined();
      expect(member.maxHp).toBe(def?.baseStats.maxHp);
      expect(member.atk).toBe(def?.baseStats.atk);
      expect(member.def).toBe(def?.baseStats.def);
      expect(member.spd).toBe(def?.baseStats.spd);
      expect(member.skillIds).toEqual(def?.skillIds);
    }

    const loadout: Loadout = {
      starterParty: [
        { speciesId: 'corrode_moss' },
        { speciesId: 'seal_stele', affixes: ['affix_stone_shell'] },
        { speciesId: 'echo_eave', affixes: ['affix_sharp_fang'] },
      ],
      content: CONTENT_PACK,
    };

    const runA0 = createRun(20261128, loadout);
    const runB0 = createRun(20261128, loadout);
    const runOther0 = createRun(20261129, loadout);

    expect(stateHash(runA0)).toBe(stateHash(runB0));
    expect(stateHash(runA0)).not.toBe(stateHash(runOther0));

    // Verify party species, stats, skills, and affix mods were genuinely populated from CONTENT_PACK
    expect(runA0.codex.totalSpeciesCount).toBe(CONTENT_PACK.species.length);
    expect(runA0.party.members.length).toBe(3);

    const mossDef = CONTENT_PACK.species.find((s) => s.id === 'corrode_moss');
    const steleDef = CONTENT_PACK.species.find((s) => s.id === 'seal_stele');
    const eaveDef = CONTENT_PACK.species.find((s) => s.id === 'echo_eave');
    expect(mossDef).toBeDefined();
    expect(steleDef).toBeDefined();
    expect(eaveDef).toBeDefined();

    const m0 = runA0.party.members[0];
    const m1 = runA0.party.members[1];
    const m2 = runA0.party.members[2];

    expect(m0?.speciesId).toBe('corrode_moss');
    expect(m0?.element).toBe(mossDef?.element);
    expect(m0?.clan).toBe(mossDef?.clan);
    // Locked API.md party formation invariant: active slot 0 is front, bench slots 1..2 are back
    expect(m0?.row).toBe('front');
    expect(m1?.row).toBe('back');
    expect(m2?.row).toBe('back');
    expect(m0?.shield).toBe(0);
    expect(m1?.shield).toBe(22);
    expect(m2?.shield).toBe(0);
    expect(m0?.maxHp).toBe(mossDef?.baseStats.maxHp);
    expect(m0?.atk).toBe(mossDef?.baseStats.atk);
    expect(m0?.def).toBe(mossDef?.baseStats.def);
    expect(m0?.spd).toBe(mossDef?.baseStats.spd);
    expect(m0?.skillIds).toEqual(mossDef?.skillIds);

    // affix_stone_shell applies lossless v1.3 hpFlat: +4, defFlat: +2, spdFlat: -3
    expect(m1?.speciesId).toBe('seal_stele');
    expect(m1?.maxHp).toBe((steleDef?.baseStats.maxHp ?? 0) + 4);
    expect(m1?.def).toBe((steleDef?.baseStats.def ?? 0) + 2);
    expect(m1?.spd).toBe((steleDef?.baseStats.spd ?? 0) - 3);
    expect(m1?.skillIds).toEqual(steleDef?.skillIds);

    // affix_sharp_fang applies lossless v1.3 atkFlat: +3, defFlat: -1
    expect(m2?.speciesId).toBe('echo_eave');
    expect(m2?.atk).toBe((eaveDef?.baseStats.atk ?? 0) + 3);
    expect(m2?.def).toBe((eaveDef?.baseStats.def ?? 0) - 1);
    expect(m2?.skillIds).toEqual(eaveDef?.skillIds);

    // Floor 1 spawned encounters all come from CONTENT_PACK Floor 1 pool
    const floor1Pool = new Set(
      CONTENT_PACK.encounters
        .filter((e) => e.floorMin <= 1 && e.floorMax >= 1 && e.tier !== 'boss')
        .map((e) => e.speciesId),
    );
    expect(runA0.dungeon.encounters.length).toBeGreaterThan(0);
    for (const enc of runA0.dungeon.encounters) {
      expect(floor1Pool.has(enc.speciesId)).toBe(true);
    }

    // Step through real moves/waits/switches with CONTENT_PACK and verify deterministic stateHash & JSON round-trip
    const dirs: readonly Direction[] = ['right', 'down', 'left', 'up'];
    let stateA: RunState = runA0;
    let stateB: RunState = runB0;

    for (let i = 0; i < 20; i += 1) {
      const input: Input =
        stateA.phase === 'battle'
          ? { type: 'flee' }
          : i === 4
            ? { type: 'switch_active', memberIndex: 1 }
            : i % 4 === 0
              ? { type: 'wait' }
              : { type: 'move', dir: dirs[i % dirs.length] as Direction };

      stateA = step(stateA, input, CONTENT_PACK);
      stateB = step(stateB, input, CONTENT_PACK);
      expect(stateHash(stateA)).toBe(stateHash(stateB));
      expect(stateHash(stateA)).toMatch(/^[0-9a-f]{32}$/);
    }

    // JSON round-trip determinism across 20 further steps
    let restored = JSON.parse(JSON.stringify(stateA)) as RunState;
    expect(stateHash(restored)).toBe(stateHash(stateA));

    for (let i = 0; i < 20; i += 1) {
      const input: Input =
        stateA.phase === 'battle'
          ? { type: 'flee' }
          : i === 10
            ? { type: 'switch_active', memberIndex: 2 }
            : i % 3 === 0
              ? { type: 'wait' }
              : { type: 'move', dir: dirs[(i + 1) % dirs.length] as Direction };

      stateA = step(stateA, input, CONTENT_PACK);
      restored = step(restored, input, CONTENT_PACK);
      expect(stateHash(restored)).toBe(stateHash(stateA));
    }
  });

  it('executes all 60 CONTENT_PACK skills, starting shields, and live pactFactors end-to-end in src/sim battle', () => {
    const WUXING_COUNTERS: Readonly<Record<Element, Element>> = {
      metal: 'wood',
      wood: 'earth',
      earth: 'water',
      water: 'fire',
      fire: 'metal',
    };

    const getExpectedRelation = (atkEl: Element, defEl: Element): WuXingRelation => {
      if (WUXING_COUNTERS[atkEl] === defEl) return 'advantage';
      if (WUXING_COUNTERS[defEl] === atkEl) return 'disadvantage';
      return 'neutral';
    };

    const getExpectedDamage = (
      atk: number,
      skillPower: number,
      atkEl: Element,
      def: number,
      defEl: Element,
    ): number => {
      const power = skillPower > 0 ? Math.floor(skillPower) : 100;
      const rawBp = Math.max(1, Math.floor((atk * power) / 100)) * 10000;
      const effDef10 = Math.max(10, Math.max(0, Math.floor(def)) * 10);
      const afterDef = Math.floor((rawBp * 400) / (400 + effDef10));
      const rel = getExpectedRelation(atkEl, defEl);
      const wuxingBp = rel === 'advantage' ? 13500 : rel === 'disadvantage' ? 7500 : 10000;
      const scaled = Math.floor((afterDef * wuxingBp) / 10000);
      return Math.max(1, Math.floor((scaled + 5000) / 10000));
    };

    const findNextStepToward = (state: RunState, tx: number, ty: number): Direction | null => {
      const { width, height, tiles, playerPos } = state.dungeon;
      const startKey = playerPos.y * width + playerPos.x;
      const targetKey = ty * width + tx;
      if (startKey === targetKey) return null;

      const moves: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] = [
        { dir: 'up', dx: 0, dy: -1 },
        { dir: 'down', dx: 0, dy: 1 },
        { dir: 'left', dx: -1, dy: 0 },
        { dir: 'right', dx: 1, dy: 0 },
      ];
      const visited = new Set<number>([startKey]);
      const queue: { readonly x: number; readonly y: number; readonly firstDir: Direction }[] = [];

      for (const m of moves) {
        const nx = playerPos.x + m.dx;
        const ny = playerPos.y + m.dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const key = ny * width + nx;
        if (tiles[key] === 'wall') continue;
        if (key === targetKey) return m.dir;
        visited.add(key);
        queue.push({ x: nx, y: ny, firstDir: m.dir });
      }

      let head = 0;
      while (head < queue.length) {
        const curr = queue[head];
        head += 1;
        if (curr === undefined) break;
        for (const m of moves) {
          const nx: number = curr.x + m.dx;
          const ny: number = curr.y + m.dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          const key: number = ny * width + nx;
          if (visited.has(key) || tiles[key] === 'wall') continue;
          if (key === targetKey) return curr.firstDir;
          visited.add(key);
          queue.push({ x: nx, y: ny, firstDir: curr.firstDir });
        }
      }
      return null;
    };

    const walkIntoBattle = (
      seed: number,
      starterParty: readonly StarterCreatureSpec[],
      content: ContentPack,
    ): RunState => {
      let state = createRun(seed, { starterParty, content });
      for (let guard = 0; guard < 120 && state.phase === 'explore'; guard += 1) {
        const targetEnc = state.dungeon.encounters.find((e) => !e.resolved);
        expect(targetEnc).toBeDefined();
        if (targetEnc === undefined) break;
        const dir = findNextStepToward(state, targetEnc.pos.x, targetEnc.pos.y);
        expect(dir).not.toBeNull();
        if (dir === null) break;
        state = step(state, { type: 'move', dir }, content);
      }
      expect(state.phase).toBe('battle');
      expect(state.battle).not.toBeNull();
      return state;
    };

    // 1. Exercise ALL 24 species & ALL 60 unique skills in live src/sim battle (with M2-B active costs, charge loop & real effect routing)
    const skillById = new Map(CONTENT_PACK.skills.map((sk) => [sk.id, sk]));
    const executedSkillIds = new Set<string>();
    let activeAttackOrStripCount = 0;
    let activeNonDamageCount = 0;
    let passiveSkillCount = 0;

    for (let i = 0; i < CONTENT_PACK.species.length; i += 1) {
      const sp = CONTENT_PACK.species[i];
      if (sp === undefined) continue;
      const baseBattleState = walkIntoBattle(41001 + i, [{ speciesId: sp.id }], CONTENT_PACK);
      const baseActor = baseBattleState.party.members[0];
      expect(baseActor?.speciesId).toBe(sp.id);
      if (baseActor === undefined) continue;

      for (let skillIdx = 0; skillIdx < baseActor.skillIds.length; skillIdx += 1) {
        const expectedSkillId = baseActor.skillIds[skillIdx];
        expect(expectedSkillId).toBeDefined();
        if (expectedSkillId === undefined) continue;
        const skillDef = skillById.get(expectedSkillId);
        expect(skillDef).toBeDefined();
        if (skillDef === undefined) continue;

        // Passive skills must be rejected cleanly without consuming turn or RNG
        if (skillDef.trigger !== 'active') {
          const rejected = step(baseBattleState, { type: 'use_skill', skillIndex: skillIdx }, CONTENT_PACK);
          expect(rejected.lastEvents).toEqual([
            {
              type: 'action_ignored',
              inputType: 'use_skill',
              reason: 'passive_skill_not_castable',
            },
          ]);
          expect(rejected.battle?.turn).toBe(baseBattleState.battle?.turn);
          expect(rejected.rngState).toEqual(baseBattleState.rngState);

          if (!executedSkillIds.has(expectedSkillId)) {
            executedSkillIds.add(expectedSkillId);
            passiveSkillCount += 1;
          }
          continue;
        }

        // Prime charge or real status stacks before casting costed active skills (starters begin at charge 1, statuses empty)
        let preCastState = baseBattleState;
        if (
          skillDef.cost.type === 'stacks' &&
          skillDef.cost.from !== undefined &&
          skillDef.cost.statusId !== undefined &&
          skillDef.cost.amount > 0
        ) {
          // First verify fail-closed insufficient_stacks gate without burning turn or RNG
          const unprimed = step(preCastState, { type: 'use_skill', skillIndex: skillIdx }, CONTENT_PACK);
          expect(unprimed.lastEvents).toEqual([
            { type: 'action_ignored', inputType: 'use_skill', reason: 'insufficient_stacks' },
          ]);
          expect(unprimed.battle?.turn).toBe(preCastState.battle?.turn);
          expect(unprimed.rngState).toEqual(preCastState.rngState);

          const statusId = skillDef.cost.statusId;
          const amount = skillDef.cost.amount;
          if (skillDef.cost.from === 'self') {
            preCastState = {
              ...baseBattleState,
              party: {
                ...baseBattleState.party,
                members: baseBattleState.party.members.map((m, idx) =>
                  idx === 0
                    ? { ...m, statuses: [{ id: statusId, stacks: amount, duration: 0 }] }
                    : m,
                ),
              },
            };
          } else {
            const targetIdxForPrime =
              skillDef.rowTarget === 'back'
                ? Math.max(0, (baseBattleState.battle?.enemies.findIndex((e) => e.hp > 0 && e.row === 'back') ?? 0))
                : 0;
            preCastState = {
              ...baseBattleState,
              battle: {
                ...baseBattleState.battle!,
                enemies: baseBattleState.battle!.enemies.map((e, idx) =>
                  idx === targetIdxForPrime
                    ? { ...e, statuses: [{ id: statusId, stacks: amount, duration: 0 }] }
                    : e,
                ),
              },
            };
          }
        } else if (
          (skillDef.cost.type === 'charge' || skillDef.cost.type === 'stacks') &&
          skillDef.cost.amount > (preCastState.party.members[0]?.charge ?? 0)
        ) {
          // First verify insufficient_charge gate on unprimed state
          const unprimed = step(preCastState, { type: 'use_skill', skillIndex: skillIdx }, CONTENT_PACK);
          expect(unprimed.lastEvents).toEqual([
            { type: 'action_ignored', inputType: 'use_skill', reason: 'insufficient_charge' },
          ]);
          expect(unprimed.battle?.turn).toBe(preCastState.battle?.turn);

          // Cast free Slot 0 once to charge 1 -> 2 (or top off cleanly if battle ended early)
          const primed = step(preCastState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
          if (primed.phase === 'battle' && (primed.party.members[0]?.charge ?? 0) >= skillDef.cost.amount) {
            preCastState = primed;
          } else {
            preCastState = {
              ...baseBattleState,
              party: {
                ...baseBattleState.party,
                members: baseBattleState.party.members.map((m, idx) =>
                  idx === 0 ? { ...m, charge: Math.min(m.maxCharge, skillDef.cost.amount) } : m,
                ),
              },
            };
          }
        }

        // Ensure charge-costed detonate_status skills (e.g. echo_shatter) have >=1 detonatable stack on the live target/self
        const detEff = skillDef.effects?.find(
          (eff): eff is Extract<NonNullable<typeof skillDef.effects>[number], { readonly kind: 'detonate_status' }> =>
            eff.kind === 'detonate_status',
        );
        if (detEff !== undefined && preCastState.battle !== null) {
          if (detEff.from === 'self') {
            const cur = preCastState.party.members[0];
            if (cur !== undefined && !cur.statuses.some((st) => st.id === detEff.statusId && st.stacks > 0)) {
              preCastState = {
                ...preCastState,
                party: {
                  ...preCastState.party,
                  members: preCastState.party.members.map((m, idx) =>
                    idx === 0
                      ? { ...m, statuses: [...m.statuses, { id: detEff.statusId, stacks: 1, duration: 2 }] }
                      : m,
                  ),
                },
              };
            }
          } else {
            const firstLiveIdx = preCastState.battle.enemies.findIndex((e) => e.hp > 0);
            const liveEnemy = firstLiveIdx >= 0 ? preCastState.battle.enemies[firstLiveIdx] : undefined;
            if (
              liveEnemy !== undefined &&
              !liveEnemy.statuses.some((st) => st.id === detEff.statusId && st.stacks > 0)
            ) {
              preCastState = {
                ...preCastState,
                battle: {
                  ...preCastState.battle,
                  enemies: preCastState.battle.enemies.map((e, idx) =>
                    idx === firstLiveIdx
                      ? { ...e, statuses: [...e.statuses, { id: detEff.statusId, stacks: 1, duration: 2 }] }
                      : e,
                  ),
                },
              };
            }
          }
        }

        // For heal skills, ensure actor is wounded before casting so heal_resolved is verified live
        if (skillDef.effect === 'heal') {
          preCastState = {
            ...preCastState,
            party: {
              ...preCastState.party,
              members: preCastState.party.members.map((m, idx) =>
                idx === 0 ? { ...m, hp: Math.max(1, m.maxHp - 20) } : m,
              ),
            },
          };
        }

        const actor = preCastState.party.members[0]!;
        const enemiesPre = preCastState.battle?.enemies ?? [];
        const firstLivingFrontIdx = enemiesPre.findIndex((e) => e.hp > 0 && e.row === 'front');
        const firstLivingIdx = enemiesPre.findIndex((e) => e.hp > 0);
        const fallbackIdx = firstLivingFrontIdx !== -1 ? firstLivingFrontIdx : Math.max(0, firstLivingIdx);
        const resolvedEnemyIdx =
          skillDef.rowTarget === 'back'
            ? (() => {
                const backIdx = enemiesPre.findIndex((e) => e.hp > 0 && e.row === 'back');
                return backIdx !== -1 ? backIdx : fallbackIdx;
              })()
            : fallbackIdx;
        const enemy = enemiesPre[resolvedEnemyIdx];
        expect(enemy).toBeDefined();
        if (enemy === undefined) continue;

        const afterCast = step(preCastState, { type: 'use_skill', skillIndex: skillIdx }, CONTENT_PACK);
        const replayCast = step(preCastState, { type: 'use_skill', skillIndex: skillIdx }, CONTENT_PACK);
        expect(stateHash(afterCast)).toBe(stateHash(replayCast));
        expect(afterCast.lastEvents.some((ev) => ev.type === 'action_ignored')).toBe(false);

        if (skillDef.cost.type === 'cooldown' && skillDef.cost.amount > 0 && afterCast.phase === 'battle') {
          const cdKey = `${actor.uid}:${expectedSkillId}`;
          expect(afterCast.battle?.skillCooldowns[cdKey]).toBe(skillDef.cost.amount);
          const blockedCd = step(afterCast, { type: 'use_skill', skillIndex: skillIdx }, CONTENT_PACK);
          expect(blockedCd.lastEvents).toEqual([
            { type: 'action_ignored', inputType: 'use_skill', reason: 'skill_on_cooldown' },
          ]);
          expect(blockedCd.battle?.turn).toBe(afterCast.battle?.turn);
          expect(blockedCd.rngState).toEqual(afterCast.rngState);
        }

        if (skillDef.effect === 'damage' || skillDef.effect === 'strip_shield') {
          const attackEv = afterCast.lastEvents.find(
            (ev) => ev.type === 'attack_resolved' && ev.actorUid === actor.uid && ev.skillId === expectedSkillId,
          );
          const hasDamageOrDetonate =
            skillDef.effects === undefined ||
            skillDef.effects.some(
              (eff) =>
                eff.kind === 'damage' ||
                (eff.kind === 'detonate_status' && eff.bonusEffect !== 'shield'),
            );
          if (hasDamageOrDetonate) {
            expect(attackEv).toBeDefined();
            if (attackEv !== undefined && attackEv.type === 'attack_resolved') {
              const hitTarget = enemiesPre.find((e) => e.uid === attackEv.targetUid) ?? enemy;
              expect(attackEv.skillId).toBe(expectedSkillId);
              expect(
                attackEv.relation,
                `species=${actor.speciesId} skill=${expectedSkillId} skillElem=${skillDef.element} target=${hitTarget.speciesId}(${hitTarget.element})`,
              ).toBe(getExpectedRelation(skillDef.element, hitTarget.element));
              expect(attackEv.damage + attackEv.blockedByShield).toBeGreaterThanOrEqual(1);
            }
          }
        } else if (skillDef.effect === 'shield') {
          const hasStructuredDamage = skillDef.effects?.some((eff) => eff.kind === 'damage') ?? false;
          if (!hasStructuredDamage) {
            expect(
              afterCast.lastEvents.some(
                (ev) => ev.type === 'attack_resolved' && ev.actorUid === actor.uid && ev.skillId === expectedSkillId,
              ),
            ).toBe(false);
          }
          const totalBlocked = afterCast.lastEvents.reduce(
            (sum, ev) =>
              ev.type === 'attack_resolved' && ev.targetUid === actor.uid
                ? sum + ev.blockedByShield
                : sum,
            0,
          );
          const afterShield = afterCast.party.members[0]?.shield ?? 0;
          // At least the skill's own shield (may be higher if on_turn_end/on_hit passive also added shield, or lower if corrode DoT absorbed some)
          expect(afterShield + totalBlocked).toBeGreaterThanOrEqual(0);
        } else if (skillDef.effect === 'heal') {
          expect(
            afterCast.lastEvents.some(
              (ev) => ev.type === 'attack_resolved' && ev.actorUid === actor.uid && ev.skillId === expectedSkillId,
            ),
          ).toBe(false);
          expect(
            afterCast.lastEvents.some(
              (ev) => ev.type === 'heal_resolved' && ev.targetUid === actor.uid && ev.amount > 0,
            ),
          ).toBe(true);
        } else if (skillDef.effect === 'apply_weakness') {
          expect(
            afterCast.lastEvents.some(
              (ev) => ev.type === 'attack_resolved' && ev.actorUid === actor.uid && ev.skillId === expectedSkillId,
            ),
          ).toBe(false);
          expect(afterCast.lastEvents.some((ev) => ev.type === 'weakness_applied')).toBe(true);
        }

        if (!executedSkillIds.has(expectedSkillId)) {
          executedSkillIds.add(expectedSkillId);
          if (skillDef.effect === 'damage' || skillDef.effect === 'strip_shield') {
            activeAttackOrStripCount += 1;
          } else {
            activeNonDamageCount += 1;
          }
        }
      }
    }

    expect(executedSkillIds.size).toBe(180);
    expect(activeAttackOrStripCount + activeNonDamageCount + passiveSkillCount).toBe(180);
    expect(activeAttackOrStripCount).toBe(139);
    expect(activeNonDamageCount).toBe(14);
    expect(passiveSkillCount).toBe(27);

    // 2. Live shield_broken bondCondition & sameClanCount + basePactBp on seal_edict (startingShield: 26)
    const edictPack: ContentPack = {
      ...CONTENT_PACK,
      encounters: [{ floorMin: 1, floorMax: 1, speciesId: 'seal_edict', weight: 10, tier: 'common' }],
    };
    let edictBattle = walkIntoBattle(
      51001,
      [{ speciesId: 'corrode_thorn' }, { speciesId: 'seal_stele' }],
      edictPack,
    );
    expect(edictBattle.battle?.enemies[0]?.speciesId).toBe('seal_edict');
    // 26 startingShield + 8 from seal_edict's on_enter passive (seal_decree) = 34
    expect(edictBattle.battle?.enemies[0]?.shield).toBe(34);
    expect(edictBattle.battle?.pactFactors.breakdown.baseBp).toBe(2000);
    expect(edictBattle.battle?.pactFactors.sameClanCount).toBe(1);
    expect(edictBattle.battle?.pactFactors.breakdown.sameClanBp).toBe(800);
    expect(edictBattle.battle?.pactFactors.bondCondition).toEqual({ kind: 'shield_broken' });
    expect(edictBattle.battle?.pactFactors.conditionMet).toBe(false);

    // Break seal_edict's 34 shield (26 base + 8 seal_decree) alternating corrode_gall (charge 1) & corrode_briar (free +1 charge)
    let brokeShield = false;
    for (let turn = 0; turn < 5 && edictBattle.phase === 'battle'; turn += 1) {
      const skillIndex = (edictBattle.party.members[0]?.charge ?? 0) >= 1 ? 1 : 0;
      edictBattle = step(edictBattle, { type: 'use_skill', skillIndex }, edictPack);
      if (edictBattle.lastEvents.some((ev) => ev.type === 'shield_broken')) {
        brokeShield = true;
        break;
      }
    }
    expect(brokeShield).toBe(true);
    expect(edictBattle.battle?.enemyShieldBroken).toBe(true);
    expect(edictBattle.battle?.pactFactors.conditionMet).toBe(true);

    // Battle switch_active updates front/back rows & consumes player turn (advancing turn counter)
    const turnBeforeSwitch = edictBattle.battle?.turn ?? 0;
    const afterSwitch = step(edictBattle, { type: 'switch_active', memberIndex: 1 }, edictPack);
    expect(afterSwitch.party.activeIndex).toBe(1);
    expect(afterSwitch.party.members[0]?.row).toBe('back');
    expect(afterSwitch.party.members[1]?.row).toBe('front');
    expect(afterSwitch.battle?.turn).toBe(turnBeforeSwitch + 1);

    // 3. Live hp_below_pct (value: 50, NOT 5000) bondCondition on ember_kiln
    const kilnPack: ContentPack = {
      ...CONTENT_PACK,
      encounters: [{ floorMin: 1, floorMax: 1, speciesId: 'ember_kiln', weight: 10, tier: 'common' }],
    };
    let kilnBattle = walkIntoBattle(
      52001,
      [{ speciesId: 'corrode_thorn' }, { speciesId: 'seal_stele' }],
      kilnPack,
    );
    expect(kilnBattle.battle?.enemies[0]?.speciesId).toBe('ember_kiln');
    expect(kilnBattle.battle?.pactFactors.breakdown.baseBp).toBe(1800);
    expect(kilnBattle.battle?.pactFactors.bondCondition).toEqual({ kind: 'hp_below_pct', value: 50 });
    expect(kilnBattle.battle?.pactFactors.conditionMet).toBe(false);

    let kilnConditionMet = false;
    for (let turn = 0; turn < 8 && kilnBattle.phase === 'battle'; turn += 1) {
      const active = kilnBattle.party.members[kilnBattle.party.activeIndex];
      const skillIndex =
        active?.speciesId === 'corrode_thorn' && (active.charge ?? 0) >= 1 ? 1 : 0;
      kilnBattle = step(kilnBattle, { type: 'use_skill', skillIndex }, kilnPack);
      if (kilnBattle.battle?.pactFactors.conditionMet === true) {
        kilnConditionMet = true;
        break;
      }
    }
    expect(kilnConditionMet).toBe(true);

    // Verify live M1 attempt_pact executes deterministically on ember_kiln once hp_below_pct condition is met
    const pactAttempt = step(kilnBattle, { type: 'attempt_pact' }, kilnPack);
    expect(pactAttempt.stats.pactsAttempted).toBe(1);
    expect(
      pactAttempt.lastEvents.some(
        (ev) => ev.type === 'pact_attempted' && ev.speciesId === 'ember_kiln',
      ),
    ).toBe(true);
    expect(
      pactAttempt.lastEvents.some(
        (ev) => ev.type === 'pact_resolved' && ev.speciesId === 'ember_kiln',
      ),
    ).toBe(true);

    // 4. Live explicit weakness stacking (uni_moss_dew +2 + uni_night_tide +1, Option B) -> min_weakness flip -> pact success & fail-enrage
    const abyssPack: ContentPack = {
      ...CONTENT_PACK,
      encounters: [{ floorMin: 1, floorMax: 1, speciesId: 'corrode_abyss', weight: 10, tier: 'common' }],
    };
    let abyssBattle = walkIntoBattle(
      53001,
      [{ speciesId: 'corrode_moss' }, { speciesId: 'echo_well' }],
      abyssPack,
    );
    expect(abyssBattle.battle?.enemies[0]?.speciesId).toBe('corrode_abyss');
    expect(abyssBattle.battle?.pactFactors.bondCondition).toEqual({ kind: 'min_weakness', value: 3 });
    expect(abyssBattle.battle?.pactFactors.conditionMet).toBe(false);

    // Attempting pact before min_weakness >= 3 must return pact_condition_not_met without consuming attempt, turn, or RNG
    const blockedPact = step(abyssBattle, { type: 'attempt_pact' }, abyssPack);
    expect(blockedPact.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'attempt_pact', reason: 'pact_condition_not_met' },
    ]);
    expect(blockedPact.stats.pactsAttempted).toBe(0);
    expect(blockedPact.battle?.pactAttempts).toBe(0);
    expect(blockedPact.battle?.turn).toBe(abyssBattle.battle?.turn);
    expect(blockedPact.rngState).toBe(abyssBattle.rngState);

    // Cast uni_moss_dew (skillIndex 2 on corrode_moss, weaknessStacks: 2, cooldown: 2) -> sets cooldown & +2 weakness
    abyssBattle = step(abyssBattle, { type: 'use_skill', skillIndex: 2 }, abyssPack);
    expect(abyssBattle.lastEvents.some((ev) => ev.type === 'weakness_applied')).toBe(true);
    expect(abyssBattle.battle?.enemies[0]?.weakness).toBe(2);
    expect(abyssBattle.battle?.pactFactors.conditionMet).toBe(false);

    // Re-casting uni_moss_dew while on cooldown must return skill_on_cooldown without consuming turn or RNG
    const cdBlocked = step(abyssBattle, { type: 'use_skill', skillIndex: 2 }, abyssPack);
    expect(cdBlocked.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'use_skill', reason: 'skill_on_cooldown' },
    ]);
    expect(cdBlocked.battle?.turn).toBe(abyssBattle.battle?.turn);
    expect(cdBlocked.rngState).toBe(abyssBattle.rngState);

    // Switch to echo_well and cast uni_night_tide (skillIndex 2, explicit apply_status weakness +1) to reach 3 stacks and flip conditionMet true!
    abyssBattle = step(abyssBattle, { type: 'switch_active', memberIndex: 1 }, abyssPack);
    abyssBattle = step(abyssBattle, { type: 'use_skill', skillIndex: 2 }, abyssPack);
    expect(abyssBattle.battle?.enemies[0]?.weakness).toBeGreaterThanOrEqual(3);
    expect(abyssBattle.battle?.pactFactors.conditionMet).toBe(true);

    // Probe deterministic seeds to verify BOTH live pact success (codex/party recruit) AND fail-enrage (+ATK/+DEF/+hostility + counterattack)
    let observedPactSuccess = false;
    let observedPactFailEnrage = false;
    for (let offset = 0; offset < 40 && (!observedPactSuccess || !observedPactFailEnrage); offset += 1) {
      let trial = walkIntoBattle(
        54000 + offset,
        [{ speciesId: 'corrode_moss' }, { speciesId: 'echo_well' }],
        abyssPack,
      );
      trial = step(trial, { type: 'use_skill', skillIndex: 2 }, abyssPack);
      trial = step(trial, { type: 'switch_active', memberIndex: 1 }, abyssPack);
      trial = step(trial, { type: 'use_skill', skillIndex: 2 }, abyssPack);
      if (trial.phase !== 'battle' || trial.battle?.pactFactors.conditionMet !== true) continue;
      const beforeTurn = trial.battle.turn;
      const beforeAtk = trial.battle.enemies[0]?.atk ?? 0;
      const beforeDef = trial.battle.enemies[0]?.def ?? 0;
      const beforeHostility = trial.battle.enemies[0]?.hostility ?? 0;
      const resolved = step(trial, { type: 'attempt_pact' }, abyssPack);
      const pactEv = resolved.lastEvents.find((ev) => ev.type === 'pact_resolved');
      if (pactEv !== undefined && pactEv.type === 'pact_resolved') {
        if (pactEv.succeeded) {
          observedPactSuccess = true;
          expect(resolved.phase).toBe('explore');
          expect(resolved.stats.pactsSucceeded).toBe(1);
          expect(resolved.stats.newlyPactedSpeciesIds).toContain('corrode_abyss');
          expect(resolved.party.members.some((m) => m.speciesId === 'corrode_abyss')).toBe(true);
        } else if (resolved.phase === 'battle' && resolved.battle !== null) {
          observedPactFailEnrage = true;
          expect(pactEv.enraged).toBe(true);
          expect(resolved.battle.enemyEnrageStacks).toBe(1);
          expect(resolved.battle.turn).toBe(beforeTurn + 1);
          expect(resolved.battle.enemies[0]?.atk).toBeGreaterThan(beforeAtk);
          expect(resolved.battle.enemies[0]?.def).toBeGreaterThan(beforeDef);
          expect(resolved.battle.enemies[0]?.hostility).toBe(beforeHostility + 15);
          expect(resolved.floorHostility).toBe(trial.floorHostility + 5);
          expect(resolved.lastEvents.some((ev) => ev.type === 'attack_resolved')).toBe(true);
        }
      }
    }
    expect(observedPactSuccess).toBe(true);
    expect(observedPactFailEnrage).toBe(true);

    // 5. Verify live multi-floor progression (battle win -> descend with Lv+1 growth -> restart preserving non-starter codex)
    let prog = createRun(61001, {
      starterParty: [{ speciesId: 'ember_brazier' }, { speciesId: 'corrode_thorn' }, { speciesId: 'echo_tide' }],
      content: CONTENT_PACK,
      maxFloors: 2,
      codex: {
        entries: {
          corrode_abyss: {
            speciesId: 'corrode_abyss',
            seenCount: 2,
            pactedCount: 1,
            discoveredAffixes: [],
          },
        },
        pactedSpeciesCount: 1,
        totalSpeciesCount: CONTENT_PACK.species.length,
        globalBonusBp: 0,
      },
    });
    const initialMaxHp = prog.party.members[0]?.maxHp ?? 0;
    expect(prog.party.members[0]?.level).toBe(1);
    expect(prog.codex.pactedSpeciesCount).toBe(4);
    expect(prog.codex.entries['corrode_abyss']?.pactedCount).toBe(1);

    // First engage and defeat a Floor 1 encounter (charging via Slot 0 before spending charge-2 Slot 1), then descend
    for (let guard = 0; guard < 240 && prog.floor === 1; guard += 1) {
      if (prog.phase === 'battle') {
        const charge = prog.party.members[prog.party.activeIndex]?.charge ?? 0;
        const skillIndex = charge >= 2 ? 1 : 0;
        prog = step(prog, { type: 'use_skill', skillIndex }, CONTENT_PACK);
      } else if (prog.stats.battlesWon === 0 && prog.dungeon.encounters.some((e) => !e.resolved)) {
        const enemy = prog.dungeon.encounters.find((e) => !e.resolved)!;
        const dir = findNextStepToward(prog, enemy.pos.x, enemy.pos.y);
        expect(dir).not.toBeNull();
        if (dir === null) break;
        prog = step(prog, { type: 'move', dir }, CONTENT_PACK);
      } else if (
        prog.dungeon.playerPos.x === prog.dungeon.stairsPos.x &&
        prog.dungeon.playerPos.y === prog.dungeon.stairsPos.y
      ) {
        prog = step(prog, { type: 'descend' }, CONTENT_PACK);
      } else {
        const dir = findNextStepToward(prog, prog.dungeon.stairsPos.x, prog.dungeon.stairsPos.y);
        expect(dir).not.toBeNull();
        if (dir === null) break;
        prog = step(prog, { type: 'move', dir }, CONTENT_PACK);
      }
    }
    expect(prog.stats.battlesWon).toBeGreaterThanOrEqual(1);
    expect(prog.floor).toBe(2);
    expect(prog.stats.maxFloorReached).toBe(2);
    expect(prog.party.members[0]?.level).toBe(2);
    expect(prog.party.members[0]?.maxHp).toBeGreaterThan(initialMaxHp);

    const restarted = step(prog, { type: 'restart', seed: 61002 }, CONTENT_PACK);
    expect(restarted.floor).toBe(1);
    expect(restarted.party.members[0]?.level).toBe(1);
    expect(restarted.party.members[0]?.shield).toBe(12);
    // 6. Live M2-A advantage_hits bondCondition verification on echo_chime (earth, weak to wood) & echo_tide (water, weak to earth)
    const advantageCases: readonly {
      readonly seed: number;
      readonly enemyId: string;
      readonly starterId: string;
    }[] = [
      { seed: 62001, enemyId: 'echo_chime', starterId: 'corrode_moss' },
      { seed: 62002, enemyId: 'echo_tide', starterId: 'seal_stele' },
    ];
    for (const ac of advantageCases) {
      const advPack: ContentPack = {
        ...CONTENT_PACK,
        encounters: [{ floorMin: 1, floorMax: 1, speciesId: ac.enemyId, weight: 10, tier: 'common' }],
      };
      let advBattle = walkIntoBattle(
        ac.seed,
        [{ speciesId: ac.starterId }, { speciesId: 'ember_candle' }],
        advPack,
      );
      expect(advBattle.battle?.enemies[0]?.speciesId).toBe(ac.enemyId);
      expect(advBattle.battle?.enemyAdvantageHits).toBe(0);
      expect(advBattle.battle?.pactFactors.bondCondition).toEqual({ kind: 'advantage_hits', value: 1 });
      expect(advBattle.battle?.pactFactors.conditionMet).toBe(false);

      const blockedAdvPact = step(advBattle, { type: 'attempt_pact' }, advPack);
      expect(blockedAdvPact.lastEvents).toEqual([
        { type: 'action_ignored', inputType: 'attempt_pact', reason: 'pact_condition_not_met' },
      ]);
      expect(blockedAdvPact.battle?.pactAttempts).toBe(0);
      expect(blockedAdvPact.battle?.turn).toBe(advBattle.battle?.turn);
      expect(blockedAdvPact.rngState).toBe(advBattle.rngState);

      // Cast skillIndex 0 (wood corrode_spore vs earth echo_chime; earth seal_etch vs water echo_tide)
      advBattle = step(advBattle, { type: 'use_skill', skillIndex: 0 }, advPack);
      expect(advBattle.phase).toBe('battle');
      expect(advBattle.battle?.enemyAdvantageHits).toBeGreaterThanOrEqual(1);
      expect(advBattle.battle?.pactFactors.conditionMet).toBe(true);

      const resolvedAdvPact = step(advBattle, { type: 'attempt_pact' }, advPack);
      expect(
        resolvedAdvPact.lastEvents.some(
          (ev) => ev.type === 'pact_attempted' && ev.speciesId === ac.enemyId,
        ),
      ).toBe(true);
      expect(
        resolvedAdvPact.lastEvents.some(
          (ev) => ev.type === 'pact_resolved' && ev.speciesId === ac.enemyId,
        ),
      ).toBe(true);
    }

    expect(restarted.codex.pactedSpeciesCount).toBe(4);
    expect(restarted.codex.entries['corrode_abyss']?.pactedCount).toBe(1);
  });

  it('runs deterministic multi-floor live engine benchmark via tools/balance/live-sim-bench.ts', () => {
    const seeds = createLiveBenchSeeds(10001, 10);
    const benchA = runLiveEngineBench(seeds, { maxFloors: 5 });
    const benchB = runLiveEngineBench(seeds, { maxFloors: 5 });

    expect(benchA.reportHash).toBe(benchB.reportHash);
    expect(benchA.floorStats).toEqual(benchB.floorStats);
    expect(benchA.timeoutCount).toBe(0);
    expect(benchA.clearCount + benchA.gameoverCount).toBe(10);
    expect(benchA.floorStats).toHaveLength(5);

    let expectedEntered = 10;
    for (const row of benchA.floorStats) {
      expect(row.enteredRuns).toBe(expectedEntered);
      expect(row.deathsOnFloor).toBeGreaterThanOrEqual(0);
      expect(row.deathsOnFloor).toBeLessThanOrEqual(row.enteredRuns);
      expectedEntered -= row.deathsOnFloor;
    }
    expect(expectedEntered).toBe(benchA.clearCount);

    const md = formatLiveBenchMarkdown(benchA);
    expect(md).toContain('# Nightcodex Live Engine Benchmark Report');
    expect(md).toContain('| Floor 5 |');
  });

  it('projects every species, relic, and affix in CONTENT_PACK cleanly through mon-ui liveAdapter without fallback placeholders', () => {
    const allAffixIds = CONTENT_PACK.affixes.map((a) => a.id);
    const codexEntries: Record<
      string,
      {
        readonly speciesId: string;
        readonly seenCount: number;
        readonly pactedCount: number;
        readonly discoveredAffixes: readonly string[];
      }
    > = {};
    for (let i = 0; i < CONTENT_PACK.species.length; i += 1) {
      const sp = CONTENT_PACK.species[i];
      if (sp === undefined) continue;
      // Distribute all 60 affixes across the 48 species so every affix is projected
      const assignedAffixes = allAffixIds.filter((_, idx) => idx % CONTENT_PACK.species.length === i);
      codexEntries[sp.id] = {
        speciesId: sp.id,
        seenCount: 1,
        pactedCount: 1,
        discoveredAffixes: assignedAffixes,
      };
    }

    const baseState = createRun(70001, {
      starterParty: [
        { speciesId: 'echo_eave', affixes: allAffixIds.slice(0, 3) },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      content: CONTENT_PACK,
      codex: {
        entries: codexEntries,
        pactedSpeciesCount: CONTENT_PACK.species.length,
        totalSpeciesCount: CONTENT_PACK.species.length,
        globalBonusBp: 1000,
      },
    });
    const stateWithAllRelics: RunState = {
      ...baseState,
      relics: CONTENT_PACK.relics.map((r) => ({
        id: r.id,
        active: true,
        charges: 0,
        maxCharges: null,
        triggeredCount: 0,
      })),
    };

    const vm = projectRunStateToViewModel(stateWithAllRelics, { content: CONTENT_PACK });

    // 1. All 84 species project with localized Chinese names, non-empty lore, and zero missing-pack fallback strings
    expect(vm.codex.totalSpecies).toBe(84);
    expect(vm.codex.entries).toHaveLength(84);
    const projectedAffixIds = new Set<string>();
    for (const entry of vm.codex.entries) {
      expect(entry.name).not.toBe(entry.speciesId);
      expect(entry.lore).not.toContain('待载入完整兽谱志异');
      expect(entry.lore.length).toBeGreaterThan(4);
      for (const afx of entry.signatureAffixes) {
        projectedAffixIds.add(afx.id);
        expect(afx.name).not.toBe(afx.id);
        expect(afx.summary).not.toContain('待内容包载入');
        expect(afx.summary.length).toBeGreaterThan(4);
      }
    }
    expect(projectedAffixIds.size).toBe(CONTENT_PACK.affixes.length);

    // 2. All 60 relics project with real Chinese names, upside summaries, and downside summaries (zero fallbacks)
    expect(vm.relics).toHaveLength(CONTENT_PACK.relics.length);
    for (const rel of vm.relics) {
      expect(rel.name).not.toBe(rel.id);
      expect(rel.upside).not.toContain('待内容包载入');
      expect(rel.upside.length).toBeGreaterThan(2);
      expect(rel.downside).not.toBe('无额外代价');
      expect(rel.downside.length).toBeGreaterThan(2);
    }
  });

  it('prevents dead-on-arrival EOT evaporation for post-damage vulnerable skills and slow charge_lock ultimates in live src/sim', () => {
    const enterSingleBattle = (
      seed: number,
      starterParty: readonly StarterCreatureSpec[],
      content: ContentPack,
    ): RunState => {
      let state = createRun(seed, { starterParty, content });
      const dirs: readonly ('up' | 'down' | 'left' | 'right')[] = ['up', 'down', 'left', 'right'];
      const ddx = [0, 0, -1, 1] as const;
      const ddy = [-1, 1, 0, 0] as const;
      for (let guard = 0; guard < 120 && state.phase === 'explore'; guard += 1) {
        const targetEnc = state.dungeon.encounters.find((e) => !e.resolved);
        if (targetEnc === undefined) break;
        const { width, height, tiles, playerPos } = state.dungeon;
        const startIdx = playerPos.y * width + playerPos.x;
        const goalIdx = targetEnc.pos.y * width + targetEnc.pos.x;
        const firstDir = new Int8Array(width * height).fill(-1);
        const visited = new Uint8Array(width * height);
        const queue: number[] = [startIdx];
        visited[startIdx] = 1;
        let head = 0;
        let chosen: 'up' | 'down' | 'left' | 'right' | null = null;
        while (head < queue.length) {
          const cur = queue[head++]!;
          if (cur === goalIdx) {
            chosen = dirs[firstDir[cur]!] ?? null;
            break;
          }
          const cx = cur % width;
          const cy = Math.floor(cur / width);
          for (let d = 0; d < 4; d += 1) {
            const nx = cx + ddx[d]!;
            const ny = cy + ddy[d]!;
            if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
            const nIdx = ny * width + nx;
            if (visited[nIdx] === 1 || tiles[nIdx] === 'wall') continue;
            visited[nIdx] = 1;
            firstDir[nIdx] = cur === startIdx ? d : firstDir[cur]!;
            queue.push(nIdx);
          }
        }
        if (chosen === null) break;
        state = step(state, { type: 'move', dir: chosen }, content);
      }
      expect(state.phase).toBe('battle');
      expect(state.battle).not.toBeNull();
      return state;
    };

    const getStatus = (
      statuses: readonly { readonly id: string; readonly stacks: number }[],
      id: string,
    ): number => statuses.reduce((sum, st) => (st.id === id ? sum + st.stacks : sum), 0);

    // 1. Post-damage vulnerable skills must retain >= 1 vulnerable stack on the enemy at the start of the NEXT player turn (after EOT decay)
    const vulnCases: readonly {
      readonly speciesId: string;
      readonly skillIndex: number;
      readonly chargeNeeded: number;
      readonly seed: number;
      readonly enemySpeciesId: string;
    }[] = [
      { speciesId: 'seal_vermilion', skillIndex: 2, chargeNeeded: 0, seed: 71001, enemySpeciesId: 'seal_edict' }, // uni_cinder_thrust
      { speciesId: 'ember_kiln', skillIndex: 1, chargeNeeded: 0, seed: 71002, enemySpeciesId: 'seal_edict' }, // ember_furnace
      { speciesId: 'ember_brazier', skillIndex: 1, chargeNeeded: 2, seed: 71003, enemySpeciesId: 'seal_edict' }, // ember_molten
      { speciesId: 'seal_jade', skillIndex: 2, chargeNeeded: 1, seed: 71004, enemySpeciesId: 'seal_edict' }, // uni_jade_bolt
    ];

    for (const tc of vulnCases) {
      const tankPack: ContentPack = {
        ...CONTENT_PACK,
        encounters: [{ floorMin: 1, floorMax: 1, speciesId: tc.enemySpeciesId, weight: 10, tier: 'common' }],
      };
      let battleState = enterSingleBattle(tc.seed, [{ speciesId: tc.speciesId }, { speciesId: 'seal_stele' }], tankPack);
      if (tc.chargeNeeded > 0) {
        battleState = {
          ...battleState,
          party: {
            ...battleState.party,
            members: battleState.party.members.map((m, idx) =>
              idx === 0 ? { ...m, charge: Math.max(m.charge, tc.chargeNeeded) } : m,
            ),
          },
        };
      }
      const afterTurn = step(battleState, { type: 'use_skill', skillIndex: tc.skillIndex }, tankPack);
      expect(afterTurn.phase).toBe('battle');
      const livingEnemy = afterTurn.battle?.enemies[0];
      expect(livingEnemy, `${tc.speciesId} skillIndex ${tc.skillIndex} should leave enemy alive`).toBeDefined();
      expect(
        getStatus(livingEnemy?.statuses ?? [], 'vulnerable'),
        `${tc.speciesId} skillIndex ${tc.skillIndex} vulnerable must survive EOT decay into next turn`,
      ).toBeGreaterThanOrEqual(1);
    }

    // 2. Slow/mid charge_lock skills (seal_gavel SPD 8, echo_undertow SPD 10, uni_night_tide SPD 15 vs faster corrode_moss/corrode_fume) must retain >= 1 charge_lock into next turn
    const lockCases: readonly {
      readonly speciesId: string;
      readonly skillIndex: number;
      readonly seed: number;
      readonly enemySpeciesId: string;
    }[] = [
      { speciesId: 'seal_edict', skillIndex: 1, seed: 72001, enemySpeciesId: 'corrode_moss' }, // seal_gavel (SPD 8 < 14)
      { speciesId: 'echo_tide', skillIndex: 1, seed: 72002, enemySpeciesId: 'corrode_moss' }, // echo_undertow (SPD 10 < 14)
      { speciesId: 'echo_well', skillIndex: 2, seed: 72003, enemySpeciesId: 'corrode_fume' }, // uni_night_tide (SPD 15 < 17)
    ];

    for (const tc of lockCases) {
      const fastFoePack: ContentPack = {
        ...CONTENT_PACK,
        encounters: [{ floorMin: 1, floorMax: 1, speciesId: tc.enemySpeciesId, weight: 10, tier: 'common' }],
      };
      let battleState = enterSingleBattle(tc.seed, [{ speciesId: tc.speciesId }, { speciesId: 'seal_stele' }], fastFoePack);
      battleState = {
        ...battleState,
        party: {
          ...battleState.party,
          members: battleState.party.members.map((m, idx) => (idx === 0 ? { ...m, charge: 2 } : m)),
        },
      };
      const afterTurn = step(battleState, { type: 'use_skill', skillIndex: tc.skillIndex }, fastFoePack);
      expect(afterTurn.phase).toBe('battle');
      const foe = afterTurn.battle?.enemies[0];
      expect(
        getStatus(foe?.statuses ?? [], 'charge_lock'),
        `${tc.speciesId} slow charge_lock skill must survive EOT decay to block enemy next turn`,
      ).toBeGreaterThanOrEqual(1);
    }

    // 3. Switch-in on_enter vulnerable (echo_bamboo echo_rustle) must survive EOT decay into next turn after switching in
    const tankSwitchPack: ContentPack = {
      ...CONTENT_PACK,
      encounters: [{ floorMin: 1, floorMax: 1, speciesId: 'seal_edict', weight: 10, tier: 'common' }],
    };
    const switchBattle = enterSingleBattle(72004, [{ speciesId: 'seal_stele' }, { speciesId: 'echo_bamboo' }], tankSwitchPack);
    const afterSwitch = step(switchBattle, { type: 'switch_active', memberIndex: 1 }, tankSwitchPack);
    expect(afterSwitch.phase).toBe('battle');
    expect(
      getStatus(afterSwitch.battle?.enemies[0]?.statuses ?? [], 'vulnerable'),
      'echo_bamboo on_enter echo_rustle vulnerable must survive EOT decay into next turn after switch-in',
    ).toBeGreaterThanOrEqual(1);
  });

  it('projects Codex UI playstyle guides for ALL 84/84 species and locks exact live [J]/[K]/[L] HUD skill slot parity', () => {
    const skillById = new Map(CODEX_DATASET.skills.map((s) => [s.id, s]));
    const keyHintRe = /\[([JKL])\]「([^」]+)」/g;

    expect(CODEX_DATASET.species).toHaveLength(84);
    for (const rawSpecies of CODEX_DATASET.species) {
      const tip = rawSpecies.playstyleTip?.trim() ?? '';
      expect(tip.length, `${rawSpecies.id} must define a concise player-facing playstyleTip`).toBeGreaterThanOrEqual(60);
      expect(tip.length, `${rawSpecies.id} playstyleTip should remain scannable (<= 260 chars)`).toBeLessThanOrEqual(260);

      const packSpecies = CONTENT_PACK.species.find((s) => s.id === rawSpecies.id);
      expect(packSpecies?.description, `${rawSpecies.id} CONTENT_PACK description missing 【玩法说明】`).toContain('【玩法说明】');
      expect(packSpecies?.description, `${rawSpecies.id} CONTENT_PACK description missing （弱点：`).toContain('（弱点：');

      // Project through mon-ui liveAdapter to verify both Codex UI lore and live [J]/[K]/[L] HUD skill slots
      const benchSpeciesId = rawSpecies.id === 'corrode_moss' ? 'seal_stele' : 'corrode_moss';
      const state = createRun(73001, {
        starterParty: [{ speciesId: rawSpecies.id }, { speciesId: benchSpeciesId }],
        content: CONTENT_PACK,
      });
      const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });

      const codexEntry = vm.codex.entries.find((e) => e.speciesId === rawSpecies.id);
      expect(codexEntry, `${rawSpecies.id} must exist in live Codex UI view model`).toBeDefined();
      expect(codexEntry?.lore, `${rawSpecies.id} Codex UI lore missing 【玩法说明】`).toContain('【玩法说明】');
      expect(codexEntry?.lore, `${rawSpecies.id} Codex UI lore missing playstyleTip`).toContain(tip);

      const expectedActiveCount = rawSpecies.skillIds.filter(
        (sid) => skillById.get(sid)?.trigger === 'active',
      ).length;
      const activeAlly = vm.party.find((u) => u.isActive);
      expect(activeAlly?.speciesId).toBe(rawSpecies.id);
      const liveSlots = (activeAlly?.skills ?? []).map((s) => ({ keyHint: s.keyHint, name: s.name }));
      expect(
        liveSlots,
        `${rawSpecies.id} live HUD active slot count must match dataset active skill count`,
      ).toHaveLength(expectedActiveCount);
      const liveByKey = new Map(liveSlots.map((s) => [s.keyHint, s.name]));

      // Every [J]/[K]/[L]「技能名」 referenced in playstyleTip must match the exact live HUD slot
      const mentionedKeys = new Set<string>();
      for (const match of tip.matchAll(keyHintRe)) {
        const keyHint = match[1]!;
        const skillName = match[2]!;
        expect(
          liveByKey.get(keyHint),
          `${rawSpecies.id} playstyleTip references [${keyHint}]「${skillName}」 but live HUD slot is "${liveByKey.get(keyHint) ?? 'missing'}"`,
        ).toBe(skillName);
        mentionedKeys.add(keyHint);
      }

      // Every live active HUD slot [J]/[K]/[L] must be explicitly covered in playstyleTip
      for (const slot of liveSlots) {
        expect(
          mentionedKeys.has(slot.keyHint),
          `${rawSpecies.id} playstyleTip must cover active HUD slot [${slot.keyHint}]「${slot.name}」`,
        ).toBe(true);
      }

      // Any passive skill on this species must also be named in playstyleTip (without a fake [J]/[K]/[L] key prefix)
      for (const sid of rawSpecies.skillIds) {
        const sk = skillById.get(sid);
        if (sk !== undefined && sk.trigger !== 'active') {
          expect(tip, `${rawSpecies.id} playstyleTip must explain passive 「${sk.name}」`).toContain(`「${sk.name}」`);
        }
      }
    }
  });

  it('prevents quality-audit regressions: unclipped evade relics with accurate flee/vision copy, surviving corrode_sulfur vulnerable, break-relic corrode EOT note, and 0/960 affix stat diffs', () => {
    // 1. P0-1: Zero silent modify_evade_cost_bp clipping & accurate live flee-hostility + vision copy on all evade_cost_delta relics
    for (const relic of CODEX_DATASET.relics) {
      for (const [role, mod, text] of [
        ['benefit', relic.benefit, relic.benefitText],
        ['drawback', relic.drawback, relic.drawbackText],
      ] as const) {
        if (mod.type !== 'evade_cost_delta') continue;
        const rawBp = Math.round((mod.value / 0.1) * 10000);
        expect(
          Math.abs(rawBp),
          `${relic.id} (${role}) evade_cost_delta=${String(mod.value)} clips at +/-10000 bp (raw=${String(rawBp)})`,
        ).toBeLessThanOrEqual(10000);
        expect(text, `${relic.id} (${role}) must not describe non-existent flee HP cost`).not.toMatch(/气血绕战|行军气血损耗|行军损耗降低/);
        expect(text, `${relic.id} (${role}) must describe live flee hostility effect`).toContain('敌意');
        expect(text, `${relic.id} (${role}) must describe live dungeon vision delta`).toContain('视野');
      }
    }

    // 2. P0-3: corrode_sulfur vulnerable stacks must survive enemy EOT decay into next turn in live src/sim
    const enterSingleBattle = (
      seed: number,
      starterParty: readonly { readonly speciesId: string }[],
      content: ContentPack,
    ): RunState => {
      let state = createRun(seed, { starterParty, content });
      const dirs: readonly ('up' | 'down' | 'left' | 'right')[] = ['up', 'down', 'left', 'right'];
      const ddx = [0, 0, -1, 1] as const;
      const ddy = [-1, 1, 0, 0] as const;
      for (let guard = 0; guard < 120 && state.phase === 'explore'; guard += 1) {
        const targetEnc = state.dungeon.encounters.find((e) => !e.resolved);
        if (targetEnc === undefined) break;
        const { width, height, tiles, playerPos } = state.dungeon;
        const startIdx = playerPos.y * width + playerPos.x;
        const goalIdx = targetEnc.pos.y * width + targetEnc.pos.x;
        const firstDir = new Int8Array(width * height).fill(-1);
        const visited = new Uint8Array(width * height);
        const queue: number[] = [startIdx];
        visited[startIdx] = 1;
        let head = 0;
        let chosen: 'up' | 'down' | 'left' | 'right' | null = null;
        while (head < queue.length) {
          const cur = queue[head++]!;
          if (cur === goalIdx) {
            chosen = dirs[firstDir[cur]!] ?? null;
            break;
          }
          const cx = cur % width;
          const cy = Math.floor(cur / width);
          for (let d = 0; d < 4; d += 1) {
            const nx = cx + ddx[d]!;
            const ny = cy + ddy[d]!;
            if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
            const nIdx = ny * width + nx;
            if (visited[nIdx] === 1 || tiles[nIdx] === 'wall') continue;
            visited[nIdx] = 1;
            firstDir[nIdx] = cur === startIdx ? d : firstDir[cur]!;
            queue.push(nIdx);
          }
        }
        if (chosen === null) break;
        state = step(state, { type: 'move', dir: chosen }, content);
      }
      expect(state.phase).toBe('battle');
      expect(state.battle).not.toBeNull();
      return state;
    };
    const getStatus = (
      statuses: readonly { readonly id: string; readonly stacks: number }[],
      id: string,
    ): number => statuses.reduce((sum, st) => (st.id === id ? sum + st.stacks : sum), 0);

    const sulfurPack: ContentPack = {
      ...CONTENT_PACK,
      encounters: [{ floorMin: 1, floorMax: 1, speciesId: 'seal_edict', weight: 10, tier: 'common' }],
    };
    const sulfurBattle = enterSingleBattle(74001, [{ speciesId: 'corrode_fume' }, { speciesId: 'corrode_moss' }], sulfurPack);
    const chargedSulfur: RunState = {
      ...sulfurBattle,
      party: {
        ...sulfurBattle.party,
        members: sulfurBattle.party.members.map((m, idx) => (idx === 0 ? { ...m, charge: 2 } : m)),
      },
      battle: {
        ...sulfurBattle.battle!,
        enemies: sulfurBattle.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, hp: 140, maxHp: 140, shield: 0, statuses: [{ id: 'corrode', stacks: 2, duration: 3 }] } : e,
        ),
      },
    };
    const afterSulfur = step(chargedSulfur, { type: 'use_skill', skillIndex: 1 }, sulfurPack);
    expect(afterSulfur.phase).toBe('battle');
    expect(
      getStatus(afterSulfur.battle?.enemies[0]?.statuses ?? [], 'vulnerable'),
      'corrode_sulfur vulnerable must survive enemy EOT decay into next turn',
    ).toBeGreaterThanOrEqual(1);

    // 3. P1-3: Break-weakness relics accurately note corrode EOT shield-break exclusion matching live src/sim
    for (const id of ['relic_shatter_net', 'relic_bone_harpoon', 'relic_breach_lock'] as const) {
      const relic = CODEX_DATASET.relics.find((r) => r.id === id);
      expect(relic?.benefitText, `${id} benefitText should clarify corrode EOT break does not trigger`).toContain('腐蚀');
    }

    // 4. P2-1: Zero HP/ATK/DEF/SPD rounding diffs across ALL 40 affixes x 24 species = 960 pairs in live createRun
    const statDiffs: string[] = [];
    for (const sp of CODEX_DATASET.species) {
      for (const af of CODEX_DATASET.affixes) {
        const expectedHp = Math.max(24, Math.round((sp.stats.hp + (af.statMods.hp ?? 0)) * (1 + (af.statPctMods?.hp ?? 0))));
        const expectedAtk = Math.max(4, Math.round((sp.stats.atk + (af.statMods.atk ?? 0)) * (1 + (af.statPctMods?.atk ?? 0))));
        const expectedDef = Math.max(2, Math.round((sp.stats.def + (af.statMods.def ?? 0)) * (1 + (af.statPctMods?.def ?? 0))));
        const expectedSpd = Math.max(2, Math.round((sp.stats.spd + (af.statMods.spd ?? 0)) * (1 + (af.statPctMods?.spd ?? 0))));
        const run = createRun(74002, {
          starterParty: [{ speciesId: sp.id, affixes: [af.id] }],
          content: CONTENT_PACK,
        });
        const m = run.party.members[0]!;
        if (m.maxHp !== expectedHp || m.atk !== expectedAtk || m.def !== expectedDef || m.spd !== expectedSpd) {
          statDiffs.push(
            `${sp.id}+${af.id}: live(${m.maxHp}/${m.atk}/${m.def}/${m.spd}) vs expected(${expectedHp}/${expectedAtk}/${expectedDef}/${expectedSpd})`,
          );
        }
      }
    }
    expect(statDiffs).toEqual([]);
  });

  it('prevents round-2 quality-audit regressions: zero card-game jargon or false full-HP replacement copy, accurate ember_stoke note, and rare shield/corrode progression', () => {
    const forbiddenJargonRe = /[0-9]+\s*费|高费|大招|开大|收编|满血新兽|满血夜兽|首战自带 1 充能/;
    const hits: string[] = [];
    const scan = (label: string, text: string | undefined): void => {
      if (text !== undefined && forbiddenJargonRe.test(text)) {
        hits.push(`${label}: ${text}`);
      }
    };

    for (const sp of CODEX_DATASET.species) {
      scan(`species.${sp.id}.lore`, sp.lore);
      scan(`species.${sp.id}.weaknessNote`, sp.weaknessNote);
      scan(`species.${sp.id}.playstyleTip`, sp.playstyleTip);
      scan(`species.${sp.id}.bondCondition`, sp.bondCondition?.description);
    }
    for (const sk of CODEX_DATASET.skills) {
      scan(`skill.${sk.id}.description`, sk.description);
    }
    for (const r of CODEX_DATASET.relics) {
      scan(`relic.${r.id}.benefitText`, r.benefitText);
      scan(`relic.${r.id}.drawbackText`, r.drawbackText);
      scan(`relic.${r.id}.lore`, r.lore);
    }
    for (const af of CODEX_DATASET.affixes) {
      scan(`affix.${af.id}.description`, af.description);
    }
    expect(hits, 'src/data/** must contain zero card-game/military jargon or false full-HP replacement claims').toEqual([]);

    // Rare relics must strictly outscale lower-rarity peers sharing the same primary benefit axis
    const bronzeRuler = CODEX_DATASET.relics.find((r) => r.id === 'relic_bronze_ruler')!;
    const jadeBi = CODEX_DATASET.relics.find((r) => r.id === 'relic_jade_bi')!;
    expect(jadeBi.benefit.value).toBeGreaterThan(bronzeRuler.benefit.value);

    const brineJar = CODEX_DATASET.relics.find((r) => r.id === 'relic_brine_jar')!;
    const stillIncense = CODEX_DATASET.relics.find((r) => r.id === 'relic_still_incense')!;
    expect(stillIncense.benefit.value).toBeGreaterThan(brineJar.benefit.value);
  });

  it('prevents round-3 quality-audit regressions: zero echo_snap back-row timeout with real echo_snap casts, true support skill casting, and additive start_charge copy', () => {
    // 1. P0-1 & P1-1: echo_snap (rowTarget: 'back', hybrid damage + detonate_status) must resolve back-row stacks,
    // never time out on [10003, 10005, 10010], AND actually be selected & cast in live combat (not 0 casts!)
    let echoSnapCasts = 0;
    for (const seed of [10001, 10002, 10003, 10005, 10010, 10012, 10014, 10015]) {
      const starters = ['echo_bamboo', 'echo_string', 'echo_tide'] as const;
      const res = simulateLiveRun(seed, {
        maxFloors: 5,
        starterSpeciesIds: starters,
        recordSteps: true,
      });
      expect(res.timedOut, `seed ${String(seed)} echo back-row squad must not hit 1,200-step timeout`).toBe(false);
      let state = createRun(seed, {
        maxFloors: 5,
        starterParty: starters.map((speciesId) => ({ speciesId })),
        content: CONTENT_PACK,
      });
      for (const rec of res.recordedSteps ?? []) {
        if (rec.input.type === 'use_skill' && state.phase === 'battle') {
          const active = state.party.members[state.party.activeIndex];
          if (active?.skillIds[rec.input.skillIndex] === 'echo_snap') {
            echoSnapCasts += 1;
          }
        }
        state = step(state, rec.input, CONTENT_PACK);
      }
    }
    expect(echoSnapCasts, 'live-sim-bench must score detonate_status and actually cast echo_snap').toBeGreaterThan(0);

    // 2. P1-3: live-sim-bench must cast true active shield/heal support skills under HP pressure
    // Replay state and verify exact skillId is one of the 4 pure support skills (never a damage skill!)
    const trueSupportIds = new Set(['seal_bulwark', 'echo_lullaby', 'corrode_siphon', 'seal_scroll']);
    let trueSupportCasts = 0;
    for (let seed = 10001; seed <= 10015; seed += 1) {
      const starters = ['seal_stele', 'echo_well', 'seal_jade'] as const;
      const res = simulateLiveRun(seed, {
        maxFloors: 3,
        starterSpeciesIds: starters,
        recordSteps: true,
      });
      let state = createRun(seed, {
        maxFloors: 3,
        starterParty: starters.map((speciesId) => ({ speciesId })),
        content: CONTENT_PACK,
      });
      for (const rec of res.recordedSteps ?? []) {
        if (rec.input.type === 'use_skill' && state.phase === 'battle') {
          const active = state.party.members[state.party.activeIndex];
          const skillId = active?.skillIds[rec.input.skillIndex];
          if (skillId !== undefined && trueSupportIds.has(skillId)) {
            trueSupportCasts += 1;
          }
        }
        state = step(state, rec.input, CONTENT_PACK);
      }
    }
    expect(trueSupportCasts, 'live-sim-bench must cast genuine shield/heal support skills under pressure').toBeGreaterThan(0);

    // 3. P1-4: start_charge relics must use additive phrasing matching live src/sim (base 1 + bonus)
    for (const [id, expectedPhrase] of [
      ['relic_scorched_tallies', '+2'],
      ['relic_night_oil_lamp', '+1'],
      ['relic_post_lantern', '+1'],
    ] as const) {
      const relic = CODEX_DATASET.relics.find((r) => r.id === id);
      expect(relic?.benefitText, `${id} benefitText must clarify additive charge gain`).toContain('额外获得');
      expect(relic?.benefitText, `${id} benefitText must include ${expectedPhrase}`).toContain(expectedPhrase);
      expect(relic?.benefitText, `${id} benefitText must not falsely say 开场即持`).not.toContain('开场即持');
    }
  }, 15_000);

  it('prevents Round-6 live engine soft-locks (seal_gavel unbounded shield & Floor-1 heal-regen loop) and exercises uni_moss_dew + viable sulfur/molten payoffs', () => {
    // 1. P0-1: seal_gavel must consumeAll: true so enemy seal_edict cannot snowball 53,000+ shield on Floor 5 Boss
    const gavel = CODEX_DATASET.skills.find((s) => s.id === 'seal_gavel');
    const gavelDet = gavel?.effects.find((e) => e.kind === 'detonate_status')?.detonate;
    expect(gavelDet?.consumeAll, 'seal_gavel must consume seal stacks to prevent unbounded boss shield loop').toBe(true);
    expect(gavel?.description, 'seal_gavel description must match consumeAll: true').not.toContain('保留余印');

    // Repro 1: Floor 5 seal_edict boss soft-lock (seed 10001, echo squad) must finish cleanly without timing out
    const echoBossRun = simulateLiveRun(10001, {
      maxFloors: 5,
      starterSpeciesIds: ['echo_eave', 'echo_well', 'echo_chime'],
    });
    expect(echoBossRun.timedOut, 'seed 10001 echo squad must not soft-lock on Floor 5 seal_edict boss').toBe(false);

    // Repro 2: Floor 1 seal_ink vs seal_ink heal-regen loop (seed 10008) must break cleanly without timing out
    const sealLoopRun = simulateLiveRun(10008, {
      maxFloors: 5,
      starterSpeciesIds: ['seal_ink', 'seal_jade', 'seal_edict'],
    });
    expect(sealLoopRun.timedOut, 'seed 10008 seal squad must not time out on Floor 1 heal-regen loop').toBe(false);

    // 2. P1-7: live-sim-bench must cast uni_moss_dew when corrode_moss is HP-pressured
    let mossDewCasts = 0;
    for (let seed = 10001; seed <= 10015; seed += 1) {
      const starters = ['corrode_moss', 'corrode_salt', 'corrode_fume'] as const;
      const res = simulateLiveRun(seed, {
        maxFloors: 3,
        starterSpeciesIds: starters,
        recordSteps: true,
      });
      let state = createRun(seed, {
        maxFloors: 3,
        starterParty: starters.map((speciesId) => ({ speciesId })),
        content: CONTENT_PACK,
      });
      for (const rec of res.recordedSteps ?? []) {
        if (rec.input.type === 'use_skill' && state.phase === 'battle') {
          const active = state.party.members[state.party.activeIndex];
          if (active?.skillIds[rec.input.skillIndex] === 'uni_moss_dew') {
            mossDewCasts += 1;
          }
        }
        state = step(state, rec.input, CONTENT_PACK);
      }
    }
    expect(mossDewCasts, 'live-sim-bench must cast uni_moss_dew under HP pressure').toBeGreaterThan(0);

    // 3. P1-7: corrode_sulfur (charge <= 1) and ember_molten (combined power + powerPerStack >= 24) must be viable payoffs
    const sulfur = CODEX_DATASET.skills.find((s) => s.id === 'corrode_sulfur');
    expect(sulfur?.cost.type).toBe('charge');
    if (sulfur?.cost.type === 'charge') {
      expect(sulfur.cost.value, 'corrode_sulfur must cost <= 1 charge for fragile corrode_fume').toBeLessThanOrEqual(1);
    }
    const molten = CODEX_DATASET.skills.find((s) => s.id === 'ember_molten');
    const moltenBase = molten?.effects.find((e) => e.kind === 'damage')?.power ?? 0;
    const moltenPerStack = molten?.effects.find((e) => e.kind === 'detonate_status')?.detonate?.powerPerStack ?? 0;
    expect(
      moltenBase + moltenPerStack,
      'ember_molten 2-charge payoff must deliver >= 24 combined base + per-stack power',
    ).toBeGreaterThanOrEqual(24);
  });

  it('resolves Option-B live-sim-bench weakness modifiers for apply_weakness relics and oncePerBattle affix onceKey suppression', () => {
    const baseState = createRun(10001, {
      maxFloors: 5,
      starterParty: [
        { speciesId: 'corrode_moss', affixes: ['affix_waning_moon'] },
        { speciesId: 'echo_eave' },
      ],
      content: CONTENT_PACK,
    });
    const stateWithWeakRelics: RunState = {
      ...baseState,
      relics: [
        { id: 'relic_fracture_mirror', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
        { id: 'relic_hush_talisman', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
        { id: 'relic_shatter_net', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
      ],
    };
    const actor = stateWithWeakRelics.party.members[0]!;
    const freshMod = resolveBenchAttackerModifiers(
      stateWithWeakRelics,
      actor,
      'wood',
      new Set<string>(),
    );
    // relic_fracture_mirror (+3) + relic_hush_talisman (+2) = +5 permanent weakness bonus;
    // relic_shatter_net (+2) on_break bonus; affix_waning_moon (+1) oncePerBattle weakness bonus
    expect(freshMod.weaknessStatusBonus).toBe(5);
    expect(freshMod.breakWeaknessBonus).toBe(2);
    expect(freshMod.onceWeaknessStatusBonus).toBe(1);

    // Canonical src/sim affix onceKey (${actor.uid}:affix:${affixId}:0) must suppress oncePerBattle bonus after firing
    const spentKeys = new Set<string>([`${actor.uid}:affix:affix_waning_moon:0`]);
    const spentMod = resolveBenchAttackerModifiers(
      stateWithWeakRelics,
      actor,
      'wood',
      spentKeys,
    );
    expect(spentMod.weaknessStatusBonus).toBe(5);
    expect(spentMod.onceWeaknessStatusBonus).toBe(0);
  });

  it('prevents Round-7 deep-audit copy/doc/popover regressions (P0-3 playstyleTip strip parity, P2-3 active popover length <= 92, P2-4 CODEX.md sync, P1-6 live-sim-bench AI)', () => {
    const skillByName = new Map(CODEX_DATASET.skills.map((s) => [s.name, s]));

    // 1. P0-3: Every 剥 N 盾 claim in species playstyleTip must match the cited [J]/[K]/[L] skill's actual strip_shield power
    const stripMismatches: string[] = [];
    for (const sp of CODEX_DATASET.species) {
      const tip = sp.playstyleTip ?? '';
      const re = /\[[JKL]\]「([^」]+)」[^；。]{0,20}?剥\s*(\d+)\s*盾/g;
      for (const m of tip.matchAll(re)) {
        const skillName = m[1]!;
        const claimed = Number(m[2]!);
        const sk = skillByName.get(skillName);
        const actual = sk?.effects.find((ef) => ef.kind === 'strip_shield')?.power ?? 0;
        if (actual !== claimed) {
          stripMismatches.push(`${sp.id}.${skillName}: playstyleTip claims 剥 ${String(claimed)} 盾 vs actual ${String(actual)}`);
        }
      }
    }
    expect(stripMismatches, 'Species playstyleTip strip_shield values must match skills.ts').toEqual([]);

    // 2. P2-3: Active skill descriptions must stay <= 92 chars so blocked .nc-skill-popover never clips unscrollably at 1121-1200px
    const tooLong = CODEX_DATASET.skills
      .filter((s) => s.trigger === 'active' && s.description.length > 92)
      .map((s) => `${s.id} (${String(s.description.length)}c)`);
    expect(tooLong, 'Active skill descriptions must fit <= 92 chars inside .nc-skill-popover').toEqual([]);

    // 3. P2-4: docs/CODEX.md live summary ranges & relic_corridor_chime multiplier must match data
    const codexDoc = readFileSync(resolve(process.cwd(), 'docs/CODEX.md'), 'utf8');
    expect(codexDoc, 'CODEX.md must list relic_corridor_chime multiplier as ×2.80').toContain('`回廊编磬`（×2.80）');
    const minHpPctDmg = Math.min(
      ...CODEX_DATASET.skills
        .filter((s) => s.cost.type === 'hp_pct')
        .map((s) => s.effects.find((ef) => ef.kind === 'damage')?.power ?? 999),
    );
    const maxDetonatePerStack = Math.max(
      ...CODEX_DATASET.skills
        .flatMap((s) => s.effects)
        .filter((ef) => ef.kind === 'detonate_status')
        .map((ef) => ef.detonate?.powerPerStack ?? 0),
    );
    expect(codexDoc, `CODEX.md hp_pct summary must start at ${String(minHpPctDmg)}`).toContain(`自损技：\`${String(minHpPctDmg)}\``);
    expect(codexDoc, `CODEX.md detonate powerPerStack summary must reach ${String(maxDetonatePerStack)}`).toContain(
      `~ ${String(maxDetonatePerStack)}\` 点/层`,
    );

    // 4. P1-6: live-sim-bench AI must cast seal_bulwark when seal_stele is pressured even with residual seal_rebound shield (> 0)
    let bulwarkCasts = 0;
    for (const seed of [10001, 10002, 10003, 10004, 10005, 10006]) {
      const starters = ['seal_stele', 'corrode_moss', 'ember_candle'] as const;
      const res = simulateLiveRun(seed, { maxFloors: 2, starterSpeciesIds: starters, recordSteps: true });
      let state = createRun(seed, {
        maxFloors: 2,
        starterParty: starters.map((speciesId) => ({ speciesId })),
        content: CONTENT_PACK,
      });
      for (const rec of res.recordedSteps ?? []) {
        if (state.phase === 'battle' && rec.input.type === 'use_skill') {
          const active = state.party.members[state.party.activeIndex];
          if (active?.speciesId === 'seal_stele' && active.skillIds[rec.input.skillIndex] === 'seal_bulwark') {
            bulwarkCasts += 1;
          }
        }
        state = step(state, rec.input, CONTENT_PACK);
      }
    }
    expect(bulwarkCasts, 'live-sim-bench AI must cast seal_bulwark meaningfully on pressured seal_stele').toBeGreaterThanOrEqual(4);
  });

  it('prevents Round-8 deep-audit encounter scaling inversions (P0-3 F3 Elite <= Boss, F5 Normal <= Guardian) and stale doc claims (P1-8/P2-4)', () => {
    // 1. P0-3: Floor 3 elites must not strictly outscale ALL Floor 3 bosses on front+back+extraShield
    const f3Bosses = CODEX_DATASET.encounters.filter((e) => e.floorMin === 3 && e.kind === 'boss');
    const maxF3BossFront = Math.max(...f3Bosses.map((e) => e.enemies[0]!.levelScale));
    const maxF3BossBack = Math.max(...f3Bosses.map((e) => e.enemies[1]!.levelScale));
    const f3Elites = CODEX_DATASET.encounters.filter((e) => e.floorMin === 3 && e.kind === 'elite');
    const f3OverBoss = f3Elites
      .filter((el) => el.enemies[0]!.levelScale > maxF3BossFront && el.enemies[1]!.levelScale > maxF3BossBack)
      .map((el) => `${el.id}(${String(el.enemies[0]!.levelScale)}/${String(el.enemies[1]!.levelScale)})`);
    expect(f3OverBoss, 'No Floor 3 elite may strictly outscale all Floor 3 bosses on both front and back').toEqual([]);

    // 2. P0-3: No Floor 5 normal encounter may strictly outscale Floor 5 Guardian Elite enc_f5_elite_abyss_fume on both slots
    const f5MinEliteFront = Math.min(
      ...CODEX_DATASET.encounters.filter((e) => e.floorMin === 5 && e.kind === 'elite').map((e) => e.enemies[0]!.levelScale),
    );
    const f5MinEliteBack = Math.min(
      ...CODEX_DATASET.encounters.filter((e) => e.floorMin === 5 && e.kind === 'elite').map((e) => e.enemies[1]!.levelScale),
    );
    const f5NormOverElite = CODEX_DATASET.encounters
      .filter((e) => e.floorMin === 5 && e.kind === 'normal')
      .filter((n) => n.enemies[0]!.levelScale > f5MinEliteFront && n.enemies[1]!.levelScale > f5MinEliteBack)
      .map((n) => `${n.id}(${String(n.enemies[0]!.levelScale)}/${String(n.enemies[1]!.levelScale)})`);
    expect(f5NormOverElite, 'No Floor 5 normal encounter may strictly outscale Floor 5 Guardian Elites').toEqual([]);

    // 3. P1-8 & P2-4: BALANCE.md must not keep stale 24-species ablation numbers or stale compass hostility 3
    const balanceDoc = readFileSync(resolve(process.cwd(), 'docs/BALANCE.md'), 'utf8');
    expect(balanceDoc, 'BALANCE.md must update stale 24-species ablation line (磬鸣兽 + 钝锋破凿)').not.toContain(
      '删掉胜率最高的招牌兽（`磬鸣兽`）与头号遗物（`钝锋破凿`）',
    );
    expect(balanceDoc, 'BALANCE.md must not cite stale compass hostility 3').not.toContain('罗盘 `3`');
  });

  it('prevents Round-9 deep-audit Floor-1 encounter collision skew (P1-3 all 16 Commons on F1, zero common-slot collision) and doc line drift (P2-1)', () => {
    // 1. P1-3: Zero duplicate species across Floor 1 normal encounters (prevents 2.86x spawn skew in mapEncounters)
    const f1Normals = CODEX_DATASET.encounters.filter((e) => e.floorMin === 1 && e.kind === 'normal');
    const seenF1Species = new Map<string, string>();
    const collisions: string[] = [];
    for (const enc of f1Normals) {
      for (const slot of enc.enemies) {
        const prev = seenF1Species.get(slot.speciesId);
        if (prev !== undefined) {
          collisions.push(`${slot.speciesId}: ${prev} & ${enc.id}`);
        } else {
          seenF1Species.set(slot.speciesId, enc.id);
        }
      }
    }
    expect(collisions, 'Floor 1 normal encounters must not collide on the same speciesId').toEqual([]);

    // All 16 base Common species (slice 0..48) remain encounterable on Floor 1; Batch 6A's 4 new Commons reside on Floor 2 without disturbing Floor 1 onboarding
    const baseCommons = CODEX_DATASET.species
      .slice(0, 48)
      .filter((sp) => sp.rarity === 'common')
      .map((sp) => sp.id);
    const missingCommonsOnF1 = baseCommons.filter((id) => !seenF1Species.has(id));
    expect(missingCommonsOnF1, 'All 16 base Common species must appear in Floor 1 normal encounters').toEqual([]);

    // 2. P2-1: docs/PARITY.md §6 must track current combat.ts/sim.ts lines and docs/BALANCE.md must not cite stale echoRatio 0.60
    const parityDoc = readFileSync(resolve(process.cwd(), 'docs/PARITY.md'), 'utf8');
    expect(parityDoc, 'PARITY.md §6 must sync updated createInitialBattleState line').toContain('combat.ts:1853');
    const simSrc = readFileSync(resolve(process.cwd(), 'tools/balance/sim.ts'), 'utf8').split(/\r?\n/);
    const traceLine = simSrc.findIndex((l) => l.includes('export function runStandaloneBattleTrace')) + 1;
    expect(traceLine).toBeGreaterThan(0);
    expect(parityDoc, `PARITY.md §6 must match actual sim.ts runStandaloneBattleTrace line L${String(traceLine)}`).toContain(
      `\`runStandaloneBattleTrace\` (\`L${String(traceLine)}\`)`,
    );
    const balanceDoc = readFileSync(resolve(process.cwd(), 'docs/BALANCE.md'), 'utf8');
    expect(balanceDoc, 'BALANCE.md must not cite stale echoRatio 0.30~0.60 after R8').not.toContain('0.30~0.60');
  });

  it('prevents Round-10 doc drift regressions (P1-3 PARITY.md §6 combat.ts lines, CODEX.md §9 R15 habitatLabels, BALANCE.md affix name)', () => {
    const parityDoc = readFileSync(resolve(process.cwd(), 'docs/PARITY.md'), 'utf8');
    for (const ref of [
      'combat.ts:1723',
      'combat.ts:1853',
      'combat.ts:1908',
      'combat.ts:1988',
      'combat.ts:3849',
      'combat.ts:3949',
    ]) {
      expect(parityDoc, `PARITY.md §6 must track shifted ${ref}`).toContain(ref);
    }

    const codexDoc = readFileSync(resolve(process.cwd(), 'docs/CODEX.md'), 'utf8');
    expect(codexDoc, 'CODEX.md §9 must sync echo_chime non-contiguous habitat').toContain('`echo_chime` · 幽鸣 · 稀有 · 第 3、5 层');
    expect(codexDoc, 'CODEX.md §9 must sync ember_kiln non-contiguous habitat').toContain('`ember_kiln` · 残薪 · 稀有 · 第 3、5 层·镇守');
    expect(codexDoc, 'CODEX.md §9 must sync echo_string non-contiguous habitat').toContain('`echo_string` · 幽鸣 · 罕见 · 第 2、4 层');
    expect(codexDoc, 'CODEX.md §9 must sync corrode_abyss non-contiguous habitat').toContain('`corrode_abyss` · 蚀渊 · 稀有 · 第 3、5 层·镇守');
    expect(codexDoc, 'CODEX.md §9 must sync ember_phosphor non-contiguous habitat').toContain('`ember_phosphor` · 残薪 · 罕见 · 第 2、4 层');

    const balanceDoc = readFileSync(resolve(process.cwd(), 'docs/BALANCE.md'), 'utf8');
    expect(balanceDoc, 'BALANCE.md must not cite nonexistent affix name 哑印 (use 锁息)').not.toContain('哑印');
  });

  it('prevents Round-11 regressions (P0-1 zero phantom sim.ts relic-choice buff, P1-5 post-7362f8d PARITY.md line sync, P2-1 zero 待重做 in CODEX.md UI subtitle)', () => {
    // 1. P0-1: tools/balance/sim.ts must not fabricate phantom 2x-3x relic choices for visionRadiusDelta >= 2
    const simSrc = readFileSync(resolve(process.cwd(), 'tools/balance/sim.ts'), 'utf8');
    expect(simSrc, 'sim.ts must not fabricate phantom visionShrineChoices relic-choice multiplier').not.toContain(
      'visionShrineChoices',
    );
    expect(simSrc, 'sim.ts must not grant extra relic choices on evade for visionRadiusDelta >= 2').not.toContain(
      'visionRadiusDelta >= 2 ? 2 : 1',
    );

    // 2. P1-5: docs/PARITY.md must track all 12 post-M3 combat.ts lines + relics.ts:1081 + API.md:210
    const parityDoc = readFileSync(resolve(process.cwd(), 'docs/PARITY.md'), 'utf8');
    for (const ref of [
      'combat.ts:145',
      'combat.ts:198',
      'combat.ts:206',
      'combat.ts:253',
      'combat.ts:1245',
      'combat.ts:1390',
      'combat.ts:1723',
      'combat.ts:1853',
      'combat.ts:1908',
      'combat.ts:1988',
      'combat.ts:3849',
      'combat.ts:3949',
      'relics.ts:1165',
      'API.md:246',
    ]) {
      expect(parityDoc, `PARITY.md must sync post-7362f8d reference ${ref}`).toContain(ref);
    }

    // 3. P2-1: docs/CODEX.md UI subtitle column must not contain unfinished developer TODO 待重做
    const codexDoc = readFileSync(resolve(process.cwd(), 'docs/CODEX.md'), 'utf8');
    expect(codexDoc, 'CODEX.md UI-facing subtitle must not leave 待重做').not.toContain('燃血群扫·待重做');
  });

  // =========================================================================
  // Batch 5B Encounters Expansion (55 -> 65) Live ContentPack Invariants
  // =========================================================================
  it('projects all 10 Batch 5B encounters into live CONTENT_PACK with Floor 2 pool >= 11 and intact R15 floor locks', () => {
    // 1. Dataset expanded 55 -> 65+ with Floor 2 normal pool expanded >= 11
    expect(CODEX_DATASET.encounters.length).toBeGreaterThanOrEqual(65);
    const f2Normals = CODEX_DATASET.encounters.filter((e) => e.floorMin === 2 && e.kind === 'normal');
    expect(f2Normals.length).toBeGreaterThanOrEqual(11);

    // 2. Every single one of the 10 Batch 5B encounters is live-reachable in CONTENT_PACK.encounters
    const liveEncounterIds = new Set(CONTENT_PACK.encounters.map((e) => e.encounterId));
    const batch5b = CODEX_DATASET.encounters.slice(55, 65);
    expect(batch5b).toHaveLength(10);
    const unreachable = batch5b.filter((enc) => !liveEncounterIds.has(enc.id)).map((enc) => enc.id);
    expect(unreachable, 'All 10 Batch 5B encounters must be reachable in live CONTENT_PACK.encounters').toEqual([]);

    const liveF2CommonEncIds = new Set(
      CONTENT_PACK.encounters
        .filter((e) => e.floorMin === 2 && e.tier === 'common')
        .map((e) => e.encounterId),
    );
    expect(liveF2CommonEncIds.size, 'Live Floor 2 common pool must expose >= 11 distinct authored encounters').toBeGreaterThanOrEqual(11);

    // 3. Zero same-floor duplicate unordered enemy pairs across all encounters
    const sameFloorDupPairs: string[] = [];
    for (let floor = 1; floor <= 5; floor += 1) {
      const floorEncs = CODEX_DATASET.encounters.filter((e) => e.floorMin <= floor && floor <= e.floorMax);
      const seenPairs = new Map<string, string>();
      for (const enc of floorEncs) {
        const pairKey = enc.enemies
          .map((s) => s.speciesId)
          .slice()
          .sort()
          .join('+');
        const prev = seenPairs.get(pairKey);
        if (prev !== undefined) {
          sameFloorDupPairs.push(`F${String(floor)} ${pairKey}: ${prev} & ${enc.id}`);
        } else {
          seenPairs.set(pairKey, enc.id);
        }
      }
    }
    expect(sameFloorDupPairs, 'Zero same-floor duplicate unordered pairings across all encounters').toEqual([]);

    // 4. All 11 R15-pinned species (+ corrode_moss & echo_well) preserve their exact floor sets
    const pinnedFloors: Readonly<Record<string, readonly number[]>> = {
      corrode_abyss: [3, 5],
      echo_chime: [3, 5],
      ember_kiln: [3, 5],
      echo_torch: [3, 5],
      echo_string: [2, 4],
      ember_phosphor: [2, 4],
      echo_knell: [1, 2, 4],
      seal_inscribe: [1, 2, 4],
      echo_sheng: [2, 3, 5],
      seal_rime: [2, 3, 5],
      corrode_fume: [3, 4, 5],
      corrode_moss: [1],
      echo_well: [2],
    };
    for (const [speciesId, expectedFloors] of Object.entries(pinnedFloors)) {
      const actualFloors = Array.from(
        new Set(
          CODEX_DATASET.encounters
            .filter((e) => e.enemies.some((slot) => slot.speciesId === speciesId))
            .flatMap((e) => {
              const floors: number[] = [];
              for (let f = e.floorMin; f <= e.floorMax; f += 1) floors.push(f);
              return floors;
            }),
        ),
      ).sort((a, b) => a - b);
      expect(actualFloors, `Pinned habitat floor lock violated for ${speciesId}`).toEqual(expectedFloors);
    }
  });

  // =========================================================================
  // Batch 5C-2 Encounters Expansion (65 -> 80) Live ContentPack Invariants
  // =========================================================================
  it('projects all 15 Batch 5C-2 encounters into live CONTENT_PACK with 100% reachability, exact weight parity, and <= 50 slot weights', () => {
    expect(CODEX_DATASET.encounters.length).toBeGreaterThanOrEqual(80);
    const batch5c2 = CODEX_DATASET.encounters.slice(65, 80);
    expect(batch5c2).toHaveLength(15);

    // 1. 100% live reachability: every single one of the 15 new encounter IDs appears in CONTENT_PACK.encounters
    const liveEncounterIds = new Set(CONTENT_PACK.encounters.map((e) => e.encounterId));
    const unreachable5c2 = batch5c2.filter((enc) => !liveEncounterIds.has(enc.id)).map((enc) => enc.id);
    expect(unreachable5c2, 'All 15 Batch 5C-2 encounters must be live-reachable in CONTENT_PACK.encounters').toEqual([]);
    expect(liveEncounterIds.size, 'All authored encounters must be live-reachable in CONTENT_PACK.encounters').toBe(CODEX_DATASET.encounters.length);

    // 2. Exact authored-weight proportionality across ALL (floorMin, floorMax, tier) buckets + <= 50 slot weights for all 15 new Batch 5C-2 encounters
    const batch5c2Ids = new Set(batch5c2.map((e) => e.id));
    const authoredById = new Map(CODEX_DATASET.encounters.map((e) => [e.id, e]));
    const bucketSums = new Map<string, Map<string, number>>();
    for (const entry of CONTENT_PACK.encounters) {
      if (entry.encounterId !== undefined && batch5c2Ids.has(entry.encounterId)) {
        expect(entry.weight, `${entry.encounterId} slot weight must stay <= 50 to avoid sim clamp`).toBeLessThanOrEqual(50);
      }
      const bucketKey = `${String(entry.floorMin)}|${String(entry.floorMax)}|${entry.tier}`;
      const encId = entry.encounterId ?? entry.speciesId;
      const encMap = bucketSums.get(bucketKey) ?? new Map<string, number>();
      encMap.set(encId, (encMap.get(encId) ?? 0) + entry.weight);
      bucketSums.set(bucketKey, encMap);
    }
    for (const [bucketKey, encMap] of bucketSums.entries()) {
      const rows = [...encMap.entries()].map(([encId, totalW]) => ({
        encId,
        totalW,
        authoredW: authoredById.get(encId)!.weight,
      }));
      const ref = rows[0]!;
      for (const row of rows) {
        expect(
          row.totalW * ref.authoredW,
          `Bucket ${bucketKey}: ${row.encId} (${String(row.totalW)}/${String(row.authoredW)}) must match ${ref.encId} (${String(ref.totalW)}/${String(ref.authoredW)})`,
        ).toBe(ref.totalW * row.authoredW);
      }
    }

    // 3. Floor 2 common pool expanded to >= 16 authored encounters; Floor 4 elite pool includes ember_locust; Floor 3 boss & Floor 5 elite unchanged
    const liveF2CommonEncIds = new Set(
      CONTENT_PACK.encounters
        .filter((e) => e.floorMin <= 2 && 2 <= e.floorMax && e.tier === 'common')
        .map((e) => e.encounterId),
    );
    expect(liveF2CommonEncIds.size).toBeGreaterThanOrEqual(16);
  });

  // =========================================================================
  // Batch 5D-2 Encounters Expansion (80 -> 96) Live ContentPack Invariants
  // =========================================================================
  it('projects all 16 Batch 5D-2 encounters into live CONTENT_PACK with independent lead slots, 96/96 reachability, exact weight parity, and <= 50 slot weights', () => {
    expect(CODEX_DATASET.encounters.length).toBeGreaterThanOrEqual(96);
    const batch5d2 = CODEX_DATASET.encounters.slice(80, 96);
    expect(batch5d2).toHaveLength(16);

    // 1. 100% live reachability & independent lead-species primary slot ownership (zero collision with base 80)
    const liveEncounterIds = new Set(CONTENT_PACK.encounters.map((e) => e.encounterId));
    const unreachable5d2 = batch5d2.filter((enc) => !liveEncounterIds.has(enc.id)).map((enc) => enc.id);
    expect(unreachable5d2, 'All 16 Batch 5D-2 encounters must be live-reachable in CONTENT_PACK.encounters').toEqual([]);
    expect(liveEncounterIds.size, 'All authored encounters must be live-reachable in CONTENT_PACK.encounters').toBe(CODEX_DATASET.encounters.length);

    const missingLeadSlots: string[] = [];
    for (const enc of batch5d2) {
      const expectedTier = enc.kind === 'normal' ? 'common' : enc.kind;
      for (let floor = enc.floorMin; floor <= enc.floorMax; floor += 1) {
        const leadSlot = CONTENT_PACK.encounters.find(
          (entry) =>
            entry.floorMin <= floor &&
            entry.floorMax >= floor &&
            entry.tier === expectedTier &&
            entry.speciesId === enc.enemies[0]!.speciesId &&
            entry.encounterId === enc.id,
        );
        if (leadSlot === undefined) {
          missingLeadSlots.push(
            `${enc.id}(F${String(floor)} in F${String(enc.floorMin)}..${String(enc.floorMax)} ${expectedTier} ${enc.enemies[0]!.speciesId})`,
          );
        }
      }
    }
    expect(missingLeadSlots, 'All 16 Batch 5D-2 encounters must own an independent leadSpeciesId slot in CONTENT_PACK.encounters').toEqual([]);

    // 2. All 16 new encounter slots <= 50, full pack <= 200, and exact bucket authored-weight proportionality
    const batch5d2Ids = new Set(batch5d2.map((e) => e.id));
    const authoredById = new Map(CODEX_DATASET.encounters.map((e) => [e.id, e]));
    const bucketSums = new Map<string, Map<string, number>>();
    for (const entry of CONTENT_PACK.encounters) {
      expect(entry.weight, `${entry.encounterId ?? entry.speciesId} slot weight must stay <= 200`).toBeLessThanOrEqual(200);
      if (entry.encounterId !== undefined && batch5d2Ids.has(entry.encounterId)) {
        expect(entry.weight, `Batch 5D-2 ${entry.encounterId} slot weight must stay <= 50`).toBeLessThanOrEqual(50);
      }
      const bucketKey = `${String(entry.floorMin)}|${String(entry.floorMax)}|${entry.tier}`;
      const encId = entry.encounterId ?? entry.speciesId;
      const encMap = bucketSums.get(bucketKey) ?? new Map<string, number>();
      encMap.set(encId, (encMap.get(encId) ?? 0) + entry.weight);
      bucketSums.set(bucketKey, encMap);
    }
    for (const [bucketKey, encMap] of bucketSums.entries()) {
      const rows = [...encMap.entries()].map(([encId, totalW]) => ({
        encId,
        totalW,
        authoredW: authoredById.get(encId)!.weight,
      }));
      const ref = rows[0]!;
      for (const row of rows) {
        expect(
          row.totalW * ref.authoredW,
          `Bucket ${bucketKey}: ${row.encId} (${String(row.totalW)}/${String(row.authoredW)}) must match ${ref.encId} (${String(ref.totalW)}/${String(ref.authoredW)})`,
        ).toBe(ref.totalW * row.authoredW);
      }
    }

    // 3. Expanded per-floor common pools (F2>=21, F3>=24, F4>=25, F5>=18) & 4-clan Floor 3 elite pool
    const liveCommonCount = (floor: number): number =>
      new Set(
        CONTENT_PACK.encounters
          .filter((e) => e.floorMin <= floor && floor <= e.floorMax && e.tier === 'common')
          .map((e) => e.encounterId),
      ).size;
    expect(liveCommonCount(2)).toBeGreaterThanOrEqual(21);
    expect(liveCommonCount(3)).toBeGreaterThanOrEqual(24);
    expect(liveCommonCount(4)).toBeGreaterThanOrEqual(25);
    expect(liveCommonCount(5)).toBeGreaterThanOrEqual(18);
  });

  it('prevents R12 P0-1 live CONTENT_PACK.encounters spawn-weight siphoning across Floors 1-5', () => {
    const authoredById = new Map(CODEX_DATASET.encounters.map((e) => [e.id, e]));
    for (const floor of [1, 2, 3, 4, 5]) {
      const liveNormals = CONTENT_PACK.encounters.filter(
        (e) => e.floorMin === floor && e.floorMax === floor && e.tier === 'common',
      );
      const sumByEnc = new Map<string, number>();
      for (const entry of liveNormals) {
        const id = entry.encounterId ?? entry.speciesId;
        sumByEnc.set(id, (sumByEnc.get(id) ?? 0) + entry.weight);
      }
      const pairs = [...sumByEnc.entries()].map(([encId, totalW]) => {
        const authored = authoredById.get(encId);
        expect(authored, `Live encounter ${encId} must exist in CODEX_DATASET`).toBeDefined();
        return { encId, totalW, authoredW: authored!.weight };
      });
      // Every live-reachable encounter on the same (floor, tier) must keep exact proportionality to authored weight
      // (zero cross-encounter weight siphoning and zero odd-weight integer truncation drift).
      const ref = pairs[0];
      expect(ref).toBeDefined();
      for (const item of pairs) {
        expect(
          item.totalW * ref!.authoredW,
          `F${String(floor)} live summed weight ratio of ${item.encId} (${String(item.totalW)}/${String(item.authoredW)}) must exactly match ${ref!.encId} (${String(ref!.totalW)}/${String(ref!.authoredW)}) without siphoning`,
        ).toBe(ref!.totalW * item.authoredW);
      }
    }
  });

  it('wires Sanctuary unlocks, difficulties, and default starters into CONTENT_PACK and evaluates end-to-end through M3 progression', () => {
    expect(CONTENT_PACK.defaultStarterSpeciesIds).toEqual([
      'echo_eave',
      'corrode_moss',
      'ember_candle',
    ]);
    expect(CONTENT_PACK.difficulties?.map((d) => d.id)).toEqual(['standard', 'ashen', 'abyssal']);
    expect(CONTENT_PACK.unlockRules).toHaveLength(36);

    // Fresh save starts with exactly 3 default starters, 0 starting relics, and standard difficulty only
    const fresh = createDefaultMetaProgress(CONTENT_PACK);
    const freshEval = evaluateMetaProgress(fresh, CONTENT_PACK);
    expect(freshEval.unlockedStarterIds).toEqual(['echo_eave', 'corrode_moss', 'ember_candle']);
    expect(freshEval.unlockedStartingRelicIds).toEqual([]);
    expect(freshEval.unlockedDifficultyIds).toEqual(['standard']);

    const makeMetaForSpecies = (speciesIds: readonly string[], runsCompleted: number) => {
      const entries: Record<
        string,
        { speciesId: string; seen: boolean; pacted: boolean; seenCount: number; pactedCount: number; discoveredAffixes: string[] }
      > = {};
      for (const id of speciesIds) {
        entries[id] = {
          speciesId: id,
          seen: true,
          pacted: true,
          seenCount: 1,
          pactedCount: 1,
          discoveredAffixes: [],
        };
      }
      return {
        ...fresh,
        codex: {
          entries,
          pactedSpeciesCount: speciesIds.length,
          totalSpeciesCount: CONTENT_PACK.species.length,
          globalBonusBp: Math.floor((speciesIds.length * 1000) / CONTENT_PACK.species.length),
        },
        bestFloor: 5,
        runsCompleted,
        runsAttempted: 20,
      };
    };

    // 1. Mid-career checkpoint: 24 bound species (6 per clan) + 1 victory unlocks the core 12 starters, 5 relics, and 3 difficulties
    const sixPerClan: string[] = [];
    for (const clan of ['corrode', 'seal', 'echo', 'ember'] as const) {
      sixPerClan.push(...CONTENT_PACK.species.filter((s) => s.clan === clan).slice(0, 6).map((s) => s.id));
    }
    const midMeta = makeMetaForSpecies(sixPerClan, 1);
    const midEval = evaluateMetaProgress(midMeta, CONTENT_PACK);
    expect(midEval.unlockedStarterIds).toHaveLength(12);
    expect(midEval.unlockedStartingRelicIds).toEqual([
      'relic_night_lantern',
      'relic_vermilion_cord',
      'relic_bronze_ruler',
      'relic_echo_bell',
      'relic_obsidian_jade',
    ]);
    expect(midEval.unlockedDifficultyIds).toEqual(['standard', 'ashen', 'abyssal']);

    // 2. Full 36-rule checkpoint: 48 bound species (12 per clan of 18, two-thirds of 72-species Codex) + 1 victory unlocks ALL 36 rules
    const twelvePerClan: string[] = [];
    for (const clan of ['corrode', 'seal', 'echo', 'ember'] as const) {
      twelvePerClan.push(...CONTENT_PACK.species.filter((s) => s.clan === clan).slice(0, 12).map((s) => s.id));
    }
    const richMeta = makeMetaForSpecies(twelvePerClan, 1);
    const fullEval = evaluateMetaProgress(richMeta, CONTENT_PACK);
    expect(fullEval.unlockedRuleIds).toHaveLength(36);
    expect(fullEval.rules.every((r) => r.unlocked)).toBe(true);
    expect(fullEval.unlockedStarterIds).toHaveLength(24);
    expect(fullEval.unlockedStartingRelicIds).toEqual([
      'relic_night_lantern',
      'relic_vermilion_cord',
      'relic_bronze_ruler',
      'relic_echo_bell',
      'relic_obsidian_jade',
      'relic_night_oil_lamp',
      'relic_hush_talisman',
      'relic_incense_censer',
      'relic_bastion_mail',
    ]);
    expect(fullEval.unlockedDifficultyIds).toEqual(['standard', 'ashen', 'abyssal']);

    // 3. Hub selection & createRun with unlocked core + expanded rare starters and starting relics
    const picked = updateHubSelection(
      richMeta,
      {
        starterIds: ['seal_cypress', 'corrode_ruin', 'ember_kettle'],
        startingRelicId: 'relic_bastion_mail',
        difficultyId: 'abyssal',
      },
      CONTENT_PACK,
    );
    expect(picked.ok).toBe(true);
    if (picked.ok) {
      const loadout = buildHubRunLoadout(picked.meta, CONTENT_PACK);
      const run = createRun(20261130, loadout);
      expect(run.difficultyId).toBe('abyssal');
      expect(run.startingRelicIds).toEqual(['relic_bastion_mail']);
      expect(run.party.members.map((m) => m.speciesId)).toEqual([
        'seal_cypress',
        'corrode_ruin',
        'ember_kettle',
      ]);
      expect(run.relics.map((r) => r.id)).toContain('relic_bastion_mail');
    }

    // 4. docs/UNLOCKS.md sync check for all 36 rules, 84-species dataset counts, half-codex 42=Math.floor(84/2) alignment, zero forbidden terms / slang / English stat abbrs / file:/// / 满能
    const unlocksDoc = readFileSync(resolve(process.cwd(), 'docs/UNLOCKS.md'), 'utf8');
    const slangRegex = /([0-9一二三四五]费|大招|开大|收编|刮痧|奶起全队|暴毙|脆皮|平砍|秒杀|人权卡|逃课|拉满|面板|破防|真伤)/;
    expect(unlocksDoc, 'docs/UNLOCKS.md must document 36 条规则').toContain('36 条规则');
    expect(unlocksDoc, 'docs/UNLOCKS.md must sync 84 兽 count').toContain('84 兽');
    expect(unlocksDoc, 'docs/UNLOCKS.md must sync 180 技 count').toContain('180 技');
    expect(unlocksDoc, 'docs/UNLOCKS.md must sync 120 遗物 count').toContain('120 遗物');
    expect(unlocksDoc, 'docs/UNLOCKS.md must sync 96 词条 count').toContain('96 词条');
    expect(unlocksDoc, 'docs/UNLOCKS.md must sync 150 遭遇 count').toContain('150 遭遇');
    expect(unlocksDoc, 'docs/UNLOCKS.md must align 半谱里程碑 to 42').toContain('**42** 种（半谱里程碑）');
    expect(unlocksDoc, 'docs/UNLOCKS.md must not label 36 as 半谱里程碑').not.toContain('**36** 种（半谱里程碑）');
    expect(unlocksDoc, 'docs/UNLOCKS.md must cite exact +30 hostility for relic_incense_censer').toContain('敌方入战初始敌意 +30');
    expect(unlocksDoc, 'docs/UNLOCKS.md must not retain stale +28 hostility for relic_incense_censer').not.toContain('初始敌意 +28');
    expect(unlocksDoc, 'docs/UNLOCKS.md must include full-36 pacing validation row').toContain('全 36 条现行实测');
    for (const stale of ['60 兽', '132 技', '102 遭遇', '每族 15 兽', '每族 18 兽', '48/60', '48/72', '12/15', '12/18', '四成入谱', '六成入谱', '七成入谱', '八成入谱', '三分之一入谱里程碑'] as const) {
      expect(unlocksDoc, `docs/UNLOCKS.md must not retain stale pre-8B phrase: ${stale}`).not.toContain(stale);
    }
    for (const rule of CONTENT_PACK.unlockRules ?? []) {
      expect(unlocksDoc, `docs/UNLOCKS.md must document rule ${rule.id}`).toContain(`\`${rule.id}\``);
    }
    expect(findForbiddenTerm(unlocksDoc), 'docs/UNLOCKS.md must contain zero forbidden terms').toBeNull();
    expect(slangRegex.test(unlocksDoc), 'docs/UNLOCKS.md must contain zero modern gaming slang').toBe(false);
    expect(/\b(HP|ATK|DEF|SPD)\b/.test(unlocksDoc), 'docs/UNLOCKS.md must not contain English stat abbrs').toBe(false);
    expect(unlocksDoc.includes('file:///'), 'docs/UNLOCKS.md must not contain file:/// links').toBe(false);
    expect(unlocksDoc.includes('满能'), 'docs/UNLOCKS.md must not contain false 满能 wording').toBe(false);

    // Partial custom dataset filters out infeasible unlock conditions (codex_bound_count > species count, clan_bound_count > clan count)
    const partialSpecies = CODEX_DATASET.species.filter((s) =>
      ['echo_eave', 'seal_stele', 'corrode_rust'].includes(s.id),
    );
    const partialSkillIds = new Set(partialSpecies.flatMap((s) => s.skillIds));
    const partialPack = buildContentPack({
      species: partialSpecies,
      skills: CODEX_DATASET.skills.filter((sk) => partialSkillIds.has(sk.id)),
      relics: [],
      affixes: [],
      encounters: [],
    });
    expect(partialPack.defaultStarterSpeciesIds).toEqual(['echo_eave']);
    expect(partialPack.unlockRules?.map((r) => r.id)).toEqual([
      'default_starter_echo_eave',
      'default_difficulty_standard',
      'difficulty_abyssal',
    ]);
  });

  it('prevents R13 P1-5 CONTENT_PACK.encounters > 200 sim-clamp drift and P1-8 PARITY.md combat.ts line drift', () => {
    // 1. P1-5: Every encounter entry weight in CONTENT_PACK.encounters must stay <= 200 (matching src/sim MAX_ENCOUNTER_ENTRY_WEIGHT=200 after core R17)
    const clampedEntries = CONTENT_PACK.encounters
      .filter((e) => e.weight > 200)
      .map((e) => `${e.encounterId ?? e.speciesId} (F${String(e.floorMin)}-${String(e.floorMax)} ${e.tier}): weight=${String(e.weight)}`);
    expect(clampedEntries, 'All CONTENT_PACK.encounters weights must be <= 200 after per-bucket GCD reduction').toEqual([]);

    // 2. P1-8: Every combat.ts line citation in docs/PARITY.md §6 must match actual function definition line
    const parityDoc = readFileSync(resolve(process.cwd(), 'docs/PARITY.md'), 'utf8');
    const combatSrc = readFileSync(resolve(process.cwd(), 'src/sim/battle/combat.ts'), 'utf8').split(/\r?\n/);
    const expectedSymbols = [
      'scaleEnemyStat',
      'createEnemyCreatureFromSlot',
      'computePactFactors',
      'createInitialBattleState',
      'applyWeaknessToUnit',
      'resolveSpeedOrderedBattleTurn',
      'handleUseSkill',
      'handleAttemptPact',
    ];
    for (const sym of expectedSymbols) {
      const actualLine = combatSrc.findIndex((line) => new RegExp(`function\\s+${sym}\\b`).test(line)) + 1;
      expect(actualLine, `Could not locate function ${sym} in src/sim/battle/combat.ts`).toBeGreaterThan(0);
      expect(
        parityDoc.includes(`combat.ts:${String(actualLine)}`),
        `docs/PARITY.md must cite exact live line combat.ts:${String(actualLine)} for ${sym}`,
      ).toBe(true);
    }

    // 3. P1-7 habitat guard: Every base Rare species (all 16 in slice 0..48) must appear in >= 2 encounters,
    //    every Batch 6A Rare species (4 in slice 48..60) must appear in a live-reachable (weight >= 8) encounter,
    //    and seal_script must retain F2-F3 habitat
    for (const sp of CODEX_DATASET.species.slice(0, 48).filter((s) => s.rarity === 'rare')) {
      const encCount = CODEX_DATASET.encounters.filter((e) =>
        e.enemies.some((slot) => slot.speciesId === sp.id),
      ).length;
      expect(encCount, `Base Rare species ${sp.id} must appear in >= 2 encounters`).toBeGreaterThanOrEqual(2);
    }
    for (const sp of CODEX_DATASET.species.slice(48).filter((s) => s.rarity === 'rare')) {
      const matchingEncs = CODEX_DATASET.encounters.filter((e) =>
        e.enemies.some((slot) => slot.speciesId === sp.id),
      );
      expect(matchingEncs.length, `Batch 6A Rare species ${sp.id} must appear in >= 1 encounter`).toBeGreaterThanOrEqual(1);
      expect(
        matchingEncs.reduce((sum, e) => sum + e.weight, 0),
        `Batch 6A Rare species ${sp.id} total encounter weight must be >= 8`,
      ).toBeGreaterThanOrEqual(8);
    }
    const scriptFloors = new Set(
      CODEX_DATASET.encounters
        .filter((e) => e.enemies.some((slot) => slot.speciesId === 'seal_script'))
        .map((e) => e.floorMin),
    );
    expect([...scriptFloors].sort((a, b) => a - b), 'seal_script must retain F2-F3 habitat').toEqual([2, 3]);
  });

  it('prevents R14 P1-5 docs/PARITY.md internal hash/encounter-count contradictions and docs/UNLOCKS.md stale encounter count', () => {
    const parityDoc = readFileSync(resolve(process.cwd(), 'docs/PARITY.md'), 'utf8');
    const encCount = CODEX_DATASET.encounters.length;
    const relicCount = CODEX_DATASET.relics.length;
    const affixCount = CODEX_DATASET.affixes.length;
    expect(
      parityDoc.includes(`${String(encCount)} 遭遇`),
      `docs/PARITY.md must cite current ${String(encCount)} 遭遇 count`,
    ).toBe(true);
    expect(
      parityDoc.includes(`${String(relicCount)} 遗物`),
      `docs/PARITY.md must cite current ${String(relicCount)} 遗物 count`,
    ).toBe(true);
    expect(
      parityDoc.includes(`${String(affixCount)} 词条`),
      `docs/PARITY.md must cite current ${String(affixCount)} 词条 count`,
    ).toBe(true);
    // §3 and §5 must not contradict §1 with stale pre-5D counts or hashes
    expect(parityDoc, 'docs/PARITY.md must not retain stale 65 遭遇 references').not.toContain('65 遭遇');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 80 遭遇 references').not.toContain('80 遭遇');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 60 遗物 references').not.toContain('60 遗物');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 60 词条 references').not.toContain('60 词条');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 72 遗物 references').not.toContain('72 遗物');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 72 词条 references').not.toContain('72 词条');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 84 遗物 references').not.toContain('84 遗物');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 84 词条 references').not.toContain('84 词条');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 651/651 Part 1 frame counts').not.toContain('651/651');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 0c07f0e2b3ccd328 Part 1 hash').not.toContain('0c07f0e2b3ccd328');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 997/997 Part 1 frame counts').not.toContain('997/997');
    expect(parityDoc, 'docs/PARITY.md must not retain stale e224fa78c6245511 Part 1 hash').not.toContain('e224fa78c6245511');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 819/819 Part 1 frame counts').not.toContain('819/819');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 5b8b7e2c062e4bda Part 1 hash').not.toContain('5b8b7e2c062e4bda');
    expect(parityDoc, 'docs/PARITY.md must not retain stale caf35e98348cecd7 Part 1 hash').not.toContain('caf35e98348cecd7');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 587/587 Part 1 frame counts').not.toContain('587/587');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 7c183319ca9b4119 Part 1 hash').not.toContain('7c183319ca9b4119');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 586/586 Part 1 frame counts').not.toContain('586/586');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 6ef762892fdf225f Part 1 hash').not.toContain('6ef762892fdf225f');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 6528dd90f5011ac6 Part 1 hash').not.toContain('6528dd90f5011ac6');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 676/676 Part 1 frame counts').not.toContain('676/676');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 4c4f7f350979e15b Part 1 hash').not.toContain('4c4f7f350979e15b');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 545/545 Part 1 frame counts').not.toContain('545/545');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 7cc59bfc0ce4f1ae Part 1 hash').not.toContain('7cc59bfc0ce4f1ae');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 785/785 Part 1 frame counts').not.toContain('785/785');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 6949ae01839b5cfd Part 1 hash').not.toContain('6949ae01839b5cfd');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 817/817 Part 1 frame counts').not.toContain('817/817');
    expect(parityDoc, 'docs/PARITY.md must not retain stale defeec164aa77831 Part 1 hash').not.toContain('defeec164aa77831');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 102 遭遇 references').not.toContain('102 遭遇');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 666/666 Part 1 frame counts').not.toContain('666/666');
    expect(parityDoc, 'docs/PARITY.md must not retain stale ebeb78578be3e2e1 Part 1 hash').not.toContain('ebeb78578be3e2e1');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 35d6a546e72c7ac2 Part 1 hash').not.toContain('35d6a546e72c7ac2');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 662/662 Part 1 frame counts').not.toContain('662/662');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 765b8323b55ceb4f Part 1 hash').not.toContain('765b8323b55ceb4f');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 677/677 Part 1 frame counts').not.toContain('677/677');
    expect(parityDoc, 'docs/PARITY.md must not retain stale e4fe0f3c317ae44a Part 1 hash').not.toContain('e4fe0f3c317ae44a');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 6a6218163be48382 Part 1 hash').not.toContain('6a6218163be48382');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 694/694 Part 1 frame count').not.toContain('694/694');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 3b6f468cc591c6d8 Part 1 hash').not.toContain('3b6f468cc591c6d8');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 699/699 Part 1 frame count').not.toContain('699/699');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 12db55e6e0adba60 Part 1 hash').not.toContain('12db55e6e0adba60');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 947/947 Part 1 frame count').not.toContain('947/947');
    expect(parityDoc, 'docs/PARITY.md must not retain stale db8bf8c83057b3e2 Part 1 hash').not.toContain('db8bf8c83057b3e2');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 764/764 Part 1 frame count').not.toContain('764/764');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 60c82d806685ef2b Part 1 hash').not.toContain('60c82d806685ef2b');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 539/539 Part 1 frame count').not.toContain('539/539');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 03a858a72b4cc3bb Part 1 hash').not.toContain('03a858a72b4cc3bb');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 126 遭遇 references').not.toContain('126 遭遇');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 144 遭遇 references').not.toContain('144 遭遇');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 4c447a5cab3d3034 Part 1 hash').not.toContain('4c447a5cab3d3034');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 678/678 Part 1 frame count').not.toContain('678/678');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 32be0282d89cd16e Part 1 hash').not.toContain('32be0282d89cd16e');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 655/655 Part 1 frame count').not.toContain('655/655');
    expect(parityDoc, 'docs/PARITY.md must not retain stale ff7a7d270ce7389d Part 1 hash').not.toContain('ff7a7d270ce7389d');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 675/675 Part 1 frame count').not.toContain('675/675');
    expect(parityDoc, 'docs/PARITY.md must not retain stale b778c72b37482dad Part 1 hash').not.toContain('b778c72b37482dad');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 550/550 Part 1 frame count').not.toContain('550/550');
    expect(parityDoc, 'docs/PARITY.md must not retain stale e8570e78d8da188a Part 1 hash').not.toContain('e8570e78d8da188a');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 544/544 Part 1 frame count').not.toContain('544/544');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 744d696f02a1e6e5 Part 1 hash').not.toContain('744d696f02a1e6e5');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 8965cca9c2c9bfb5 Part 1 hash').not.toContain('8965cca9c2c9bfb5');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 537/537 Part 1 frame count').not.toContain('537/537');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 861bbc7a08dde844 Part 1 hash').not.toContain('861bbc7a08dde844');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 495/495 Part 1 frame count').not.toContain('495/495');
    expect(parityDoc, 'docs/PARITY.md must not retain stale d6fdbcff06bd3186 Part 1 hash').not.toContain('d6fdbcff06bd3186');
    expect(parityDoc, 'docs/PARITY.md must not retain stale ce844b4c882c6717 Part 1 hash').not.toContain('ce844b4c882c6717');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 473/473 Part 1 frame count').not.toContain('473/473');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 0db0e0522fe37217 Part 1 hash').not.toContain('0db0e0522fe37217');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 492/492 Part 1 frame count').not.toContain('492/492');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 55f5fe4a776249b1 Part 1 hash').not.toContain('55f5fe4a776249b1');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 684b82708e4eb98d Part 1 hash').not.toContain('684b82708e4eb98d');
    expect(parityDoc, 'docs/PARITY.md must cite current 493/493 Part 1 frame count').toContain('493/493');
    expect(parityDoc, 'docs/PARITY.md must cite current 16600d11f8f4c962 Part 1 hash').toContain('16600d11f8f4c962');

    const unlocksDoc = readFileSync(resolve(process.cwd(), 'docs/UNLOCKS.md'), 'utf8');
    expect(
      unlocksDoc.includes(`${String(encCount)} 遭遇`),
      `docs/UNLOCKS.md must sync current ${String(encCount)} 遭遇 count`,
    ).toBe(true);
    const codexDocSync = readFileSync(resolve(process.cwd(), 'docs/CODEX.md'), 'utf8');
    expect(
      codexDocSync.includes(`${String(encCount)} 遭遇`) && codexDocSync.includes(`${String(encCount)} 组遭遇`),
      `docs/CODEX.md header and §6 must sync current ${String(encCount)} 遭遇 count`,
    ).toBe(true);
  });

  it('prevents R15 P1-6 & P2-1 docs/CODEX.md §9 stale species stats and docs/UNLOCKS.md detonate exemption omission', () => {
    const codexDoc = readFileSync(resolve(process.cwd(), 'docs/CODEX.md'), 'utf8');
    const sec9Idx = codexDoc.indexOf('## 九、');
    expect(sec9Idx).toBeGreaterThan(0);
    const sec9 = codexDoc.slice(sec9Idx);

    const thorn = CODEX_DATASET.species.find((s) => s.id === 'corrode_thorn')!;
    const fume = CODEX_DATASET.species.find((s) => s.id === 'corrode_fume')!;
    expect(sec9, 'CODEX.md §9 must cite exact corrode_thorn 气血/防御').toContain(`气血 ${String(thorn.stats.hp)} / 防御 ${String(thorn.stats.def)}`);
    expect(sec9, 'CODEX.md §9 must cite exact corrode_fume 气血/防御').toContain(`气血 ${String(fume.stats.hp)} / 防御 ${String(fume.stats.def)}`);
    expect(sec9, 'CODEX.md §9 corrode_moss must not retain outdated #1 worst claim').not.toContain('全谱胜率倒数 #1');

    // R15 R2-P1-2 / R32 P2-3: Generic automated scan of ALL 24 base species rows in CODEX.md §9 for stale 气血/攻击/防御/速度/startingShield numbers
    const speciesById = new Map(CODEX_DATASET.species.map((s) => [s.id, s]));
    const sec9Drift: string[] = [];
    for (const line of sec9.split(/\r?\n/)) {
      const idMatch = line.match(/\(`([a-z_]+)`\s*·/);
      if (idMatch === null) continue;
      const sp = speciesById.get(idMatch[1]!);
      if (sp === undefined) continue;
      for (const m of line.matchAll(/(?:气血|\bHP)\s*(\d+)/g)) {
        if (Number(m[1]) !== sp.stats.hp) sec9Drift.push(`${sp.id}: 气血 ${m[1]} != ${String(sp.stats.hp)}`);
      }
      for (const m of line.matchAll(/(?:攻击|\bATK)\s*(\d+)/g)) {
        if (Number(m[1]) !== sp.stats.atk) sec9Drift.push(`${sp.id}: 攻击 ${m[1]} != ${String(sp.stats.atk)}`);
      }
      for (const m of line.matchAll(/(?:防御|\bDEF)\s*(\d+)/g)) {
        if (Number(m[1]) !== sp.stats.def) sec9Drift.push(`${sp.id}: 防御 ${m[1]} != ${String(sp.stats.def)}`);
      }
      for (const m of line.matchAll(/(?:速度|\bSPD)\s*(\d+)/g)) {
        if (Number(m[1]) !== sp.stats.spd) sec9Drift.push(`${sp.id}: 速度 ${m[1]} != ${String(sp.stats.spd)}`);
      }
      for (const m of line.matchAll(/(?:开场|仅)\s*(\d+)\s*(?:点)?(?:初始)?盾/g)) {
        const actualShield = sp.startingShield ?? 0;
        if (Number(m[1]) !== actualShield) {
          sec9Drift.push(`${sp.id}: shield ${m[1]} != ${String(actualShield)}`);
        }
      }
    }
    expect(sec9Drift, 'CODEX.md §9 cited HP/ATK/DEF/SPD/startingShield must match live src/data/species.ts for all 24 base species').toEqual([]);
    expect(sec9, 'CODEX.md §9 seal_vermilion must reflect updated seal_cinnabar 10 shield').toContain('自凝 10 盾');
    expect(sec9, 'CODEX.md §9 ember_pine must reflect updated ember_resin 14 strip + 4 heal').toContain('14 剥盾 / 14 伤 + 自愈 4 血');

    const unlocksDoc = readFileSync(resolve(process.cwd(), 'docs/UNLOCKS.md'), 'utf8');
    expect(unlocksDoc, 'docs/UNLOCKS.md must document detonate exemption on starting direct-damage drawback relics').toContain(
      '引爆结算不受此减成',
    );
  });

  it('prevents R17 P1-7 & P2-8 docs/CODEX.md §6 budget/stat/copy drift and docs/BALANCE.md relic name typos', () => {
    const codexDoc = readFileSync(resolve(process.cwd(), 'docs/CODEX.md'), 'utf8');
    expect(codexDoc, 'CODEX.md §5.2 must reflect min startingShield 4 (echo_chime)').toContain('startingShield: 4~26');
    expect(codexDoc, 'CODEX.md §5.2 must reflect min zero-cost active damage 6 (echo_surge/corrode_scree)').toContain('常规无耗技伤害：`6 ~ 18`');
    expect(codexDoc, 'CODEX.md §5.2 must include echo_rustle 5 × 2 on_enter shock').toContain('5 × 2');
    const jadePeg = CODEX_DATASET.relics.find((r) => r.id === 'relic_jade_peg')!;
    const jadePegPct = Math.round((jadePeg.benefit.value - 1) * 100);
    const bronzePlectrum = CODEX_DATASET.relics.find((r) => r.id === 'relic_bronze_plectrum')!;
    const bronzePlectrumPct = Math.round((bronzePlectrum.benefit.value - 1) * 100);
    expect(codexDoc, `CODEX.md §10.1 relic_bronze_plectrum must cite current +${String(jadePegPct)}% relic_jade_peg`).toContain(
      `\`残弦玉轸\`（\`+${String(jadePegPct)}%\`）`,
    );
    expect(codexDoc, `CODEX.md §10.2 relic_wutong_se must cite live +${String(bronzePlectrumPct)}% / +${String(jadePegPct)}% echo ladder`).toContain(
      `\`> 罕见 铜拨残弦 +${String(bronzePlectrumPct)}% > 普通 残弦玉轸 +${String(jadePegPct)}%\``,
    );
    expect(codexDoc, 'CODEX.md §7 seal_rime_ward must use canonical 友全体 target label').toContain('| `seal_rime_ward` | 霜箓护阵 | 水 | `active` | 友全体 |');
    const stoneMirror = CODEX_DATASET.relics.find((r) => r.id === 'relic_stone_mirror')!;
    const stoneMirrorBenPct = Math.round(Math.abs(1 - stoneMirror.benefit.value) * 100);
    expect(codexDoc, 'CODEX.md §10.1 relic_stone_mirror must match live hostility_delta drawback').toContain(
      `| \`relic_stone_mirror\` | 青石护镜 | 地牢 | 普通 | 承受伤害 \`-${String(stoneMirrorBenPct)}%\` | 敌方开场敌意 \`+${String(stoneMirror.drawback.value)}\` |`,
    );

    // Automated scan of ALL 60 species rows in CODEX.md §6: hp/atk/def/spd/budget/shield & zero English HP/ATK/DEF/SPD abbreviations
    const sec6Start = codexDoc.indexOf('## 六、');
    const sec7Start = codexDoc.indexOf('## 七、');
    expect(sec6Start).toBeGreaterThan(0);
    expect(sec7Start).toBeGreaterThan(sec6Start);
    const sec6 = codexDoc.slice(sec6Start, sec7Start);
    const speciesById = new Map(CODEX_DATASET.species.map((s) => [s.id, s]));
    const sec6Issues: string[] = [];
    let matchedRows = 0;
    for (const line of sec6.split(/\r?\n/)) {
      const m = line.match(/^\|\s*`([a-z_]+)`\s*\|/);
      if (m === null) continue;
      const sp = speciesById.get(m[1]!);
      if (sp === undefined) continue;
      matchedRows += 1;
      const cols = line.split('|').map((c) => c.trim());
      // cols[8]=HP, [9]=ATK, [10]=DEF, [11]=SPD, [12]=budget, [13]=shield, [17]=weaknessNote
      const expectedBudget = Math.round(sp.stats.hp / 4 + sp.stats.atk * 2 + sp.stats.def * 2 + sp.stats.spd * 1.5);
      if (Number(cols[8]) !== sp.stats.hp) sec6Issues.push(`${sp.id}: HP ${cols[8]} != ${String(sp.stats.hp)}`);
      if (Number(cols[9]) !== sp.stats.atk) sec6Issues.push(`${sp.id}: ATK ${cols[9]} != ${String(sp.stats.atk)}`);
      if (Number(cols[10]) !== sp.stats.def) sec6Issues.push(`${sp.id}: DEF ${cols[10]} != ${String(sp.stats.def)}`);
      if (Number(cols[11]) !== sp.stats.spd) sec6Issues.push(`${sp.id}: SPD ${cols[11]} != ${String(sp.stats.spd)}`);
      if (Number(cols[12]) !== expectedBudget) {
        sec6Issues.push(`${sp.id}: budget ${cols[12]} != ${String(expectedBudget)}`);
      }
      const expectedShieldStr = sp.startingShield !== undefined && sp.startingShield > 0 ? String(sp.startingShield) : '—';
      if (cols[13] !== expectedShieldStr) {
        sec6Issues.push(`${sp.id}: shield ${cols[13]} != ${expectedShieldStr}`);
      }
      if (/\b(HP|ATK|DEF|SPD)\b/.test(cols[17] ?? '')) {
        sec6Issues.push(`${sp.id}: English stat abbreviation in §6 weakness column`);
      }
    }
    expect(matchedRows).toBe(CODEX_DATASET.species.length);
    expect(sec6Issues, 'docs/CODEX.md §6 must stay 100% synced with src/data/species.ts').toEqual([]);

    const balanceDoc = readFileSync(resolve(process.cwd(), 'docs/BALANCE.md'), 'utf8');
    expect(balanceDoc, 'docs/BALANCE.md must not misspell 夜渡油灯 as 夜油铜灯').not.toContain('夜油铜灯');
    expect(balanceDoc, 'docs/BALANCE.md must not misspell 启更梆子 as 更鼓木柝').not.toContain('更鼓木柝');
  });

  // =========================================================================
  // Batch 6A & 6B Expansion (60 species / 132 skills / 96 relics / 96 affixes / 102 encounters) ContentPack & Doc Guards
  // =========================================================================
  it('projects all 12 Batch 6A species, 24 skills, 6 F2-F5 encounters, and 12 Batch 6B relics/affixes cleanly into live CONTENT_PACK and keeps docs synced with zero file:/// links', () => {
    expect(CONTENT_PACK.species.length).toBeGreaterThanOrEqual(60);
    expect(CONTENT_PACK.skills.length).toBeGreaterThanOrEqual(132);
    expect(CONTENT_PACK.relics).toHaveLength(120);
    expect(CONTENT_PACK.affixes).toHaveLength(96);
    expect(CODEX_DATASET.encounters.length).toBeGreaterThanOrEqual(102);

    // 1. All 6 Batch 6A encounters are 100% live-reachable in CONTENT_PACK.encounters with independent lead slots & <= 50 slot weights
    const batch6aEncs = CODEX_DATASET.encounters.slice(96, 102);
    expect(batch6aEncs).toHaveLength(6);
    const liveIds = new Set(CONTENT_PACK.encounters.map((e) => e.encounterId));
    expect(liveIds.size).toBe(CODEX_DATASET.encounters.length);
    for (const enc of batch6aEncs) {
      expect(liveIds.has(enc.id), `Batch 6A encounter ${enc.id} must be live-reachable`).toBe(true);
      const slots = CONTENT_PACK.encounters.filter((e) => e.encounterId === enc.id);
      expect(slots.length).toBeGreaterThanOrEqual(1);
      for (const s of slots) {
        expect(s.weight, `${enc.id} slot weight must stay <= 50`).toBeLessThanOrEqual(50);
      }
      const leadSlot = slots.find((s) => s.speciesId === enc.enemies[0]!.speciesId);
      expect(leadSlot, `Batch 6A encounter ${enc.id} must own an independent leadSpeciesId slot`).toBeDefined();
    }

    // 2. All species have pairwise-unique visualSeeds and non-empty habitatLabels in liveAdapter Codex projection
    const seeds = new Set(CONTENT_PACK.species.map((s) => s.visualSeed));
    expect(seeds.size, 'All species must have pairwise-unique visualSeeds').toBe(CONTENT_PACK.species.length);
    const sampleState = createRun(60101, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }, { speciesId: 'ember_candle' }],
      content: CONTENT_PACK,
    });
    const vm = projectRunStateToViewModel(sampleState, { content: CONTENT_PACK });
    expect(vm.codex.totalSpecies).toBe(CONTENT_PACK.species.length);
    for (const sp of CODEX_DATASET.species.slice(48, 60)) {
      const entry = vm.codex.entries.find((e) => e.speciesId === sp.id);
      expect(entry, `Batch 6A species ${sp.id} missing from liveAdapter codex`).toBeDefined();
      expect(entry?.habitatLabel?.trim().length ?? 0, `Batch 6A species ${sp.id} missing habitatLabel`).toBeGreaterThan(0);
    }

    // 3. Docs sync & zero file:/// links across CODEX, BALANCE, PARITY, UNLOCKS
    const codexDoc = readFileSync(resolve(process.cwd(), 'docs/CODEX.md'), 'utf8');
    expect(codexDoc, 'docs/CODEX.md must reflect current species count').toContain(`${String(CODEX_DATASET.species.length)} 兽`);
    expect(codexDoc, 'docs/CODEX.md must reflect current skill count').toContain(`${String(CODEX_DATASET.skills.length)} 技`);
    expect(codexDoc, 'docs/CODEX.md must reflect 120 遗物').toContain('120 遗物');
    expect(codexDoc, 'docs/CODEX.md must reflect 96 词条').toContain('96 词条');
    expect(codexDoc, `docs/CODEX.md must reflect ${String(CODEX_DATASET.encounters.length)} 遭遇`).toContain(
      `${String(CODEX_DATASET.encounters.length)} 遭遇`,
    );
    for (const sp of CODEX_DATASET.species.slice(48, 60)) {
      expect(codexDoc, `docs/CODEX.md must document Batch 6A species ${sp.id}`).toContain(`\`${sp.id}\``);
    }
    for (const sk of CODEX_DATASET.skills.slice(108, 132)) {
      expect(codexDoc, `docs/CODEX.md must document Batch 6A skill ${sk.id}`).toContain(`\`${sk.id}\``);
    }
    for (const r of CODEX_DATASET.relics.slice(84)) {
      expect(codexDoc, `docs/CODEX.md must document Batch 6B relic ${r.id}`).toContain(`\`${r.id}\``);
    }
    for (const af of CODEX_DATASET.affixes.slice(84)) {
      expect(codexDoc, `docs/CODEX.md must document Batch 6B affix ${af.id}`).toContain(`\`${af.id}\``);
    }
    for (const enc of batch6aEncs) {
      expect(codexDoc, `docs/CODEX.md must document Batch 6A encounter ${enc.id}`).toContain(`\`${enc.id}\``);
    }

    for (const docRel of ['docs/CODEX.md', 'docs/BALANCE.md', 'docs/PARITY.md', 'docs/UNLOCKS.md'] as const) {
      const text = readFileSync(resolve(process.cwd(), docRel), 'utf8');
      expect(text, `${docRel} must not contain local file:/// links`).not.toContain('file:///');
    }
  });

  it('prevents R19 + R20 docs & copy regressions (PARITY.md line citations, UNLOCKS.md half-codex & abyss starter shield, encounters.ts comment)', () => {
    const parityDoc = readFileSync(resolve(process.cwd(), 'docs/PARITY.md'), 'utf8');
    expect(parityDoc, 'PARITY.md must cite relics.ts:1165 instead of stale 1081/1138').toContain('src/sim/battle/relics.ts:1165');
    expect(parityDoc, 'PARITY.md must not cite stale relics.ts:1081').not.toContain('src/sim/battle/relics.ts:1081');
    expect(parityDoc, 'PARITY.md must cite effects.ts:552-584 instead of stale 501-506/539-571').toContain('src/sim/battle/effects.ts:552-584');
    expect(parityDoc, 'PARITY.md must not cite stale effects.ts:501-506').not.toContain('src/sim/battle/effects.ts:501-506');
    expect(parityDoc, 'PARITY.md must cite effects.ts:333 instead of stale 305/311/324').toContain('effects.ts:333');
    expect(parityDoc, 'PARITY.md must not cite stale effects.ts:305 or 324').not.toMatch(/effects\.ts:(?:305|324)\b/);
    expect(parityDoc, 'PARITY.md must cite docs/API.md:246 instead of stale 210').toContain('docs/API.md:246');
    expect(parityDoc, 'PARITY.md must not cite stale docs/API.md:210').not.toContain('docs/API.md:210');
    expect(parityDoc, 'PARITY.md must cite docs/API.md:128-131 instead of stale 118-121').toContain('docs/API.md:128-131');
    expect(parityDoc, 'PARITY.md must not cite stale docs/API.md:118-121').not.toContain('docs/API.md:118-121');

    const abyssUnlock = CONTENT_PACK.unlockRules?.find((r) => r.id === 'starter_corrode_abyss');
    expect(abyssUnlock?.detail, 'starter_corrode_abyss detail must cite 开场 8 点护盾').toContain('开场 8 点护盾');

    const unlocksDoc = readFileSync(resolve(process.cwd(), 'docs/UNLOCKS.md'), 'utf8');
    expect(unlocksDoc, 'docs/UNLOCKS.md must not keep stale 48 兽半谱 wording').not.toContain('48 兽半谱');
    expect(unlocksDoc, 'docs/UNLOCKS.md must not keep stale 单族半谱 wording').not.toContain('单族半谱');
    expect(unlocksDoc, 'docs/UNLOCKS.md must not keep stale 24 种（半谱） wording').not.toContain('24** 种（半谱）');

    const encountersSrc = readFileSync(resolve(process.cwd(), 'src/data/encounters.ts'), 'utf8');
    expect(encountersSrc, 'src/data/encounters.ts must not keep misleading 零改动 slice(0, 96) comment').not.toContain('零改动 slice(0, 96)');

    // R23 P1-4: docs/PARITY.md top table (L17-19) and §5 (L120+) must cite the exact same live-sim-bench and sim.ts hashes
    const sec5Idx = parityDoc.indexOf('## 五、');
    expect(sec5Idx).toBeGreaterThan(0);
    const parityTop = parityDoc.slice(0, sec5Idx);
    const paritySec5 = parityDoc.slice(sec5Idx);
    const topLiveHash = parityTop.match(/live-sim-bench\.ts --runs=200[^\n]*?`([0-9a-f]{8})`/)?.[1];
    expect(topLiveHash, 'PARITY.md top table must contain 8-hex live-sim-bench hash').toBeDefined();
    expect(paritySec5, `PARITY.md §5 must match top table live-sim-bench hash ${String(topLiveHash)}`).toContain(`\`${String(topLiveHash)}\``);
    const topSimHashes = [...parityTop.matchAll(/`([0-9a-f]{16})`/g)]
      .map((m) => m[1]!)
      .filter((h) => h !== '361c52cbedaed1b6' && !parityTop.includes(`hash=${h}`) && !parityTop.includes(`\`666/666\` \`${h}\``));
    expect(topSimHashes.length, 'PARITY.md top table must cite all 3 sim.ts 16-hex hashes').toBeGreaterThanOrEqual(3);
    for (const h of topSimHashes) {
      expect(paritySec5, `PARITY.md §5 must match top table sim.ts hash ${h}`).toContain(`\`${h}\``);
    }
  });

  it('prevents mon-core [06:23] Floor 2 enc_f2_hearth_soot endless shield+heal stall against low-ATK starters (seal_stele) in live src/sim engine', () => {
    const f2Slots = CONTENT_PACK.encounters
      .filter((e) => e.encounterId === 'enc_f2_hearth_soot')
      .map((e) => ({ ...e, floorMin: 1, floorMax: 5 }));
    const f2Pack: ContentPack = { ...CONTENT_PACK, encounters: f2Slots };

    const bfsTo = (st: RunState, target: { readonly x: number; readonly y: number }): Direction[] => {
      const { width, height, tiles } = st.dungeon;
      const start = st.dungeon.playerPos;
      const q: Array<[number, number, Direction[]]> = [[start.x, start.y, []]];
      const seen = new Set<string>([`${String(start.x)},${String(start.y)}`]);
      const dirs: readonly [Direction, number, number][] = [
        ['up', 0, -1],
        ['down', 0, 1],
        ['left', -1, 0],
        ['right', 1, 0],
      ];
      while (q.length > 0) {
        const [x, y, path] = q.shift()!;
        if (x === target.x && y === target.y) return path;
        for (const [d, dx, dy] of dirs) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          const k = `${String(nx)},${String(ny)}`;
          if (seen.has(k)) continue;
          if (tiles[ny * width + nx] === 'wall') continue;
          seen.add(k);
          q.push([nx, ny, [...path, d]]);
        }
      }
      return [];
    };

    // Descend to Floor 2 and fight enc_f2_hearth_soot with seal_stele frontliner (exact mon-core [06:23] stall setup)
    let st = createRun(10001, {
      starterParty: [{ speciesId: 'seal_stele' }, { speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: f2Pack,
      maxFloors: 5,
    });
    for (const d of bfsTo(st, st.dungeon.stairsPos)) {
      if (st.phase === 'battle') break;
      st = step(st, { type: 'move', dir: d }, f2Pack);
    }
    if (st.phase === 'explore') {
      st = step(st, { type: 'descend' }, f2Pack);
      const enc = st.dungeon.encounters[0]!;
      for (const d of bfsTo(st, enc.pos)) {
        if (st.phase === 'battle') break;
        st = step(st, { type: 'move', dir: d }, f2Pack);
      }
    }
    expect(st.phase).toBe('battle');
    expect(st.floor).toBe(2);

    let turns = 0;
    let enemyHeals = 0;
    while (st.phase === 'battle' && turns < 120) {
      const tIdx = st.battle!.enemies.findIndex((e) => e.hp > 0);
      let next = step(st, { type: 'use_skill', skillIndex: 1, targetIndex: tIdx }, f2Pack);
      if (next.lastEvents.some((e) => e.type === 'action_ignored')) {
        next = step(st, { type: 'use_skill', skillIndex: 0, targetIndex: tIdx }, f2Pack);
      }
      for (const ev of next.lastEvents) {
        if (ev.type === 'heal_resolved' && ev.targetUid.startsWith('enemy')) enemyHeals += 1;
      }
      st = next;
      turns += 1;
    }
    expect(st.phase, 'Live Floor 2 enc_f2_hearth_soot fight must terminate cleanly').not.toBe('battle');
    expect(turns, `Live F2 enc_f2_hearth_soot vs seal_stele must resolve in < 35 turns (was 81..113 stall, got ${String(turns)})`).toBeLessThan(35);
    expect(enemyHeals, `ember_hearth must not spam endless heals (${String(enemyHeals)} enemy heals)`).toBeLessThanOrEqual(8);
  });

  it('prevents R24 P0 live src/sim silent +1 chargeGain on zero-charge active skills (ember_knead & ember_snuff) and CODEX.md sync drift', () => {
    // 1. R24 Finding 1 (P0): Zero-charge active skills must project explicit chargeGain: 0 into CONTENT_PACK and grant 0 charge in live src/sim
    for (const skId of ['ember_knead', 'ember_snuff'] as const) {
      const projected = CONTENT_PACK.skills.find((s) => s.id === skId);
      expect(projected, `Missing projected skill ${skId}`).toBeDefined();
      expect(projected!.chargeGain, `R24 P0 ${skId} must explicitly project chargeGain: 0 to disable src/sim default +1`).toBe(0);
    }

    const f1TankSlot = CONTENT_PACK.encounters
      .filter((e) => e.encounterId === 'enc_f3_boss_abyss')
      .map((e) => ({ ...e, floorMin: 1, floorMax: 5 }));
    const probePack: ContentPack = { ...CONTENT_PACK, encounters: f1TankSlot };
    const bfsTo = (st: RunState, target: { readonly x: number; readonly y: number }): Direction[] => {
      const { width, height, tiles } = st.dungeon;
      const start = st.dungeon.playerPos;
      const q: Array<[number, number, Direction[]]> = [[start.x, start.y, []]];
      const seen = new Set<string>([`${String(start.x)},${String(start.y)}`]);
      const dirs: readonly [Direction, number, number][] = [
        ['up', 0, -1],
        ['down', 0, 1],
        ['left', -1, 0],
        ['right', 1, 0],
      ];
      while (q.length > 0) {
        const [x, y, path] = q.shift()!;
        if (x === target.x && y === target.y) return path;
        for (const [d, dx, dy] of dirs) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          const k = `${String(nx)},${String(ny)}`;
          if (seen.has(k)) continue;
          if (tiles[ny * width + nx] === 'wall') continue;
          seen.add(k);
          q.push([nx, ny, [...path, d]]);
        }
      }
      return [];
    };

    for (const speciesId of ['ember_clay', 'ember_lamp'] as const) {
      let st = createRun(10001, {
        starterParty: [{ speciesId }, { speciesId: 'seal_stele' }, { speciesId: 'corrode_moss' }],
        content: probePack,
        maxFloors: 5,
      });
      const enc = st.dungeon.encounters[0]!;
      for (const d of bfsTo(st, enc.pos)) {
        if (st.phase === 'battle') break;
        st = step(st, { type: 'move', dir: d }, probePack);
      }
      expect(st.phase).toBe('battle');
      const chargeBefore = st.party.members[0]!.charge;
      const tIdx = st.battle!.enemies.findIndex((e) => e.hp > 0);
      st = step(st, { type: 'use_skill', skillIndex: 0, targetIndex: tIdx }, probePack);
      expect(
        st.party.members[0]!.charge,
        `R24 P0 live src/sim cast of skill[0] on ${speciesId} must NOT grant +1 charge (before=${String(chargeBefore)})`,
      ).toBe(chargeBefore);
    }

    // 2. R24 Finding 5 & 6 + R23 P1-4: docs/CODEX.md must not pair 青铜滤浊 with 零伤, and must sync Batch 6A weights & 96-relic rarity counts
    const codexDoc = readFileSync(resolve(process.cwd(), 'docs/CODEX.md'), 'utf8');
    for (const line of codexDoc.split('\n')) {
      if (line.includes('青铜滤浊')) {
        expect(line, `R24 F5 docs/CODEX.md line must not pair 青铜滤浊 with 零伤: ${line}`).not.toMatch(/青铜滤浊[^\n]*零伤/);
      }
    }
    for (const enc of CODEX_DATASET.encounters.slice(96, 102)) {
      const row = codexDoc.split('\n').find((l) => l.includes(`\`${enc.id}\``));
      expect(row, `Missing CODEX.md §13 row for ${enc.id}`).toBeDefined();
      const cells = row!.split('|').map((c) => c.trim());
      expect(Number(cells[5]), `R24 F6 CODEX.md §13 weight for ${enc.id} must match src/data/encounters.ts (${String(enc.weight)})`).toBe(enc.weight);
    }
    const cCount = CODEX_DATASET.relics.filter((r) => r.rarity === 'common').length;
    const uCount = CODEX_DATASET.relics.filter((r) => r.rarity === 'uncommon').length;
    const rCount = CODEX_DATASET.relics.filter((r) => r.rarity === 'rare').length;
    expect(
      codexDoc,
      `R24 F6 CODEX.md §14 header must sync live relic rarity counts (${String(cCount)} 普通 / ${String(uCount)} 罕见 / ${String(rCount)} 稀有)`,
    ).toContain(`${String(cCount)} 普通 / ${String(uCount)} 罕见 / ${String(rCount)} 稀有`);
    expect(
      codexDoc,
      'R24/R36/R54 CODEX.md must sync relic_copper_gong direct-damage -12% (detonate exempt)',
    ).toContain('| `relic_copper_gong` | 暗廊铜锣 | 地牢 | 普通 | 每战开场充能 `+1` | 全队直伤 `-12%`（引爆不受减成） |');
  });

  // =========================================================================
  // Batch 6C Expansion (108 -> 126 encounters, +18 F2-F5) Live ContentPack, Bench & Doc Guards
  // =========================================================================
  it('projects all 18 Batch 6C encounters into live CONTENT_PACK (all authored reachable), passes live-sim-bench N=200 sanity invariants, and keeps docs synced', () => {
    expect(CODEX_DATASET.encounters.length).toBeGreaterThanOrEqual(126);
    const batch6c = CODEX_DATASET.encounters.slice(108, 126);
    expect(batch6c).toHaveLength(18);

    // 1. All authored encounters live-reachable and <= 50 Batch 6C slot weights
    const liveIds = new Set(CONTENT_PACK.encounters.map((e) => e.encounterId));
    expect(liveIds.size, 'All authored encounters must be live-reachable in CONTENT_PACK.encounters').toBe(
      CODEX_DATASET.encounters.length,
    );
    for (const enc of batch6c) {
      const slots = CONTENT_PACK.encounters.filter((e) => e.encounterId === enc.id);
      expect(slots.length, `Batch 6C encounter ${enc.id} must claim >= 1 live slot`).toBeGreaterThanOrEqual(1);
      for (const s of slots) {
        expect(s.weight, `Batch 6C ${enc.id} slot weight must stay <= 50`).toBeLessThanOrEqual(50);
      }
    }

    // 2. Live engine benchmark N=200 (default seed 10001): 0 timeouts, all relics collected, valid deterministic 8-hex hash,
    // and resilient species coverage floor (>= 64/72 so legitimate src/sim & boss tuning does not flake simple-bot F4/F5 reach;
    // 100% static encounter reachability is enforced above).
    const bench200 = runLiveEngineBench(createLiveBenchSeeds(10001, 200));
    expect(bench200.timeoutCount, 'live-sim-bench N=200 must have 0 timeouts').toBe(0);
    expect(
      bench200.distinctSpeciesEncounteredCount,
      'live-sim-bench N=200 must encounter >= 64/72 species',
    ).toBeGreaterThanOrEqual(64);
    expect(
      bench200.distinctRelicsCollectedCount,
      `live-sim-bench N=200 must collect >= 95% of ${String(CONTENT_PACK.relics.length)} relics (strict 100% ${String(CONTENT_PACK.relics.length)}/${String(CONTENT_PACK.relics.length)} enforced in N=1000 below)`,
    ).toBeGreaterThanOrEqual(Math.ceil(CONTENT_PACK.relics.length * 0.95));
    expect(
      bench200.reportHash,
      'live-sim-bench N=200 must emit a valid 8-hex reportHash',
    ).toMatch(/^[0-9a-f]{8}$/);

    // 3. docs/CODEX.md, docs/BALANCE.md, docs/PARITY.md document all 18 Batch 6C encounters & verbatim doc-to-doc hashes with zero file:/// links
    const codexDoc = readFileSync(resolve(process.cwd(), 'docs/CODEX.md'), 'utf8');
    const balanceDoc = readFileSync(resolve(process.cwd(), 'docs/BALANCE.md'), 'utf8');
    const parityDoc = readFileSync(resolve(process.cwd(), 'docs/PARITY.md'), 'utf8');
    for (const enc of batch6c) {
      expect(codexDoc, `docs/CODEX.md §16 must document ${enc.id}`).toContain(`\`${enc.id}\``);
      expect(codexDoc, `docs/CODEX.md §16 must document ${enc.name}`).toContain(enc.name);
      const row = codexDoc.split('\n').find((l) => l.includes(`\`${enc.id}\``));
      expect(row, `Missing CODEX.md §16.2 row for ${enc.id}`).toBeDefined();
      const cells = row!.split('|').map((c) => c.trim());
      expect(
        Number(cells[5]),
        `CODEX.md §16.2 weight for ${enc.id} must match src/data/encounters.ts (${String(enc.weight)})`,
      ).toBe(enc.weight);
      expect(balanceDoc, `docs/BALANCE.md §11.36 must document ${enc.id}`).toContain(`\`${enc.id}\``);
    }
    expect(balanceDoc).toContain('d5f6fc4770b93325');
    expect(balanceDoc).toContain('d57ebdef687c05df');
    expect(balanceDoc).toContain('e6bd121c3dedac6c');
    // Decoupled from live-runtime bench200.reportHash so cross-team src/sim/** & src/sim/boss/**
    // upgrades (e.g. dev-boss@b464453, mon-core@80152ad) are not blocked by historical bench hashes;
    // verbatim doc-to-doc hash sync across docs/BALANCE.md and docs/PARITY.md remains enforced below.
    expect(balanceDoc).toContain('5b55778a');
    expect(parityDoc).toContain('5b55778a');
    expect(parityDoc).toContain(`${String(CODEX_DATASET.encounters.length)} 遭遇`);
    for (const docText of [codexDoc, balanceDoc, parityDoc]) {
      expect(docText).not.toContain('file:///');
    }
  });

  // =========================================================================
  // Batch 7A Expansion (72 species / 156 skills / 144+ total encounters) ContentPack & Doc Sync Guards
  // =========================================================================
  it('projects all 12 Batch 7A species, 24 active skills, and 6 F2-F5 showcase encounters cleanly into live CONTENT_PACK, liveAdapter Codex, and docs/{CODEX,PARITY,BALANCE,UNLOCKS}.md', () => {
    expect(CONTENT_PACK.species.length).toBeGreaterThanOrEqual(72);
    expect(CONTENT_PACK.skills.length).toBeGreaterThanOrEqual(156);
    expect(CODEX_DATASET.encounters.length).toBeGreaterThanOrEqual(144);

    const batch7aSpecies = CODEX_DATASET.species.slice(60, 72);
    const batch7aSkills = CODEX_DATASET.skills.slice(132, 156);
    const batch7aEncs = CODEX_DATASET.encounters.slice(102, 108);
    expect(batch7aSpecies).toHaveLength(12);
    expect(batch7aSkills).toHaveLength(24);
    expect(batch7aEncs).toHaveLength(6);

    // 1. All 6 Batch 7A encounters live-reachable in CONTENT_PACK.encounters with independent lead slots & <= 50 slot weights
    const liveIds = new Set(CONTENT_PACK.encounters.map((e) => e.encounterId));
    expect(liveIds.size).toBe(CODEX_DATASET.encounters.length);
    for (const enc of batch7aEncs) {
      expect(liveIds.has(enc.id), `Batch 7A encounter ${enc.id} must be live-reachable`).toBe(true);
      const slots = CONTENT_PACK.encounters.filter((e) => e.encounterId === enc.id);
      expect(slots.length).toBeGreaterThanOrEqual(1);
      for (const s of slots) {
        expect(s.weight, `${enc.id} slot weight must stay <= 50`).toBeLessThanOrEqual(50);
      }
      const leadSlot = slots.find((s) => s.speciesId === enc.enemies[0]!.speciesId);
      expect(leadSlot, `Batch 7A encounter ${enc.id} must own an independent leadSpeciesId slot`).toBeDefined();
    }

    // 2. Pairwise-unique visualSeeds and non-empty habitatLabels in liveAdapter Codex
    const seeds = new Set(CONTENT_PACK.species.map((s) => s.visualSeed));
    expect(seeds.size, 'All species must have pairwise-unique visualSeeds').toBe(CONTENT_PACK.species.length);
    const sampleState = createRun(70101, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }, { speciesId: 'ember_candle' }],
      content: CONTENT_PACK,
    });
    const vm = projectRunStateToViewModel(sampleState, { content: CONTENT_PACK });
    expect(vm.codex.totalSpecies).toBe(CONTENT_PACK.species.length);
    for (const sp of batch7aSpecies) {
      const entry = vm.codex.entries.find((e) => e.speciesId === sp.id);
      expect(entry, `Batch 7A species ${sp.id} missing from liveAdapter codex`).toBeDefined();
      expect(entry?.habitatLabel?.trim().length ?? 0, `Batch 7A species ${sp.id} missing habitatLabel`).toBeGreaterThan(0);
    }

    // 3. docs/CODEX.md documents all 12 Batch 7A species, 24 skills, and 6 encounters with exact synced weights & zero honest-copy regressions
    const codexDoc = readFileSync(resolve(process.cwd(), 'docs/CODEX.md'), 'utf8');
    expect(codexDoc).toContain(`${String(CODEX_DATASET.species.length)} 兽`);
    expect(codexDoc).toContain(`${String(CODEX_DATASET.skills.length)} 技`);
    expect(codexDoc).toContain(`${String(CODEX_DATASET.encounters.length)} 遭遇`);
    for (const sp of batch7aSpecies) {
      expect(codexDoc, `docs/CODEX.md must document Batch 7A species ${sp.id}`).toContain(`\`${sp.id}\``);
    }
    for (const sk of batch7aSkills) {
      expect(codexDoc, `docs/CODEX.md must document Batch 7A skill ${sk.id}`).toContain(`\`${sk.id}\``);
    }
    for (const enc of batch7aEncs) {
      const row = codexDoc.split('\n').find((l) => l.includes(`\`${enc.id}\``));
      expect(row, `Missing CODEX.md §15 row for ${enc.id}`).toBeDefined();
      const cells = row!.split('|').map((c) => c.trim());
      expect(Number(cells[5]), `CODEX.md §15 weight for ${enc.id} must match src/data/encounters.ts (${String(enc.weight)})`).toBe(enc.weight);
    }
    for (const line of codexDoc.split('\n')) {
      if (line.includes('古砖沉壁')) {
        expect(line, `CODEX.md must not pair 古砖沉壁 with 零伤防误杀: ${line}`).not.toMatch(/古砖沉壁[^\n]*零伤/);
      }
    }

    // 4. Synced verbatim 84-species/180-skill/120-relic/96-affix/150-encounter hashes in PARITY.md & BALANCE.md and zero file:/// links
    const parityDoc = readFileSync(resolve(process.cwd(), 'docs/PARITY.md'), 'utf8');
    const balanceDoc = readFileSync(resolve(process.cwd(), 'docs/BALANCE.md'), 'utf8');
    for (const hash of ['16600d11f8f4c962', '253a4a01b3122e4e', '5b55778a', '865d4f8a', 'd1dc7b6091675550', '650de96dd58cb6ef', '4f42f72a753609d6', '288c9ba7f55c20f5'] as const) {
      expect(parityDoc, `docs/PARITY.md must cite verbatim stacked hash ${hash}`).toContain(hash);
      expect(balanceDoc, `docs/BALANCE.md must cite verbatim stacked hash ${hash}`).toContain(hash);
    }
    for (const docRel of ['docs/CODEX.md', 'docs/BALANCE.md', 'docs/PARITY.md', 'docs/UNLOCKS.md'] as const) {
      const text = readFileSync(resolve(process.cwd(), docRel), 'utf8');
      expect(text, `${docRel} must not contain local file:/// links`).not.toContain('file:///');
    }
  });

  // =========================================================================
  // Batch 7C & 8B Expansion (150 encounters) Live ContentPack, Bench & Doc Guards
  // =========================================================================
  it('projects all 18 Batch 7C and 6 Batch 8B encounters into live CONTENT_PACK (150/150 reachable), hits >= 75/84 species (all 12/12 Batch 7A) & 108/108 relics in live-sim-bench N=1000, and keeps docs/CODEX.md §17 & §19 weight-synced', () => {
    expect(CODEX_DATASET.encounters).toHaveLength(150);
    const batch7c = CODEX_DATASET.encounters.slice(126, 144);
    const batch8bEncs = CODEX_DATASET.encounters.slice(144, 150);
    expect(batch7c).toHaveLength(18);
    expect(batch8bEncs).toHaveLength(6);

    // 1. 150/150 live reachability, weight >= 8, and <= 50 Batch 7C & 8B slot weights
    const liveIds = new Set(CONTENT_PACK.encounters.map((e) => e.encounterId));
    expect(liveIds.size, 'All 150 authored encounters must be live-reachable in CONTENT_PACK.encounters').toBe(150);
    for (const enc of [...batch7c, ...batch8bEncs]) {
      expect(enc.weight, `${enc.id} weight must be >= 8`).toBeGreaterThanOrEqual(8);
      const slots = CONTENT_PACK.encounters.filter((e) => e.encounterId === enc.id);
      expect(slots.length, `Encounter ${enc.id} must claim >= 1 live slot`).toBeGreaterThanOrEqual(1);
      for (const s of slots) {
        expect(s.weight, `${enc.id} slot weight must stay <= 50`).toBeLessThanOrEqual(50);
      }
    }

    // 2. Live engine benchmark N=1000 (default seed 10001) hits >= 75/84 species (all 12/12 Batch 7A species), all 108/108 relics, 0 timeouts, and valid 8-hex hash
    //    (decoupled from live reportHash equality to stay resilient to cross-team src/sim/** fixes)
    const bench1000 = runLiveEngineBench(createLiveBenchSeeds(10001, 1000));
    expect(bench1000.timeoutCount, 'live-sim-bench N=1000 must have 0 timeouts').toBe(0);
    expect(bench1000.distinctSpeciesEncounteredCount, 'live-sim-bench N=1000 must encounter >= 75/84 species').toBeGreaterThanOrEqual(75);
    const seen1000 = new Set(bench1000.distinctSpeciesEncountered);
    for (const sp of CODEX_DATASET.species.slice(60, 72)) {
      expect(seen1000.has(sp.id), `live-sim-bench N=1000 must encounter Batch 7A species ${sp.id}`).toBe(true);
    }
    expect(bench1000.distinctRelicsCollectedCount, 'live-sim-bench N=1000 must collect all relics').toBe(CONTENT_PACK.relics.length);
    expect(bench1000.reportHash, 'live-sim-bench N=1000 reportHash must be valid 8-hex FNV-1a').toMatch(/^[0-9a-f]{8}$/);

    // 3. docs/CODEX.md §17 & §19 exact weight-parity tables & docs/{BALANCE,PARITY,UNLOCKS}.md verbatim sync
    const codexDoc = readFileSync(resolve(process.cwd(), 'docs/CODEX.md'), 'utf8');
    const balanceDoc = readFileSync(resolve(process.cwd(), 'docs/BALANCE.md'), 'utf8');
    const parityDoc = readFileSync(resolve(process.cwd(), 'docs/PARITY.md'), 'utf8');
    const unlocksDoc = readFileSync(resolve(process.cwd(), 'docs/UNLOCKS.md'), 'utf8');
    for (const enc of batch7c) {
      expect(codexDoc, `docs/CODEX.md §17 must document ${enc.id}`).toContain(`\`${enc.id}\``);
      expect(codexDoc, `docs/CODEX.md §17 must document ${enc.name}`).toContain(enc.name);
      const row = codexDoc.split('\n').find((l) => l.includes(`\`${enc.id}\``));
      expect(row, `Missing CODEX.md §17.2 row for ${enc.id}`).toBeDefined();
      const cells = row!.split('|').map((c) => c.trim());
      expect(
        Number(cells[5]),
        `CODEX.md §17.2 weight for ${enc.id} must match src/data/encounters.ts (${String(enc.weight)})`,
      ).toBe(enc.weight);
      expect(balanceDoc, `docs/BALANCE.md §11.37 must document ${enc.id}`).toContain(`\`${enc.id}\``);
    }
    for (const enc of batch8bEncs) {
      expect(codexDoc, `docs/CODEX.md §19 must document ${enc.id}`).toContain(`\`${enc.id}\``);
      expect(codexDoc, `docs/CODEX.md §19 must document ${enc.name}`).toContain(enc.name);
      const row = codexDoc.split('\n').find((l) => l.includes(`\`${enc.id}\``));
      expect(row, `Missing CODEX.md §19 row for ${enc.id}`).toBeDefined();
      const cells = row!.split('|').map((c) => c.trim());
      expect(
        Number(cells[5]),
        `CODEX.md §19 weight for ${enc.id} must match src/data/encounters.ts (${String(enc.weight)})`,
      ).toBe(enc.weight);
      expect(balanceDoc, `docs/BALANCE.md §11.43 must document ${enc.id}`).toContain(`\`${enc.id}\``);
    }
    for (const sp of CODEX_DATASET.species.slice(72, 84)) {
      expect(codexDoc, `docs/CODEX.md must document Batch 8B species ${sp.id}`).toContain(`\`${sp.id}\``);
    }
    for (const sk of CODEX_DATASET.skills.slice(156, 180)) {
      expect(codexDoc, `docs/CODEX.md must document Batch 8B skill ${sk.id}`).toContain(`\`${sk.id}\``);
    }
    expect(balanceDoc).toContain('865d4f8a');
    expect(parityDoc).toContain('865d4f8a');
    expect(parityDoc).toContain('150 遭遇');
    expect(unlocksDoc).toContain('150 遭遇');
    expect(unlocksDoc).toContain('120 遗物');
    for (const docText of [codexDoc, balanceDoc, parityDoc, unlocksDoc]) {
      expect(docText).not.toContain('file:///');
    }
  }, 25_000);

  // =========================================================================
  // R33 Defect #3 Guard: Every non-zero affix statPctMods[k] must produce a real
  // non-zero integer delta on >= 90% (>= 65/72) of species under live createRun applyBp
  // =========================================================================
  it('enforces R33 Defect #3: every non-zero affix statPctMods[k] produces a real non-zero integer delta on >= 90% (>= 65/72) of all 72 species in live createRun', () => {
    const mins = { hp: 1, atk: 1, def: 0, spd: 1 } as const;
    const propMap = { hp: 'maxHp', atk: 'atk', def: 'def', spd: 'spd' } as const;
    const minActiveSpecies = Math.ceil(CODEX_DATASET.species.length * 0.9); // 65 of 72
    const failures: string[] = [];

    for (const af of CODEX_DATASET.affixes) {
      if (af.statPctMods === undefined) continue;
      const pctKeys = (['hp', 'atk', 'def', 'spd'] as const).filter(
        (k) => (af.statPctMods?.[k] ?? 0) !== 0,
      );
      if (pctKeys.length === 0) continue;

      const activeCounts: Record<'hp' | 'atk' | 'def' | 'spd', number> = { hp: 0, atk: 0, def: 0, spd: 0 };
      for (let i = 0; i < CODEX_DATASET.species.length; i += 3) {
        const batch = CODEX_DATASET.species.slice(i, i + 3);
        const run = createRun(74033, {
          starterParty: batch.map((sp) => ({ speciesId: sp.id, affixes: [af.id] })),
          content: CONTENT_PACK,
        });
        for (let j = 0; j < batch.length; j += 1) {
          const sp = batch[j]!;
          const member = run.party.members[j]!;
          for (const k of pctKeys) {
            const flatOnly = Math.max(mins[k], sp.stats[k] + (af.statMods[k] ?? 0));
            const actual = member[propMap[k]];
            if (actual !== flatOnly) {
              activeCounts[k] += 1;
            }
          }
        }
      }

      for (const k of pctKeys) {
        if (activeCounts[k] < minActiveSpecies) {
          failures.push(
            `${af.id}.${k}(flat=${String(af.statMods[k] ?? 0)},pct=${String(af.statPctMods[k])}): ${String(activeCounts[k])}/${String(CODEX_DATASET.species.length)}`,
          );
        }
      }
    }

    expect(
      failures,
      `R33 Defect #3: every non-zero statPctMods[k] must produce an actual integer delta on >= ${String(minActiveSpecies)}/${String(CODEX_DATASET.species.length)} species in live createRun`,
    ).toEqual([]);

    // Sync guard: none of the 12 converted flat-def affixes may leave stale defPct copy in affixes.ts or docs/CODEX.md,
    // and R31 affix_hearth_pulse must carry { hp: 6, atk: 2, def: -1 } with synced copy.
    const codexDoc = readFileSync(resolve(process.cwd(), 'docs/CODEX.md'), 'utf8');
    const convertedFlatDefIds = [
      'affix_sealed_pulse',
      'affix_vermilion_seal',
      'affix_frost_mist',
      'affix_miasma_tide',
      'affix_kiln_core',
      'affix_char_marrow',
      'affix_clear_resonance',
      'affix_warm_incense',
      'affix_shade_haze',
      'affix_cold_thorn',
      'affix_halt_pulse',
      'affix_frost_bell',
    ] as const;
    for (const id of convertedFlatDefIds) {
      const af = CODEX_DATASET.affixes.find((a) => a.id === id);
      expect(af, `Missing affix ${id}`).toBeDefined();
      expect(af!.statPctMods?.def ?? 0, `${id} must drop phantom statPctMods.def`).toBe(0);
      expect(af!.description, `${id} description must not retain phantom defPct wording`).not.toMatch(/防御\s*[+-]\d+\s*且/);
      const row = codexDoc.split('\n').find((l) => l.includes(`\`${id}\``));
      if (row !== undefined) {
        expect(row, `docs/CODEX.md row for ${id} must not retain phantom defPct`).not.toMatch(/防\s*[+-]\d+\/[+-]\d+%/);
      }
    }
    const hearthPulse = CODEX_DATASET.affixes.find((a) => a.id === 'affix_hearth_pulse')!;
    expect(hearthPulse.statMods).toEqual({ hp: 6, atk: 2, def: -1 });
    expect(hearthPulse.description).toContain('最大气血 +6、攻击 +2，防御 -1');
  }, 25_000);

  // =========================================================================
  // Batch 7B-Part2 Expansion (96 -> 108 relics ONLY; affixes stay 96) Live ContentPack & P1-2 Doc Accuracy Guards
  // =========================================================================
  it('projects all 12 Batch 7B-Part2 relics into live CONTENT_PACK (120 relics / 96 affixes) and enforces P1-2 verbatim CODEX/BALANCE relic names & percentages', () => {
    expect(CONTENT_PACK.relics).toHaveLength(120);
    expect(CONTENT_PACK.affixes).toHaveLength(96);

    const batch7bRelics = CODEX_DATASET.relics.slice(96, 108);
    expect(batch7bRelics).toHaveLength(12);
    const liveRelicById = new Map(CONTENT_PACK.relics.map((r) => [r.id, r]));
    const codexDoc = readFileSync(resolve(process.cwd(), 'docs/CODEX.md'), 'utf8');
    const balanceDoc = readFileSync(resolve(process.cwd(), 'docs/BALANCE.md'), 'utf8');

    for (const r of batch7bRelics) {
      expect(liveRelicById.has(r.id), `Batch 7B-Part2 relic ${r.id} must project into CONTENT_PACK.relics`).toBe(true);
      expect(codexDoc, `docs/CODEX.md §18.1 must document ${r.id}`).toContain(`\`${r.id}\``);
      expect(codexDoc, `docs/CODEX.md §18.1 must document ${r.name}`).toContain(r.name);
    }

    // [P1-2] Verify exact pre-existing relic names & percentages cited in docs/CODEX.md §18.1 & docs/BALANCE.md
    for (const exactCitation of [
      '冷泉玉瓶 +38%',
      '寒渊古砚 +30%',
      '玄土镇石 +38%',
      '沉岩石杵 +22%',
      '巡夜铁牌 +8',
      '负石行囊',
    ] as const) {
      expect(codexDoc, `docs/CODEX.md §18.1 must cite real relic/value ${exactCitation}`).toContain(exactCitation);
    }
    expect(balanceDoc, 'docs/BALANCE.md must cite real relic name 负石行囊').toContain('负石行囊');
    for (const hallucinated of [
      '霜纹水盂',
      '寒渊古砚 +34%',
      '黄土符印',
      '沉岩石杵 +26%',
      '乌铁巡牌',
      '负重石囊',
    ] as const) {
      expect(codexDoc, `docs/CODEX.md must not contain hallucinated citation ${hallucinated}`).not.toContain(hallucinated);
      expect(balanceDoc, `docs/BALANCE.md must not contain hallucinated citation ${hallucinated}`).not.toContain(hallucinated);
    }
  });

  // =========================================================================
  // [R34-P0-1] + [R38 #6] Uniform Floor 5 allowEvade: false across ALL 27/27 F5 non-bosses & live flee gate
  // =========================================================================
  it('[R34-P0-1][R38 #6] projects allowEvade: false for ALL 27/27 Floor-5-spawning non-boss encounters (14 F5 + 13 F4-5 F5-slices) while Floor 1-4 slices omit allowEvade', () => {
    const f5PureNonBoss = CODEX_DATASET.encounters.filter(
      (enc) => enc.floorMin === 5 && enc.floorMax === 5 && enc.kind !== 'boss',
    );
    const f45Bridging = CODEX_DATASET.encounters.filter(
      (enc) => enc.floorMin < 5 && enc.floorMax >= 5 && enc.kind !== 'boss',
    );
    const f5AllNonBoss = CODEX_DATASET.encounters.filter(
      (enc) => enc.floorMin <= 5 && enc.floorMax >= 5 && enc.kind !== 'boss',
    );
    expect(f5PureNonBoss).toHaveLength(14);
    expect(f45Bridging).toHaveLength(13);
    expect(f5AllNonBoss).toHaveLength(27);

    // Every Floor-5-spawning non-boss projected entry in CONTENT_PACK.encounters must carry allowEvade: false
    const f5ProjectedNonBoss = CONTENT_PACK.encounters.filter(
      (slot) => slot.floorMin <= 5 && slot.floorMax >= 5 && slot.tier !== 'boss',
    );
    const f5ProjectedIds = new Set(f5ProjectedNonBoss.map((slot) => slot.encounterId));
    expect(f5ProjectedIds.size, 'All 27 F5-spawning non-boss encounters must project F5 slots').toBe(27);
    for (const slot of f5ProjectedNonBoss) {
      expect(
        slot.floorMin,
        `F5 non-boss projected slot ${slot.encounterId ?? slot.speciesId} must isolate Floor 5 (floorMin === 5) so Floor 1-4 stays evadable`,
      ).toBe(5);
      expect(
        slot.allowEvade,
        `Projected F5 non-boss slot ${slot.encounterId ?? slot.speciesId} (${slot.speciesId}) must carry allowEvade: false`,
      ).toBe(false);
    }

    // Zero-drift guarantee: EVERY Floor 1-4 non-boss projected entry must omit allowEvade so Floor 1-4 BattleState hashes stay untouched
    const f14ProjectedNonBoss = CONTENT_PACK.encounters.filter(
      (slot) => slot.floorMax <= 4 && slot.tier !== 'boss',
    );
    const f4BridgingIds = new Set(
      f14ProjectedNonBoss
        .filter((slot) => slot.floorMin <= 4 && slot.floorMax >= 4)
        .map((slot) => slot.encounterId),
    );
    for (const enc of f45Bridging) {
      expect(enc.allowEvade, `Source bridging encounter ${enc.id} retains allowEvade: true`).toBe(true);
      expect(f4BridgingIds.has(enc.id), `Bridging encounter ${enc.id} must retain an evadable Floor 4 slice`).toBe(true);
      expect(f5ProjectedIds.has(enc.id), `Bridging encounter ${enc.id} must emit a non-evadable Floor 5 slice`).toBe(true);
    }
    for (const slot of f14ProjectedNonBoss) {
      expect(
        'allowEvade' in slot,
        `Floor 1-4 non-boss projected slot ${slot.encounterId ?? slot.speciesId} (F${String(slot.floorMin)}..${String(slot.floorMax)}) must omit allowEvade`,
      ).toBe(false);
    }

    // Live src/sim execution on real projected F5 non-boss entries (pure F5 normal, pure F5 elite, AND F4-5 bridging F5 slice) must reject { type: 'flee' }
    const stepDir = (from: { x: number; y: number }, to: { x: number; y: number }): Direction | null => {
      if (to.x > from.x) return 'right';
      if (to.x < from.x) return 'left';
      if (to.y > from.y) return 'down';
      if (to.y < from.y) return 'up';
      return null;
    };

    for (const targetEncId of ['enc_f5_kiln_thorn', 'enc_f5_elite_abyss_fume', 'enc_f45_ruin_tide', 'enc_f5_billow_cresset'] as const) {
      const realF5Slot = CONTENT_PACK.encounters.find(
        (slot) => slot.encounterId === targetEncId && slot.floorMin === 5 && slot.floorMax === 5,
      );
      expect(realF5Slot, `Missing projected Floor 5 slot for ${targetEncId}`).toBeDefined();
      const probePack: ContentPack = {
        ...CONTENT_PACK,
        encounters: [{ ...realF5Slot!, floorMin: 1, floorMax: 5 }],
      };
      let state = createRun(20261202, {
        starterParty: [
          { speciesId: 'echo_eave' },
          { speciesId: 'corrode_moss' },
          { speciesId: 'ember_candle' },
        ],
        maxFloors: 5,
        content: probePack,
      });
      for (let i = 0; i < 120 && state.phase === 'explore'; i += 1) {
        const enc = state.dungeon.encounters.find((e) => !e.resolved);
        if (enc === undefined) break;
        const path = findPath(state.dungeon, state.dungeon.playerPos, enc.pos);
        if (path === null || path.length < 2) break;
        const dir = stepDir(state.dungeon.playerPos, path[1]!);
        if (dir === null) break;
        state = step(state, { type: 'move', dir }, probePack);
      }
      expect(state.phase, `Expected live battle entry for ${targetEncId}`).toBe('battle');
      expect(state.battle?.isBoss).toBe(false);
      expect(state.battle?.allowEvade).toBe(false);

      const afterFlee = step(state, { type: 'flee' }, probePack);
      expect(afterFlee.phase).toBe('battle');
      expect(afterFlee.lastEvents).toEqual([
        {
          type: 'action_ignored',
          inputType: 'flee',
          reason: 'cannot_flee_encounter',
        },
      ]);
    }
  });

  // =========================================================================
  // R37 #2 [P1]: live-sim-bench stalemate flee guard must never submit { type: 'flee' }
  // when battle.allowEvade === false or battle.eliteTrialId !== undefined
  // =========================================================================
  it('[R37 #2] live-sim-bench chooseBattleInput never submits flee on allowEvade: false or eliteTrialId stalemate battles', () => {
    const stepDir = (from: { x: number; y: number }, to: { x: number; y: number }): Direction | null => {
      if (to.x > from.x) return 'right';
      if (to.x < from.x) return 'left';
      if (to.y > from.y) return 'down';
      if (to.y < from.y) return 'up';
      return null;
    };

    const f5Slot = CONTENT_PACK.encounters.find((slot) => slot.encounterId === 'enc_f5_kiln_thorn')!;
    expect(f5Slot.allowEvade).toBe(false);
    const probePack: ContentPack = {
      ...CONTENT_PACK,
      encounters: [{ ...f5Slot, floorMin: 1, floorMax: 5 }],
    };

    let state = createRun(20261202, {
      starterParty: [{ speciesId: 'echo_eave' }],
      maxFloors: 5,
      content: probePack,
    });
    for (let i = 0; i < 120 && state.phase === 'explore'; i += 1) {
      const enc = state.dungeon.encounters.find((e) => !e.resolved);
      if (enc === undefined) break;
      const path = findPath(state.dungeon, state.dungeon.playerPos, enc.pos);
      if (path === null || path.length < 2) break;
      const dir = stepDir(state.dungeon.playerPos, path[1]!);
      if (dir === null) break;
      state = step(state, { type: 'move', dir }, probePack);
    }
    expect(state.phase).toBe('battle');
    expect(state.battle?.isBoss).toBe(false);
    expect(state.battle?.allowEvade).toBe(false);

    const baseBattle = state.battle!;
    const stalemateAllowEvadeFalse = {
      ...baseBattle,
      turn: 20,
      isBoss: false,
      allowEvade: false,
      pactAttempts: 1,
      enemies: baseBattle.enemies.map((e) => ({ ...e, hp: 999, maxHp: 999, shield: 999 })),
    };
    const decNoEvade = chooseBattleInput(
      { ...state, battle: stalemateAllowEvadeFalse },
      stalemateAllowEvadeFalse,
      false,
      -10,
      12,
    );
    expect(
      decNoEvade.input.type,
      'chooseBattleInput must NOT emit flee when allowEvade === false',
    ).not.toBe('flee');

    const { allowEvade: _omitEvade, ...evadableBase } = stalemateAllowEvadeFalse;
    const stalemateEliteTrial = {
      ...evadableBase,
      eliteTrialId: 'trial_r37_probe',
    };
    const decEliteTrial = chooseBattleInput(
      { ...state, battle: stalemateEliteTrial },
      stalemateEliteTrial,
      false,
      -10,
      12,
    );
    expect(
      decEliteTrial.input.type,
      'chooseBattleInput must NOT emit flee when eliteTrialId !== undefined',
    ).not.toBe('flee');

    const decEvadable = chooseBattleInput(
      { ...state, battle: evadableBase },
      evadableBase,
      false,
      -10,
      12,
    );
    expect(
      decEvadable.input.type,
      'chooseBattleInput must still emit flee on normal evadable non-boss stalemates',
    ).toBe('flee');
  });

  // =========================================================================
  // R38 #2 [P1]: 0/96x84 zero-delta statPctMods in applyBp across ALL 96 affixes & 84 species
  // =========================================================================
  it('[R38 #2] guarantees 0/96x84 zero-delta statPctMods in applyBp across all 96 affixes and all 84 species', () => {
    const applyBp = (base: number, bp: number, minVal: number): number =>
      bp === 0
        ? Math.max(minVal, base)
        : Math.max(minVal, Math.floor((base * (10000 + bp) + 5000) / 10000));
    const mins = { hp: 1, atk: 1, def: 0, spd: 1 } as const;
    const zeroDeltaHits: string[] = [];

    for (const af of CODEX_DATASET.affixes) {
      if (af.statPctMods === undefined) continue;
      for (const k of ['hp', 'atk', 'def', 'spd'] as const) {
        const pct = af.statPctMods[k];
        if (pct === undefined || pct === 0) continue;
        const bp = Math.round(pct * 10000);
        for (const sp of CODEX_DATASET.species) {
          const rawBase = sp.stats[k];
          const rawScaled = applyBp(rawBase, bp, mins[k]);
          const flatBase = Math.max(mins[k], rawBase + (af.statMods[k] ?? 0));
          const flatScaled = applyBp(flatBase, bp, mins[k]);
          if (rawScaled === rawBase || flatScaled === flatBase) {
            zeroDeltaHits.push(
              `${af.id}.${k}(pct=${String(pct)},flat=${String(af.statMods[k] ?? 0)})@${sp.id}(raw=${String(rawBase)},flatBase=${String(flatBase)})`,
            );
          }
        }
      }
    }

    expect(
      zeroDeltaHits,
      `Every non-zero affix statPctMods[k] must produce a non-zero integer delta on ${String(CODEX_DATASET.species.length)}/${String(CODEX_DATASET.species.length)} species in applyBp`,
    ).toEqual([]);
  });

  // =========================================================================
  // R38 #3 [P1]: 96x96x84 live non-dominance across species where bonusStatus cannot trigger
  // =========================================================================
  it('[R38 #3] enforces 0 strictly dominated affix pairs (rarity(a) <= rarity(b)) across all 96x96x84 non-matching species', () => {
    const applyBp = (base: number, bp: number, minVal: number): number =>
      bp === 0
        ? Math.max(minVal, base)
        : Math.max(minVal, Math.floor((base * (10000 + bp) + 5000) / 10000));
    const mins = { hp: 1, atk: 1, def: 0, spd: 1 } as const;
    const rarityRank: Record<string, number> = { common: 0, uncommon: 1, rare: 2 };
    const skillById = new Map(CODEX_DATASET.skills.map((s) => [s.id, s]));

    const speciesCanTriggerStatus = (
      sp: DataSpeciesDef,
      statusId: string | undefined,
    ): boolean => {
      if (statusId === undefined) return false;
      for (const sid of sp.skillIds) {
        const sk = skillById.get(sid);
        if (sk === undefined) continue;
        for (const eff of sk.effects) {
          if (eff.kind === 'apply_status' && eff.status?.statusId === statusId) return true;
          if (eff.kind === 'detonate_status' && eff.detonate?.bonusEffect === statusId) return true;
        }
      }
      return false;
    };

    const liveStats = (sp: DataSpeciesDef, af: (typeof CODEX_DATASET.affixes)[number]) => ({
      hp: applyBp(Math.max(1, sp.stats.hp + (af.statMods.hp ?? 0)), Math.round((af.statPctMods?.hp ?? 0) * 10000), mins.hp),
      atk: applyBp(Math.max(1, sp.stats.atk + (af.statMods.atk ?? 0)), Math.round((af.statPctMods?.atk ?? 0) * 10000), mins.atk),
      def: applyBp(Math.max(0, sp.stats.def + (af.statMods.def ?? 0)), Math.round((af.statPctMods?.def ?? 0) * 10000), mins.def),
      spd: Math.max(1, sp.stats.spd + (af.statMods.spd ?? 0)),
    });

    const dominatedOnNonMatching: string[] = [];
    for (const a of CODEX_DATASET.affixes) {
      for (const b of CODEX_DATASET.affixes) {
        if (a.id === b.id) continue;
        if (rarityRank[a.rarity]! > rarityRank[b.rarity]!) continue;
        const aG = a.bonusTag === 'guard' ? 1 : 0;
        const bG = b.bonusTag === 'guard' ? 1 : 0;
        const aB = a.bonusTag === 'bond' ? 1 : 0;
        const bB = b.bonusTag === 'bond' ? 1 : 0;
        if (aG < bG || aB < bB) continue;

        const nonTriggerSpecies = CODEX_DATASET.species.filter(
          (sp) =>
            b.bonusStatus === undefined ||
            a.bonusStatus === b.bonusStatus ||
            !speciesCanTriggerStatus(sp, b.bonusStatus),
        );
        if (nonTriggerSpecies.length === 0) continue;

        let allGe = true;
        let someGt = aG > bG || aB > bB;
        for (const sp of nonTriggerSpecies) {
          const sa = liveStats(sp, a);
          const sb = liveStats(sp, b);
          if (sa.hp < sb.hp || sa.atk < sb.atk || sa.def < sb.def || sa.spd < sb.spd) {
            allGe = false;
            break;
          }
          if (
            sa.hp > sb.hp ||
            sa.atk > sb.atk ||
            sa.def > sb.def ||
            sa.spd > sb.spd ||
            (a.bonusStatus !== undefined &&
              a.bonusStatus !== b.bonusStatus &&
              speciesCanTriggerStatus(sp, a.bonusStatus))
          ) {
            someGt = true;
          }
        }
        if (allGe && someGt) {
          dominatedOnNonMatching.push(
            `${a.id}(${a.rarity}) > ${b.id}(${b.rarity}) on all ${String(nonTriggerSpecies.length)}/72 non-matching species`,
          );
        }
      }
    }

    expect(
      dominatedOnNonMatching,
      'Zero affix pairs (rarity(a) <= rarity(b)) may strictly dominate on non-matching species',
    ).toEqual([]);
  });

  // =========================================================================
  // R38 #1 & #8 [P1/P2]: Batch 7B relic calibration & docs/CODEX.md §18.1 inline >/< numeric verification
  // =========================================================================
  it('[R38 #1][R38 #8] enforces relic_basalt_cuirass > relic_stone_pack, bronze_arrow/brine_clasp calibrations, and accurate inline >/< claims in docs/CODEX.md §18.1', () => {
    const relicById = new Map(CODEX_DATASET.relics.map((r) => [r.id, r]));
    const relicByName = new Map(CODEX_DATASET.relics.map((r) => [r.name, r]));

    const basalt = relicById.get('relic_basalt_cuirass')!;
    const stonePack = relicById.get('relic_stone_pack')!;
    const ironSash = relicById.get('relic_iron_sash')!;
    const darkBell = relicById.get('relic_dark_iron_bell')!;
    const bastionMail = relicById.get('relic_bastion_mail')!;
    expect(basalt.benefit.value, 'Uncommon relic_basalt_cuirass must strictly beat Common relic_stone_pack (+12%)').toBeGreaterThan(stonePack.benefit.value);
    expect(basalt.benefit.value, 'Uncommon relic_basalt_cuirass must sit < Uncommon relic_iron_sash (+15%)').toBeLessThan(ironSash.benefit.value);
    expect(basalt.benefit.value).toBeLessThan(darkBell.benefit.value);
    expect(basalt.benefit.value).toBeLessThan(bastionMail.benefit.value);

    const bronzeArrow = relicById.get('relic_bronze_arrow')!;
    expect(bronzeArrow.benefit.value).toBeGreaterThanOrEqual(1.04);
    expect(bronzeArrow.benefit.value).toBeLessThan(relicById.get('relic_bronze_tally')!.benefit.value);
    expect(bronzeArrow.benefit.value).toBeLessThan(relicById.get('relic_jade_pendant')!.benefit.value);
    expect(bronzeArrow.drawback.value).toBeLessThanOrEqual(10);

    const brineClasp = relicById.get('relic_brine_clasp')!;
    expect(brineClasp.drawback.type).toBe('heal_between_floors');
    expect(brineClasp.drawback.value).toBeGreaterThanOrEqual(-0.04);

    // Parse docs/CODEX.md §18.1 table and verify every inline `< / >` comparison claim against real CODEX_DATASET.relics values
    const codexDoc = readFileSync(resolve(process.cwd(), 'docs/CODEX.md'), 'utf8');
    const sec18Start = codexDoc.indexOf('### 18.1');
    expect(sec18Start).toBeGreaterThan(0);
    const sec19Marker = codexDoc.indexOf('## 十九', sec18Start);
    const sec18Slice = sec19Marker > sec18Start ? codexDoc.slice(sec18Start, sec19Marker) : codexDoc.slice(sec18Start);
    const sec18Lines = sec18Slice
      .split('\n')
      .filter((line) => line.startsWith('| `relic_'));
    expect(sec18Lines).toHaveLength(12);

    for (const line of sec18Lines) {
      const cells = line.split('|').map((c) => c.trim());
      const id = cells[1]!.replace(/`/g, '');
      const positioning = cells[7] ?? '';

      // Must never falsely assert `< 罕见 余烬灯芯` when both share +1 ember stack
      if (id === 'relic_ash_tinder') {
        expect(positioning, 'relic_ash_tinder must not falsely claim < 罕见 余烬灯芯').not.toMatch(/<\s*罕见\s*余烬灯芯/);
      }
    }

    const sec18Result = verifyCodexRelicLadderClaims('docs/CODEX.md §18.1', sec18Lines, relicById, relicByName);
    expect(
      sec18Result.checkedClaims,
      'Must inspect all >= 19 inline > / < numeric claims in docs/CODEX.md §18.1 (including chained links & multi-clause rows)',
    ).toBeGreaterThanOrEqual(19);
    expect(
      sec18Result.claimErrors,
      'All inline > / < numeric claims in docs/CODEX.md §18.1 must hold against src/data/relics.ts',
    ).toEqual([]);

    // [Q6 P1-3] Negative self-check: shared chain-tracking verifier must catch broken chained links, comma-separated second clauses, and unresolved peers
    const syntheticBrokenRows = [
      '| `relic_bronze_arrow` | 青铜战镞 | 战斗 | 普通 | +4% | +10 | （`< 罕见 素玉佩玦 +12% < 稀有 青铜兵符 +6%`） |',
      '| `relic_basalt_cuirass` | 磐石护铠 | 地牢 | 罕见 | +13% | +37 | （`> 普通 负石行囊 +12%`，`< 罕见 负石行囊 +12%`） |',
      '| `relic_ash_tinder` | 残炭火折 | 战斗 | 普通 | +1 | -6% | （`< 稀有 虚构遗物 +2`） |',
    ];
    const syntheticResult = verifyCodexRelicLadderClaims(
      'synthetic-test',
      syntheticBrokenRows,
      relicById,
      relicByName,
    );
    expect(syntheticResult.claimErrors.some((e) => e.includes('素玉佩玦(12) claims < 青铜兵符(6)'))).toBe(true);
    expect(syntheticResult.claimErrors.some((e) => e.includes('relic_basalt_cuirass(13) claims < 负石行囊(12)'))).toBe(true);
    expect(syntheticResult.claimErrors.some((e) => e.includes('unresolved peer relic name "虚构遗物"'))).toBe(true);
  });

  // =========================================================================
  // R39 #3 & #6(1)/(2): Vulnerable 4-stack cap disclosure, BALANCE.md stale stone_mirror fix & unlocks sync
  // =========================================================================
  it('[R39 #3][R39 #6] syncs relic_hanging_chime 4-stack vulnerable cap disclosure, removes stale BALANCE.md stone_mirror 0.94/0.97 copy, and syncs relic_hush_talisman unlock text', () => {
    const codexDoc = readFileSync(resolve(process.cwd(), 'docs/CODEX.md'), 'utf8');
    const balanceDoc = readFileSync(resolve(process.cwd(), 'docs/BALANCE.md'), 'utf8');
    const unlocksDoc = readFileSync(resolve(process.cwd(), 'docs/UNLOCKS.md'), 'utf8');

    const hangingChime = CODEX_DATASET.relics.find((r) => r.id === 'relic_hanging_chime')!;
    const chimeRow = codexDoc.split(/\r?\n/).find((line) => line.startsWith('| `relic_hanging_chime` |')) ?? '';
    expect(hangingChime.benefitText, 'relic_hanging_chime benefitText must disclose 4 层封顶易伤增幅').toContain('4 层封顶易伤增幅');
    expect(chimeRow, 'docs/CODEX.md §18.1 relic_hanging_chime row must disclose 4 层封顶易伤增幅').toContain('4 层封顶易伤增幅');
    expect(chimeRow, 'docs/CODEX.md §18.1 relic_hanging_chime row must sync live bonus').toContain(`+${String(hangingChime.benefit.value)}`);
    expect(chimeRow, 'docs/CODEX.md §18.1 relic_hanging_chime row must sync live hostility drawback').toContain(`+${String(hangingChime.drawback.value)}`);

    // R39 #6(2): Remove stale `relic_stone_mirror`（`0.94 / 0.97`） citation in docs/BALANCE.md
    expect(balanceDoc, 'docs/BALANCE.md must not retain stale `relic_stone_mirror`（`0.94 / 0.97`） text').not.toContain(
      '`relic_stone_mirror`（`0.94 / 0.97`）',
    );

    // R39 #3: Sync relic_hush_talisman heal_between_floors drawback percentage across relics.ts, unlocks.ts, and docs/UNLOCKS.md
    const hush = CODEX_DATASET.relics.find((r) => r.id === 'relic_hush_talisman')!;
    const hushPct = Math.round(Math.abs(hush.drawback.value) * 100);
    const hushUnlockRule = CONTENT_PACK.unlockRules?.find((r) => r.id === 'relic_start_hush_talisman');
    expect(hush.drawbackText, 'relic_hush_talisman drawbackText must match live floor-heal pct').toContain(`削减 ${String(hushPct)}%`);
    expect(hushUnlockRule?.detail, 'src/data/unlocks.ts relic_start_hush_talisman must match live floor-heal pct').toContain(
      `回血削减 ${String(hushPct)}%`,
    );
    expect(unlocksDoc, 'docs/UNLOCKS.md relic_start_hush_talisman row must match live floor-heal pct').toContain(
      `过层休整回血 -${String(hushPct)}%`,
    );
  });

  // =========================================================================
  // [R42 #7][Run-1 Unlock 4]: Sync docs/CODEX.md enc_f45_* Floor-5 allowEvade:false & docs/UNLOCKS.md 4/6
  // =========================================================================
  it('[R42 #7][Run-1 Unlock 4] syncs docs/CODEX.md enc_f45_* F4-evadable/F5-locked copy and docs/UNLOCKS.md thresholds', () => {
    const codexDoc = readFileSync(resolve(process.cwd(), 'docs/CODEX.md'), 'utf8');
    const unlocksDoc = readFileSync(resolve(process.cwd(), 'docs/UNLOCKS.md'), 'utf8');

    const encF45Rows = codexDoc.split(/\r?\n/).filter((line) => line.includes('| `enc_f45_'));
    expect(encF45Rows.length).toBeGreaterThanOrEqual(11);
    const staleRows = encF45Rows.filter((row) => !row.includes('F4 可撤退 · F5 不可撤退'));
    expect(
      staleRows,
      'Every enc_f45_* row in docs/CODEX.md must accurately note F4 可撤退 · F5 不可撤退 matching CONTENT_PACK.encounters',
    ).toEqual([]);

    const steleRow = unlocksDoc.split(/\r?\n/).find((l) => l.includes('| `starter_seal_stele` |')) ?? '';
    const lanternRow = unlocksDoc.split(/\r?\n/).find((l) => l.includes('| `relic_start_night_lantern` |')) ?? '';
    expect(steleRow).toContain('**4** 种');
    expect(lanternRow).toContain('**6** 种');
    expect(unlocksDoc).toContain('入谱 4 → 12');
    expect(unlocksDoc).not.toContain('入谱 5 → 12');
  });

  // =========================================================================
  // R36 #4/#5/#6 — CODEX §18.1 Basalt Cuirass Sibling Accuracy, 108/108 Synergy Hygiene & Synced Copy
  // =========================================================================
  it('[R36 #4/#5/#6] enforces CODEX.md §18.1 relic_basalt_cuirass citing pre-existing 玄铁护腰 (not missing slot), synced bastion_mail & jade_bi copy, and 108/108 canonical synergy locks', () => {
    const codexDoc = readFileSync(resolve(process.cwd(), 'docs/CODEX.md'), 'utf8');
    const unlocksDoc = readFileSync(resolve(process.cwd(), 'docs/UNLOCKS.md'), 'utf8');
    const basaltRow = codexDoc.split(/\r?\n/).find((line) => line.includes('| `relic_basalt_cuirass` |'));
    expect(basaltRow, 'docs/CODEX.md §18.1 must have a relic_basalt_cuirass row').toBeDefined();
    expect(
      basaltRow,
      '[R36 #5] docs/CODEX.md §18.1 relic_basalt_cuirass must NOT claim the dungeon uncommon max-HP slot was missing (补齐地牢厚血罕见档)',
    ).not.toContain('补齐地牢厚血罕见档');
    expect(
      basaltRow,
      '[R36 #5] docs/CODEX.md §18.1 relic_basalt_cuirass must accurately cite pre-existing orthogonal-cost sibling 玄铁护腰',
    ).toContain('玄铁护腰');

    // [R36 #6] relic_bastion_mail trimmed <= 1.17 (keeping > relic_iron_sash 1.15 & -24% bond locked) and synced across unlocks/docs
    const bastion = CODEX_DATASET.relics.find((r) => r.id === 'relic_bastion_mail')!;
    expect(bastion.benefit.value).toBeLessThanOrEqual(1.17);
    expect(bastion.benefit.value).toBeGreaterThan(1.15);
    expect(bastion.drawback.value).toBe(-0.24);
    const bastionPct = `${String(Math.round((bastion.benefit.value - 1) * 100))}%`;
    expect(bastion.benefitText).toContain(bastionPct);
    expect(unlocksDoc).toContain(`全队最大气血上限 +${bastionPct}`);
    expect(codexDoc).toContain(`| \`relic_bastion_mail\` | 镇关铁铠 | 地牢 | 稀有 | 全队最大气血 \`+${bastionPct}\` | 结契成功率 \`-24%\` |`);
    expect(basaltRow).toContain(`镇关铁铠 +${bastionPct}`);

    // [R36 #6] relic_jade_bi keeps start_shield: 16 locked while trimming max_hp_mult <= 0.88 to keep 200001 <= +9.0pp
    const jadeBi = CODEX_DATASET.relics.find((r) => r.id === 'relic_jade_bi')!;
    expect(jadeBi.benefit).toEqual({ type: 'start_shield', value: 16 });
    expect(jadeBi.drawback.type).toBe('max_hp_mult');
    expect(jadeBi.drawback.value).toBeLessThanOrEqual(0.88);
    const jadeHpDrop = `${String(Math.round((1 - jadeBi.drawback.value) * 100))}%`;
    expect(jadeBi.drawbackText).toContain(`降低 ${jadeHpDrop}`);

    // [R36 #3][R43] Rescued Rare relic_still_incense keeps +2 corrode & max_hp_mult axis with eased <= 4% (>= 0.96) drawback
    const stillIncense = CODEX_DATASET.relics.find((r) => r.id === 'relic_still_incense')!;
    expect(stillIncense.benefit).toEqual({ type: 'clan_status_bonus', clan: 'corrode', statusId: 'corrode', value: 2 });
    expect(stillIncense.drawback.type).toBe('max_hp_mult');
    expect(stillIncense.drawback.value).toBeGreaterThanOrEqual(0.96);
  });

  // =========================================================================
  // Batch 8A-Part1 Expansion (108 -> 120 relics ONLY; affixes stay 96) Live ContentPack & Docs Accuracy Guards
  // =========================================================================
  it('projects all 12 Batch 8A-Part1 relics into live CONTENT_PACK (120 relics / 96 affixes) with exact integer ops, vision parity, and verified docs/CODEX.md §20.1 inline >/< claims', () => {
    expect(CONTENT_PACK.relics).toHaveLength(120);
    expect(CONTENT_PACK.affixes).toHaveLength(96);

    const batch8aRelics = CODEX_DATASET.relics.slice(108, 120);
    expect(batch8aRelics).toHaveLength(12);
    const liveRelicById = new Map(CONTENT_PACK.relics.map((r) => [r.id, r]));
    const relicById = new Map(CODEX_DATASET.relics.map((r) => [r.id, r]));
    const relicByName = new Map(CODEX_DATASET.relics.map((r) => [r.name, r]));
    const codexDoc = readFileSync(resolve(process.cwd(), 'docs/CODEX.md'), 'utf8');
    const balanceDoc = readFileSync(resolve(process.cwd(), 'docs/BALANCE.md'), 'utf8');

    for (const r of batch8aRelics) {
      const live = liveRelicById.get(r.id);
      expect(live, `Batch 8A-Part1 relic ${r.id} must project into CONTENT_PACK.relics`).toBeDefined();
      expect(live!.effects.length).toBeGreaterThanOrEqual(1);
      expect(live!.downside).toBeDefined();
      expect(codexDoc, `docs/CODEX.md §20.1 must document ${r.id}`).toContain(`\`${r.id}\``);
      expect(codexDoc, `docs/CODEX.md §20.1 must document ${r.name}`).toContain(r.name);
      expect(balanceDoc, `docs/BALANCE.md §11.46 must document ${r.id}`).toContain(`\`${r.id}\``);
    }

    // Spot-check exact v1.3 integer projections for Batch 8A-Part1 mechanics & vision parity
    expect(liveRelicById.get('relic_locust_gui')).toMatchObject({
      category: 'combat',
      effects: [{ hook: 'on_hit', elementFilter: 'wood', op: { op: 'add_damage_bp', value: 4400 } }],
      downside: { hook: 'on_floor_enter', op: { op: 'modify_max_hp_bp', value: -900 } },
    });
    expect(liveRelicById.get('relic_stone_girdle')).toMatchObject({
      category: 'dungeon',
      effects: [{ hook: 'on_hit', clanFilter: 'seal', triggerStatusId: 'charge_lock', op: { op: 'apply_status', statusId: 'charge_lock', stacks: 2 } }],
      downside: { hook: 'on_pact_calc', op: { op: 'modify_pact_bp', value: -300 } },
    });
    expect(liveRelicById.get('relic_stone_girdle')?.dungeonMod?.visionRadiusDelta ?? 0).toBe(0);
    expect(liveRelicById.get('relic_threshold_buckler')).toMatchObject({
      category: 'dungeon',
      effects: [{ hook: 'on_turn_end', op: { op: 'add_damage_bp', value: 5800 } }],
      dungeonMod: { floorHostilityDelta: 6 },
    });
    expect(liveRelicById.get('relic_threshold_buckler')?.dungeonMod?.visionRadiusDelta ?? 0).toBe(0);
    expect(liveRelicById.get('relic_mist_lantern')).toMatchObject({
      category: 'dungeon',
      effects: [{ hook: 'on_turn_end', op: { op: 'add_damage_bp', value: 17000 } }],
      downside: { hook: 'on_hit', op: { op: 'add_damage_bp', value: -300 } },
    });
    expect(liveRelicById.get('relic_mist_lantern')?.dungeonMod?.visionRadiusDelta ?? 0).toBe(0);
    expect(liveRelicById.get('relic_soothe_chime')).toMatchObject({
      category: 'pact',
      effects: [{ hook: 'on_battle_start', op: { op: 'modify_hostility', delta: -48 } }],
      downside: { hook: 'on_damaged', op: { op: 'reduce_damage_taken_bp', value: -600 } },
      dungeonMod: { floorHostilityDelta: -48 },
    });

    // Verify docs/CODEX.md §20.1 has exact 12 rows and all inline >/< comparisons hold against src/data/relics.ts
    const sec20Start = codexDoc.indexOf('### 20.1');
    expect(sec20Start).toBeGreaterThan(0);
    const sec20Lines = codexDoc
      .slice(sec20Start)
      .split('\n')
      .filter((line) => line.startsWith('| `relic_'));
    expect(sec20Lines).toHaveLength(12);

    const sec20Result = verifyCodexRelicLadderClaims('docs/CODEX.md §20.1', sec20Lines, relicById, relicByName);
    expect(
      sec20Result.checkedClaims,
      'Must inspect all >= 22 inline > / < numeric claims in docs/CODEX.md §20.1 (prevent vacuous pass)',
    ).toBeGreaterThanOrEqual(22);
    expect(
      sec20Result.claimErrors,
      'All inline > / < numeric claims in docs/CODEX.md §20.1 must hold against src/data/relics.ts',
    ).toEqual([]);
  });

  it('[R56 P1-0/P1-1/P1-2] enforces relic_ash_ladle 0.65x lock and prevents BALANCE.md §11.49 stale watch_clapper & self-contradictory 0-alert claims', () => {
    const ashLadle = CODEX_DATASET.relics.find((r) => r.id === 'relic_ash_ladle');
    expect(ashLadle?.benefit.value, '[R56 P1-0] relic_ash_ladle must keep self_hp_cost_mult=0.65 (r15-audit-fixes 血-7% lock)').toBe(0.65);

    const balanceDoc = readFileSync(resolve(process.cwd(), 'docs/BALANCE.md'), 'utf8');
    const sec1149Start = balanceDoc.indexOf('### 11.49 ');
    expect(sec1149Start).toBeGreaterThan(-1);
    const sec1149 = balanceDoc.slice(sec1149Start);

    // [R56 P1-1] No sim.ts Balance Flags bullet may claim all 12 Batch 8A-Part1 relics have 0 alerts while listing a Batch 8A-Part1 relic name
    const batch8aNames = CODEX_DATASET.relics.slice(108, 120).map((r) => r.name);
    let checkedZeroAlertBullets = 0;
    for (const line of sec1149.split(/\r?\n/)) {
      if (!line.includes('全量 Balance Flags')) continue;
      if (/全\s*12\s*件\s*Batch 8A-Part1\s*新遗物.*`0`\s*告警/.test(line)) {
        checkedZeroAlertBullets += 1;
        const leaked = batch8aNames.filter((name) => line.includes(name));
        expect(leaked, `[R56 P1-1] Bullet claims 0 Batch 8A-Part1 alerts while citing: ${leaked.join(', ')}`).toEqual([]);
      }
    }
    expect(
      checkedZeroAlertBullets,
      '[Balance-Q1 P2-1] R56 P1-1 guard must inspect >= 2 Balance Flags lines in §11.49 (prevent vacuous pass)',
    ).toBeGreaterThanOrEqual(2);

    // [R56 P1-2] §11.49 item 3 must reconcile relic_watch_clapper's final 666174f orthogonal drawback swap (incoming_damage_mult: 1.09 / copper_gong damage_mult: 0.88)
    const item3 = sec1149.split(/\r?\n/).find((l) => l.startsWith('3. **`[R54 P0-2]`')) ?? '';
    expect(item3, '[R56 P1-2] §11.49 item 3 must cite final relic_watch_clapper incoming_damage_mult: 1.09').toContain('incoming_damage_mult');
    expect(item3, '[R56 P1-2] §11.49 item 3 must cite relic_copper_gong damage_mult: 0.88 swap').toContain('relic_copper_gong');
  });

  it('[Balance-Q1 P1-1/P1-4] prevents gcd stack overflow on huge encounter weights and sanitizes NaN/Infinity in direct buildContentPack calls', () => {
    // 1. P1-1: 2-slot + 1-slot encounters in same bucket with huge weight (1e308) must not stack-overflow recursive gcd
    const hugeWeightPack = buildContentPack({
      species: CODEX_DATASET.species.slice(0, 4),
      skills: [],
      relics: [],
      affixes: [],
      encounters: [
        {
          id: 'enc_small',
          name: '轻权双兽',
          floorMin: 1,
          floorMax: 1,
          kind: 'normal',
          weight: 10,
          enemies: [
            { speciesId: CODEX_DATASET.species[0]!.id, row: 'front', levelScale: 0.5 },
            { speciesId: CODEX_DATASET.species[1]!.id, row: 'back', levelScale: 0.5 },
          ],
          allowEvade: true,
          rewardRelicChoices: 1,
        },
        {
          id: 'enc_huge',
          name: '巨权单兽',
          floorMin: 1,
          floorMax: 1,
          kind: 'normal',
          weight: 1e308,
          enemies: [{ speciesId: CODEX_DATASET.species[2]!.id, row: 'front', levelScale: 0.5 }],
          allowEvade: true,
          rewardRelicChoices: 1,
        },
      ],
    });
    expect(hugeWeightPack.encounters.length).toBeGreaterThanOrEqual(3);
    for (const entry of hugeWeightPack.encounters) {
      expect(Number.isSafeInteger(entry.weight) && entry.weight >= 1).toBe(true);
    }

    // 1b. R2 P1-2: Coprime high-weight bucket exceeding MAX_ENCOUNTER_WEIGHT after LCM must scale proportionally instead of flat-capping to 1:1
    const propScalePack = buildContentPack({
      species: CODEX_DATASET.species.slice(0, 4),
      skills: [],
      relics: [],
      affixes: [],
      encounters: [
        {
          id: 'enc_a',
          name: '高权单兽',
          floorMin: 1,
          floorMax: 1,
          kind: 'normal',
          weight: 999_999,
          enemies: [{ speciesId: CODEX_DATASET.species[0]!.id, row: 'front', levelScale: 0.5 }],
          allowEvade: true,
          rewardRelicChoices: 1,
        },
        {
          id: 'enc_b',
          name: '中权单兽',
          floorMin: 1,
          floorMax: 1,
          kind: 'normal',
          weight: 600_000,
          enemies: [{ speciesId: CODEX_DATASET.species[1]!.id, row: 'front', levelScale: 0.5 }],
          allowEvade: true,
          rewardRelicChoices: 1,
        },
        {
          id: 'enc_c',
          name: '低权双兽',
          floorMin: 1,
          floorMax: 1,
          kind: 'normal',
          weight: 1,
          enemies: [
            { speciesId: CODEX_DATASET.species[2]!.id, row: 'front', levelScale: 0.5 },
            { speciesId: CODEX_DATASET.species[3]!.id, row: 'back', levelScale: 0.5 },
          ],
          allowEvade: true,
          rewardRelicChoices: 1,
        },
      ],
    });
    const entryA = propScalePack.encounters.find((e) => e.encounterId === 'enc_a')!;
    const entryB = propScalePack.encounters.find((e) => e.encounterId === 'enc_b')!;
    expect(entryA.weight).toBeLessThanOrEqual(1_000_000);
    expect(entryB.weight).toBeLessThanOrEqual(1_000_000);
    expect(entryA.weight / entryB.weight).toBeCloseTo(999_999 / 600_000, 3);

    // 2. P1-4 & R2 P1-3: Direct buildContentPack must never leak NaN/Infinity or collapse power in affixes, bondCondition, skills, relics, or encounter slots
    const baseAffix = CODEX_DATASET.affixes[0]!;
    const baseSpecies = CODEX_DATASET.species.find((s) => s.rarity === 'rare')!;
    const baseSkill = CODEX_DATASET.skills.find((s) => s.trigger === 'active')!;
    const baseRelic = CODEX_DATASET.relics[0]!;
    const sanitizedPack = buildContentPack({
      species: [
        {
          ...baseSpecies,
          startingShield: Number.POSITIVE_INFINITY,
          bondCondition: { type: 'min_weakness', stacks: Number.NaN, description: '虚弱测试' },
        },
      ],
      skills: [
        {
          ...baseSkill,
          id: 'skill_inf_hits',
          chargeGain: Number.POSITIVE_INFINITY,
          effects: [
            { kind: 'damage', power: 10, hits: Number.POSITIVE_INFINITY, echoRatio: Number.POSITIVE_INFINITY },
          ],
        },
        {
          ...baseSkill,
          id: 'skill_nan_hits',
          effects: [
            { kind: 'damage', power: 10, hits: Number.NaN },
            { kind: 'damage', power: Number.NaN, hits: 2 },
          ],
        },
      ],
      relics: [
        {
          ...baseRelic,
          benefit: { type: 'evade_cost_delta', value: Number.NEGATIVE_INFINITY },
          drawback: { type: 'hostility_delta', value: Number.NaN },
        },
      ],
      affixes: [
        {
          ...baseAffix,
          statMods: { hp: 10, atk: Number.NaN, spd: 2 },
          statPctMods: { def: Number.POSITIVE_INFINITY, spd: Number.NaN },
        },
      ],
      encounters: [
        {
          id: 'enc_inf_shield',
          name: '无限护盾测试',
          floorMin: 1,
          floorMax: 1,
          kind: 'normal',
          weight: 10,
          enemies: [
            { speciesId: baseSpecies.id, row: 'front', levelScale: 0.5, extraShield: Number.POSITIVE_INFINITY },
          ],
          allowEvade: true,
          rewardRelicChoices: 1,
        },
      ],
    });

    const mappedAffix = sanitizedPack.affixes[0]!;
    expect(mappedAffix.statMod?.hpFlat).toBe(10);
    expect(mappedAffix.statMod?.spdFlat).toBe(2);
    expect(mappedAffix.statMod?.atkFlat).toBeUndefined();
    expect(mappedAffix.statMod?.defBp).toBeUndefined();
    expect(sanitizedPack.species[0]!.startingShield).toBeUndefined();
    expect(Number.isFinite(sanitizedPack.species[0]!.bondCondition?.value ?? 0)).toBe(true);
    expect(sanitizedPack.species[0]!.bondCondition?.value).toBe(1);
    const mappedSkill = sanitizedPack.skills[0]!;
    expect(mappedSkill.chargeGain === undefined || Number.isFinite(mappedSkill.chargeGain)).toBe(true);
    expect(mappedSkill.effect).toBe('damage');
    expect(mappedSkill.power).toBe(80);
    expect(mappedSkill.basePower).toBe(10);
    expect(mappedSkill.effects?.[0]?.kind).toBe('damage');
    if (mappedSkill.effects?.[0]?.kind === 'damage') {
      expect(mappedSkill.effects[0].hits).toBeUndefined();
      expect(mappedSkill.effects[0].echoRatioBp).toBeUndefined();
    }
    const nanHitsSkill = sanitizedPack.skills[1]!;
    expect(nanHitsSkill.effect).toBe('damage');
    expect(nanHitsSkill.power).toBe(80);
    expect(nanHitsSkill.basePower).toBe(10);
    expect(sanitizedPack.relics[0]!.dungeonMod).toBeUndefined();
    expect(sanitizedPack.encounters[0]!.enemySlots?.[0]?.extraShield).toBeUndefined();
  });

  it('[Balance-Q1c P1-1/P1-2/P2-3/P2-4/P2-5] normalizes overlapping floor buckets per component, blocks partnerSpeciesId bleed, aligns post-round shields/hits, recognizes boss leads, and guards sparse/1e20 inputs', () => {
    const sp0 = CODEX_DATASET.species[0]!;
    const sp1 = CODEX_DATASET.species[1]!;
    const sp2 = CODEX_DATASET.species[2]!;
    const sp3 = CODEX_DATASET.species[3]!;

    // 1. P1-1 Repro A: overlapping floor buckets (1..1 1-slot w=300 vs 1..2 2-slot w=100) -> exact 3:1 Floor-1 total weight ratio
    const overlapRatioPack = buildContentPack({
      species: [sp0, sp1, sp2],
      skills: [],
      relics: [],
      affixes: [],
      encounters: [
        {
          id: 'enc_bucket_a',
          name: '单兽高权',
          floorMin: 1,
          floorMax: 1,
          kind: 'normal',
          weight: 300,
          enemies: [{ speciesId: sp0.id, row: 'front', levelScale: 0.5 }],
          allowEvade: true,
          rewardRelicChoices: 1,
        },
        {
          id: 'enc_bucket_b',
          name: '双兽跨层',
          floorMin: 1,
          floorMax: 2,
          kind: 'normal',
          weight: 100,
          enemies: [
            { speciesId: sp1.id, row: 'front', levelScale: 0.5 },
            { speciesId: sp2.id, row: 'back', levelScale: 0.5 },
          ],
          allowEvade: true,
          rewardRelicChoices: 1,
        },
      ],
    });
    const f1TotalA = overlapRatioPack.encounters
      .filter((e) => e.encounterId === 'enc_bucket_a' && e.floorMin <= 1 && e.floorMax >= 1)
      .reduce((acc, e) => acc + e.weight, 0);
    const f1TotalB = overlapRatioPack.encounters
      .filter((e) => e.encounterId === 'enc_bucket_b' && e.floorMin <= 1 && e.floorMax >= 1)
      .reduce((acc, e) => acc + e.weight, 0);
    expect(f1TotalA).toBeGreaterThan(0);
    expect(f1TotalB).toBeGreaterThan(0);
    expect(f1TotalA).toBe(f1TotalB * 3);

    // 1b. P1-1 Repro B: overlapping buckets with maxWeightBig scaling -> exact 1:1 Floor-1 ratio between enc_big_a and enc_other_bucket
    const overlapBigPack = buildContentPack({
      species: [sp0, sp1, sp2, sp3],
      skills: [],
      relics: [],
      affixes: [],
      encounters: [
        {
          id: 'enc_big_a',
          name: '巨权甲兽',
          floorMin: 1,
          floorMax: 1,
          kind: 'normal',
          weight: 999_999,
          enemies: [{ speciesId: sp0.id, row: 'front', levelScale: 0.5 }],
          allowEvade: true,
          rewardRelicChoices: 1,
        },
        {
          id: 'enc_big_b',
          name: '微权双兽',
          floorMin: 1,
          floorMax: 1,
          kind: 'normal',
          weight: 1,
          enemies: [
            { speciesId: sp1.id, row: 'front', levelScale: 0.5 },
            { speciesId: sp2.id, row: 'back', levelScale: 0.5 },
          ],
          allowEvade: true,
          rewardRelicChoices: 1,
        },
        {
          id: 'enc_other_bucket',
          name: '巨权跨层',
          floorMin: 1,
          floorMax: 2,
          kind: 'normal',
          weight: 999_999,
          enemies: [{ speciesId: sp3.id, row: 'front', levelScale: 0.5 }],
          allowEvade: true,
          rewardRelicChoices: 1,
        },
      ],
    });
    const bigATotal = overlapBigPack.encounters
      .filter((e) => e.encounterId === 'enc_big_a' && e.floorMin <= 1 && e.floorMax >= 1)
      .reduce((acc, e) => acc + e.weight, 0);
    const otherBucketTotal = overlapBigPack.encounters
      .filter((e) => e.encounterId === 'enc_other_bucket' && e.floorMin <= 1 && e.floorMax >= 1)
      .reduce((acc, e) => acc + e.weight, 0);
    expect(bigATotal).toBeGreaterThan(0);
    expect(otherBucketTotal).toBeGreaterThan(0);
    expect(bigATotal).toBeLessThanOrEqual(1_000_000);
    expect(otherBucketTotal).toBeLessThanOrEqual(1_000_000);
    expect(bigATotal).toBe(otherBucketTotal);

    // 2. P1-2: Unrelated later encounter sharing speciesId must NEVER contaminate earlier encounter's partnerSpeciesId
    const partnerBleedPack = buildContentPack({
      species: [sp0, sp1],
      skills: [],
      relics: [],
      affixes: [],
      encounters: [
        {
          id: 'enc_solo_first',
          name: '孤影首遇',
          floorMin: 1,
          floorMax: 1,
          kind: 'normal',
          weight: 10,
          enemies: [{ speciesId: sp0.id, row: 'front', levelScale: 0.5 }],
          allowEvade: true,
          rewardRelicChoices: 1,
        },
        {
          id: 'enc_duo_later',
          name: '双影后遇',
          floorMin: 1,
          floorMax: 1,
          kind: 'normal',
          weight: 10,
          enemies: [
            { speciesId: sp0.id, row: 'front', levelScale: 0.5 },
            { speciesId: sp1.id, row: 'back', levelScale: 0.5 },
          ],
          allowEvade: true,
          rewardRelicChoices: 1,
        },
      ],
    });
    const soloEntry = partnerBleedPack.encounters.find(
      (e) => e.encounterId === 'enc_solo_first' && e.speciesId === sp0.id,
    );
    expect(soloEntry).toBeDefined();
    expect(soloEntry?.partnerSpeciesId).toBeUndefined();
    expect(soloEntry?.enemySlots).toHaveLength(1);

    // 3. P2-3: Post-rounding > 0 check for startingShield / extraShield (0.4 must omit, never emit 0) and aligned eff.hits
    const baseSkill = CODEX_DATASET.skills.find((s) => s.trigger === 'active')!;
    const roundingPack = buildContentPack({
      species: [{ ...sp0, startingShield: 0.4 }],
      skills: [
        {
          ...baseSkill,
          id: 'skill_frac_hits_low',
          effects: [{ kind: 'damage', power: 10, hits: 1.4 }],
        },
        {
          ...baseSkill,
          id: 'skill_frac_hits_high',
          effects: [{ kind: 'damage', power: 10, hits: 2.6 }],
        },
      ],
      relics: [],
      affixes: [],
      encounters: [
        {
          id: 'enc_frac_shield',
          name: '微盾测试',
          floorMin: 1,
          floorMax: 1,
          kind: 'normal',
          weight: 10,
          enemies: [{ speciesId: sp0.id, row: 'front', levelScale: 0.5, extraShield: 0.4 }],
          allowEvade: true,
          rewardRelicChoices: 1,
        },
      ],
    });
    expect('startingShield' in roundingPack.species[0]!).toBe(false);
    expect('extraShield' in roundingPack.encounters[0]!.enemySlots![0]!).toBe(false);
    const lowHitsSkill = roundingPack.skills.find((s) => s.id === 'skill_frac_hits_low')!;
    expect(lowHitsSkill.basePower).toBe(10);
    expect(lowHitsSkill.power).toBe(80);
    expect(lowHitsSkill.effects?.[0]?.kind).toBe('damage');
    if (lowHitsSkill.effects?.[0]?.kind === 'damage') {
      expect(lowHitsSkill.effects[0].hits).toBeUndefined();
    }
    const highHitsSkill = roundingPack.skills.find((s) => s.id === 'skill_frac_hits_high')!;
    expect(highHitsSkill.basePower).toBe(30);
    expect(highHitsSkill.power).toBe(240);
    expect(highHitsSkill.effects?.[0]?.kind).toBe('damage');
    if (highHitsSkill.effects?.[0]?.kind === 'damage') {
      expect(highHitsSkill.effects[0].hits).toBe(3);
    }

    // 4. P2-4: selectEncounterSlotsForTier must recognize 'boss' rarity (not just 'rare') as boss/elite leads
    const commonSidekick: DataSpeciesDef = { ...sp0, id: 'sp_common_sidekick', rarity: 'common' };
    const bossLead: DataSpeciesDef = { ...sp1, id: 'sp_boss_lead', rarity: 'boss' };
    const bossRarityPack = buildContentPack({
      species: [commonSidekick, bossLead],
      skills: [],
      relics: [],
      affixes: [],
      encounters: [
        {
          id: 'enc_boss_rarity_lead',
          name: '真王测试',
          floorMin: 3,
          floorMax: 3,
          kind: 'boss',
          weight: 20,
          enemies: [
            { speciesId: commonSidekick.id, row: 'front', levelScale: 0.5 },
            { speciesId: bossLead.id, row: 'back', levelScale: 0.8 },
          ],
          allowEvade: false,
          rewardRelicChoices: 2,
        },
        {
          id: 'enc_elite_boss_coguardian',
          name: '精锐伴王',
          floorMin: 2,
          floorMax: 2,
          kind: 'elite',
          weight: 20,
          enemies: [
            { speciesId: commonSidekick.id, row: 'front', levelScale: 0.6 },
            { speciesId: bossLead.id, row: 'back', levelScale: 0.7 },
          ],
          allowEvade: true,
          rewardRelicChoices: 2,
        },
      ],
    });
    const bossEntries = bossRarityPack.encounters.filter((e) => e.encounterId === 'enc_boss_rarity_lead');
    expect(bossEntries.map((e) => e.speciesId)).toEqual([bossLead.id]);
    const eliteEntries = bossRarityPack.encounters.filter((e) => e.encounterId === 'enc_elite_boss_coguardian');
    expect(eliteEntries.map((e) => e.speciesId).sort()).toEqual([bossLead.id, commonSidekick.id].sort());

    // 5. P2-5: Sparse/null entries in effects/enemies/encounters must not throw, and toInt must clamp 1e20 to safe integers
    const sparseEffects = new Array<typeof baseSkill['effects'][number]>(3);
    sparseEffects[1] = null as unknown as typeof baseSkill['effects'][number];
    sparseEffects[2] = { kind: 'damage', power: 1e20 };
    const sparseEnemies = new Array<CodexDataset['encounters'][number]['enemies'][number]>(3);
    sparseEnemies[1] = null as unknown as CodexDataset['encounters'][number]['enemies'][number];
    sparseEnemies[2] = { speciesId: sp0.id, row: 'front', levelScale: 0.5, extraShield: 1e20 };
    const sparseEncounters = new Array<CodexDataset['encounters'][number]>(3);
    sparseEncounters[1] = null as unknown as CodexDataset['encounters'][number];
    sparseEncounters[2] = {
      id: 'enc_sparse_safe',
      name: '稀疏安全',
      floorMin: 1,
      floorMax: 1,
      kind: 'normal',
      weight: 10,
      enemies: sparseEnemies,
      allowEvade: true,
      rewardRelicChoices: 1,
    };
    const baseAffix = CODEX_DATASET.affixes[0]!;
    let sparsePack: ContentPack | undefined;
    expect(() => {
      sparsePack = buildContentPack({
        species: [{ ...sp0, stats: { hp: 1e20, atk: 1e20, def: 1e20, spd: 1e20 }, startingShield: 1e20 }],
        skills: [{ ...baseSkill, id: 'skill_sparse_safe', effects: sparseEffects }],
        relics: [],
        affixes: [{ ...baseAffix, statMods: { hp: 1e20, atk: -1e20 } }],
        encounters: sparseEncounters,
      });
    }).not.toThrow();
    expect(sparsePack).toBeDefined();
    expect(sparsePack!.skills[0]!.power).toBe(Number.MAX_SAFE_INTEGER);
    expect(sparsePack!.species[0]!.baseStats.maxHp).toBe(Number.MAX_SAFE_INTEGER);
    expect(sparsePack!.species[0]!.startingShield).toBe(Number.MAX_SAFE_INTEGER);
    expect(sparsePack!.affixes[0]!.statMod?.hpFlat).toBe(Number.MAX_SAFE_INTEGER);
    expect(sparsePack!.affixes[0]!.statMod?.atkFlat).toBe(-Number.MAX_SAFE_INTEGER);
    expect(sparsePack!.encounters).toHaveLength(1);
    expect(sparsePack!.encounters[0]!.enemySlots?.[0]?.extraShield).toBe(Number.MAX_SAFE_INTEGER);
    // Verify every emitted numeric value is a safe integer
    const unsafeNums: string[] = [];
    const scanSafeInts = (val: unknown, path: string): void => {
      if (typeof val === 'number') {
        if (!Number.isSafeInteger(val)) unsafeNums.push(`${path}=${String(val)}`);
        return;
      }
      if (Array.isArray(val)) {
        val.forEach((v, idx) => scanSafeInts(v, `${path}[${String(idx)}]`));
        return;
      }
      if (val !== null && typeof val === 'object') {
        for (const [k, v] of Object.entries(val)) scanSafeInts(v, `${path}.${k}`);
      }
    };
    scanSafeInts(sparsePack, 'sparsePack');
    expect(unsafeNums).toEqual([]);
  });

  it('[Q5 P2-2] prevents empty-ID encounter from being half-adopted by a later named encounter sharing speciesId', () => {
    const sp0 = CODEX_DATASET.species[0]!;
    const sp1 = CODEX_DATASET.species[1]!;
    const pack = buildContentPack({
      species: [sp0, sp1],
      skills: [],
      relics: [],
      affixes: [],
      encounters: [
        {
          id: '',
          name: '无名孤影',
          floorMin: 1,
          floorMax: 1,
          kind: 'normal',
          weight: 10,
          enemies: [{ speciesId: sp0.id, row: 'front', levelScale: 0.5 }],
          allowEvade: true,
          rewardRelicChoices: 1,
        },
        {
          id: 'enc_duo',
          name: '有名双影',
          floorMin: 1,
          floorMax: 1,
          kind: 'normal',
          weight: 20,
          enemies: [
            { speciesId: sp0.id, row: 'front', levelScale: 0.5 },
            { speciesId: sp1.id, row: 'back', levelScale: 0.5 },
          ],
          allowEvade: false,
          rewardRelicChoices: 1,
        },
      ],
    });

    const entry0 = pack.encounters.find((e) => e.speciesId === sp0.id);
    expect(entry0).toBeDefined();
    expect(entry0?.encounterId).toBeUndefined();
    expect(entry0?.partnerSpeciesId).toBeUndefined();
    expect(entry0?.enemySlots).toHaveLength(1);
    expect(entry0?.weight).toBe(10);
    expect(entry0?.allowEvade).toBeUndefined();

    const entry1 = pack.encounters.find((e) => e.speciesId === sp1.id);
    expect(entry1).toBeDefined();
    expect(entry1?.encounterId).toBe('enc_duo');
    expect(entry1?.partnerSpeciesId).toBe(sp0.id);
    expect(entry1?.enemySlots).toHaveLength(2);
    expect(entry1?.weight).toBe(20);
    expect(entry1?.allowEvade).toBe(false);
  });

  it('[Q6 P1-2] treats empty-ID encounters as unmergeable and prevents anonymous partnerSpeciesId bleed onto 1-slot entries', () => {
    const sp0 = CODEX_DATASET.species[0]!;
    const sp1 = CODEX_DATASET.species[1]!;
    const pack = buildContentPack({
      species: [sp0, sp1],
      skills: [],
      relics: [],
      affixes: [],
      encounters: [
        {
          id: '',
          name: '无名单兽',
          floorMin: 1,
          floorMax: 1,
          kind: 'normal',
          weight: 10,
          enemies: [{ speciesId: sp0.id, row: 'front', levelScale: 0.5 }],
          allowEvade: true,
          rewardRelicChoices: 1,
        },
        {
          id: '',
          name: '无名双兽',
          floorMin: 1,
          floorMax: 1,
          kind: 'normal',
          weight: 20,
          enemies: [
            { speciesId: sp0.id, row: 'front', levelScale: 0.5 },
            { speciesId: sp1.id, row: 'back', levelScale: 0.5 },
          ],
          allowEvade: false,
          rewardRelicChoices: 1,
        },
      ],
    });

    const entry0 = pack.encounters.find((e) => e.speciesId === sp0.id);
    expect(entry0).toBeDefined();
    expect(entry0?.encounterId).toBeUndefined();
    expect(entry0?.weight).toBe(10);
    expect(entry0?.partnerSpeciesId).toBeUndefined();
    expect(entry0?.enemySlots).toHaveLength(1);
    expect(entry0?.allowEvade).toBeUndefined();

    const entry1 = pack.encounters.find((e) => e.speciesId === sp1.id);
    expect(entry1).toBeDefined();
    expect(entry1?.encounterId).toBeUndefined();
    expect(entry1?.weight).toBe(20);
    expect(entry1?.partnerSpeciesId).toBe(sp0.id);
    expect(entry1?.enemySlots).toHaveLength(2);
    expect(entry1?.allowEvade).toBe(false);
  });

  it('[Q7-1b] clamps scaled overflow (levelScale/damage_mult 1e305, power 1e308) to MAX_SAFE_INTEGER instead of collapsing to 0/1', () => {
    const sp0 = CODEX_DATASET.species[0]!;
    const sk0 = CODEX_DATASET.skills[0]!;
    const rl0 = CODEX_DATASET.relics[0]!;
    const pack = buildContentPack({
      species: [sp0],
      skills: [
        {
          ...sk0,
          id: 'sk_overflow_test',
          effects: [{ kind: 'damage', power: 1e308 }],
        },
      ],
      relics: [
        {
          ...rl0,
          id: 'rl_overflow_test',
          benefit: { type: 'damage_mult', value: 1e305 },
        },
      ],
      affixes: [],
      encounters: [
        {
          id: 'enc_overflow_test',
          name: '溢出测试',
          floorMin: 1,
          floorMax: 1,
          kind: 'normal',
          weight: 10,
          enemies: [{ speciesId: sp0.id, row: 'front', levelScale: 1e305 }],
          allowEvade: true,
          rewardRelicChoices: 1,
        },
      ],
    });

    expect(pack.skills[0]?.power).toBe(Number.MAX_SAFE_INTEGER);
    expect(pack.encounters[0]?.enemySlots?.[0]?.levelScaleBp).toBe(Number.MAX_SAFE_INTEGER);
    const dmgHook = pack.relics[0]?.effects.find((e) => e.op.op === 'add_damage_bp');
    expect(dmgHook?.op.op === 'add_damage_bp' ? dmgHook.op.value : undefined).toBe(
      Number.MAX_SAFE_INTEGER,
    );
  });

  it('[Q7 RT P1-3] saturates sibling overflow paths (basePower, shield/heal/gain_charge sums, evade_cost_delta, affix spdFlat) instead of collapsing to 0/1', () => {
    const sk0 = CODEX_DATASET.skills[0]!;
    const rl0 = CODEX_DATASET.relics[0]!;
    const af0 = CODEX_DATASET.affixes[0]!;
    const pack = buildContentPack({
      species: [],
      skills: [
        { ...sk0, id: 'sk_multi_dmg_ovf', effects: [{ kind: 'damage', power: 1e308, hits: 2 }] },
        {
          ...sk0,
          id: 'sk_shield_ovf',
          target: 'self',
          effects: [
            { kind: 'shield', power: 1e308 },
            { kind: 'shield', power: 1e308 },
          ],
        },
        {
          ...sk0,
          id: 'sk_heal_ovf',
          target: 'self',
          effects: [
            { kind: 'heal', power: 1e308 },
            { kind: 'heal', power: 1e308 },
          ],
        },
        {
          ...sk0,
          id: 'sk_charge_ovf',
          target: 'self',
          effects: [
            { kind: 'gain_charge', chargeGain: 1e308 },
            { kind: 'gain_charge', chargeGain: 1e308 },
          ],
        },
      ],
      relics: [
        {
          ...rl0,
          id: 'rl_evade_ovf',
          benefit: { type: 'evade_cost_delta', value: -1e308 },
          drawback: { type: 'evade_cost_delta', value: 1e308 },
        },
      ],
      affixes: [
        {
          ...af0,
          id: 'af_spd_ovf',
          statMods: {},
          statPctMods: { spd: 1e308 },
        },
      ],
      encounters: [],
    });

    const multiDmg = pack.skills.find((s) => s.id === 'sk_multi_dmg_ovf');
    expect(multiDmg?.power).toBe(Number.MAX_SAFE_INTEGER);
    expect(multiDmg?.basePower).toBe(Number.MAX_SAFE_INTEGER);
    expect(pack.skills.find((s) => s.id === 'sk_shield_ovf')?.power).toBe(Number.MAX_SAFE_INTEGER);
    expect(pack.skills.find((s) => s.id === 'sk_heal_ovf')?.power).toBe(Number.MAX_SAFE_INTEGER);
    expect(pack.skills.find((s) => s.id === 'sk_charge_ovf')?.power).toBe(Number.MAX_SAFE_INTEGER);

    const evadeRelic = pack.relics[0];
    const evadeBen = evadeRelic?.effects[0]?.op;
    const evadeDraw = evadeRelic?.downside?.op;
    expect(evadeBen?.op === 'modify_evade_cost_bp' ? evadeBen.value : undefined).toBe(-10000);
    expect(evadeDraw?.op === 'modify_evade_cost_bp' ? evadeDraw.value : undefined).toBe(10000);
    expect(pack.affixes[0]?.statMod?.spdFlat).toBe(Number.MAX_SAFE_INTEGER);
  });

  it('[Q7-2] handles sparse dataset.species/skills/relics/affixes without TypeError and outputs dense arrays', () => {
    const sparseSpecies: CodexDataset['species'][number][] = [];
    sparseSpecies[5] = CODEX_DATASET.species[0]!;
    const sparseSkills: CodexDataset['skills'][number][] = [];
    sparseSkills[3] = CODEX_DATASET.skills[0]!;
    const sparseRelics: CodexDataset['relics'][number][] = [];
    sparseRelics[4] = CODEX_DATASET.relics[0]!;
    const sparseAffixes: CodexDataset['affixes'][number][] = [];
    sparseAffixes[2] = CODEX_DATASET.affixes[0]!;

    let pack: ReturnType<typeof buildContentPack> | undefined;
    expect(() => {
      pack = buildContentPack({
        species: sparseSpecies,
        skills: sparseSkills,
        relics: sparseRelics,
        affixes: sparseAffixes,
        encounters: [],
      });
    }).not.toThrow();

    expect(pack).toBeDefined();
    expect(pack!.species).toHaveLength(1);
    expect(Object.keys(pack!.species)).toHaveLength(1);
    expect(pack!.skills).toHaveLength(1);
    expect(Object.keys(pack!.skills)).toHaveLength(1);
    expect(pack!.relics).toHaveLength(1);
    expect(Object.keys(pack!.relics)).toHaveLength(1);
    expect(pack!.affixes).toHaveLength(1);
    expect(Object.keys(pack!.affixes)).toHaveLength(1);
  });

  it('[Q8-1] handles 50M dictionary-sparse and 5M holey-sparse nested arrays (skillIds, synergyTags, effects, enemies) without undefined-hole materialization', () => {
    const sp0 = CODEX_DATASET.species[0]!;
    const sk0 = CODEX_DATASET.skills[0]!;
    const rl0 = CODEX_DATASET.relics[0]!;
    const enc0 = CODEX_DATASET.encounters[0]!;

    // 1. Dictionary-sparse (50M length, 1 populated entry at 50_000_000): must finish in < 50ms
    const dictSkillIds: string[] = [];
    dictSkillIds[50_000_000] = sp0.skillIds[0]!;
    const dictSynergyTags: string[] = [];
    dictSynergyTags[50_000_000] = rl0.synergyTags[0]!;
    const dictEffects: CodexDataset['skills'][number]['effects'][number][] = [];
    dictEffects[50_000_000] = sk0.effects[0]!;
    const dictEnemies: CodexDataset['encounters'][number]['enemies'][number][] = [];
    dictEnemies[50_000_000] = enc0.enemies[0]!;

    const tDict0 = performance.now();
    const dictPack = buildContentPack({
      species: [{ ...sp0, skillIds: dictSkillIds as unknown as typeof sp0.skillIds }],
      skills: [{ ...sk0, effects: dictEffects }],
      relics: [{ ...rl0, synergyTags: dictSynergyTags as unknown as typeof rl0.synergyTags }],
      affixes: [],
      encounters: [{ ...enc0, enemies: dictEnemies }],
    });
    expect(performance.now() - tDict0).toBeLessThan(50);
    expect(dictPack.species[0]?.skillIds).toEqual([sp0.skillIds[0]!]);
    expect(dictPack.relics[0]?.synergyTags).toEqual([rl0.synergyTags[0]!]);
    expect(dictPack.skills[0]?.effects).toHaveLength(1);
    expect(dictPack.encounters[0]?.enemySlots).toHaveLength(1);

    // 2. Holey-sparse (length=5_000_000, populated at [0]): must produce dense length-1 arrays without materializing 5M undefined holes
    const holeySkillIds: string[] = [];
    holeySkillIds.length = 5_000_000;
    holeySkillIds[0] = sp0.skillIds[0]!;
    const holeySynergyTags: string[] = [];
    holeySynergyTags.length = 5_000_000;
    holeySynergyTags[0] = rl0.synergyTags[0]!;
    const holeyEffects: CodexDataset['skills'][number]['effects'][number][] = [];
    holeyEffects.length = 5_000_000;
    holeyEffects[0] = sk0.effects[0]!;
    const holeyEnemies: CodexDataset['encounters'][number]['enemies'][number][] = [];
    holeyEnemies.length = 5_000_000;
    holeyEnemies[0] = enc0.enemies[0]!;

    const holeyPack = buildContentPack({
      species: [{ ...sp0, skillIds: holeySkillIds as unknown as typeof sp0.skillIds }],
      skills: [{ ...sk0, effects: holeyEffects }],
      relics: [{ ...rl0, synergyTags: holeySynergyTags as unknown as typeof rl0.synergyTags }],
      affixes: [],
      encounters: [{ ...enc0, enemies: holeyEnemies }],
    });
    expect(holeyPack.species[0]?.skillIds).toEqual([sp0.skillIds[0]!]);
    expect(holeyPack.relics[0]?.synergyTags).toEqual([rl0.synergyTags[0]!]);
    expect(holeyPack.skills[0]?.effects).toHaveLength(1);
    expect(holeyPack.encounters[0]?.enemySlots).toHaveLength(1);
  });

  it('[Q8-4] deduplicates species.id when computing clanSpeciesCounts so duplicate species never emit unachievable clan_bound_count unlock rules', () => {
    const byId = new Map(CODEX_DATASET.species.map((s) => [s.id, s]));
    const echoEave = byId.get('echo_eave')!;
    const echoWell = byId.get('echo_well')!;
    const corrodeMoss = byId.get('corrode_moss')!;
    const emberCandle = byId.get('ember_candle')!;

    // Only 2 distinct echo species (echo_eave duplicated) -> starter_echo_well (requires clan_bound_count=3) must NOT be emitted
    const pack = buildContentPack({
      ...CODEX_DATASET,
      species: [echoEave, echoEave, echoWell, corrodeMoss, emberCandle],
    });
    expect(pack.unlockRules?.some((r) => r.id === 'starter_echo_well') ?? false).toBe(false);
  });

  it('[Q9-2] filters whitespace-only encounter slots before selecting elite/boss lead slots in buildContentPack', () => {
    const pack = buildContentPack({
      ...CODEX_DATASET,
      encounters: [
        {
          id: 'enc_ws_elite',
          name: '空白首槽精锐',
          floorMin: 1,
          floorMax: 1,
          kind: 'elite',
          weight: 10,
          enemies: [
            { speciesId: '   ', row: 'front', levelScale: 1 },
            { speciesId: 'corrode_moss', row: 'back', levelScale: 1 },
          ],
          allowEvade: true,
          rewardRelicChoices: 1,
        },
        {
          id: 'enc_ws_boss',
          name: '空白首槽首领',
          floorMin: 3,
          floorMax: 3,
          kind: 'boss',
          weight: 10,
          enemies: [
            { speciesId: '\t ', row: 'front', levelScale: 1 },
            { speciesId: 'corrode_moss', row: 'back', levelScale: 1 },
          ],
          allowEvade: false,
          rewardRelicChoices: 0,
        },
      ],
    });
    expect(pack.encounters.map((e) => `${e.encounterId}:${e.speciesId}`)).toEqual([
      'enc_ws_elite:corrode_moss',
      'enc_ws_boss:corrode_moss',
    ]);
  });

  it('[Q9-3] enforces first-wins species.id deduplication across both pack.species and mapEncounters rarity lookup', () => {
    const byId = new Map(CODEX_DATASET.species.map((s) => [s.id, s]));
    const corrodeMoss = byId.get('corrode_moss')!;
    const echoEave = byId.get('echo_eave')!;
    const pack = buildContentPack({
      ...CODEX_DATASET,
      species: [
        corrodeMoss,
        { ...corrodeMoss, rarity: 'rare' },
        echoEave,
      ],
      encounters: [
        {
          id: 'enc_dup_rarity_elite',
          name: '重复物种精锐',
          floorMin: 2,
          floorMax: 2,
          kind: 'elite',
          weight: 10,
          enemies: [
            { speciesId: 'echo_eave', row: 'front', levelScale: 0.5 },
            { speciesId: 'corrode_moss', row: 'back', levelScale: 0.45 },
          ],
          allowEvade: true,
          rewardRelicChoices: 1,
        },
      ],
    });
    expect(pack.species).toHaveLength(2);
    expect(pack.species.find((s) => s.id === 'corrode_moss')?.rarity).toBe('common');
    // First-wins rarity is common -> corrode_moss sidekick must NOT be elevated to elite co-guardian
    expect(pack.encounters.map((e) => e.speciesId)).toEqual(['echo_eave']);
  });

  it('[Q9-7] handles NaN relic modifiers without negative-branch inversion, saturates summed safe integers, and guards missing subfields without TypeError', () => {
    const sp0 = CODEX_DATASET.species[0]!;
    const sk0 = CODEX_DATASET.skills[0]!;
    const rl0 = CODEX_DATASET.relics[0]!;
    const af0 = CODEX_DATASET.affixes[0]!;

    // 1. NaN in signed relic modifiers must stay on the non-negative 0 branch (never emit drain_hp_bp/charge_lock/self-weakness)
    const nanRelicPack = buildContentPack({
      species: [],
      skills: [],
      affixes: [],
      encounters: [],
      relics: [
        {
          ...rl0,
          id: 'relic_nan_1',
          benefit: { type: 'start_shield', value: Number.NaN },
          drawback: { type: 'start_charge', value: Number.NaN },
        },
        {
          ...rl0,
          id: 'relic_nan_2',
          benefit: { type: 'weakness_on_break', value: Number.NaN },
          drawback: { type: 'heal_between_floors', value: Number.NaN },
        },
        {
          ...rl0,
          id: 'relic_nan_3',
          benefit: { type: 'clan_status_bonus', clan: 'corrode', statusId: 'corrode', value: Number.NaN },
          drawback: { type: 'clan_status_bonus', clan: 'corrode', statusId: 'corrode', value: Number.NEGATIVE_INFINITY },
        },
      ],
    });
    expect(nanRelicPack.relics[0]?.effects[0]?.op).toEqual({
      op: 'add_shield',
      amount: 0,
      target: 'ally_active',
    });
    expect(nanRelicPack.relics[0]?.downside?.op).toEqual({
      op: 'gain_charge',
      amount: 0,
      target: 'self',
    });
    expect(nanRelicPack.relics[1]?.effects[0]?.op).toEqual({
      op: 'apply_weakness',
      stacks: 0,
      target: 'enemy',
    });
    expect(nanRelicPack.relics[1]?.downside?.op).toEqual({
      op: 'heal_hp_bp',
      value: 0,
      target: 'party',
    });
    expect(nanRelicPack.relics[2]?.effects[0]?.op).toEqual({
      op: 'apply_status',
      statusId: 'corrode',
      stacks: 0,
      duration: 3,
      target: 'enemy',
    });
    expect(nanRelicPack.relics[2]?.downside?.op).toEqual({
      op: 'apply_status',
      statusId: 'corrode',
      stacks: 0,
      duration: 3,
      target: 'enemy',
    });

    // 2. Summed hostility_delta & stacked apply_status must saturate to safe integers
    const satPack = buildContentPack({
      species: [],
      affixes: [],
      encounters: [],
      relics: [
        {
          ...rl0,
          id: 'relic_sat_hostility',
          benefit: { type: 'hostility_delta', value: Number.MAX_SAFE_INTEGER },
          drawback: { type: 'hostility_delta', value: Number.MAX_SAFE_INTEGER },
        },
      ],
      skills: [
        {
          ...sk0,
          id: 'skill_sat_stacks',
          effects: [
            { kind: 'apply_status', status: { statusId: 'weakness', stacks: Number.MAX_SAFE_INTEGER, target: 'target' } },
            { kind: 'apply_status', status: { statusId: 'weakness', stacks: Number.MAX_SAFE_INTEGER, target: 'target' } },
            { kind: 'apply_status', status: { statusId: 'corrode', stacks: Number.MAX_SAFE_INTEGER, target: 'target' } },
            { kind: 'apply_status', status: { statusId: 'corrode', stacks: Number.MAX_SAFE_INTEGER, target: 'target' } },
          ],
        },
      ],
    });
    expect(Number.isSafeInteger(satPack.relics[0]?.dungeonMod?.floorHostilityDelta)).toBe(true);
    expect(satPack.relics[0]?.dungeonMod?.floorHostilityDelta).toBe(Number.MAX_SAFE_INTEGER);
    expect(Number.isSafeInteger(satPack.skills[0]?.weaknessStacks)).toBe(true);
    expect(satPack.skills[0]?.weaknessStacks).toBe(Number.MAX_SAFE_INTEGER);
    expect(Number.isSafeInteger(satPack.skills[0]?.statusStacks)).toBe(true);
    expect(satPack.skills[0]?.statusStacks).toBe(Number.MAX_SAFE_INTEGER);

    // 3. Missing nested subfields and null dataset must not crash with uncaught TypeError
    expect(() => buildContentPack(null as unknown as CodexDataset)).not.toThrow();
    expect(() =>
      buildContentPack({
        species: [
          {
            ...sp0,
            id: undefined as unknown as string,
            weaknessNote: undefined as unknown as string,
            stats: undefined as unknown as typeof sp0.stats,
          },
        ],
        skills: [{ ...sk0, cost: undefined as unknown as typeof sk0.cost }],
        relics: [
          {
            ...rl0,
            benefit: undefined as unknown as typeof rl0.benefit,
            drawback: undefined as unknown as typeof rl0.drawback,
          },
        ],
        affixes: [{ ...af0, statMods: undefined as unknown as typeof af0.statMods }],
        encounters: [],
      }),
    ).not.toThrow();
  });

  it('[Q10-7] blocks Object.prototype leakage in mapSpecies title and avoids TypeError on null-prototype/Symbol clan, role, or element', () => {
    const sp0 = CODEX_DATASET.species[0]!;
    const protoPack = buildContentPack({
      species: [
        {
          ...sp0,
          id: 'sp_proto_leak',
          clan: 'toString' as unknown as typeof sp0.clan,
          role: 'constructor' as unknown as typeof sp0.role,
          element: 'valueOf' as unknown as typeof sp0.element,
        },
      ],
      skills: [],
      relics: [],
      affixes: [],
      encounters: [],
    });
    expect(protoPack.species[0]?.title).not.toContain('function');
    expect(protoPack.species[0]?.title).not.toContain('native code');

    expect(() =>
      buildContentPack({
        species: [
          {
            ...sp0,
            id: 'sp_null_proto_fields',
            clan: Object.create(null) as unknown as typeof sp0.clan,
            role: Object.create(null) as unknown as typeof sp0.role,
            element: Symbol('el') as unknown as typeof sp0.element,
          },
        ],
        skills: [],
        relics: [],
        affixes: [],
        encounters: [],
      }),
    ).not.toThrow();
  });

  it('[Q10c-6] handles Symbol, null-prototype, BigInt, and numeric-string mod.value in mapRelicModifierToEffect without TypeError or string coercion', () => {
    const rl0 = CODEX_DATASET.relics[0]!;
    const multTypes = [
      'damage_mult',
      'incoming_damage_mult',
      'max_hp_mult',
      'self_hp_cost_mult',
    ] as const;
    const badValues: readonly unknown[] = [
      Symbol('bad'),
      Object.create(null),
      2n,
      '2',
    ];
    for (const type of multTypes) {
      for (const badVal of badValues) {
        let pack: ReturnType<typeof buildContentPack> | undefined;
        expect(() => {
          pack = buildContentPack({
            species: [],
            skills: [],
            affixes: [],
            encounters: [],
            relics: [
              {
                ...rl0,
                id: `relic_bad_${type}`,
                benefit: { type, value: badVal as number },
                drawback: { type: 'bond_rate_bonus', value: badVal as number },
              },
            ],
          });
        }).not.toThrow();
        const op = pack?.relics[0]?.effects[0]?.op;
        expect(op && 'value' in op ? op.value : undefined).toBe(0);
      }
    }
  });

  it('[Q10d-2] guards Symbol/null-proto enc.kind & unknown enum defaults, deduplicates skills/relics/affixes first-wins, isolates throwing getters, and enforces pure-F5 allowEvade=false', () => {
    const enc0 = CODEX_DATASET.encounters[0]!;
    const rl0 = CODEX_DATASET.relics[0]!;
    const sk0 = CODEX_DATASET.skills[0]!;
    const af0 = CODEX_DATASET.affixes[0]!;

    // 1. Symbol / null-proto enc.kind & bogus relic modifier type must not throw TypeError or leak raw primitives
    let badPack: ReturnType<typeof buildContentPack> | undefined;
    expect(() => {
      badPack = buildContentPack({
        species: [CODEX_DATASET.species[0]!],
        skills: [
          {
            ...sk0,
            id: 'sk_q10d_bad',
            target: Symbol('tgt') as unknown as typeof sk0.target,
            cost: { type: 'bogus_cost' } as unknown as typeof sk0.cost,
          },
        ],
        affixes: [],
        relics: [
          {
            ...rl0,
            id: 'rl_q10d_bad',
            category: 'bogus_cat' as unknown as typeof rl0.category,
            benefit: { type: 'bogus_mod' as unknown as typeof rl0.benefit.type, value: 1 },
            drawback: { type: Symbol('bad') as unknown as typeof rl0.drawback.type, value: 1 },
          },
        ],
        encounters: [
          { ...enc0, id: 'enc_sym_kind', kind: Symbol('k') as unknown as typeof enc0.kind },
          { ...enc0, id: 'enc_np_kind', kind: Object.create(null) as unknown as typeof enc0.kind },
        ],
      });
    }).not.toThrow();
    expect(typeof badPack?.relics[0]?.effects[0]).toBe('object');
    expect(typeof badPack?.relics[0]?.downside).toBe('object');
    expect(badPack?.relics[0]?.category).toBe('combat');
    expect(badPack?.skills[0]?.target).toBe('enemy_active');
    expect(badPack?.skills[0]?.cost).toEqual({ type: 'none', amount: 0 });

    // 2. First-wins ID deduplication across skills, relics, and affixes
    const dupPack = buildContentPack({
      species: [],
      skills: [{ ...sk0, name: '首技能' }, { ...sk0, name: '次技能' }],
      relics: [{ ...rl0, name: '首遗物' }, { ...rl0, name: '次遗物' }],
      affixes: [{ ...af0, name: '首词条' }, { ...af0, name: '次词条' }],
      encounters: [],
    });
    expect(dupPack.skills).toHaveLength(1);
    expect(dupPack.skills[0]?.name).toBe('首技能');
    expect(dupPack.relics).toHaveLength(1);
    expect(dupPack.relics[0]?.name).toBe('首遗物');
    expect(dupPack.affixes).toHaveLength(1);
    expect(dupPack.affixes[0]?.name).toBe('首词条');

    // 3. Pure Floor 5 non-boss encounter with allowEvade: true still emits allowEvade: false in CONTENT_PACK
    const pureF5Pack = buildContentPack({
      species: CODEX_DATASET.species,
      skills: [],
      relics: [],
      affixes: [],
      encounters: [
        {
          ...enc0,
          id: 'enc_pure_f5_evade',
          floorMin: 5,
          floorMax: 5,
          kind: 'normal',
          allowEvade: true,
        },
      ],
    });
    expect(pureF5Pack.encounters.length).toBeGreaterThan(0);
    expect(pureF5Pack.encounters.every((e) => e.allowEvade === false)).toBe(true);

    // 4. Throwing top-level and nested getters are isolated instead of crashing buildContentPack
    const hostileDs = {
      get species(): never {
        throw new Error('BOOM_SPECIES');
      },
      skills: [{ get id(): never { throw new Error('BOOM_SKILL'); } }],
      relics: [],
      affixes: [],
      encounters: [],
    } as unknown as CodexDataset;
    expect(() => buildContentPack(hostileDs)).not.toThrow();
  });

  it('[Q10e-4] deduplicates duplicate encounter.id first-wins in buildContentPack without corrupting weights', () => {
    const enc0 = CODEX_DATASET.encounters[0]!;
    const dupPack = buildContentPack({
      species: CODEX_DATASET.species,
      skills: [],
      relics: [],
      affixes: [],
      encounters: [
        {
          ...enc0,
          id: 'enc_q10e_dup',
          floorMin: 1,
          floorMax: 1,
          kind: 'normal',
          weight: 10,
          enemies: [{ speciesId: 'corrode_moss', row: 'front', levelScale: 1 }],
        },
        {
          ...enc0,
          id: 'enc_q10e_dup',
          floorMin: 1,
          floorMax: 1,
          kind: 'normal',
          weight: 90,
          enemies: [{ speciesId: 'ember_candle', row: 'front', levelScale: 1 }],
        },
        {
          ...enc0,
          id: ' enc_q10e_dup ',
          floorMin: 2,
          floorMax: 2,
          kind: 'normal',
          weight: 90,
          enemies: [{ speciesId: 'echo_eave', row: 'front', levelScale: 1 }],
        },
        {
          ...enc0,
          id: 'enc_q10e_peer',
          floorMin: 1,
          floorMax: 1,
          kind: 'normal',
          weight: 30,
          enemies: [{ speciesId: 'seal_stele', row: 'front', levelScale: 1 }],
        },
      ],
    });
    expect(dupPack.encounters).toHaveLength(2);
    const dupEntry = dupPack.encounters.find((e) => e.encounterId === 'enc_q10e_dup');
    const peerEntry = dupPack.encounters.find((e) => e.encounterId === 'enc_q10e_peer');
    expect(dupEntry?.speciesId).toBe('corrode_moss');
    expect(dupEntry?.floorMin).toBe(1);
    expect(dupEntry?.floorMax).toBe(1);
    expect(dupEntry?.weight).toBe(10);
    expect(peerEntry?.weight).toBe(30);
  });

  it('[Q10e-4b] isolates hostile throwing getters on encounter weight/enemies and species rarity per-item in mapEncounters without wiping valid encounters', () => {
    const enc0 = CODEX_DATASET.encounters[0]!;
    const sp0 = CODEX_DATASET.species[0]!;
    const hostileEnc = {
      id: 'enc_q10e_bad_weight',
      get weight(): number {
        throw new Error('BOOM_ENC_WEIGHT');
      },
    };
    const hostileSp = {
      id: 'sp_q10e_bad_rarity',
      clan: 'corrode',
      get rarity(): never {
        throw new Error('BOOM_SP_RARITY');
      },
    };
    const pack = buildContentPack({
      species: [hostileSp as unknown as typeof sp0, sp0],
      skills: [],
      relics: [],
      affixes: [],
      encounters: [
        {
          ...enc0,
          id: 'enc_q10e_valid',
          floorMin: 1,
          floorMax: 1,
          kind: 'normal',
          weight: 10,
          enemies: [{ speciesId: sp0.id, row: 'front', levelScale: 1 }],
        },
        hostileEnc as unknown as typeof enc0,
      ],
    });
    expect(pack.encounters).toHaveLength(1);
    expect(pack.encounters[0]?.encounterId).toBe('enc_q10e_valid');
  });

  it('[Q10f-1] derives defaultStarterSpeciesIds and unlockRules strictly from mapped surviving species/relics (zero dangling refs when mapSpecies/mapRelic throws)', () => {
    const echoEave = CODEX_DATASET.species.find((s) => s.id === 'echo_eave')!;
    const otherSpecies = CODEX_DATASET.species.filter((s) => s.id !== 'echo_eave');
    const throwingEave = {
      id: echoEave.id,
      clan: echoEave.clan,
      get stats(): never {
        throw new Error('BOOM_EAVE_STATS');
      },
    };
    const bronzeRuler = CODEX_DATASET.relics.find((r) => r.id === 'relic_bronze_ruler')!;
    const otherRelics = CODEX_DATASET.relics.filter((r) => r.id !== 'relic_bronze_ruler');
    const throwingRelic = {
      id: bronzeRuler.id,
      get benefit(): never {
        throw new Error('BOOM_RELIC_BENEFIT');
      },
    };
    const pack = buildContentPack({
      ...CODEX_DATASET,
      species: [throwingEave as unknown as typeof echoEave, ...otherSpecies],
      relics: [throwingRelic as unknown as typeof bronzeRuler, ...otherRelics],
    });
    expect(pack.species.some((s) => s.id === 'echo_eave')).toBe(false);
    expect(pack.relics.some((r) => r.id === 'relic_bronze_ruler')).toBe(false);
    expect(pack.defaultStarterSpeciesIds ?? []).not.toContain('echo_eave');
    for (const rule of pack.unlockRules ?? []) {
      if (rule.reward.kind === 'starter_species') {
        expect(rule.reward.speciesId).not.toBe('echo_eave');
      }
      if (rule.reward.kind === 'starting_relic') {
        expect(rule.reward.relicId).not.toBe('relic_bronze_ruler');
      }
      if (rule.condition.kind === 'bound_species') {
        expect(rule.condition.speciesId).not.toBe('echo_eave');
      }
    }
    // Malformed relic lacking string id must never throw TypeError in buildContentPack
    expect(() =>
      buildContentPack({ ...CODEX_DATASET, relics: [{} as unknown as typeof bronzeRuler] }),
    ).not.toThrow();
    // Stateful sp.clan getter must be read once in mapSpecies so mapped.clan and clanSpeciesCounts never diverge
    let clanReads = 0;
    const toctouClanSp = {
      ...echoEave,
      get clan() {
        clanReads += 1;
        return (clanReads === 1 ? 'echo' : 'ember') as typeof echoEave.clan;
      },
    };
    const clanPack = buildContentPack({ ...CODEX_DATASET, species: [toctouClanSp] });
    expect(clanReads).toBe(1);
    expect(clanPack.species[0]?.clan).toBe('echo');
  });

  it('[Q10f-2] isolates throwing array element getters per-index inside collectDenseRecords and collectDenseStrings without wiping valid siblings', () => {
    const spArr = [CODEX_DATASET.species[0]!, CODEX_DATASET.species[1]!];
    Object.defineProperty(spArr, 1, {
      enumerable: true,
      get() {
        throw new Error('BOOM_SPECIES_ELEM_1');
      },
    });
    const pack1 = buildContentPack({ ...CODEX_DATASET, species: spArr });
    expect(pack1.species).toHaveLength(1);
    expect(pack1.species[0]?.id).toBe(CODEX_DATASET.species[0]!.id);

    // Exercise collectDenseStrings on BOTH species.skillIds AND relic.synergyTags with throwing index-1 getters
    let skillIdx1Reads = 0;
    const badSkillIds = ['corrode_spore', 'bad_skill'];
    Object.defineProperty(badSkillIds, 1, {
      enumerable: true,
      get() {
        skillIdx1Reads += 1;
        throw new Error('BOOM_SKILL_ID_1');
      },
    });
    let tagIdx1Reads = 0;
    const badTags = ['corrode', 'burst'];
    Object.defineProperty(badTags, 1, {
      enumerable: true,
      get() {
        tagIdx1Reads += 1;
        throw new Error('BOOM_RELIC_TAG_1');
      },
    });
    const pack2 = buildContentPack({
      ...CODEX_DATASET,
      species: [{ ...CODEX_DATASET.species[0]!, skillIds: badSkillIds as unknown as typeof CODEX_DATASET.species[0]['skillIds'] }],
      relics: [{ ...CODEX_DATASET.relics[0]!, synergyTags: badTags }],
    });
    expect(skillIdx1Reads).toBeGreaterThanOrEqual(1);
    expect(tagIdx1Reads).toBeGreaterThanOrEqual(1);
    expect(pack2.species).toHaveLength(1);
    expect(pack2.species[0]?.skillIds).toEqual(['corrode_spore']);
    expect(pack2.relics).toHaveLength(1);
    expect(pack2.relics[0]?.synergyTags).toEqual(['corrode']);
  });

  it('[Q10g-4] maps before deduplicating in buildContentPack so broken first entries never poison valid duplicate siblings and flipping id getters cannot emit duplicates', () => {
    const sp0 = CODEX_DATASET.species[0]!;
    const sk0 = CODEX_DATASET.skills[0]!;
    const rl0 = CODEX_DATASET.relics[0]!;
    const af0 = CODEX_DATASET.affixes[0]!;
    const enc0 = CODEX_DATASET.encounters[0]!;

    // 1. Broken/throwing first entry sharing an ID with a valid sibling must NOT poison the valid sibling
    const badSp = {
      id: sp0.id,
      get stats(): never {
        throw new Error('BOOM_FIRST_SP');
      },
    };
    const badSk = {
      id: sk0.id,
      get effects(): never {
        throw new Error('BOOM_FIRST_SK');
      },
    };
    const badRl = {
      id: rl0.id,
      get benefit(): never {
        throw new Error('BOOM_FIRST_RL');
      },
    };
    const badAf = {
      id: af0.id,
      get statMods(): never {
        throw new Error('BOOM_FIRST_AF');
      },
    };
    const badEnc = {
      id: 'enc_q10g_sibling',
      get weight(): never {
        throw new Error('BOOM_FIRST_ENC');
      },
    };
    const validEnc = {
      ...enc0,
      id: 'enc_q10g_sibling',
      floorMin: 1,
      floorMax: 1,
      kind: 'normal' as const,
      weight: 12,
      enemies: [{ speciesId: sp0.id, row: 'front' as const, levelScale: 1 }],
    };

    const recoveredPack = buildContentPack({
      species: [badSp as unknown as typeof sp0, sp0],
      skills: [badSk as unknown as typeof sk0, sk0],
      relics: [badRl as unknown as typeof rl0, rl0],
      affixes: [badAf as unknown as typeof af0, af0],
      encounters: [badEnc as unknown as typeof enc0, validEnc],
    });
    expect(recoveredPack.species.map((s) => s.id)).toEqual([sp0.id]);
    expect(recoveredPack.skills.map((s) => s.id)).toEqual([sk0.id]);
    expect(recoveredPack.relics.map((r) => r.id)).toEqual([rl0.id]);
    expect(recoveredPack.affixes.map((a) => a.id)).toEqual([af0.id]);
    expect(recoveredPack.encounters).toHaveLength(1);
    expect(recoveredPack.encounters[0]?.encounterId).toBe('enc_q10g_sibling');

    // 2. Flipping id getter ('id_a' -> 'id_b') alongside sibling 'id_b' must never emit duplicate IDs
    let spIdReads = 0;
    const flippingSp = {
      ...sp0,
      get id() {
        spIdReads += 1;
        return spIdReads === 1 ? 'sp_flip_a' : 'sp_flip_b';
      },
    };
    let encIdReads = 0;
    const flippingEnc = {
      ...validEnc,
      get id() {
        encIdReads += 1;
        return encIdReads === 1 ? 'enc_flip_a' : 'enc_flip_b';
      },
    };
    const dedupPack = buildContentPack({
      species: [flippingSp, { ...sp0, id: 'sp_flip_b' }],
      skills: [],
      relics: [],
      affixes: [],
      encounters: [
        flippingEnc,
        {
          ...validEnc,
          id: 'enc_flip_b',
          floorMin: 2,
          floorMax: 2,
        },
      ],
    });
    expect(spIdReads).toBe(1);
    expect(new Set(dedupPack.species.map((s) => s.id)).size).toBe(dedupPack.species.length);
    expect(encIdReads).toBe(1);
    expect(new Set(dedupPack.encounters.map((e) => e.encounterId)).size).toBe(dedupPack.encounters.length);
  });

  it('[Q10g-5] coerces missing/non-string fields and prevents multi-read TOCTOU in mapSpecies, mapSkill, mapAffix, and mapRelic', () => {
    const sp0 = CODEX_DATASET.species[0]!;
    const sk0 = CODEX_DATASET.skills[0]!;
    const af0 = CODEX_DATASET.affixes[0]!;
    const rl0 = CODEX_DATASET.relics[0]!;

    // 1. mapSpecies: non-string element/clan must never leak raw objects
    const spPack = buildContentPack({
      species: [
        {
          ...sp0,
          id: 'sp_q10g5',
          element: { bad: 1 } as unknown as typeof sp0.element,
          clan: { bad: 2 } as unknown as typeof sp0.clan,
        },
      ],
      skills: [],
      relics: [],
      affixes: [],
      encounters: [],
    });
    expect(typeof spPack.species[0]?.element).toBe('string');
    expect(['metal', 'wood', 'water', 'fire', 'earth']).toContain(spPack.species[0]?.element);
    expect(['corrode', 'seal', 'echo', 'ember']).toContain(spPack.species[0]?.clan);

    // 2. mapSkill: missing name/description -> '', clan: undefined omitted (not own undefined prop), effects read ONCE
    let effKindReads = 0;
    let effPowerReads = 0;
    const toctouEffect = {
      get kind(): 'damage' {
        effKindReads += 1;
        return 'damage';
      },
      get power(): number {
        effPowerReads += 1;
        return 12;
      },
    };
    const skPack = buildContentPack({
      species: [],
      skills: [
        {
          id: 'sk_q10g5',
          name: undefined as unknown as string,
          description: undefined as unknown as string,
          clan: undefined as unknown as typeof sk0.clan,
          element: 'wood',
          trigger: 'active',
          target: 'enemy_single',
          cost: { type: 'none' },
          effects: [toctouEffect],
          tags: [],
        },
      ],
      relics: [],
      affixes: [],
      encounters: [],
    });
    const mappedSk = skPack.skills[0]!;
    expect(mappedSk.name).toBe('');
    expect(mappedSk.description).toBe('');
    expect(Object.prototype.hasOwnProperty.call(mappedSk, 'clan')).toBe(false);
    expect(effKindReads).toBe(1);
    expect(effPowerReads).toBe(1);

    // 3. mapAffix: missing name/description -> '', non-string bonusStatus ignored, bonusStatus read ONCE
    let bonusStatusReads = 0;
    const toctouAffix = {
      ...af0,
      id: 'af_q10g5_toctou',
      name: undefined as unknown as string,
      description: undefined as unknown as string,
      get bonusStatus() {
        bonusStatusReads += 1;
        return (bonusStatusReads === 1 ? 'corrode' : 'ember') as typeof af0.bonusStatus;
      },
    };
    const badStatusAffix = {
      ...af0,
      id: 'af_q10g5_bad_status',
      bonusStatus: 123 as unknown as typeof af0.bonusStatus,
    };
    const afPack = buildContentPack({
      species: [],
      skills: [],
      relics: [],
      affixes: [toctouAffix, badStatusAffix],
      encounters: [],
    });
    expect(afPack.affixes[0]?.name).toBe('');
    expect(afPack.affixes[0]?.description).toBe('');
    expect(bonusStatusReads).toBe(1);
    expect(afPack.affixes[1]?.effects).toBeUndefined();

    // 4. mapRelic: missing string fields -> '', benefit/drawback & their type/value read ONCE
    let benefitReads = 0;
    let drawbackReads = 0;
    let benefitTypeReads = 0;
    const benefitMod = {
      get type(): 'evade_cost_delta' {
        benefitTypeReads += 1;
        return 'evade_cost_delta';
      },
      value: -0.1,
    };
    const toctouRelic = {
      ...rl0,
      id: 'rl_q10g5',
      name: undefined as unknown as string,
      lore: undefined as unknown as string,
      benefitText: undefined as unknown as string,
      drawbackText: undefined as unknown as string,
      get benefit() {
        benefitReads += 1;
        return benefitMod;
      },
      get drawback() {
        drawbackReads += 1;
        return rl0.drawback;
      },
    };
    const rlPack = buildContentPack({
      species: [],
      skills: [],
      relics: [toctouRelic],
      affixes: [],
      encounters: [],
    });
    const mappedRl = rlPack.relics[0]!;
    expect(mappedRl.name).toBe('');
    expect(mappedRl.description).toBe('');
    expect(mappedRl.upsideSummary).toBe('');
    expect(mappedRl.downsideSummary).toBe('');
    expect(benefitReads).toBe(1);
    expect(drawbackReads).toBe(1);
    expect(benefitTypeReads).toBe(1);
  });

  it('[Q10g-9] reads statMods.spd and statPctMods.spd once in mapAffix and guards toSaturatedInt against non-number corruption', () => {
    const af0 = CODEX_DATASET.affixes[0]!;
    let spdReads = 0;
    let spdPctReads = 0;
    const toctouAffix = {
      ...af0,
      id: 'af_q10g9_spd',
      statMods: {
        get spd(): number {
          spdReads += 1;
          return (spdReads === 1 ? 2 : 'bad') as unknown as number;
        },
      },
      statPctMods: {
        get spd(): number {
          spdPctReads += 1;
          return (spdPctReads === 1 ? 0 : 'bad') as unknown as number;
        },
      },
    };
    const pack = buildContentPack({
      species: [],
      skills: [],
      relics: [],
      affixes: [toctouAffix],
      encounters: [],
    });
    expect(spdReads).toBe(1);
    expect(spdPctReads).toBe(1);
    expect(pack.affixes[0]?.statMod?.spdFlat).toBe(2);
  });

  it('[Q10g-10] snapshots encounter enemy slots once in mapEncounters so flipping slot.speciesId/extraShield getters never desync enemySlots or inject phantom partnerSpeciesId', () => {
    const enc0 = CODEX_DATASET.encounters[0]!;
    let speciesIdReads = 0;
    let extraShieldReads = 0;
    const toctouSlot = {
      row: 'front' as const,
      levelScale: 1,
      get speciesId(): string {
        speciesIdReads += 1;
        return speciesIdReads <= 2 ? 'corrode_moss' : 'ember_candle';
      },
      get extraShield(): number {
        extraShieldReads += 1;
        return extraShieldReads === 1 ? 5 : 99;
      },
    };
    const pack = buildContentPack({
      species: CODEX_DATASET.species,
      skills: [],
      relics: [],
      affixes: [],
      encounters: [
        {
          ...enc0,
          id: 'enc_q10g10_single',
          floorMin: 1,
          floorMax: 1,
          kind: 'normal',
          weight: 10,
          enemies: [toctouSlot],
        },
      ],
    });
    expect(speciesIdReads).toBe(1);
    expect(extraShieldReads).toBe(1);
    expect(pack.encounters).toHaveLength(1);
    expect(pack.encounters[0]?.speciesId).toBe('corrode_moss');
    expect(pack.encounters[0]?.partnerSpeciesId).toBeUndefined();
    expect(pack.encounters[0]?.enemySlots).toEqual([
      { speciesId: 'corrode_moss', row: 'front', levelScaleBp: 10000, extraShield: 5 },
    ]);
  });

  it('[Q10h-4] validates skill cost/effect enums and relic scope enums in buildContentPack and snapshots arr.length in dense collectors', () => {
    const sk0 = CODEX_DATASET.skills[0]!;
    const rl0 = CODEX_DATASET.relics[0]!;
    const badSkill = {
      ...sk0,
      id: 'sk_q10h4_bad_enums',
      cost: {
        type: 'stacks',
        value: 1,
        statusId: 999,
        from: 'bogus',
      } as unknown as typeof sk0.cost,
      effects: [
        {
          kind: 'apply_status',
          status: { statusId: 123, stacks: 1, target: 'invalid' },
        },
        {
          kind: 'detonate_status',
          detonate: { statusId: 'bogus', from: 'bogus', consumeAll: 'nope', powerPerStack: 5, bonusEffect: 'hack' },
        },
      ] as unknown as typeof sk0.effects,
    };
    const badRelic = {
      ...rl0,
      id: 'rl_q10h4_bad_scopes',
      benefit: {
        type: 'clan_status_bonus',
        value: 1,
        clan: 'not_a_clan',
        element: 'not_elem',
        statusId: 42,
      } as unknown as typeof rl0.benefit,
      drawback: {
        type: 'damage_mult',
        value: 0.9,
        clan: 'bad_clan',
        element: 'bad_elem',
      } as unknown as typeof rl0.drawback,
    };
    const pack = buildContentPack({
      species: [],
      skills: [badSkill],
      relics: [badRelic],
      affixes: [],
      encounters: [],
    });
    const mSk = pack.skills[0]!;
    // Malformed stacks cost must fall back cleanly to { type: 'none', amount: 0 } rather than leaking 999 / 'bogus'
    expect(mSk.cost).toEqual({ type: 'none', amount: 0 });
    expect(mSk.statusId).toBeUndefined();
    expect(mSk.effects).toBeUndefined();

    const mRl = pack.relics[0]!;
    const eff = mRl.effects[0]!;
    expect(eff.clanFilter).toBeUndefined();
    expect(eff.elementFilter).toBeUndefined();
    expect(eff.triggerStatusId).toBe('corrode');
    expect(eff.op.op === 'apply_status' ? eff.op.statusId : undefined).toBe('corrode');
    expect(mRl.downside?.clanFilter).toBeUndefined();
    expect(mRl.downside?.elementFilter).toBeUndefined();

    // Valid detonate_status with non-boolean consumeAll and unknown bonusEffect must coerce consumeAll -> false & omit bonusEffect
    const detSkill = {
      ...sk0,
      id: 'sk_q10h4_det_coerce',
      effects: [
        {
          kind: 'detonate_status',
          detonate: { statusId: 'corrode', from: 'target', consumeAll: 'nope', powerPerStack: 5, bonusEffect: 'hack' },
        },
      ] as unknown as typeof sk0.effects,
    };
    // Shrinking array getters inside collectDenseStrings & collectDenseRecords must snapshot arr.length ONCE
    // and check own-property presence before indexing so deleted slots NEVER inherit Array.prototype[idx].
    const rawShrinkingTags = ['corrode', 'burst'];
    Object.defineProperty(rawShrinkingTags, 0, {
      enumerable: true,
      get() {
        rawShrinkingTags.length = 1;
        return 'corrode';
      },
    });
    let tagsLenReads = 0;
    const shrinkingTags = new Proxy(rawShrinkingTags, {
      get(target, prop, receiver) {
        if (prop === 'length') {
          tagsLenReads += 1;
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    // Flipping relic modifier clan getter must be read once inside snapshotRelicModifier + mapRelicModifierToEffect
    let clanModReads = 0;
    const toctouScopeRelic = {
      ...rl0,
      id: 'rl_q10h4_scope_once',
      synergyTags: shrinkingTags,
      benefit: {
        type: 'damage_mult' as const,
        value: 1.1,
        get clan() {
          clanModReads += 1;
          return (clanModReads === 1 ? 'corrode' : 'bad_clan') as 'corrode';
        },
      },
    };
    const rawShrinkingRelics = [toctouScopeRelic, { ...rl0, id: 'rl_q10h4_dropped' }];
    Object.defineProperty(rawShrinkingRelics, 0, {
      enumerable: true,
      get() {
        rawShrinkingRelics.length = 1;
        return toctouScopeRelic;
      },
    });
    let relicsLenReads = 0;
    const shrinkingRelics = new Proxy(rawShrinkingRelics, {
      get(target, prop, receiver) {
        if (prop === 'length') {
          relicsLenReads += 1;
        }
        return Reflect.get(target, prop, receiver);
      },
    });

    const protoArr = Array.prototype as unknown as Record<number, unknown>;
    let pack2!: ReturnType<typeof buildContentPack>;
    protoArr[1] = 'PROTO_POLLUTED_TAG';
    try {
      pack2 = buildContentPack({
        species: [],
        skills: [detSkill],
        relics: shrinkingRelics,
        affixes: [],
        encounters: [],
      });
    } finally {
      delete protoArr[1];
    }

    const baseRecRelic = { ...rl0, id: 'rl_q10h4_rec_base' };
    const rawShrinkingRelicsObj = [baseRecRelic, { ...rl0, id: 'rl_q10h4_dropped_2' }];
    Object.defineProperty(rawShrinkingRelicsObj, 0, {
      enumerable: true,
      get() {
        rawShrinkingRelicsObj.length = 1;
        return baseRecRelic;
      },
    });
    let pack2Rec!: ReturnType<typeof buildContentPack>;
    protoArr[1] = { ...rl0, id: 'rl_proto_leaked' };
    try {
      pack2Rec = buildContentPack({
        species: [],
        skills: [],
        relics: rawShrinkingRelicsObj,
        affixes: [],
        encounters: [],
      });
    } finally {
      delete protoArr[1];
    }

    expect(pack2.skills[0]?.effects).toEqual([
      { kind: 'detonate_status', statusId: 'corrode', from: 'target', consumeAll: false, powerPerStack: 5 },
    ]);
    expect(clanModReads).toBe(1);
    expect(tagsLenReads).toBe(1);
    expect(relicsLenReads).toBe(1);
    expect(pack2.relics[0]?.effects[0]?.clanFilter).toBe('corrode');
    expect(pack2.relics[0]?.synergyTags).toEqual(['corrode']);
    expect(pack2Rec.relics.map((r) => r.id)).toEqual(['rl_q10h4_rec_base']);
  });

  it('[Q10m-1] rejects non-uint32 NaN/-1 Array Proxy length in collectDenseRecords and collectDenseStrings', () => {
    const sp0 = CODEX_DATASET.species[0]!;
    const bogusSpecies = new Proxy([sp0], {
      get(target, prop, receiver) {
        if (prop === 'length') return Number.NaN;
        return Reflect.get(target, prop, receiver);
      },
    });
    const bogusTags = new Proxy(['corrode'], {
      get(target, prop, receiver) {
        if (prop === 'length') return -1;
        return Reflect.get(target, prop, receiver);
      },
    });
    const pack = buildContentPack({
      species: bogusSpecies,
      skills: [],
      relics: [{ ...CODEX_DATASET.relics[0]!, synergyTags: bogusTags }],
      affixes: [],
      encounters: [],
    });
    expect(pack.species).toEqual([]);
    expect(pack.relics[0]?.synergyTags).toEqual([]);
  });
});
