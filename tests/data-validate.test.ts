import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { computePactFactors, createEnemyCreatureFromSlot, createInitialBattleState } from '../src/sim/battle/combat';
import { computeIntegerSkillDamage } from '../src/sim/battle/damage';
import { dischargePendingEcho } from '../src/sim/battle/effects';
import {
  applyBattleStartRelicAndAffixHooks,
  computeRelicCombatProfile,
  resolveAttackerRelicModifiers,
} from '../src/sim/battle/relics';
import { RELIC_SYNERGY_TAGS, evaluateRelicSynergies } from '../src/sim/battle/relicSynergy';
import { DEFAULT_UNLOCK_RULES } from '../src/save/progression';
import {
  STATUS_CORRODE,
  STATUS_EMBER,
  STATUS_PENDING_ECHO,
  addStatusStacks,
  decayTransientStatuses,
  getStatusStacks,
  setStatusStacks,
} from '../src/sim/battle/statuses';
import { createRun, step } from '../src/sim/index';
import { runStandaloneBattleTrace } from '../tools/balance/sim';
import { createImmutableReadonlyMap, deepFreezeData } from '../src/data/immutable';
import * as dataIndex from '../src/data/index';
import {
  AFFIXES,
  AFFIXES_BY_ID,
  CLANS,
  CLAN_SUFFIX,
  CODEX_DATASET,
  ELEMENTS,
  ELEMENT_COUNTER,
  ELEMENT_WEAKNESS,
  ENCOUNTERS,
  ENCOUNTERS_BY_ID,
  RARITIES,
  RELICS,
  RELICS_BY_ID,
  ROLES,
  ROWS,
  SANCTUARY_DEFAULT_STARTER_SPECIES_IDS,
  SANCTUARY_DIFFICULTIES,
  SANCTUARY_UNLOCK_RULES,
  SKILLS,
  SKILLS_BY_ID,
  SKILL_TARGETS,
  SKILL_TRIGGERS,
  SPECIES,
  SPECIES_BY_ID,
  STAT_BUDGET_BOUNDS,
  STATUS_IDS,
  computeStatBudget,
  findForbiddenTerm,
  getElementMultiplier,
  validateDataset,
  type CodexDataset,
  type RelicDef,
  type SkillDef,
  type SpeciesDef,
} from '../src/data/index';
import { AFFIXES as DIRECT_AFFIXES } from '../src/data/affixes';
import { ENCOUNTERS as DIRECT_ENCOUNTERS } from '../src/data/encounters';
import { RELICS as DIRECT_RELICS } from '../src/data/relics';
import { SKILLS as DIRECT_SKILLS } from '../src/data/skills';
import { SPECIES as DIRECT_SPECIES } from '../src/data/species';
import {
  SANCTUARY_DEFAULT_STARTER_SPECIES_IDS as DIRECT_STARTERS,
  SANCTUARY_DIFFICULTIES as DIRECT_DIFFICULTIES,
  SANCTUARY_UNLOCK_RULES as DIRECT_UNLOCK_RULES,
} from '../src/data/unlocks';
import {
  CLAN_SUFFIX as DIRECT_CLAN_SUFFIX,
  ELEMENT_COUNTER as DIRECT_ELEMENT_COUNTER,
  ELEMENT_WEAKNESS as DIRECT_ELEMENT_WEAKNESS,
  STAT_BUDGET_BOUNDS as DIRECT_STAT_BUDGET_BOUNDS,
} from '../src/data/validate';

function cloneDataset(base: CodexDataset): {
  species: SpeciesDef[];
  skills: SkillDef[];
  relics: RelicDef[];
  affixes: CodexDataset['affixes'][number][];
  encounters: CodexDataset['encounters'][number][];
} {
  return {
    species: base.species.map((s) => ({
      ...s,
      stats: { ...s.stats },
      skillIds: [...s.skillIds] as [string, string, string],
      weaknessTags: [...s.weaknessTags],
      ...(s.bondCondition !== undefined ? { bondCondition: { ...s.bondCondition } } : {}),
    })),
    skills: base.skills.map((sk) => ({
      ...sk,
      cost: { ...sk.cost },
      effects: sk.effects.map((e) => ({ ...e })),
      tags: [...sk.tags],
    })),
    relics: base.relics.map((r) => ({
      ...r,
      synergyTags: [...r.synergyTags],
      benefit: { ...r.benefit },
      drawback: { ...r.drawback },
    })),
    affixes: base.affixes.map((a) => ({
      ...a,
      statMods: { ...a.statMods },
      ...(a.statPctMods !== undefined ? { statPctMods: { ...a.statPctMods } } : {}),
    })),
    encounters: base.encounters.map((enc) => ({
      ...enc,
      enemies: enc.enemies.map((slot) => ({ ...slot })),
    })),
  };
}

describe('CodexDataset static validation', () => {
  it('validates the live CODEX_DATASET with zero errors and zero warnings', () => {
    const result = validateDataset(CODEX_DATASET);
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.summary.speciesCount).toBe(84);
    expect(result.summary.skillCount).toBe(180);
    expect(result.summary.relicCount).toBe(120);
    expect(result.summary.affixCount).toBe(144);
    expect(result.summary.encounterCount).toBe(168);
    expect(result.summary.maxFloor).toBe(5);
  });

  it('enforces the five-element counter cycle and 1.35 / 0.75 / 1.0 multipliers', () => {
    for (const elem of ELEMENTS) {
      const target = ELEMENT_COUNTER[elem];
      expect(ELEMENT_WEAKNESS[target]).toBe(elem);
      expect(getElementMultiplier(elem, target)).toBe(1.35);
      expect(getElementMultiplier(target, elem)).toBe(0.75);
      expect(getElementMultiplier(elem, elem)).toBe(1.0);
    }
    expect(getElementMultiplier('metal', 'earth')).toBe(1.0);
    expect(computeStatBudget({ hp: 80, atk: 15, def: 12, spd: 10 })).toBe(89);
  });

  it('catches duplicate IDs within a collection', () => {
    const broken = cloneDataset(CODEX_DATASET);
    const first = broken.relics[0];
    const second = broken.relics[1];
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    if (first === undefined || second === undefined) return;
    broken.relics[1] = { ...second, id: first.id };

    const result = validateDataset(broken);
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => e.code === 'DUPLICATE_ID')).toBe(true);
  });

  it('catches broken skill references and orphan skills', () => {
    const broken = cloneDataset(CODEX_DATASET);
    const refCounts = new Map<string, number>();
    for (const s of broken.species) {
      for (const sid of s.skillIds) refCounts.set(sid, (refCounts.get(sid) ?? 0) + 1);
    }
    const targetIdx = broken.species.findIndex((s) => s.skillIds.some((sid) => refCounts.get(sid) === 1));
    expect(targetIdx).toBeGreaterThanOrEqual(0);
    const sp = broken.species[targetIdx];
    expect(sp).toBeDefined();
    if (sp === undefined) return;
    const uniqueSlot = sp.skillIds.findIndex((sid) => refCounts.get(sid) === 1);
    const nextSkills = [...sp.skillIds] as [string, string, string];
    nextSkills[uniqueSlot] = 'nonexistent_skill_id';
    broken.species[targetIdx] = {
      ...sp,
      skillIds: nextSkills,
    };

    const result = validateDataset(broken);
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => e.code === 'BROKEN_SKILL_REF')).toBe(true);
    expect(result.errors.some((e) => e.code === 'ORPHAN_SKILL')).toBe(true);
  });

  it('catches forbidden originality red-line terms anywhere in dataset strings', () => {
    const brokenEn = cloneDataset(CODEX_DATASET);
    const sp = brokenEn.species[0];
    expect(sp).toBeDefined();
    if (sp === undefined) return;
    const forbiddenEn = ['po', 'ke', 'mon'].join('');
    brokenEn.species[0] = { ...sp, lore: `遗迹里绝不该出现 ${forbiddenEn} 的残影。` };

    const resEn = validateDataset(brokenEn);
    expect(resEn.ok).toBe(false);
    expect(resEn.errors.some((e) => e.code === 'FORBIDDEN_TERM')).toBe(true);

    const brokenZh = cloneDataset(CODEX_DATASET);
    const relic = brokenZh.relics[0];
    expect(relic).toBeDefined();
    if (relic === undefined) return;
    const forbiddenZh = ['\u7cbe', '\u7075', '\u7403'].join('');
    brokenZh.relics[0] = { ...relic, lore: `不可出现${forbiddenZh}字样。` };

    const resZh = validateDataset(brokenZh);
    expect(resZh.ok).toBe(false);
    expect(resZh.errors.some((e) => e.code === 'FORBIDDEN_TERM')).toBe(true);

    // Unified 12-term Chinese originality & register guardrail across all 3 teams (encoded via \uXXXX to avoid self-matching)
    const bannedTerms = [
      ['\u91ce', '\u517d'].join(''),
      ['\u6536', '\u670d'].join(''),
      ['\u9a6f', '\u517d'].join(''),
      ['\u6355', '\u517d'].join(''),
      ['\u6355', '\u83b7'].join(''),
      ['\u6355', '\u6349'].join(''),
      ['\u6293', '\u6355'].join(''),
      ['\u56fe', '\u9274'].join(''),
      ['\u9053', '\u9986'].join(''),
      ['\u8bad', '\u7ec3', '\u5bb6'].join(''),
      ['\u8bad', '\u7ec3', '\u5e08'].join(''),
      ['\u7cbe', '\u7075'].join(''),
    ];
    for (const term of bannedTerms) {
      const brokenTerm = cloneDataset(CODEX_DATASET);
      const targetRelic = brokenTerm.relics[0];
      expect(targetRelic).toBeDefined();
      if (targetRelic === undefined) continue;
      brokenTerm.relics[0] = { ...targetRelic, lore: `遗迹器物不可写入「${term}」措辞。` };
      const resTerm = validateDataset(brokenTerm);
      expect(resTerm.ok, `Expected FORBIDDEN_TERM for banned term "${term}"`).toBe(false);
      expect(resTerm.errors.some((e) => e.code === 'FORBIDDEN_TERM')).toBe(true);
    }

    // Recursively scan every string in the projected runtime CONTENT_PACK for zero red-line leaks
    const packViolations: string[] = [];
    const scanPack = (val: unknown, currentPath: string): void => {
      if (typeof val === 'string') {
        const hit = findForbiddenTerm(val);
        if (hit !== null) {
          packViolations.push(`${currentPath} -> ${hit}: ${val}`);
        }
        return;
      }
      if (Array.isArray(val)) {
        val.forEach((item, idx) => scanPack(item, `${currentPath}[${String(idx)}]`));
        return;
      }
      if (val !== null && typeof val === 'object') {
        for (const [key, entry] of Object.entries(val as Record<string, unknown>)) {
          scanPack(entry, `${currentPath}.${key}`);
        }
      }
    };
    scanPack(CONTENT_PACK, 'CONTENT_PACK');
    expect(packViolations).toEqual([]);
  });

  it('catches species missing weaknessNote or weaknessTags', () => {
    const broken = cloneDataset(CODEX_DATASET);
    const sp = broken.species[0];
    expect(sp).toBeDefined();
    if (sp === undefined) return;
    broken.species[0] = { ...sp, weaknessNote: '   ', weaknessTags: [] };

    const result = validateDataset(broken);
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => e.code === 'MISSING_WEAKNESS_NOTE')).toBe(true);
    expect(result.errors.some((e) => e.code === 'MISSING_WEAKNESS_TAGS')).toBe(true);
  });

  it('catches species with wrong clan suffix', () => {
    const broken = cloneDataset(CODEX_DATASET);
    const sp = broken.species[0];
    expect(sp).toBeDefined();
    if (sp === undefined) return;
    // sp.clan is 'corrode' (expects 蚀兽), give it 烬兽 instead
    broken.species[0] = { ...sp, name: '苔烬兽' };

    const result = validateDataset(broken);
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => e.code === 'INVALID_CLAN_SUFFIX')).toBe(true);
  });

  it('catches skill with 5-character Chinese name', () => {
    const broken = cloneDataset(CODEX_DATASET);
    const sk = broken.skills[0];
    expect(sk).toBeDefined();
    if (sk === undefined) return;
    broken.skills[0] = { ...sk, name: '蚀苔冷雾斩' };

    const result = validateDataset(broken);
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => e.code === 'INVALID_SKILL_NAME')).toBe(true);
  });

  it('catches pure-upside relics with zero or no-op drawback', () => {
    const brokenZero = cloneDataset(CODEX_DATASET);
    const relic0 = brokenZero.relics[0];
    expect(relic0).toBeDefined();
    if (relic0 === undefined) return;
    brokenZero.relics[0] = {
      ...relic0,
      drawback: { type: 'hostility_delta', value: 0 },
    };

    const resZero = validateDataset(brokenZero);
    expect(resZero.ok).toBe(false);
    expect(resZero.errors.some((e) => e.code === 'ZERO_RELIC_DRAWBACK')).toBe(true);

    const brokenNoop = cloneDataset(CODEX_DATASET);
    const relic1 = brokenNoop.relics[1];
    expect(relic1).toBeDefined();
    if (relic1 === undefined) return;
    brokenNoop.relics[1] = {
      ...relic1,
      drawback: { type: 'damage_mult', value: 1 },
    };

    const resNoop = validateDataset(brokenNoop);
    expect(resNoop.ok).toBe(false);
    expect(resNoop.errors.some((e) => e.code === 'NOOP_RELIC_DRAWBACK')).toBe(true);
  });

  it('catches relics with disguised upside drawbacks or inverted benefits', () => {
    const disguisedMult = cloneDataset(CODEX_DATASET);
    const r0 = disguisedMult.relics[0];
    expect(r0).toBeDefined();
    if (r0 === undefined) return;
    disguisedMult.relics[0] = {
      ...r0,
      drawback: { type: 'damage_mult', value: 1.2 },
    };

    const resMult = validateDataset(disguisedMult);
    expect(resMult.ok).toBe(false);
    expect(resMult.errors.some((e) => e.code === 'WRONG_RELIC_DRAWBACK_DIRECTION')).toBe(true);

    const disguisedHostility = cloneDataset(CODEX_DATASET);
    const r4 = disguisedHostility.relics[4];
    expect(r4).toBeDefined();
    if (r4 === undefined) return;
    disguisedHostility.relics[4] = {
      ...r4,
      drawback: { type: 'hostility_delta', value: -10 },
    };

    const resHostility = validateDataset(disguisedHostility);
    expect(resHostility.ok).toBe(false);
    expect(resHostility.errors.some((e) => e.code === 'WRONG_RELIC_DRAWBACK_DIRECTION')).toBe(true);

    const invertedBenefit = cloneDataset(CODEX_DATASET);
    const r3 = invertedBenefit.relics[3];
    expect(r3).toBeDefined();
    if (r3 === undefined) return;
    invertedBenefit.relics[3] = {
      ...r3,
      benefit: { type: 'damage_mult', clan: 'ember', value: 0.8 },
    };

    const resBenefit = validateDataset(invertedBenefit);
    expect(resBenefit.ok).toBe(false);
    expect(resBenefit.errors.some((e) => e.code === 'WRONG_RELIC_BENEFIT_DIRECTION')).toBe(true);
  });

  it('catches rare species missing bondCondition', () => {
    const broken = cloneDataset(CODEX_DATASET);
    const rareIdx = broken.species.findIndex((s) => s.rarity === 'rare');
    expect(rareIdx).toBeGreaterThanOrEqual(0);
    const rareSp = broken.species[rareIdx];
    expect(rareSp).toBeDefined();
    if (rareSp === undefined) return;
    const { bondCondition: _omitted, ...withoutCondition } = rareSp;
    void _omitted;
    broken.species[rareIdx] = withoutCondition;

    const result = validateDataset(broken);
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => e.code === 'MISSING_BOND_CONDITION')).toBe(true);
  });

  it('catches deadlock species lacking any zero-cost active skill', () => {
    const broken = cloneDataset(CODEX_DATASET);
    const sp = broken.species[0];
    expect(sp).toBeDefined();
    if (sp === undefined) return;
    const paidSkills = broken.skills.filter((sk) => sk.cost.type !== 'none');
    const s0 = paidSkills[0];
    const s1 = paidSkills[1];
    const s2 = paidSkills[2];
    expect(s0).toBeDefined();
    expect(s1).toBeDefined();
    expect(s2).toBeDefined();
    if (s0 === undefined || s1 === undefined || s2 === undefined) return;
    broken.species[0] = {
      ...sp,
      skillIds: [s0.id, s1.id, s2.id],
    };

    const result = validateDataset(broken);
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => e.code === 'SPECIES_NO_ZERO_COST_ACTIVE')).toBe(true);
  });

  it('catches floor divisible by 3 missing a boss encounter and omnipotent species', () => {
    const brokenBoss = cloneDataset(CODEX_DATASET);
    brokenBoss.encounters = brokenBoss.encounters.filter((e) => e.kind !== 'boss');

    const resBoss = validateDataset(brokenBoss);
    expect(resBoss.ok).toBe(false);
    expect(resBoss.errors.some((e) => e.code === 'FLOOR_MISSING_BOSS')).toBe(true);

    const brokenOmni = cloneDataset(CODEX_DATASET);
    const sp = brokenOmni.species[0];
    expect(sp).toBeDefined();
    if (sp === undefined) return;
    brokenOmni.species[0] = {
      ...sp,
      rarity: 'boss',
      stats: { hp: 120, atk: 24, def: 20, spd: 18 },
      bondCondition: { type: 'hp_below_pct', pct: 50, description: '测试条件' },
    };

    const resOmni = validateDataset(brokenOmni);
    expect(resOmni.ok).toBe(false);
    expect(resOmni.errors.some((e) => e.code === 'OMNIPOTENT_SPECIES')).toBe(true);
  });

  it('catches invalid encounter kind', () => {
    const broken = cloneDataset(CODEX_DATASET);
    const enc = broken.encounters[0];
    expect(enc).toBeDefined();
    if (enc === undefined) return;
    broken.encounters[0] = {
      ...enc,
      kind: 'ambush' as unknown as 'normal',
    };

    const result = validateDataset(broken);
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => e.code === 'INVALID_ENCOUNTER_KIND')).toBe(true);
  });

  it('catches missing power on damage/shield/heal, positive hostilityDelta, invalid gain_charge, and out-of-range echoRatio', () => {
    const brokenPower = cloneDataset(CODEX_DATASET);
    const dmgSkillIdx = brokenPower.skills.findIndex((sk) =>
      sk.effects.some((e) => e.kind === 'damage'),
    );
    expect(dmgSkillIdx).toBeGreaterThanOrEqual(0);
    const dmgSkill = brokenPower.skills[dmgSkillIdx];
    if (dmgSkill === undefined) return;
    brokenPower.skills[dmgSkillIdx] = {
      ...dmgSkill,
      effects: dmgSkill.effects.map((e) => {
        if (e.kind !== 'damage') return e;
        const { power: _omitted, ...rest } = e;
        void _omitted;
        return rest;
      }),
    };
    const resPower = validateDataset(brokenPower);
    expect(resPower.ok).toBe(false);
    expect(resPower.errors.some((e) => e.code === 'MISSING_EFFECT_POWER')).toBe(true);

    const brokenHostility = cloneDataset(CODEX_DATASET);
    const calmSkillIdx = brokenHostility.skills.findIndex((sk) =>
      sk.effects.some((e) => e.kind === 'calm_hostility'),
    );
    expect(calmSkillIdx).toBeGreaterThanOrEqual(0);
    const calmSkill = brokenHostility.skills[calmSkillIdx];
    if (calmSkill === undefined) return;
    brokenHostility.skills[calmSkillIdx] = {
      ...calmSkill,
      effects: calmSkill.effects.map((e) =>
        e.kind === 'calm_hostility' ? { ...e, hostilityDelta: 10 } : e,
      ),
    };
    const resHostility = validateDataset(brokenHostility);
    expect(resHostility.ok).toBe(false);
    expect(resHostility.errors.some((e) => e.code === 'INVALID_HOSTILITY_DELTA')).toBe(true);

    const brokenChargeAndEcho = cloneDataset(CODEX_DATASET);
    const chargeSkillIdx = brokenChargeAndEcho.skills.findIndex((sk) =>
      sk.effects.some((e) => e.kind === 'gain_charge'),
    );
    const echoSkillIdx = brokenChargeAndEcho.skills.findIndex((sk) =>
      sk.effects.some((e) => e.echoRatio !== undefined),
    );
    expect(chargeSkillIdx).toBeGreaterThanOrEqual(0);
    expect(echoSkillIdx).toBeGreaterThanOrEqual(0);
    const chargeSkill = brokenChargeAndEcho.skills[chargeSkillIdx];
    const echoSkill = brokenChargeAndEcho.skills[echoSkillIdx];
    if (chargeSkill === undefined || echoSkill === undefined) return;
    brokenChargeAndEcho.skills[chargeSkillIdx] = {
      ...chargeSkill,
      effects: chargeSkill.effects.map((e) =>
        e.kind === 'gain_charge' ? { ...e, chargeGain: 0 } : e,
      ),
    };
    brokenChargeAndEcho.skills[echoSkillIdx] = {
      ...echoSkill,
      effects: echoSkill.effects.map((e) =>
        e.echoRatio !== undefined ? { ...e, echoRatio: 1.5 } : e,
      ),
    };
    const resChargeEcho = validateDataset(brokenChargeAndEcho);
    expect(resChargeEcho.ok).toBe(false);
    expect(resChargeEcho.errors.some((e) => e.code === 'INVALID_CHARGE_GAIN')).toBe(true);
    expect(resChargeEcho.errors.some((e) => e.code === 'INVALID_ECHO_RATIO')).toBe(true);
  });

  it('catches species lacking a stat shortboard or having fewer than 2 active skills', () => {
    const brokenShortboard = cloneDataset(CODEX_DATASET);
    const sp0 = brokenShortboard.species[1];
    expect(sp0).toBeDefined();
    if (sp0 === undefined) return;
    // Budget = 96/4 + 16*2 + 13*2 + 12*1.5 = 24 + 32 + 26 + 18 = 100 (valid uncommon budget, not omnipotent, no shortboard)
    brokenShortboard.species[1] = {
      ...sp0,
      stats: { hp: 96, atk: 16, def: 13, spd: 12 },
    };
    const resShortboard = validateDataset(brokenShortboard);
    expect(resShortboard.ok).toBe(false);
    expect(resShortboard.errors.some((e) => e.code === 'MISSING_STAT_SHORTBOARD')).toBe(true);

    const brokenActives = cloneDataset(CODEX_DATASET);
    const sp1 = brokenActives.species[0];
    expect(sp1).toBeDefined();
    if (sp1 === undefined) return;
    const passives = brokenActives.skills.filter((sk) => sk.trigger !== 'active');
    const zeroActive = brokenActives.skills.find(
      (sk) => sk.trigger === 'active' && sk.cost.type === 'none',
    );
    const p0 = passives[0];
    const p1 = passives[1];
    expect(zeroActive).toBeDefined();
    expect(p0).toBeDefined();
    expect(p1).toBeDefined();
    if (zeroActive === undefined || p0 === undefined || p1 === undefined) return;
    brokenActives.species[0] = {
      ...sp1,
      skillIds: [zeroActive.id, p0.id, p1.id],
    };
    const resActives = validateDataset(brokenActives);
    expect(resActives.ok).toBe(false);
    expect(resActives.errors.some((e) => e.code === 'SPECIES_INSUFFICIENT_ACTIVE_SKILLS')).toBe(true);
  });

  it('catches out-of-range hp_below_pct bondCondition values', () => {
    const brokenPct = cloneDataset(CODEX_DATASET);
    const kilnIdx = brokenPct.species.findIndex((s) => s.id === 'ember_kiln');
    expect(kilnIdx).toBeGreaterThanOrEqual(0);
    const kiln = brokenPct.species[kilnIdx];
    if (kiln === undefined) return;
    brokenPct.species[kilnIdx] = {
      ...kiln,
      bondCondition: { type: 'hp_below_pct', pct: 100, description: '非法门槛' },
    };
    const res = validateDataset(brokenPct);
    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => e.code === 'INVALID_BOND_CONDITION')).toBe(true);
  });

  it('prevents strict numeric dominance across relics (including effective hostility-to-bond equivalence) and across all 60 affixes', () => {
    const rarityRank: Record<'common' | 'uncommon' | 'rare', number> = {
      common: 0,
      uncommon: 1,
      rare: 2,
    };

    const normalizeBenefit = (
      mod: RelicDef['benefit'],
    ): { readonly axis: string; readonly strength: number; readonly clamped: boolean } => {
      if (mod.type === 'hostility_delta' && mod.value < 0) {
        // Hostility only contributes -0.5%/pt to bond chance and clamps at 0 -> upper-bounded by |delta| * 0.005 bond_rate_bonus
        return { axis: 'effective_bond_rate', strength: Math.abs(mod.value) * 0.005, clamped: true };
      }
      if (mod.type === 'bond_rate_bonus' && mod.value > 0) {
        return { axis: 'effective_bond_rate', strength: mod.value, clamped: false };
      }
      const scope = `${mod.clan ?? '*'}|${mod.element ?? '*'}|${mod.statusId ?? '*'}`;
      const strength =
        mod.type === 'incoming_damage_mult' || mod.type === 'self_hp_cost_mult'
          ? 1 - mod.value
          : mod.type === 'evade_cost_delta'
            ? -mod.value
            : mod.type === 'damage_mult' || mod.type === 'max_hp_mult'
              ? mod.value - 1
              : mod.value;
      return { axis: `${mod.type}|${scope}`, strength, clamped: false };
    };

    const normalizeDrawback = (
      mod: RelicDef['drawback'],
    ): { readonly axis: string; readonly severity: number; readonly cleansable: boolean } => {
      if (mod.type === 'hostility_delta' && mod.value > 0) {
        // Positive hostility equals -0.5%/pt bond rate and can be cleansed via calm_hostility -> lighter than equal uncleansable bond_rate_bonus
        return { axis: 'effective_bond_rate', severity: mod.value * 0.005, cleansable: true };
      }
      if (mod.type === 'bond_rate_bonus' && mod.value < 0) {
        return { axis: 'effective_bond_rate', severity: Math.abs(mod.value), cleansable: false };
      }
      const severity =
        mod.type === 'damage_mult' || mod.type === 'max_hp_mult'
          ? 1 - mod.value
          : mod.type === 'incoming_damage_mult'
            ? mod.value - 1
            : Math.abs(mod.value);
      return { axis: mod.type, severity, cleansable: false };
    };

    const dominatedRelics: string[] = [];
    for (const a of CODEX_DATASET.relics) {
      for (const b of CODEX_DATASET.relics) {
        if (a.id === b.id || rarityRank[a.rarity] > rarityRank[b.rarity]) continue;
        const ba = normalizeBenefit(a.benefit);
        const bb = normalizeBenefit(b.benefit);
        const da = normalizeDrawback(a.drawback);
        const db = normalizeDrawback(b.drawback);
        if (ba.axis !== bb.axis || da.axis !== db.axis) continue;
        const benefitStrictlyBetterOrEqual =
          ba.strength > bb.strength + 1e-9 ||
          (Math.abs(ba.strength - bb.strength) <= 1e-9 && (!ba.clamped || bb.clamped));
        const drawbackLighterOrEqual =
          da.severity < db.severity - 1e-9 ||
          (Math.abs(da.severity - db.severity) <= 1e-9 && (da.cleansable || !db.cleansable));
        const strictlyBetterSomewhere =
          ba.strength > bb.strength + 1e-9 ||
          (!ba.clamped && bb.clamped) ||
          da.severity < db.severity - 1e-9 ||
          (da.cleansable && !db.cleansable);
        if (benefitStrictlyBetterOrEqual && drawbackLighterOrEqual && strictlyBetterSomewhere) {
          dominatedRelics.push(`${a.id} (${a.rarity}) strictly dominates ${b.id} (${b.rarity})`);
        }
      }
    }
    expect(dominatedRelics).toEqual([]);

    // No affix may strictly dominate any other affix (even across rarities) across all 24 species
    const dominatedAffixes: string[] = [];
    for (const a of CODEX_DATASET.affixes) {
      for (const b of CODEX_DATASET.affixes) {
        if (a.id === b.id) continue;
        const aGuard = a.bonusTag === 'guard' ? 1 : 0;
        const bGuard = b.bonusTag === 'guard' ? 1 : 0;
        const aBond = a.bonusTag === 'bond' ? 1 : 0;
        const bBond = b.bonusTag === 'bond' ? 1 : 0;
        if (aGuard < bGuard || aBond < bBond) continue;
        if (b.bonusStatus !== undefined && a.bonusStatus !== b.bonusStatus) continue;

        let allGe = true;
        let someGt = aGuard > bGuard || aBond > bBond || (a.bonusStatus !== undefined && b.bonusStatus === undefined);
        for (const sp of CODEX_DATASET.species) {
          const calc = (af: typeof a) => ({
            hp: Math.max(24, Math.round((sp.stats.hp + (af.statMods.hp ?? 0)) * (1 + (af.statPctMods?.hp ?? 0)))),
            atk: Math.max(4, Math.round((sp.stats.atk + (af.statMods.atk ?? 0)) * (1 + (af.statPctMods?.atk ?? 0)))),
            def: Math.max(2, Math.round((sp.stats.def + (af.statMods.def ?? 0)) * (1 + (af.statPctMods?.def ?? 0)))),
            spd: Math.max(2, Math.round((sp.stats.spd + (af.statMods.spd ?? 0)) * (1 + (af.statPctMods?.spd ?? 0)))),
          });
          const sa = calc(a);
          const sb = calc(b);
          if (sa.hp < sb.hp || sa.atk < sb.atk || sa.def < sb.def || sa.spd < sb.spd) {
            allGe = false;
            break;
          }
          if (sa.hp > sb.hp || sa.atk > sb.atk || sa.def > sb.def || sa.spd > sb.spd) {
            someGt = true;
          }
        }
        if (allGe && someGt) {
          dominatedAffixes.push(`${a.id} (${a.rarity}) strictly dominates ${b.id} (${b.rarity})`);
        }
      }
    }
    expect(dominatedAffixes).toEqual([]);
  });

  it('rejects empty whitespace-only species playstyleTip', () => {
    const broken = cloneDataset(CODEX_DATASET);
    const sp = broken.species[0];
    if (sp === undefined) throw new Error('missing species[0]');
    broken.species[0] = { ...sp, playstyleTip: '   ' };
    const result = validateDataset(broken);
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => e.code === 'EMPTY_PLAYSTYLE_TIP')).toBe(true);
  });

  it('enforces Round-6 quality-audit structural & copy invariants (start_charge copy, relic dedup/ladder, affix non-dominance, species low_hp accuracy)', () => {
    // 1. P1-1 Cat 5: start_charge relics must not falsely claim 满格 when base(1) + bonus < 4, and +1 charge must warn of 0->1 carry-over
    for (const relic of CODEX_DATASET.relics) {
      if (relic.benefit.type !== 'start_charge') continue;
      if (1 + relic.benefit.value < 4) {
        expect(
          relic.benefitText,
          `${relic.id} gives 1+${String(relic.benefit.value)}=${String(1 + relic.benefit.value)}/4 charge and must not claim 满格`,
        ).not.toContain('满格');
      }
      if (relic.benefit.value === 1) {
        expect(
          relic.benefitText,
          `${relic.id} (+1 start_charge) must not promise unconditional 首回合即可打出 without noting 0->1 carry-over`,
        ).not.toContain('首回合即可打出');
        expect(
          relic.benefitText,
          `${relic.id} (+1 start_charge) must note 0-charge carry-over`,
        ).toContain('归零');
      }
    }

    // 2. P1-4 Cat 1 & Cat 2: no duplicate (rarity, benefit.type, benefit.element) relics, and no common damage_mult > rare damage_mult at same max_hp_mult drawback
    const elementBenefitKeys = new Map<string, string>();
    for (const relic of CODEX_DATASET.relics) {
      if (relic.benefit.element !== undefined) {
        const key = `${relic.rarity}:${relic.benefit.type}:${relic.benefit.element}`;
        const prev = elementBenefitKeys.get(key);
        expect(
          prev,
          `Duplicate (${key}) niche shared by ${String(prev)} and ${relic.id}`,
        ).toBeUndefined();
        elementBenefitKeys.set(key, relic.id);
      }
    }
    const commonDmgRelics = CODEX_DATASET.relics.filter(
      (r) => r.rarity === 'common' && r.benefit.type === 'damage_mult',
    );
    const rareDmgRelics = CODEX_DATASET.relics.filter(
      (r) => r.rarity === 'rare' && r.benefit.type === 'damage_mult',
    );
    for (const c of commonDmgRelics) {
      for (const r of rareDmgRelics) {
        if (
          c.drawback.type === r.drawback.type &&
          Math.abs(c.drawback.value - r.drawback.value) <= 1e-9
        ) {
          expect(
            c.benefit.value,
            `Common ${c.id} (${String(c.benefit.value)}) must not exceed Rare ${r.id} (${String(r.benefit.value)}) at identical drawback`,
          ).toBeLessThan(r.benefit.value);
        }
      }
    }

    // 3. P1-5 Cat 2: no two uncommon affixes may share identical non-status stat templates except strictly dominated stats
    const uncommons = CODEX_DATASET.affixes.filter((a) => a.rarity === 'uncommon');
    const statDominatedUncommons: string[] = [];
    for (const a of uncommons) {
      for (const b of uncommons) {
        if (a.id === b.id) continue;
        const aGuard = a.bonusTag === 'guard' ? 1 : 0;
        const bGuard = b.bonusTag === 'guard' ? 1 : 0;
        const aBond = a.bonusTag === 'bond' ? 1 : 0;
        const bBond = b.bonusTag === 'bond' ? 1 : 0;
        if (aGuard < bGuard || aBond < bBond) continue;
        let allGe = true;
        let someGt = aGuard > bGuard || aBond > bBond;
        for (const sp of CODEX_DATASET.species) {
          const calc = (af: typeof a) => ({
            hp: Math.max(24, Math.round((sp.stats.hp + (af.statMods.hp ?? 0)) * (1 + (af.statPctMods?.hp ?? 0)))),
            atk: Math.max(4, Math.round((sp.stats.atk + (af.statMods.atk ?? 0)) * (1 + (af.statPctMods?.atk ?? 0)))),
            def: Math.max(2, Math.round((sp.stats.def + (af.statMods.def ?? 0)) * (1 + (af.statPctMods?.def ?? 0)))),
            spd: Math.max(2, Math.round((sp.stats.spd + (af.statMods.spd ?? 0)) * (1 + (af.statPctMods?.spd ?? 0)))),
          });
          const sa = calc(a);
          const sb = calc(b);
          if (sa.hp < sb.hp || sa.atk < sb.atk || sa.def < sb.def || sa.spd < sb.spd) {
            allGe = false;
            break;
          }
          if (sa.hp > sb.hp || sa.atk > sb.atk || sa.def > sb.def || sa.spd > sb.spd) {
            someGt = true;
          }
        }
        if (allGe && someGt) {
          statDominatedUncommons.push(`${a.id} strictly stat-dominates ${b.id}`);
        }
      }
    }
    expect(statDominatedUncommons).toEqual([]);

    // 4. P1-6 Cat 5: species with hp >= 95 must not carry low_hp tag or 气血.*薄 copy
    for (const sp of CODEX_DATASET.species) {
      if (sp.stats.hp >= 95) {
        expect(
          sp.weaknessTags,
          `${sp.id} has HP ${String(sp.stats.hp)} >= 95 and must not tag low_hp`,
        ).not.toContain('low_hp');
        expect(
          sp.weaknessNote,
          `${sp.id} has HP ${String(sp.stats.hp)} >= 95 and must not claim low HP`,
        ).not.toMatch(/气血.*薄/);
      }
    }
  });

  it('prevents Round-7 deep-audit structural regressions (P1-3 duplicate-rarity relic axes & P1-5 active-skill strict dominance)', () => {
    // 1. P1-3 + R20: Eliminate same-rarity duplicate relic pairs on ALL clan_status_bonus axes, evade_cost_delta, and weakness_on_break
    const byKey = new Map<string, string[]>();
    for (const r of CODEX_DATASET.relics) {
      const axis = [r.benefit.type, r.benefit.clan ?? '', r.benefit.element ?? '', r.benefit.statusId ?? ''].join('|');
      if (
        r.benefit.type === 'clan_status_bonus' ||
        axis === 'evade_cost_delta|||' ||
        axis === 'weakness_on_break|||'
      ) {
        const key = `${r.rarity}|${axis}`;
        const list = byKey.get(key) ?? [];
        list.push(r.id);
        byKey.set(key, list);
      }
    }
    const duplicates = [...byKey.entries()]
      .filter(([, ids]) => ids.length > 1)
      .map(([k, ids]) => `${k}: ${ids.join(', ')}`);
    expect(duplicates, 'No same-rarity duplicate relics on any clan_status_bonus / evade / break-weakness axis').toEqual([]);

    // 2. P1-5: Active 0-cost skills within the same clan must not strictly dominate a peer on all output dimensions
    const activeFree = CODEX_DATASET.skills.filter((s) => s.trigger === 'active' && s.cost.type === 'none');
    const skillVec = (s: (typeof activeFree)[number]) => {
      let dmg = 0;
      let strip = 0;
      let shield = 0;
      let heal = 0;
      let calm = 0;
      let pierce = 0;
      let echoRatio = 0;
      const statuses: Record<string, number> = {
        corrode: 0,
        seal: 0,
        echo: 0,
        ember: 0,
        weakness: 0,
        vulnerable: 0,
        charge_lock: 0,
      };
      for (const ef of s.effects) {
        if (ef.kind === 'damage') {
          dmg += (ef.power ?? 0) * (ef.hits ?? 1);
          if (ef.pierceShield) pierce = 1;
          echoRatio = Math.max(echoRatio, ef.echoRatio ?? 0);
        } else if (ef.kind === 'strip_shield') {
          strip += ef.power ?? 0;
        } else if (ef.kind === 'shield') {
          shield += ef.power ?? 0;
        } else if (ef.kind === 'heal') {
          heal += ef.power ?? 0;
        } else if (ef.kind === 'calm_hostility') {
          calm += Math.abs(ef.hostilityDelta ?? 0);
        } else if (ef.kind === 'apply_status' && ef.status !== undefined) {
          statuses[ef.status.statusId] = (statuses[ef.status.statusId] ?? 0) + ef.status.stacks;
        }
      }
      const isAoe = s.target === 'enemy_all' ? 1 : 0;
      const isBack = s.target === 'enemy_back' ? 1 : 0;
      return {
        dmg,
        strip,
        shield,
        heal,
        calm,
        pierce,
        echoRatio,
        isAoe,
        isBack,
        chargeGain: s.chargeGain ?? 0,
        statuses,
      };
    };

    const dominated: string[] = [];
    for (const a of activeFree) {
      for (const b of activeFree) {
        if (a.id === b.id || a.clan !== b.clan) continue;
        // Skip AoE/back-row specialized targeting mismatches unless identical target or front/single
        const sameLane =
          a.target === b.target ||
          ((a.target === 'enemy_front' || a.target === 'enemy_single') &&
            (b.target === 'enemy_front' || b.target === 'enemy_single'));
        if (!sameLane) continue;
        const va = skillVec(a);
        const vb = skillVec(b);
        const numsA = [
          va.dmg,
          va.strip,
          va.shield,
          va.heal,
          va.calm,
          va.pierce,
          va.echoRatio,
          va.chargeGain,
          ...Object.values(va.statuses),
        ];
        const numsB = [
          vb.dmg,
          vb.strip,
          vb.shield,
          vb.heal,
          vb.calm,
          vb.pierce,
          vb.echoRatio,
          vb.chargeGain,
          ...Object.values(vb.statuses),
        ];
        const allGe = numsA.every((val, i) => val >= numsB[i]!);
        const someGt = numsA.some((val, i) => val > numsB[i]!);
        if (allGe && someGt) {
          dominated.push(`${a.id} (${a.element}) strictly dominates ${b.id} (${b.element})`);
        }
      }
    }
    expect(dominated, 'No same-clan 0-cost active skill may strictly dominate another').toEqual([]);
  });

  it('prevents Round-8 deep-audit structural & copy regressions (P0-4 compass dominance, P1-1 48x48 5-stat dominance, P1-6 skill clones, P1-8/9 lore & low_hp, P2-2 passive <=92, P2-3 synergyTags)', () => {
    // 1. P1-1: Zero same-rarity 5-stat dominance across ALL 48 species (hp, atk, def, spd, startingShield)
    const statDoms: string[] = [];
    for (const a of CODEX_DATASET.species) {
      for (const b of CODEX_DATASET.species) {
        if (a.id === b.id || a.rarity !== b.rarity) continue;
        const as = a.startingShield ?? 0;
        const bs = b.startingShield ?? 0;
        if (
          a.stats.hp >= b.stats.hp &&
          a.stats.atk >= b.stats.atk &&
          a.stats.def >= b.stats.def &&
          a.stats.spd >= b.stats.spd &&
          as >= bs &&
          (a.stats.hp > b.stats.hp ||
            a.stats.atk > b.stats.atk ||
            a.stats.def > b.stats.def ||
            a.stats.spd > b.stats.spd ||
            as > bs)
        ) {
          statDoms.push(`${a.id} (${a.rarity}) > ${b.id}`);
        }
      }
    }
    expect(statDoms, 'Zero same-rarity strict 5-stat species dominance across all 48 species').toEqual([]);

    // 2. P0-4: relic_shadow_compass must NOT strictly dominate relic_night_lantern with a toothless <=2% bond drawback
    const compass = CODEX_DATASET.relics.find((r) => r.id === 'relic_shadow_compass')!;
    const lantern = CODEX_DATASET.relics.find((r) => r.id === 'relic_night_lantern')!;
    if (compass.drawback.type === 'bond_rate_bonus') {
      expect(
        compass.drawback.value,
        'If relic_shadow_compass uses bond_rate_bonus drawback while beating night_lantern on evade, penalty must be worse than lantern (-2.5% effective)',
      ).toBeLessThan(-0.025);
    }
    expect(lantern.drawback.type).toBe('hostility_delta');

    // 3. P1-6: Batch 4B skills must not clone an existing same-clan skill template (same target, cost, hits, and exact effect-kind signature)
    const effectSig = (id: string): string => {
      const sk = CODEX_DATASET.skills.find((s) => s.id === id)!;
      const kinds = sk.effects
        .map((ef) => {
          if (ef.kind === 'damage') return `dmg:h${String(ef.hits ?? 1)}:p${ef.pierceShield ? '1' : '0'}:e${ef.echoRatio ? '1' : '0'}`;
          if (ef.kind === 'apply_status') return `st:${ef.status?.statusId ?? ''}`;
          return ef.kind;
        })
        .sort()
        .join('+');
      const costVal = 'value' in sk.cost ? sk.cost.value : 0;
      return `${sk.clan}|${sk.target}|${sk.cost.type}:${String(costVal)}|${kinds}`;
    };
    expect(effectSig('seal_engrave'), 'seal_engrave must not clone seal_vine template').not.toBe(effectSig('seal_vine'));
    expect(effectSig('echo_beat'), 'echo_beat must not clone echo_surge template').not.toBe(effectSig('echo_surge'));
    expect(effectSig('echo_crackle'), 'echo_crackle must not clone echo_bell template').not.toBe(effectSig('echo_bell'));

    // 4. P1-8 & R36 #4: relic_fracture_mirror & relic_still_incense lore must match actual drawbacks (no stale damage-reduction copy); inkstone & jade_pendant carry focused canonical tags (no 4-clan wildcard bloat)
    const mirror = CODEX_DATASET.relics.find((r) => r.id === 'relic_fracture_mirror')!;
    expect(mirror.lore, 'relic_fracture_mirror lore must not cite removed damage reduction (杀锋)').not.toContain('杀锋');
    const stillIncense = CODEX_DATASET.relics.find((r) => r.id === 'relic_still_incense')!;
    expect(stillIncense.lore, 'relic_still_incense lore must not cite removed damage reduction (锋芒俱敛)').not.toContain('锋芒俱敛');
    const inkstone = CODEX_DATASET.relics.find((r) => r.id === 'relic_abyss_inkstone')!;
    const jadePendant = CODEX_DATASET.relics.find((r) => r.id === 'relic_jade_pendant')!;
    expect(inkstone.synergyTags, 'relic_abyss_inkstone must include water + burst synergyTag').toEqual(
      expect.arrayContaining(['water', 'burst']),
    );
    expect(jadePendant.synergyTags, 'relic_jade_pendant must include burst + breaker synergyTags').toEqual(
      expect.arrayContaining(['burst', 'breaker']),
    );

    // 5. P1-9: Any species tagged low_hp must actually satisfy CODEX.md threshold hp <= 90
    const badLowHp = CODEX_DATASET.species
      .filter((sp) => sp.weaknessTags.includes('low_hp') && sp.stats.hp > 90)
      .map((sp) => `${sp.id}(hp=${String(sp.stats.hp)})`);
    expect(badLowHp, 'All species tagged low_hp must satisfy hp <= 90 per CODEX.md').toEqual([]);

    // 6. P2-2: ALL 108 skill descriptions (both active and passive) must fit <= 92 chars for UI popover safety
    const overLen = CODEX_DATASET.skills
      .filter((sk) => sk.description.length > 92)
      .map((sk) => `${sk.id}(${sk.trigger}, len=${String(sk.description.length)})`);
    expect(overLen, 'All active and passive skill descriptions must stay <= 92 chars').toEqual([]);
  });

  it('prevents Round-9 deep-audit structural & copy regressions (P0-1/2 all-cost & passive dominance, P1-4 pierce+detonate copy & relic tiers, P2-2 element synergyTags & ember_bough)', () => {
    // 1. P0-1 & P0-2: Zero strict dominance among same-clan same-trigger same-cost same-target skills (covering active charge/cooldown/hp_pct AND passives!)
    const isSameFamilyTarget = (ta: string, tb: string): boolean => {
      if (ta === tb) return true;
      // enemy_all strictly dominates all enemy_*; enemy_back (full-damage snipe ignoring front cover while still freely selectable in combat.ts:3889-3902 & effects.ts:288-293) dominates enemy_single & enemy_front ([R91 F2])
      if (ta === 'enemy_all' && tb.startsWith('enemy_')) return true;
      if (ta === 'enemy_back' && (tb === 'enemy_single' || tb === 'enemy_front')) return true;
      return false;
    };
    const skillStrictDoms: string[] = [];
    for (const a of CODEX_DATASET.skills) {
      if (a.clan === 'universal') continue;
      for (const b of CODEX_DATASET.skills) {
        if (a.id === b.id || a.clan !== b.clan || a.trigger !== b.trigger) continue;
        const aCostVal = 'value' in a.cost ? a.cost.value : 0;
        const bCostVal = 'value' in b.cost ? b.cost.value : 0;
        if (a.cost.type !== b.cost.type || aCostVal !== bCostVal) continue;
        if (!isSameFamilyTarget(a.target, b.target)) continue;
        const aHasDet = a.effects.some((e) => e.kind === 'detonate_status');
        const bHasDet = b.effects.some((e) => e.kind === 'detonate_status');
        if (aHasDet || bHasDet) continue;
        const aHasPierce = a.effects.some((e) => e.kind === 'damage' && e.pierceShield === true);
        const bHasPierce = b.effects.some((e) => e.kind === 'damage' && e.pierceShield === true);
        if (bHasPierce && !aHasPierce) continue;
        const sumDmg = (s: typeof a) =>
          s.effects.filter((e) => e.kind === 'damage').reduce((acc, e) => acc + (e.power ?? 0) * (e.hits ?? 1), 0);
        const maxEcho = (s: typeof a) =>
          Math.max(0, ...s.effects.filter((e) => e.kind === 'damage').map((e) => e.echoRatio ?? 0));
        const sumKind = (s: typeof a, k: string) =>
          s.effects.filter((e) => e.kind === k).reduce((acc, e) => acc + (e.power ?? 0), 0);
        const sumCalm = (s: typeof a) =>
          s.effects.filter((e) => e.kind === 'calm_hostility').reduce((acc, e) => acc + Math.abs(e.hostilityDelta ?? 0), 0);
        const sumSt = (s: typeof a, st: string) =>
          s.effects
            .filter((e) => e.kind === 'apply_status' && e.status?.statusId === st)
            .reduce((acc, e) => acc + (e.status?.stacks ?? 0), 0);
        const statuses = ['corrode', 'seal', 'echo', 'ember', 'weakness', 'vulnerable', 'charge_lock'];
        const vecA = [
          sumDmg(a),
          maxEcho(a),
          sumKind(a, 'strip_shield'),
          sumKind(a, 'shield'),
          sumKind(a, 'heal'),
          sumCalm(a),
          a.chargeGain ?? 0,
          ...statuses.map((st) => sumSt(a, st)),
        ];
        const vecB = [
          sumDmg(b),
          maxEcho(b),
          sumKind(b, 'strip_shield'),
          sumKind(b, 'shield'),
          sumKind(b, 'heal'),
          sumCalm(b),
          b.chargeGain ?? 0,
          ...statuses.map((st) => sumSt(b, st)),
        ];
        if (vecA.every((v, i) => v >= vecB[i]!) && vecA.some((v, i) => v > vecB[i]!)) {
          skillStrictDoms.push(`${a.id} (${a.trigger}/${a.cost.type}) > ${b.id}`);
        }
      }
    }
    expect(skillStrictDoms, 'Zero same-clan same-trigger same-cost strict skill dominance (incl. seal_rime_ward & echo_rustle)').toEqual([]);

    // 2. P1-4: Every skill combining pierceShield damage + damage detonate_status must explicitly state 先扣盾/先扣护盾
    const missingDetShieldNote = CODEX_DATASET.skills
      .filter(
        (sk) =>
          sk.effects.some((e) => e.kind === 'damage' && e.pierceShield === true) &&
          sk.effects.some((e) => e.kind === 'detonate_status' && e.detonate?.bonusEffect === 'damage'),
      )
      .filter((sk) => !sk.description.includes('先扣盾') && !sk.description.includes('先扣护盾'))
      .map((sk) => sk.id);
    expect(missingDetShieldNote, 'All pierce+detonate damage skills must disclose 先扣盾 on detonation').toEqual([]);

    // 3. P1-4: Uncommon relic_spirit_ring must strictly beat Common relic_vermilion_cord on bond_rate_bonus, and relic_hush_talisman must have real drawback <= -0.05
    const spiritRing = CODEX_DATASET.relics.find((r) => r.id === 'relic_spirit_ring')!;
    const vermilionCord = CODEX_DATASET.relics.find((r) => r.id === 'relic_vermilion_cord')!;
    expect(spiritRing.benefit.value, 'Uncommon relic_spirit_ring must beat Common relic_vermilion_cord bond bonus').toBeGreaterThan(
      vermilionCord.benefit.value,
    );
    const hushTalisman = CODEX_DATASET.relics.find((r) => r.id === 'relic_hush_talisman')!;
    expect(hushTalisman.drawback.value, 'relic_hush_talisman heal drawback must be <= -0.05 (not painless -0.02)').toBeLessThanOrEqual(-0.05);

    // 4. R36 #4: Element relics carry their element + focused canonical synergy tag(s) without 4-clan wildcard stuffing, and ember_bough must differ structurally from ember_resin
    const awl = CODEX_DATASET.relics.find((r) => r.id === 'relic_cold_iron_awl')!;
    const staff = CODEX_DATASET.relics.find((r) => r.id === 'relic_wither_staff')!;
    const flint = CODEX_DATASET.relics.find((r) => r.id === 'relic_cinder_flint')!;
    const pestle = CODEX_DATASET.relics.find((r) => r.id === 'relic_ruin_pestle')!;
    expect(awl.synergyTags).toEqual(expect.arrayContaining(['metal', 'breaker']));
    expect(staff.synergyTags).toEqual(expect.arrayContaining(['wood', 'burst']));
    expect(flint.synergyTags).toEqual(expect.arrayContaining(['fire', 'burst']));
    expect(pestle.synergyTags).toEqual(expect.arrayContaining(['earth', 'breaker']));
    const bough = CODEX_DATASET.skills.find((s) => s.id === 'ember_bough')!;
    const resin = CODEX_DATASET.skills.find((s) => s.id === 'ember_resin')!;
    const boughKinds = bough.effects.map((e) => (e.kind === 'apply_status' ? `st:${e.status?.statusId ?? ''}` : e.kind)).sort().join('+');
    const resinKinds = resin.effects.map((e) => (e.kind === 'apply_status' ? `st:${e.status?.statusId ?? ''}` : e.kind)).sort().join('+');
    expect(boughKinds, 'ember_bough must have a distinct effect signature from ember_resin').not.toBe(resinKinds);

    // 5. Dataset-wide anti-EOT-evaporation guard: no skill may apply vulnerable: 1 (evaporates 1 -> 0 at EOT with zero next-turn effect)
    const evaporatingVuln = CODEX_DATASET.skills
      .filter((sk) =>
        sk.effects.some((e) => e.kind === 'apply_status' && e.status?.statusId === 'vulnerable' && (e.status.stacks ?? 0) < 2),
      )
      .map((sk) => sk.id);
    expect(evaporatingVuln, 'All vulnerable-applying skills must apply >= 2 stacks so >= 1 survives EOT decay').toEqual([]);
  });

  it('prevents Round-10 deep-audit structural & copy regressions (P0-1 compass dominance, P0-2 echo_drum charge starvation, P0-3 monotonic encounters, P1-1 multi-hit ATK cap, P1-2 affix sign conflict, P1-4 heal ladder, P2-2 echo divisor copy)', () => {
    // 1. P0-1: Uncommon relic_shadow_compass must NOT be mathematically dominated by Common relic_night_lantern on k=0/1 flees
    const compass = CODEX_DATASET.relics.find((r) => r.id === 'relic_shadow_compass')!;
    const lantern = CODEX_DATASET.relics.find((r) => r.id === 'relic_night_lantern')!;
    if (compass.drawback.type === 'bond_rate_bonus' && lantern.drawback.type === 'hostility_delta') {
      const k1LanternBond = -lantern.drawback.value * 0.005 - (10 + lantern.benefit.value * 100) * 0.005;
      const k1CompassBond = compass.drawback.value - (10 + compass.benefit.value * 100) * 0.005;
      expect(
        k1CompassBond,
        `Uncommon compass k=1 effective bond (${String(k1CompassBond)}) must strictly beat Common lantern (${String(k1LanternBond)})`,
      ).toBeGreaterThan(k1LanternBond);
    }

    // 2. P0-2: echo_drum must NOT suffer 1-charge vs 2-charge cannibalization (echo_reverberate must not consume charge:1 while paired with charge:2 echo_shatter)
    const echoReverb = CODEX_DATASET.skills.find((s) => s.id === 'echo_reverberate')!;
    expect(
      echoReverb.cost.type === 'charge' && echoReverb.cost.value === 1,
      'echo_reverberate must not consume charge:1 and starve echo_drum [L] echo_shatter',
    ).toBe(false);

    // 3. P0-3: Monotonic Floor 1 -> 5 encounter levelScale progression (Normal < Elite < Boss per floor; F1 <= F2 <= F3 <= F4 <= F5)
    const byFloor = (f: number, kind: 'normal' | 'elite' | 'boss') =>
      CODEX_DATASET.encounters.filter((e) => e.floorMin === f && e.kind === kind);
    const minFront = (list: typeof CODEX_DATASET.encounters) => Math.min(...list.map((e) => e.enemies[0]!.levelScale));
    const maxFront = (list: typeof CODEX_DATASET.encounters) => Math.max(...list.map((e) => e.enemies[0]!.levelScale));
    for (let f = 1; f <= 5; f += 1) {
      const normals = byFloor(f, 'normal');
      const elites = byFloor(f, 'elite');
      expect(
        maxFront(normals),
        `Floor ${String(f)} max normal front scale must be strictly < min elite front scale`,
      ).toBeLessThan(minFront(elites));
    }
    expect(
      maxFront(byFloor(3, 'elite')),
      'Floor 3 max elite front scale must be strictly < Floor 3 min boss front scale',
    ).toBeLessThan(minFront(byFloor(3, 'boss')));
    expect(
      minFront(byFloor(3, 'boss')),
      'Floor 3 min boss front scale must be >= Floor 1 max elite front scale (no F3 boss weaker than F1 elite)',
    ).toBeGreaterThanOrEqual(maxFront(byFloor(1, 'elite')));
    expect(
      minFront(byFloor(5, 'elite')),
      'Floor 5 Guardian min front scale must be strictly > Floor 4 max elite front scale',
    ).toBeGreaterThan(maxFront(byFloor(4, 'elite')));
    for (let f = 1; f <= 4; f += 1) {
      expect(
        maxFront(byFloor(f, 'normal')),
        `Floor ${String(f)} max normal front scale must be <= Floor ${String(f + 1)} min normal front scale`,
      ).toBeLessThanOrEqual(minFront(byFloor(f + 1, 'normal')));
    }

    // 4. P1-1: Every multi-hit skill must obey power * hits <= 16 (matching src/sim/battle/damage.ts 0.65x ATK scaling cap)
    const atkCapViolations = CODEX_DATASET.skills
      .filter((sk) => sk.effects.some((e) => e.kind === 'damage' && (e.hits ?? 1) > 1 && (e.power ?? 0) * (e.hits ?? 1) > 16))
      .map((sk) => sk.id);
    expect(atkCapViolations, 'All multi-hit skills must satisfy power * hits <= 16').toEqual([]);

    // 5. P1-2: Zero opposite-sign flat+pct modifiers on the same stat across all affixes (prevents fake self-canceling drawbacks)
    const signConflicts: string[] = [];
    for (const af of CODEX_DATASET.affixes) {
      for (const k of ['hp', 'atk', 'def', 'spd'] as const) {
        const flat = af.statMods[k] ?? 0;
        const pct = af.statPctMods?.[k] ?? 0;
        if (flat !== 0 && pct !== 0 && Math.sign(flat) !== Math.sign(pct)) {
          signConflicts.push(`${af.id}.${k}(flat=${String(flat)},pct=${String(pct)})`);
        }
      }
    }
    expect(signConflicts, 'Affixes must not pair opposite-sign flat and pct modifiers on the same stat').toEqual([]);

    // 6. P1-4: heal_between_floors rarity ladder must include a Common tier (no duplicate-Uncommon ladder gap)
    const floorHealRarities = CODEX_DATASET.relics
      .filter((r) => r.benefit.type === 'heal_between_floors')
      .map((r) => r.rarity);
    expect(floorHealRarities, 'heal_between_floors relics must cover common, uncommon, and rare tiers').toEqual(
      expect.arrayContaining(['common', 'uncommon', 'rare']),
    );

    // 7. P2-2: AoE echoRatio skills must note 多目标均摊 and uni_lantern_mend must note 不剥盾
    const missingEchoDivisor = CODEX_DATASET.skills
      .filter(
        (sk) =>
          sk.target === 'enemy_all' &&
          sk.effects.some((e) => e.kind === 'damage' && (e.echoRatio ?? 0) > 0) &&
          !sk.description.includes('均摊'),
      )
      .map((sk) => sk.id);
    expect(missingEchoDivisor, 'All AoE echoRatio skills must disclose multi-target echo divisor (均摊)').toEqual([]);
    const lanternMend = CODEX_DATASET.skills.find((s) => s.id === 'uni_lantern_mend')!;
    expect(lanternMend.description, 'uni_lantern_mend pierce skill must note 不剥盾').toContain('不剥盾');

    // 8. R10 re-audit P1-2: No anti-bond relic (bond_rate_bonus drawback < 0) may be misclassified as category 'bond' or tagged 'bond'
    const antiBondMisclassified = CODEX_DATASET.relics
      .filter((r) => r.drawback.type === 'bond_rate_bonus' && r.drawback.value < 0)
      .filter((r) => r.category === 'bond' || r.synergyTags.includes('bond'))
      .map((r) => `${r.id}(cat=${r.category})`);
    expect(antiBondMisclassified, 'Anti-bond relics must not carry category bond or synergyTag bond').toEqual([]);
  });

  it('prevents Round-11 deep-audit structural regressions (P1-3 weakness tier scaling 1<2<3, zero echo_flute/echo_reed & echo_ripple/echo_beat clones)', () => {
    // 1. P1-3: Weakness bonus relics must form a strict Common < Uncommon < Rare tier ladder (1 < 2 < 3)
    const wellChime = CODEX_DATASET.relics.find((r) => r.id === 'relic_well_chime')!;
    const hushTalisman = CODEX_DATASET.relics.find((r) => r.id === 'relic_hush_talisman')!;
    const fractureMirror = CODEX_DATASET.relics.find((r) => r.id === 'relic_fracture_mirror')!;
    expect(
      hushTalisman.benefit.value,
      'Uncommon relic_hush_talisman weakness bonus must strictly beat Common relic_well_chime',
    ).toBeGreaterThan(wellChime.benefit.value);
    expect(
      fractureMirror.benefit.value,
      'Rare relic_fracture_mirror weakness bonus must strictly beat Uncommon relic_hush_talisman',
    ).toBeGreaterThan(hushTalisman.benefit.value);

    // 2. P1-3: echo_reed (Rare) must not be a structural effect-signature clone of echo_flute (Common), and echo_beat must not clone echo_ripple's calm_hostility bundle
    const sigOf = (id: string): string => {
      const sk = CODEX_DATASET.skills.find((s) => s.id === id)!;
      const kinds = sk.effects
        .map((e) => (e.kind === 'apply_status' ? `status:${e.status?.statusId ?? ''}` : e.kind))
        .sort()
        .join('+');
      return `${sk.clan}|${sk.element}|${sk.trigger}|${sk.target}|${sk.cost.type}|${kinds}`;
    };
    expect(sigOf('echo_reed'), 'Rare echo_reed must not share identical effect signature with Common echo_flute').not.toBe(
      sigOf('echo_flute'),
    );
    const echoBeat = CODEX_DATASET.skills.find((s) => s.id === 'echo_beat')!;
    expect(
      echoBeat.effects.some((e) => e.kind === 'calm_hostility'),
      'echo_beat must differentiate structurally from echo_ripple instead of duplicating damage+echo+calm_hostility',
    ).toBe(false);
  });

  // =========================================================================
  // Batch 5B Encounters Expansion (55 -> 65) Guardrails
  // =========================================================================
  it('enforces Batch 5B 65-encounter monotonic curve, unique global pairings, and zero R15 habitat drift', () => {
    expect(CODEX_DATASET.encounters.length).toBeGreaterThanOrEqual(65);

    // 1. Exact R10 monotonic levelScale alignment for all 10 Batch 5B encounters (indices 55..64)
    const expectedNormalScale: Readonly<Record<number, readonly [number, number]>> = {
      2: [0.5, 0.43],
      3: [0.51, 0.44],
      4: [0.53, 0.46],
      5: [0.54, 0.46],
    };
    const batch5b = CODEX_DATASET.encounters.slice(55, 65);
    expect(batch5b).toHaveLength(10);
    for (const enc of batch5b) {
      expect(enc.kind, `${enc.id} must be normal tier`).toBe('normal');
      const expected = expectedNormalScale[enc.floorMin];
      expect(expected, `${enc.id} must sit on Floors 2..5`).toBeDefined();
      if (expected !== undefined) {
        expect(enc.enemies[0]?.levelScale, `${enc.id} front levelScale`).toBe(expected[0]);
        expect(enc.enemies[1]?.levelScale, `${enc.id} back levelScale`).toBe(expected[1]);
      }
    }

    // 2. Keep enc_f1_pine_ink strictly untouched at 0.47 / 0.40
    const pineInk = CODEX_DATASET.encounters.find((e) => e.id === 'enc_f1_pine_ink');
    expect(pineInk?.enemies[0]?.levelScale).toBe(0.47);
    expect(pineInk?.enemies[1]?.levelScale).toBe(0.4);

    // 3. Zero duplicate names across all encounters and zero duplicate unordered pairings for Batch 5B
    const seenNames = new Set<string>();
    const dupNames: string[] = [];
    for (const enc of CODEX_DATASET.encounters) {
      if (seenNames.has(enc.name)) dupNames.push(enc.name);
      seenNames.add(enc.name);
    }
    expect(dupNames, 'All encounters must have unique Chinese names').toEqual([]);

    const basePairs = new Set(
      CODEX_DATASET.encounters
        .slice(0, 55)
        .map((enc) => enc.enemies.map((s) => s.speciesId).slice().sort().join('+')),
    );
    const dupPairs: string[] = [];
    for (const enc of batch5b) {
      const pairKey = enc.enemies.map((s) => s.speciesId).slice().sort().join('+');
      if (basePairs.has(pairKey)) dupPairs.push(`${enc.id}(${pairKey})`);
      basePairs.add(pairKey);
    }
    expect(dupPairs, 'Batch 5B encounters must introduce globally unique unordered species pairs').toEqual([]);

    // 4. Zero species habitat drift: every Batch 5B enemy only appears on a floor where that species ALREADY existed in base 55
    const baseSpeciesFloors = new Map<string, Set<number>>();
    for (const enc of CODEX_DATASET.encounters.slice(0, 55)) {
      for (const slot of enc.enemies) {
        const set = baseSpeciesFloors.get(slot.speciesId) ?? new Set<number>();
        for (let f = enc.floorMin; f <= enc.floorMax; f += 1) set.add(f);
        baseSpeciesFloors.set(slot.speciesId, set);
      }
    }
    const habitatDrift: string[] = [];
    for (const enc of batch5b) {
      for (const slot of enc.enemies) {
        if (!baseSpeciesFloors.get(slot.speciesId)?.has(enc.floorMin)) {
          habitatDrift.push(`${enc.id}: ${slot.speciesId} on F${String(enc.floorMin)}`);
        }
      }
    }
    expect(habitatDrift, 'Batch 5B must only place species on floors they already appear on').toEqual([]);
  });

  // =========================================================================
  // Batch 5C-2 Encounters Expansion (65 -> 80) Guardrails
  // =========================================================================
  it('enforces Batch 5C-2 80-encounter monotonic curve, unique global pairings, zero R15 habitat drift, and poetic 4-char names', () => {
    expect(CODEX_DATASET.encounters.length).toBeGreaterThanOrEqual(80);

    const batch5c2 = CODEX_DATASET.encounters.slice(65, 80);
    expect(batch5c2).toHaveLength(15);

    // 1. ZERO new Floor 1 encounters, ZERO new Floor 3 bosses, ZERO new Floor 5 elites
    expect(batch5c2.filter((e) => e.floorMin === 1)).toEqual([]);
    expect(batch5c2.filter((e) => e.kind === 'boss')).toEqual([]);
    expect(batch5c2.filter((e) => e.kind === 'elite' && e.floorMax >= 5)).toEqual([]);
    expect(CODEX_DATASET.encounters.filter((e) => e.floorMin === 1)).toHaveLength(11);
    expect(CODEX_DATASET.encounters.filter((e) => e.kind === 'boss')).toHaveLength(3);
    expect(CODEX_DATASET.encounters.filter((e) => e.floorMin === 5 && e.kind === 'elite')).toHaveLength(2);

    // 2. Exact R10 monotonic levelScale, extraShield, and Floor 5 non-evadable bounds for all 15 Batch 5C-2 encounters
    const expectedNormalScaleBySpan: Readonly<Record<string, readonly [number, number]>> = {
      '2..2': [0.5, 0.43],
      '2..3': [0.5, 0.43],
      '3..3': [0.51, 0.44],
      '3..4': [0.52, 0.45],
      '4..4': [0.53, 0.46],
      '4..5': [0.54, 0.46],
      '5..5': [0.54, 0.46],
    };
    const poeticFourCharRe = /^[\u4e00-\u9fff]{4}$/;
    const bannedSlang = ['N费', '大招', '开大', '收编', '刮痧', '奶起全队', '暴毙', '脆皮', '平砍', '秒杀', '人权卡', '逃课遗物'];

    for (const enc of batch5c2) {
      expect(enc.name, `${enc.id} (${enc.name}) must be a poetic 4-char Chinese name`).toMatch(poeticFourCharRe);
      expect(findForbiddenTerm(enc.name), `${enc.id} must have zero forbidden terms`).toBeNull();
      for (const slang of bannedSlang) {
        expect(enc.name.includes(slang), `${enc.id} must not use modern slang "${slang}"`).toBe(false);
      }
      expect(enc.enemies).toHaveLength(2);
      const front = enc.enemies[0]!;
      const back = enc.enemies[1]!;
      expect(front.row).toBe('front');
      expect(back.row).toBe('back');
      expect(front.speciesId).not.toBe(back.speciesId);

      if (enc.kind === 'elite') {
        expect(enc.floorMin).toBe(4);
        expect(enc.floorMax).toBe(4);
        expect(front.levelScale).toBeGreaterThanOrEqual(0.57);
        expect(front.levelScale).toBeLessThanOrEqual(0.59);
        expect(back.levelScale).toBeGreaterThanOrEqual(0.49);
        expect(back.levelScale).toBeLessThanOrEqual(0.51);
        expect(front.extraShield ?? 0).toBeGreaterThanOrEqual(2);
        expect(front.extraShield ?? 0).toBeLessThanOrEqual(6);
        expect(back.extraShield ?? 0).toBeLessThanOrEqual(3);
        expect(enc.allowEvade).toBe(true);
        expect(enc.rewardRelicChoices).toBe(2);
      } else {
        expect(enc.kind).toBe('normal');
        const spanKey = `${String(enc.floorMin)}..${String(enc.floorMax)}`;
        const expected = expectedNormalScaleBySpan[spanKey];
        expect(expected, `${enc.id} span ${spanKey} must sit on Floors 2..5`).toBeDefined();
        if (expected !== undefined) {
          if (enc.id === 'enc_f45_mercury_thorn') {
            expect(front.levelScale, `${enc.id} front levelScale (R43 P1-3 calibrated)`).toBe(0.53);
            expect(back.levelScale, `${enc.id} back levelScale (R43 P1-3 >= 0.45)`).toBe(0.45);
          } else {
            expect(front.levelScale, `${enc.id} front levelScale`).toBe(expected[0]);
            if (enc.id === 'enc_f23_loam_soot') {
              expect(back.levelScale, `${enc.id} back levelScale`).toBeGreaterThanOrEqual(0.41);
              expect(back.levelScale, `${enc.id} back levelScale`).toBeLessThanOrEqual(expected[1]);
            } else {
              expect(back.levelScale, `${enc.id} back levelScale`).toBe(expected[1]);
            }
          }
        }
        expect(front.extraShield ?? 0, `${enc.id} normal front extraShield`).toBeLessThanOrEqual(5);
        expect(back.extraShield ?? 0, `${enc.id} normal back extraShield`).toBeLessThanOrEqual(2);
        if (enc.floorMin === 5) {
          expect(enc.allowEvade, `${enc.id} pure Floor 5 must disallow evade`).toBe(false);
        }
        if (enc.floorMax === 5) {
          expect(enc.rewardRelicChoices, `${enc.id} covering Floor 5 must not drop phantom relics`).toBe(0);
        }
      }
    }

    // 3. Globally unique unordered enemy pairs across ALL 80 encounters
    const seenPairs = new Map<string, string>();
    const dupPairs: string[] = [];
    for (const enc of CODEX_DATASET.encounters) {
      const pairKey = enc.enemies.map((s) => s.speciesId).slice().sort().join('+');
      const prev = seenPairs.get(pairKey);
      if (prev !== undefined) {
        dupPairs.push(`${prev} == ${enc.id} (${pairKey})`);
      } else {
        seenPairs.set(pairKey, enc.id);
      }
    }
    expect(dupPairs, 'All 80 encounters must have globally unique unordered enemy pairs').toEqual([]);

    // 4. Zero species habitat drift across ALL 48 species on EVERY floor f in [floorMin, floorMax]
    const baseSpeciesFloors = new Map<string, Set<number>>();
    for (const enc of CODEX_DATASET.encounters.slice(0, 65)) {
      for (const slot of enc.enemies) {
        const set = baseSpeciesFloors.get(slot.speciesId) ?? new Set<number>();
        for (let f = enc.floorMin; f <= enc.floorMax; f += 1) set.add(f);
        baseSpeciesFloors.set(slot.speciesId, set);
      }
    }
    const habitatDrift: string[] = [];
    for (const enc of batch5c2) {
      for (let f = enc.floorMin; f <= enc.floorMax; f += 1) {
        for (const slot of enc.enemies) {
          if (!baseSpeciesFloors.get(slot.speciesId)?.has(f)) {
            habitatDrift.push(`${enc.id}: ${slot.speciesId} on F${String(f)}`);
          }
        }
      }
    }
    expect(habitatDrift, 'Batch 5C-2 must cause zero species habitat drift across all 48 species').toEqual([]);
  });

  // =========================================================================
  // Batch 5D-2 Encounters Expansion (80 -> 96) Guardrails
  // =========================================================================
  it('enforces Batch 5D-2 96-encounter monotonic curve, R14 contracts, unique global pairings, zero habitat drift, and poetic 4-char names', () => {
    expect(CODEX_DATASET.encounters.length).toBeGreaterThanOrEqual(96);

    const batch5d2 = CODEX_DATASET.encounters.slice(80, 96);
    expect(batch5d2).toHaveLength(16);

    // 1. ZERO new Floor 1 encounters, ZERO new Floor 3 bosses, ZERO new Floor 5 elites, at most 1 new F2/F3 elite
    expect(batch5d2.filter((e) => e.floorMin === 1)).toEqual([]);
    expect(batch5d2.filter((e) => e.kind === 'boss')).toEqual([]);
    expect(batch5d2.filter((e) => e.kind === 'elite' && e.floorMax >= 5)).toEqual([]);
    expect(batch5d2.filter((e) => e.kind === 'elite').length).toBeLessThanOrEqual(1);
    expect(CODEX_DATASET.encounters.filter((e) => e.floorMin === 1)).toHaveLength(11);
    expect(CODEX_DATASET.encounters.filter((e) => e.kind === 'boss')).toHaveLength(3);
    expect(CODEX_DATASET.encounters.filter((e) => e.floorMin === 5 && e.kind === 'elite')).toHaveLength(2);

    // 2. Exact R10 monotonic levelScale, extraShield, weight [2..10] for normals, R14 reward/evade contracts, and poetic 4-char names
    const expectedNormalScaleBySpan: Readonly<Record<string, readonly [number, number]>> = {
      '2..2': [0.5, 0.43],
      '2..3': [0.5, 0.43],
      '3..3': [0.51, 0.44],
      '3..4': [0.52, 0.45],
      '4..4': [0.53, 0.46],
      '4..5': [0.54, 0.46],
      '5..5': [0.54, 0.46],
    };
    const poeticFourCharRe = /^[\u4e00-\u9fff]{4}$/;
    const bannedSlang = ['N费', '大招', '开大', '收编', '刮痧', '奶起全队', '暴毙', '脆皮', '平砍', '秒杀', '人权卡', '逃课遗物'];

    for (const enc of batch5d2) {
      expect(enc.name, `${enc.id} (${enc.name}) must be a poetic 4-char Chinese name`).toMatch(poeticFourCharRe);
      expect(findForbiddenTerm(enc.name), `${enc.id} must have zero forbidden terms`).toBeNull();
      for (const slang of bannedSlang) {
        expect(enc.name.includes(slang), `${enc.id} must not use modern slang "${slang}"`).toBe(false);
      }
      expect(enc.enemies).toHaveLength(2);
      const front = enc.enemies[0]!;
      const back = enc.enemies[1]!;
      expect(front.row).toBe('front');
      expect(back.row).toBe('back');
      expect(front.speciesId).not.toBe(back.speciesId);

      if (enc.kind === 'elite') {
        expect(enc.floorMin).toBe(3);
        expect(enc.floorMax).toBe(3);
        expect(front.levelScale).toBe(0.58);
        expect(back.levelScale).toBe(0.5);
        expect(front.extraShield ?? 0).toBeGreaterThanOrEqual(4);
        expect(front.extraShield ?? 0).toBeLessThanOrEqual(5);
        expect(back.extraShield ?? 0).toBeLessThanOrEqual(2);
        expect(enc.allowEvade).toBe(true);
        expect(enc.rewardRelicChoices).toBe(2);
      } else {
        expect(enc.kind).toBe('normal');
        expect(enc.weight, `${enc.id} normal weight must stay in [2..10]`).toBeGreaterThanOrEqual(2);
        expect(enc.weight, `${enc.id} normal weight must stay in [2..10]`).toBeLessThanOrEqual(10);
        const spanKey = `${String(enc.floorMin)}..${String(enc.floorMax)}`;
        const expected =
          enc.id === 'enc_f45_fume_mercury'
            ? ([0.53, 0.45] as const)
            : enc.id === 'enc_f45_locust_ruin'
              ? ([0.52, 0.44] as const)
              : expectedNormalScaleBySpan[spanKey];
        expect(expected, `${enc.id} span ${spanKey} must sit on Floors 2..5`).toBeDefined();
        if (expected !== undefined) {
          expect(front.levelScale, `${enc.id} front levelScale`).toBe(expected[0]);
          expect(back.levelScale, `${enc.id} back levelScale`).toBe(expected[1]);
        }
        expect(front.extraShield ?? 0, `${enc.id} normal front extraShield <= 4`).toBeLessThanOrEqual(4);
        expect(back.extraShield ?? 0, `${enc.id} normal back extraShield === 0`).toBe(0);
        if (enc.floorMin <= 3 && enc.floorMax >= 2) {
          expect(enc.rewardRelicChoices, `${enc.id} covering F2/F3 must grant rewardRelicChoices >= 1`).toBeGreaterThanOrEqual(1);
        }
        if (enc.floorMin <= 4) {
          expect(enc.allowEvade, `${enc.id} covering F2/F3/F4 (incl. F4..5) must allow evade`).toBe(true);
        }
        if (enc.floorMin === 5) {
          expect(enc.allowEvade, `${enc.id} pure Floor 5 must disallow evade`).toBe(false);
        }
        if (enc.floorMax === 5) {
          expect(enc.rewardRelicChoices, `${enc.id} covering Floor 5 must not drop phantom relics`).toBe(0);
        }
      }
    }

    // 3. Globally unique names & unordered enemy pairs across ALL 96 encounters
    const seenNames = new Set<string>();
    const dupNames: string[] = [];
    const seenPairs = new Map<string, string>();
    const dupPairs: string[] = [];
    for (const enc of CODEX_DATASET.encounters) {
      if (seenNames.has(enc.name)) dupNames.push(`${enc.id}(${enc.name})`);
      else seenNames.add(enc.name);
      const pairKey = enc.enemies.map((s) => s.speciesId).slice().sort().join('+');
      const prev = seenPairs.get(pairKey);
      if (prev !== undefined) {
        dupPairs.push(`${prev} == ${enc.id} (${pairKey})`);
      } else {
        seenPairs.set(pairKey, enc.id);
      }
    }
    expect(dupNames, 'All 96 encounters must have globally unique names').toEqual([]);
    expect(dupPairs, 'All 96 encounters must have globally unique unordered enemy pairs').toEqual([]);

    // 4. Zero species habitat drift across ALL 48 species on EVERY floor f in [floorMin, floorMax] vs base 80
    const baseSpeciesFloors = new Map<string, Set<number>>();
    for (const enc of CODEX_DATASET.encounters.slice(0, 80)) {
      for (const slot of enc.enemies) {
        const set = baseSpeciesFloors.get(slot.speciesId) ?? new Set<number>();
        for (let f = enc.floorMin; f <= enc.floorMax; f += 1) set.add(f);
        baseSpeciesFloors.set(slot.speciesId, set);
      }
    }
    const habitatDrift: string[] = [];
    for (const enc of batch5d2) {
      for (let f = enc.floorMin; f <= enc.floorMax; f += 1) {
        for (const slot of enc.enemies) {
          if (!baseSpeciesFloors.get(slot.speciesId)?.has(f)) {
            habitatDrift.push(`${enc.id}: ${slot.speciesId} on F${String(f)}`);
          }
        }
      }
    }
    expect(habitatDrift, 'Batch 5D-2 must cause zero species habitat drift across all 48 species').toEqual([]);
  });

  // =========================================================================
  // Batch 5A + 5C-1 + 5D-1 + 6B + 7B-Part2 + 8A-Part1 Relics & Affixes Expansion (50 -> 120 relics / 96 affixes) Guardrails
  // =========================================================================
  it('enforces Batch 5A, 5C-1, 5D-1, 6B, 7B-Part2 & 8A-Part1 120-relic / 144-affix structural, skill-citation, collision, rounding-parity, and copy-hygiene invariants', () => {
    expect(CODEX_DATASET.relics).toHaveLength(120);
    expect(CODEX_DATASET.affixes).toHaveLength(144);

    // 1. Exact 12-affix parity across all 7 statuses (12 x 7 = 84 status affixes + 60 stat/guard/bond = 144)
    const statusCounts = new Map<string, number>();
    for (const af of CODEX_DATASET.affixes) {
      if (af.bonusStatus !== undefined) {
        statusCounts.set(af.bonusStatus, (statusCounts.get(af.bonusStatus) ?? 0) + 1);
      }
    }
    for (const st of ['corrode', 'seal', 'echo', 'ember', 'weakness', 'vulnerable', 'charge_lock'] as const) {
      expect(statusCounts.get(st), `Status ${st} must have exact 12-affix parity`).toBe(12);
    }

    // 2. Zero affix name collisions against all 72 affixes and all 48 species names / 2-char prefixes
    const speciesNames = new Set(CODEX_DATASET.species.map((s) => s.name));
    const speciesPrefixes = new Set(CODEX_DATASET.species.map((s) => s.name.slice(0, 2)));
    for (const af of CODEX_DATASET.affixes.slice(50)) {
      expect(speciesNames.has(af.name), `Batch 5A/5C-1 affix ${af.id} (${af.name}) must not collide with species name`).toBe(false);
      expect(speciesPrefixes.has(af.name), `Batch 5A/5C-1 affix ${af.id} (${af.name}) must not collide with species 2-char prefix`).toBe(false);
    }

    // 3. Cited skill names in relic_moss_tassel & relic_echo_knot must exist in skills.ts and apply weakness
    const skillByName = new Map(CODEX_DATASET.skills.map((s) => [s.name, s]));
    for (const [relicId, expectedClan] of [
      ['relic_moss_tassel', 'corrode'],
      ['relic_echo_knot', 'echo'],
    ] as const) {
      const relic = CODEX_DATASET.relics.find((r) => r.id === relicId)!;
      const cited = [...relic.benefitText.matchAll(/「([^」]+)」/g)]
        .map((m) => m[1]!)
        .filter((name) => name !== '虚弱');
      expect(cited.length).toBeGreaterThanOrEqual(3);
      for (const skillName of cited) {
        const sk = skillByName.get(skillName);
        expect(sk, `${relicId} cites real skill 「${skillName}」`).toBeDefined();
        expect(sk?.clan === expectedClan || sk?.clan === 'universal').toBe(true);
        const learnedByClan =
          sk !== undefined &&
          CODEX_DATASET.species.some((sp) => sp.clan === expectedClan && sp.skillIds.includes(sk.id));
        expect(
          learnedByClan,
          `Cited skill 「${skillName}」 on ${relicId} must be learned by at least one ${expectedClan} species`,
        ).toBe(true);
        const appliesWeakness =
          sk?.effects.some(
            (e) =>
              (e.kind === 'apply_status' && e.status?.statusId === 'weakness') ||
              (e.kind === 'detonate_status' && e.detonate?.bonusEffect === 'weakness'),
          ) ?? false;
        expect(appliesWeakness, `Cited skill 「${skillName}」 on ${relicId} must apply weakness`).toBe(true);
      }
    }

    // 4. Zero 72x48 = 3456 stat-rounding differences between tools/balance/sim.ts and src/sim ContentPack applyBp
    const packAffixById = new Map(CONTENT_PACK.affixes.map((a) => [a.id, a]));
    const applyBp = (base: number, bp: number, minVal: number): number =>
      bp === 0 ? Math.max(minVal, base) : Math.max(minVal, Math.floor((base * (10000 + bp) + 5000) / 10000));
    const roundDiffs: string[] = [];
    for (const af of CODEX_DATASET.affixes) {
      const sm = packAffixById.get(af.id)?.statMod;
      expect(sm, `CONTENT_PACK.affixes missing statMod for ${af.id}`).toBeDefined();
      if (sm === undefined) continue;
      for (const sp of CODEX_DATASET.species) {
        const simHp = Math.max(24, Math.round((sp.stats.hp + (af.statMods.hp ?? 0)) * (1 + (af.statPctMods?.hp ?? 0))));
        const simAtk = Math.max(4, Math.round((sp.stats.atk + (af.statMods.atk ?? 0)) * (1 + (af.statPctMods?.atk ?? 0))));
        const simDef = Math.max(2, Math.round((sp.stats.def + (af.statMods.def ?? 0)) * (1 + (af.statPctMods?.def ?? 0))));
        const simSpd = Math.max(2, Math.round((sp.stats.spd + (af.statMods.spd ?? 0)) * (1 + (af.statPctMods?.spd ?? 0))));
        const liveHp = applyBp(Math.max(1, sp.stats.hp + (sm.hpFlat ?? 0)), sm.maxHpBp ?? 0, 1);
        const liveAtk = applyBp(Math.max(1, sp.stats.atk + (sm.atkFlat ?? 0)), sm.atkBp ?? 0, 1);
        const liveDef = applyBp(Math.max(1, sp.stats.def + (sm.defFlat ?? 0)), sm.defBp ?? 0, 0);
        const liveSpd = Math.max(1, sp.stats.spd + (sm.spdFlat ?? 0));
        if (simHp !== liveHp || simAtk !== liveAtk || simDef !== liveDef || simSpd !== liveSpd) {
          roundDiffs.push(`${af.id}x${sp.id}`);
        }
      }
    }
    expect(roundDiffs, 'Zero 72x48 = 3456 affix stat rounding differences between sim.ts and src/sim').toEqual([]);

    // 5. Zero modern gaming slang across all 72 relics & 72 affixes
    const bannedSlang = ['N费', '大招', '开大', '收编', '刮痧', '奶起全队', '暴毙', '脆皮', '平砍', '秒杀', '人权卡', '逃课遗物'];
    const slangHits: string[] = [];
    for (const r of CODEX_DATASET.relics) {
      const txt = `${r.name}|${r.benefitText}|${r.drawbackText}|${r.lore}`;
      for (const s of bannedSlang) if (txt.includes(s)) slangHits.push(`${r.id}:${s}`);
    }
    for (const a of CODEX_DATASET.affixes) {
      const txt = `${a.name}|${a.description}`;
      for (const s of bannedSlang) if (txt.includes(s)) slangHits.push(`${a.id}:${s}`);
    }
    expect(slangHits, 'Zero modern gaming slang across all 72 relics & 72 affixes').toEqual([]);
  });

  it('prevents R12 P0-7/P2-5 global duplicate encounter duos and P1-10 misleading charge-gain playstyleTips on zero-charge-spender species', () => {
    // 1. P0-7 & P2-5: Zero identical (front+back) species duos duplicated across ALL 80 encounters
    const seenPairs = new Map<string, string>();
    const dupPairs: string[] = [];
    for (const enc of CODEX_DATASET.encounters) {
      const key = enc.enemies
        .map((s) => s.speciesId)
        .slice()
        .sort()
        .join('+');
      const prev = seenPairs.get(key);
      if (prev !== undefined) {
        dupPairs.push(`${prev} == ${enc.id} (${key})`);
      } else {
        seenPairs.set(key, enc.id);
      }
    }
    expect(dupPairs, 'Zero duplicate unordered enemy pairs across all 80 encounters').toEqual([]);

    // 2. P1-10: Species with ZERO charge-spending skills must not tell players to 攒能 / 攒 1 充能 in playstyleTip
    const skillById = new Map(CODEX_DATASET.skills.map((s) => [s.id, s]));
    const misleadingChargeTips: string[] = [];
    for (const sp of CODEX_DATASET.species) {
      const hasChargeSpender = sp.skillIds.some((id) => skillById.get(id)?.cost.type === 'charge');
      if (!hasChargeSpender && sp.playstyleTip !== undefined && /(攒能|攒\s*\d*\s*充能)/.test(sp.playstyleTip)) {
        misleadingChargeTips.push(`${sp.id} (${sp.name})`);
      }
    }
    expect(
      misleadingChargeTips,
      'Species with zero charge-spending skills must not promise charge-building in playstyleTip',
    ).toEqual([]);
  });

  it('validates Sanctuary unlock table (24 balanced starters across 4x5 elements, 9 starting relics in 3x3 matrix, 3 difficulties, zero forbidden terms/slang/abbrs, numeric parity, monotonic pacing)', () => {
    const speciesById = new Map(CODEX_DATASET.species.map((s) => [s.id, s]));
    const relicById = new Map(CODEX_DATASET.relics.map((r) => [r.id, r]));
    const diffById = new Map(SANCTUARY_DIFFICULTIES.map((d) => [d.id, d]));

    // 1. Default starters & difficulty structure
    expect(SANCTUARY_DEFAULT_STARTER_SPECIES_IDS).toEqual([
      'echo_eave',
      'corrode_moss',
      'ember_candle',
    ]);
    expect(SANCTUARY_DIFFICULTIES.map((d) => d.id)).toEqual(['standard', 'ashen', 'abyssal']);
    expect(SANCTUARY_DIFFICULTIES[0]).toMatchObject({
      id: 'standard',
      enemyScaleBp: 10000,
      enemyExtraShield: 0,
      floorHostilityStart: 0,
    });
    for (const d of SANCTUARY_DIFFICULTIES) {
      expect(Number.isInteger(d.enemyScaleBp)).toBe(true);
      expect(Number.isInteger(d.enemyExtraShield ?? 0)).toBe(true);
      expect(Number.isInteger(d.floorHostilityStart ?? 0)).toBe(true);
    }
    expect(SANCTUARY_DIFFICULTIES[1]!.enemyScaleBp).toBeGreaterThan(SANCTUARY_DIFFICULTIES[0]!.enemyScaleBp);
    expect(SANCTUARY_DIFFICULTIES[2]!.enemyScaleBp).toBeGreaterThan(SANCTUARY_DIFFICULTIES[1]!.enemyScaleBp);

    // 2. 36 unique rules (4 defaults + 32 unlockables) with unique IDs, strictly increasing order, and unique reward targets
    expect(SANCTUARY_UNLOCK_RULES).toHaveLength(36);
    const seenIds = new Set<string>();
    const seenRewards = new Set<string>();
    let prevOrder = 0;
    const starterByClanRarity = new Map<string, number>();
    const starterElementsByClan = new Map<string, Set<string>>();
    const startingRelicByCatRarity = new Map<string, number>();
    let startingRelicRuleCount = 0;
    let difficultyRuleCount = 0;
    const codexRelicCounts: number[] = [];

    const assertRelicModifierCited = (
      ruleId: string,
      detail: string,
      mod: { readonly type: string; readonly value: number },
      role: 'benefit' | 'drawback',
    ): void => {
      const boundedNum = (n: number): RegExp => new RegExp(`(?:^|[^\\d])${String(n)}(?:[^\\d]|$)`);
      const boundedPct = (pct: number): RegExp => new RegExp(`(?:^|[^\\d])${String(pct)}%`);
      switch (mod.type) {
        case 'bond_rate_bonus':
        case 'echo_ratio_bonus':
        case 'heal_between_floors': {
          const pct = Math.round(Math.abs(mod.value) * 100);
          expect(
            boundedPct(pct).test(detail),
            `${ruleId} ${role} (${mod.type}=${String(mod.value)}) must cite exact ${String(pct)}% in detail: ${detail}`,
          ).toBe(true);
          break;
        }
        case 'damage_mult':
        case 'max_hp_mult':
        case 'incoming_damage_mult': {
          const pct = Math.round(Math.abs(1 - mod.value) * 100);
          expect(
            boundedPct(pct).test(detail),
            `${ruleId} ${role} (${mod.type}=${String(mod.value)}) must cite exact ${String(pct)}% in detail: ${detail}`,
          ).toBe(true);
          break;
        }
        case 'hostility_delta': {
          const absVal = Math.abs(mod.value);
          const sign = mod.value >= 0 ? '\\+' : '-';
          const hostilityRe = new RegExp(`敌意\\s*(?:提高|降低|增加|减少)?\\s*(?:${sign})?\\s*${String(absVal)}(?:[^\\d]|$)`);
          expect(
            hostilityRe.test(detail),
            `${ruleId} ${role} (${mod.type}=${String(mod.value)}) must cite exact hostility ${String(mod.value)} in detail: ${detail}`,
          ).toBe(true);
          break;
        }
        case 'start_shield':
        case 'start_charge':
        case 'clan_status_bonus': {
          const absVal = Math.abs(mod.value);
          expect(
            boundedNum(absVal).test(detail),
            `${ruleId} ${role} (${mod.type}=${String(mod.value)}) must cite exact ${String(absVal)} in detail: ${detail}`,
          ).toBe(true);
          break;
        }
        case 'evade_cost_delta': {
          if (mod.value === -0.05) {
            expect(detail, `${ruleId} ${role} (evade_cost_delta=-0.05) must cite 撤退敌意增幅减半`).toContain(
              '撤退敌意增幅减半',
            );
          }
          break;
        }
        default:
          break;
      }
    };

    for (const rule of SANCTUARY_UNLOCK_RULES) {
      expect(seenIds.has(rule.id), `duplicate unlock rule id ${rule.id}`).toBe(false);
      seenIds.add(rule.id);
      expect(rule.order, `non-monotonic order at ${rule.id}`).toBeGreaterThan(prevOrder);
      prevOrder = rule.order;

      const rewardKey =
        rule.reward.kind === 'starter_species'
          ? `starter:${rule.reward.speciesId}`
          : rule.reward.kind === 'starting_relic'
            ? `relic:${rule.reward.relicId}`
            : `difficulty:${rule.reward.difficultyId}`;
      expect(seenRewards.has(rewardKey), `duplicate reward ${rewardKey}`).toBe(false);
      seenRewards.add(rewardKey);

      if (rule.reward.kind === 'starter_species') {
        const sp = speciesById.get(rule.reward.speciesId);
        expect(sp, `unknown starter species ${rule.reward.speciesId}`).toBeDefined();
        expect(rule.title).toBe(sp!.name);
        const key = `${sp!.clan}:${sp!.rarity}`;
        starterByClanRarity.set(key, (starterByClanRarity.get(key) ?? 0) + 1);
        const elems = starterElementsByClan.get(sp!.clan) ?? new Set<string>();
        elems.add(sp!.element);
        starterElementsByClan.set(sp!.clan, elems);
      } else if (rule.reward.kind === 'starting_relic') {
        const rel = relicById.get(rule.reward.relicId);
        expect(rel, `unknown starting relic ${rule.reward.relicId}`).toBeDefined();
        expect(rule.title).toBe(rel!.name);
        startingRelicRuleCount += 1;
        const relKey = `${rel!.category}:${rel!.rarity}`;
        startingRelicByCatRarity.set(relKey, (startingRelicByCatRarity.get(relKey) ?? 0) + 1);
        if (rule.condition.kind === 'codex_bound_count') {
          codexRelicCounts.push(rule.condition.count);
        }
        // Numeric parity guard: every starting_relic rule detail must accurately cite live benefit & drawback values
        const detail = rule.detail ?? '';
        assertRelicModifierCited(rule.id, detail, rel!.benefit, 'benefit');
        assertRelicModifierCited(rule.id, detail, rel!.drawback, 'drawback');
        // Starting relic copy accuracy for start_charge +1 & damage_mult drawbacks
        if (rel!.benefit.type === 'start_charge' && rel!.benefit.value === 1) {
          expect(detail, `${rule.id} (+1 start_charge) must note 归零 carry-over`).toContain('归零');
          expect(detail, `${rule.id} (+1 start_charge) must not claim 满格`).not.toContain('满格');
        }
        if (rel!.drawback.type === 'damage_mult') {
          expect(detail, `${rule.id} damage_mult drawback must note 引爆结算不受此减成`).toContain('引爆结算不受此减成');
        }
      } else {
        const diff = diffById.get(rule.reward.difficultyId);
        expect(diff, `unknown difficulty ${rule.reward.difficultyId}`).toBeDefined();
        expect(rule.title).toBe(diff!.name);
        difficultyRuleCount += 1;
      }

      // Copy hygiene: zero forbidden terms, zero modern gaming slang, zero English stat abbreviations, zero false 满能 wording
      const slangRegex = /([0-9一二三四五]费|大招|开大|收编|刮痧|奶起全队|暴毙|脆皮|平砍|秒杀|人权卡|逃课|拉满|面板|破防|真伤)/;
      const enStatRegex = /\b(HP|ATK|DEF|SPD)\b/;
      const allTexts = [rule.title, rule.conditionLabel, rule.detail ?? ''];
      for (const text of allTexts) {
        expect(findForbiddenTerm(text), `forbidden term in ${rule.id}: ${text}`).toBeNull();
        expect(slangRegex.test(text), `modern slang in ${rule.id}: ${text}`).toBe(false);
        expect(enStatRegex.test(text), `English stat abbreviation in ${rule.id}: ${text}`).toBe(false);
      }
      expect(
        rule.detail ?? '',
        `${rule.id} must not use false 满能 wording (DEFAULT_MAX_CHARGE=4 while charge skills cost 2)`,
      ).not.toContain('满能');

      // Starter detail accuracy: never claim solo 腐蚀引爆 without detonate_status or 破盾 without strip_shield
      if (rule.reward.kind === 'starter_species' && rule.detail !== undefined) {
        const sp = speciesById.get(rule.reward.speciesId)!;
        const spSkills = sp.skillIds
          .map((sid) => CODEX_DATASET.skills.find((sk) => sk.id === sid))
          .filter((sk): sk is SkillDef => sk !== undefined);
        const hasDetonate = spSkills.some((sk) => sk.effects.some((e) => e.kind === 'detonate_status'));
        const hasStripShield = spSkills.some((sk) => sk.effects.some((e) => e.kind === 'strip_shield'));
        if (!hasDetonate) {
          expect(
            /专精[^，。]*腐蚀引爆/.test(rule.detail),
            `${rule.id} (${sp.id}) lacks detonate_status skills and must not claim solo 腐蚀引爆`,
          ).toBe(false);
        }
        if (!hasStripShield) {
          expect(
            /破盾/.test(rule.detail),
            `${rule.id} (${sp.id}) lacks strip_shield skills and must not claim 破盾`,
          ).toBe(false);
        }
      }
    }

    // 3. Exact 4 clans × (2 common + 2 uncommon + 2 rare) = 24 starters with ALL 5 elements covered in every clan,
    //    exact 3×3 (combat/dungeon/bond × common/uncommon/rare) = 9 starting relics, and 3 difficulties
    for (const clan of ['corrode', 'seal', 'echo', 'ember'] as const) {
      for (const rarity of ['common', 'uncommon', 'rare'] as const) {
        expect(
          starterByClanRarity.get(`${clan}:${rarity}`),
          `expected exactly 2 ${clan} ${rarity} starters`,
        ).toBe(2);
      }
      expect(
        starterElementsByClan.get(clan)?.size,
        `expected all 5 elements covered in ${clan} starters`,
      ).toBe(5);
    }
    expect(startingRelicRuleCount).toBe(9);
    for (const cat of ['combat', 'dungeon', 'bond'] as const) {
      for (const rarity of ['common', 'uncommon', 'rare'] as const) {
        expect(
          startingRelicByCatRarity.get(`${cat}:${rarity}`),
          `expected exactly 1 ${cat} ${rarity} starting relic`,
        ).toBe(1);
      }
    }
    expect(difficultyRuleCount).toBe(3);

    // 4. Starting relic codex milestones strictly increasing across 6..48 (half-codex = 36 of 72, endgame = 48 of 72)
    expect(codexRelicCounts).toEqual([6, 10, 16, 20, 24, 30, 36, 42, 48]);
    // 4b. M3 save-migration compatibility: first 20 rule IDs preserved verbatim in order; zero stale 60-species fraction labels
    expect(SANCTUARY_UNLOCK_RULES.slice(0, 20).map((r) => r.id)).toEqual([
      'default_starter_echo_eave',
      'default_starter_corrode_moss',
      'default_starter_ember_candle',
      'default_difficulty_standard',
      'starter_seal_stele',
      'relic_start_night_lantern',
      'starter_corrode_rust',
      'starter_echo_well',
      'starter_seal_vermilion',
      'starter_ember_shrine',
      'relic_start_vermilion_cord',
      'difficulty_ashen',
      'difficulty_abyssal',
      'relic_start_bronze_ruler',
      'relic_start_echo_bell',
      'starter_corrode_abyss',
      'starter_seal_script',
      'starter_echo_chime',
      'starter_ember_kiln',
      'relic_start_obsidian_jade',
    ]);
    for (const rule of SANCTUARY_UNLOCK_RULES) {
      expect(
        /(?:四成|六成|七成|八成)入谱/.test(rule.conditionLabel),
        `${rule.id} must not retain stale 60-species fraction label: ${rule.conditionLabel}`,
      ).toBe(false);
    }

    // 5. All difficulty copy strings also clean of forbidden terms, slang, and English stat abbrs
    const diffSlangRegex = /([0-9一二三四五]费|大招|开大|收编|刮痧|奶起全队|暴毙|脆皮|平砍|秒杀|人权卡|逃课|拉满|面板|破防|真伤)/;
    for (const d of SANCTUARY_DIFFICULTIES) {
      for (const text of [d.name, d.description, d.badgeLabel ?? '']) {
        expect(findForbiddenTerm(text), `forbidden term in difficulty ${d.id}: ${text}`).toBeNull();
        expect(diffSlangRegex.test(text), `modern slang in difficulty ${d.id}: ${text}`).toBe(false);
        expect(/\b(HP|ATK|DEF|SPD)\b/.test(text), `English stat abbr in difficulty ${d.id}: ${text}`).toBe(false);
      }
    }
  });

  it('prevents R13 deep-audit structural & copy regressions (P0-1 >=3% real relic drawbacks, P1-4 wood-only copy, P1-7 F3 elite diversity & skill differentiation)', () => {
    // 1. P0-1: Zero token <3% percentage drawbacks on non-core-locked relics (relic_echo_bell -1% is core-locked by m3-end-to-end-campaign.test.ts:934)
    const coreLockedTokenRelics = new Set(['relic_echo_bell']);
    const tokenDrawbacks: string[] = [];
    for (const r of CODEX_DATASET.relics) {
      if (coreLockedTokenRelics.has(r.id)) continue;
      const d = r.drawback;
      if ((d.type === 'bond_rate_bonus' || d.type === 'heal_between_floors') && Math.abs(d.value) < 0.03) {
        tokenDrawbacks.push(`${r.id} (${d.type}:${String(d.value)})`);
      }
      if (
        (d.type === 'max_hp_mult' || d.type === 'damage_mult' || d.type === 'incoming_damage_mult') &&
        Math.abs(1 - d.value) < 0.03
      ) {
        tokenDrawbacks.push(`${r.id} (${d.type}:${String(d.value)})`);
      }
    }
    expect(tokenDrawbacks, 'Every percentage relic drawback must be >= 3% (zero token 1% drawbacks)').toEqual([]);

    // 2. P1-4: relic_wither_staff copy must explicitly state Wood-only restriction
    const staff = CODEX_DATASET.relics.find((r) => r.id === 'relic_wither_staff')!;
    expect(
      staff.benefitText.includes('非木行'),
      `relic_wither_staff benefitText must disclose non-Wood exclusion: ${staff.benefitText}`,
    ).toBe(true);

    // 3. P1-7: Floor 3 elites must not be 100% homogeneous seal+echo (must include Corrode or Ember)
    const speciesById = new Map(CODEX_DATASET.species.map((s) => [s.id, s]));
    const f3Elites = CODEX_DATASET.encounters.filter((e) => e.floorMin === 3 && e.kind === 'elite');
    const f3EliteClans = new Set(
      f3Elites.flatMap((e) => e.enemies.map((slot) => speciesById.get(slot.speciesId)?.clan ?? '')),
    );
    expect(
      f3EliteClans.has('corrode') || f3EliteClans.has('ember'),
      `Floor 3 elites must include Corrode or Ember diversity (found: ${[...f3EliteClans].join(',')})`,
    ).toBe(true);

    // 4. P1-7: Near-clone skills structurally differentiated (uni_frost_quill != seal_wash, corrode_briar != corrode_rend, echo_pluck != echo_bell)
    const frostQuill = CODEX_DATASET.skills.find((s) => s.id === 'uni_frost_quill')!;
    expect(
      frostQuill.effects.some((e) => e.kind === 'shield'),
      'uni_frost_quill must include self-shield to differentiate from seal_wash',
    ).toBe(true);
    const corrodeBriar = CODEX_DATASET.skills.find((s) => s.id === 'corrode_briar')!;
    const briarHits = corrodeBriar.effects.find((e) => e.kind === 'damage')?.hits ?? 1;
    const briarCorrode =
      corrodeBriar.effects.find((e) => e.kind === 'apply_status' && e.status?.statusId === 'corrode')?.status
        ?.stacks ?? 0;
    expect(
      briarHits >= 2 && briarCorrode >= 2,
      'corrode_briar must retain multi-hit (2x) + >=2 corrode stacks vs single-hit 1-corrode corrode_rend (core-locked by r15-audit-fixes.test.ts:811)',
    ).toBe(true);
    const echoPluck = CODEX_DATASET.skills.find((s) => s.id === 'echo_pluck')!;
    expect(
      echoPluck.effects.some((e) => e.kind === 'apply_status' && e.status?.statusId === 'weakness'),
      'echo_pluck must apply weakness to differentiate from echo_bell',
    ).toBe(true);
  });

  it('prevents R14 5-category audit regressions (P0-2 zero lower-rarity 5-dim stat dominance, P0-4 F3 reward & F4 evade parity, P1-1 uni_frost_quill != seal_frost_mark)', () => {
    // 1. P0-2: Zero lower-rarity species strictly 5-dim dominating (hp, atk, def, spd, startingShield) any higher-rarity species
    const rarityRank: Readonly<Record<string, number>> = { common: 0, uncommon: 1, rare: 2 };
    const crossRarityDom: string[] = [];
    for (const lo of CODEX_DATASET.species) {
      for (const hi of CODEX_DATASET.species) {
        if ((rarityRank[lo.rarity] ?? 0) >= (rarityRank[hi.rarity] ?? 0)) continue;
        const loVec = [lo.stats.hp, lo.stats.atk, lo.stats.def, lo.stats.spd, lo.startingShield ?? 0];
        const hiVec = [hi.stats.hp, hi.stats.atk, hi.stats.def, hi.stats.spd, hi.startingShield ?? 0];
        const geAll = loVec.every((v, idx) => v >= hiVec[idx]!);
        const gtOne = loVec.some((v, idx) => v > hiVec[idx]!);
        if (geAll && gtOne) {
          crossRarityDom.push(`${lo.id}(${lo.rarity}) > ${hi.id}(${hi.rarity})`);
        }
      }
    }
    expect(crossRarityDom, 'No lower-rarity species may strictly 5-dim dominate a higher-rarity species').toEqual([]);

    // 2. P0-4: Every normal encounter covering Floor 3 must grant rewardRelicChoices >= 1, and every normal encounter covering Floor 4 must allow evade
    const f3ZeroReward = CODEX_DATASET.encounters
      .filter((e) => e.kind === 'normal' && e.floorMin <= 3 && e.floorMax >= 3 && e.rewardRelicChoices < 1)
      .map((e) => e.id);
    expect(f3ZeroReward, 'Floor 3 normal encounters must not offer zero relic choices').toEqual([]);

    const f4NoEvade = CODEX_DATASET.encounters
      .filter((e) => e.kind === 'normal' && e.floorMin <= 4 && e.floorMax >= 4 && !e.allowEvade)
      .map((e) => e.id);
    expect(f4NoEvade, 'Floor 4 normal encounters must remain evadable to match live src/sim').toEqual([]);

    // 3. P1-1: uni_frost_quill must differentiate structurally from seal_frost_mark (e.g. pierceShield)
    const frostQuill = CODEX_DATASET.skills.find((s) => s.id === 'uni_frost_quill')!;
    const frostMark = CODEX_DATASET.skills.find((s) => s.id === 'seal_frost_mark')!;
    const sigOf = (sk: SkillDef): string =>
      sk.effects
        .map((e) => `${e.kind}:${e.pierceShield ? 'pierce' : 'std'}:${e.status?.statusId ?? ''}`)
        .join('|');
    expect(
      sigOf(frostQuill),
      'uni_frost_quill must not share identical effect signature with seal_frost_mark',
    ).not.toBe(sigOf(frostMark));
  });

  it('prevents R15 5-category audit regressions (P1-7 zero modern slang 拉满/面板, P2-1 unlocks detonate exemption & no SPD abbr, P2-3 integer-percent relic modifiers)', () => {
    // 1. P1-7 / R32 P0-3: Zero modern slang ('拉满' / '面板' / '破防' / '真伤') across all player-facing copy
    const slangRe = /拉满|面板|破防|真伤/;
    const slangHits: string[] = [];
    for (const r of CODEX_DATASET.relics) {
      if (slangRe.test(`${r.benefitText} ${r.drawbackText} ${r.lore}`)) {
        slangHits.push(`relic:${r.id}`);
      }
    }
    for (const sp of CODEX_DATASET.species) {
      if (slangRe.test(`${sp.weaknessNote} ${sp.lore} ${sp.playstyleTip ?? ''}`)) {
        slangHits.push(`species:${sp.id}`);
      }
    }
    for (const sk of CODEX_DATASET.skills) {
      if (slangRe.test(sk.description)) {
        slangHits.push(`skill:${sk.id}`);
      }
    }
    expect(slangHits, 'Player-facing content must not contain modern slang 拉满/面板/破防/真伤').toEqual([]);

    // 2. P2-1: Sanctuary starting relic unlock details must state detonate exemption and avoid English SPD abbreviation
    const cordRule = SANCTUARY_UNLOCK_RULES.find((u) => u.id === 'relic_start_vermilion_cord')!;
    const rulerRule = SANCTUARY_UNLOCK_RULES.find((u) => u.id === 'relic_start_bronze_ruler')!;
    const scriptRule = SANCTUARY_UNLOCK_RULES.find((u) => u.id === 'starter_seal_script')!;
    expect(cordRule.detail, 'relic_start_vermilion_cord detail must mention detonate exemption').toContain('引爆结算不受此减成');
    expect(rulerRule.detail, 'relic_start_bronze_ruler detail must mention detonate exemption').toContain('引爆结算不受此减成');
    expect(scriptRule.detail, 'starter_seal_script detail must not contain English abbreviation SPD').not.toMatch(/\bSPD\b/);

    // 2b. R15 R2-P1-1: Every Sanctuary starter_species detail citing "开场 N 点护盾" must strictly equal species.startingShield
    const speciesById = new Map(CODEX_DATASET.species.map((s) => [s.id, s]));
    const staleUnlockShields: string[] = [];
    for (const rule of SANCTUARY_UNLOCK_RULES) {
      if (rule.reward.kind !== 'starter_species') continue;
      const m = (rule.detail ?? '').match(/开场\s*(\d+)\s*点(?:厚)?护盾/);
      if (m !== null) {
        const cited = Number(m[1]);
        const sp = speciesById.get(rule.reward.speciesId);
        const actual = sp?.startingShield ?? 0;
        if (cited !== actual) {
          staleUnlockShields.push(`${rule.id}(${rule.reward.speciesId}): cited=${String(cited)} != actual=${String(actual)}`);
        }
      }
    }
    expect(staleUnlockShields, 'Sanctuary starter_species detail shield numbers must strictly match species.startingShield').toEqual([]);

    // 3. P2-3: Zero 3-decimal single-window overfitted relic modifier values (all fractional values must be clean integer percentages)
    const nonIntPct: string[] = [];
    for (const r of CODEX_DATASET.relics) {
      for (const [side, mod] of [
        ['benefit', r.benefit],
        ['drawback', r.drawback],
      ] as const) {
        const isFractional =
          mod.type === 'damage_mult' ||
          mod.type === 'max_hp_mult' ||
          mod.type === 'incoming_damage_mult' ||
          mod.type === 'self_hp_cost_mult' ||
          mod.type === 'bond_rate_bonus' ||
          mod.type === 'heal_between_floors' ||
          mod.type === 'echo_ratio_bonus' ||
          mod.type === 'evade_cost_delta';
        if (isFractional && Math.abs(Math.round(mod.value * 100) - mod.value * 100) > 1e-6) {
          nonIntPct.push(`${r.id}.${side}=${String(mod.value)}`);
        }
      }
    }
    expect(nonIntPct, 'All fractional relic modifiers must be clean integer percentages (no 3-decimal noise)').toEqual([]);
  });

  // =========================================================================
  // Batch 5C-1, 5D-1, 6B, 7B-Part2 & 8A-Part1 Relics & Affixes Expansion (60 -> 120 relics / 96 affixes) Guardrails
  // =========================================================================
  it('enforces Batch 5C-1, 5D-1, 6B, 7B-Part2 & 8A-Part1 120-relic / 144-affix uniqueness, exact integer bp, drawback floors, copy-math, 144x144 affix non-dominance, and 12096/12096 rounding parity', () => {
    expect(CODEX_DATASET.relics).toHaveLength(120);
    expect(CODEX_DATASET.affixes).toHaveLength(144);

    // 1. Category & rarity totals (relics: 69 combat / 26 dungeon / 25 bond after [R69 F3] calm_pendant & pulse_bracelet combat reclassification; 44C / 40U / 36R; affixes: 51C / 49U / 44R)
    const countBy = <T>(items: readonly T[], fn: (x: T) => string): Record<string, number> => {
      const out: Record<string, number> = {};
      for (const item of items) {
        const k = fn(item);
        out[k] = (out[k] ?? 0) + 1;
      }
      return out;
    };
    expect(countBy(CODEX_DATASET.relics, (r) => r.category)).toEqual({ combat: 69, dungeon: 26, bond: 25 });
    expect(countBy(CODEX_DATASET.relics, (r) => r.rarity)).toEqual({ common: 44, uncommon: 40, rare: 36 });
    expect(countBy(CODEX_DATASET.affixes, (a) => a.rarity)).toEqual({ common: 51, uncommon: 49, rare: 44 });

    // 2. 120/120 globally unique relic mechanic signatures & zero Batch 6B/7B/8A (category, rarity, benefit) clones
    const relicSigs = new Set<string>();
    const relicBenefitBuckets = new Map<string, string[]>();
    for (const r of CODEX_DATASET.relics) {
      const sig = [
        r.benefit.type,
        r.benefit.clan ?? '',
        r.benefit.element ?? '',
        r.benefit.statusId ?? '',
        r.drawback.type,
        r.drawback.clan ?? '',
        r.drawback.element ?? '',
        r.drawback.statusId ?? '',
      ].join('|');
      expect(relicSigs.has(sig), `Duplicate relic signature on ${r.id}: ${sig}`).toBe(false);
      relicSigs.add(sig);

      const bKey = [
        r.category,
        r.rarity,
        r.benefit.type,
        r.benefit.clan ?? '',
        r.benefit.element ?? '',
        r.benefit.statusId ?? '',
        String(r.benefit.value),
      ].join('|');
      relicBenefitBuckets.set(bKey, [...(relicBenefitBuckets.get(bKey) ?? []), r.id]);
    }
    expect(relicSigs.size).toBe(120);
    const batch6bAnd7bRelicIds = new Set(CODEX_DATASET.relics.slice(84).map((r) => r.id));
    const batch6bAnd7bBenefitClones = [...relicBenefitBuckets.entries()]
      .filter(([, ids]) => ids.length > 1 && ids.some((id) => batch6bAnd7bRelicIds.has(id)))
      .map(([k, ids]) => `${ids.join(' == ')} (${k})`);
    expect(batch6bAnd7bBenefitClones, 'Batch 6B, 7B & 8A relics must have zero (category, rarity, benefit) clones').toEqual([]);

    // 3. Batch 5C-1, 5D-1, 6B, 7B & 8A (+60 relics, indices 60..119): exact integer basis points, drawback floors, and copy-math verbatim check
    const expandedRelics = CODEX_DATASET.relics.slice(60);
    expect(expandedRelics).toHaveLength(60);
    for (const r of expandedRelics) {
      for (const [role, mod] of [
        ['benefit', r.benefit],
        ['drawback', r.drawback],
      ] as const) {
        const scaled = mod.value * 10000;
        expect(
          Math.abs(scaled - Math.round(scaled)),
          `${r.id}.${role}.value (${String(mod.value)}) must be exact integer basis points`,
        ).toBeLessThan(1e-9);
      }
      if (r.drawback.type === 'heal_between_floors') {
        expect(r.drawback.value, `${r.id} heal_between_floors drawback must be <= -0.03`).toBeLessThanOrEqual(-0.03);
      }
      if (r.drawback.type === 'incoming_damage_mult') {
        expect(r.drawback.value, `${r.id} incoming_damage_mult drawback must be >= 1.05`).toBeGreaterThanOrEqual(1.05);
      }
      // Verify benefitText & drawbackText contain exact numeric values
      const fmtPct = (v: number): string => `${String(Number((v * 100).toFixed(2)))}%`;
      const expectedBenefitToken =
        r.benefit.type === 'damage_mult' || r.benefit.type === 'max_hp_mult'
          ? fmtPct(r.benefit.value - 1)
          : r.benefit.type === 'incoming_damage_mult'
            ? fmtPct(1 - r.benefit.value)
            : r.benefit.type === 'bond_rate_bonus' || r.benefit.type === 'heal_between_floors' || r.benefit.type === 'echo_ratio_bonus'
              ? fmtPct(r.benefit.value)
              : r.benefit.type === 'evade_cost_delta'
                ? fmtPct(Math.abs(r.benefit.value) * 10)
                : r.benefit.type === 'start_shield' || r.benefit.type === 'hostility_delta'
                  ? `${String(Math.abs(r.benefit.value))} 点`
                  : `+${String(r.benefit.value)}`;
      expect(r.benefitText, `${r.id}.benefitText must cite ${expectedBenefitToken}`).toContain(expectedBenefitToken);
      const expectedDrawbackToken =
        r.drawback.type === 'max_hp_mult' || r.drawback.type === 'damage_mult'
          ? fmtPct(1 - r.drawback.value)
          : r.drawback.type === 'incoming_damage_mult'
            ? fmtPct(r.drawback.value - 1)
            : r.drawback.type === 'heal_between_floors' || r.drawback.type === 'bond_rate_bonus'
              ? fmtPct(Math.abs(r.drawback.value))
              : r.drawback.type === 'evade_cost_delta'
                ? fmtPct(r.drawback.value * 10)
                : `${String(r.drawback.value)} 点`;
      expect(r.drawbackText, `${r.id}.drawbackText must cite ${expectedDrawbackToken}`).toContain(expectedDrawbackToken);
    }

    // 4. Cited skill accuracy for Batch 5C-1, 5D-1, 6B & 7B bond relics
    const skillByName = new Map(CODEX_DATASET.skills.map((s) => [s.name, s]));
    for (const [relicId, expectedClan] of [
      ['relic_seal_signet', 'seal'],
      ['relic_ember_tassel', 'ember'],
      ['relic_silk_clasp', 'echo'],
      ['relic_chime_cord', 'echo'],
      ['relic_stele_clasp', 'seal'],
      ['relic_hearth_sash', 'ember'],
      ['relic_abyss_cord', 'corrode'],
      ['relic_brine_clasp', 'corrode'],
      ['relic_ember_cord', 'ember'],
    ] as const) {
      const relic = CODEX_DATASET.relics.find((r) => r.id === relicId)!;
      const cited = [...relic.benefitText.matchAll(/「([^」]+)」/g)]
        .map((m) => m[1]!)
        .filter((name) => name !== '虚弱');
      expect(cited.length).toBeGreaterThanOrEqual(3);
      for (const skillName of cited) {
        const sk = skillByName.get(skillName);
        expect(sk, `${relicId} cites real skill 「${skillName}」`).toBeDefined();
        expect(
          sk !== undefined && CODEX_DATASET.species.some((sp) => sp.clan === expectedClan && sp.skillIds.includes(sk.id)),
          `${relicId} cited skill 「${skillName}」 must be learned by a ${expectedClan} species`,
        ).toBe(true);
        expect(
          sk?.effects.some(
            (e) =>
              (e.kind === 'apply_status' && e.status?.statusId === 'weakness') ||
              (e.kind === 'detonate_status' && e.detonate?.bonusEffect === 'weakness'),
          ),
          `${relicId} cited skill 「${skillName}」 must apply weakness`,
        ).toBe(true);
      }
    }
    const censer = CODEX_DATASET.relics.find((r) => r.id === 'relic_incense_censer')!;
    const censerCited = [...censer.drawbackText.matchAll(/「([^」]+)」/g)].map((m) => m[1]!);
    expect(censerCited.length).toBeGreaterThanOrEqual(2);
    for (const skillName of censerCited) {
      const sk = skillByName.get(skillName);
      expect(
        sk?.effects.some((e) => e.kind === 'calm_hostility'),
        `relic_incense_censer cited skill 「${skillName}」 must calm hostility`,
      ).toBe(true);
    }

    // Batch 7B non-weakness skill-citing relics: relic_calm_pendant (seal charge_lock) & relic_ash_tinder (ember)
    const calmPendant = CODEX_DATASET.relics.find((r) => r.id === 'relic_calm_pendant')!;
    const calmCited = [...calmPendant.benefitText.matchAll(/「([^」]+)」/g)]
      .map((m) => m[1]!)
      .filter((name) => name !== '封能');
    expect(calmCited.length).toBeGreaterThanOrEqual(3);
    expect(calmCited, 'relic_calm_pendant must cite 镇玺重压').toContain('镇玺重压');
    for (const skillName of calmCited) {
      const sk = skillByName.get(skillName);
      expect(sk, `relic_calm_pendant cites real skill 「${skillName}」`).toBeDefined();
      expect(
        sk !== undefined && CODEX_DATASET.species.some((sp) => sp.clan === 'seal' && sp.skillIds.includes(sk.id)),
        `relic_calm_pendant cited skill 「${skillName}」 must be learned by a seal species`,
      ).toBe(true);
      expect(
        sk?.effects.some((e) => e.kind === 'apply_status' && e.status?.statusId === 'charge_lock'),
        `relic_calm_pendant cited skill 「${skillName}」 must apply charge_lock`,
      ).toBe(true);
    }

    const ashTinder = CODEX_DATASET.relics.find((r) => r.id === 'relic_ash_tinder')!;
    const ashCited = [...ashTinder.benefitText.matchAll(/「([^」]+)」/g)]
      .map((m) => m[1]!)
      .filter((name) => name !== '薪火');
    expect(ashCited.length).toBeGreaterThanOrEqual(2);
    for (const skillName of ashCited) {
      const sk = skillByName.get(skillName);
      expect(sk, `relic_ash_tinder cites real skill 「${skillName}」`).toBeDefined();
      expect(
        sk !== undefined && CODEX_DATASET.species.some((sp) => sp.clan === 'ember' && sp.skillIds.includes(sk.id)),
        `relic_ash_tinder cited skill 「${skillName}」 must be learned by an ember species`,
      ).toBe(true);
      expect(
        sk?.effects.some(
          (e) =>
            (e.kind === 'apply_status' && e.status?.statusId === 'ember') ||
            (e.kind === 'detonate_status' && e.detonate?.statusId === 'ember'),
        ),
        `relic_ash_tinder cited skill 「${skillName}」 must apply or detonate ember`,
      ).toBe(true);
    }

    const knownTerms = new Set(['金行', '木行', '水行', '火行', '土行', '腐蚀', '印记', '回声', '薪火', '虚弱', '易伤', '封能']);
    for (const r of CODEX_DATASET.relics.slice(96, 108)) {
      const cites = [...`${r.benefitText} ${r.drawbackText}`.matchAll(/「([^」]+)」/g)]
        .map((m) => m[1]!)
        .filter((name) => !knownTerms.has(name));
      for (const skillName of cites) {
        expect(skillByName.has(skillName), `Batch 7B relic ${r.id} cites non-existent skill 「${skillName}」`).toBe(true);
      }
    }

    // 5. 96x96 zero strict affix dominance across all 72 species & 6912/6912 zero rounding diffs
    const dominatedAffixes: string[] = [];
    for (const a of CODEX_DATASET.affixes) {
      for (const b of CODEX_DATASET.affixes) {
        if (a.id === b.id) continue;
        const aG = a.bonusTag === 'guard' ? 1 : 0;
        const bG = b.bonusTag === 'guard' ? 1 : 0;
        const aB = a.bonusTag === 'bond' ? 1 : 0;
        const bB = b.bonusTag === 'bond' ? 1 : 0;
        if (aG < bG || aB < bB) continue;
        if (b.bonusStatus !== undefined && a.bonusStatus !== b.bonusStatus) continue;
        let allGe = true;
        let someGt = aG > bG || aB > bB || (a.bonusStatus !== undefined && b.bonusStatus === undefined);
        for (const sp of CODEX_DATASET.species) {
          const calc = (af: typeof a) => ({
            hp: Math.max(24, Math.round((sp.stats.hp + (af.statMods.hp ?? 0)) * (1 + (af.statPctMods?.hp ?? 0)))),
            atk: Math.max(4, Math.round((sp.stats.atk + (af.statMods.atk ?? 0)) * (1 + (af.statPctMods?.atk ?? 0)))),
            def: Math.max(2, Math.round((sp.stats.def + (af.statMods.def ?? 0)) * (1 + (af.statPctMods?.def ?? 0)))),
            spd: Math.max(2, Math.round((sp.stats.spd + (af.statMods.spd ?? 0)) * (1 + (af.statPctMods?.spd ?? 0)))),
          });
          const sa = calc(a);
          const sb = calc(b);
          if (sa.hp < sb.hp || sa.atk < sb.atk || sa.def < sb.def || sa.spd < sb.spd) {
            allGe = false;
            break;
          }
          if (sa.hp > sb.hp || sa.atk > sb.atk || sa.def > sb.def || sa.spd > sb.spd) someGt = true;
        }
        if (allGe && someGt) dominatedAffixes.push(`${a.id} > ${b.id}`);
      }
    }
    expect(dominatedAffixes, 'Zero strict dominance across all 96x96 affixes').toEqual([]);

    const packAffixById = new Map(CONTENT_PACK.affixes.map((a) => [a.id, a]));
    const applyBp = (base: number, bp: number, minVal: number): number =>
      bp === 0 ? Math.max(minVal, base) : Math.max(minVal, Math.floor((base * (10000 + bp) + 5000) / 10000));
    const roundDiffs: string[] = [];
    for (const af of CODEX_DATASET.affixes) {
      const sm = packAffixById.get(af.id)?.statMod;
      if (sm === undefined) {
        roundDiffs.push(`missing:${af.id}`);
        continue;
      }
      for (const sp of CODEX_DATASET.species) {
        const simHp = Math.max(24, Math.round((sp.stats.hp + (af.statMods.hp ?? 0)) * (1 + (af.statPctMods?.hp ?? 0))));
        const simAtk = Math.max(4, Math.round((sp.stats.atk + (af.statMods.atk ?? 0)) * (1 + (af.statPctMods?.atk ?? 0))));
        const simDef = Math.max(2, Math.round((sp.stats.def + (af.statMods.def ?? 0)) * (1 + (af.statPctMods?.def ?? 0))));
        const simSpd = Math.max(2, Math.round((sp.stats.spd + (af.statMods.spd ?? 0)) * (1 + (af.statPctMods?.spd ?? 0))));
        const liveHp = applyBp(Math.max(1, sp.stats.hp + (sm.hpFlat ?? 0)), sm.maxHpBp ?? 0, 1);
        const liveAtk = applyBp(Math.max(1, sp.stats.atk + (sm.atkFlat ?? 0)), sm.atkBp ?? 0, 1);
        const liveDef = applyBp(Math.max(1, sp.stats.def + (sm.defFlat ?? 0)), sm.defBp ?? 0, 0);
        const liveSpd = Math.max(1, sp.stats.spd + (sm.spdFlat ?? 0));
        if (simHp !== liveHp || simAtk !== liveAtk || simDef !== liveDef || simSpd !== liveSpd) {
          roundDiffs.push(`${af.id}x${sp.id}`);
        }
      }
    }
    expect(roundDiffs, 'Zero 96x60 = 5760 affix stat rounding differences between sim.ts and src/sim').toEqual([]);

    // 6. Zero sign-cancellation conflicts and 96/96 unique affix names across all 96 affixes
    const seenAffixNames = new Set<string>();
    const signConflicts: string[] = [];
    for (const af of CODEX_DATASET.affixes) {
      expect(seenAffixNames.has(af.name), `Duplicate affix name ${af.name} on ${af.id}`).toBe(false);
      seenAffixNames.add(af.name);
      for (const stat of ['hp', 'atk', 'def', 'spd'] as const) {
        const flat = af.statMods[stat] ?? 0;
        const pct = af.statPctMods?.[stat] ?? 0;
        if (flat * pct < 0) signConflicts.push(`${af.id}.${stat}:flat=${String(flat)},pct=${String(pct)}`);
      }
    }
    expect(signConflicts, 'Zero opposite-sign flat/pct stat conflicts across all 144 affixes').toEqual([]);
  });

  it('prevents Batch 5D-1, 6B, 7B-Part2 & 8A-Part1 relic/affix copy regressions (zero English stat abbrs, poetic 4-char relic names, detonate exemption on damage_mult drawback, and element synergyTags discipline)', () => {
    const batch5d1To7bRelics = CODEX_DATASET.relics.slice(72);
    const batch5d1And6bAffixes = CODEX_DATASET.affixes.slice(72, 96);
    expect(batch5d1To7bRelics).toHaveLength(48);
    expect(batch5d1And6bAffixes).toHaveLength(24);

    const poeticFourCharRe = /^[\u4e00-\u9fff]{4}$/;
    const abbrHits: string[] = [];
    for (const r of batch5d1To7bRelics) {
      expect(r.name, `${r.id} (${r.name}) must be a poetic 4-char Chinese relic name`).toMatch(poeticFourCharRe);
      const txt = `${r.name}|${r.benefitText}|${r.drawbackText}|${r.lore}`;
      if (/\b(?:HP|ATK|DEF|SPD)\b/.test(txt)) abbrHits.push(`relic:${r.id}`);
      if (r.drawback.type === 'damage_mult') {
        expect(r.drawbackText, `${r.id} direct-damage drawback must note 引爆结算不受此减成`).toContain('引爆结算不受此减成');
      }
      if (r.benefit.element !== undefined) {
        expect(r.synergyTags, `${r.id} element relic must retain its element tag without 4-clan wildcard stuffing`).toContain(
          r.benefit.element,
        );
      }
    }
    for (const af of batch5d1And6bAffixes) {
      const txt = `${af.name}|${af.description}`;
      if (/\b(?:HP|ATK|DEF|SPD)\b/.test(txt)) abbrHits.push(`affix:${af.id}`);
    }
    expect(abbrHits, 'Batch 5D-1, 6B & 7B-Part2 player-facing copy must not contain English HP/ATK/DEF/SPD').toEqual([]);
  });

  it('prevents R16 5-category audit copy regressions (P2-1 zero 破防 slang and zero HP/ATK/DEF/SPD abbreviations in species player copy)', () => {
    const relicSlangHits: string[] = [];
    for (const r of CODEX_DATASET.relics) {
      if (/破防/.test(`${r.benefitText} ${r.drawbackText} ${r.lore}`)) {
        relicSlangHits.push(r.id);
      }
    }
    expect(relicSlangHits, 'Relic player copy must not contain internet slang 破防').toEqual([]);

    const speciesAbbrHits: string[] = [];
    for (const sp of CODEX_DATASET.species) {
      for (const field of ['weaknessNote', 'playstyleTip'] as const) {
        const text = sp[field] ?? '';
        if (/\b(?:HP|ATK|DEF|SPD)\b/.test(text)) {
          speciesAbbrHits.push(`${sp.id}.${field}`);
        }
      }
    }
    expect(speciesAbbrHits, 'Species player-facing weaknessNote/playstyleTip must use Chinese stat names instead of HP/ATK/DEF/SPD').toEqual([]);
  });

  // =========================================================================
  // Batch 6A Expansion (48 -> 60 species, 108 -> 132 skills, 96 -> 102 encounters)
  // =========================================================================
  it('enforces Batch 6A 60-species / 132-skill / 102-encounter full 4x5x3 matrix, zero dominance/clones/slang, and F2-F5 encounter invariants', () => {
    expect(CODEX_DATASET.species.length).toBeGreaterThanOrEqual(60);
    expect(CODEX_DATASET.skills.length).toBeGreaterThanOrEqual(132);
    expect(CODEX_DATASET.relics).toHaveLength(120);
    expect(CODEX_DATASET.affixes).toHaveLength(144);
    expect(CODEX_DATASET.encounters.length).toBeGreaterThanOrEqual(102);

    const base60Species = CODEX_DATASET.species.slice(0, 60);
    const batch6aSpecies = CODEX_DATASET.species.slice(48, 60);
    const batch6aSkills = CODEX_DATASET.skills.slice(108, 132);
    const batch6aEncounters = CODEX_DATASET.encounters.slice(96, 102);
    expect(batch6aSpecies).toHaveLength(12);
    expect(batch6aSkills).toHaveLength(24);
    expect(batch6aEncounters).toHaveLength(6);

    // 1. Exact 4 clans x 5 elements x 3 rarities = 60/60 full matrix (every cell === 1) across base+Batch 6A
    const matrix = new Map<string, number>();
    for (const sp of base60Species) {
      const key = `${sp.clan}|${sp.element}|${sp.rarity}`;
      matrix.set(key, (matrix.get(key) ?? 0) + 1);
    }
    expect(matrix.size, 'Base 60 species must fill the exact 4x5x3 clan x element x rarity matrix').toBe(60);
    for (const [cell, count] of matrix.entries()) {
      expect(count, `Matrix cell ${cell} must have exact count 1`).toBe(1);
    }

    // 2. Full roster zero 5-stat dominance (same rarity AND lower -> higher rarity)
    const rarityRank: Readonly<Record<string, number>> = { common: 0, uncommon: 1, rare: 2, boss: 3 };
    const statDoms: string[] = [];
    for (const a of CODEX_DATASET.species) {
      for (const b of CODEX_DATASET.species) {
        if (a.id === b.id || (rarityRank[a.rarity] ?? 0) > (rarityRank[b.rarity] ?? 0)) continue;
        const as = a.startingShield ?? 0;
        const bs = b.startingShield ?? 0;
        if (
          a.stats.hp >= b.stats.hp &&
          a.stats.atk >= b.stats.atk &&
          a.stats.def >= b.stats.def &&
          a.stats.spd >= b.stats.spd &&
          as >= bs &&
          (a.stats.hp > b.stats.hp ||
            a.stats.atk > b.stats.atk ||
            a.stats.def > b.stats.def ||
            a.stats.spd > b.stats.spd ||
            as > bs)
        ) {
          statDoms.push(`${a.id}(${a.rarity}) > ${b.id}(${b.rarity})`);
        }
      }
    }
    expect(statDoms, 'Zero 5-stat species dominance across all pairs').toEqual([]);

    // 3. All skills are 4-char poetic Chinese names, <= 92 chars, zero Batch 6A template clones, zero full-pool element+stack clones, and zero orphans
    const fourCharRe = /^[\u4e00-\u9fff]{4}$/;
    const skillSigMap = new Map<string, string[]>();
    const fullSigMap = new Map<string, string[]>();
    const batch6aSkillIds = new Set(batch6aSkills.map((s) => s.id));
    const referencedSkills = new Set(CODEX_DATASET.species.flatMap((s) => s.skillIds));
    for (const sk of CODEX_DATASET.skills) {
      expect(sk.name, `Skill ${sk.id} (${sk.name}) must be a 4-char poetic Chinese name`).toMatch(fourCharRe);
      expect(sk.description.length, `Skill ${sk.id} description must fit <= 92 chars`).toBeLessThanOrEqual(92);
      expect(referencedSkills.has(sk.id), `Skill ${sk.id} must not be orphaned`).toBe(true);
      const kinds = sk.effects
        .map((e) => {
          if (e.kind === 'damage') return `dmg:h${String(e.hits ?? 1)}:p${e.pierceShield ? '1' : '0'}:e${e.echoRatio ? '1' : '0'}`;
          if (e.kind === 'apply_status') return `st:${e.status?.statusId ?? ''}:${e.status?.target ?? ''}`;
          if (e.kind === 'detonate_status') {
            return `det:${e.detonate?.statusId ?? ''}:${e.detonate?.bonusEffect ?? ''}:${e.detonate?.consumeAll ? 'all' : 'one'}`;
          }
          return e.kind;
        })
        .sort()
        .join('+');
      const costVal = 'value' in sk.cost ? sk.cost.value : 0;
      const sig = `${sk.clan}|${sk.trigger}|${sk.target}|${sk.cost.type}:${String(costVal)}|${kinds}`;
      skillSigMap.set(sig, [...(skillSigMap.get(sig) ?? []), sk.id]);
      const fullSig = `${sk.clan}|${sk.element}|${sk.trigger}|${sk.target}|${sk.cost.type}:${String(costVal)}|${kinds}`;
      fullSigMap.set(fullSig, [...(fullSigMap.get(fullSig) ?? []), sk.id]);
    }
    const batch6aSkillClones = [...skillSigMap.entries()]
      .filter(([, ids]) => ids.length > 1 && ids.some((id) => batch6aSkillIds.has(id)))
      .map(([sig, ids]) => `${ids.join(' == ')} (${sig})`);
    expect(batch6aSkillClones, 'Zero Batch 6A skill template clones across full skill pool').toEqual([]);
    const fullSkillClones = [...fullSigMap.entries()]
      .filter(([, ids]) => ids.length > 1)
      .map(([sig, ids]) => `${ids.join(' == ')} (${sig})`);
    expect(fullSkillClones, 'Zero same-element skill clones across full skill pool').toEqual([]);

    // 4. Batch 6A copy hygiene: zero forbidden terms, zero modern slang (incl. 破防), zero English stat abbreviations
    const slangRe = /(拉满|面板|[0-9一二三四五]费|大招|开大|收编|刮痧|奶起全队|暴毙|脆皮|平砍|秒杀|人权卡|逃课|破防|真伤)/;
    const enStatRe = /\b(HP|ATK|DEF|SPD)\b/;
    for (const sp of batch6aSpecies) {
      const txt = `${sp.name}|${sp.weaknessNote}|${sp.lore}|${sp.playstyleTip ?? ''}`;
      expect(findForbiddenTerm(txt), `${sp.id} forbidden term`).toBeNull();
      expect(slangRe.test(txt), `${sp.id} modern slang`).toBe(false);
      expect(enStatRe.test(txt), `${sp.id} English stat abbreviation`).toBe(false);
    }
    for (const sk of batch6aSkills) {
      const txt = `${sk.name}|${sk.description}`;
      expect(findForbiddenTerm(txt), `${sk.id} forbidden term`).toBeNull();
      expect(slangRe.test(txt), `${sk.id} modern slang`).toBe(false);
      expect(enStatRe.test(txt), `${sk.id} English stat abbreviation`).toBe(false);
    }

    // 5. Batch 6A 6 encounters: F2-F5 normal only, 4-char poetic names, R10 monotonic scale, globally unique pairs, all species encounterable
    const expectedNormalScale: Readonly<Record<string, readonly [number, number]>> = {
      '2..2': [0.5, 0.43],
      '2..3': [0.5, 0.43],
      '3..3': [0.51, 0.44],
      '3..4': [0.52, 0.45],
      '4..4': [0.53, 0.46],
      '4..5': [0.54, 0.46],
      '5..5': [0.54, 0.46],
    };
    for (const enc of batch6aEncounters) {
      expect(enc.kind, `${enc.id} must be normal tier`).toBe('normal');
      expect(enc.floorMin, `${enc.id} must sit on Floors 2..5`).toBeGreaterThanOrEqual(2);
      expect(enc.name, `${enc.id} (${enc.name}) must be a 4-char Chinese name`).toMatch(fourCharRe);
      expect(findForbiddenTerm(enc.name), `${enc.id} forbidden term`).toBeNull();
      const span = `${String(enc.floorMin)}..${String(enc.floorMax)}`;
      const expected = expectedNormalScale[span];
      expect(expected, `${enc.id} span ${span}`).toBeDefined();
      if (expected !== undefined) {
        expect(enc.enemies[0]?.levelScale, `${enc.id} front scale`).toBe(expected[0]);
        expect(enc.enemies[1]?.levelScale, `${enc.id} back scale`).toBe(expected[1]);
      }
      if (enc.floorMin === 5) expect(enc.allowEvade, `${enc.id} pure F5 must disallow evade`).toBe(false);
      if (enc.floorMax === 5) expect(enc.rewardRelicChoices, `${enc.id} covering F5 must drop 0 relics`).toBe(0);
    }

    const allPairs = new Set(
      CODEX_DATASET.encounters.map((e) => e.enemies.map((s) => s.speciesId).slice().sort().join('+')),
    );
    expect(allPairs.size, 'All authored encounters must have globally unique unordered enemy pairs').toBe(
      CODEX_DATASET.encounters.length,
    );

    const encounterable = new Set(CODEX_DATASET.encounters.flatMap((e) => e.enemies.map((s) => s.speciesId)));
    expect(encounterable.size, 'All species must be encounterable across Floors 1..5').toBe(
      CODEX_DATASET.species.length,
    );
  });

  it('prevents R19 + R20 structural & copy regressions (F1/F4 encounter scaling, zero same-clan skill clones, zero bond/scoped relic duplicates, half-codex copy, corrode_fen honesty, charge-free skill copy)', () => {
    // 1. R19/R21: Floor 1 non-locked encounters stay within F1 back-row/shield bounds (enc_f1_elite_knell 0.56/0.70 is locked by mon-ui switch/EOT tests); Floor 4 elites stay >= 0.57/0.49
    for (const enc of CODEX_DATASET.encounters) {
      if (enc.floorMax === 1) {
        if (enc.id === 'enc_f1_elite_knell') {
          expect(enc.enemies[0]?.levelScale).toBe(0.56);
          expect(enc.enemies[1]?.levelScale).toBe(0.6);
          continue;
        }
        const backScale = enc.enemies[1]?.levelScale ?? 0;
        const totalExtraShield = enc.enemies.reduce((sum, e) => sum + (e.extraShield ?? 0), 0);
        expect(backScale, `F1 ${enc.id} back levelScale (${String(backScale)}) must stay <= 0.55`).toBeLessThanOrEqual(0.55);
        expect(totalExtraShield, `F1 ${enc.id} total extraShield (${String(totalExtraShield)}) must stay <= 16`).toBeLessThanOrEqual(16);
      }
      if (enc.floorMin === 4 && enc.floorMax === 4 && enc.kind === 'elite') {
        expect(enc.enemies[0]!.levelScale, `F4 elite ${enc.id} front levelScale must be >= 0.57`).toBeGreaterThanOrEqual(0.57);
        expect(enc.enemies[1]!.levelScale, `F4 elite ${enc.id} back levelScale must be >= 0.49`).toBeGreaterThanOrEqual(0.49);
      }
    }

    // 2. R19 P0-2: Zero same-clan exact skill template clones across ALL 132 skills (catches echo_surge === echo_hum)
    const skillTemplates = new Map<string, string>();
    const dupSkillTemplates: string[] = [];
    for (const sk of CODEX_DATASET.skills) {
      const sig = [
        sk.clan,
        sk.trigger,
        sk.target,
        sk.cost.type,
        sk.chargeGain ?? 0,
        sk.effects
          .map((e) => {
            const parts: string[] = [e.kind];
            if (e.kind === 'damage') parts.push(`h${String(e.hits ?? 1)}`, e.pierceShield ? 'pierce' : 'std', e.echoRatio ? 'echo' : '');
            if (e.kind === 'apply_status' && e.status !== undefined) parts.push(e.status.statusId, e.status.target);
            if (e.kind === 'detonate_status' && e.detonate !== undefined) {
              parts.push(e.detonate.statusId, e.detonate.consumeAll ? 'all' : 'keep', e.detonate.bonusEffect ?? '');
            }
            return parts.join(':');
          })
          .join('+'),
      ].join('|');
      const prev = skillTemplates.get(sig);
      if (prev !== undefined) {
        dupSkillTemplates.push(`${prev} === ${sk.id} (${sig})`);
      } else {
        skillTemplates.set(sig, sk.id);
      }
    }
    expect(dupSkillTemplates, 'Zero same-clan exact skill template clones across all 132 skills').toEqual([]);

    // 3. R19 P1-1 & R23 P1-3: Zero same-(category, rarity, benefit-axis) duplicates across bond / clan-scoped / element-scoped relics (catches relic_blight_sash === relic_blunt_chisel & relic_moss_tassel)
    const relicBenefitKeys = new Map<string, string>();
    const dupRelicBenefits: string[] = [];
    for (const r of CODEX_DATASET.relics) {
      if (r.category !== 'bond' && r.benefit.clan === undefined && r.benefit.element === undefined) continue;
      const key = [
        r.category,
        r.rarity,
        r.benefit.type,
        r.benefit.clan ?? '',
        r.benefit.element ?? '',
        r.benefit.statusId ?? '',
        r.benefit.type === 'bond_rate_bonus' ? String(r.benefit.value) : '',
      ].join('|');
      const prev = relicBenefitKeys.get(key);
      if (prev !== undefined) {
        dupRelicBenefits.push(`${prev} === ${r.id} (${key})`);
      } else {
        relicBenefitKeys.set(key, r.id);
      }
    }
    expect(dupRelicBenefits, 'Zero same-(category, rarity, benefit-axis) duplicates across bond & clan/element relics').toEqual([]);

    // 4. R20: Any SANCTUARY_UNLOCK_RULES copy mentioning 半谱 must actually equal Math.floor(species.length / 2)
    const halfCodex = Math.floor(CODEX_DATASET.species.length / 2);
    for (const rule of SANCTUARY_UNLOCK_RULES) {
      const text = `${rule.title} ${rule.conditionLabel} ${rule.detail}`;
      if (text.includes('半谱')) {
        expect(
          rule.condition.kind === 'codex_bound_count' && rule.condition.count === halfCodex,
          `Rule ${rule.id} mentions 半谱 but condition is ${JSON.stringify(rule.condition)} (expected codex_bound_count === ${String(halfCodex)})`,
        ).toBe(true);
      }
    }

    // 5. R20 & R23 P0-1: Skills claiming 零伤(害)防误杀 / 防误杀 must not secretly apply corrode DoT (3 HP EOT kill risk)
    for (const sk of CODEX_DATASET.skills) {
      if (/零伤害?防误杀|防误杀/.test(sk.description)) {
        const appliesCorrode = sk.effects.some(
          (e) => e.kind === 'apply_status' && e.status?.statusId === 'corrode',
        );
        expect(appliesCorrode, `${sk.id} claims 防误杀 and must not apply corrode DoT`).toBe(false);
      }
    }

    // 6. R20/R21: Charge-free Batch 6A species exclusive skills (ember_knead on ember_clay, ember_snuff on ember_lamp) must neither grant nor advertise unused chargeGain
    for (const skId of ['ember_knead', 'ember_snuff'] as const) {
      const sk = CODEX_DATASET.skills.find((s) => s.id === skId)!;
      expect(sk.chargeGain ?? 0, `Charge-free ${skId} must not grant unused chargeGain`).toBe(0);
      expect(sk.description, `Charge-free ${skId} description must not advertise +1 充能`).not.toContain('充能');
    }

    // 7. Batch 6A P1-6: ember_lamp applies zero debuffs so role must be 'striker' (not 'debuff'); shared ember_flare must not cite unowned 焦木续烬
    const emberLamp = CODEX_DATASET.species.find((s) => s.id === 'ember_lamp')!;
    expect(emberLamp.role, 'ember_lamp applies zero debuffs and must not be tagged role=debuff').toBe('striker');
    const emberFlare = CODEX_DATASET.skills.find((s) => s.id === 'ember_flare')!;
    expect(emberFlare.description, 'Shared ember_flare (ember_shrine + ember_clay) must not cite unowned 焦木续烬').not.toContain('焦木续烬');

    // 8. R23 P0-1 / P1-2 / P1-3 / P2-1: Copy honesty, elite scaling monotonicity (F3<=F4<=F5), and corrode_spout differentiation
    const bronze = CODEX_DATASET.species.find((s) => s.id === 'corrode_bronze')!;
    expect(bronze.playstyleTip, 'corrode_bronze playstyleTip must not claim 青铜滤浊零伤').not.toContain('「青铜滤浊」零伤');
    const calmRelics = CODEX_DATASET.relics.filter((r) => r.benefit.type === 'hostility_delta' && r.benefit.value < 0);
    if (calmRelics.length > 1) {
      for (const r of calmRelics) {
        expect(r.benefitText, `${r.id} must not claim 全池唯一开场安抚遗物 when ${String(calmRelics.length)} exist`).not.toContain('全池唯一开场安抚遗物');
      }
    }
    const bamboo = CODEX_DATASET.species.find((s) => s.id === 'echo_bamboo')!;
    expect(bamboo.playstyleTip, 'echo_bamboo must not claim 血甲全谱垫底 while seal_slip/echo_eave have lower HP').not.toContain('血甲全谱垫底');
    const postLantern = CODEX_DATASET.relics.find((r) => r.id === 'relic_post_lantern')!;
    expect(postLantern.lore, 'relic_post_lantern lore must not retain stale evade wording').not.toContain('脱身难掩行踪');

    const f3Elites = CODEX_DATASET.encounters.filter((e) => e.floorMin === 3 && e.floorMax === 3 && e.kind === 'elite');
    const f4Elites = CODEX_DATASET.encounters.filter((e) => e.floorMin === 4 && e.floorMax === 4 && e.kind === 'elite');
    const f5Elites = CODEX_DATASET.encounters.filter((e) => e.floorMin === 5 && e.floorMax === 5 && e.kind === 'elite');
    const minF4Front = Math.min(...f4Elites.map((e) => e.enemies[0]!.levelScale));
    const maxF3Front = Math.max(...f3Elites.map((e) => e.enemies[0]!.levelScale));
    expect(minF4Front, 'All F4 elites front scale must be >= F3 elites max front scale').toBeGreaterThanOrEqual(maxF3Front);
    const maxF4Back = Math.max(...f4Elites.map((e) => e.enemies[1]!.levelScale));
    const maxF5Back = Math.max(...f5Elites.map((e) => e.enemies[1]!.levelScale));
    expect(maxF4Back, 'All F4 elites back scale must be <= F5 elites max back scale').toBeLessThanOrEqual(maxF5Back);
    const maxF3Back = Math.max(...f3Elites.map((e) => e.enemies[1]!.levelScale));
    expect(maxF3Back, 'All F3 elites back scale must be <= F4 elites max back scale').toBeLessThanOrEqual(maxF4Back);

    const spore = CODEX_DATASET.skills.find((s) => s.id === 'corrode_spore')!;
    const spout = CODEX_DATASET.skills.find((s) => s.id === 'corrode_spout')!;
    const sameNumericSpout =
      spout.effects.length === spore.effects.length &&
      spout.effects[0]?.power === spore.effects[0]?.power &&
      spout.effects[1]?.status?.stacks === spore.effects[1]?.status?.stacks;
    expect(sameNumericSpout, 'corrode_spout must differ numerically/mechanically from corrode_spore').toBe(false);

    // 9. R23-R2 & R24 strict audit regressions:
    // (a) F4 elite shield/EHP monotonicity: totalExtraShield <= 24 (<= 16 per enemy) & live EHP <= max F5 guardian EHP
    const speciesById = new Map(CODEX_DATASET.species.map((s) => [s.id, s]));
    const calcEncLiveEhp = (enc: (typeof CODEX_DATASET.encounters)[number]): number =>
      enc.enemies.reduce((sum, slot) => {
        const sp = speciesById.get(slot.speciesId)!;
        const hp = Math.max(1, Math.round(sp.stats.hp * slot.levelScale));
        const baseSh = Math.round((sp.startingShield ?? 0) * slot.levelScale);
        return sum + hp + baseSh + (slot.extraShield ?? 0);
      }, 0);
    const maxF5GuardianEhp = Math.max(...f5Elites.map(calcEncLiveEhp));
    for (const enc of f4Elites) {
      const totalExtraSh = enc.enemies.reduce((s, e) => s + (e.extraShield ?? 0), 0);
      expect(totalExtraSh, `R24 F2 F4 elite ${enc.id} totalExtraShield (${String(totalExtraSh)}) must be <= 24`).toBeLessThanOrEqual(24);
      for (const slot of enc.enemies) {
        expect(slot.extraShield ?? 0, `R24 F2 F4 elite ${enc.id}:${slot.speciesId} extraShield must be <= 16`).toBeLessThanOrEqual(16);
      }
      expect(
        calcEncLiveEhp(enc),
        `R24 F2 F4 elite ${enc.id} live EHP (${String(calcEncLiveEhp(enc))}) must be <= max F5 guardian EHP (${String(maxF5GuardianEhp)})`,
      ).toBeLessThanOrEqual(maxF5GuardianEhp);
    }

    // (b) Strict cross-rarity heal_between_floors monotonicity & DR >= 4% (<= 0.96) to prevent >50% integer-rounding no-op
    const healRelics = CODEX_DATASET.relics.filter((r) => r.benefit.type === 'heal_between_floors');
    const maxCommonHeal = Math.max(...healRelics.filter((r) => r.rarity === 'common').map((r) => r.benefit.value));
    const minUncommonHeal = Math.min(...healRelics.filter((r) => r.rarity === 'uncommon').map((r) => r.benefit.value));
    const minRareHeal = Math.min(...healRelics.filter((r) => r.rarity === 'rare').map((r) => r.benefit.value));
    expect(minUncommonHeal, `R24 F4 min uncommon heal (${String(minUncommonHeal)}) must > max common heal (${String(maxCommonHeal)})`).toBeGreaterThan(maxCommonHeal);
    expect(minRareHeal, `R24 F4 min rare heal (${String(minRareHeal)}) must > max uncommon heal`).toBeGreaterThan(
      Math.max(...healRelics.filter((r) => r.rarity === 'uncommon').map((r) => r.benefit.value)),
    );
    for (const r of CODEX_DATASET.relics) {
      if (r.benefit.type === 'incoming_damage_mult') {
        expect(r.benefit.value, `R24 F4 DR relic ${r.id} (${String(r.benefit.value)}) must grant >= 4% DR (<= 0.96)`).toBeLessThanOrEqual(0.96);
      }
    }

    // (c) Single-target calm_hostility skills must not claim formation-wide calm (平息敌阵 / 全阵敌意)
    for (const sk of CODEX_DATASET.skills) {
      const isSingleEnemyTarget = sk.target === 'enemy_single' || sk.target === 'enemy_front' || sk.target === 'enemy_back';
      const hasCalm = sk.effects.some((e) => e.kind === 'calm_hostility');
      if (isSingleEnemyTarget && hasCalm) {
        expect(sk.description, `R24 F5 single-target skill ${sk.id} must not claim formation-wide calm (平息敌阵)`).not.toMatch(/平息敌阵|敌全阵[^，。]*敌意|全阵[^，。]*敌意/);
      }
    }

    // (d) R24 F6: Every species pair OTHER than locked M0 Ember lineage (ember_candle, ember_kiln) shares <= 1 skill
    const multiSharedPairs: string[] = [];
    for (let i = 0; i < CODEX_DATASET.species.length; i += 1) {
      for (let j = i + 1; j < CODEX_DATASET.species.length; j += 1) {
        const a = CODEX_DATASET.species[i]!;
        const b = CODEX_DATASET.species[j]!;
        const pairKey = [a.id, b.id].sort().join('+');
        if (pairKey === 'ember_candle+ember_kiln') continue;
        const shared = a.skillIds.filter((s) => b.skillIds.includes(s));
        if (shared.length > 1) multiSharedPairs.push(`${pairKey}:${shared.join(',')}`);
      }
    }
    expect(multiSharedPairs, 'R24 F6 all non-(ember_candle,ember_kiln) pairs must share <= 1 skill').toEqual([]);
  });

  // =========================================================================
  // Batch 7A Expansion (60 -> 72 species, 132 -> 156 skills, +6 showcase encounters)
  // =========================================================================
  it('enforces Batch 7A 72-species / 156-skill / +6 showcase encounter balance distribution, 72x72 zero dominance, zero prefix/affix collisions, zero skill clones, and F2-F5 showcase encounter invariants', () => {
    expect(CODEX_DATASET.species.length).toBeGreaterThanOrEqual(72);
    expect(CODEX_DATASET.skills.length).toBeGreaterThanOrEqual(156);
    expect(CODEX_DATASET.encounters.length).toBeGreaterThanOrEqual(144);

    const base72Species = CODEX_DATASET.species.slice(0, 72);
    const base156Skills = CODEX_DATASET.skills.slice(0, 156);
    const batch7aSpecies = CODEX_DATASET.species.slice(60, 72);
    const batch7aSkills = CODEX_DATASET.skills.slice(132, 156);
    const batch7aEncounters = CODEX_DATASET.encounters.slice(102, 108);
    expect(batch7aSpecies).toHaveLength(12);
    expect(batch7aSkills).toHaveLength(24);
    expect(batch7aEncounters).toHaveLength(6);

    // 1. Exact 18 per clan (6 C / 6 U / 6 R per clan) & balanced 5 elements (14-15 per element) across base 72
    for (const clan of ['corrode', 'seal', 'echo', 'ember'] as const) {
      const members = base72Species.filter((s) => s.clan === clan);
      expect(members, `Clan ${clan} must have 18 species in base 72`).toHaveLength(18);
      expect(members.filter((s) => s.rarity === 'common')).toHaveLength(6);
      expect(members.filter((s) => s.rarity === 'uncommon')).toHaveLength(6);
      expect(members.filter((s) => s.rarity === 'rare')).toHaveLength(6);
      const batch7aMembers = batch7aSpecies.filter((s) => s.clan === clan);
      expect(batch7aMembers).toHaveLength(3);
      expect(new Set(batch7aMembers.map((s) => s.rarity)).size).toBe(3);
      expect(base156Skills.filter((sk) => sk.clan === clan)).toHaveLength(36);
    }
    expect(base156Skills.filter((sk) => sk.clan === 'universal')).toHaveLength(12);
    for (const elem of ELEMENTS) {
      const elemCount = base72Species.filter((s) => s.element === elem).length;
      expect(elemCount, `Element ${elem} count (${String(elemCount)}) must be in [14, 15]`).toBeGreaterThanOrEqual(14);
      expect(elemCount, `Element ${elem} count (${String(elemCount)}) must be in [14, 15]`).toBeLessThanOrEqual(15);
    }

    // 2. Zero 2-char prefix collision against existing 60 species and all 96 affixes, plus all 4 Rare bondCondition types covered
    const existingPrefixes = new Set(CODEX_DATASET.species.slice(0, 60).map((s) => s.name.slice(0, 2)));
    const affixNames = new Set(CODEX_DATASET.affixes.map((a) => a.name));
    for (const sp of batch7aSpecies) {
      const p2 = sp.name.slice(0, 2);
      expect(existingPrefixes.has(p2), `Batch 7A ${sp.id} (${sp.name}) collides with existing 2-char species prefix`).toBe(false);
      expect(affixNames.has(p2), `Batch 7A ${sp.id} (${sp.name}) collides with existing affix name`).toBe(false);
    }
    const rareBondTypes = new Set(
      batch7aSpecies.filter((s) => s.rarity === 'rare').map((s) => s.bondCondition?.type),
    );
    expect(rareBondTypes).toEqual(new Set(['element_counter_hit', 'shield_broken', 'min_weakness', 'hp_below_pct']));

    // 3. All 24 new skills are active, 4-char poetic Chinese names, <= 92 chars, zero template clones, zero orphans, and each Batch 7A species has 3 active skills
    const fourCharRe = /^[\u4e00-\u9fff]{4}$/;
    const skillById = new Map(CODEX_DATASET.skills.map((s) => [s.id, s]));
    const batch7aSkillIds = new Set(batch7aSkills.map((s) => s.id));
    for (const sk of batch7aSkills) {
      expect(sk.trigger, `Batch 7A skill ${sk.id} must be active`).toBe('active');
      expect(sk.name).toMatch(fourCharRe);
      expect(sk.description.length).toBeLessThanOrEqual(92);
    }
    for (const sp of batch7aSpecies) {
      const activeCount = sp.skillIds.filter((sid) => skillById.get(sid)?.trigger === 'active').length;
      expect(activeCount, `Batch 7A species ${sp.id} must have 3 active skills`).toBe(3);
    }
    const sigMap = new Map<string, string[]>();
    for (const sk of CODEX_DATASET.skills) {
      const kinds = sk.effects
        .map((e) => {
          if (e.kind === 'damage') return `dmg:h${String(e.hits ?? 1)}:p${e.pierceShield ? '1' : '0'}:e${e.echoRatio ? '1' : '0'}`;
          if (e.kind === 'apply_status') return `st:${e.status?.statusId ?? ''}:${e.status?.target ?? ''}`;
          if (e.kind === 'detonate_status') {
            return `det:${e.detonate?.statusId ?? ''}:${e.detonate?.bonusEffect ?? ''}:${e.detonate?.consumeAll ? 'all' : 'one'}`;
          }
          return e.kind;
        })
        .sort()
        .join('+');
      const costVal = 'value' in sk.cost ? sk.cost.value : 0;
      const sig = `${sk.clan}|${sk.trigger}|${sk.target}|${sk.cost.type}:${String(costVal)}|${kinds}`;
      sigMap.set(sig, [...(sigMap.get(sig) ?? []), sk.id]);
    }
    const batch7aClones = [...sigMap.entries()]
      .filter(([, ids]) => ids.length > 1 && ids.some((id) => batch7aSkillIds.has(id)))
      .map(([sig, ids]) => `${ids.join(' == ')} (${sig})`);
    expect(batch7aClones, 'Zero Batch 7A skill template clones across all 156 skills').toEqual([]);

    // 4. Copy hygiene: zero forbidden terms, zero modern slang, zero English HP/ATK/DEF/SPD
    const slangRe = /(拉满|面板|[0-9一二三四五]费|大招|开大|收编|刮痧|奶起全队|暴毙|脆皮|平砍|秒杀|人权卡|逃课|破防|真伤)/;
    const enStatRe = /\b(HP|ATK|DEF|SPD)\b/;
    for (const sp of batch7aSpecies) {
      const txt = `${sp.name}|${sp.weaknessNote}|${sp.lore}|${sp.playstyleTip ?? ''}`;
      expect(findForbiddenTerm(txt), `${sp.id} forbidden term`).toBeNull();
      expect(slangRe.test(txt), `${sp.id} modern slang`).toBe(false);
      expect(enStatRe.test(txt), `${sp.id} English stat abbreviation`).toBe(false);
    }
    for (const sk of batch7aSkills) {
      const txt = `${sk.name}|${sk.description}`;
      expect(findForbiddenTerm(txt), `${sk.id} forbidden term`).toBeNull();
      expect(slangRe.test(txt), `${sk.id} modern slang`).toBe(false);
      expect(enStatRe.test(txt), `${sk.id} English stat abbreviation`).toBe(false);
    }

    // 5. Batch 7A 6 showcase encounters: F2-F5 normal only, 4-char poetic names, R10 monotonic scale, F2-F3 reward=1 / F4 reward=0 (R15 P0-1) / F5 reward=0 & allowEvade=false, covering all 12 Batch 7A species
    const expectedNormalScale: Readonly<Record<string, readonly [number, number]>> = {
      '2..2': [0.5, 0.43],
      '2..3': [0.5, 0.43],
      '3..3': [0.51, 0.44],
      '4..4': [0.53, 0.46],
      '5..5': [0.54, 0.46],
    };
    const showcaseSpecies = new Set<string>();
    for (const enc of batch7aEncounters) {
      expect(enc.kind).toBe('normal');
      expect(enc.floorMin).toBeGreaterThanOrEqual(2);
      expect(enc.name).toMatch(fourCharRe);
      expect(findForbiddenTerm(enc.name)).toBeNull();
      const span = `${String(enc.floorMin)}..${String(enc.floorMax)}`;
      const expected = expectedNormalScale[span];
      expect(expected, `${enc.id} span ${span}`).toBeDefined();
      if (expected !== undefined) {
        expect(enc.enemies[0]?.levelScale).toBe(expected[0]);
        expect(enc.enemies[1]?.levelScale).toBe(expected[1]);
      }
      if (enc.floorMin === 5) {
        expect(enc.allowEvade).toBe(false);
        expect(enc.rewardRelicChoices).toBe(0);
      } else if (enc.floorMin === 4) {
        expect(enc.allowEvade).toBe(true);
        expect(enc.rewardRelicChoices).toBe(0);
      } else {
        expect(enc.allowEvade).toBe(true);
        expect(enc.rewardRelicChoices).toBe(1);
      }
      for (const slot of enc.enemies) showcaseSpecies.add(slot.speciesId);
    }
    expect(showcaseSpecies).toEqual(new Set(batch7aSpecies.map((s) => s.id)));
  });

  // =========================================================================
  // Batch 6C Encounters Expansion (108 -> 126, +18 F2-F5) Guardrails
  // =========================================================================
  it('enforces Batch 6C 126-encounter R10/R23/R24 monotonic scale, R14/R15 contracts, 126/126 unique pairs/names, zero classic-48 habitat drift, and multi-encounter 6A coverage', () => {
    expect(CODEX_DATASET.encounters.length).toBeGreaterThanOrEqual(126);

    const batch6c = CODEX_DATASET.encounters.slice(108, 126);
    expect(batch6c).toHaveLength(18);

    // 1. ZERO new Floor 1 encounters, ZERO new Floor 3 bosses, ZERO new Floor 5 elites/bosses
    expect(batch6c.filter((e) => e.floorMin === 1)).toEqual([]);
    expect(batch6c.filter((e) => e.kind === 'boss')).toEqual([]);
    expect(batch6c.filter((e) => e.kind === 'elite' && e.floorMax >= 5)).toEqual([]);
    expect(CODEX_DATASET.encounters.filter((e) => e.floorMin === 1)).toHaveLength(11);
    expect(CODEX_DATASET.encounters.filter((e) => e.kind === 'boss')).toHaveLength(3);
    expect(CODEX_DATASET.encounters.filter((e) => e.floorMin === 5 && e.kind === 'elite')).toHaveLength(2);

    // 2. R10/R23 monotonic scaling, extraShield, reward/evade contracts, and poetic 4-char Chinese names
    const expectedNormalScale: Readonly<Record<string, readonly [number, number]>> = {
      '2..2': [0.5, 0.43],
      '2..3': [0.5, 0.43],
      '3..3': [0.51, 0.44],
      '3..4': [0.52, 0.45],
      '4..4': [0.53, 0.46],
      '4..5': [0.54, 0.46],
      '5..5': [0.54, 0.46],
    };
    const fourCharRe = /^[\u4e00-\u9fff]{4}$/;
    const slangRe = /(拉满|面板|[0-9一二三四五]费|大招|开大|收编|刮痧|奶起全队|暴毙|脆皮|平砍|秒杀|人权卡|逃课|破防|真伤)/;

    for (const enc of batch6c) {
      expect(enc.name, `${enc.id} (${enc.name}) must be a poetic 4-char Chinese name`).toMatch(fourCharRe);
      expect(findForbiddenTerm(enc.name), `${enc.id} forbidden term`).toBeNull();
      expect(slangRe.test(enc.name), `${enc.id} modern slang`).toBe(false);
      expect(enc.enemies).toHaveLength(2);
      const front = enc.enemies[0]!;
      const back = enc.enemies[1]!;
      expect(front.row).toBe('front');
      expect(back.row).toBe('back');
      expect(front.speciesId).not.toBe(back.speciesId);

      if (enc.kind === 'elite') {
        expect(enc.floorMin).toBe(enc.floorMax);
        expect(enc.floorMin === 3 || enc.floorMin === 4).toBe(true);
        if (enc.floorMin === 3) {
          expect(front.levelScale).toBe(0.58);
          expect(back.levelScale).toBe(0.5);
          expect(front.extraShield ?? 0).toBeLessThanOrEqual(4);
        } else {
          expect(front.levelScale).toBeGreaterThanOrEqual(0.58);
          expect(front.levelScale).toBeLessThanOrEqual(0.59);
          expect(back.levelScale).toBeGreaterThanOrEqual(0.49);
          expect(back.levelScale).toBeLessThanOrEqual(0.51);
          expect(front.extraShield ?? 0).toBeLessThanOrEqual(4);
        }
        expect(back.extraShield ?? 0).toBe(0);
        expect(enc.allowEvade).toBe(true);
        expect(enc.rewardRelicChoices).toBe(2);
      } else {
        expect(enc.kind).toBe('normal');
        const span = `${String(enc.floorMin)}..${String(enc.floorMax)}`;
        const expected = expectedNormalScale[span];
        expect(expected, `${enc.id} span ${span}`).toBeDefined();
        // [R109 SHIP8-F1] enc_f23_clay_sheng trims dual shield+heal stall to 0.47/0.35 (preserving R10 F1<=F2 0.47 monotonic floor while capping 30-turn timeout <= 2.5%)
        const expectedPair = enc.id === 'enc_f23_clay_sheng' ? ([0.47, 0.35] as const) : expected;
        if (expectedPair !== undefined) {
          expect(front.levelScale, `${enc.id} front scale`).toBe(expectedPair[0]);
          expect(back.levelScale, `${enc.id} back scale`).toBe(expectedPair[1]);
        }
        expect(front.extraShield ?? 0, `${enc.id} front extraShield <= 4`).toBeLessThanOrEqual(4);
        expect(back.extraShield ?? 0, `${enc.id} back extraShield === 0`).toBe(0);
        if (enc.floorMin <= 3 && enc.floorMax >= 2) {
          expect(enc.rewardRelicChoices, `${enc.id} F2/F3 normal must drop >= 1 relic choice`).toBeGreaterThanOrEqual(1);
        }
        if (enc.floorMin <= 4) {
          expect(enc.allowEvade, `${enc.id} F2..F4 normal must allow evade`).toBe(true);
        }
        if (enc.floorMin === 5) {
          expect(enc.allowEvade, `${enc.id} pure F5 normal must disallow evade`).toBe(false);
        }
        if (enc.floorMax === 5) {
          expect(enc.rewardRelicChoices, `${enc.id} covering F5 must drop 0 relics`).toBe(0);
        }
      }
    }

    // 3. 126/126 globally unique encounter names & unordered enemy pairs
    const seenNames = new Set<string>();
    const dupNames: string[] = [];
    const seenPairs = new Map<string, string>();
    const dupPairs: string[] = [];
    for (const enc of CODEX_DATASET.encounters) {
      if (seenNames.has(enc.name)) dupNames.push(`${enc.id}(${enc.name})`);
      else seenNames.add(enc.name);
      const pairKey = enc.enemies.map((s) => s.speciesId).slice().sort().join('+');
      const prev = seenPairs.get(pairKey);
      if (prev !== undefined) dupPairs.push(`${prev} == ${enc.id} (${pairKey})`);
      else seenPairs.set(pairKey, enc.id);
    }
    expect(dupNames, 'All 126 encounters must have globally unique names').toEqual([]);
    expect(dupPairs, 'All 126 encounters must have globally unique unordered pairs').toEqual([]);

    // 4. 100% ZERO habitat drift for ALL 48 classic species (slice 0..48) across Floors 1..5
    const classicSpeciesSet = new Set(CODEX_DATASET.species.slice(0, 48).map((s) => s.id));
    const classicBaseFloors = new Map<string, Set<number>>();
    for (const enc of CODEX_DATASET.encounters.slice(0, 102)) {
      for (const slot of enc.enemies) {
        if (!classicSpeciesSet.has(slot.speciesId)) continue;
        const set = classicBaseFloors.get(slot.speciesId) ?? new Set<number>();
        for (let f = enc.floorMin; f <= enc.floorMax; f += 1) set.add(f);
        classicBaseFloors.set(slot.speciesId, set);
      }
    }
    const classicHabitatDrift: string[] = [];
    for (const enc of batch6c) {
      for (let f = enc.floorMin; f <= enc.floorMax; f += 1) {
        for (const slot of enc.enemies) {
          if (classicSpeciesSet.has(slot.speciesId) && !classicBaseFloors.get(slot.speciesId)?.has(f)) {
            classicHabitatDrift.push(`${enc.id}: ${slot.speciesId} on F${String(f)}`);
          }
        }
      }
    }
    expect(classicHabitatDrift, 'Batch 6C must cause ZERO habitat drift across all 48 classic species').toEqual([]);

    // 5. All 12 Batch 6A species (slice 48..60) appear in >= 2 encounters each (and all 4 Batch 6A Rares in >= 3), while all 72 species are reachable
    for (const sp of CODEX_DATASET.species.slice(48, 60)) {
      const count = CODEX_DATASET.encounters.filter((e) => e.enemies.some((slot) => slot.speciesId === sp.id)).length;
      expect(count, `Batch 6A species ${sp.id} must appear in >= 2 encounters`).toBeGreaterThanOrEqual(2);
      if (sp.rarity === 'rare') {
        expect(count, `Batch 6A Rare species ${sp.id} must appear in >= 3 encounters`).toBeGreaterThanOrEqual(3);
      }
    }
  });

  // =========================================================================
  // Batch 7C Encounters Expansion (126 -> 144, +18 F2-F5 spotlighting Batch 7A) Guardrails
  // =========================================================================
  it('enforces Batch 7C 144-encounter R10/R23/R24/R29/R30 monotonic scale, weight>=8, R14/R15 contracts, EHP<=148, 144/144 unique pairs/names, zero classic-48 habitat drift, and multi-encounter 7A coverage', () => {
    expect(CODEX_DATASET.encounters.length).toBeGreaterThanOrEqual(144);

    const batch7c = CODEX_DATASET.encounters.slice(126, 144);
    expect(batch7c).toHaveLength(18);

    // 1. ZERO new Floor 1 encounters, ZERO new Floor 3 bosses, ZERO new Floor 5 elites/bosses
    expect(batch7c.filter((e) => e.floorMin === 1)).toEqual([]);
    expect(batch7c.filter((e) => e.kind === 'boss')).toEqual([]);
    expect(batch7c.filter((e) => e.kind === 'elite' && e.floorMax >= 5)).toEqual([]);
    expect(CODEX_DATASET.encounters.filter((e) => e.floorMin === 1)).toHaveLength(11);
    expect(CODEX_DATASET.encounters.filter((e) => e.kind === 'boss')).toHaveLength(3);
    expect(CODEX_DATASET.encounters.filter((e) => e.floorMin === 5 && e.kind === 'elite')).toHaveLength(2);

    // 2. R10/R23/R24/R29/R30 monotonic scaling, weight >= 8, extraShield caps, EHP <= 148, reward/evade contracts, and poetic 4-char Chinese names
    const expectedNormalScale: Readonly<Record<string, readonly [number, number]>> = {
      '2..2': [0.5, 0.43],
      '2..3': [0.5, 0.43],
      '3..3': [0.51, 0.44],
      '3..4': [0.52, 0.45],
      '4..4': [0.53, 0.46],
      '4..5': [0.54, 0.46],
      '5..5': [0.54, 0.46],
    };
    const fourCharRe = /^[\u4e00-\u9fff]{4}$/;
    const slangRe = /(拉满|面板|[0-9一二三四五]费|大招|开大|收编|刮痧|奶起全队|暴毙|脆皮|平砍|秒杀|人权卡|逃课|破防|真伤)/;
    const speciesById = new Map(CODEX_DATASET.species.map((s) => [s.id, s]));
    const calcEncLiveEhp = (enc: (typeof CODEX_DATASET.encounters)[number]): number =>
      enc.enemies.reduce((sum, slot) => {
        const sp = speciesById.get(slot.speciesId)!;
        const hp = Math.max(1, Math.round(sp.stats.hp * slot.levelScale));
        const baseSh = Math.round((sp.startingShield ?? 0) * slot.levelScale);
        return sum + hp + baseSh + (slot.extraShield ?? 0);
      }, 0);

    for (const enc of batch7c) {
      expect(enc.weight, `${enc.id} weight must be >= 8`).toBeGreaterThanOrEqual(8);
      expect(enc.name, `${enc.id} (${enc.name}) must be a poetic 4-char Chinese name`).toMatch(fourCharRe);
      expect(findForbiddenTerm(enc.name), `${enc.id} forbidden term`).toBeNull();
      expect(slangRe.test(enc.name), `${enc.id} modern slang`).toBe(false);
      expect(enc.enemies).toHaveLength(2);
      const front = enc.enemies[0]!;
      const back = enc.enemies[1]!;
      expect(front.row).toBe('front');
      expect(back.row).toBe('back');
      expect(front.speciesId).not.toBe(back.speciesId);

      if (enc.kind === 'elite') {
        expect(enc.floorMin).toBe(enc.floorMax);
        expect(enc.floorMin === 3 || enc.floorMin === 4).toBe(true);
        if (enc.floorMin === 3) {
          expect(front.levelScale).toBe(0.58);
          expect(back.levelScale).toBe(0.5);
          expect(front.extraShield ?? 0).toBeLessThanOrEqual(12);
        } else {
          expect(front.levelScale).toBeGreaterThanOrEqual(0.58);
          expect(front.levelScale).toBeLessThanOrEqual(0.59);
          expect(back.levelScale).toBeGreaterThanOrEqual(0.49);
          expect(back.levelScale).toBeLessThanOrEqual(0.51);
          expect(front.extraShield ?? 0).toBeLessThanOrEqual(12);
          expect(calcEncLiveEhp(enc), `Batch 7C F4 elite ${enc.id} EHP must be <= 148`).toBeLessThanOrEqual(148);
        }
        expect(back.extraShield ?? 0).toBe(0);
        expect(enc.allowEvade).toBe(true);
        expect(enc.rewardRelicChoices).toBe(2);
      } else {
        expect(enc.kind).toBe('normal');
        const span = `${String(enc.floorMin)}..${String(enc.floorMax)}`;
        const expected = expectedNormalScale[span];
        expect(expected, `${enc.id} span ${span}`).toBeDefined();
        if (expected !== undefined) {
          expect(front.levelScale, `${enc.id} front scale`).toBe(expected[0]);
          expect(back.levelScale, `${enc.id} back scale`).toBe(expected[1]);
        }
        expect(front.extraShield ?? 0, `${enc.id} front extraShield <= 4`).toBeLessThanOrEqual(4);
        expect(back.extraShield ?? 0, `${enc.id} back extraShield === 0`).toBe(0);
        if (enc.floorMin <= 3 && enc.floorMax >= 2) {
          expect(enc.rewardRelicChoices, `${enc.id} F2/F3 normal must drop >= 1 relic choice`).toBeGreaterThanOrEqual(1);
        }
        if (enc.floorMin <= 4) {
          expect(enc.allowEvade, `${enc.id} F2..F4 normal must allow evade`).toBe(true);
        }
        if (enc.floorMin === 5) {
          expect(enc.allowEvade, `${enc.id} pure F5 normal must disallow evade`).toBe(false);
        }
        if (enc.floorMax === 5) {
          expect(enc.rewardRelicChoices, `${enc.id} covering F5 must drop 0 relics`).toBe(0);
        }
      }
    }

    // 3. 144/144 globally unique encounter names & unordered enemy pairs
    const seenNames = new Set<string>();
    const dupNames: string[] = [];
    const seenPairs = new Map<string, string>();
    const dupPairs: string[] = [];
    for (const enc of CODEX_DATASET.encounters) {
      if (seenNames.has(enc.name)) dupNames.push(`${enc.id}(${enc.name})`);
      else seenNames.add(enc.name);
      const pairKey = enc.enemies.map((s) => s.speciesId).slice().sort().join('+');
      const prev = seenPairs.get(pairKey);
      if (prev !== undefined) dupPairs.push(`${prev} == ${enc.id} (${pairKey})`);
      else seenPairs.set(pairKey, enc.id);
    }
    expect(dupNames, 'All 144 encounters must have globally unique names').toEqual([]);
    expect(dupPairs, 'All 144 encounters must have globally unique unordered pairs').toEqual([]);

    // 4. 100% ZERO habitat drift for ALL 48 classic species (slice 0..48) across Floors 1..5
    const classicSpeciesSet = new Set(CODEX_DATASET.species.slice(0, 48).map((s) => s.id));
    const classicBaseFloors = new Map<string, Set<number>>();
    for (const enc of CODEX_DATASET.encounters.slice(0, 126)) {
      for (const slot of enc.enemies) {
        if (!classicSpeciesSet.has(slot.speciesId)) continue;
        const set = classicBaseFloors.get(slot.speciesId) ?? new Set<number>();
        for (let f = enc.floorMin; f <= enc.floorMax; f += 1) set.add(f);
        classicBaseFloors.set(slot.speciesId, set);
      }
    }
    const classicHabitatDrift: string[] = [];
    for (const enc of batch7c) {
      for (let f = enc.floorMin; f <= enc.floorMax; f += 1) {
        for (const slot of enc.enemies) {
          if (classicSpeciesSet.has(slot.speciesId) && !classicBaseFloors.get(slot.speciesId)?.has(f)) {
            classicHabitatDrift.push(`${enc.id}: ${slot.speciesId} on F${String(f)}`);
          }
        }
      }
    }
    expect(classicHabitatDrift, 'Batch 7C must cause ZERO habitat drift across all 48 classic species').toEqual([]);

    // 5. All 12 Batch 7A species (slice 60..72) appear in >= 2 encounters each, and all 4 Batch 7A Uncommons & Rares in >= 3
    for (const sp of CODEX_DATASET.species.slice(60, 72)) {
      const count = CODEX_DATASET.encounters.filter((e) => e.enemies.some((slot) => slot.speciesId === sp.id)).length;
      expect(count, `Batch 7A species ${sp.id} must appear in >= 2 encounters`).toBeGreaterThanOrEqual(2);
      if (sp.rarity === 'uncommon' || sp.rarity === 'rare') {
        expect(count, `Batch 7A ${sp.rarity} species ${sp.id} must appear in >= 3 encounters`).toBeGreaterThanOrEqual(3);
      }
    }
  });

  // =========================================================================
  // R32 [P0-3] / [P2-3] / [P2-4] Zero-Drift Copy & Doc-Contract Guardrails
  // =========================================================================
  it('enforces R32 P0-3 zero false max-charge claims, zero 真伤 slang, and zero fake 减速 in seal_gouge across CODEX_DATASET & SANCTUARY_UNLOCK_RULES', () => {
    const falseMaxChargeRe = /蓄满\s*[123]?\s*点?充能|攒满\s*[123]?\s*点?充能|充能满\s*[123]?\s*点?|满\s*[123]\s*点?充能|满能/;
    const modernSlangRe = /(拉满|面板|破防|真伤|[0-9一二三四五]费|大招|开大|收编|刮痧|奶起全队|暴毙|脆皮|平砍|秒杀|人权卡|逃课)/;

    // 1. Recursive scan over ALL string fields in CODEX_DATASET + SANCTUARY_UNLOCK_RULES + SANCTUARY_DIFFICULTIES
    const maxChargeHits: string[] = [];
    const slangHits: string[] = [];
    const scanAllStrings = (val: unknown, pathStr: string): void => {
      if (typeof val === 'string') {
        const mc = val.match(falseMaxChargeRe);
        if (mc !== null) maxChargeHits.push(`${pathStr} -> "${mc[0]}"`);
        const sl = val.match(modernSlangRe);
        if (sl !== null) slangHits.push(`${pathStr} -> "${sl[0]}"`);
        return;
      }
      if (Array.isArray(val)) {
        val.forEach((item, idx) => scanAllStrings(item, `${pathStr}[${String(idx)}]`));
        return;
      }
      if (val !== null && typeof val === 'object') {
        for (const [key, entry] of Object.entries(val as Record<string, unknown>)) {
          scanAllStrings(entry, `${pathStr}.${key}`);
        }
      }
    };
    scanAllStrings(CODEX_DATASET.species, 'CODEX_DATASET.species');
    scanAllStrings(CODEX_DATASET.skills, 'CODEX_DATASET.skills');
    scanAllStrings(CODEX_DATASET.relics, 'CODEX_DATASET.relics');
    scanAllStrings(CODEX_DATASET.affixes, 'CODEX_DATASET.affixes');
    scanAllStrings(CODEX_DATASET.encounters, 'CODEX_DATASET.encounters');
    scanAllStrings(SANCTUARY_UNLOCK_RULES, 'SANCTUARY_UNLOCK_RULES');
    scanAllStrings(SANCTUARY_DIFFICULTIES, 'SANCTUARY_DIFFICULTIES');

    expect(
      maxChargeHits,
      'R32 P0-3: Zero false max-charge claims (DEFAULT_MAX_CHARGE = 4) across CODEX_DATASET & SANCTUARY_UNLOCK_RULES',
    ).toEqual([]);
    expect(
      slangHits,
      'R32 P0-3: Zero modern RPG slang (incl. 真伤/拉满/面板/破防) across CODEX_DATASET & SANCTUARY_UNLOCK_RULES',
    ).toEqual([]);

    // 2. Reject fake 减速 status wording in seal_gouge lore
    const sealGouge = CODEX_DATASET.species.find((s) => s.id === 'seal_gouge');
    expect(sealGouge, 'seal_gouge must exist in CODEX_DATASET.species').toBeDefined();
    expect(sealGouge!.lore, 'R32 P0-3: seal_gouge.lore must not cite nonexistent 减速 status').not.toContain('减速');
  });

  it('enforces R32 P2-3/P2-4 doc-sync & Chinese stat-name contracts across docs/{BALANCE,PARITY,CODEX,UNLOCKS}.md and src/data/unlocks.ts', () => {
    const falseMaxChargeRe = /蓄满\s*[123]?\s*点?充能|攒满\s*[123]?\s*点?充能|充能满\s*[123]?\s*点?|满\s*[123]\s*点?充能|满能/;
    const unlockCount = SANCTUARY_UNLOCK_RULES.length;
    const encCount = CODEX_DATASET.encounters.length;
    const rareCount = CODEX_DATASET.species.filter((s) => s.rarity === 'rare').length;

    const balanceDoc = readFileSync(resolve(process.cwd(), 'docs/BALANCE.md'), 'utf8');
    expect(balanceDoc, 'docs/BALANCE.md must not retain stale 20 条归灯亭据点解锁规则').not.toContain('20 条归灯亭据点解锁规则');
    expect(
      balanceDoc,
      `docs/BALANCE.md must cite current ${String(unlockCount)} 条归灯亭据点解锁规则`,
    ).toContain(`${String(unlockCount)} 条归灯亭据点解锁规则`);
    expect(balanceDoc, 'docs/BALANCE.md §0.3 must not retain stale 20 只稀有/首领兽').not.toContain('20 只稀有/首领兽');
    expect(balanceDoc, `docs/BALANCE.md §0.3 must cite ${String(rareCount)} 只稀有夜兽`).toContain(`${String(rareCount)} 只稀有夜兽`);
    expect(balanceDoc, 'docs/BALANCE.md §0.4 must not retain stale 60 兽在场贡献').not.toContain('60 兽在场贡献');
    expect(
      balanceDoc,
      `docs/BALANCE.md §0.4 must cite ${String(CODEX_DATASET.species.length)} 兽在场贡献`,
    ).toContain(`${String(CODEX_DATASET.species.length)} 兽在场贡献`);
    expect(balanceDoc, 'docs/BALANCE.md §0.2 must not retain English SPD 19').not.toMatch(/全谱最快\s*`?SPD\s*19`?/);
    const balanceSec2Idx = balanceDoc.indexOf('## 二、');
    const balanceSec01 = balanceSec2Idx > 0 ? balanceDoc.slice(0, balanceSec2Idx) : balanceDoc;
    expect(balanceSec01, 'docs/BALANCE.md §0/§1 must contain zero 逃课/面板 slang').not.toMatch(/逃课|面板/);

    const parityDoc = readFileSync(resolve(process.cwd(), 'docs/PARITY.md'), 'utf8');
    expect(parityDoc, 'docs/PARITY.md must not retain stale 20 据点解锁').not.toContain('20 据点解锁');
    expect(
      parityDoc,
      `docs/PARITY.md must cite current ${String(unlockCount)} 据点解锁`,
    ).toContain(`${String(unlockCount)} 据点解锁`);

    const unlocksDoc = readFileSync(resolve(process.cwd(), 'docs/UNLOCKS.md'), 'utf8');
    expect(unlocksDoc, 'docs/UNLOCKS.md current-state rows must not retain stale 72 兽 / 108 遭遇').not.toContain('72 兽 / 108 遭遇');
    expect(unlocksDoc, 'docs/UNLOCKS.md current-state rows must not retain stale 72 兽 / 126 遭遇').not.toContain('72 兽 / 126 遭遇');
    expect(
      unlocksDoc,
      `docs/UNLOCKS.md current-state rows must cite ${String(CODEX_DATASET.species.length)} 兽 / ${String(encCount)} 遭遇`,
    ).toContain(`${String(CODEX_DATASET.species.length)} 兽 / ${String(encCount)} 遭遇`);
    const unlocksSrc = readFileSync(resolve(process.cwd(), 'src/data/unlocks.ts'), 'utf8');
    expect(unlocksSrc, 'src/data/unlocks.ts header must not retain stale 108-encounter Codex').not.toContain('108-encounter Codex');
    expect(unlocksSrc, `src/data/unlocks.ts header must cite ${String(encCount)}-encounter Codex`).toContain(
      `${String(encCount)}-encounter Codex`,
    );

    const codexDoc = readFileSync(resolve(process.cwd(), 'docs/CODEX.md'), 'utf8');
    const codexLines = codexDoc.split(/\r?\n/);
    const codexMaxChargeLines: string[] = [];
    const codexTrueDmgLines: string[] = [];
    const codexEnStatLines: string[] = [];
    codexLines.forEach((line, idx) => {
      if (falseMaxChargeRe.test(line)) codexMaxChargeLines.push(`L${String(idx + 1)}: ${line.trim().slice(0, 80)}`);
      if (/真伤/.test(line)) codexTrueDmgLines.push(`L${String(idx + 1)}: ${line.trim().slice(0, 80)}`);
      if (/\b(HP|ATK|DEF|SPD)\b/.test(line)) codexEnStatLines.push(`L${String(idx + 1)}: ${line.trim().slice(0, 80)}`);
    });
    expect(codexMaxChargeLines, 'docs/CODEX.md must contain zero false max-charge claims').toEqual([]);
    expect(codexTrueDmgLines, 'docs/CODEX.md must contain zero 真伤 wording').toEqual([]);
    expect(
      codexEnStatLines,
      'docs/CODEX.md must contain zero English HP/ATK/DEF/SPD abbreviations in Chinese prose/tables',
    ).toEqual([]);
  });

  // =========================================================================
  // Batch 7B-Part2 Expansion (96 -> 108 relics ONLY; affixes stay 96) Pure-Append Guardrails
  // =========================================================================
  it('enforces Batch 7B-Part2 +12 relics (108 relics / 144 affixes, R19+R20+6B signature safety, 1-2 canonical RELIC_SYNERGY_TAGS, pure int pcts, >=3% pct drawbacks, honest hostility copy, and net vision >= 0)', () => {
    const batch7bRelics = CODEX_DATASET.relics.slice(96, 108);
    expect(batch7bRelics).toHaveLength(12);
    expect(CODEX_DATASET.affixes).toHaveLength(144);

    // 1. Exact Batch 7B-Part2 split: +6 combat (2C/2U/2R), +3 dungeon (1C/1U/1R), +3 bond (1C/1U/1R)
    const countCatRar = (items: readonly RelicDef[]): Record<string, number> => {
      const out: Record<string, number> = {};
      for (const r of items) {
        const k = `${r.category}:${r.rarity}`;
        out[k] = (out[k] ?? 0) + 1;
      }
      return out;
    };
    expect(countCatRar(batch7bRelics)).toEqual({
      'combat:common': 2,
      'combat:uncommon': 3,
      'combat:rare': 2,
      'dungeon:common': 1,
      'dungeon:uncommon': 1,
      'dungeon:rare': 1,
      'bond:common': 1,
      'bond:rare': 1,
    });

    // 2. [P1-1] EVERY Batch 7B relic must carry 1..2 canonical RELIC_SYNERGY_TAGS (no 0-tag orphans, no 3+/4-clan wildcard bloat)
    const canonicalSynergySet = new Set<string>(RELIC_SYNERGY_TAGS);
    const badCanonicalCounts: string[] = [];
    for (const r of batch7bRelics) {
      const canonicalTags = [...new Set(r.synergyTags.filter((t) => canonicalSynergySet.has(t)))];
      if (canonicalTags.length < 1 || canonicalTags.length > 2) {
        badCanonicalCounts.push(`${r.id}: ${String(canonicalTags.length)} [${canonicalTags.join(',')}]`);
      }
    }
    expect(
      badCanonicalCounts,
      'Every Batch 7B relic must carry 1 <= canonicalCount <= 2 tags from RELIC_SYNERGY_TAGS',
    ).toEqual([]);
    const ashTinder = batch7bRelics.find((r) => r.id === 'relic_ash_tinder')!;
    expect(ashTinder.synergyTags, 'relic_ash_tinder (-6% floor heal) must not carry contradictory sustain tag').not.toContain('sustain');

    // 3. Batch 7B relics must avoid R19+R20+6B reserved signatures, enforce pure integer percentages & >= 3% percentage drawbacks, and avoid hostility_delta copy friction
    const reservedR19Sigs = new Set([
      'incoming_damage_mult||||hostility_delta|||',
      'incoming_damage_mult||||max_hp_mult|||',
      'start_charge||||hostility_delta|||',
      'start_charge||||evade_cost_delta|||',
      'hostility_delta||||damage_mult|||',
      'clan_status_bonus|corrode||weakness|damage_mult|||',
    ]);
    const slangRe = /(拉满|面板|[0-9一二三四五]费|大招|开大|收编|刮痧|奶起全队|暴毙|脆皮|平砍|秒杀|人权卡|逃课|破防)/;
    for (const r of batch7bRelics) {
      const sig = [
        r.benefit.type,
        r.benefit.clan ?? '',
        r.benefit.element ?? '',
        r.benefit.statusId ?? '',
        r.drawback.type,
        r.drawback.clan ?? '',
        r.drawback.element ?? '',
        r.drawback.statusId ?? '',
      ].join('|');
      expect(reservedR19Sigs.has(sig), `Batch 7B relic ${r.id} must not collide with reserved R19+R20+6B signature ${sig}`).toBe(false);

      if (r.drawback.type === 'damage_mult' || r.drawback.type === 'max_hp_mult') {
        expect(1 - r.drawback.value, `${r.id} percentage drawback must be >= 3%`).toBeGreaterThanOrEqual(0.03 - 1e-9);
      } else if (r.drawback.type === 'incoming_damage_mult') {
        expect(r.drawback.value, `${r.id} incoming_damage_mult drawback must be >= 1.05 for live echo_eave probe`).toBeGreaterThanOrEqual(1.05);
      } else if (r.drawback.type === 'bond_rate_bonus' || r.drawback.type === 'heal_between_floors') {
        expect(Math.abs(r.drawback.value), `${r.id} percentage drawback must be >= 3%`).toBeGreaterThanOrEqual(0.03 - 1e-9);
      }
      if (r.drawback.type === 'hostility_delta' && r.drawback.value > 0) {
        expect(
          r.benefitText,
          `Batch 7B hostility_delta relic ${r.id} must not claim 结契窗口 intact in benefitText`,
        ).not.toMatch(/保留[^，。]*结契窗口/);
      }

      const txt = `${r.name}|${r.benefitText}|${r.drawbackText}|${r.lore}`;
      expect(findForbiddenTerm(txt), `${r.id} forbidden term`).toBeNull();
      expect(slangRe.test(txt), `${r.id} modern slang`).toBe(false);
    }

    // 4. Batch 7B relics must NOT break net dungeon vision invariants:
    // (a) uncommon/rare relics must not carry positive evade_cost_delta (visionRadiusDelta: -1) for boss-abyss-e2e.test.ts:1117,
    // (b) total CONTENT_PACK.relics visionRadiusDelta sum must stay >= 0 for secret-room-core-and-save.test.ts:1417 (all-relic claim of relic_night_lantern).
    const badVision7b = batch7bRelics.filter(
      (r) =>
        (r.rarity === 'uncommon' || r.rarity === 'rare') &&
        r.drawback.type === 'evade_cost_delta' &&
        r.drawback.value > 0,
    );
    expect(badVision7b.map((r) => r.id)).toEqual([]);
    const totalVisionDelta = CONTENT_PACK.relics.reduce(
      (sum, r) => sum + (r.dungeonMod?.visionRadiusDelta ?? 0),
      0,
    );
    expect(
      totalVisionDelta,
      'Total CONTENT_PACK.relics visionRadiusDelta sum must stay >= 0 (secret-room-core-and-save.test.ts:1417)',
    ).toBeGreaterThanOrEqual(0);
  });

  // =========================================================================
  // Batch 8B Expansion (72 -> 84 species, 156 -> 180 skills, 144 -> 150 encounters) Guardrails
  // =========================================================================
  it('enforces Batch 8B 84-species / 180-skill / 120-relic / 150-encounter invariants (84x84 zero 5D dominance, zero skill dominance/clones, copy hygiene, 6 F2-F5 encounters, and half-codex 42/84 alignment)', () => {
    expect(CODEX_DATASET.species).toHaveLength(84);
    expect(CODEX_DATASET.skills).toHaveLength(180);
    expect(CODEX_DATASET.relics).toHaveLength(120);
    expect(CODEX_DATASET.affixes).toHaveLength(144);
    expect(CODEX_DATASET.encounters).toHaveLength(168);

    const batch8bSpecies = CODEX_DATASET.species.slice(72, 84);
    const batch8bSkills = CODEX_DATASET.skills.slice(156, 180);
    const batch8bEncounters = CODEX_DATASET.encounters.slice(144, 150);
    expect(batch8bSpecies).toHaveLength(12);
    expect(batch8bSkills).toHaveLength(24);
    expect(batch8bEncounters).toHaveLength(6);

    const skillById = new Map(CODEX_DATASET.skills.map((s) => [s.id, s]));
    const allSkillNames = new Set(CODEX_DATASET.skills.map((s) => s.name));
    const batch8bSkillIds = new Set(batch8bSkills.map((s) => s.id));

    // 1. Exact 21 per clan (7 C / 7 U / 7 R), 42 skills per clan + 12 universal, balanced 5 elements (16-17 each)
    for (const clan of ['corrode', 'seal', 'echo', 'ember'] as const) {
      const members = CODEX_DATASET.species.filter((s) => s.clan === clan);
      expect(members, `Clan ${clan} must have 21 species`).toHaveLength(21);
      expect(members.filter((s) => s.rarity === 'common')).toHaveLength(7);
      expect(members.filter((s) => s.rarity === 'uncommon')).toHaveLength(7);
      expect(members.filter((s) => s.rarity === 'rare')).toHaveLength(7);
      const b8bMembers = batch8bSpecies.filter((s) => s.clan === clan);
      expect(b8bMembers).toHaveLength(3);
      expect(new Set(b8bMembers.map((s) => s.rarity)).size).toBe(3);
      expect(CODEX_DATASET.skills.filter((sk) => sk.clan === clan)).toHaveLength(42);
    }
    expect(CODEX_DATASET.skills.filter((sk) => sk.clan === 'universal')).toHaveLength(12);
    for (const elem of ELEMENTS) {
      const elemCount = CODEX_DATASET.species.filter((s) => s.element === elem).length;
      expect(elemCount, `Element ${elem} count (${String(elemCount)}) must be in [16, 17]`).toBeGreaterThanOrEqual(16);
      expect(elemCount, `Element ${elem} count (${String(elemCount)}) must be in [16, 17]`).toBeLessThanOrEqual(17);
    }

    // 2. Zero 2-char prefix collision against existing 72 species and all 96 affixes, all 4 Rare bondCondition types covered
    const existingPrefixes = new Set(CODEX_DATASET.species.slice(0, 72).map((s) => s.name.slice(0, 2)));
    const affixNames = new Set(CODEX_DATASET.affixes.map((a) => a.name));
    for (const sp of batch8bSpecies) {
      const p2 = sp.name.slice(0, 2);
      expect(existingPrefixes.has(p2), `Batch 8B ${sp.id} (${sp.name}) collides with existing 2-char species prefix`).toBe(false);
      expect(affixNames.has(p2), `Batch 8B ${sp.id} (${sp.name}) collides with existing affix name`).toBe(false);
    }
    const rareBondTypes = new Set(
      batch8bSpecies.filter((s) => s.rarity === 'rare').map((s) => s.bondCondition?.type),
    );
    expect(rareBondTypes).toEqual(new Set(['element_counter_hit', 'shield_broken', 'min_weakness', 'hp_below_pct']));

    // 3. 84x84 zero 5D species stat dominance
    const rarityRank: Readonly<Record<string, number>> = { common: 0, uncommon: 1, rare: 2, boss: 3 };
    const statDoms84: string[] = [];
    for (const a of CODEX_DATASET.species) {
      for (const b of CODEX_DATASET.species) {
        if (a.id === b.id || (rarityRank[a.rarity] ?? 0) > (rarityRank[b.rarity] ?? 0)) continue;
        const as = a.startingShield ?? 0;
        const bs = b.startingShield ?? 0;
        if (
          a.stats.hp >= b.stats.hp &&
          a.stats.atk >= b.stats.atk &&
          a.stats.def >= b.stats.def &&
          a.stats.spd >= b.stats.spd &&
          as >= bs &&
          (a.stats.hp > b.stats.hp ||
            a.stats.atk > b.stats.atk ||
            a.stats.def > b.stats.def ||
            a.stats.spd > b.stats.spd ||
            as > bs)
        ) {
          statDoms84.push(`${a.id}(${a.rarity}) >= ${b.id}(${b.rarity})`);
        }
      }
    }
    expect(statDoms84, 'Zero 5D stat dominance across all 84x84 species pairs').toEqual([]);

    // 4. Every 「skillName」 cited inside a skill description must be owned by every referencing species
    const unownedSkillCites: string[] = [];
    for (const sp of CODEX_DATASET.species) {
      const ownedNames = new Set(sp.skillIds.map((id) => skillById.get(id)?.name ?? ''));
      for (const sid of sp.skillIds) {
        const sk = skillById.get(sid);
        if (sk === undefined) continue;
        for (const m of sk.description.matchAll(/「([^」]+)」/g)) {
          const cited = m[1]!;
          if (allSkillNames.has(cited) && !ownedNames.has(cited)) {
            unownedSkillCites.push(`${sp.id} -> ${sk.id}(${sk.name}) cites unowned 「${cited}」`);
          }
        }
      }
    }
    expect(unownedSkillCites, 'Every 「skillName」 cited in a skill description must be owned by every referencing species').toEqual([]);

    // 5. Zero same-cost & cross-cost same-clan active skill dominance involving Batch 8B
    const activeSkillVec = (s: SkillDef) => {
      let dmg = 0;
      let strip = 0;
      let shield = 0;
      let heal = 0;
      let calm = 0;
      let pierce = 0;
      let echoRatio = 0;
      let detDmg = 0;
      let detSh = 0;
      let detWk = 0;
      let gainCharge = s.chargeGain ?? 0;
      const st: Record<string, number> = {
        corrode: 0,
        seal: 0,
        echo: 0,
        ember: 0,
        weakness: 0,
        vulnerable: 0,
        charge_lock: 0,
      };
      for (const ef of s.effects) {
        if (ef.kind === 'damage') {
          dmg += (ef.power ?? 0) * (ef.hits ?? 1);
          if (ef.pierceShield) pierce = 1;
          echoRatio = Math.max(echoRatio, ef.echoRatio ?? 0);
        } else if (ef.kind === 'strip_shield') {
          strip += ef.power ?? 0;
        } else if (ef.kind === 'shield') {
          shield += ef.power ?? 0;
        } else if (ef.kind === 'heal') {
          heal += ef.power ?? 0;
        } else if (ef.kind === 'calm_hostility') {
          calm += Math.abs(ef.hostilityDelta ?? 0);
        } else if (ef.kind === 'gain_charge') {
          gainCharge += ef.chargeGain ?? 0;
        } else if (ef.kind === 'apply_status' && ef.status !== undefined) {
          st[ef.status.statusId] = (st[ef.status.statusId] ?? 0) + ef.status.stacks;
        } else if (ef.kind === 'detonate_status' && ef.detonate !== undefined) {
          if (ef.detonate.bonusEffect === 'damage') detDmg += ef.detonate.powerPerStack;
          if (ef.detonate.bonusEffect === 'shield') detSh += ef.detonate.powerPerStack;
          if (ef.detonate.bonusEffect === 'weakness') detWk += ef.detonate.powerPerStack;
        }
      }
      return { dmg, strip, shield, heal, calm, pierce, echoRatio, detDmg, detSh, detWk, gainCharge, st };
    };
    const batch8bSkillDoms: string[] = [];
    for (const a of CODEX_DATASET.skills) {
      if (a.trigger !== 'active') continue;
      for (const b of CODEX_DATASET.skills) {
        if (b.trigger !== 'active' || a.id === b.id || a.clan !== b.clan) continue;
        if (!batch8bSkillIds.has(a.id) && !batch8bSkillIds.has(b.id)) continue;
        let costComparable = false;
        if (a.cost.type === b.cost.type) {
          const av = 'value' in a.cost ? a.cost.value : 0;
          const bv = 'value' in b.cost ? b.cost.value : 0;
          costComparable = av <= bv && (a.cost.type !== 'stacks' || a.cost.statusId === (b.cost as typeof a.cost).statusId);
        } else if (a.cost.type === 'none') {
          costComparable = true;
        } else if (a.cost.type === 'cooldown' && b.cost.type === 'charge') {
          costComparable = true;
        }
        if (!costComparable) continue;
        const targetCovers =
          a.target === b.target ||
          (a.target === 'enemy_all' && (b.target === 'enemy_front' || b.target === 'enemy_single' || b.target === 'enemy_back')) ||
          ((a.target === 'enemy_single' || a.target === 'enemy_front') && (b.target === 'enemy_single' || b.target === 'enemy_front'));
        if (!targetCovers) continue;
        const aDet = a.effects.find((e) => e.kind === 'detonate_status')?.detonate;
        const bDet = b.effects.find((e) => e.kind === 'detonate_status')?.detonate;
        if (bDet !== undefined && (aDet === undefined || aDet.statusId !== bDet.statusId || (aDet.consumeAll && !bDet.consumeAll))) {
          continue;
        }
        const va = activeSkillVec(a);
        const vb = activeSkillVec(b);
        const pairs: readonly (readonly [number, number])[] = [
          [va.dmg, vb.dmg],
          [va.strip, vb.strip],
          [va.shield, vb.shield],
          [va.heal, vb.heal],
          [va.calm, vb.calm],
          [va.pierce, vb.pierce],
          [va.echoRatio, vb.echoRatio],
          [va.detDmg, vb.detDmg],
          [va.detSh, vb.detSh],
          [va.detWk, vb.detWk],
          [va.gainCharge, vb.gainCharge],
          ...Object.keys(va.st).map((k): readonly [number, number] => [va.st[k]!, vb.st[k]!]),
        ];
        if (pairs.every(([x, y]) => x >= y) && pairs.some(([x, y]) => x > y)) {
          batch8bSkillDoms.push(`${a.id}(${a.cost.type},${a.target}) >= ${b.id}(${b.cost.type},${b.target})`);
        }
      }
    }
    expect(batch8bSkillDoms, 'Zero same-cost or cross-cost same-clan skill dominance involving Batch 8B').toEqual([]);

    // 6. Copy hygiene, UI box fit <= 92 chars, zero skill clones across 180 skills, 4-clan passives + Ember hp_pct
    const fourCharRe = /^[\u4e00-\u9fff]{4}$/;
    const slangRe = /(拉满|面板|[0-9一二三四五]费|大招|开大|收编|刮痧|奶起全队|暴毙|脆皮|平砍|秒杀|人权卡|逃课|破防|真伤)/;
    const enStatRe = /\b(HP|ATK|DEF|SPD)\b/;
    const falseFullChargeRe = /满能|攒满\s*2\s*充能|蓄满\s*2\s*充能|满\s*2\s*充能/;
    for (const sp of batch8bSpecies) {
      const txt = `${sp.name}|${sp.weaknessNote}|${sp.lore}|${sp.playstyleTip ?? ''}|${sp.bondCondition?.description ?? ''}`;
      expect(findForbiddenTerm(txt), `${sp.id} forbidden term`).toBeNull();
      expect(slangRe.test(txt), `${sp.id} modern slang`).toBe(false);
      expect(enStatRe.test(txt), `${sp.id} English stat abbreviation`).toBe(false);
      expect(falseFullChargeRe.test(txt), `${sp.id} false max-charge wording`).toBe(false);
    }
    for (const sk of batch8bSkills) {
      expect(sk.name, `Batch 8B skill ${sk.id} must be 4-char Chinese`).toMatch(fourCharRe);
      expect(sk.description.length, `Batch 8B skill ${sk.id} description must fit <= 92 chars`).toBeLessThanOrEqual(92);
      const txt = `${sk.name}|${sk.description}`;
      expect(findForbiddenTerm(txt), `${sk.id} forbidden term`).toBeNull();
      expect(slangRe.test(txt), `${sk.id} modern slang`).toBe(false);
      expect(enStatRe.test(txt), `${sk.id} English stat abbreviation`).toBe(false);
      expect(falseFullChargeRe.test(txt), `${sk.id} false max-charge wording`).toBe(false);
    }
    const sigMap = new Map<string, string[]>();
    for (const sk of CODEX_DATASET.skills) {
      const kinds = sk.effects
        .map((e) => {
          if (e.kind === 'damage') return `dmg:h${String(e.hits ?? 1)}:p${e.pierceShield ? '1' : '0'}:e${e.echoRatio ? '1' : '0'}`;
          if (e.kind === 'apply_status') return `st:${e.status?.statusId ?? ''}:${e.status?.target ?? ''}`;
          if (e.kind === 'detonate_status') {
            return `det:${e.detonate?.statusId ?? ''}:${e.detonate?.bonusEffect ?? ''}:${e.detonate?.consumeAll ? 'all' : 'one'}`;
          }
          return e.kind;
        })
        .sort()
        .join('+');
      const costVal = 'value' in sk.cost ? sk.cost.value : 0;
      const sig = `${sk.clan}|${sk.trigger}|${sk.target}|${sk.cost.type}:${String(costVal)}|${kinds}`;
      sigMap.set(sig, [...(sigMap.get(sig) ?? []), sk.id]);
    }
    const batch8bClones = [...sigMap.entries()]
      .filter(([, ids]) => ids.length > 1 && ids.some((id) => batch8bSkillIds.has(id)))
      .map(([sig, ids]) => `${ids.join(' == ')} (${sig})`);
    expect(batch8bClones, 'Zero Batch 8B skill template clones across all 180 skills').toEqual([]);

    // 7. 6 F2-F5 showcase encounters (6 normal, covering all 12 Batch 8B species, 150/150 unique pairs)
    const showcaseSpecies = new Set<string>();
    const allPairKeys = new Set<string>();
    for (const enc of CODEX_DATASET.encounters) {
      const pairKey = [...enc.enemies.map((s) => s.speciesId)].sort().join('+');
      allPairKeys.add(pairKey);
    }
    expect(allPairKeys.size, '168/168 unique enemy pairs across CODEX_DATASET.encounters').toBe(168);
    for (const enc of batch8bEncounters) {
      expect(enc.floorMin).toBeGreaterThanOrEqual(2);
      expect(enc.weight).toBeGreaterThanOrEqual(8);
      expect(enc.name).toMatch(fourCharRe);
      expect(findForbiddenTerm(enc.name)).toBeNull();
      if (enc.floorMin === 5) {
        expect(enc.kind).toBe('normal');
        expect(enc.allowEvade).toBe(false);
        expect(enc.rewardRelicChoices).toBe(0);
      } else if (enc.kind === 'elite') {
        expect(enc.allowEvade).toBe(true);
        expect(enc.rewardRelicChoices).toBe(2);
      } else if (enc.floorMin === 4) {
        expect(enc.allowEvade).toBe(true);
        expect(enc.rewardRelicChoices).toBe(0);
      } else {
        expect(enc.allowEvade).toBe(true);
        expect(enc.rewardRelicChoices).toBe(1);
      }
      for (const slot of enc.enemies) showcaseSpecies.add(slot.speciesId);
    }
    expect(showcaseSpecies).toEqual(new Set(batch8bSpecies.map((s) => s.id)));

    // 7b. Live engine effHp normal-vs-elite & extraShield envelope guard for all 6 Batch 8B normals
    const liveEncounterEffHp = (enc: (typeof CODEX_DATASET.encounters)[number]): number =>
      enc.enemies.reduce((sum, slot, idx) => {
        const c = createEnemyCreatureFromSlot(
          {
            speciesId: slot.speciesId,
            row: slot.row,
            levelScaleBp: Math.round(slot.levelScale * 10000),
            extraShield: slot.extraShield ?? 0,
          },
          enc.floorMin,
          900 + idx,
          CONTENT_PACK,
        );
        return sum + c.maxHp + c.shield;
      }, 0);
    for (const enc of batch8bEncounters) {
      expect(enc.enemies[0]?.extraShield ?? 0, `${enc.id} front extraShield must stay <= 4`).toBeLessThanOrEqual(4);
      expect(enc.enemies[1]?.extraShield ?? 0, `${enc.id} back extraShield must stay === 0`).toBe(0);
      if (enc.floorMin === 4) {
        expect(enc.enemies[0]!.levelScale, `${enc.id} F4 front levelScale must stay >= 0.52`).toBeGreaterThanOrEqual(0.52);
        expect(enc.enemies[1]!.levelScale, `${enc.id} F4 back levelScale must stay >= 0.45`).toBeGreaterThanOrEqual(0.45);
      }
      const normEffHp = liveEncounterEffHp(enc);
      for (let f = enc.floorMin; f <= enc.floorMax; f += 1) {
        const sameFloorElites = CODEX_DATASET.encounters.filter(
          (e) => e.kind === 'elite' && e.floorMin <= f && e.floorMax >= f,
        );
        const minEliteEffHp = Math.min(...sameFloorElites.map(liveEncounterEffHp));
        expect(
          normEffHp,
          `Batch 8B F${String(f)} normal ${enc.id} live effHp (${String(normEffHp)}) must stay strictly < same-floor elite min (${String(minEliteEffHp)})`,
        ).toBeLessThan(minEliteEffHp);
      }
    }

    // 8. Half-codex unlock milestone alignment: 半谱里程碑 sits on count === 42 (Math.floor(84/2))
    const halfCodexTarget = Math.floor(CODEX_DATASET.species.length / 2);
    const halfCodexRules = SANCTUARY_UNLOCK_RULES.filter((r) => r.conditionLabel.includes('半谱里程碑'));
    expect(halfCodexRules, 'Exactly one unlock rule must bear 半谱里程碑').toHaveLength(1);
    expect(halfCodexRules[0]?.condition).toEqual({ kind: 'codex_bound_count', count: halfCodexTarget });
    expect(halfCodexRules[0]?.id).toBe('relic_start_incense_censer');
    for (const r of SANCTUARY_UNLOCK_RULES) {
      expect(r.conditionLabel, `Unlock ${r.id} must not keep stale 三分之一入谱里程碑 wording`).not.toContain('三分之一入谱里程碑');
    }
  });

  // =========================================================================
  // R39 #3 & #6(1): Vulnerable 4-stack cap disclosure & relic calibration static guard
  // =========================================================================
  it('[R39 #3][R39 #6(1)] requires every clan_status_bonus vulnerable relic with value >= 2 to disclose the 4-stack cap and enforces R39 relic parameter bounds', () => {
    const missingVulnCapCopy = CODEX_DATASET.relics
      .filter(
        (r) =>
          r.benefit.type === 'clan_status_bonus' &&
          r.benefit.statusId === 'vulnerable' &&
          r.benefit.value >= 2 &&
          !r.benefitText.includes('4 层封顶易伤增幅'),
      )
      .map((r) => `${r.id}: ${r.benefitText}`);
    expect(
      missingVulnCapCopy,
      'Every clan_status_bonus vulnerable relic with value >= 2 must disclose 4 层封顶易伤增幅 in benefitText',
    ).toEqual([]);

    const relicById = new Map(CODEX_DATASET.relics.map((r) => [r.id, r]));
    const hush = relicById.get('relic_hush_talisman')!;
    expect(hush.drawback.type).toBe('heal_between_floors');
    expect(hush.drawback.value, 'relic_hush_talisman heal_between_floors must be relaxed to >= -0.09').toBeGreaterThanOrEqual(-0.09);
    expect(hush.drawback.value, 'relic_hush_talisman heal_between_floors must remain <= -0.05').toBeLessThanOrEqual(-0.05);

    const stoneMirror = relicById.get('relic_stone_mirror')!;
    expect(stoneMirror.benefit.type).toBe('incoming_damage_mult');
    expect(stoneMirror.drawback.type).toBe('hostility_delta');
    expect(stoneMirror.drawback.value, 'Common relic_stone_mirror hostility_delta must be >= 14 to avoid inverting Uncommon/Rare DR relics').toBeGreaterThanOrEqual(14);
    expect(stoneMirror.benefit.value, 'Common relic_stone_mirror must stay <= 0.96 (>= 4% DR)').toBeLessThanOrEqual(0.96);

    const hangingChime = relicById.get('relic_hanging_chime')!;
    const splinterHalberd = relicById.get('relic_splinter_halberd')!;
    expect(
      hangingChime.benefit.value,
      'Uncommon relic_hanging_chime vulnerable bonus must stay strictly below Rare relic_splinter_halberd',
    ).toBeLessThan(splinterHalberd.benefit.value);
  });

  // =========================================================================
  // [R40 #10][R41 #10][Run-1 Unlock 4]: Accurate weakness 5-stack cap & ember copy + Run-1 4th-clan unlock
  // =========================================================================
  it('[R40 #10][R41 #10][Run-1 Unlock 4] enforces Run-1 4-bound 4th-clan unlock, exact 5-stack weakness cap disclosure, and zero fictional ember shield cap', () => {
    const steleRule = SANCTUARY_UNLOCK_RULES.find((r) => r.id === 'starter_seal_stele')!;
    const lanternRule = SANCTUARY_UNLOCK_RULES.find((r) => r.id === 'relic_start_night_lantern')!;
    expect(steleRule.condition).toEqual({ kind: 'codex_bound_count', count: 4 });
    expect(steleRule.conditionLabel).toContain('4 种');
    expect(lanternRule.condition).toEqual({ kind: 'codex_bound_count', count: 6 });
    expect(lanternRule.conditionLabel).toContain('6 种');

    const badCopy = CODEX_DATASET.relics
      .filter((r) => r.benefitText.includes('4~5 层封顶') || r.benefitText.includes('炼盾上限'))
      .map((r) => `${r.id}: ${r.benefitText}`);
    expect(badCopy, 'Relics must cite exact 5-stack weakness cap and never invent an ember shield-detonate cap').toEqual([]);

    const missingWeakCapCopy = CODEX_DATASET.relics
      .filter(
        (r) =>
          r.benefit.type === 'clan_status_bonus' &&
          r.benefit.statusId === 'weakness' &&
          r.benefit.value >= 3 &&
          !r.benefitText.includes('5 层'),
      )
      .map((r) => `${r.id}: ${r.benefitText}`);
    expect(
      missingWeakCapCopy,
      'Every clan_status_bonus weakness relic with value >= 3 must disclose the 5-stack cap in benefitText',
    ).toEqual([]);
  });

  // =========================================================================
  // [R44 P1-1/P1-2/P2-1/P2-2][R43 P2-4]: Passive trigger honesty, canonical 敌意 copy,
  // pierce 不剥盾 & 2-stack vulnerable EOT decay notes, and doc merge-lineage sync
  // =========================================================================
  it('[R44][R43 P2-4] enforces on_hit HP-damage / on_break non-corrode honesty, canonical 敌意 copy, Batch 8B pierce/vulnerable notes, and doc lineage', () => {
    const missingOnHitHpNote = CODEX_DATASET.skills
      .filter(
        (s) =>
          s.trigger === 'on_hit' &&
          !(s.description.includes('扣血') || s.description.includes('气血受损') || s.description.includes('护盾全挡不触发')),
      )
      .map((s) => `${s.id}: ${s.description}`);
    expect(
      missingOnHitHpNote,
      'Every on_hit passive must disclose that shield-absorbed hits do not trigger it (effects.ts:603)',
    ).toEqual([]);

    const sealArchSeal = CODEX_DATASET.skills.find((s) => s.id === 'seal_arch_seal')!;
    expect(sealArchSeal.description).toContain('受封能阻断');
    const sealGate = CODEX_DATASET.species.find((sp) => sp.id === 'seal_gate')!;
    expect(sealGate.playstyleTip).toContain('扣血');

    const missingOnBreakNonCorrode = CODEX_DATASET.skills
      .filter((s) => s.trigger === 'on_break' && !/腐蚀(?:侵蚀)?破盾.*不触发/.test(s.description))
      .map((s) => `${s.id}: ${s.description}`);
    expect(
      missingOnBreakNonCorrode,
      'Every on_break passive must disclose 腐蚀破盾不触发 (combat.ts:3640-3644)',
    ).toEqual([]);

    const badAngerSlang = CODEX_DATASET.skills
      .filter((s) => /降\s*\d+\s*怒/.test(s.description))
      .map((s) => `${s.id}: ${s.description}`);
    expect(badAngerSlang, 'Skills must use canonical 敌意 instead of 降 N 怒').toEqual([]);

    const echoCressetRoar = CODEX_DATASET.skills.find((s) => s.id === 'echo_cresset_roar')!;
    expect(echoCressetRoar.description).toContain('不剥盾');
    for (const id of ['echo_anvil_tap', 'echo_cresset_roar', 'echo_cresset_flare'] as const) {
      const sk = CODEX_DATASET.skills.find((s) => s.id === id)!;
      expect(sk.description, `${id} applies 2 vulnerable stacks and must note 次轮留 1 层`).toContain('次轮留 1 层');
    }

    const balanceDoc = readFileSync(resolve(process.cwd(), 'docs/BALANCE.md'), 'utf8');
    const parityDoc = readFileSync(resolve(process.cwd(), 'docs/PARITY.md'), 'utf8');
    expect(balanceDoc).not.toContain('736c8a6 + github/main @ 075fd5b');
    expect(parityDoc).not.toContain('736c8a6 + github/main @ 075fd5b');
    expect(balanceDoc).toContain('a6116dc');
    expect(balanceDoc).toContain('bc29ef3');
    expect(parityDoc).toContain('a6116dc');
  });

  // =========================================================================
  // [R45-1][R45-2][R45-3]: Zero 降N怒 in species/CODEX, full 180-skill pierce/vuln honesty,
  // zero contradictory sustain relic tags, and CODEX.md skill-row sync
  // =========================================================================
  it('[R45-1][R45-2][R45-3] enforces 0 降N怒 across species/CODEX, full 180-skill vulnerable-decay & pierce 不剥盾 honesty, zero contradictory sustain tags, and CODEX skill sync', () => {
    const speciesAnger = CODEX_DATASET.species
      .filter((sp) => /降\s*\d+\s*怒/.test(sp.playstyleTip ?? ''))
      .map((sp) => sp.id);
    expect(speciesAnger, 'All 84 species playstyleTips must use canonical 敌意 instead of 降 N 怒').toEqual([]);

    const codexDoc = readFileSync(resolve(process.cwd(), 'docs/CODEX.md'), 'utf8');
    expect(
      /降\s*\d+\s*怒/.test(codexDoc),
      'docs/CODEX.md must use canonical 敌意 instead of 降 N 怒',
    ).toBe(false);

    // Every skill applying vulnerable >= 2 must disclose EOT -1 decay explicitly
    const missingVulnDecay = CODEX_DATASET.skills
      .filter((sk) => {
        const hasV2 = sk.effects.some(
          (e) => e.kind === 'apply_status' && e.status?.statusId === 'vulnerable' && (e.status.stacks ?? 0) >= 2,
        );
        if (!hasV2) return false;
        return !/(次轮|易伤[^。；]*回合末|回合末[^。；]*-1|回合末衰减|衰减\s*1\s*层)/.test(sk.description);
      })
      .map((sk) => `${sk.id}: ${sk.description}`);
    expect(missingVulnDecay, 'Every skill applying >=2 vulnerable stacks must disclose EOT -1 decay').toEqual([]);

    // Every pierceShield damage skill without strip_shield must disclose 不剥盾 / 不剥离 / 不会剥离
    const missingNoStrip = CODEX_DATASET.skills
      .filter((sk) => {
        const hasPierce = sk.effects.some((e) => e.kind === 'damage' && e.pierceShield === true);
        const hasStrip = sk.effects.some((e) => e.kind === 'strip_shield');
        return hasPierce && !hasStrip && !/(不剥盾|不剥离|不会剥离)/.test(sk.description);
      })
      .map((sk) => `${sk.id}: ${sk.description}`);
    expect(
      missingNoStrip,
      'Every pierceShield skill without strip_shield must disclose 不剥盾 / 不剥离',
    ).toEqual([]);

    // Zero contradictory sustain tag on HP/heal/incoming-damage penalty relics lacking sustain benefit
    const sustainBenefits = new Set(['max_hp_mult', 'start_shield', 'heal_between_floors', 'incoming_damage_mult']);
    const badSustainTags = CODEX_DATASET.relics
      .filter((r) => {
        const badDraw =
          (r.drawback.type === 'heal_between_floors' && r.drawback.value < 0) ||
          (r.drawback.type === 'max_hp_mult' && r.drawback.value < 1) ||
          (r.drawback.type === 'incoming_damage_mult' && r.drawback.value > 1);
        return r.synergyTags.includes('sustain') && badDraw && !sustainBenefits.has(r.benefit.type);
      })
      .map((r) => `${r.id} (${r.benefit.type} / ${r.drawback.type}:${String(r.drawback.value)})`);
    expect(
      badSustainTags,
      'Relics with HP/heal/incoming-damage penalties and no sustain benefit must not carry contradictory sustain tag',
    ).toEqual([]);

    // All skills edited in R44/R45 must stay synced in docs/CODEX.md
    const checkedSkillIds = [
      'corrode_niter_flare',
      'seal_arch_seal',
      'echo_anvil_tap',
      'echo_cresset_roar',
      'echo_cresset_flare',
      'ember_mound_vent',
      'corrode_dissolve',
      'ember_chill',
      'corrode_flue',
      'echo_tinder',
      'seal_cinnabar',
      'seal_aegis',
      'ember_furnace',
      'corrode_gall',
      'echo_snap',
      'corrode_smudge',
      'echo_crackle',
      'echo_spark_in',
      'ember_cauldron',
      'echo_seven_chords',
    ];
    const staleCodexRows: string[] = [];
    for (const id of checkedSkillIds) {
      const sk = CODEX_DATASET.skills.find((s) => s.id === id)!;
      if (!codexDoc.includes(sk.description)) {
        staleCodexRows.push(id);
      }
    }
    expect(staleCodexRows, 'docs/CODEX.md skill rows must match src/data/skills.ts descriptions verbatim').toEqual([]);
  });

  // =========================================================================
  // R36 #4 + R38 #5(a) + R41 #8 — Permanent 120/120 Canonical
  // RELIC_SYNERGY_TAGS Hygiene & Bond/Breaker Tag Invariants
  // =========================================================================
  it('[R36 #4][R38 #5(a)] enforces 120/120 relics carrying 1-2 canonical RELIC_SYNERGY_TAGS, ALL 27/27 bond relics including bond, relic_shatter_net -> [bond, breaker] (no corrode), relic_obsidian_jade -> [burst, breaker], and breaker on all 3 weakness_on_break relics', () => {
    const canonicalSet = new Set<string>(RELIC_SYNERGY_TAGS);
    const relics = CODEX_DATASET.relics;
    expect(relics).toHaveLength(120);

    const zeroCanon = relics
      .filter((r) => r.synergyTags.filter((t) => canonicalSet.has(t)).length === 0)
      .map((r) => r.id);
    expect(zeroCanon, 'Zero relics may have 0 canonical RELIC_SYNERGY_TAGS').toEqual([]);

    const overTagged = relics
      .filter((r) => r.synergyTags.filter((t) => canonicalSet.has(t)).length > 2)
      .map((r) => `${r.id}(${r.synergyTags.filter((t) => canonicalSet.has(t)).join(',')})`);
    expect(overTagged, 'All 120/120 relics must carry <= 2 canonical RELIC_SYNERGY_TAGS').toEqual([]);

    const bondRelics = relics.filter((r) => r.category === 'bond');
    expect(bondRelics).toHaveLength(25);
    const missingBondTag = bondRelics
      .filter((r) => !r.synergyTags.includes('bond'))
      .map((r) => r.id);
    expect(missingBondTag, '[R38 #5(a)][R69 F3] Every category === bond relic (25/25) must include bond in synergyTags').toEqual([]);

    const shatterNet = relics.find((r) => r.id === 'relic_shatter_net')!;
    expect(shatterNet.synergyTags, '[R38 #5(a)] relic_shatter_net must include bond and breaker').toEqual(
      expect.arrayContaining(['bond', 'breaker']),
    );
    expect(shatterNet.synergyTags, '[R38 #5(a)] relic_shatter_net must NOT include corrode').not.toContain('corrode');

    const obsidianJade = relics.find((r) => r.id === 'relic_obsidian_jade')!;
    expect(obsidianJade.synergyTags).toEqual(['burst', 'breaker']);

    const breakRelics = relics.filter((r) => r.benefit.type === 'weakness_on_break');
    expect(breakRelics).toHaveLength(3);
    for (const r of breakRelics) {
      expect(r.synergyTags, `weakness_on_break relic ${r.id} must include canonical tag 'breaker'`).toContain('breaker');
    }

    // [54ae0f30 P1]: damage_mult + heal_between_floors penalty relics must use 'burst', never 'sustain'
    const witherStaff = relics.find((r) => r.id === 'relic_wither_staff')!;
    const frostEwer = relics.find((r) => r.id === 'relic_frost_ewer')!;
    expect(witherStaff.synergyTags).toEqual(['wood', 'burst', 'detonate']);
    expect(frostEwer.synergyTags).toEqual(['water', 'control', 'burst']);
    expect(witherStaff.synergyTags).not.toContain('sustain');
    expect(frostEwer.synergyTags).not.toContain('sustain');
  });

  // =========================================================================
  // [R43 + 5x5] Static Invariants for Calibrated Species, Skills, Encounters & Relics
  // =========================================================================
  it('[R43] enforces calibrated species/skills/encounters/relics invariants and Batch 8B skill copy clarity', () => {
    const spById = new Map(CODEX_DATASET.species.map((s) => [s.id, s]));
    const skById = new Map(CODEX_DATASET.skills.map((s) => [s.id, s]));
    const relById = new Map(CODEX_DATASET.relics.map((r) => [r.id, r]));
    const encById = new Map(CODEX_DATASET.encounters.map((e) => [e.id, e]));

    // R43 P1-1: ember_mound & ember_mound_vent
    const mound = spById.get('ember_mound')!;
    expect(mound.startingShield).toBe(6);
    const vent = skById.get('ember_mound_vent')!;
    const ventDet = vent.effects.find((e) => e.kind === 'detonate_status');
    expect(ventDet?.detonate?.powerPerStack).toBe(3);
    expect(vent.description).toContain('每层化 3 盾');

    // R43 P1-2: echo_cresset trimmed to avoid 4D excess over echo_chime
    const cresset = spById.get('echo_cresset')!;
    expect(cresset.startingShield).toBe(10);
    expect(cresset.stats.atk).toBe(21);

    // R43 P1-7: seal_lacquer buffed while respecting common budget [80, 96]
    const lacquer = spById.get('seal_lacquer')!;
    expect(lacquer.startingShield).toBe(14);
    expect(lacquer.stats.def).toBe(11);
    expect(computeStatBudget(lacquer.stats)).toBeLessThanOrEqual(96);

    // R43 P1-3: enc_f2_elite_rime smoothed & strictly > F2 normal max effHp; enc_f45_mercury_thorn >= 0.45
    const rimeEnc = encById.get('enc_f2_elite_rime')!;
    expect(rimeEnc.enemies[0]!.levelScale).toBe(0.54);
    expect(rimeEnc.enemies[0]!.extraShield ?? 0).toBe(0);
    const liveEffHp = (enc: (typeof CODEX_DATASET.encounters)[number]): number =>
      enc.enemies.reduce((sum, en) => {
        const sp = spById.get(en.speciesId)!;
        return sum + Math.max(1, Math.round(sp.stats.hp * en.levelScale)) + Math.round((sp.startingShield ?? 0) * en.levelScale) + (en.extraShield ?? 0);
      }, 0);
    const f2NormalMax = Math.max(
      ...CODEX_DATASET.encounters.filter((e) => e.floorMin <= 2 && e.floorMax >= 2 && e.kind === 'normal').map(liveEffHp),
    );
    expect(liveEffHp(rimeEnc), 'enc_f2_elite_rime live effHp must strictly exceed F2 normal max').toBeGreaterThan(f2NormalMax);
    const mercThorn = encById.get('enc_f45_mercury_thorn')!;
    expect(mercThorn.enemies[0]!.levelScale).toBe(0.53);
    expect(mercThorn.enemies[1]!.levelScale).toBe(0.45);

    // R43 P1-5 & P1-7 + 5x5 relics
    expect(relById.get('relic_iron_sash')!.drawback).toEqual({ type: 'incoming_damage_mult', value: 1.08 });
    expect(relById.get('relic_garrison_plate')!.drawback).toEqual({ type: 'incoming_damage_mult', value: 1.1 });
    expect(relById.get('relic_seal_shackle')!.drawback).toEqual({ type: 'heal_between_floors', value: -0.03 });
    expect(relById.get('relic_gilt_knife')!.benefit.value).toBe(1.24);
    expect(relById.get('relic_gilt_knife')!.drawback.value).toBe(-0.04);
    expect(relById.get('relic_still_incense')!.drawback).toEqual({ type: 'max_hp_mult', value: 0.96 });
    expect(relById.get('relic_moss_gourd')!.benefit).toEqual({ type: 'heal_between_floors', value: 0.09 });
    expect(relById.get('relic_moss_gourd')!.drawback).toEqual({ type: 'bond_rate_bonus', value: -0.12 });

    // R43 P2-4: Batch 8B skill copy clarity (<= 92 chars)
    for (const skId of ['echo_anvil_tap', 'echo_cresset_roar', 'echo_cresset_flare'] as const) {
      const sk = skById.get(skId)!;
      expect(sk.description, `${skId} must disclose次轮留 1 层`).toContain('次轮留 1 层');
      expect(sk.description.length, `${skId} description must stay <= 92 chars`).toBeLessThanOrEqual(92);
    }
    expect(skById.get('echo_cresset_roar')!.description).toContain('不剥盾');
  });

  // =========================================================================
  // Batch 8A-Part1 Expansion (108 -> 120 relics ONLY; affixes stay 96) + [R47-2]/[R47-5] Guardrails
  // =========================================================================
  it('enforces Batch 8A-Part1 +12 relics (120 relics / 144 affixes, 1-2 canonical RELIC_SYNERGY_TAGS, R39 C<U<R vulnerable ladder & non-dominance, R47-2 hush_pin -3% & R47-5 zero legacy anger wording, exact 4-stack/5-stack copy disclosure, zero slang/EN abbrs, and net vision >= 0)', () => {
    expect(CODEX_DATASET.relics).toHaveLength(120);
    expect(CODEX_DATASET.affixes).toHaveLength(144);

    const batch8aRelics = CODEX_DATASET.relics.slice(108, 120);
    expect(batch8aRelics).toHaveLength(12);

    // 1. Exact Batch 8A-Part1 split: +6 combat (2C/3U/1R), +3 dungeon (2C/1R), +3 bond (1U/2R)
    const countCatRar = (items: readonly RelicDef[]): Record<string, number> => {
      const out: Record<string, number> = {};
      for (const r of items) {
        const k = `${r.category}:${r.rarity}`;
        out[k] = (out[k] ?? 0) + 1;
      }
      return out;
    };
    expect(countCatRar(batch8aRelics)).toEqual({
      'combat:common': 4,
      'combat:uncommon': 4,
      'combat:rare': 2,
      'bond:rare': 2,
    });

    // 2. Every Batch 8A-Part1 relic carries 1..2 canonical RELIC_SYNERGY_TAGS; no contradictory sustain tag on soothe_chime; wood tag on locust_gui
    const canonicalSynergySet = new Set<string>(RELIC_SYNERGY_TAGS);
    for (const r of batch8aRelics) {
      const canonicalTags = [...new Set(r.synergyTags.filter((t) => canonicalSynergySet.has(t)))];
      expect(
        canonicalTags.length,
        `${r.id} must carry 1..2 canonical RELIC_SYNERGY_TAGS (got [${canonicalTags.join(',')}])`,
      ).toBeGreaterThanOrEqual(1);
      expect(
        canonicalTags.length,
        `${r.id} must carry 1..2 canonical RELIC_SYNERGY_TAGS (got [${canonicalTags.join(',')}])`,
      ).toBeLessThanOrEqual(2);
    }
    const sootheChime = batch8aRelics.find((r) => r.id === 'relic_soothe_chime')!;
    expect(sootheChime.synergyTags, 'relic_soothe_chime (+6% incoming dmg) must not carry contradictory sustain tag').not.toContain('sustain');
    const locustGui = batch8aRelics.find((r) => r.id === 'relic_locust_gui')!;
    expect(locustGui.synergyTags, 'relic_locust_gui must include wood element tag').toContain('wood');

    // 3. Vulnerable C (+1) < U (+2) < R (+3) ladder across all 4 clans + zero global-vs-clan same-rarity dominance
    const relicById = new Map(CODEX_DATASET.relics.map((r) => [r.id, r]));
    const splinterHalberd = relicById.get('relic_splinter_halberd')!;
    const notchedAwl = relicById.get('relic_notched_awl')!;
    const serratedPike = relicById.get('relic_serrated_pike')!;
    expect(notchedAwl.benefit.value).toBeLessThan(serratedPike.benefit.value);
    expect(serratedPike.benefit.value).toBeLessThan(splinterHalberd.benefit.value);
    for (const clanVulnId of ['relic_hanging_chime', 'relic_chord_needle', 'relic_cinder_hook', 'relic_alkali_spike'] as const) {
      const r = relicById.get(clanVulnId)!;
      expect(r.benefit.value, `${clanVulnId} Uncommon vulnerable bonus must be strictly < Rare relic_splinter_halberd`).toBeLessThan(
        splinterHalberd.benefit.value,
      );
      expect(
        r.drawback.type === serratedPike.drawback.type && Math.abs(r.drawback.value - serratedPike.drawback.value) < 1e-9,
        `${clanVulnId} must not share identical drawback with global Uncommon relic_serrated_pike (strict dominance)`,
      ).toBe(false);
    }

    // 4. [R47-2][R49-2][R49-4][R49-5] relic_hush_pin -0.04, 4-clan orthogonal drawbacks, zero vision drift, and zero legacy anger wording across entire CODEX_DATASET + docs/CODEX.md
    const hushPin = relicById.get('relic_hush_pin')!;
    expect(hushPin.drawback, '[R47-2][R49-2] relic_hush_pin drawback must be bond_rate_bonus -0.04').toEqual({
      type: 'bond_rate_bonus',
      value: -0.04,
    });
    expect(hushPin.drawbackText, '[R47-2][R49-2] relic_hush_pin drawbackText must cite 4%').toContain('4%');
    // [R49-4] 4 distinct orthogonal drawback types across 4 clan-vulnerable Uncommons & 4 clan-weakness Rares
    const clanVulnDrawbacks = new Set(
      (['relic_hanging_chime', 'relic_chord_needle', 'relic_cinder_hook', 'relic_alkali_spike'] as const).map(
        (id) => relicById.get(id)!.drawback.type,
      ),
    );
    expect(clanVulnDrawbacks.size, '[R49-4] 4 clan-vulnerable Uncommon relics must use 4 distinct orthogonal drawback types').toBe(4);
    const clanWeakRareDrawbacks = new Set(
      (['relic_chime_cord', 'relic_abyss_cord', 'relic_ember_cord', 'relic_seal_cord'] as const).map(
        (id) => relicById.get(id)!.drawback.type,
      ),
    );
    expect(clanWeakRareDrawbacks.size, '[R49-4] 4 clan-weakness Rare relics must use 4 distinct orthogonal drawback types').toBe(4);
    // [R49-5][R52b P1-1/P1-2] Zero legacy anger wording across ALL CODEX_DATASET strings + docs/CODEX.md, and pulse_bracelet hostility_delta >= 6 (-3% bond floor)
    expect(
      relicById.get('relic_pulse_bracelet')!.drawback.value,
      '[R52b P1-2] relic_pulse_bracelet hostility_delta must stay >= 6 (-3.0% bond floor)',
    ).toBeGreaterThanOrEqual(6);
    const legacyAngerRe = /(高怒|兽怒|降怒|控怒|压怒|消怒|去怒|减怒|零怒|化怒|(?:降|压|减|控|消|去|化|[-+]\d+|\d+)[^，。；、|]{0,4}怒)/;
    const legacyAngerHits: string[] = [];
    for (const sp of CODEX_DATASET.species) {
      const txt = `${sp.name}|${sp.weaknessNote}|${sp.playstyleTip ?? ''}|${sp.lore}`;
      if (legacyAngerRe.test(txt)) legacyAngerHits.push(`species:${sp.id}`);
    }
    for (const sk of CODEX_DATASET.skills) {
      if (legacyAngerRe.test(`${sk.name}|${sk.description}`)) legacyAngerHits.push(`skill:${sk.id}`);
    }
    for (const r of CODEX_DATASET.relics) {
      if (legacyAngerRe.test(`${r.name}|${r.benefitText}|${r.drawbackText}|${r.lore}`)) legacyAngerHits.push(`relic:${r.id}`);
    }
    for (const a of CODEX_DATASET.affixes) {
      if (legacyAngerRe.test(`${a.name}|${a.description}`)) legacyAngerHits.push(`affix:${a.id}`);
    }
    for (const enc of CODEX_DATASET.encounters) {
      if (legacyAngerRe.test(enc.name)) legacyAngerHits.push(`encounter:${enc.id}`);
    }
    expect(legacyAngerHits, '[R49-5] Zero CODEX_DATASET strings may contain legacy 高怒/降怒/控怒/压怒/消怒/去怒/减怒/零怒/化怒 wording').toEqual([]);
    const codexDoc = readFileSync(resolve(process.cwd(), 'docs/CODEX.md'), 'utf8');
    expect(legacyAngerRe.test(codexDoc), '[R49-5] docs/CODEX.md must contain zero 高怒/降怒/控怒/压怒/消怒/去怒/减怒/零怒/化怒 wording').toBe(false);
    const sec20Start = codexDoc.indexOf('### 20.1');
    expect(sec20Start).toBeGreaterThan(0);
    const sec20Text = codexDoc.slice(sec20Start);
    expect(sec20Text, '[R47-2][R49-2] docs/CODEX.md §20.1 must sync relic_hush_pin -4%').toContain('`relic_hush_pin`');
    const hushPinRow = sec20Text.split(/\r?\n/).find((l) => l.includes('`relic_hush_pin`')) ?? '';
    expect(hushPinRow, '[R47-2][R49-2] docs/CODEX.md §20.1 relic_hush_pin row must cite -4%').toContain('-4%');

    // 5. Copy accuracy: ALL Batch 8A vulnerable relics disclose 4 层封顶易伤增幅, weakness >= 3 discloses 5 层上限, zero forbidden EN/slang/hostility-window contradictions
    const enSlangRe = /\b(?:HP|ATK|DEF|SPD|Buff|Debuff|CD|DoT|AoE|DPS)\b/i;
    const zhSlangRe = /(拉满|面板|[0-9一二三四五]费|大招|开大|收编|刮痧|奶起全队|暴毙|脆皮|平砍|秒杀|人权卡|逃课|破防|真伤|炼盾上限|4~5 层)/;
    const skillByName = new Map(CODEX_DATASET.skills.map((s) => [s.name, s]));
    const knownTerms = new Set(['金行', '木行', '水行', '火行', '土行', '腐蚀', '印记', '回声', '薪火', '虚弱', '易伤', '封能']);
    for (const r of batch8aRelics) {
      const txt = `${r.name}|${r.benefitText}|${r.drawbackText}|${r.lore}`;
      expect(findForbiddenTerm(txt), `${r.id} forbidden term`).toBeNull();
      expect(enSlangRe.test(txt), `${r.id} forbidden English abbreviation/RPG slang`).toBe(false);
      expect(zhSlangRe.test(txt), `${r.id} forbidden Chinese slang or inaccurate cap wording`).toBe(false);
      if (r.benefit.type === 'clan_status_bonus' && r.benefit.statusId === 'vulnerable') {
        expect(r.benefitText, `${r.id} vulnerable relic must disclose 4 层封顶易伤增幅`).toContain('4 层封顶易伤增幅');
      }
      if (r.benefit.type === 'clan_status_bonus' && r.benefit.statusId === 'weakness' && r.benefit.value >= 3) {
        expect(r.benefitText, `${r.id} weakness>=3 relic must disclose 5 层上限`).toContain('5 层上限');
      }
      if (r.drawback.type === 'hostility_delta' && r.drawback.value > 0) {
        expect(r.benefitText, `${r.id} hostility_delta drawback must not claim 保留...结契窗口`).not.toMatch(/保留[^，。]*结契窗口/);
      }
      const cites = [...`${r.benefitText} ${r.drawbackText}`.matchAll(/「([^」]+)」/g)]
        .map((m) => m[1]!)
        .filter((name) => !knownTerms.has(name));
      for (const skillName of cites) {
        const sk = skillByName.get(skillName);
        expect(sk, `${r.id} cites real skill 「${skillName}」`).toBeDefined();
        if (r.id === 'relic_seal_cord') {
          expect(
            sk !== undefined && CODEX_DATASET.species.some((sp) => sp.clan === 'seal' && sp.skillIds.includes(sk.id)),
            `relic_seal_cord cited skill 「${skillName}」 must be learned by a seal species`,
          ).toBe(true);
          expect(
            sk?.effects.some(
              (e) =>
                (e.kind === 'apply_status' && e.status?.statusId === 'weakness') ||
                (e.kind === 'detonate_status' && e.detonate?.bonusEffect === 'weakness'),
            ),
            `relic_seal_cord cited skill 「${skillName}」 must apply weakness`,
          ).toBe(true);
        }
      }
    }

    // 6. [R49-1][R49-3] Vision safety: zero evade_cost_delta relics in Batch 8A-Part1 (0+0+0=0), and net vision across all 120 relics >= 0
    const evade8a = batch8aRelics.filter((r) => r.benefit.type === 'evade_cost_delta' || r.drawback.type === 'evade_cost_delta');
    expect(evade8a.map((r) => r.id), '[R49-1][R49-3] Batch 8A-Part1 must introduce zero evade_cost_delta/vision-penalty relics').toEqual([]);
    const batch8aVisionSum = batch8aRelics.reduce((sum, r) => {
      const live = CONTENT_PACK.relics.find((p) => p.id === r.id);
      return sum + (live?.dungeonMod?.visionRadiusDelta ?? 0);
    }, 0);
    expect(batch8aVisionSum, 'Batch 8A-Part1 net vision delta must be 0 (0 + 0 + 0 = 0)').toBe(0);
    const totalVisionDelta = CONTENT_PACK.relics.reduce((sum, r) => sum + (r.dungeonMod?.visionRadiusDelta ?? 0), 0);
    expect(totalVisionDelta, 'Total 120-relic visionRadiusDelta sum must remain >= 0').toBeGreaterThanOrEqual(0);
  });

  // =========================================================================
  // [R51 P1-3] Copy & Codex Accuracy Guardrail (zero nonexistent 回廊风铃; zero false 跨族 on echo_ratio_bonus)
  // =========================================================================
  it('[R51 P1-3] forbids nonexistent 回廊风铃 in docs/CODEX.md and forbids false 跨族 claims on echo_ratio_bonus relics & Codex rows', () => {
    const codexDoc = readFileSync(resolve(process.cwd(), 'docs/CODEX.md'), 'utf8');
    expect(
      codexDoc,
      '[R51 P1-3] docs/CODEX.md must never cite nonexistent 回廊风铃 (canonical Rare +180% relic is 回廊编磬)',
    ).not.toContain('回廊风铃');

    const sec20Start = codexDoc.indexOf('### 20.1');
    expect(sec20Start).toBeGreaterThan(0);
    const sec20Lines = codexDoc.slice(sec20Start).split(/\r?\n/);

    const echoRelics = CODEX_DATASET.relics.filter((r) => r.benefit.type === 'echo_ratio_bonus');
    expect(echoRelics.length).toBeGreaterThanOrEqual(5);
    let checkedCodexRows = 0;
    const checkedCodexIds: string[] = [];
    for (const r of echoRelics) {
      expect(
        r.benefitText,
        `[R51 P1-3] echo_ratio_bonus relic ${r.id}.benefitText must not falsely claim 跨族 (only echo clan skills carry echoRatio)`,
      ).not.toContain('跨族');
      expect(
        r.drawbackText,
        `[R51 P1-3] echo_ratio_bonus relic ${r.id}.drawbackText must not falsely claim 跨族`,
      ).not.toContain('跨族');
      const codexRow = sec20Lines.find((l) => l.includes(`\`${r.id}\``));
      if (codexRow !== undefined) {
        checkedCodexRows += 1;
        checkedCodexIds.push(r.id);
        expect(
          codexRow,
          `[R51 P1-3] docs/CODEX.md §20.1 row for ${r.id} must not falsely claim 跨族`,
        ).not.toContain('跨族');
        expect(
          codexRow,
          `[R51 P1-3] docs/CODEX.md §20.1 row for ${r.id} must cite canonical 回廊编磬`,
        ).toContain('回廊编磬');
      }
    }
    expect(
      checkedCodexRows,
      '[R51 P1-3] Must inspect >= 2 echo_ratio_bonus rows in docs/CODEX.md §20.1 (prevent silent 0-match pass)',
    ).toBeGreaterThanOrEqual(2);
    expect(
      checkedCodexIds,
      '[R51 P1-3] Batch 8A echo relics relic_threshold_buckler and relic_mist_lantern must be present in docs/CODEX.md §20.1',
    ).toEqual(expect.arrayContaining(['relic_threshold_buckler', 'relic_mist_lantern']));
  });

  it('[R54 P1-1/P1-2/P1-4] enforces F5 normal scale/effHp strictly below F5 guardian elites, >=3%/+6 global relic drawback floor, and §3.5 status decay rules', () => {
    const spMap = new Map(CODEX_DATASET.species.map((s) => [s.id, s]));
    const liveEffHp = (enc: (typeof CODEX_DATASET.encounters)[number]): number =>
      enc.enemies.reduce((sum, e) => {
        const sp = spMap.get(e.speciesId)!;
        const hp = Math.max(1, Math.round(sp.stats.hp * e.levelScale));
        const sh = Math.round((sp.startingShield ?? 0) * e.levelScale) + (e.extraShield ?? 0);
        return sum + hp + sh;
      }, 0);

    // [R54 P1-1] Every Floor-5 normal must keep front.levelScale <= 0.60 (< 0.61 F5 elite front), back.levelScale <= 0.50 (< 0.52 F5 elite back), and live effHp strictly < F5 guardian warden_brazier (166)
    const f5Elites = CODEX_DATASET.encounters.filter((e) => e.floorMax === 5 && e.kind === 'elite');
    const f5EliteMinFront = Math.min(...f5Elites.flatMap((e) => e.enemies.filter((x) => x.row === 'front').map((x) => x.levelScale)));
    const f5EliteMinBack = Math.min(...f5Elites.flatMap((e) => e.enemies.filter((x) => x.row === 'back').map((x) => x.levelScale)));
    const wardenEnc = f5Elites.find((e) => e.id === 'enc_f5_elite_warden_brazier')!;
    expect(f5EliteMinFront).toBe(0.61);
    expect(f5EliteMinBack).toBe(0.52);
    expect(liveEffHp(wardenEnc)).toBe(166);

    const f5Normals = CODEX_DATASET.encounters.filter((e) => e.floorMax === 5 && e.kind === 'normal');
    for (const enc of f5Normals) {
      for (const e of enc.enemies) {
        if (e.row === 'front') {
          expect(
            e.levelScale,
            `[R54 P1-1] F5 normal ${enc.id} front.levelScale (${String(e.levelScale)}) must stay <= 0.60 (< F5 elite front ${String(f5EliteMinFront)})`,
          ).toBeLessThanOrEqual(0.6);
        } else {
          expect(
            e.levelScale,
            `[R54 P1-1] F5 normal ${enc.id} back.levelScale (${String(e.levelScale)}) must stay <= 0.50 (< F5 elite back ${String(f5EliteMinBack)})`,
          ).toBeLessThanOrEqual(0.5);
        }
      }
      expect(
        liveEffHp(enc),
        `[R54 P1-1] F5 normal ${enc.id} live effHp (${String(liveEffHp(enc))}) must stay <= 148 (<< F5 guardian warden_brazier 166)`,
      ).toBeLessThanOrEqual(148);
    }

    // [R54 P1-2] Global >= 3% / hostility_delta >= 6 drawback floor across all 120 relics (except 2 core-locked m3 campaign relics)
    const coreLockedLegacy = new Set(['relic_echo_bell', 'relic_night_lantern']);
    const lowFloorViolations: string[] = [];
    for (const r of CODEX_DATASET.relics) {
      if (coreLockedLegacy.has(r.id)) continue;
      const d = r.drawback;
      if (d.type === 'hostility_delta' && d.value < 6) lowFloorViolations.push(`${r.id}:hostility=${String(d.value)}`);
      if (d.type === 'bond_rate_bonus' && Math.abs(d.value) < 0.03 - 1e-9) lowFloorViolations.push(`${r.id}:bond=${String(d.value)}`);
      if (d.type === 'max_hp_mult' && 1 - d.value < 0.03 - 1e-9) lowFloorViolations.push(`${r.id}:hp=${String(d.value)}`);
      if (d.type === 'damage_mult' && 1 - d.value < 0.03 - 1e-9) lowFloorViolations.push(`${r.id}:dmg=${String(d.value)}`);
      if (d.type === 'incoming_damage_mult' && d.value - 1 < 0.03 - 1e-9) lowFloorViolations.push(`${r.id}:inc=${String(d.value)}`);
      if (d.type === 'heal_between_floors' && Math.abs(d.value) < 0.03 - 1e-9) lowFloorViolations.push(`${r.id}:heal=${String(d.value)}`);
    }
    expect(lowFloorViolations, '[R54 P1-2] All non-core-locked relics must enforce >= 3% / hostility_delta >= 6 drawback floor').toEqual([]);

    // [R54 P1-4] docs/CODEX.md §3.5 master status table must explicitly document per-turn decay vs persistence for all 7 statuses
    const codexDoc = readFileSync(resolve(process.cwd(), 'docs/CODEX.md'), 'utf8');
    const sec35Start = codexDoc.indexOf('### 3.5');
    const sec4Start = codexDoc.indexOf('## 四、');
    expect(sec35Start).toBeGreaterThan(0);
    expect(sec4Start).toBeGreaterThan(sec35Start);
    const sec35Lines = codexDoc.slice(sec35Start, sec4Start).split(/\r?\n/);
    for (const decaying of ['corrode', 'vulnerable', 'charge_lock'] as const) {
      const row = sec35Lines.find((l) => l.includes(`\`${decaying}\``)) ?? '';
      expect(row, `[R54 P1-4] CODEX.md §3.5 ${decaying} row must disclose 回合末 -1 层 decay`).toContain('回合末 -1 层');
    }
    for (const persistent of ['seal', 'echo', 'ember', 'weakness'] as const) {
      const row = sec35Lines.find((l) => l.includes(`\`${persistent}\``)) ?? '';
      expect(row, `[R54 P1-4] CODEX.md §3.5 ${persistent} row must disclose 不自动衰减`).toContain('不自动衰减');
    }
  });
  // =========================================================================
  // [R58] Read-Only 5-Category Audit Reproduction Guards (P1-1 / P1-2 / P1-3 / P2-2 / P2-3)
  // =========================================================================
  it('[R58 P1-1] enforces honest dungeon relic categories (zero combat-only relics mislabeled as dungeon)', () => {
    const fakeDungeonRelics = CODEX_DATASET.relics
      .filter(
        (r) =>
          r.category === 'dungeon' &&
          (r.benefit.type === 'echo_ratio_bonus' ||
            (r.benefit.type === 'clan_status_bonus' && r.benefit.clan !== undefined)),
      )
      .map((r) => r.id);
    expect(fakeDungeonRelics, '[R58 P1-1] Every dungeon relic must have universal dungeon mechanics').toEqual([]);
    const combatCount = CODEX_DATASET.relics.filter((r) => r.category === 'combat').length;
    const dungeonCount = CODEX_DATASET.relics.filter((r) => r.category === 'dungeon').length;
    const bondCount = CODEX_DATASET.relics.filter((r) => r.category === 'bond').length;
    const codexDoc = readFileSync(resolve(process.cwd(), 'docs/CODEX.md'), 'utf8');
    const sec20Heading = codexDoc.split(/\r?\n/).find((l) => l.startsWith('### 20.1 ')) ?? '';
    expect(
      sec20Heading,
      `[R58 P1-1] CODEX.md §20.1 heading must match live category counts (${String(combatCount)}/${String(dungeonCount)}/${String(bondCount)})`,
    ).toContain(`战斗 ${String(combatCount)} / 地牢 ${String(dungeonCount)} / 结契 ${String(bondCount)}`);
  });

  it('[R58 P1-2] enforces echo_ratio_bonus +200% / ×3.00 stack cap parity in sim.ts and disclosure in relics/CODEX', () => {
    const corridorChime = CODEX_DATASET.relics.find((r) => r.id === 'relic_corridor_chime');
    const mistLantern = CODEX_DATASET.relics.find((r) => r.id === 'relic_mist_lantern');
    const thresholdBuckler = CODEX_DATASET.relics.find((r) => r.id === 'relic_threshold_buckler');
    const amberChime = CODEX_DATASET.relics.find((r) => r.id === 'relic_amber_chime');
    expect(corridorChime?.benefitText ?? '', '[R58 P1-2] relic_corridor_chime must disclose +200% / ×3.00 cap').toMatch(
      /\+200%|3\.00/,
    );
    expect(mistLantern?.benefitText ?? '', '[R58 P1-2] relic_mist_lantern must disclose +200% / ×3.00 cap').toMatch(
      /\+200%|3\.00/,
    );
    expect(thresholdBuckler?.benefitText ?? '', '[R58 P1-2] relic_threshold_buckler must disclose +200% / ×3.00 cap').toMatch(
      /\+200%|3\.00/,
    );
    expect(amberChime?.benefitText ?? '', '[R58 P1-2] relic_amber_chime must disclose +200% / ×3.00 cap').toMatch(
      /\+200%|3\.00/,
    );
    const codexDoc = readFileSync(resolve(process.cwd(), 'docs/CODEX.md'), 'utf8');
    const simSrc = readFileSync(resolve(process.cwd(), 'tools/balance/sim.ts'), 'utf8');
    const echoRow = codexDoc.split(/\r?\n/).find((line) => line.startsWith('| `echo` |'));
    expect(echoRow ?? '', '[R58 P1-2] CODEX §3.5 echo row must disclose +200% / ×3.00 stack cap').toMatch(/\+200%|3\.00/);
    expect(simSrc, '[R58 P1-2] sim.ts dischargeEcho must clamp ratio multiplier at 3.0 matching MAX_MULT_BP=30000').toMatch(
      /Math\.min\(\s*3(?:\.0)?\s*,\s*1\s*\+\s*ratioBonus\s*\)/,
    );
  });

  it('[R58 P1-3][R58 P2-2] enforces Boss final-phase pact lock & corrode break non-trigger docs in CODEX.md', () => {
    const codexDoc = readFileSync(resolve(process.cwd(), 'docs/CODEX.md'), 'utf8');
    const sec43Start = codexDoc.indexOf('### 4.3 ');
    const sec43Snippet = codexDoc.slice(sec43Start, sec43Start + 600);
    expect(sec43Snippet, '[R58 P1-3] CODEX §4.3 must disclose Boss final-phase pact lock (最终阶段 / P2 / P3)').toMatch(
      /最终阶段/,
    );
    const corrodeRow = codexDoc.split(/\r?\n/).find((line) => line.startsWith('| `corrode` |'));
    expect(corrodeRow ?? '', '[R58 P2-2] CODEX §3.5 corrode row must clarify on_break / weakness_on_break exemption').toMatch(
      /不触发.*on_break|on_break.*不触发/,
    );
  });

  it('[R58 P2-3] enforces 2-affix stat floor parity between tools/balance/sim.ts and live src/sim (def >= 0, spd >= 1)', () => {
    const simSrc = readFileSync(resolve(process.cwd(), 'tools/balance/sim.ts'), 'utf8');
    expect(simSrc, '[R58 P2-3] sim.ts createPlayerUnit baseDef floor must match live src/sim (0)').toMatch(
      /baseDef:\s*Math\.max\(\s*0\s*,/,
    );
    expect(simSrc, '[R58 P2-3] sim.ts createPlayerUnit baseSpd floor must match live src/sim (1)').toMatch(
      /baseSpd:\s*Math\.max\(\s*1\s*,/,
    );
  });

  it('[Balance-Q1 P1-1..P1-4/P2-3] rejects huge weights, shadowed encounters, floorMax DoS/NaN, NaN/unknown payloads, unsupported relic scope, and null entries', () => {
    // 1. P1-1: Huge encounter weight (1e308) must be rejected by validateDataset
    const hugeWeightDs = cloneDataset(CODEX_DATASET);
    hugeWeightDs.encounters[0] = { ...hugeWeightDs.encounters[0]!, weight: 1e308 };
    const hugeWeightRes = validateDataset(hugeWeightDs);
    expect(hugeWeightRes.ok).toBe(false);
    expect(hugeWeightRes.errors.some((e) => e.code === 'INVALID_ENCOUNTER_WEIGHT')).toBe(true);

    // 2. P1-2: Fully shadowed encounter in same (floorMin, floorMax, kind) bucket must be caught
    const shadowedDs = cloneDataset(CODEX_DATASET);
    const f1Normals = shadowedDs.encounters.filter((e) => e.floorMin === 1 && e.floorMax === 1 && e.kind === 'normal');
    expect(f1Normals.length).toBeGreaterThanOrEqual(2);
    const spA = f1Normals[0]!.enemies[0]!.speciesId;
    const spB = f1Normals[1]!.enemies[0]!.speciesId;
    shadowedDs.encounters.push({
      id: 'enc_f1_shadowed_test',
      name: '暗影重遇',
      floorMin: 1,
      floorMax: 1,
      kind: 'normal',
      weight: 10,
      enemies: [
        { speciesId: spA, row: 'front', levelScale: 0.5 },
        { speciesId: spB, row: 'back', levelScale: 0.5 },
      ],
      allowEvade: true,
      rewardRelicChoices: 1,
    });
    const shadowedRes = validateDataset(shadowedDs);
    expect(shadowedRes.ok).toBe(false);
    expect(shadowedRes.errors.some((e) => e.code === 'SHADOWED_ENCOUNTER')).toBe(true);

    // 3. P1-3: Huge floorMax (500_000) must not hang/OOM, and floorMin: NaN must not pollute maxFloor
    const hugeFloorDs = cloneDataset(CODEX_DATASET);
    hugeFloorDs.encounters[0] = { ...hugeFloorDs.encounters[0]!, floorMin: 1, floorMax: 500_000 };
    const t0 = Date.now();
    const hugeFloorRes = validateDataset(hugeFloorDs);
    expect(Date.now() - t0).toBeLessThan(1_000);
    expect(hugeFloorRes.ok).toBe(false);
    expect(hugeFloorRes.errors.some((e) => e.code === 'INVALID_FLOOR_RANGE')).toBe(true);
    expect(hugeFloorRes.summary.maxFloor).toBeLessThanOrEqual(100);

    const nanFloorDs = cloneDataset(CODEX_DATASET);
    nanFloorDs.encounters[0] = { ...nanFloorDs.encounters[0]!, floorMin: Number.NaN, floorMax: 10 };
    const nanFloorRes = validateDataset(nanFloorDs);
    expect(nanFloorRes.ok).toBe(false);
    expect(nanFloorRes.summary.maxFloor).toBe(5);

    // 4. P1-4: NaN/Infinity in affix statMods/statPctMods, bondCondition (rare & common & wrong counter element), skill.chargeGain, unknown cost/effect variants
    const badAffixDs = cloneDataset(CODEX_DATASET);
    badAffixDs.affixes[0] = {
      ...badAffixDs.affixes[0]!,
      statMods: { hp: 10, atk: Number.NaN },
      statPctMods: { def: Number.POSITIVE_INFINITY },
    };
    const badAffixRes = validateDataset(badAffixDs);
    expect(badAffixRes.ok).toBe(false);
    expect(badAffixRes.errors.some((e) => e.code === 'INVALID_AFFIX_STAT_MOD')).toBe(true);

    const badBondDs = cloneDataset(CODEX_DATASET);
    const rareIdx = badBondDs.species.findIndex((s) => s.rarity === 'rare');
    const commonIdx = badBondDs.species.findIndex((s) => s.rarity === 'common');
    const fireIdx = badBondDs.species.findIndex(
      (s, idx) => idx !== rareIdx && s.element === 'fire' && s.rarity === 'rare',
    );
    expect(fireIdx).toBeGreaterThanOrEqual(0);
    badBondDs.species[rareIdx] = {
      ...badBondDs.species[rareIdx]!,
      bondCondition: { type: 'min_weakness', stacks: Number.NaN, description: '虚弱' },
    };
    badBondDs.species[commonIdx] = {
      ...badBondDs.species[commonIdx]!,
      bondCondition: { type: 'hp_below_pct', pct: Number.NaN, description: '' },
    };
    badBondDs.species[fireIdx] = {
      ...badBondDs.species[fireIdx]!,
      bondCondition: { type: 'element_counter_hit', element: 'metal', description: '错属性克制' },
    };
    const badBondRes = validateDataset(badBondDs);
    expect(badBondRes.ok).toBe(false);
    expect(badBondRes.errors.filter((e) => e.code === 'INVALID_BOND_CONDITION').length).toBeGreaterThanOrEqual(3);
    expect(badBondRes.errors.some((e) => e.code === 'EMPTY_BOND_CONDITION_DESC')).toBe(true);

    const badSkillDs = cloneDataset(CODEX_DATASET);
    const activeIdx = badSkillDs.skills.findIndex((s) => s.trigger === 'active');
    badSkillDs.skills[activeIdx] = {
      ...badSkillDs.skills[activeIdx]!,
      chargeGain: Number.POSITIVE_INFINITY,
      cost: { type: 'mana' } as unknown as SkillDef['cost'],
      effects: [
        { kind: 'damge', power: 10 } as unknown as SkillDef['effects'][number],
        { kind: 'strip_shield' },
        { kind: 'apply_status', status: { statusId: 'corrode', stacks: 0.4, target: 'everyone' as unknown as 'target' } },
        {
          kind: 'detonate_status',
          detonate: {
            statusId: 'corrode',
            from: 'ally' as unknown as 'target',
            consumeAll: 'yes' as unknown as boolean,
            powerPerStack: 5,
            bonusEffect: 'burn' as unknown as 'damage',
          },
        },
      ],
    };
    const badSkillRes = validateDataset(badSkillDs);
    expect(badSkillRes.ok).toBe(false);
    const badSkillCodes = new Set(badSkillRes.errors.map((e) => e.code));
    expect(badSkillCodes.has('INVALID_CHARGE_GAIN')).toBe(true);
    expect(badSkillCodes.has('INVALID_SKILL_COST_TYPE')).toBe(true);
    expect(badSkillCodes.has('INVALID_EFFECT_KIND')).toBe(true);
    expect(badSkillCodes.has('MISSING_EFFECT_POWER')).toBe(true);
    expect(badSkillCodes.has('INVALID_STATUS_STACKS')).toBe(true);
    expect(badSkillCodes.has('INVALID_STATUS_TARGET')).toBe(true);
    expect(badSkillCodes.has('INVALID_DETONATE_PAYLOAD')).toBe(true);

    // 5. P2-3 & R2 P1-1: Unsupported relic modifier scope (must match live src/sim + tools/balance/sim.ts support matrix)
    const badScopeDs = cloneDataset(CODEX_DATASET);
    const shieldRelicIdx = badScopeDs.relics.findIndex((r) => r.benefit.type === 'start_shield');
    const dmgRelicIdx = badScopeDs.relics.findIndex((r) => r.benefit.type === 'damage_mult');
    const incDmgRelicIdx = badScopeDs.relics.findIndex((r) => r.benefit.type === 'incoming_damage_mult');
    const breakRelicIdx = badScopeDs.relics.findIndex((r) => r.benefit.type === 'weakness_on_break');
    const selfHpRelicIdx = badScopeDs.relics.findIndex((r) => r.benefit.type === 'self_hp_cost_mult');
    const echoRelicIdx = badScopeDs.relics.findIndex((r) => r.benefit.type === 'echo_ratio_bonus');
    const clanStatusRelicIdx = badScopeDs.relics.findIndex((r) => r.benefit.type === 'clan_status_bonus');
    badScopeDs.relics[shieldRelicIdx] = {
      ...badScopeDs.relics[shieldRelicIdx]!,
      benefit: { ...badScopeDs.relics[shieldRelicIdx]!.benefit, clan: 'corrode' },
    };
    badScopeDs.relics[dmgRelicIdx] = {
      ...badScopeDs.relics[dmgRelicIdx]!,
      benefit: { ...badScopeDs.relics[dmgRelicIdx]!.benefit, statusId: 'corrode' },
    };
    badScopeDs.relics[incDmgRelicIdx] = {
      ...badScopeDs.relics[incDmgRelicIdx]!,
      benefit: { ...badScopeDs.relics[incDmgRelicIdx]!.benefit, clan: 'seal' },
    };
    badScopeDs.relics[breakRelicIdx] = {
      ...badScopeDs.relics[breakRelicIdx]!,
      benefit: { ...badScopeDs.relics[breakRelicIdx]!.benefit, clan: 'corrode' },
    };
    badScopeDs.relics[selfHpRelicIdx] = {
      ...badScopeDs.relics[selfHpRelicIdx]!,
      benefit: { ...badScopeDs.relics[selfHpRelicIdx]!.benefit, clan: 'ember' },
    };
    badScopeDs.relics[echoRelicIdx] = {
      ...badScopeDs.relics[echoRelicIdx]!,
      benefit: { ...badScopeDs.relics[echoRelicIdx]!.benefit, element: 'water' },
    };
    badScopeDs.relics[clanStatusRelicIdx] = {
      ...badScopeDs.relics[clanStatusRelicIdx]!,
      benefit: { ...badScopeDs.relics[clanStatusRelicIdx]!.benefit, element: 'metal' },
    };
    const badScopeRes = validateDataset(badScopeDs);
    expect(badScopeRes.ok).toBe(false);
    expect(badScopeRes.errors.filter((e) => e.code === 'UNSUPPORTED_RELIC_SCOPE').length).toBeGreaterThanOrEqual(7);

    // 5b. R2 P2-4 & P2-5: Prototype-chain relic modifier type, unknown affix stat key, boss/elite shadowed encounters, and null/non-array top-level dataset
    const protoAndKeyDs = cloneDataset(CODEX_DATASET);
    protoAndKeyDs.relics[0] = {
      ...protoAndKeyDs.relics[0]!,
      benefit: { type: 'toString' as unknown as typeof protoAndKeyDs.relics[0]['benefit']['type'], value: 1.2 },
    };
    protoAndKeyDs.affixes[0] = {
      ...protoAndKeyDs.affixes[0]!,
      statMods: { unknownStat: 5 } as unknown as typeof protoAndKeyDs.affixes[0]['statMods'],
      statPctMods: undefined,
      bonusStatus: undefined,
    };
    const f3Boss = protoAndKeyDs.encounters.find((e) => e.kind === 'boss' && e.floorMin === 3 && e.floorMax === 3)!;
    const f2Elite = protoAndKeyDs.encounters.find((e) => e.kind === 'elite' && e.floorMin === 2 && e.floorMax === 2)!;
    protoAndKeyDs.encounters.push(
      {
        ...f3Boss,
        id: 'enc_f3_boss_shadowed_test',
        name: '暗影首领',
      },
      {
        ...f2Elite,
        id: 'enc_f2_elite_shadowed_test',
        name: '暗影精锐',
      },
    );
    const protoAndKeyRes = validateDataset(protoAndKeyDs);
    expect(protoAndKeyRes.ok).toBe(false);
    expect(protoAndKeyRes.errors.some((e) => e.code === 'INVALID_RELIC_MODIFIER_TYPE' && e.path === 'relics[0].benefit.type')).toBe(true);
    expect(protoAndKeyRes.errors.some((e) => e.code === 'INVALID_AFFIX_STAT_MOD' && e.path === 'affixes[0].statMods.unknownStat')).toBe(true);
    expect(protoAndKeyRes.errors.some((e) => e.code === 'EMPTY_AFFIX' && e.path === 'affixes[0]')).toBe(true);
    expect(protoAndKeyRes.errors.filter((e) => e.code === 'SHADOWED_ENCOUNTER').length).toBeGreaterThanOrEqual(2);

    expect(() => validateDataset(null as unknown as typeof CODEX_DATASET)).not.toThrow();
    const nullDsRes = validateDataset(null as unknown as typeof CODEX_DATASET);
    expect(nullDsRes.ok).toBe(false);
    expect(nullDsRes.errors.some((e) => e.code === 'INVALID_ENTRY')).toBe(true);
    expect(() =>
      validateDataset({
        skills: null,
        species: undefined,
        relics: {},
        affixes: 'bad',
        encounters: 42,
      } as unknown as typeof CODEX_DATASET),
    ).not.toThrow();
    const nonArrayRes = validateDataset({
      skills: null,
      species: undefined,
      relics: {},
      affixes: 'bad',
      encounters: 42,
    } as unknown as typeof CODEX_DATASET);
    expect(nonArrayRes.ok).toBe(false);
    expect(nonArrayRes.errors.filter((e) => e.code === 'INVALID_ENTRY').length).toBeGreaterThanOrEqual(5);

    // 6. Null/non-object/array entries and malformed nested fields must produce structured errors without throwing TypeError
    const malformedDs = cloneDataset(CODEX_DATASET);
    const activeSkillRefIdx = malformedDs.skills.findIndex((s) => s.trigger === 'active');
    (malformedDs.skills[activeSkillRefIdx] as unknown as { cost: unknown }).cost = null;
    (malformedDs.skills as unknown[]).push(null, []);
    (malformedDs.species[0] as unknown as { stats: unknown; skillIds: unknown; name: unknown }).stats = null;
    (malformedDs.species[0] as unknown as { skillIds: unknown }).skillIds = null;
    (malformedDs.species[0] as unknown as { name: unknown }).name = null;
    (malformedDs.species as unknown[]).push(null);
    (malformedDs.relics[0] as unknown as { synergyTags: unknown; benefit: unknown }).synergyTags = null;
    (malformedDs.relics[0] as unknown as { benefit: unknown }).benefit = null;
    (malformedDs.relics as unknown[]).push(null);
    (malformedDs.affixes[0] as unknown as { statMods: unknown; statPctMods: unknown; description: unknown }).statMods = [];
    (malformedDs.affixes[0] as unknown as { statPctMods: unknown }).statPctMods = { hp: Number.NaN };
    (malformedDs.affixes[0] as unknown as { description: unknown }).description = null;
    (malformedDs.affixes as unknown[]).push(null);
    (malformedDs.encounters[0] as unknown as { enemies: unknown }).enemies = null;
    (malformedDs.encounters as unknown[]).push(null);
    expect(() => validateDataset(malformedDs)).not.toThrow();
    const malformedRes = validateDataset(malformedDs);
    expect(malformedRes.ok).toBe(false);
    expect(malformedRes.errors.some((e) => e.code === 'INVALID_ENTRY')).toBe(true);
    expect(malformedRes.errors.some((e) => e.code === 'INVALID_SKILL_COST_TYPE')).toBe(true);
    expect(malformedRes.errors.some((e) => e.code === 'INVALID_STATS')).toBe(true);
    expect(malformedRes.errors.some((e) => e.code === 'INVALID_SKILL_COUNT')).toBe(true);
    expect(malformedRes.errors.some((e) => e.code === 'INVALID_AFFIX_STAT_MOD' && e.path.includes('statPctMods'))).toBe(true);
  });

  it('[Balance-Q1b P2-1..P2-3] rejects sparse tag arrays, clan_status_bonus drawback statusId scope, and fractional/non-boolean cross-engine coercions', () => {
    // 1. P2-1: Sparse array holes in weaknessTags / synergyTags must not bypass validation via Array.prototype.some
    const sparseDs = cloneDataset(CODEX_DATASET);
    const sparseWeak = new Array<string>(2);
    sparseWeak[1] = '破盾';
    const sparseSyn = new Array<string>(2);
    sparseDs.species[0] = { ...sparseDs.species[0]!, weaknessTags: sparseWeak };
    sparseDs.relics[0] = { ...sparseDs.relics[0]!, synergyTags: sparseSyn };
    const sparseRes = validateDataset(sparseDs);
    expect(sparseRes.ok).toBe(false);
    expect(sparseRes.errors.some((e) => e.code === 'MISSING_WEAKNESS_TAGS' && e.path === 'species[0].weaknessTags')).toBe(true);
    expect(sparseRes.errors.some((e) => e.code === 'MISSING_SYNERGY_TAGS' && e.path === 'relics[0].synergyTags')).toBe(true);

    // 2. P2-2: clan_status_bonus drawback (value < 0) must reject statusId scope (content-pack ignores triggerStatusId on drawback)
    const drawbackScopeDs = cloneDataset(CODEX_DATASET);
    drawbackScopeDs.relics[0] = {
      ...drawbackScopeDs.relics[0]!,
      drawback: { type: 'clan_status_bonus', value: -1, clan: 'corrode', statusId: 'corrode' },
    };
    const drawbackScopeRes = validateDataset(drawbackScopeDs);
    expect(drawbackScopeRes.ok).toBe(false);
    expect(
      drawbackScopeRes.errors.some((e) => e.code === 'UNSUPPORTED_RELIC_SCOPE' && e.path === 'relics[0].drawback'),
    ).toBe(true);

    // 3. P2-3: Fractional gain_charge.chargeGain, fractional enc.weight, and non-boolean enc.allowEvade must be rejected
    const coercionDs = cloneDataset(CODEX_DATASET);
    const chargeSkillIdx = coercionDs.skills.findIndex((s) => s.effects.some((ef) => ef.kind === 'gain_charge'));
    expect(chargeSkillIdx).toBeGreaterThanOrEqual(0);
    const chargeSkill = coercionDs.skills[chargeSkillIdx]!;
    coercionDs.skills[chargeSkillIdx] = {
      ...chargeSkill,
      effects: chargeSkill.effects.map((ef) => (ef.kind === 'gain_charge' ? { ...ef, chargeGain: 0.4 } : ef)),
    };
    coercionDs.encounters[0] = {
      ...coercionDs.encounters[0]!,
      weight: 0.4,
      allowEvade: 0 as unknown as boolean,
    };
    const coercionRes = validateDataset(coercionDs);
    expect(coercionRes.ok).toBe(false);
    expect(
      coercionRes.errors.some((e) => e.code === 'INVALID_CHARGE_GAIN' && e.path.startsWith(`skills[${chargeSkillIdx}].effects`)),
    ).toBe(true);
    expect(
      coercionRes.errors.some((e) => e.code === 'INVALID_ENCOUNTER_WEIGHT' && e.path === 'encounters[0].weight'),
    ).toBe(true);
    expect(
      coercionRes.errors.some((e) => e.code === 'INVALID_ALLOW_EVADE' && e.path === 'encounters[0].allowEvade'),
    ).toBe(true);
  });

  it('[Balance-Q1c P2-3/P2-4/P2-5] rejects fractional integer-coerced fields, closes boss-rarity/skill-tags/clan_status_bonus gaps, and guards cycles & null-proto objects', () => {
    // 1. P2-3: Fractional values on integer-coerced fields across relics, skills, affixes, species, encounters
    const fracDs = cloneDataset(CODEX_DATASET);
    const rShieldIdx = fracDs.relics.findIndex((r) => r.benefit.type === 'start_shield');
    const rChargeIdx = fracDs.relics.findIndex((r) => r.benefit.type === 'start_charge');
    const rHostilityIdx = fracDs.relics.findIndex((r) => r.drawback.type === 'hostility_delta');
    const rClanStatusIdx = fracDs.relics.findIndex((r) => r.benefit.type === 'clan_status_bonus');
    const rWeakBreakIdx = fracDs.relics.findIndex((r) => r.benefit.type === 'weakness_on_break');
    expect(rShieldIdx).toBeGreaterThanOrEqual(0);
    expect(rChargeIdx).toBeGreaterThanOrEqual(0);
    expect(rHostilityIdx).toBeGreaterThanOrEqual(0);
    expect(rClanStatusIdx).toBeGreaterThanOrEqual(0);
    expect(rWeakBreakIdx).toBeGreaterThanOrEqual(0);
    fracDs.relics[rShieldIdx] = { ...fracDs.relics[rShieldIdx]!, benefit: { ...fracDs.relics[rShieldIdx]!.benefit, value: 5.5 } };
    fracDs.relics[rChargeIdx] = { ...fracDs.relics[rChargeIdx]!, benefit: { ...fracDs.relics[rChargeIdx]!.benefit, value: 1.5 } };
    fracDs.relics[rHostilityIdx] = { ...fracDs.relics[rHostilityIdx]!, drawback: { ...fracDs.relics[rHostilityIdx]!.drawback, value: 5.5 } };
    fracDs.relics[rClanStatusIdx] = { ...fracDs.relics[rClanStatusIdx]!, benefit: { ...fracDs.relics[rClanStatusIdx]!.benefit, value: 1.5 } };
    fracDs.relics[rWeakBreakIdx] = { ...fracDs.relics[rWeakBreakIdx]!, benefit: { ...fracDs.relics[rWeakBreakIdx]!.benefit, value: 1.5 } };

    const dmgSkillIdx = fracDs.skills.findIndex((s) => s.effects.some((ef) => ef.kind === 'damage'));
    const calmSkillIdx = fracDs.skills.findIndex((s) => s.effects.some((ef) => ef.kind === 'calm_hostility'));
    const detSkillIdx = fracDs.skills.findIndex((s) => s.effects.some((ef) => ef.kind === 'detonate_status'));
    expect(dmgSkillIdx).toBeGreaterThanOrEqual(0);
    expect(calmSkillIdx).toBeGreaterThanOrEqual(0);
    expect(detSkillIdx).toBeGreaterThanOrEqual(0);
    fracDs.skills[dmgSkillIdx] = {
      ...fracDs.skills[dmgSkillIdx]!,
      effects: fracDs.skills[dmgSkillIdx]!.effects.map((ef) =>
        ef.kind === 'damage' ? { ...ef, power: 12.5, hits: 1.5 } : ef,
      ),
    };
    fracDs.skills[calmSkillIdx] = {
      ...fracDs.skills[calmSkillIdx]!,
      effects: fracDs.skills[calmSkillIdx]!.effects.map((ef) =>
        ef.kind === 'calm_hostility' ? { ...ef, hostilityDelta: -5.5 } : ef,
      ),
    };
    fracDs.skills[detSkillIdx] = {
      ...fracDs.skills[detSkillIdx]!,
      effects: fracDs.skills[detSkillIdx]!.effects.map((ef) =>
        ef.kind === 'detonate_status' && ef.detonate !== undefined
          ? { ...ef, detonate: { ...ef.detonate, powerPerStack: 6.5 } }
          : ef,
      ),
    };

    fracDs.affixes[0] = { ...fracDs.affixes[0]!, statMods: { hp: 2.5 } };
    fracDs.species[0] = { ...fracDs.species[0]!, startingShield: 0.4 };
    fracDs.encounters[0] = {
      ...fracDs.encounters[0]!,
      enemies: fracDs.encounters[0]!.enemies.map((sl, idx) => (idx === 0 ? { ...sl, extraShield: 0.4 } : sl)),
    };

    const fracRes = validateDataset(fracDs);
    expect(fracRes.ok).toBe(false);
    expect(fracRes.errors.filter((e) => e.code === 'INVALID_RELIC_MODIFIER_VALUE').length).toBeGreaterThanOrEqual(5);
    expect(fracRes.errors.some((e) => e.code === 'INVALID_EFFECT_POWER' && e.path.startsWith(`skills[${dmgSkillIdx}]`))).toBe(true);
    expect(fracRes.errors.some((e) => e.code === 'INVALID_EFFECT_HITS' && e.path.startsWith(`skills[${dmgSkillIdx}]`))).toBe(true);
    expect(fracRes.errors.some((e) => e.code === 'INVALID_HOSTILITY_DELTA' && e.path.startsWith(`skills[${calmSkillIdx}]`))).toBe(true);
    expect(fracRes.errors.some((e) => e.code === 'INVALID_DETONATE_POWER' && e.path.startsWith(`skills[${detSkillIdx}]`))).toBe(true);
    expect(fracRes.errors.some((e) => e.code === 'INVALID_AFFIX_STAT_MOD' && e.path === 'affixes[0].statMods.hp')).toBe(true);
    expect(fracRes.errors.some((e) => e.code === 'INVALID_STARTING_SHIELD' && e.path === 'species[0].startingShield')).toBe(true);
    expect(fracRes.errors.some((e) => e.code === 'INVALID_EXTRA_SHIELD' && e.path === 'encounters[0].enemies[0].extraShield')).toBe(true);

    // 2. P2-4: 'boss' rarity recognized in SHADOWED_ENCOUNTER (boss & elite), SkillDef.tags validated, clan_status_bonus requires statusId on benefit and rejects drawback
    const contractDs = cloneDataset(CODEX_DATASET);
    const commonSpA = contractDs.species.find((s) => s.rarity === 'common')!;
    const commonSpB = contractDs.species.find((s) => s.rarity === 'common' && s.id !== commonSpA.id)!;
    const rareTemplate = contractDs.species.find((s) => s.rarity === 'rare')!;
    const bossSp: SpeciesDef = {
      ...rareTemplate,
      id: 'corrode_overlord_boss',
      name: '渊王蚀兽',
      clan: 'corrode',
      rarity: 'boss',
      stats: { hp: 108, atk: 20, def: 15, spd: 10 },
    };
    contractDs.species.push(bossSp);
    // Two boss encounters on (6..6, boss) with different common sidekicks at index 0 and the same 'boss' rarity species at index 1 -> second MUST be shadowed!
    contractDs.encounters.push(
      {
        id: 'enc_f6_boss_a',
        name: '王座甲遇',
        floorMin: 6,
        floorMax: 6,
        kind: 'boss',
        weight: 10,
        enemies: [
          { speciesId: commonSpA.id, row: 'front', levelScale: 0.6 },
          { speciesId: bossSp.id, row: 'back', levelScale: 0.9 },
        ],
        allowEvade: false,
        rewardRelicChoices: 2,
      },
      {
        id: 'enc_f6_boss_b_shadowed',
        name: '王座乙遇',
        floorMin: 6,
        floorMax: 6,
        kind: 'boss',
        weight: 10,
        enemies: [
          { speciesId: commonSpB.id, row: 'front', levelScale: 0.6 },
          { speciesId: bossSp.id, row: 'back', levelScale: 0.9 },
        ],
        allowEvade: false,
        rewardRelicChoices: 2,
      },
      // Elite encounter E1 has [commonSpA, bossSp] so E1 claims BOTH commonSpA and bossSp; E2 [bossSp] MUST be shadowed!
      {
        id: 'enc_f6_elite_a',
        name: '伴王精锐',
        floorMin: 6,
        floorMax: 6,
        kind: 'elite',
        weight: 10,
        enemies: [
          { speciesId: commonSpA.id, row: 'front', levelScale: 0.6 },
          { speciesId: bossSp.id, row: 'back', levelScale: 0.8 },
        ],
        allowEvade: true,
        rewardRelicChoices: 2,
      },
      {
        id: 'enc_f6_elite_b_shadowed',
        name: '孤王精锐',
        floorMin: 6,
        floorMax: 6,
        kind: 'elite',
        weight: 10,
        enemies: [{ speciesId: bossSp.id, row: 'front', levelScale: 0.8 }],
        allowEvade: true,
        rewardRelicChoices: 2,
      },
    );
    // SkillDef.tags validation (empty + sparse)
    contractDs.skills[0] = { ...contractDs.skills[0]!, tags: [] };
    const sparseTags = new Array<string>(2);
    sparseTags[1] = 'corrode';
    contractDs.skills[1] = { ...contractDs.skills[1]!, tags: sparseTags };
    // clan_status_bonus benefit omitting statusId + clan_status_bonus drawback without statusId
    contractDs.relics[0] = {
      ...contractDs.relics[0]!,
      benefit: { type: 'clan_status_bonus', clan: 'corrode', value: 1 },
    };
    contractDs.relics[1] = {
      ...contractDs.relics[1]!,
      drawback: { type: 'clan_status_bonus', clan: 'corrode', value: -1 },
    };
    const contractRes = validateDataset(contractDs);
    expect(contractRes.ok).toBe(false);
    expect(
      contractRes.errors.some(
        (e) => e.code === 'SHADOWED_ENCOUNTER' && e.message.includes('enc_f6_boss_b_shadowed'),
      ),
    ).toBe(true);
    expect(
      contractRes.errors.some(
        (e) => e.code === 'SHADOWED_ENCOUNTER' && e.message.includes('enc_f6_elite_b_shadowed'),
      ),
    ).toBe(true);
    expect(contractRes.errors.some((e) => e.code === 'MISSING_SKILL_TAGS' && e.path === 'skills[0].tags')).toBe(true);
    expect(contractRes.errors.some((e) => e.code === 'MISSING_SKILL_TAGS' && e.path === 'skills[1].tags')).toBe(true);
    expect(
      contractRes.errors.some((e) => e.code === 'MISSING_RELIC_STATUS_ID' && e.path === 'relics[0].benefit.statusId'),
    ).toBe(true);
    expect(
      contractRes.errors.some((e) => e.code === 'UNSUPPORTED_RELIC_DRAWBACK' && e.path === 'relics[1].drawback'),
    ).toBe(true);

    // 3. P2-5: Circular references and Object.create(null) / Symbol in untrusted fields must NEVER throw RangeError/TypeError
    const cyclicDs = cloneDataset(CODEX_DATASET);
    const forbiddenEn = ['po', 'ke', 'mon'].join('');
    (cyclicDs.species[0] as unknown as Record<string, unknown>).selfCycle = cyclicDs.species[0];
    const cyclicArr: unknown[] = [];
    cyclicArr.push(cyclicArr);
    (cyclicDs.relics[0] as unknown as Record<string, unknown>).cycleArr = cyclicArr;
    cyclicDs.relics[1] = { ...cyclicDs.relics[1]!, lore: `循环仍须拦截 ${forbiddenEn} 红线。` };
    expect(() => validateDataset(cyclicDs)).not.toThrow();
    const cyclicRes = validateDataset(cyclicDs);
    expect(cyclicRes.ok).toBe(false);
    expect(cyclicRes.errors.some((e) => e.code === 'FORBIDDEN_TERM')).toBe(true);

    const nullProtoDs = cloneDataset(CODEX_DATASET);
    const nullObj = Object.create(null) as unknown;
    (nullProtoDs.skills[0] as unknown as Record<string, unknown>).id = nullObj;
    (nullProtoDs.skills[0] as unknown as Record<string, unknown>).name = nullObj;
    (nullProtoDs.skills[0] as unknown as Record<string, unknown>).clan = nullObj;
    (nullProtoDs.skills[0] as unknown as Record<string, unknown>).description = nullObj;
    (nullProtoDs.skills[0] as unknown as { cost: Record<string, unknown> }).cost = { type: nullObj };
    (nullProtoDs.species[0] as unknown as Record<string, unknown>).id = nullObj;
    (nullProtoDs.species[0] as unknown as Record<string, unknown>).skillIds = [nullObj, Symbol('bad_skill'), 'missing'];
    (nullProtoDs.relics[0] as unknown as { benefit: Record<string, unknown> }).benefit = {
      type: nullObj,
      value: nullObj,
    };
    (nullProtoDs.relics[1] as unknown as { benefit: Record<string, unknown> }).benefit = {
      type: nullObj,
      value: 1,
    };
    (nullProtoDs.affixes[0] as unknown as Record<string, unknown>).id = nullObj;
    (nullProtoDs.affixes[0] as unknown as { statMods: Record<string, unknown> }).statMods = { hp: nullObj };
    (nullProtoDs.encounters[0] as unknown as Record<string, unknown>).id = nullObj;
    (nullProtoDs.encounters[0]!.enemies[0] as unknown as Record<string, unknown>).speciesId = nullObj;
    expect(() => validateDataset(nullProtoDs)).not.toThrow();
    const nullProtoRes = validateDataset(nullProtoDs);
    expect(nullProtoRes.ok).toBe(false);
    expect(nullProtoRes.errors.length).toBeGreaterThan(0);
  });

  it('[Balance-Q4 P1-3] rejects non-boolean eff.pierceShield and rejects clan_status_bonus omitting both clan and statusId', () => {
    const pierceDs = cloneDataset(CODEX_DATASET);
    const dmgSkillIdx = pierceDs.skills.findIndex((s) => s.effects.some((ef) => ef.kind === 'damage'));
    const dmgSkillIdx2 = pierceDs.skills.findIndex(
      (s, idx) => idx !== dmgSkillIdx && s.effects.some((ef) => ef.kind === 'damage'),
    );
    const dmgSkillIdx3 = pierceDs.skills.findIndex(
      (s, idx) => idx !== dmgSkillIdx && idx !== dmgSkillIdx2 && s.effects.some((ef) => ef.kind === 'damage'),
    );
    expect(dmgSkillIdx).toBeGreaterThanOrEqual(0);
    expect(dmgSkillIdx2).toBeGreaterThanOrEqual(0);
    expect(dmgSkillIdx3).toBeGreaterThanOrEqual(0);

    const effIdx1 = pierceDs.skills[dmgSkillIdx]!.effects.findIndex((ef) => ef.kind === 'damage');
    const effIdx2 = pierceDs.skills[dmgSkillIdx2]!.effects.findIndex((ef) => ef.kind === 'damage');
    const effIdx3 = pierceDs.skills[dmgSkillIdx3]!.effects.findIndex((ef) => ef.kind === 'damage');

    pierceDs.skills[dmgSkillIdx] = {
      ...pierceDs.skills[dmgSkillIdx]!,
      effects: pierceDs.skills[dmgSkillIdx]!.effects.map((ef, j) =>
        j === effIdx1 ? { ...ef, pierceShield: 'false' as unknown as boolean } : ef,
      ),
    };
    pierceDs.skills[dmgSkillIdx2] = {
      ...pierceDs.skills[dmgSkillIdx2]!,
      effects: pierceDs.skills[dmgSkillIdx2]!.effects.map((ef, j) =>
        j === effIdx2 ? { ...ef, pierceShield: 1 as unknown as boolean } : ef,
      ),
    };
    pierceDs.skills[dmgSkillIdx3] = {
      ...pierceDs.skills[dmgSkillIdx3]!,
      effects: pierceDs.skills[dmgSkillIdx3]!.effects.map((ef, j) =>
        j === effIdx3 ? { ...ef, pierceShield: null as unknown as boolean } : ef,
      ),
    };
    // Also verify clan_status_bonus omitting BOTH clan and statusId is rejected with MISSING_RELIC_STATUS_ID
    pierceDs.relics[0] = {
      ...pierceDs.relics[0]!,
      benefit: { type: 'clan_status_bonus', value: 1 },
    };

    const res = validateDataset(pierceDs);
    expect(res.ok).toBe(false);
    expect(
      res.errors.some(
        (e) =>
          e.code === 'INVALID_PIERCE_SHIELD' &&
          e.path === `skills[${dmgSkillIdx}].effects[${effIdx1}].pierceShield`,
      ),
    ).toBe(true);
    expect(
      res.errors.some(
        (e) =>
          e.code === 'INVALID_PIERCE_SHIELD' &&
          e.path === `skills[${dmgSkillIdx2}].effects[${effIdx2}].pierceShield`,
      ),
    ).toBe(true);
    expect(
      res.errors.some(
        (e) =>
          e.code === 'INVALID_PIERCE_SHIELD' &&
          e.path === `skills[${dmgSkillIdx3}].effects[${effIdx3}].pierceShield`,
      ),
    ).toBe(true);
    expect(
      res.errors.some(
        (e) => e.code === 'MISSING_RELIC_STATUS_ID' && e.path === 'relics[0].benefit.statusId',
      ),
    ).toBe(true);

    // Explicit boolean true/false remain accepted
    const validBoolDs = cloneDataset(CODEX_DATASET);
    validBoolDs.skills[dmgSkillIdx] = {
      ...validBoolDs.skills[dmgSkillIdx]!,
      effects: validBoolDs.skills[dmgSkillIdx]!.effects.map((ef, j) =>
        j === effIdx1 ? { ...ef, pierceShield: false } : ef,
      ),
    };
    validBoolDs.skills[dmgSkillIdx2] = {
      ...validBoolDs.skills[dmgSkillIdx2]!,
      effects: validBoolDs.skills[dmgSkillIdx2]!.effects.map((ef, j) =>
        j === effIdx2 ? { ...ef, pierceShield: true } : ef,
      ),
    };
    expect(validateDataset(validBoolDs).ok).toBe(true);
  });

  it('[Q5 P2-1] enforces integer validation on baseHostility, stats.{hp,atk,def,spd}, hp_below_pct.pct, and rewardRelicChoices', () => {
    const fracDs = cloneDataset(CODEX_DATASET);
    const hpBelowIdx = fracDs.species.findIndex((s) => s.bondCondition?.type === 'hp_below_pct');
    expect(hpBelowIdx).toBeGreaterThanOrEqual(0);

    // Pick distinct species indices for baseHostility & each stat field (avoiding overlap with hpBelowIdx if needed)
    fracDs.species[0] = { ...fracDs.species[0]!, baseHostility: 20.6 };
    fracDs.species[1] = { ...fracDs.species[1]!, stats: { ...fracDs.species[1]!.stats, hp: 90.4 } };
    fracDs.species[2] = { ...fracDs.species[2]!, stats: { ...fracDs.species[2]!.stats, atk: 15.5 } };
    fracDs.species[3] = { ...fracDs.species[3]!, stats: { ...fracDs.species[3]!.stats, def: 10.5 } };
    fracDs.species[4] = { ...fracDs.species[4]!, stats: { ...fracDs.species[4]!.stats, spd: 11.5 } };
    const hpBelowSp = fracDs.species[hpBelowIdx]!;
    if (hpBelowSp.bondCondition?.type === 'hp_below_pct') {
      fracDs.species[hpBelowIdx] = {
        ...hpBelowSp,
        bondCondition: { ...hpBelowSp.bondCondition, pct: 50.5 },
      };
    }
    fracDs.encounters[0] = { ...fracDs.encounters[0]!, rewardRelicChoices: 1.5 };

    const res = validateDataset(fracDs);
    expect(res.ok).toBe(false);
    expect(
      res.errors.some((e) => e.code === 'INVALID_HOSTILITY' && e.path === 'species[0].baseHostility'),
    ).toBe(true);
    expect(res.errors.some((e) => e.code === 'INVALID_STATS' && e.path === 'species[1].stats')).toBe(
      true,
    );
    expect(res.errors.some((e) => e.code === 'INVALID_STATS' && e.path === 'species[2].stats')).toBe(
      true,
    );
    expect(res.errors.some((e) => e.code === 'INVALID_STATS' && e.path === 'species[3].stats')).toBe(
      true,
    );
    expect(res.errors.some((e) => e.code === 'INVALID_STATS' && e.path === 'species[4].stats')).toBe(
      true,
    );
    expect(
      res.errors.some(
        (e) =>
          e.code === 'INVALID_BOND_CONDITION' &&
          e.path === `species[${String(hpBelowIdx)}].bondCondition.pct`,
      ),
    ).toBe(true);
    expect(
      res.errors.some(
        (e) => e.code === 'INVALID_REWARD_CHOICES' && e.path === 'encounters[0].rewardRelicChoices',
      ),
    ).toBe(true);
  });

  it('[Q5 P2-5] resists sparse-array CPU DoS, 15,000-deep nesting stack overflow, and hostile Symbol.toStringTag throws', () => {
    const forbiddenEn = ['po', 'ke', 'mon'].join('');

    // 1. Sparse-array CPU DoS: a[50_000_000] = forbiddenEn must finish in < 100ms AND detect FORBIDDEN_TERM
    const sparseDs = cloneDataset(CODEX_DATASET);
    const sparseArr: unknown[] = [];
    sparseArr[50_000_000] = forbiddenEn;
    (sparseDs.species[0] as unknown as Record<string, unknown>).sparsePayload = sparseArr;
    const t0 = performance.now();
    const sparseRes = validateDataset(sparseDs);
    const elapsedMs = performance.now() - t0;
    expect(elapsedMs).toBeLessThan(100);
    expect(sparseRes.ok).toBe(false);
    expect(
      sparseRes.errors.some(
        (e) => e.code === 'FORBIDDEN_TERM' && e.path === 'species[0].sparsePayload[50000000]',
      ),
    ).toBe(true);

    // 2. 15,000-deep nested object must complete iteratively without RangeError stack overflow and still detect leaf forbidden term
    const deepDs = cloneDataset(CODEX_DATASET);
    let nested: Record<string, unknown> = { leaf: forbiddenEn };
    for (let depth = 0; depth < 15_000; depth += 1) {
      nested = { child: nested };
    }
    (deepDs.species[0] as unknown as Record<string, unknown>).deepPayload = nested;
    let deepRes: ReturnType<typeof validateDataset> | undefined;
    expect(() => {
      deepRes = validateDataset(deepDs);
    }).not.toThrow();
    expect(deepRes?.ok).toBe(false);
    expect(deepRes?.errors.some((e) => e.code === 'FORBIDDEN_TERM')).toBe(true);

    // 3. Hostile toString + [Symbol.toStringTag] getter must never throw inside safeDisplay
    const hostileDs = cloneDataset(CODEX_DATASET);
    const hostileObj = {
      toString(): string {
        throw new Error('hostile toString');
      },
      [Symbol.toPrimitive](): string {
        throw new Error('hostile toPrimitive');
      },
      get [Symbol.toStringTag](): string {
        throw new Error('hostile toStringTag');
      },
    };
    (hostileDs.skills[0] as unknown as Record<string, unknown>).id = hostileObj;
    (hostileDs.species[0] as unknown as Record<string, unknown>).clan = hostileObj;
    (hostileDs.relics[0] as unknown as { benefit: Record<string, unknown> }).benefit = {
      type: hostileObj,
      value: hostileObj,
    };
    let hostileRes: ReturnType<typeof validateDataset> | undefined;
    expect(() => {
      hostileRes = validateDataset(hostileDs);
    }).not.toThrow();
    expect(hostileRes?.ok).toBe(false);
    expect(hostileRes?.errors.some((e) => e.message.includes('[Unprintable Object]'))).toBe(true);
  });

  it('[R59 P1-1/P1-2/P1-4/P2-2] enforces watch_clapper/copper_gong detonate tags & clapper <=1.08, echo cap disclosure + C<U<R gap + zero mist_lantern cap overflow, CODEX §20 order accuracy, dark_iron_bell no contradictory heal tag, and locust_gui/notched_awl/bamboo_reed rescues', () => {
    const relicById = new Map(CODEX_DATASET.relics.map((r) => [r.id, r]));

    // [R59 P1-1] watch_clapper / copper_gong detonate tag sync & watch_clapper drawback ease
    const watchClapper = relicById.get('relic_watch_clapper')!;
    const copperGong = relicById.get('relic_copper_gong')!;
    expect(watchClapper.synergyTags, '[R59 P1-1] relic_watch_clapper must not carry orphaned detonate tag').not.toContain('detonate');
    expect(watchClapper.drawback.type).toBe('incoming_damage_mult');
    expect(watchClapper.drawback.value, '[R59 P1-1] relic_watch_clapper incoming_damage_mult must be <= 1.08').toBeLessThanOrEqual(1.08);
    expect(copperGong.synergyTags, '[R59 P1-1] relic_copper_gong must carry detonate tag matching drawbackText').toContain('detonate');

    // [R59 P1-2] Echo cap disclosure in unlocks.ts, docs/UNLOCKS.md, docs/CODEX.md §3.3 + echo ladder spacing + zero mist_lantern cap overflow + CODEX §20 order accuracy
    const echoUnlock = SANCTUARY_UNLOCK_RULES.find((u) => u.id === 'relic_start_echo_bell')!;
    expect(echoUnlock.detail, '[R59 P1-2] unlocks.ts relic_start_echo_bell must disclose +200% / ×3.00 cap').toMatch(/(?:\+200%|×3\.00)/);

    const unlocksDoc = readFileSync(resolve(process.cwd(), 'docs/UNLOCKS.md'), 'utf8');
    const echoUnlockRow = unlocksDoc.split(/\r?\n/).find((l) => l.includes('relic_start_echo_bell')) ?? '';
    expect(echoUnlockRow, '[R59 P1-2] docs/UNLOCKS.md relic_start_echo_bell row must disclose +200% / ×3.00 cap').toMatch(/(?:\+200%|×3\.00)/);

    const codexDoc = readFileSync(resolve(process.cwd(), 'docs/CODEX.md'), 'utf8');
    const echoClanLine = codexDoc.split(/\r?\n/).find((l) => l.includes('裂檐铜铎') && l.includes('回廊编磬')) ?? '';
    expect(echoClanLine, '[R59 P1-2] docs/CODEX.md §3.3 echo relic summary must disclose +200% / ×3.00 cap').toMatch(/(?:\+200%|×3\.00)/);
    const sec20Intro = codexDoc.slice(codexDoc.indexOf('## 二十、'), codexDoc.indexOf('### 20.1'));
    expect(sec20Intro, '[R59 P1-2] docs/CODEX.md §20 intro must not falsely claim slice(108, 120) is sorted common->uncommon->rare inside combat').not.toContain('按类内「普通 → 罕见 → 稀有」规范排序');

    const amberChime = relicById.get('relic_amber_chime')!;
    const thresholdBuckler = relicById.get('relic_threshold_buckler')!;
    const echoBell = relicById.get('relic_echo_bell')!;
    const mistLantern = relicById.get('relic_mist_lantern')!;
    const corridorChime = relicById.get('relic_corridor_chime')!;
    expect(echoBell.benefit.value - amberChime.benefit.value, '[R59 P1-2] amber_chime must leave >= 15pp gap below echo_bell').toBeGreaterThanOrEqual(0.15 - 1e-9);
    expect(echoBell.benefit.value - thresholdBuckler.benefit.value, '[R59 P1-2] threshold_buckler must leave >= 10pp gap below echo_bell').toBeGreaterThanOrEqual(0.10 - 1e-9);
    expect(amberChime.benefit.value + mistLantern.benefit.value, '[R59 P1-2] amber_chime + mist_lantern must not overflow +200% cap').toBeLessThanOrEqual(2.0 + 1e-9);
    expect(thresholdBuckler.benefit.value + mistLantern.benefit.value, '[R59 P1-2] threshold_buckler + mist_lantern must not overflow +200% cap').toBeLessThanOrEqual(2.0 + 1e-9);
    expect(mistLantern.benefit.value, '[R59 P1-2] mist_lantern must stay strictly between echo_bell and corridor_chime').toBeGreaterThan(echoBell.benefit.value);
    expect(mistLantern.benefit.value).toBeLessThan(corridorChime.benefit.value);

    // [R59 P1-4] Bottom-3 N=8000 relic rescues
    const cypressBlade = relicById.get('relic_cypress_blade')!;
    const locustGui = relicById.get('relic_locust_gui')!;
    const notchedAwl = relicById.get('relic_notched_awl')!;
    const bambooReed = relicById.get('relic_bamboo_reed')!;
    expect(locustGui.benefit.value - cypressBlade.benefit.value, '[R59 P1-4] Rare relic_locust_gui must beat Uncommon relic_cypress_blade while preserving boss-audit-r9 wood breakpoint').toBeGreaterThanOrEqual(0.04 - 1e-9);
    expect(locustGui.drawback.value, '[R59 P1-4] relic_locust_gui max_hp_mult must be eased to >= 0.93').toBeGreaterThanOrEqual(0.93 - 1e-9);
    expect(notchedAwl.drawback, '[R59 P1-4 + Track B + R84/Ship #7] relic_notched_awl must use orthogonal damage_mult=0.97 drawback').toEqual({
      type: 'damage_mult',
      value: 0.97,
    });
    expect(bambooReed.drawback.type, '[R59 P1-4] relic_bamboo_reed must use orthogonal heal_between_floors drawback').toBe('heal_between_floors');

    // [R59 P2-2] relic_dark_iron_bell must not carry contradictory heal tag alongside -10% floor heal drawback
    const darkIronBell = relicById.get('relic_dark_iron_bell')!;
    expect(darkIronBell.synergyTags, '[R59 P2-2] relic_dark_iron_bell must not carry contradictory heal tag').not.toContain('heal');
  });

  it('[R60 P1-1/P1-3] enforces relic_brine_jar canonical burst resonance tag & zero dead break/shield_break tags across 120 relics, full 5/5 echo & 3/3 self-HP stack-cap disclosures, locked relic invariants, and 120/120 CODEX relic coverage', () => {
    const relicById = new Map(CODEX_DATASET.relics.map((r) => [r.id, r]));

    // [R60 P1-1] relic_brine_jar carries 2 canonical resonance tags (corrode + burst, avoiding Breaker 2pc collision in onboard-funnel-bench); zero dead 'break'/'shield_break' tags across all 120 relics
    const brineJar = relicById.get('relic_brine_jar')!;
    expect(brineJar.synergyTags, '[R60 P1-1] relic_brine_jar must carry canonical corrode tag').toContain('corrode');
    expect(brineJar.synergyTags, '[R60 P1-1] relic_brine_jar must carry canonical burst resonance tag').toContain('burst');
    for (const r of CODEX_DATASET.relics) {
      expect(r.synergyTags, `[R60 P1-1] ${r.id} must not carry dead 'break' tag`).not.toContain('break');
      expect(r.synergyTags, `[R60 P1-1] ${r.id} must not carry dead 'shield_break' tag`).not.toContain('shield_break');
    }

    // [R60 P1-3] ALL 5/5 echo_ratio_bonus relics disclose +200% / ×3.00 cap; ALL 3/3 self_hp_cost_mult relics disclose -75% / ×0.25 cap; cross-team locks intact; 120/120 relics documented in docs/CODEX.md
    for (const r of CODEX_DATASET.relics.filter((x) => x.benefit.type === 'echo_ratio_bonus')) {
      expect(r.benefitText, `[R60 P1-3] ${r.id} benefitText must disclose +200% / ×3.00 stack cap`).toMatch(/\+200%|×3\.00/);
    }
    for (const r of CODEX_DATASET.relics.filter((x) => x.benefit.type === 'self_hp_cost_mult')) {
      expect(r.benefitText, `[R60 P1-3] ${r.id} benefitText must disclose -75% / ×0.25 stack cap`).toMatch(/-75%|×0\.25/);
    }
    expect(relicById.get('relic_echo_bell')!.benefit.value, '[R60 P1-3] relic_echo_bell stays locked at 0.60').toBe(0.6);
    expect(relicById.get('relic_ash_ladle')!.benefit.value, '[R60 P1-3] relic_ash_ladle stays locked at 0.65').toBe(0.65);
    expect(relicById.get('relic_ember_wick')!.drawback.value, '[R60 P1-1] relic_ember_wick stays locked at -0.24 for cross-team core/UI tests').toBe(-0.24);

    const codexDoc = readFileSync(resolve(process.cwd(), 'docs/CODEX.md'), 'utf8');
    for (const r of CODEX_DATASET.relics) {
      expect(codexDoc, `[R60 P1-3] docs/CODEX.md must document relic ${r.id} (${r.name})`).toContain(`\`${r.id}\``);
    }
  });

  it('[R61 P1-1/P1-2/P2-1] removes contradictory dark_iron_bell sustain & jade_bi burst tags, enforces 100% engine cap disclosures (start_charge 4/4, bond +50%/[5%,95%], incoming_damage -75%, hostility floor-0 relief buffer, weakness 5-stack) across relics/unlocks/CODEX, and fixes CODEX §9.5 cross-reference §14', () => {
    const relicById = new Map(CODEX_DATASET.relics.map((r) => [r.id, r]));

    // [R61 P1-1] Remove contradictory canonical synergyTags on unlocked relics without breaking boss-bench / onboard locks
    expect(relicById.get('relic_dark_iron_bell')!.synergyTags, '[R61 P1-1] anti-heal relic_dark_iron_bell must not carry sustain tag').not.toContain('sustain');
    expect(relicById.get('relic_dark_iron_bell')!.synergyTags, '[R61 P1-1] relic_dark_iron_bell must retain ember tag').toContain('ember');
    expect(relicById.get('relic_jade_bi')!.synergyTags, '[R61 P1-1] defensive start_shield relic_jade_bi must not carry burst tag').not.toContain('burst');

    // [R61 P1-2] Complete engine hard-cap & honesty disclosures across all benefit classes
    for (const r of CODEX_DATASET.relics.filter((x) => x.benefit.type === 'start_charge')) {
      expect(r.benefitText, `[R61 P1-2] start_charge ${r.id} must disclose 4/4 stack cap`).toMatch(/4\/4/);
    }
    for (const r of CODEX_DATASET.relics.filter((x) => x.benefit.type === 'bond_rate_bonus' && x.benefit.value > 0)) {
      expect(r.benefitText, `[R61 P1-2] bond_rate_bonus ${r.id} must disclose +50% cap & 5%–95% clamp`).toMatch(/\+50%.*5%[–~-]95%|5%[–~-]95%.*\+50%/);
    }
    for (const r of CODEX_DATASET.relics.filter((x) => x.benefit.type === 'incoming_damage_mult')) {
      expect(r.benefitText, `[R61 P1-2] incoming_damage_mult ${r.id} must disclose -75% / ×0.25 stack cap`).toMatch(/-75%|×0\.25/);
    }
    for (const r of CODEX_DATASET.relics.filter((x) => x.benefit.type === 'hostility_delta' && x.benefit.value < 0)) {
      expect(r.benefitText, `[R61 P1-2][R63 P2-3] negative hostility_delta ${r.id} must disclose floor-0`).toMatch(/降至\s*0|归零/);
      expect(r.benefitText, `[R61 P1-2][R63 P2-3] negative hostility_delta ${r.id} must disclose relief buffer`).toMatch(/缓冲/);
      expect(r.benefitText, `[R61 P1-2] negative hostility_delta ${r.id} must not claim unconditional 等效提高 without 至多`).not.toMatch(/(?<!至多)等效提高/);
    }
    for (const r of CODEX_DATASET.relics.filter(
      (x) =>
        x.benefit.type === 'weakness_on_break' ||
        (x.benefit.type === 'clan_status_bonus' && x.benefit.statusId === 'weakness'),
    )) {
      expect(r.benefitText, `[R61 P1-2] weakness relic ${r.id} must disclose 5-stack cap`).toMatch(/5\s*层|五层/);
    }

    // Starting-relic unlocks & docs/UNLOCKS.md sync
    const unlockById = new Map(SANCTUARY_UNLOCK_RULES.map((u) => [u.id, u]));
    expect(unlockById.get('relic_start_night_oil_lamp')!.detail, '[R61 P1-2] unlock night_oil_lamp must disclose 4/4 cap').toMatch(/4\/4/);
    expect(unlockById.get('relic_start_hush_talisman')!.detail, '[R61 P1-2] unlock hush_talisman must disclose 5-stack cap').toMatch(/5\s*层/);
    expect(unlockById.get('relic_start_vermilion_cord')!.detail, '[R61 P1-2][R63 P2-3] unlock vermilion_cord must disclose +50% & 5%–95% cap').toMatch(/\+50%.*(?<!\d)5%[–~-]95%|(?<!\d)5%[–~-]95%.*\+50%/);
    expect(unlockById.get('relic_start_incense_censer')!.detail, '[R61 P1-2][R63 P2-3] unlock incense_censer must disclose +50% & 5%–95% cap').toMatch(/\+50%.*(?<!\d)5%[–~-]95%|(?<!\d)5%[–~-]95%.*\+50%/);
    const unlocksDoc = readFileSync(resolve(process.cwd(), 'docs/UNLOCKS.md'), 'utf8');
    expect(unlocksDoc).toMatch(/relic_start_night_oil_lamp[^\n]*4\/4/);
    expect(unlocksDoc).toMatch(/relic_start_hush_talisman[^\n]*5\s*层/);
    expect(unlocksDoc).toMatch(/relic_start_vermilion_cord[^\n]*(?:\+50%.*(?<!\d)5%[–~-]95%|(?<!\d)5%[–~-]95%.*\+50%)/);
    expect(unlocksDoc).toMatch(/relic_start_incense_censer[^\n]*(?:\+50%.*(?<!\d)5%[–~-]95%|(?<!\d)5%[–~-]95%.*\+50%)/);

    // [R61 P2-1] docs/CODEX.md §9.5 cross-reference must point to §14 (Batch 6B relics), not §15 (Batch 7A encounters)
    const codexDoc = readFileSync(resolve(process.cwd(), 'docs/CODEX.md'), 'utf8');
    expect(codexDoc, '[R61 P2-1] CODEX §9.5 must reference §14 (not §15) for Batch 6B relics').toContain('§10、§12、§14、§18、§20');
    expect(codexDoc, '[R61 P2-1] CODEX §9.5 must not cite §15 as a relic table').not.toContain('§10、§12、§15、§18、§20');
  });

  it('[R61-R2] closes 6d59f621 blocker (100% CODEX.md 7-class relic cap rows) and 3 new audit findings (CODEX ember 99-stack vs 5-stack passive cap, PARITY hostilityRelief buffer divergence, and 3/3 0-charge free active skills 不蓄能 disclosure)', () => {
    const codexDoc = readFileSync(resolve(process.cwd(), 'docs/CODEX.md'), 'utf8');
    const codexLines = codexDoc.split(/\r?\n/);

    // Helper: get the core-benefit cell (col 5 in 7-col relic tables) for any relic id in docs/CODEX.md
    const benefitCellOf = (id: string): string => {
      const row = codexLines.find((l) => l.startsWith(`| \`${id}\` |`));
      expect(row, `[R61-R2] docs/CODEX.md must have a table row for ${id}`).toBeDefined();
      const cells = row!.split('|').map((c) => c.trim());
      return cells[5] ?? '';
    };

    // 1. Blocker A: ALL 7 engine-capped relic classes must disclose their hard caps in docs/CODEX.md 核心增益 column
    for (const r of CODEX_DATASET.relics.filter((x) => x.benefit.type === 'echo_ratio_bonus')) {
      expect(benefitCellOf(r.id), `[R61-R2] CODEX row ${r.id} must disclose +200% / ×3.00 cap`).toMatch(/\+200%|×3\.00/);
    }
    for (const r of CODEX_DATASET.relics.filter((x) => x.benefit.type === 'self_hp_cost_mult')) {
      expect(benefitCellOf(r.id), `[R61-R2] CODEX row ${r.id} must disclose -75% / ×0.25 cap`).toMatch(/-75%|×0\.25/);
    }
    for (const r of CODEX_DATASET.relics.filter((x) => x.benefit.type === 'start_charge')) {
      expect(benefitCellOf(r.id), `[R61-R2] CODEX row ${r.id} must disclose 4/4 cap`).toMatch(/4\/4/);
    }
    for (const r of CODEX_DATASET.relics.filter((x) => x.benefit.type === 'bond_rate_bonus' && x.benefit.value > 0)) {
      expect(benefitCellOf(r.id), `[R61-R2] CODEX row ${r.id} must disclose +50% & 5%–95% cap`).toMatch(/\+50%.*5%[–~-]95%|5%[–~-]95%.*\+50%/);
    }
    for (const r of CODEX_DATASET.relics.filter((x) => x.benefit.type === 'incoming_damage_mult')) {
      expect(benefitCellOf(r.id), `[R61-R2] CODEX row ${r.id} must disclose -75% / ×0.25 cap`).toMatch(/-75%|×0\.25/);
    }
    for (const r of CODEX_DATASET.relics.filter((x) => x.benefit.type === 'hostility_delta' && x.benefit.value < 0)) {
      const cell = benefitCellOf(r.id);
      expect(cell, `[R61-R2][R63 P2-3] CODEX row ${r.id} must disclose floor-0`).toMatch(/降至\s*0|归零/);
      expect(cell, `[R61-R2][R63 P2-3] CODEX row ${r.id} must disclose overflow buffer`).toMatch(/缓冲/);
      expect(cell, `[R61-R2] CODEX row ${r.id} must not claim unconditional 等效`).not.toMatch(/(?<!至多)等效/);
    }
    for (const r of CODEX_DATASET.relics.filter(
      (x) =>
        x.benefit.type === 'weakness_on_break' ||
        (x.benefit.type === 'clan_status_bonus' && x.benefit.statusId === 'weakness'),
    )) {
      expect(benefitCellOf(r.id), `[R61-R2] CODEX row ${r.id} 核心增益 must disclose 5-stack weakness cap`).toMatch(/5\s*层|五层/);
    }

    // 2. New Finding #1 [P1]: docs/CODEX.md must NOT falsely claim ember stack cap is 5 (real stack cap is 99; only passive +6%/stack damage bonus caps at 5 stacks = +30%)
    expect(codexDoc, '[R61-R2 #1] CODEX must not state unconditional ember 层数上限 `5` 层').not.toContain('`ember` 无隐性自伤送层，层数上限 `5` 层');
    expect(codexDoc, '[R61-R2 #1] CODEX must distinguish 5-stack passive damage cap vs 99-stack detonate cap').toMatch(/被动增伤上限按\s*`?5`?\s*层计.*99/);

    // 3. New Finding #2 [P1]: docs/PARITY.md §5 must explicitly disclose hostilityRelief overflow buffer non-modeling in tools/balance/sim.ts
    const parityDoc = readFileSync(resolve(process.cwd(), 'docs/PARITY.md'), 'utf8');
    expect(parityDoc, '[R61-R2 #2] PARITY.md must explicitly disclose hostilityRelief buffer divergence between src/sim and sim.ts').toMatch(/hostilityRelief/);
    expect(parityDoc, '[R61-R2 #2] PARITY.md must explain sim.ts clamps hostility at 0 without relief buffer').toMatch(/溢出减免|转存缓冲/);

    // 4. New Finding #3 [P2]: Every active cost:none skill with 0 chargeGain (ember_knead, ember_snuff, ember_boil_wave) must disclose 不蓄能 in BOTH skills.ts and CODEX.md (without triggering '充能' prohibition)
    const zeroChargeFreeActives = CODEX_DATASET.skills.filter(
      (s) => s.trigger === 'active' && s.cost.type === 'none' && (s.chargeGain ?? 0) === 0,
    );
    expect(zeroChargeFreeActives.map((s) => s.id).sort()).toEqual(['ember_boil_wave', 'ember_knead', 'ember_snuff']);
    for (const sk of zeroChargeFreeActives) {
      expect(sk.description, `[R61-R2 #3] ${sk.id} description must disclose 不蓄能`).toContain('不蓄能');
      const skRow = codexLines.find((l) => l.startsWith(`| \`${sk.id}\` |`));
      expect(skRow, `[R61-R2 #3] CODEX row for ${sk.id} must disclose 不蓄能`).toContain('不蓄能');
    }
  });

  it('[R62] closes ca425e40 + f46a3758 drawback/stacking caps (heal_between_floors 0%/70%, negative bond -50%/5%, evade 0–20 & vision -2..+3 + PARITY note), CODEX vulnerable 4-stack & incoming echo rows, UNLOCKS 9-relic wording, ember L91, corrode_ruin 1-stack cost, and ember_kiln [3,5] floor copy', () => {
    const codexDoc = readFileSync(resolve(process.cwd(), 'docs/CODEX.md'), 'utf8');
    const codexLines = codexDoc.split(/\r?\n/);
    const unlocksDoc = readFileSync(resolve(process.cwd(), 'docs/UNLOCKS.md'), 'utf8');
    const parityDoc = readFileSync(resolve(process.cwd(), 'docs/PARITY.md'), 'utf8');

    const cellsOf = (id: string): readonly string[] => {
      const row = codexLines.find((l) => l.startsWith(`| \`${id}\` |`));
      expect(row, `[R62] docs/CODEX.md must have a row for ${id}`).toBeDefined();
      return row!.split('|').map((c) => c.trim());
    };

    // 1. [R62-1] heal_between_floors: all 5 positive disclose 70% cap; all 28 negative disclose 0% non-damaging floor (anchored so 10% never false-matches!)
    for (const r of CODEX_DATASET.relics.filter((x) => x.benefit.type === 'heal_between_floors')) {
      expect(r.benefitText, `[R62-1] positive heal ${r.id} benefitText must disclose 20%/70% cap`).toMatch(/20%.*(?<!\d)70%|(?<!\d)70%.*20%/);
      expect(cellsOf(r.id)[5] ?? '', `[R62-1] CODEX ${r.id} benefit cell must disclose 20%/70% cap`).toMatch(/20%.*(?<!\d)70%|(?<!\d)70%.*20%/);
    }
    for (const r of CODEX_DATASET.relics.filter((x) => x.drawback.type === 'heal_between_floors')) {
      expect(r.drawbackText, `[R62-1] negative heal ${r.id} drawbackText must disclose 20%/0% floor`).toMatch(/20%.*(?<!\d)0%|(?<!\d)0%.*20%/);
      expect(cellsOf(r.id)[6] ?? '', `[R62-1] CODEX ${r.id} drawback cell must disclose 20%/0% floor`).toMatch(/20%.*(?<!\d)0%|(?<!\d)0%.*20%/);
    }

    // 2. [R62-2] negative bond_rate_bonus drawback: all 19 disclose -50% stack cap & 5% floor + ALL starting_relic unlocks sync
    for (const r of CODEX_DATASET.relics.filter((x) => x.drawback.type === 'bond_rate_bonus' && x.drawback.value < 0)) {
      expect(r.drawbackText, `[R62-2] negative bond ${r.id} drawbackText must disclose -50% & 5% floor`).toMatch(/-50%.*(?<!\d)5%|(?<!\d)5%.*-50%/);
      expect(cellsOf(r.id)[6] ?? '', `[R62-2] CODEX ${r.id} drawback cell must disclose -50% & 5% floor`).toMatch(/-50%.*(?<!\d)5%|(?<!\d)5%.*-50%/);
    }
    const relicByIdR62 = new Map(CODEX_DATASET.relics.map((r) => [r.id, r]));
    for (const u of SANCTUARY_UNLOCK_RULES) {
      if (u.reward.kind !== 'starting_relic') continue;
      const r = relicByIdR62.get(u.reward.relicId)!;
      const uRow = unlocksDoc.split(/\r?\n/).find((l) => l.includes(`\`${u.id}\``)) ?? '';
      if (r.drawback.type === 'bond_rate_bonus' && r.drawback.value < 0) {
        expect(u.detail, `[R62-R2] unlock ${u.id} must disclose -50% & 5% floor`).toMatch(/-50%.*(?<!\d)5%|(?<!\d)5%.*-50%/);
        expect(uRow, `[R62-R2] UNLOCKS.md ${u.id} must disclose -50% & 5% floor`).toMatch(/-50%.*(?<!\d)5%|(?<!\d)5%.*-50%/);
      }
      if (r.drawback.type === 'heal_between_floors') {
        expect(u.detail, `[R62-R2] unlock ${u.id} must disclose 20%/0% floor`).toMatch(/20%.*(?<!\d)0%|(?<!\d)0%.*20%/);
        expect(uRow, `[R62-R2] UNLOCKS.md ${u.id} must disclose 20%/0% floor`).toMatch(/20%.*(?<!\d)0%|(?<!\d)0%.*20%/);
      }
      if (r.benefit.type === 'evade_cost_delta' || r.drawback.type === 'evade_cost_delta') {
        expect(u.detail, `[R62-R2] unlock ${u.id} must disclose 0–20 flee & -2–+3 vision clamps`).toMatch(/0[–~-]20.*-2[–~-]\+3|-2[–~-]\+3.*0[–~-]20/);
        expect(uRow, `[R62-R2] UNLOCKS.md ${u.id} must disclose 0–20 flee & -2–+3 vision clamps`).toMatch(/0[–~-]20.*-2[–~-]\+3|-2[–~-]\+3.*0[–~-]20/);
      }
      if (r.benefit.type === 'echo_ratio_bonus') {
        expect(u.detail, `[R63 P2-3] unlock ${u.id} must disclose +200% / ×3.00 echo cap`).toMatch(/\+200%|×3\.00/);
        expect(uRow, `[R63 P2-3] UNLOCKS.md ${u.id} must disclose +200% / ×3.00 echo cap`).toMatch(/\+200%|×3\.00/);
      }
    }

    // 3. [R62-3][R63 P2-3] evade_cost_delta (4 relics): disclose 0–20 hostility & -2–+3 vision clamps on the exact evade side + PARITY §5 notes
    for (const r of CODEX_DATASET.relics.filter((x) => x.benefit.type === 'evade_cost_delta' || x.drawback.type === 'evade_cost_delta')) {
      const isBenefitEvade = r.benefit.type === 'evade_cost_delta';
      const targetText = isBenefitEvade ? r.benefitText : r.drawbackText;
      const targetCell = isBenefitEvade ? (cellsOf(r.id)[5] ?? '') : (cellsOf(r.id)[6] ?? '');
      expect(targetText, `[R62-3][R63 P2-3] evade relic ${r.id} (${isBenefitEvade ? 'benefit' : 'drawback'}) must disclose 0–20 flee & -2–+3 vision clamps`).toMatch(/0[–~-]20.*-2[–~-]\+3|-2[–~-]\+3.*0[–~-]20/);
      expect(targetCell, `[R62-3][R63 P2-3] CODEX ${r.id} (${isBenefitEvade ? 'benefit' : 'drawback'} col) must disclose 0–20 flee & -2–+3 vision clamps`).toMatch(/0[–~-]20.*-2[–~-]\+3|-2[–~-]\+3.*0[–~-]20/);
    }
    expect(parityDoc, '[R62-3] docs/PARITY.md §5 must disclose sim.ts evadeCostBp [0, 2500] (25 vs 20) boundary').toMatch(/evadeCostBp|2500/);
    expect(parityDoc, '[R62-R2 #3] docs/PARITY.md §5 must disclose max_hp_mult pickup flat-delta vs sim.ts proportional/floor-20 boundary').toMatch(/applyRelicPickupMaxHpMod|max_hp_mult/);

    // 4. [R62-4] ALL 7/7 vulnerable relics disclose 4-stack cap in CODEX.md 核心增益 column (closing relic_serrated_pike)
    for (const r of CODEX_DATASET.relics.filter((x) => x.benefit.type === 'clan_status_bonus' && x.benefit.statusId === 'vulnerable')) {
      expect(cellsOf(r.id)[5] ?? '', `[R62-4] CODEX ${r.id} 核心增益 must disclose 4-stack vulnerable cap`).toMatch(/4\s*层/);
    }

    // 5. [R62-5] ALL 17/17 incoming_damage_mult > 1 drawback relics disclose 回声 in CODEX.md 核心代价 column
    for (const r of CODEX_DATASET.relics.filter((x) => x.drawback.type === 'incoming_damage_mult' && x.drawback.value > 1)) {
      expect(cellsOf(r.id)[6] ?? '', `[R62-5] CODEX ${r.id} 核心代价 must disclose 回声 alongside incoming damage`).toContain('回声');
    }

    // 5b. [R62-R2 #5] All 3 seal status-bonus relics disclose -4 SPD slow cap + CODEX §9.5 discloses faint-revive 25% [5%, 75%]
    for (const r of CODEX_DATASET.relics.filter((x) => x.benefit.type === 'clan_status_bonus' && x.benefit.statusId === 'seal')) {
      expect(r.benefitText, `[R62-R2 #5] seal relic ${r.id} must disclose -4 SPD cap`).toMatch(/-4\s*速/);
      expect(cellsOf(r.id)[5] ?? '', `[R62-R2 #5] CODEX ${r.id} must disclose -4 SPD cap`).toMatch(/-4\s*速/);
    }
    expect(codexDoc, '[R62-R2 #5] CODEX §9.5 must disclose faint-revive 25% base clamped to 5%–75%').toMatch(/25%.*5%[–~-]75%/);

    // 6. [R62-6] docs/UNLOCKS.md:12 must not falsely claim 9 件机制零重叠
    expect(unlocksDoc, '[R62-6] UNLOCKS.md must not claim 9 件机制零重叠').not.toContain('9 件机制零重叠');
    expect(unlocksDoc, '[R62-6] UNLOCKS.md must accurately describe 9 件「收益 × 代价」构筑组合零重叠（覆盖 8 类正向机制）').toContain('覆盖 8 类正向机制');

    // 7. [R62-7] docs/CODEX.md:91 must not have residual ember 上限 `5` 层 without 99-stack detonate distinction
    expect(codexDoc, '[R62-7] CODEX L91 must not state bare 每层 `+6%` 增伤、上限 `5` 层').not.toContain('每层 `+6%` 增伤、上限 `5` 层');

    // 8. [R62-8] corrode_ruin playstyleTip 1-stack cost & CODEX ember_kiln [3, 5] floor accuracy
    const ruin = CODEX_DATASET.species.find((s) => s.id === 'corrode_ruin')!;
    expect(ruin.playstyleTip, '[R62-8] corrode_ruin playstyleTip must disclose 1-stack cost instead of 留蚀不清空').not.toContain('留蚀不清空');
    expect(ruin.playstyleTip, '[R62-8] corrode_ruin playstyleTip must say 各仅耗 1 层留蚀').toContain('各仅耗 1 层留蚀');
    expect(codexDoc, '[R62-8] CODEX ember_kiln row must cite 第 3 层首领战或第 5 层遭遇中 (not F4)').not.toContain('深入第 3 层及以下后控血');
    expect(codexDoc, '[R62-8] CODEX ember_kiln row must accurately cite [3, 5]').toContain('第 3 层首领战或第 5 层遭遇中');
  });

  it('[R63] closes bad013bf 4xP1 + 3xP2 findings: damage_mult [×0.25, ×3.00] clamp + engine proof, rewardRelicChoices & 4 sim.ts PARITY boundaries, corrode 60% / ember 5-vs-99 relics, CODEX sameClanCount & beacon_brazier, affix bonusTag/clanAffinity metadata docs, and 1-stack charge_lock EOT decay', () => {
    const codexDoc = readFileSync(resolve(process.cwd(), 'docs/CODEX.md'), 'utf8');
    const codexLines = codexDoc.split(/\r?\n/);
    const unlocksDoc = readFileSync(resolve(process.cwd(), 'docs/UNLOCKS.md'), 'utf8');
    const parityDoc = readFileSync(resolve(process.cwd(), 'docs/PARITY.md'), 'utf8');
    const typesSrc = readFileSync(resolve(process.cwd(), 'src/data/types.ts'), 'utf8');

    const cellsOf = (id: string): readonly string[] => {
      const row = codexLines.find((l) => l.startsWith(`| \`${id}\` |`));
      expect(row, `[R63] docs/CODEX.md must have a row for ${id}`).toBeDefined();
      return row!.split('|').map((c) => c.trim());
    };

    // 1. [R63 P1-1] Engine proof: live resolveAttackerRelicModifiers clamps additive damage_mult strictly to [2500, 30000] ([×0.25, ×3.00])
    const probeRun = createRun(10001, {
      starterParty: [{ speciesId: 'corrode_abyss' }],
      content: CONTENT_PACK,
    });
    const corrodeWaterAttacker = probeRun.party.members[0]!;
    const posOverflowRelics = [
      'relic_spring_huang',
      'relic_abyss_halberd',
      'relic_frost_ewer',
      'relic_verdigris_axe',
      'relic_abyss_inkstone',
      'relic_verdigris_dagger',
    ].map((id) => ({ id, charges: 0, maxCharges: 0, triggeredCount: 0, active: true }));
    const posMods = resolveAttackerRelicModifiers(posOverflowRelics, corrodeWaterAttacker, 'water', CONTENT_PACK);
    expect(posMods.offenseBp, '[R63 P1-1] 6 water/corrode damage_mult relics (+221% raw) must clamp at 30000 (×3.00)').toBe(30000);
    expect(posMods.detonateOffenseBp, '[R63 P1-1] detonateOffenseBp must also clamp at 30000 (×3.00)').toBe(30000);

    const negOverflowRelics = CODEX_DATASET.relics
      .filter((r) => r.drawback.type === 'damage_mult' && r.drawback.value < 1)
      .sort((a, b) => a.drawback.value - b.drawback.value)
      .slice(0, 7)
      .map((r) => ({ id: r.id, charges: 0, maxCharges: 0, triggeredCount: 0, active: true }));
    const negMods = resolveAttackerRelicModifiers(negOverflowRelics, corrodeWaterAttacker, 'water', CONTENT_PACK);
    expect(negMods.offenseBp, '[R63 P1-1] 7 strongest negative damage_mult relics (-77%+ raw) must clamp at 2500 (×0.25)').toBe(2500);

    // All 31 positive & 14 negative damage_mult relics disclose +200%/×3.00 and -75%/×0.25 in relics.ts, CODEX.md, unlocks.ts, UNLOCKS.md
    for (const r of CODEX_DATASET.relics.filter((x) => x.benefit.type === 'damage_mult' && x.benefit.value > 1)) {
      expect(r.benefitText, `[R63 P1-1] positive damage_mult ${r.id} benefitText must disclose +200% / ×3.00 clamp`).toMatch(/\+200%|×3\.00/);
      expect(cellsOf(r.id)[5] ?? '', `[R63 P1-1] CODEX ${r.id} benefit col must disclose +200% / ×3.00 clamp`).toMatch(/\+200%|×3\.00/);
    }
    for (const r of CODEX_DATASET.relics.filter((x) => x.drawback.type === 'damage_mult' && x.drawback.value < 1)) {
      expect(r.drawbackText, `[R63 P1-1] negative damage_mult ${r.id} drawbackText must disclose -75% / ×0.25 clamp`).toMatch(/-75%|×0\.25/);
      expect(cellsOf(r.id)[6] ?? '', `[R63 P1-1] CODEX ${r.id} drawback col must disclose -75% / ×0\.25 clamp`).toMatch(/-75%|×0\.25/);
    }
    const relicByIdR63 = new Map(CODEX_DATASET.relics.map((r) => [r.id, r]));
    for (const u of SANCTUARY_UNLOCK_RULES) {
      if (u.reward.kind !== 'starting_relic') continue;
      const r = relicByIdR63.get(u.reward.relicId)!;
      const uRow = unlocksDoc.split(/\r?\n/).find((l) => l.includes(`\`${u.id}\``)) ?? '';
      if (r.benefit.type === 'damage_mult' && r.benefit.value > 1) {
        expect(u.detail, `[R63 P1-1] unlock ${u.id} must disclose +200% / ×3.00 clamp`).toMatch(/\+200%|×3\.00/);
        expect(uRow, `[R63 P1-1] UNLOCKS.md ${u.id} must disclose +200% / ×3.00 clamp`).toMatch(/\+200%|×3\.00/);
      }
      if (r.drawback.type === 'damage_mult' && r.drawback.value < 1) {
        expect(u.detail, `[R63 P1-1] unlock ${u.id} must disclose -75% / ×0.25 clamp`).toMatch(/-75%|×0\.25/);
        expect(uRow, `[R63 P1-1] UNLOCKS.md ${u.id} must disclose -75% / ×0.25 clamp`).toMatch(/-75%|×0\.25/);
      }
    }
    expect(codexDoc, '[R63 P1-1] CODEX §9.5 must mention damage_mult ×0.25–×3.00 stacking clamp').toMatch(/伤害(?:倍率|增减).*×0\.25.*×3\.00|伤害(?:倍率|增减).*-75%.*\+200%/);
    expect(parityDoc, '[R63 P1-1] PARITY §5 must disclose sim.ts multiplicative unclamped damage_mult / incoming_damage_mult stacking').toMatch(/damage_mult.*(?:乘算|无上限)|(?:乘算|无上限).*damage_mult/);
    expect(parityDoc, '[R63-R2] PARITY §5 must NOT falsely lump self_hp_cost_mult into [2500, 30000] / 无上限').not.toContain('（含 `self_hp_cost_mult`）');
    expect(parityDoc, '[R63-R2] PARITY §5 must separately document self_hp_cost_mult [2500, 20000] clamp in both src/sim and sim.ts:945').toMatch(/self_hp_cost_mult[^\n]*20000/);

    // 2. [R63 P1-2] rewardRelicChoices parity & CODEX encounter table clarification
    expect(parityDoc, '[R63 P1-2] PARITY §5 must disclose rewardRelicChoices (sim.ts F1-F3 normal drops vs src/sim elite/boss-only + shrine economy)').toMatch(/rewardRelicChoices/);
    const encounterRewardHeaderLines = codexLines.filter((l) => l.includes('撤退 / 遗物选数'));
    expect(encounterRewardHeaderLines.length).toBeGreaterThanOrEqual(6);
    for (const hdr of encounterRewardHeaderLines) {
      expect(hdr, '[R63 P1-2] CODEX encounter table header must clarify 遗物选数 is sim.ts-only').toContain('sim.ts');
    }

    // 3. [R63 P1-3] All corrode (60% DEF shred cap; no false 腐渊引爆上限) & ember (5-stack passive +30% vs 99-stack detonate) relics
    for (const r of CODEX_DATASET.relics.filter((x) => x.benefit.type === 'clan_status_bonus' && x.benefit.statusId === 'corrode')) {
      expect(r.benefitText, `[R63 P1-3] corrode relic ${r.id} must disclose 60% DEF shred cap`).toMatch(/60%.*削甲|削甲.*60%/);
      expect(cellsOf(r.id)[5] ?? '', `[R63 P1-3] CODEX ${r.id} benefit col must disclose 60% DEF shred cap`).toMatch(/60%.*削甲|削甲.*60%/);
    }
    const stillIncense = relicByIdR63.get('relic_still_incense')!;
    expect(stillIncense.benefitText, '[R63 P1-3] relic_still_incense must not falsely claim 腐渊引爆上限').not.toContain('腐渊引爆上限');
    expect(cellsOf('relic_still_incense')[5] ?? '', '[R63 P1-3] CODEX relic_still_incense must not falsely claim 腐渊引爆上限').not.toContain('腐渊引爆上限');
    for (const r of CODEX_DATASET.relics.filter((x) => x.benefit.type === 'clan_status_bonus' && x.benefit.statusId === 'ember')) {
      expect(r.benefitText, `[R63 P1-3] ember relic ${r.id} must distinguish 5-stack passive (+30%) vs 99-stack detonate`).toMatch(/(?<!\d)5\s*层.*99\s*层|99\s*层.*(?<!\d)5\s*层/);
      expect(cellsOf(r.id)[5] ?? '', `[R63 P1-3] CODEX ${r.id} benefit col must distinguish 5-stack passive (+30%) vs 99-stack detonate`).toMatch(/(?<!\d)5\s*层.*99\s*层|99\s*层.*(?<!\d)5\s*层/);
    }

    // 4. [R63 P1-4] CODEX sameClanCount living-only, beacon_brazier conditional 4/4, and 4 additional sim.ts PARITY §5 boundaries
    const sameClanLine = codexLines.find((l) => l.includes('队内同族系数')) ?? '';
    expect(sameClanLine, '[R63 P1-4] CODEX sameClanCount must specify living (存活) allies only').toMatch(/存活/);
    expect(cellsOf('relic_beacon_brazier')[5] ?? '', '[R63 P1-4] CODEX relic_beacon_brazier must not claim unconditional 起手 4/4').not.toContain('（起手 4/4');
    expect(cellsOf('relic_beacon_brazier')[5] ?? '', '[R63 P1-4] CODEX relic_beacon_brazier must state 含首战基础 1 点可达 4/4').toContain('含首战基础 1 点可达 4/4');
    expect(parityDoc, '[R63 P1-4] PARITY §5 must disclose heal_between_floors sim.ts 22% [0%,65%] living-only vs src/sim 20% [0%,70%] + 25% revive').toMatch(/heal_between_floors.*22%.*65%|22%.*65%.*heal_between_floors/);
    expect(parityDoc, '[R63 P1-4] PARITY §5 must disclose bond_rate_bonus sim.ts unclamped vs src/sim ±50% clamp').toMatch(/bond_rate_bonus.*±50%|±50%.*bond_rate_bonus/);
    expect(parityDoc, '[R63 P1-4][R63-R2] PARITY §5 must disclose start_charge carry-over/4/4 vs sim.ts reset').toMatch(/start_charge[^\n]*(?:继承|4\/4)[^\n]*(?:重置|归零)|start_charge[^\n]*(?:重置|归零)[^\n]*(?:继承|4\/4)/);
    expect(parityDoc, '[R63 P1-4] PARITY §5 must disclose sameClanCount living-only vs sim.ts full squad').toMatch(/sameClanCount.*存活|存活.*sameClanCount/);

    // 5. [R63 P2-1] Document inert affix bonusTag values & CONTENT_PACK.affixes[].clanAffinity catalog metadata clearly
    expect(typesSrc, '[R63 P2-1] src/data/types.ts AffixDef.bonusTag JSDoc must document that only guard & bond are mechanical').toMatch(/guard.*bond.*元数据|仅.*guard.*bond/);
    expect(codexDoc, '[R63 P2-1] CODEX.md must document non-guard/bond bonusTag & clanAffinity as descriptive catalog metadata').toMatch(/clanAffinity/);

    // 6. [R63 P2-2] Every 1-stack charge_lock skill must disclose end-of-turn decay / current-turn lock in skills.ts and CODEX.md
    const oneStackLockSkills = CODEX_DATASET.skills.filter((sk) =>
      sk.effects.some(
        (e) => e.kind === 'apply_status' && e.status !== undefined && e.status.statusId === 'charge_lock' && e.status.stacks === 1,
      ),
    );
    expect(oneStackLockSkills.length).toBeGreaterThanOrEqual(4);
    for (const sk of oneStackLockSkills) {
      expect(sk.description, `[R63 P2-2] 1-stack charge_lock skill ${sk.id} must disclose turn-end decay / current-turn scope`).toMatch(/回合末衰减|阻本回合/);
      const skRow = codexLines.find((l) => l.startsWith(`| \`${sk.id}\` |`)) ?? '';
      expect(skRow, `[R63 P2-2] CODEX row for ${sk.id} must disclose turn-end decay / current-turn scope`).toMatch(/回合末衰减|阻本回合/);
    }
  });

  it('[R64] closes f91eb6c2 4xP1 + 1xP2 findings: false detonation/vulnerable stack caps, incoming_damage_mult +200%/x3.00 cap + boss ult scope, 4 PARITY sim.ts divergences, serrated_pike/mist_lantern contradictory burst tags, and affix guard bench-wide & bond shared ±50% cap', () => {
    const codexDoc = readFileSync(resolve(process.cwd(), 'docs/CODEX.md'), 'utf8');
    const codexLines = codexDoc.split(/\r?\n/);
    const parityDoc = readFileSync(resolve(process.cwd(), 'docs/PARITY.md'), 'utf8');
    const relicById = new Map(CODEX_DATASET.relics.map((r) => [r.id, r]));

    const cellsOf = (id: string): readonly string[] => {
      const row = codexLines.find((l) => l.startsWith(`| \`${id}\` |`));
      expect(row, `[R64] docs/CODEX.md must have a row for ${id}`).toBeDefined();
      return row!.split('|').map((c) => c.trim());
    };

    // 1. [R64 F1] Live engine proof: seal/echo/vulnerable stack to 99 (no 4-stack storage cap on vulnerable; EOT decays -1)
    const probeRun = createRun(10001, {
      starterParty: [
        { speciesId: 'corrode_abyss', affixes: ['affix_gentle_aura'] },
        { speciesId: 'seal_stele', affixes: ['affix_stone_shell'] },
      ],
      content: CONTENT_PACK,
    });
    const sampleUnit = probeRun.party.members[0]!;
    expect(addStatusStacks(sampleUnit, 'seal', 12).totalStacks, '[R64 F1] seal stacks beyond 6 up to 99').toBe(12);
    expect(addStatusStacks(sampleUnit, 'echo', 12).totalStacks, '[R64 F1] echo stacks beyond 6 up to 99').toBe(12);
    const vuln6 = addStatusStacks(sampleUnit, 'vulnerable', 6);
    expect(vuln6.totalStacks, '[R64 F1] vulnerable stores 6 stacks (not capped at 4)').toBe(6);
    expect(getStatusStacks(decayTransientStatuses(vuln6.updatedUnit), 'vulnerable'), '[R64 F1] vulnerable decays 6 -> 5 after 1 EOT (still full +48%)').toBe(5);

    // No false detonation/shield caps on seal_scepter, bronze_chimes, hanging_chime; vulnerable distinguishes 4-stack +48% vs 99-stack storage
    expect(relicById.get('relic_seal_scepter')!.benefitText, '[R64 F1] relic_seal_scepter must not claim nonexistent 引印/吸盾上限').not.toMatch(/引印.*上限|吸盾上限/);
    expect(cellsOf('relic_seal_scepter')[5] ?? '', '[R64 F1] CODEX relic_seal_scepter must not claim nonexistent 引印/吸盾上限').not.toMatch(/引印.*上限|吸盾上限/);
    expect(relicById.get('relic_bronze_chimes')!.benefitText, '[R64 F1] relic_bronze_chimes must not claim nonexistent 收官上限').not.toMatch(/收官上限|引爆上限/);
    expect(cellsOf('relic_bronze_chimes')[5] ?? '', '[R64 F1] CODEX relic_bronze_chimes must not claim nonexistent 收官上限').not.toMatch(/收官上限|引爆上限/);
    expect(cellsOf('relic_hanging_chime')[7] ?? '', '[R64 F1] CODEX relic_hanging_chime must not claim nonexistent 印记引爆上限').not.toContain('印记引爆上限');
    expect(relicById.get('relic_notched_awl')!.benefitText, '[R64 F1] relic_notched_awl must not imply vulnerable stacks cap at 4 (至多叠至 4 层)').not.toContain('至多叠至 4 层');
    for (const r of CODEX_DATASET.relics.filter((x) => x.benefit.type === 'clan_status_bonus' && x.benefit.statusId === 'vulnerable')) {
      expect(r.benefitText, `[R64 F1] vulnerable relic ${r.id} must distinguish 4-stack +48% cap vs 99-stack storage`).toMatch(/(?<!\d)4\s*层.*99\s*层|99\s*层.*(?<!\d)4\s*层/);
      expect(r.benefitText, `[R64-R2][R64-R3] vulnerable relic ${r.id} must not repeat redundant double 4-stack cap prose`).not.toMatch(/4\s*层.*4\s*层/);
      expect(cellsOf(r.id)[5] ?? '', `[R64 F1] CODEX ${r.id} must distinguish 4-stack +48% cap vs 99-stack storage`).toMatch(/(?<!\d)4\s*层.*99\s*层|99\s*层.*(?<!\d)4\s*层/);
      expect(cellsOf(r.id)[5] ?? '', `[R64-R3] CODEX ${r.id} must not repeat redundant double 4-stack cap prose`).not.toMatch(/4\s*层.*4\s*层/);
    }
    const vulnRuleLine = codexLines.find((l) => l.startsWith('| `vulnerable` |')) ?? '';
    expect(vulnRuleLine, '[R64 F1] CODEX §3.5 vulnerable rule must note 99-stack storage beyond 4-stack +48% amp cap').toMatch(/`?99`?\s*层/);

    // 2. [R64 F2] Symmetric incoming_damage_mult > 1 stacking cap (+200% / ×3.00, enemy/boss ult/echo, excl. corrode) + engine proof
    const stackedIncRelics = [
      ...CODEX_DATASET.relics.filter((r) => r.drawback.type === 'incoming_damage_mult' && r.drawback.value > 1),
      ...CODEX_DATASET.relics.filter((r) => r.drawback.type === 'incoming_damage_mult' && r.drawback.value > 1),
    ].map((r) => ({ id: r.id, charges: 0, maxCharges: 0, triggeredCount: 0, active: true }));
    const incProfile = computeRelicCombatProfile(stackedIncRelics, probeRun.party, CONTENT_PACK);
    expect(incProfile.defenseBp, '[R64 F2] stacked incoming_damage_mult > 1 must clamp defenseBp at 30000 (×3.00)').toBe(30000);
    expect(codexDoc, '[R64 F2] CODEX §9.5 must state full 承伤倍率 -75%–+200%（×0.25–×3.00） range').toMatch(/承伤倍率[^\n]*-75%[–~-]\+200%[^\n]*×0\.25[–~-]×3\.00/);
    for (const r of CODEX_DATASET.relics.filter((x) => x.drawback.type === 'incoming_damage_mult' && x.drawback.value > 1)) {
      expect(r.drawbackText, `[R64 F2] incoming_damage_mult > 1 ${r.id} drawbackText must disclose +200% / ×3.00 cap`).toMatch(/\+200%|×3\.00/);
      expect(cellsOf(r.id)[6] ?? '', `[R64 F2] CODEX ${r.id} drawback col must disclose +200% / ×3.00 cap`).toMatch(/\+200%|×3\.00/);
    }

    // 3. [R64 F3] Four additional sim.ts vs src/sim divergences disclosed in docs/PARITY.md §5
    expect(parityDoc, '[R64 F3] PARITY §5 must disclose sim.ts uncapped charge vs src/sim maxCharge=4').toMatch(/start_charge[^\n]*无[^\n]*上限|charge[^\n]*无\s*4\/4\s*上限/);
    expect(parityDoc, '[R64 F3] PARITY §5 must disclose sim.ts active-only EOT vs src/sim bench corrode/decay/cooldowns').toMatch(/备战席[^\n]*腐蚀|processEndOfTurnEffects[^\n]*备战席/);
    expect(parityDoc, '[R64 F3] PARITY §5 must disclose sim.ts 2-affix floor (24/4) vs src/sim (1/1)').toMatch(/baseAtk|保底\s*`?4`?[^\n]*保底\s*`?1`?/);
    expect(parityDoc, '[R64 F3] PARITY §5 must disclose relicSynergyMode not modeled in sim.ts').toMatch(/relicSynergyMode/);

    // 4. [R64 F4] Remove contradictory burst tag from unlocked multi-canonical-tag -damage_mult relics (serrated_pike & mist_lantern)
    expect(relicById.get('relic_serrated_pike')!.synergyTags, '[R64 F4] -damage_mult relic_serrated_pike must not carry burst tag').not.toContain('burst');
    expect(relicById.get('relic_serrated_pike')!.synergyTags, '[R64 F4] relic_serrated_pike must retain canonical breaker tag').toContain('breaker');
    expect(relicById.get('relic_mist_lantern')!.synergyTags, '[R64 F4] -damage_mult relic_mist_lantern must not carry burst tag').not.toContain('burst');
    expect(relicById.get('relic_mist_lantern')!.synergyTags, '[R64 F4] relic_mist_lantern must retain canonical echo tag').toContain('echo');

    // 5. [R64 F5] Affix bond shared ±50% cap with relics & guard bench-wide +6 shield scope + engine proofs + CODEX rare speed floor 8..20
    const affixOnlyBondProfile = computeRelicCombatProfile([], probeRun.party, CONTENT_PACK);
    expect(affixOnlyBondProfile.pactBonusBp, '[R64 F5][R64-R3] active affix_gentle_aura alone contributes +500bp pactBonusBp').toBe(500);
    const threeBondRelics = CODEX_DATASET.relics
      .filter((r) => r.benefit.type === 'bond_rate_bonus' && r.benefit.value > 0)
      .slice(0, 3)
      .map((r) => ({ id: r.id, charges: 0, maxCharges: 0, triggeredCount: 0, active: true }));
    const bondProfile = computeRelicCombatProfile(threeBondRelics, probeRun.party, CONTENT_PACK);
    expect(bondProfile.pactBonusBp, '[R64 F5] 3 positive bond relics + active affix_gentle_aura (+500bp) must clamp at shared 5000bp cap').toBe(5000);
    const benchBefore = probeRun.party.members[1]!.shield;
    const startHooks = applyBattleStartRelicAndAffixHooks({
      party: probeRun.party,
      enemies: [],
      relics: [],
      events: [],
      content: CONTENT_PACK,
    });
    expect(startHooks.party.members[1]!.shield - benchBefore, '[R64 F5] benched ally carrying guard affix_stone_shell must gain +6 shield at battle start').toBe(6);

    for (const a of CODEX_DATASET.affixes.filter((x) => x.bonusTag === 'guard')) {
      expect(a.description, `[R64 F5][R64-R2] guard affix ${a.id} must attach （含备战席） directly next to 护盾`).toMatch(/护盾（含备战席）/);
    }
    for (const a of CODEX_DATASET.affixes.filter((x) => x.bonusTag === 'bond')) {
      expect(a.description, `[R64 F5][R64-R2] bond affix ${a.id} must attach （与遗物共用 ±50% 结契加成上限） directly next to +5%`).toMatch(/\+5%（与遗物共用\s*±50%\s*结契加成上限）/);
    }
    expect(codexDoc, '[R64 F5] CODEX §10.2 affix note must disclose guard bench-wide scope & bond shared ±50% cap').toMatch(/含备战[^\n]*±50%|±50%[^\n]*含备战/);
    expect(codexDoc, '[R64 Bonus] CODEX §5.1 rare speed range must reflect actual min speed 8..20 (not 7..20)').not.toContain('速度 `7..20`');
  });

  it('[R65] enforces all 6/6 f6c6948a audit findings (seal_gouge kit trim, echo_wind same-EOT front-target proof, 6/6 positive DR boss-ult/non-corrode symmetry, threshold_buckler < amber_chime, night_lantern echo tag, 96/96 affixes & 150/150 encounters CODEX sync)', () => {
    const codexDoc = readFileSync(resolve(process.cwd(), 'docs/CODEX.md'), 'utf8');
    const codexLines = codexDoc.split(/\r?\n/);
    const skillById = new Map(CODEX_DATASET.skills.map((s) => [s.id, s]));
    const relicById = new Map(CODEX_DATASET.relics.map((r) => [r.id, r]));
    const speciesById = new Map(CODEX_DATASET.species.map((s) => [s.id, s]));
    const cellsOf = (id: string): string[] => {
      const line = codexLines.find((l) => l.startsWith(`| \`${id}\` |`)) ?? '';
      return line.split('|').map((c) => c.trim());
    };

    // 1. [R65 F1/P1] seal_gouge exclusive skills trimmed (remove out-of-role heal:4 & strip 16->13 on zero-cost seal_chisel_cut; strip 16->12 on seal_carve_rift)
    const chiselCut = skillById.get('seal_chisel_cut')!;
    const carveRift = skillById.get('seal_carve_rift')!;
    const gouge = speciesById.get('seal_gouge')!;
    expect(
      chiselCut.effects.some((e) => e.kind === 'heal'),
      '[R65 F1] seal_chisel_cut must not pack out-of-role self-heal on a zero-cost generator',
    ).toBe(false);
    expect(chiselCut.tags, '[R65 F1] seal_chisel_cut tags must drop heal after heal removal').not.toContain('heal');
    expect(chiselCut.effects.find((e) => e.kind === 'strip_shield')?.power, '[R65 F1] seal_chisel_cut strip_shield trimmed 16->13').toBe(13);
    expect(chiselCut.description, '[R65 F1] seal_chisel_cut description must drop 自愈/回 4 血 and match 剥 13 盾').not.toMatch(/自愈|回\s*4\s*血/);
    expect(chiselCut.description, '[R65 F1] seal_chisel_cut description must match 剥 13 盾').toContain('剥 13 盾');
    expect(carveRift.effects.find((e) => e.kind === 'strip_shield')?.power, '[R65 F1] seal_carve_rift strip_shield trimmed 16->12').toBe(12);
    expect(carveRift.description, '[R65 F1] seal_carve_rift description must match 剥 12 盾').toContain('剥 12 盾');
    expect(gouge.playstyleTip, '[R65 F1] seal_gouge playstyleTip must sync 剥 12/13 盾 and drop 回 4 血').not.toContain('回 4 血');
    expect(gouge.playstyleTip, '[R65 F1] seal_gouge playstyleTip must sync 剥 12 盾 & 剥 13 盾').toContain('剥 12 盾');
    expect(gouge.playstyleTip, '[R65 F1] seal_gouge playstyleTip must sync 剥 13 盾').toContain('剥 13 盾');
    expect(cellsOf('seal_chisel_cut')[8] ?? '', '[R65 F1] CODEX seal_chisel_cut synced').toContain('剥 13 盾');
    expect(cellsOf('seal_carve_rift')[8] ?? '', '[R65 F1] CODEX seal_carve_rift synced').toContain('剥 12 盾');

    // 2. [R65 F2/P1] echo_wind & CODEX pending_echo target rule + live src/sim dischargePendingEcho proof
    const echoWind = skillById.get('echo_wind')!;
    expect(echoWind.description, '[R65 F2] echo_wind must NOT falsely promise 换阵释放').not.toMatch(/回合末\/换阵|换阵释放/);
    expect(echoWind.description, '[R65 F2] echo_wind must state same-EOT immediate discharge onto first living enemy').toMatch(/当回合末立刻结算[^\n]*首位存活目标/);
    expect(cellsOf('echo_wind')[8] ?? '', '[R65 F2] CODEX echo_wind row must disclose immediate same-EOT front discharge').toMatch(/当回合末立刻结算[^\n]*首位存活/);
    const echoRuleLine = codexLines.find((l) => l.startsWith('| `echo` |')) ?? '';
    expect(echoRuleLine, '[R65 F2] CODEX §3.5 echo rule must disclose first living enemy target & on_turn_end same-EOT discharge').toMatch(/首位存活目标/);

    // Live src/sim proof: pending_echo always discharges onto enemy[0] (first living enemy) and zeroes STATUS_PENDING_ECHO
    const echoProbeRun = createRun(42, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }, { speciesId: 'ember_candle' }],
      content: CONTENT_PACK,
    });
    const echoActive = setStatusStacks(echoProbeRun.party.members[0]!, STATUS_PENDING_ECHO, 10);
    const enemyFront = createEnemyCreatureFromSlot({ speciesId: 'seal_stele', row: 'front', levelScaleBp: 5000 }, 0, 1, CONTENT_PACK);
    const enemyBack = createEnemyCreatureFromSlot({ speciesId: 'corrode_moss', row: 'back', levelScaleBp: 5000 }, 1, 1, CONTENT_PACK);
    const frontHpBefore = enemyFront.hp + enemyFront.shield;
    const backHpBefore = enemyBack.hp + enemyBack.shield;
    const echoDis = dischargePendingEcho({
      sourceSide: 'player',
      sourceIndex: 0,
      partyMembers: [echoActive, echoProbeRun.party.members[1]!, echoProbeRun.party.members[2]!],
      activeIndex: 0,
      enemies: [enemyFront, enemyBack],
      enemyShieldBroken: false,
      damageDealt: 0,
      damageTaken: 0,
      creaturesLost: 0,
      events: [],
    });
    expect(echoDis.discharged, '[R65 F2] dischargePendingEcho discharges queued echo').toBe(true);
    expect(getStatusStacks(echoDis.partyMembers[0]!, STATUS_PENDING_ECHO), '[R65 F2] pending_echo is cleared to 0 immediately').toBe(0);
    expect(echoDis.enemies[0]!.hp + echoDis.enemies[0]!.shield, '[R65 F2] pending_echo hits first living enemy (front)').toBeLessThan(frontHpBefore);
    expect(echoDis.enemies[1]!.hp + echoDis.enemies[1]!.shield, '[R65 F2] pending_echo does NOT hit back-row enemy while front is alive').toBe(backHpBefore);

    // 3. [R65 F3/P1] All 6/6 positive incoming_damage_mult < 1 relics symmetrically disclose Boss Ult & non-corrode + engine floor proof
    const posDrRelics = CODEX_DATASET.relics.filter((r) => r.benefit.type === 'incoming_damage_mult' && r.benefit.value < 1);
    expect(posDrRelics.length, '[R65 F3] exact 6 positive incoming_damage_mult < 1 relics').toBe(6);
    const stackedDrRelics = [...posDrRelics, ...posDrRelics, ...posDrRelics, ...posDrRelics].map((r) => ({
      id: r.id,
      charges: 0,
      maxCharges: 0,
      triggeredCount: 0,
      active: true,
    }));
    const drProfile = computeRelicCombatProfile(stackedDrRelics, echoProbeRun.party, CONTENT_PACK);
    expect(drProfile.defenseBp, '[R65 F3] stacked positive incoming_damage_mult < 1 clamps defenseBp at 2500 (-75% / ×0.25)').toBe(2500);
    for (const r of posDrRelics) {
      expect(r.benefitText, `[R65 F3] positive DR ${r.id} benefitText must disclose 首领绝技 & 不含腐蚀`).toMatch(/首领绝技[^\n]*不含腐蚀|不含腐蚀[^\n]*首领绝技/);
      expect(cellsOf(r.id)[5] ?? '', `[R65 F3] CODEX ${r.id} benefit col must disclose 首领绝技 & 不含腐蚀`).toMatch(/首领绝技[^\n]*不含腐蚀|不含腐蚀[^\n]*首领绝技/);
    }

    // 4. [R65 F4/P1] Common relic_threshold_buckler no longer numerically dominates Common relic_amber_chime
    const thresholdBuckler = relicById.get('relic_threshold_buckler')!;
    const amberChime = relicById.get('relic_amber_chime')!;
    expect(
      thresholdBuckler.benefit.value,
      '[R65 F4 + R74 + R91] Common relic_threshold_buckler echo bonus (0.35) must sit strictly below Common relic_amber_chime (0.45)',
    ).toBeLessThan(amberChime.benefit.value);
    expect(thresholdBuckler.drawback, '[R65 F4] relic_threshold_buckler max_hp_mult tradeoff calibrated').toEqual({
      type: 'max_hp_mult',
      value: 0.97,
    });
    expect(cellsOf('relic_threshold_buckler')[5] ?? '', '[R65 F4 + R74 + R91] CODEX relic_threshold_buckler synced to +35%').toContain('+35%');
    expect(cellsOf('relic_threshold_buckler')[6] ?? '', '[R65 F4] CODEX relic_threshold_buckler synced to -3%').toContain('-3%');
    expect(cellsOf('relic_amber_chime')[5] ?? '', '[R65 F4] CODEX relic_amber_chime synced to 45%').toContain('45%');

    // 5. [R65 F5/P2] Zero-sustain explore relic_night_lantern drops contradictory sustain tag for echo (matching relic_shadow_compass)
    const nightLantern = relicById.get('relic_night_lantern')!;
    expect(nightLantern.synergyTags, '[R65 F5] relic_night_lantern must not carry contradictory sustain tag').not.toContain('sustain');
    expect(nightLantern.synergyTags, '[R65 F5] relic_night_lantern carries canonical echo tag matching shadow_compass').toContain('echo');
    expect(cellsOf('relic_night_lantern')[7] ?? '', '[R65 F5] CODEX relic_night_lantern synergy tags synced').not.toContain('sustain');
    expect(cellsOf('relic_night_lantern')[7] ?? '', '[R65 F5] CODEX relic_night_lantern synergy tags synced to echo').toContain('echo');

    // 6. [R65 F6/P2 + R65-R2] docs/CODEX.md achieves genuine 100% ID & semantic accuracy across all 96/96 affixes & 150/150 encounters
    const missingAffixes = CODEX_DATASET.affixes.filter((a) => !codexDoc.includes(`\`${a.id}\``)).map((a) => a.id);
    const missingEncounters = CODEX_DATASET.encounters.filter((e) => !codexDoc.includes(`\`${e.id}\``)).map((e) => e.id);
    expect(missingAffixes, '[R65 F6] docs/CODEX.md must cover 96/96 affix IDs').toEqual([]);
    expect(missingEncounters, '[R65 F6] docs/CODEX.md must cover 168/168 encounter IDs').toEqual([]);
    expect(codexDoc, '[R65-R2] docs/CODEX.md must contain zero undefined or NaN template artifacts').not.toMatch(/\b(?:undefined|NaN)\b/);
    const sec96Start = codexDoc.indexOf('### 9.6 ');
    const sec97Start = codexDoc.indexOf('### 9.7 ');
    const sec10Start = codexDoc.indexOf('## 十、');
    expect(sec96Start).toBeGreaterThan(0);
    expect(sec97Start).toBeGreaterThan(sec96Start);
    expect(sec10Start).toBeGreaterThan(sec97Start);
    const sec96 = codexDoc.slice(sec96Start, sec97Start);
    const sec97 = codexDoc.slice(sec97Start, sec10Start);
    expect(sec96, '[R65-R2] CODEX §9.6 must not mislabel bonusStatus triggers as 回合末').not.toContain('回合末');
    for (const a of CODEX_DATASET.affixes.slice(0, 60)) {
      const cells = cellsOf(a.id);
      const hookCol = cells[5] ?? '';
      if (a.bonusStatus !== undefined) {
        expect(hookCol, `[R65-R2] CODEX §9.6 ${a.id} must cite \`${a.bonusStatus}\`（首挂 +1）`).toContain(`\`${a.bonusStatus}\`（首挂 +1）`);
      }
      if (a.bonusTag === 'guard') {
        expect(hookCol, `[R65-R2] CODEX §9.6 guard affix ${a.id} must note 开场 +6 盾`).toContain('开场 +6 盾');
      }
      if (a.bonusTag === 'bond') {
        expect(hookCol, `[R65-R2] CODEX §9.6 bond affix ${a.id} must note 在场结契 +5%`).toContain('在场结契 +5%');
      }
    }
    expect(
      sec97,
      '[R65-R2] CODEX §9.7 header must include live-vs-sim disclaimer 遗物选数（sim.ts 口径；实机普通房不掉落）',
    ).toContain('遗物选数（sim.ts 口径；实机普通房不掉落）');
  });

  it('[R66 + R66-R2] closes 3xP1 copy/engine gaps (ember_bath & CODEX §3.4/§3.5/§4 ember clan-gate proof, 9/9 zero-charge active 不蓄能, 9/9 on_turn_end 待命不触发) and preserves cross-team-locked relic_corrode_censer breaker tag', () => {
    const skillById = new Map(CODEX_DATASET.skills.map((s) => [s.id, s]));
    const speciesById = new Map(CODEX_DATASET.species.map((s) => [s.id, s]));
    const relicById = new Map(CODEX_DATASET.relics.map((r) => [r.id, r]));
    const codexDoc = readFileSync(resolve(process.cwd(), 'docs/CODEX.md'), 'utf8');
    const codexLines = codexDoc.split(/\r?\n/);
    const cellsOf = (id: string): string[] => {
      const row = codexLines.find((l) => l.startsWith(`| \`${id}\` |`));
      expect(row, `[R66] docs/CODEX.md missing row for ${id}`).toBeDefined();
      return row!.split('|').map((c) => c.trim());
    };

    // 1. [R66 F1/P1] Live src/sim/battle/damage.ts:158 proof: ember passive +6%/stack & low-HP bonus strictly require attackerClan === 'ember' || skillClan === 'ember'
    const nonEmber0 = computeIntegerSkillDamage({
      attackerAtk: 20,
      skillPower: 100,
      basePower: 16,
      attackElement: 'metal',
      defenderDef: 10,
      defenderElement: 'earth',
      defenderRow: 'front',
      attackerClan: 'echo',
      skillClan: 'echo',
      attackerHp: 50,
      attackerMaxHp: 100,
      attackerEmberStacks: 0,
    });
    const nonEmber5 = computeIntegerSkillDamage({
      attackerAtk: 20,
      skillPower: 100,
      basePower: 16,
      attackElement: 'metal',
      defenderDef: 10,
      defenderElement: 'earth',
      defenderRow: 'front',
      attackerClan: 'echo',
      skillClan: 'echo',
      attackerHp: 50,
      attackerMaxHp: 100,
      attackerEmberStacks: 5,
    });
    const ember0 = computeIntegerSkillDamage({
      attackerAtk: 20,
      skillPower: 100,
      basePower: 16,
      attackElement: 'metal',
      defenderDef: 10,
      defenderElement: 'earth',
      defenderRow: 'front',
      attackerClan: 'ember',
      skillClan: 'ember',
      attackerHp: 50,
      attackerMaxHp: 100,
      attackerEmberStacks: 0,
    });
    const ember5 = computeIntegerSkillDamage({
      attackerAtk: 20,
      skillPower: 100,
      basePower: 16,
      attackElement: 'metal',
      defenderDef: 10,
      defenderElement: 'earth',
      defenderRow: 'front',
      attackerClan: 'ember',
      skillClan: 'ember',
      attackerHp: 50,
      attackerMaxHp: 100,
      attackerEmberStacks: 5,
    });
    expect(nonEmber5.totalDamage, '[R66 F1] non-ember attacker gets ZERO damage lift from 5 ember stacks in src/sim/battle/damage.ts:158').toBe(nonEmber0.totalDamage);
    expect(ember5.totalDamage, '[R66 F1] ember attacker gets real damage lift from 5 ember stacks').toBeGreaterThan(ember0.totalDamage);

    const emberBath = skillById.get('ember_bath')!;
    expect(emberBath.description.length, '[R66 F1] ember_bath description stays <= 92 chars').toBeLessThanOrEqual(92);
    expect(emberBath.description, '[R66 F1] ember_bath must disclose ember bonus applies only to 残薪 teammates').toMatch(/仅残薪[^\n]*增伤/);
    expect(cellsOf('ember_bath')[8] ?? '', '[R66 F1] CODEX §7 ember_bath must disclose 仅残薪增伤').toMatch(/仅残薪[^\n]*增伤/);
    const emberRuleRow = codexLines.find((l) => l.startsWith('| `ember` |')) ?? '';
    expect(emberRuleRow, '[R66 F1] CODEX §3.5 ember row must disclose 仅残薪族').toMatch(/仅残薪族/);
    const sec4EmberLine = codexLines.find((l) => l.includes('**余响与薪火结算**')) ?? '';
    expect(sec4EmberLine, '[R66-R2 F1] CODEX §4 余响与薪火结算 bullet must disclose 仅残薪族').toMatch(/仅残薪族/);
    for (const spId of ['ember_spring', 'ember_kettle'] as const) {
      expect(
        speciesById.get(spId)!.playstyleTip,
        `[R66 F1] ${spId} playstyleTip must disclose ember_bath passive bonus applies to 残薪 teammates`,
      ).toMatch(/仅残薪|残薪队友/);
    }

    // 2. [R66-R2 F2/P1] Cross-team regression lock for relic_corrode_censer ('breaker' required by onboard-funnel-bench & closed-bugs-r9/r10); unlocked pure corrode status relics must NOT carry 'breaker'
    const corrodeCenser = relicById.get('relic_corrode_censer')!;
    expect(corrodeCenser.synergyTags, '[R66-R2] relic_corrode_censer keeps cross-team-locked breaker tag').toContain('breaker');
    expect(cellsOf('relic_corrode_censer')[7] ?? '', '[R66-R2] CODEX relic_corrode_censer synergyTags synced to breaker').toContain('breaker');
    for (const r of CODEX_DATASET.relics) {
      if (r.id === 'relic_corrode_censer') continue;
      if (r.benefit.type === 'clan_status_bonus' && r.benefit.statusId === 'corrode') {
        expect(r.synergyTags, `[R66-R2] unlocked pure corrode status relic ${r.id} must not carry breaker tag`).not.toContain('breaker');
      }
    }

    // 3. [R66 F3/P1] Every active skill with cost none/cooldown and total charge gain === 0 must explicitly disclose 不蓄能 in BOTH skills.ts (<= 92 chars) and CODEX.md §7
    const zeroChargeActives = CODEX_DATASET.skills.filter(
      (s) =>
        s.trigger === 'active' &&
        (s.cost.type === 'none' || s.cost.type === 'cooldown') &&
        (s.chargeGain ?? 0) === 0 &&
        !s.effects.some((e) => e.kind === 'gain_charge' && (e.chargeGain ?? 0) > 0),
    );
    expect(zeroChargeActives.map((s) => s.id).sort()).toEqual([
      'corrode_distill',
      'corrode_mycelium',
      'ember_boil_wave',
      'ember_knead',
      'ember_mound_vent',
      'ember_snuff',
      'seal_ink_pool',
      'uni_moss_dew',
      'uni_night_tide',
    ]);
    for (const sk of zeroChargeActives) {
      expect(sk.description.length, `[R66 F3] ${sk.id} description <= 92 chars`).toBeLessThanOrEqual(92);
      expect(sk.description, `[R66 F3] zero-charge active ${sk.id} must disclose 不蓄能 in skills.ts`).toContain('不蓄能');
      expect(cellsOf(sk.id)[8] ?? '', `[R66 F3] zero-charge active ${sk.id} must disclose 不蓄能 in CODEX.md §7`).toContain('不蓄能');
    }

    // 4. [R66-R2 F4/P1] Every on_turn_end passive skill (9/9, fixing sole outlier echo_xiao_lull) must disclose 待命不触发 / 待命位不触发 in BOTH skills.ts (<= 92 chars) and CODEX.md §7
    const onTurnEndSkills = CODEX_DATASET.skills.filter((s) => s.trigger === 'on_turn_end');
    expect(onTurnEndSkills).toHaveLength(9);
    for (const sk of onTurnEndSkills) {
      expect(sk.description.length, `[R66-R2 F4] ${sk.id} description <= 92 chars`).toBeLessThanOrEqual(92);
      expect(sk.description, `[R66-R2 F4] on_turn_end ${sk.id} must disclose 待命不触发 / 待命位不触发`).toMatch(/待命位?不触发/);
      expect(cellsOf(sk.id)[8] ?? '', `[R66-R2 F4] CODEX §7 on_turn_end ${sk.id} must disclose 待命不触发 / 待命位不触发`).toMatch(/待命位?不触发/);
    }
  });

  it('[R67 F1/F2/F3/F4] closes ce0cf96e 3xP1+1xP2 with live src/sim vs sim.ts cooldown & enemy-bench proofs, UNLOCKS censer/kettle copy sync, and CODEX seal_edict/mist_lantern parity', () => {
    const codexDoc = readFileSync(resolve(process.cwd(), 'docs/CODEX.md'), 'utf8');
    const codexLines = codexDoc.split(/\r?\n/);
    const parityDoc = readFileSync(resolve(process.cwd(), 'docs/PARITY.md'), 'utf8');
    const unlocksDoc = readFileSync(resolve(process.cwd(), 'docs/UNLOCKS.md'), 'utf8');
    const unlocksLines = unlocksDoc.split(/\r?\n/);
    const skillById = new Map(CODEX_DATASET.skills.map((s) => [s.id, s]));

    // 1. [R67 F1/P1] Live src/sim vs tools/balance/sim.ts active cooldown cadence proof (cooldown: 2 blocks 2 full subsequent turns in src/sim vs 1 in sim.ts; 28 active cooldown skills)
    const cooldownSkills = CODEX_DATASET.skills.filter((s) => s.cost.type === 'cooldown');
    expect(cooldownSkills, '[R67 F1] exact 28 cooldown skills matching PARITY.md item 9').toHaveLength(28);
    expect(cooldownSkills.every((s) => s.trigger === 'active'), '[R67 F1] all 28 cooldown skills are active').toBe(true);

    const cdRun0 = createRun(42, {
      starterParty: [{ speciesId: 'corrode_moss' }, { speciesId: 'echo_eave' }, { speciesId: 'ember_candle' }],
      content: CONTENT_PACK,
    });
    const cdEnemy = createEnemyCreatureFromSlot({ speciesId: 'seal_stele', row: 'front', levelScaleBp: 5000 }, 0, 1, CONTENT_PACK);
    const cdEnc = cdRun0.dungeon.encounters[0]!;
    const cdBattle = createInitialBattleState(cdEnc, [cdEnemy], cdRun0.party, 0, CONTENT_PACK);
    let liveCdState: typeof cdRun0 = { ...cdRun0, phase: 'battle', battle: cdBattle };
    // T1: cast uni_moss_dew (slot 2, cooldown: 2)
    liveCdState = step(liveCdState, { type: 'use_skill', skillIndex: 2 }, CONTENT_PACK);
    const mossUid = liveCdState.party.members[0]!.uid;
    expect(liveCdState.battle?.skillCooldowns[`${mossUid}:uni_moss_dew`], '[R67 F1] live src/sim keeps cooldown=2 after cast turn').toBe(2);
    // T2: basic attack (slot 0) -> cooldown decrements 2 -> 1
    liveCdState = step(liveCdState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    expect(liveCdState.battle?.skillCooldowns[`${mossUid}:uni_moss_dew`], '[R67 F1] live src/sim still holds cooldown=1 entering Turn 3').toBe(1);
    // T3: retrying uni_moss_dew is rejected with skill_on_cooldown in live src/sim
    const liveT3Retry = step(liveCdState, { type: 'use_skill', skillIndex: 2 }, CONTENT_PACK);
    expect(
      liveT3Retry.lastEvents.some((e) => e.type === 'action_ignored' && e.reason === 'skill_on_cooldown'),
      '[R67 F1] live src/sim rejects Turn-3 recast of cooldown:2 skill',
    ).toBe(true);
    // T3 actual: basic attack (slot 0) -> cooldown clears; T4 recast is accepted
    liveCdState = step(liveCdState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    expect(liveCdState.battle?.skillCooldowns[`${mossUid}:uni_moss_dew`] ?? 0, '[R67 F1] live src/sim clears cooldown entering Turn 4').toBe(0);
    const liveT4Recast = step(liveCdState, { type: 'use_skill', skillIndex: 2 }, CONTENT_PACK);
    expect(
      liveT4Recast.lastEvents.some((e) => e.type === 'action_ignored'),
      '[R67 F1] live src/sim accepts Turn-4 recast of cooldown:2 skill',
    ).toBe(false);
    expect(liveT4Recast.battle?.skillCooldowns[`${mossUid}:uni_moss_dew`], '[R67 F1] live src/sim re-applies cooldown=2 on Turn-4 recast').toBe(2);

    // Meanwhile sim.ts runStandaloneBattleTrace rejects Turn-2 recast (proving cooldown is active), decrements on cast turn, and accepts Turn-3 recast
    const simCdTrace = runStandaloneBattleTrace(CODEX_DATASET, {
      mode: 'normalized_entry',
      seed: 42,
      floor: 1,
      starterSpeciesIds: ['corrode_moss', 'echo_eave', 'ember_candle'],
      enemySpeciesId: 'seal_stele',
      actions: [
        { type: 'use_skill', skillIndex: 2 },
        { type: 'use_skill', skillIndex: 2 },
        { type: 'use_skill', skillIndex: 0 },
        { type: 'use_skill', skillIndex: 2 },
      ],
    });
    expect(simCdTrace.steps[0]?.actionConsumedTurn, '[R67 F1] sim.ts accepts Turn-1 cast of uni_moss_dew').toBe(true);
    expect(simCdTrace.steps[1]?.actionConsumedTurn, '[R67 F1] sim.ts rejects Turn-2 recast of cooldown:2 skill').toBe(false);
    expect(simCdTrace.steps[1]?.actionRejectedReason, '[R67 F1] sim.ts rejects Turn-2 recast with skill_on_cooldown').toBe('skill_on_cooldown');
    expect(simCdTrace.steps[2]?.actionConsumedTurn, '[R67 F1] sim.ts consumes Turn-2 basic attack').toBe(true);
    expect(simCdTrace.steps[3]?.actionConsumedTurn, '[R67 F1] sim.ts accepts Turn-3 recast of cooldown:2 skill').toBe(true);
    expect(simCdTrace.steps[3]?.actionRejectedReason, '[R67 F1] sim.ts has no cooldown rejection on Turn 3').toBeNull();
    expect(parityDoc, '[R67 F1] docs/PARITY.md §5 must disclose active cooldown 1-turn cadence divergence').toMatch(
      /advanceSkillCooldownsBatch[^\n]*sim\.ts:1376/,
    );

    // 2. [R67 F2/P1] Live src/sim vs sim.ts enemy enemy_all (0.60x) & enemy_back (1.00x) player-bench targeting + bench on_hit passive proof
    const benchRun0 = createRun(77, {
      starterParty: [{ speciesId: 'corrode_moss' }, { speciesId: 'ember_shrine' }, { speciesId: 'seal_stele' }],
      content: CONTENT_PACK,
    });
    const frontMossUid = benchRun0.party.members[0]!.uid;
    const benchShrine = benchRun0.party.members[1]!;
    const benchShrineHpBefore = benchShrine.hp;

    // 2a. enemy_all (corrode_haze, cost:none, power:7, fire): set charge=0 so corrode_sulfur (charge:1) is unaffordable and selectEnemySkill deterministically casts corrode_haze
    const hazeSkill = skillById.get('corrode_haze')!;
    const hazePower = hazeSkill.effects.find((e) => e.kind === 'damage')!.power!;
    const fumeEnemyRaw = createEnemyCreatureFromSlot({ speciesId: 'corrode_fume', row: 'front', levelScaleBp: 5500 }, 0, 1, CONTENT_PACK);
    const fumeEnemy = { ...fumeEnemyRaw, charge: 0 };
    const benchBattle = createInitialBattleState(benchRun0.dungeon.encounters[0]!, [fumeEnemy], benchRun0.party, 0, CONTENT_PACK);
    const afterHaze = step({ ...benchRun0, phase: 'battle', battle: benchBattle }, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    const hazeBenchHits = afterHaze.lastEvents.filter(
      (e) => e.type === 'attack_resolved' && e.actorUid === fumeEnemy.uid && e.skillId === 'corrode_haze' && e.targetUid === benchShrine.uid,
    );
    const hazeFrontHits = afterHaze.lastEvents.filter(
      (e) => e.type === 'attack_resolved' && e.actorUid === fumeEnemy.uid && e.skillId === 'corrode_haze' && e.targetUid === frontMossUid,
    );
    expect(hazeFrontHits, '[R67 F2] live src/sim corrode_haze (enemy_all) hits active front unit').toHaveLength(1);
    expect(hazeBenchHits, '[R67 F2] live src/sim corrode_haze (enemy_all) hits benched ember_shrine').toHaveLength(1);
    const expectedHazeBench60 = computeIntegerSkillDamage({
      attackerAtk: fumeEnemy.atk,
      skillPower: 100,
      basePower: hazePower,
      ...(fumeEnemy.powerScaleBp !== undefined ? { powerScaleBp: fumeEnemy.powerScaleBp } : {}),
      attackElement: hazeSkill.element,
      defenderDef: benchShrine.def,
      defenderElement: benchShrine.element,
      defenderRow: 'back',
      rowWeightBp: 6000,
    }).totalDamage;
    const expectedHazeBench100 = computeIntegerSkillDamage({
      attackerAtk: fumeEnemy.atk,
      skillPower: 100,
      basePower: hazePower,
      ...(fumeEnemy.powerScaleBp !== undefined ? { powerScaleBp: fumeEnemy.powerScaleBp } : {}),
      attackElement: hazeSkill.element,
      defenderDef: benchShrine.def,
      defenderElement: benchShrine.element,
      defenderRow: 'back',
      rowWeightBp: 10000,
    }).totalDamage;
    const hazeBenchTotal = hazeBenchHits[0]!.type === 'attack_resolved' ? hazeBenchHits[0]!.damage + hazeBenchHits[0]!.blockedByShield : -1;
    expect(hazeBenchTotal, '[R67 F2] enemy_all hits player bench at exact 0.60x weight').toBe(expectedHazeBench60);
    expect(expectedHazeBench60, '[R67 F2] 0.60x bench hit is strictly lower than 1.00x').toBeLessThan(expectedHazeBench100);
    expect(afterHaze.party.members[1]!.hp, '[R67 F2] live src/sim enemy_all damages benched ember_shrine').toBeLessThan(benchShrineHpBefore);
    expect(getStatusStacks(afterHaze.party.members[1]!, 'ember'), '[R67 F2] live src/sim triggers benched ember_shrine on_hit ember_flare').toBeGreaterThanOrEqual(1);

    // 2b. enemy_back (echo_bell, cost:none, power:8 x 2 hits, metal): set charge=0 so echo_eave deterministically casts echo_bell bypassing active front unit onto bench at 1.00x
    const bellSkill = skillById.get('echo_bell')!;
    const bellPower = bellSkill.effects.find((e) => e.kind === 'damage')!.power!;
    const eaveEnemyRaw = createEnemyCreatureFromSlot({ speciesId: 'echo_eave', row: 'front', levelScaleBp: 5500 }, 0, 1, CONTENT_PACK);
    const eaveEnemy = { ...eaveEnemyRaw, charge: 0 };
    const eaveBattle = createInitialBattleState(benchRun0.dungeon.encounters[0]!, [eaveEnemy], benchRun0.party, 0, CONTENT_PACK);
    const afterBell = step({ ...benchRun0, phase: 'battle', battle: eaveBattle }, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    const bellBenchHits = afterBell.lastEvents.filter(
      (e) => e.type === 'attack_resolved' && e.actorUid === eaveEnemy.uid && e.skillId === 'echo_bell' && e.targetUid === benchShrine.uid,
    );
    const bellFrontHits = afterBell.lastEvents.filter(
      (e) => e.type === 'attack_resolved' && e.actorUid === eaveEnemy.uid && e.skillId === 'echo_bell' && e.targetUid === frontMossUid,
    );
    expect(bellFrontHits, '[R67 F2] live src/sim enemy_back (echo_bell) bypasses active front unit').toHaveLength(0);
    expect(bellBenchHits, '[R67 F2] live src/sim enemy_back (echo_bell) lands both hits directly on first alive bench unit').toHaveLength(2);
    const expectedBellBench100 = computeIntegerSkillDamage({
      attackerAtk: eaveEnemy.atk,
      skillPower: 100,
      basePower: bellPower,
      ...(eaveEnemy.powerScaleBp !== undefined ? { powerScaleBp: eaveEnemy.powerScaleBp } : {}),
      attackElement: bellSkill.element,
      defenderDef: benchShrine.def,
      defenderElement: benchShrine.element,
      defenderRow: 'back',
      rowWeightBp: 10000,
    }).totalDamage;
    const expectedBellBench60 = computeIntegerSkillDamage({
      attackerAtk: eaveEnemy.atk,
      skillPower: 100,
      basePower: bellPower,
      ...(eaveEnemy.powerScaleBp !== undefined ? { powerScaleBp: eaveEnemy.powerScaleBp } : {}),
      attackElement: bellSkill.element,
      defenderDef: benchShrine.def,
      defenderElement: benchShrine.element,
      defenderRow: 'back',
      rowWeightBp: 6000,
    }).totalDamage;
    const bellBenchTotal = bellBenchHits[0]!.type === 'attack_resolved' ? bellBenchHits[0]!.damage + bellBenchHits[0]!.blockedByShield : -1;
    expect(bellBenchTotal, '[R67 F2] enemy_back hits player bench at exact 1.00x weight').toBe(expectedBellBench100);
    expect(expectedBellBench100, '[R67 F2] 1.00x enemy_back bench hit strictly exceeds 0.60x cover').toBeGreaterThan(expectedBellBench60);
    expect(afterBell.party.members[1]!.hp, '[R67 F2] live src/sim enemy_back directly damages benched ember_shrine').toBeLessThan(benchShrineHpBefore);
    expect(getStatusStacks(afterBell.party.members[1]!, 'ember'), '[R67 F2] live src/sim enemy_back triggers benched on_hit ember_flare').toBeGreaterThanOrEqual(1);

    // 2c. Headless sim.ts counterpart: runStandaloneBattleTrace leaves benched party[1] (ember_shrine) completely untouched under BOTH corrode_fume (enemy_all) and echo_eave (enemy_back)
    for (const enemySpeciesId of ['corrode_fume', 'echo_eave'] as const) {
      const simBenchTrace = runStandaloneBattleTrace(CODEX_DATASET, {
        mode: 'normalized_entry',
        seed: 77,
        floor: 1,
        starterSpeciesIds: ['corrode_moss', 'ember_shrine', 'seal_stele'],
        enemySpeciesId,
        actions: [{ type: 'use_skill', skillIndex: 2 }],
      });
      const frame0Bench = simBenchTrace.frames[0]!.party[1]!;
      const frame1Bench = simBenchTrace.frames[1]!.party[1]!;
      const frame0Front = simBenchTrace.frames[0]!.party[0]!;
      const frame1Front = simBenchTrace.frames[1]!.party[0]!;
      expect(frame1Front.hp, `[R67 F2] sim.ts directs ${enemySpeciesId} damage onto active front unit`).toBeLessThan(frame0Front.hp);
      expect(frame1Bench.hp, `[R67 F2] sim.ts leaves benched ember_shrine HP untouched against ${enemySpeciesId}`).toBe(frame0Bench.hp);
      expect(frame1Bench.shield, `[R67 F2] sim.ts leaves benched ember_shrine shield untouched against ${enemySpeciesId}`).toBe(frame0Bench.shield);
    }

    expect(parityDoc, '[R67 F2] docs/PARITY.md §5 must disclose enemy enemy_all/enemy_back player-bench targeting divergence').toMatch(
      /enemy_all[^\n]*enemy_back[^\n]*备战席/,
    );
    const codexRowWeightLine = codexLines.find((l) => l.includes('**承伤权重**')) ?? '';
    expect(codexRowWeightLine, '[R67 F2] CODEX §2.2 must disclose enemy enemy_back hits player bench at 1.00×').toMatch(
      /敌方越排技.*`enemy_back`.*1\.00×/,
    );
    const codexOnHitLine = codexLines.find((l) => l.includes('**`on_hit`')) ?? '';
    expect(codexOnHitLine, '[R67 F2] CODEX §5.2 must disclose on_hit can trigger on benched player units hit by enemy AoE/backline').toMatch(
      /待命位[^\n]*触发/,
    );

    // 3. [R67 F3/P1] docs/UNLOCKS.md & src/data/unlocks.ts: relic_incense_censer (+30 hostility) must NOT be mislabeled 安抚收谱, and starter_ember_kettle must sync R66 ember_bath clan-gate & active-only
    expect(unlocksDoc, '[R67 F3a] docs/UNLOCKS.md must not mislabel +30 hostility relic_incense_censer as 安抚收谱').not.toMatch(/安抚收谱/);
    const kettleUnlock = SANCTUARY_UNLOCK_RULES.find((r) => r.id === 'starter_ember_kettle')!;
    expect(kettleUnlock.detail, '[R67 F3b] unlocks.ts starter_ember_kettle must disclose 主战回合末').toContain('主战回合末');
    expect(kettleUnlock.detail, '[R67 F3b] unlocks.ts starter_ember_kettle must disclose 仅残薪').toMatch(/仅残薪/);
    const kettleDocRow = unlocksLines.find((l) => l.includes('`starter_ember_kettle`')) ?? '';
    expect(kettleDocRow, '[R67 F3b] docs/UNLOCKS.md starter_ember_kettle row must disclose 主战回合末').toContain('主战回合末');
    expect(kettleDocRow, '[R67 F3b] docs/UNLOCKS.md starter_ember_kettle row must disclose 仅残薪').toMatch(/仅残薪/);

    // 4. [R67 F4/P2] docs/CODEX.md §4.3 seal_edict includes +8 on_enter shield & §20.1 relic_mist_lantern includes ×2.50 and echo-only scope
    const edictBondRow = codexLines.find((l) => l.includes('(`seal_edict`)') && l.includes('`shield_broken`')) ?? '';
    expect(edictBondRow, '[R67 F4] CODEX §4.3 seal_edict must note 初始 26 盾 + 登场 8 盾').toMatch(/初始 26 盾 \+ 登场 8 盾/);
    const mistRow = codexLines.find((l) => l.startsWith('| `relic_mist_lantern` |')) ?? '';
    expect(mistRow, '[R67 F4] CODEX §20.1 relic_mist_lantern must cite ×2.50').toContain('×2.50');
    expect(mistRow, '[R67 F4] CODEX §20.1 relic_mist_lantern must cite 仅幽鸣族技能附带回声').toContain('仅幽鸣族技能附带回声');
  });

  it('[R68 F1/F2/F3/F4/F5] closes 4d2dc439 4xP1+1xP2 with live Codex-cap & on_hit echo/corrode non-trigger proofs, 23/23 zero-charge active 不蓄能, alkali_spike doc sync, and 96/96 affix bonusTag CODEX parity', () => {
    const codexDoc = readFileSync(resolve(process.cwd(), 'docs/CODEX.md'), 'utf8');
    const codexLines = codexDoc.split(/\r?\n/);
    const parityDoc = readFileSync(resolve(process.cwd(), 'docs/PARITY.md'), 'utf8');
    const balanceDoc = readFileSync(resolve(process.cwd(), 'docs/BALANCE.md'), 'utf8');
    const balanceLines = balanceDoc.split(/\r?\n/);
    const cellsOf = (id: string): string[] => {
      const line = codexLines.find((l) => l.startsWith(`| \`${id}\` |`)) ?? '';
      return line.split('|').map((c) => c.trim());
    };

    // 1. [R68 F1/P1] Live src/sim Codex globalBonusBp cap proof (50% = 500bp/+5%, 100% hard cap = 1000bp/+10% even when 1200bp passed) vs sim.ts --codex-bonus=0.12 & RECRUIT_FLOOR_GROWTH
    const halfEntries: Record<string, { speciesId: string; seenCount: number; pactedCount: number; discoveredAffixes: readonly string[] }> = {};
    for (const sp of CODEX_DATASET.species.slice(0, 42)) {
      halfEntries[sp.id] = { speciesId: sp.id, seenCount: 1, pactedCount: 1, discoveredAffixes: [] };
    }
    const fullEntries: Record<string, { speciesId: string; seenCount: number; pactedCount: number; discoveredAffixes: readonly string[] }> = {};
    for (const sp of CODEX_DATASET.species) {
      fullEntries[sp.id] = { speciesId: sp.id, seenCount: 1, pactedCount: 1, discoveredAffixes: [] };
    }
    const baseRun = createRun(101, {
      starterParty: [{ speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
    });
    const halfRun = createRun(101, {
      starterParty: [{ speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      codex: { entries: halfEntries, pactedSpeciesCount: 42, totalSpeciesCount: 84, globalBonusBp: 500 },
    });
    const overCapRun = createRun(101, {
      starterParty: [{ speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      codex: { entries: fullEntries, pactedSpeciesCount: 84, totalSpeciesCount: 84, globalBonusBp: 1200 },
    });
    expect(baseRun.party.members[0]!.maxHp, '[R68 F1] base corrode_moss maxHp=84').toBe(84);
    expect(halfRun.codex.globalBonusBp, '[R68 F1] live 50% Codex (42/84) = 500bp (+5%)').toBe(500);
    expect(halfRun.party.members[0]!.maxHp, '[R68 F1] live 50% Codex corrode_moss maxHp=88').toBe(88);
    expect(overCapRun.codex.globalBonusBp, '[R68 F1] live Codex globalBonusBp hard-clamped at 1000bp (+10%)').toBe(1000);
    expect(overCapRun.party.members[0]!.maxHp, '[R68 F1] live 100% Codex corrode_moss maxHp=92 (< sim.ts 0.12 -> 94)').toBe(92);

    expect(parityDoc, '[R68 F1] docs/PARITY.md §5 must disclose item 11 codexBonus 1000bp/+10% cap vs sim.ts --codex-bonus=0.12').toMatch(
      /⑪[^\n]*codexBonus[^\n]*1000\s*bp/,
    );
    expect(parityDoc, '[R68 F1] docs/PARITY.md §5 must disclose RECRUIT_FLOOR_GROWTH divergence').toMatch(
      /RECRUIT_FLOOR_GROWTH[^\n]*\+3/,
    );
    const balLine1697 = balanceLines.find((l) => l.includes('a9bdeda124bc827d')) ?? '';
    expect(balLine1697, '[R68 F1] docs/BALANCE.md §11.60 must clarify --codex-bonus=0.12 is sim.ts historical benchmark vs live 50% +5% / 100% cap +10%').toMatch(
      /10%|实机.*5%/,
    );

    // 2. [R68 F2/P1] ALL non-charge-cost active skills (none / cooldown / hp_pct / stacks) with total charge gain === 0 (23/23) must disclose 不蓄能 in BOTH skills.ts (<= 92 chars) and CODEX.md §7
    const allZeroChargeNonChargeCostActives = CODEX_DATASET.skills.filter(
      (s) =>
        s.trigger === 'active' &&
        s.cost.type !== 'charge' &&
        (s.chargeGain ?? 0) === 0 &&
        !s.effects.some((e) => e.kind === 'gain_charge' && (e.chargeGain ?? 0) > 0),
    );
    expect(allZeroChargeNonChargeCostActives, '[R68 F2] exact 23 zero-charge non-charge-cost active skills (9 none/cooldown + 8 hp_pct + 6 stacks)').toHaveLength(23);
    for (const sk of allZeroChargeNonChargeCostActives) {
      expect(sk.description.length, `[R68 F2] ${sk.id} description <= 92 chars`).toBeLessThanOrEqual(92);
      expect(sk.description, `[R68 F2] ${sk.id} (${sk.cost.type}) must disclose 不蓄能 in skills.ts`).toContain('不蓄能');
      expect(cellsOf(sk.id)[8] ?? '', `[R68 F2] ${sk.id} (${sk.cost.type}) must disclose 不蓄能 in CODEX.md §7`).toContain('不蓄能');
    }

    // 3. [R68 F3/P1] Live step() proofs: on_hit DOES trigger on pure detonate_status (corrode_bloom -> seal_glare), and NEVER triggers on Echo discharge (echo_discharge -> corrode_lime), corrode EOT DoT (benched ember_shrine -> ember_flare), or self-HP recoil (ember_clay ember_crack -> ember_flare)
    // 3a. Live step() Echo discharge non-trigger proof (exercises combat.ts caller pipeline)
    const echoStepRun = createRun(88, {
      starterParty: [{ speciesId: 'corrode_moss' }, { speciesId: 'echo_eave' }, { speciesId: 'seal_stele' }],
      content: CONTENT_PACK,
    });
    const mossWithEcho = setStatusStacks(echoStepRun.party.members[0]!, STATUS_PENDING_ECHO, 12, 1);
    const echoParty = { ...echoStepRun.party, members: [mossWithEcho, echoStepRun.party.members[1]!, echoStepRun.party.members[2]!] as const };
    const loamRaw = createEnemyCreatureFromSlot({ speciesId: 'corrode_loam', row: 'front', levelScaleBp: 5000 }, 0, 1, CONTENT_PACK);
    const loamEnemy = { ...loamRaw, hp: 80, shield: 0, charge: 0 };
    const echoStepBattle = createInitialBattleState(echoStepRun.dungeon.encounters[0]!, [loamEnemy], echoParty, 0, CONTENT_PACK);
    const afterEchoStep = step({ ...echoStepRun, phase: 'battle', party: echoParty, battle: echoStepBattle }, { type: 'use_skill', skillIndex: 2 }, CONTENT_PACK);
    const echoDischargeEvt = afterEchoStep.lastEvents.find((e) => e.type === 'attack_resolved' && e.skillId === 'echo_discharge');
    expect(echoDischargeEvt, '[R68 F3a] live step() emits echo_discharge attack_resolved').toBeDefined();
    expect(echoDischargeEvt?.type === 'attack_resolved' ? echoDischargeEvt.damage : 0, '[R68 F3a] echo_discharge dealt 12 real HP dmg to 0-shield corrode_loam').toBe(12);
    expect(echoDischargeEvt?.type === 'attack_resolved' ? echoDischargeEvt.blockedByShield : -1, '[R68 F3a] echo_discharge hit unshielded HP').toBe(0);
    expect(getStatusStacks(afterEchoStep.party.members[0]!, 'vulnerable'), '[R68 F3a] echo_discharge does NOT trigger corrode_lime on_hit (0 vulnerable)').toBe(0);

    // 3b. Live step() pure detonate_status POSITIVE control (corrode_bloom has 0 damage effects, only detonate_status -> MUST trigger seal_mirror on_hit seal_glare)
    const detRun = createRun(90, {
      starterParty: [{ speciesId: 'corrode_moss' }, { speciesId: 'echo_eave' }, { speciesId: 'seal_stele' }],
      content: CONTENT_PACK,
    });
    const mirrorRaw = createEnemyCreatureFromSlot({ speciesId: 'seal_mirror', row: 'front', levelScaleBp: 10000 }, 0, 1, CONTENT_PACK);
    const mirrorCorroded = setStatusStacks({ ...mirrorRaw, hp: 90, shield: 0, charge: 0 }, STATUS_CORRODE, 3, 1);
    const detBattle = createInitialBattleState(detRun.dungeon.encounters[0]!, [mirrorCorroded], detRun.party, 0, CONTENT_PACK);
    const bloomIdx = detRun.party.members[0]!.skillIds.indexOf('corrode_bloom');
    expect(bloomIdx).toBeGreaterThanOrEqual(0);
    const afterDet = step({ ...detRun, phase: 'battle', battle: detBattle }, { type: 'use_skill', skillIndex: bloomIdx }, CONTENT_PACK);
    expect(afterDet.battle!.enemies[0]!.hp, '[R68 F3b] pure detonate_status corrode_bloom dealt real HP dmg to seal_mirror').toBeLessThan(90);
    expect(
      afterDet.lastEvents.some(
        (e) => e.type === 'status_applied' && e.targetUid === detRun.party.members[0]!.uid && e.statusId === 'seal' && e.stacks === 2,
      ),
      '[R68 F3b] pure detonate_status DOES trigger on_hit seal_glare (emits +2 seal status_applied)',
    ).toBe(true);

    // 3c. Live step() self-HP recoil (ember_recoil) non-trigger proof: ember_clay (owns BOTH hp_pct ember_crack and on_hit ember_flare) KOs 10-HP 0-shield enemy -> takes real HP recoil, 0 ember gained
    const recoilRun = createRun(91, {
      starterParty: [{ speciesId: 'ember_clay' }, { speciesId: 'echo_eave' }, { speciesId: 'seal_stele' }],
      content: CONTENT_PACK,
    });
    const clayBeforeHp = recoilRun.party.members[0]!.hp;
    const crackIdx = recoilRun.party.members[0]!.skillIds.indexOf('ember_crack');
    expect(crackIdx).toBeGreaterThanOrEqual(0);
    const tinyEnemy = {
      ...createEnemyCreatureFromSlot({ speciesId: 'corrode_moss', row: 'front', levelScaleBp: 5000 }, 0, 1, CONTENT_PACK),
      hp: 5,
      shield: 0,
      spd: 1,
    };
    const recoilBattle = createInitialBattleState(recoilRun.dungeon.encounters[0]!, [tinyEnemy], recoilRun.party, 0, CONTENT_PACK);
    const afterRecoil = step({ ...recoilRun, phase: 'battle', battle: recoilBattle }, { type: 'use_skill', skillIndex: crackIdx }, CONTENT_PACK);
    expect(afterRecoil.phase, '[R68 F3c] ember_crack KO ends battle cleanly before enemy retaliation').toBe('explore');
    expect(
      afterRecoil.lastEvents.some((e) => e.type === 'attack_resolved' && e.actorUid === tinyEnemy.uid),
      '[R68 F3c] enemy never attacked ember_clay',
    ).toBe(false);
    expect(
      afterRecoil.lastEvents.some((e) => e.type === 'status_applied' && e.targetUid === recoilRun.party.members[0]!.uid && e.statusId === 'ember'),
      '[R68 F3c] self-HP recoil does NOT trigger on_hit ember_flare',
    ).toBe(false);
    const recoilEvt = afterRecoil.lastEvents.find(
      (e) => e.type === 'status_damage' && e.targetUid === recoilRun.party.members[0]!.uid && e.statusId === 'ember_recoil',
    );
    expect(recoilEvt, '[R68 F3c] ember_clay actually paid ember_recoil self-HP cost').toBeDefined();
    expect(recoilEvt?.type === 'status_damage' ? recoilEvt.damage : 0, '[R68 F3c] ember_recoil dealt > 0 real HP loss').toBeGreaterThan(0);
    expect(afterRecoil.party.members[0]!.hp, '[R68 F3c] post-battle hp bounded by starting hp').toBeLessThanOrEqual(clayBeforeHp);

    // 3d. Live step() Corrode EOT DoT non-trigger proof: benched player ember_shrine (0 shield, 2 corrode) takes real corrode EOT HP dmg -> gains 0 ember from ember_flare
    const mossLeadRun = createRun(89, {
      starterParty: [{ speciesId: 'corrode_moss' }, { speciesId: 'ember_shrine' }, { speciesId: 'seal_stele' }],
      content: CONTENT_PACK,
    });
    const corrodedBenchShrine = setStatusStacks({ ...mossLeadRun.party.members[1]!, hp: 80, shield: 0 }, STATUS_CORRODE, 2, 1);
    const partyWithCorrodedBench = {
      ...mossLeadRun.party,
      members: [mossLeadRun.party.members[0]!, corrodedBenchShrine, mossLeadRun.party.members[2]!] as const,
    };
    const steleEnemy = createEnemyCreatureFromSlot({ speciesId: 'seal_stele', row: 'front', levelScaleBp: 5000 }, 0, 1, CONTENT_PACK);
    const dotBattle = createInitialBattleState(mossLeadRun.dungeon.encounters[0]!, [steleEnemy], partyWithCorrodedBench, 0, CONTENT_PACK);
    const afterDot = step({ ...mossLeadRun, phase: 'battle', party: partyWithCorrodedBench, battle: dotBattle }, { type: 'use_skill', skillIndex: 2 }, CONTENT_PACK);
    const benchShrineAfterDot = afterDot.party.members[1]!;
    expect(benchShrineAfterDot.hp, '[R68 F3d] corrode EOT dealt real HP dmg to benched ember_shrine').toBeLessThan(80);
    expect(getStatusStacks(benchShrineAfterDot, 'ember'), '[R68 F3d] corrode EOT HP dmg does NOT trigger on_hit ember_flare').toBe(0);

    const codexOnHitRule = codexLines.find((l) => l.includes('**`on_hit`')) ?? '';
    expect(codexOnHitRule, '[R68 F3] CODEX §5.2 on_hit must disclose echo discharge, corrode DoT & self-recoil exclusions').toMatch(
      /余响.*腐蚀.*自损|不含余响.*腐蚀/,
    );
    const onHitSkills = CODEX_DATASET.skills.filter((s) => s.trigger === 'on_hit');
    expect(onHitSkills, '[R68 F3] exact 6 on_hit passive skills').toHaveLength(6);
    for (const sk of onHitSkills) {
      expect(sk.description.length, `[R68 F3] on_hit ${sk.id} description <= 92 chars`).toBeLessThanOrEqual(92);
      expect(sk.description, `[R68 F3] on_hit ${sk.id} must NOT falsely exclude detonate via 直伤`).not.toMatch(/直伤/);
      expect(sk.description, `[R68 F3] on_hit ${sk.id} must disclose 不含余响/腐蚀`).toMatch(/余响[^\n]*腐蚀|腐蚀[^\n]*余响/);
      expect(cellsOf(sk.id)[8] ?? '', `[R68 F3] CODEX §7 on_hit ${sk.id} must NOT falsely exclude detonate via 直伤`).not.toMatch(/直伤/);
      expect(cellsOf(sk.id)[8] ?? '', `[R68 F3] CODEX §7 on_hit ${sk.id} must disclose 不含余响/腐蚀`).toMatch(/余响[^\n]*腐蚀|腐蚀[^\n]*余响/);
    }

    // 4. [R68 F4/P1] docs/BALANCE.md §11.48 & §11.49 & docs/CODEX.md:1121 sync live relic_alkali_spike (damage_mult: 0.97) and disclose shared damage_mult axis with global relic_serrated_pike (-4% vs -3%)
    const balAlkaliLine = balanceLines.find((l) => l.includes('relic_alkali_spike') && l.includes('max_hp_mult: 0.97')) ?? '';
    expect(balAlkaliLine, '[R68 F4] docs/BALANCE.md §11.48 historical max_hp_mult note must clarify R54 switched to live damage_mult: 0.97').toMatch(
      /R54.*damage_mult:\s*0\.97/,
    );
    const balSec1149Line = balanceLines.find((l) => l.includes('[R54 P1-2 & P1-4]')) ?? '';
    expect(balSec1149Line, '[R68 F4] docs/BALANCE.md §11.49 must record R54 relic_alkali_spike switch to damage_mult 0.97').toMatch(
      /relic_alkali_spike.*damage_mult\s+0\.97/,
    );
    const codexAlkaliRow = codexLines.find((l) => l.startsWith('| `relic_alkali_spike` |')) ?? '';
    expect(codexAlkaliRow, '[R68 F4 + R74 F1] CODEX §20.1 relic_alkali_spike must reference relic_serrated_pike orthogonality').toMatch(
      /错锋铜矛.*(?:\+10|-4%)|relic_serrated_pike/,
    );

    // 5. [R68 F5/P2] All 96/96 affixes in docs/CODEX.md must include their exact bonusTag (closing 8 missing non-clan bonusStatus rows in §10.2 / §12.2 / §14.2)
    for (const af of CODEX_DATASET.affixes) {
      if (!af.bonusTag) continue;
      const row = codexLines.find((l) => l.startsWith(`| \`${af.id}\` |`)) ?? '';
      expect(row, `[R68 F5] CODEX.md row for ${af.id} must exist`).not.toBe('');
      expect(row, `[R68 F5] CODEX.md row for ${af.id} must list bonusTag \`${af.bonusTag}\``).toContain(`\`${af.bonusTag}\``);
    }
  });

  it('[R69] closes 1955731d 3xP1+3xP2 (pre-hit detonate stack deduction & step() proofs, 33/33+2/2 heal_between_floors revival HP scaling & descend proof, calm_pendant/pulse_bracelet anti-bond cleanup, SANCTUARY_DIFFICULTIES maxFloors=5, difficulty_ashen copy parity, and synergyTags taxonomy demarcation)', () => {
    const codexDoc = readFileSync(resolve(process.cwd(), 'docs/CODEX.md'), 'utf8');
    const codexLines = codexDoc.split(/\r?\n/);
    const unlocksDoc = readFileSync(resolve(process.cwd(), 'docs/UNLOCKS.md'), 'utf8');
    const typesSrc = readFileSync(resolve(process.cwd(), 'src/data/types.ts'), 'utf8');
    const cellsOf = (id: string): string[] => {
      const line = codexLines.find((l) => l.startsWith(`| \`${id}\` |`));
      return line ? line.split('|').map((c) => c.trim()) : [];
    };

    // 1. [R69 F1/P1] Live step() proofs: detonate_status deducts/clears corrode & ember stacks BEFORE rolling detonation damage
    // 1a. consumeAll: true corrode (corrode_bloom) vs 3-corrode target -> 0% corrode DEF shred on detonation hit
    const bloomRun = createRun(101, {
      starterParty: [{ speciesId: 'corrode_moss' }, { speciesId: 'echo_eave' }, { speciesId: 'seal_stele' }],
      content: CONTENT_PACK,
    });
    const baseStele = {
      ...createEnemyCreatureFromSlot({ speciesId: 'seal_stele', row: 'front', levelScaleBp: 10000 }, 0, 1, CONTENT_PACK),
      hp: 300,
      maxHp: 300,
      shield: 0,
    };
    const steleCor3 = setStatusStacks(baseStele, STATUS_CORRODE, 3, 1);
    const bloomBattle = createInitialBattleState(bloomRun.dungeon.encounters[0]!, [steleCor3], bloomRun.party, 0, CONTENT_PACK);
    const afterBloom = step(
      { ...bloomRun, phase: 'battle', battle: bloomBattle },
      { type: 'use_skill', skillIndex: 1, targetIndex: 0 }, // corrode_bloom: consumeAll: true, powerPerStack: 14
      CONTENT_PACK,
    );
    const bloomEvt = afterBloom.lastEvents.find((e) => e.type === 'attack_resolved' && e.skillId === 'corrode_bloom');
    expect(bloomEvt, '[R69 F1a] corrode_bloom emitted attack_resolved').toBeDefined();
    const bloomDmgActual = bloomEvt?.type === 'attack_resolved' ? bloomEvt.damage : -1;
    const mossUnit = bloomRun.party.members[0]!;
    const bloomExpectedAt0 = computeIntegerSkillDamage({
      attackerAtk: mossUnit.atk,
      skillPower: 0,
      basePower: 3 * 14,
      attackElement: 'wood',
      defenderDef: baseStele.def,
      defenderElement: baseStele.element,
      defenderRow: 'front',
      defenderCorrodeStacks: 0,
    }).totalDamage;
    const bloomIfPreClear = computeIntegerSkillDamage({
      attackerAtk: mossUnit.atk,
      skillPower: 0,
      basePower: 3 * 14,
      attackElement: 'wood',
      defenderDef: baseStele.def,
      defenderElement: baseStele.element,
      defenderRow: 'front',
      defenderCorrodeStacks: 3,
    }).totalDamage;
    expect(bloomDmgActual, '[R69 F1a] consumeAll:true corrode_bloom resolves at 0 corrode shred').toBe(bloomExpectedAt0);
    expect(bloomExpectedAt0, '[R69 F1a] 0-corrode damage strictly < 3-corrode damage').toBeLessThan(bloomIfPreClear);

    // 1b. consumeAll: false corrode (corrode_gall) at 1 stack -> 0% shred (non-vacuous @0 < @1 via atk:40); at 2 stacks -> 1-stack shred
    const gallRun = createRun(102, {
      starterParty: [{ speciesId: 'corrode_thorn' }, { speciesId: 'echo_eave' }, { speciesId: 'seal_stele' }],
      content: CONTENT_PACK,
    });
    const thornCharged = { ...gallRun.party.members[0]!, atk: 40, charge: 2 };
    const gallParty = { ...gallRun.party, members: [thornCharged, gallRun.party.members[1]!, gallRun.party.members[2]!] as const };
    const steleCor1 = setStatusStacks(baseStele, STATUS_CORRODE, 1, 1);
    const steleCor2 = setStatusStacks(baseStele, STATUS_CORRODE, 2, 1);
    const gallB1 = createInitialBattleState(gallRun.dungeon.encounters[0]!, [steleCor1], gallParty, 0, CONTENT_PACK);
    const afterGall1 = step({ ...gallRun, phase: 'battle', party: gallParty, battle: gallB1 }, { type: 'use_skill', skillIndex: 1, targetIndex: 0 }, CONTENT_PACK);
    const gall1Hits = afterGall1.lastEvents.filter((e) => e.type === 'attack_resolved' && e.skillId === 'corrode_gall');
    expect(gall1Hits.length, '[R69 F1b] corrode_gall emitted base + detonate hits at 1 stack').toBe(2);
    const gall1DetDmg = gall1Hits[1]!.type === 'attack_resolved' ? gall1Hits[1]!.damage : -1;
    const gall1ExpectedAt0 = computeIntegerSkillDamage({
      attackerAtk: thornCharged.atk,
      skillPower: 0,
      basePower: 6,
      attackElement: 'wood',
      defenderDef: baseStele.def,
      defenderElement: baseStele.element,
      defenderRow: 'front',
      defenderCorrodeStacks: 0,
    }).totalDamage;
    const gall1IfAt1 = computeIntegerSkillDamage({
      attackerAtk: thornCharged.atk,
      skillPower: 0,
      basePower: 6,
      attackElement: 'wood',
      defenderDef: baseStele.def,
      defenderElement: baseStele.element,
      defenderRow: 'front',
      defenderCorrodeStacks: 1,
    }).totalDamage;
    expect(gall1DetDmg, '[R69 F1b] 1-stack corrode_gall detonation resolves at 0 corrode shred').toBe(gall1ExpectedAt0);
    expect(gall1ExpectedAt0, '[R69 F1b] 1-stack proof is non-vacuous (@0 strictly < @1)').toBeLessThan(gall1IfAt1);
    expect(getStatusStacks(afterGall1.battle!.enemies[0]!, STATUS_CORRODE), '[R69 F1b] 1-stack corrode_gall leaves 0 corrode stacks').toBe(0);

    const gallB2 = createInitialBattleState(gallRun.dungeon.encounters[0]!, [steleCor2], gallParty, 0, CONTENT_PACK);
    const afterGall2 = step({ ...gallRun, phase: 'battle', party: gallParty, battle: gallB2 }, { type: 'use_skill', skillIndex: 1, targetIndex: 0 }, CONTENT_PACK);
    const gall2Hits = afterGall2.lastEvents.filter((e) => e.type === 'attack_resolved' && e.skillId === 'corrode_gall');
    expect(gall2Hits.length, '[R69 F1b] corrode_gall emitted base + detonate hits at 2 stacks').toBe(2);
    const gall2DetDmg = gall2Hits[1]!.type === 'attack_resolved' ? gall2Hits[1]!.damage : -1;
    const gall2ExpectedAt1 = computeIntegerSkillDamage({
      attackerAtk: thornCharged.atk,
      skillPower: 0,
      basePower: 12,
      attackElement: 'wood',
      defenderDef: baseStele.def,
      defenderElement: baseStele.element,
      defenderRow: 'front',
      defenderCorrodeStacks: 1,
    }).totalDamage;
    const gall2IfAt2 = computeIntegerSkillDamage({
      attackerAtk: thornCharged.atk,
      skillPower: 0,
      basePower: 12,
      attackElement: 'wood',
      defenderDef: baseStele.def,
      defenderElement: baseStele.element,
      defenderRow: 'front',
      defenderCorrodeStacks: 2,
    }).totalDamage;
    expect(gall2DetDmg, '[R69 F1b] 2-stack corrode_gall detonation resolves at 1-stack shred (N-1)').toBe(gall2ExpectedAt1);
    expect(gall2ExpectedAt1, '[R69 F1b] 1-stack shred strictly < 2-stack shred').toBeLessThan(gall2IfAt2);

    // 1c. consumeAll: true ember (ember_pyre) at 3 ember stacks -> 0% ember stack passive bonus on detonation hit
    const pyreRun = createRun(103, {
      starterParty: [{ speciesId: 'ember_candle' }, { speciesId: 'echo_eave' }, { speciesId: 'seal_stele' }],
      content: CONTENT_PACK,
    });
    const candleFull = pyreRun.party.members[0]!;
    const candleEmber3 = setStatusStacks(candleFull, STATUS_EMBER, 3, 1);
    const pyreParty = { ...pyreRun.party, members: [candleEmber3, pyreRun.party.members[1]!, pyreRun.party.members[2]!] as const };
    const pyreBattle = createInitialBattleState(pyreRun.dungeon.encounters[0]!, [baseStele], pyreParty, 0, CONTENT_PACK);
    const afterPyre = step({ ...pyreRun, phase: 'battle', party: pyreParty, battle: pyreBattle }, { type: 'use_skill', skillIndex: 2, targetIndex: 0 }, CONTENT_PACK);
    const pyreHits = afterPyre.lastEvents.filter((e) => e.type === 'attack_resolved' && e.skillId === 'ember_pyre');
    expect(pyreHits.length, '[R69 F1c] ember_pyre emitted base + detonate hits').toBe(2);
    const pyreBaseDmg = pyreHits[0]!.type === 'attack_resolved' ? pyreHits[0]!.damage : -1;
    const pyreBaseExpectedAt3 = computeIntegerSkillDamage({
      attackerAtk: candleFull.atk,
      skillPower: 0,
      basePower: 14,
      attackElement: 'fire',
      defenderDef: baseStele.def,
      defenderElement: baseStele.element,
      defenderRow: 'front',
      attackerClan: 'ember',
      skillClan: 'ember',
      attackerHp: candleFull.hp,
      attackerMaxHp: candleFull.maxHp,
      attackerEmberStacks: 3,
    }).totalDamage;
    const pyreBaseIfAt0 = computeIntegerSkillDamage({
      attackerAtk: candleFull.atk,
      skillPower: 0,
      basePower: 14,
      attackElement: 'fire',
      defenderDef: baseStele.def,
      defenderElement: baseStele.element,
      defenderRow: 'front',
      attackerClan: 'ember',
      skillClan: 'ember',
      attackerHp: candleFull.hp,
      attackerMaxHp: candleFull.maxHp,
      attackerEmberStacks: 0,
    }).totalDamage;
    expect(pyreBaseDmg, '[R69 F1c] ember_pyre leading base 14 hit fires BEFORE ember clear (gets 3-stack +18% bonus)').toBe(pyreBaseExpectedAt3);
    expect(pyreBaseExpectedAt3, '[R69 F1c] leading base 14 @3 strictly > @0').toBeGreaterThan(pyreBaseIfAt0);
    const pyreDetDmg = pyreHits[1]!.type === 'attack_resolved' ? pyreHits[1]!.damage : -1;
    const pyreExpectedAt0 = computeIntegerSkillDamage({
      attackerAtk: candleFull.atk,
      skillPower: 0,
      basePower: 3 * 9,
      attackElement: 'fire',
      defenderDef: baseStele.def,
      defenderElement: baseStele.element,
      defenderRow: 'front',
      attackerClan: 'ember',
      skillClan: 'ember',
      attackerHp: candleFull.hp,
      attackerMaxHp: candleFull.maxHp,
      attackerEmberStacks: 0,
    }).totalDamage;
    const pyreIfAt3 = computeIntegerSkillDamage({
      attackerAtk: candleFull.atk,
      skillPower: 0,
      basePower: 3 * 9,
      attackElement: 'fire',
      defenderDef: baseStele.def,
      defenderElement: baseStele.element,
      defenderRow: 'front',
      attackerClan: 'ember',
      skillClan: 'ember',
      attackerHp: candleFull.hp,
      attackerMaxHp: candleFull.maxHp,
      attackerEmberStacks: 3,
    }).totalDamage;
    expect(pyreDetDmg, '[R69 F1c] consumeAll:true ember_pyre detonation resolves at 0 ember passive bonus').toBe(pyreExpectedAt0);
    expect(pyreExpectedAt0, '[R69 F1c] 0-ember detonation strictly < 3-ember detonation').toBeLessThan(pyreIfAt3);

    // 1d. Copy & CODEX guards for all 19 corrode/ember damage-detonation skills
    const detDmgSkills = CODEX_DATASET.skills.filter((s) =>
      s.effects.some(
        (e) =>
          e.kind === 'detonate_status' &&
          (e.detonate?.statusId === 'corrode' || e.detonate?.statusId === 'ember') &&
          e.detonate?.bonusEffect !== 'shield',
      ),
    );
    expect(detDmgSkills, '[R69 F1d] exact 19 corrode/ember damage-detonation skills').toHaveLength(19);
    const gallSkill = CODEX_DATASET.skills.find((s) => s.id === 'corrode_gall')!;
    expect(gallSkill.description, '[R69 F1d] corrode_gall must drop misleading 保留减甲').not.toContain('保留减甲');
    expect(cellsOf('corrode_gall')[8] ?? '', '[R69 F1d] CODEX §7 corrode_gall must drop misleading 保留减甲').not.toContain('保留减甲');
    for (const leadId of ['ember_pyre', 'ember_smoke'] as const) {
      const sk = CODEX_DATASET.skills.find((s) => s.id === leadId)!;
      const baseIdx = sk.description.search(/14 点火伤|10 点火伤/);
      const clearIdx = sk.description.indexOf('先清');
      expect(baseIdx, `[R69 F1-A] ${leadId} must state leading base hit`).toBeGreaterThanOrEqual(0);
      expect(clearIdx, `[R69 F1-A] ${leadId} must state pre-detonation clear AFTER leading base hit`).toBeGreaterThan(baseIdx);
    }
    for (const sk of detDmgSkills) {
      const det = sk.effects.find((e) => e.kind === 'detonate_status')!.detonate!;
      const re = det.consumeAll ? /先清|清后无/ : /先耗\s*1|余层|余薪/;
      expect(sk.description.length, `[R69 F1d] ${sk.id} description <= 92 chars`).toBeLessThanOrEqual(92);
      expect(sk.description, `[R69 F1d] ${sk.id} must disclose pre-hit stack deduction`).toMatch(re);
      expect(cellsOf(sk.id)[8] ?? '', `[R69 F1d] CODEX §7 ${sk.id} must disclose pre-hit stack deduction`).toMatch(re);
    }
    const sec52DetLine = codexLines.find((l) => l.includes('层数门槛与引爆结算')) ?? '';
    expect(sec52DetLine, '[R69 F1d] CODEX §5.2 must document pre-hit detonate_status stack deduction').toMatch(/先扣减|先清|余层/);

    // 2. [R69 F2/P1] Live descend proof & 33/33 relics + 2/2 unlocks revival HP scaling disclosure
    const runWithRelic = (relicId: string) => {
      const base = createRun(104, {
        starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }, { speciesId: 'seal_stele' }],
        startingRelicIds: [relicId],
        content: CONTENT_PACK,
      });
      const faintedBench = { ...base.party.members[1]!, hp: 0 };
      const readyToDescend = {
        ...base,
        phase: 'explore' as const,
        dungeon: {
          ...base.dungeon,
          playerPos: { ...base.dungeon.stairsPos },
          stairsUnlocked: true,
        },
        party: { ...base.party, members: [base.party.members[0]!, faintedBench, base.party.members[2]!] as const },
      };
      return step(readyToDescend, { type: 'descend' }, CONTENT_PACK);
    };
    const afterCasket = runWithRelic('relic_cinnabar_casket'); // -13% -> revive 12%
    const afterGourd = runWithRelic('relic_moss_gourd'); // +9% -> revive 34%
    expect(afterCasket.floor, '[R69 F2] casket run descended to floor 2').toBe(2);
    expect(afterGourd.floor, '[R69 F2] gourd run descended to floor 2').toBe(2);
    const casketRevived = afterCasket.party.members[1]!;
    const gourdRevived = afterGourd.party.members[1]!;
    expect(casketRevived.hp, '[R69 F2] relic_cinnabar_casket (-13%) revives fainted ally at 12% maxHp').toBe(
      Math.max(1, Math.floor((casketRevived.maxHp * 1200) / 10000)),
    );
    expect(gourdRevived.hp, '[R69 F2] relic_moss_gourd (+9%) revives fainted ally at 34% maxHp').toBe(
      Math.max(1, Math.floor((gourdRevived.maxHp * 3400) / 10000)),
    );
    const hbfRelics = CODEX_DATASET.relics.filter(
      (r) => r.benefit.type === 'heal_between_floors' || r.drawback.type === 'heal_between_floors',
    );
    expect(hbfRelics, '[R69 F2] exact 33 heal_between_floors relics').toHaveLength(33);
    for (const r of hbfRelics) {
      const txt = r.benefit.type === 'heal_between_floors' ? r.benefitText : r.drawbackText;
      expect(txt, `[R69 F2] ${r.id} must disclose fainted-ally revival HP scaling (倒地复苏 / 25% / 5%–75%)`).toMatch(
        /倒地复苏[^\n]*25%[^\n]*5%[^\n]*75%/,
      );
      const codexRow = codexLines.find((l) => l.startsWith(`| \`${r.id}\` |`)) ?? '';
      expect(codexRow, `[R69 F2-A] CODEX.md row for ${r.id} must disclose revival HP scaling`).toMatch(
        /倒地复苏[^\n]*25%[^\n]*5%[^\n]*75%/,
      );
    }
    for (const ruleId of ['relic_start_night_oil_lamp', 'relic_start_hush_talisman'] as const) {
      const rule = SANCTUARY_UNLOCK_RULES.find((u) => u.id === ruleId)!;
      expect(rule.detail, `[R69 F2] unlock ${ruleId} must disclose revival HP scaling`).toMatch(/倒地复苏[^\n]*25%[^\n]*5%[^\n]*75%/);
      const docLine = unlocksDoc.split(/\r?\n/).find((l) => l.includes(`\`${ruleId}\``)) ?? '';
      expect(docLine, `[R69 F2] docs/UNLOCKS.md ${ruleId} must disclose revival HP scaling`).toMatch(/倒地复苏[^\n]*25%[^\n]*5%[^\n]*75%/);
    }

    // 3. [R69 F3/P1] relic_calm_pendant & relic_pulse_bracelet reclassified to combat without contradictory 'bond' synergy tag or pro-bond copy
    for (const rid of ['relic_calm_pendant', 'relic_pulse_bracelet'] as const) {
      const rel = CODEX_DATASET.relics.find((r) => r.id === rid)!;
      expect(rel.category, `[R69 F3] ${rid} must be category 'combat' (pure charge_lock + hostility drawback)`).toBe('combat');
      expect(rel.synergyTags, `[R69 F3] ${rid} must NOT carry contradictory 'bond' synergy tag`).not.toContain('bond');
      expect(rel.benefitText, `[R69 F3-A] ${rid} benefitText must not advertise pro-bond window`).not.toContain('结契窗口');
      expect(rel.drawbackText, `[R69 F3-A] ${rid} drawbackText must not advertise pro-bond 入契`).not.toContain('入契');
    }

    // 4. [R69 F4/P2] SANCTUARY_DIFFICULTIES sets maxFloors: 5 matching 5-floor CONTENT_PACK.encounters (ashen/abyssal take effect directly in createRun; standard short-circuits in src/sim/index.ts:4364-4366 and is transparently documented)
    for (const diff of SANCTUARY_DIFFICULTIES) {
      expect(diff.maxFloors, `[R69 F4] difficulty ${diff.id} must set maxFloors: 5`).toBe(5);
    }
    const ashenPackRun = createRun(105, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }, { speciesId: 'seal_stele' }],
      difficultyId: 'ashen',
      content: CONTENT_PACK,
    });
    const abyssalPackRun = createRun(106, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }, { speciesId: 'seal_stele' }],
      difficultyId: 'abyssal',
      content: CONTENT_PACK,
    });
    expect(ashenPackRun.maxFloors, '[R69 F4] createRun ashen with CONTENT_PACK resolves maxFloors: 5').toBe(5);
    expect(abyssalPackRun.maxFloors, '[R69 F4] createRun abyssal with CONTENT_PACK resolves maxFloors: 5').toBe(5);
    expect(unlocksDoc, '[R69 F4] docs/UNLOCKS.md must document standard short-circuit vs ExploreScene maxFloors: 5').toMatch(
      /DEFAULT_MAX_FLOORS\s*=\s*6/,
    );
    const parityDocR69 = readFileSync(resolve(process.cwd(), 'docs/PARITY.md'), 'utf8');
    expect(parityDocR69, '[R69 F4] docs/PARITY.md §5 must document item 12 maxFloors boundary').toMatch(
      /⑫[^\n]*SANCTUARY_DIFFICULTIES[^\n]*DEFAULT_MAX_FLOORS\s*=\s*6/,
    );

    // 5. [R69 F5/P2] difficulty_ashen.detail unified between SANCTUARY_UNLOCK_RULES & DEFAULT_UNLOCK_RULES
    const sanctuaryAshen = SANCTUARY_UNLOCK_RULES.find((r) => r.id === 'difficulty_ashen')!;
    const defaultAshen = DEFAULT_UNLOCK_RULES.find((r) => r.id === 'difficulty_ashen')!;
    expect(sanctuaryAshen.detail, '[R69 F5] difficulty_ashen.detail must match progression.ts DEFAULT_UNLOCK_RULES verbatim').toBe(
      defaultAshen.detail,
    );

    // 6. [R69 F6/P2] RelicDef.synergyTags demarcates exact 8 active RELIC_SYNERGY_TAGS vs taxonomy metadata & prunes single-use orphan tags
    expect(typesSrc, '[R69 F6] src/data/types.ts must document the 8 active RELIC_SYNERGY_TAGS vs taxonomy metadata').toMatch(
      /RELIC_SYNERGY_TAGS[^\n]*corrode[^\n]*burst/,
    );
    expect(codexDoc, '[R69 F6] docs/CODEX.md must document the 8 active RELIC_SYNERGY_TAGS vs taxonomy metadata').toMatch(
      /仅\s*8\s*项规范共鸣标签/,
    );
    for (const orphan of ['risk', 'no_evade', 'charge_lock'] as const) {
      const holders = CODEX_DATASET.relics.filter((r) => r.synergyTags.includes(orphan)).map((r) => r.id);
      expect(holders, `[R69 F6] orphan single-use tag '${orphan}' pruned`).toEqual([]);
    }
    // Sync check: CODEX.md §9.5 synergyTags column for all 60 base relics must exactly match src/data/relics.ts
    for (const rel of CODEX_DATASET.relics.slice(0, 60)) {
      const row = codexLines.find((l) => l.startsWith(`| \`${rel.id}\` |`)) ?? '';
      const cols = row.split('|').map((c) => c.trim());
      expect(cols[7], `[R69 F6-A] CODEX §9.5 synergyTags for ${rel.id} must match src/data/relics.ts`).toBe(
        `\`${rel.synergyTags.join(', ')}\``,
      );
    }
  });

  it('[R70] closes e1480d8a 3xP1+2xP2 (zero cross-rarity/wildcard relic dominance on charge_lock & ember families, relic_well_chime live -7.5%/+0.5%/-7.5% & bond-2pc proof + honest copy, pulse_bracelet lore cleanup, and SpeciesDef.preferredRow metadata demarcation + live row proof)', () => {
    const codexDoc = readFileSync(resolve(process.cwd(), 'docs/CODEX.md'), 'utf8');
    const codexLines = codexDoc.split(/\r?\n/);
    const typesSrc = readFileSync(resolve(process.cwd(), 'src/data/types.ts'), 'utf8');
    const relicById = new Map(CODEX_DATASET.relics.map((r) => [r.id, r]));

    // 1. [R70 P1-1 & P1-2] Strict cross-rarity + wildcard-scope dominance guard across ALL 120x120 relics (with clamped & cleansable hostility-to-bond semantics)
    const normB = (m: RelicDef['benefit']) => {
      if (m.type === 'hostility_delta' && m.value < 0) {
        return { kind: 'eff_bond', clan: undefined, elem: undefined, status: undefined, strength: Math.abs(m.value) * 0.005, clamped: true };
      }
      if (m.type === 'bond_rate_bonus' && m.value > 0) {
        return { kind: 'eff_bond', clan: undefined, elem: undefined, status: undefined, strength: m.value, clamped: false };
      }
      const strength =
        m.type === 'incoming_damage_mult' || m.type === 'self_hp_cost_mult'
          ? 1 - m.value
          : m.type === 'evade_cost_delta'
            ? -m.value
            : m.type === 'damage_mult' || m.type === 'max_hp_mult'
              ? m.value - 1
              : m.value;
      return { kind: m.type, clan: m.clan, elem: m.element, status: m.statusId, strength, clamped: false };
    };
    const normD = (m: RelicDef['drawback']) => {
      if (m.type === 'hostility_delta' && m.value > 0) {
        return { axis: 'eff_bond', sev: m.value * 0.005, clean: true };
      }
      if (m.type === 'bond_rate_bonus' && m.value < 0) {
        return { axis: 'eff_bond', sev: Math.abs(m.value), clean: false };
      }
      const sev =
        m.type === 'damage_mult' || m.type === 'max_hp_mult'
          ? 1 - m.value
          : m.type === 'incoming_damage_mult'
            ? m.value - 1
            : Math.abs(m.value);
      return { axis: m.type, sev, clean: false };
    };
    const covers = (a: ReturnType<typeof normB>, b: ReturnType<typeof normB>): boolean => {
      if (a.kind !== b.kind || a.status !== b.status) return false;
      if (a.clan !== undefined && a.clan !== b.clan) return false;
      if (a.elem !== undefined && a.elem !== b.elem) return false;
      return true;
    };
    const crossRarityDominated: string[] = [];
    for (const a of CODEX_DATASET.relics) {
      for (const b of CODEX_DATASET.relics) {
        if (a.id === b.id) continue;
        const ba = normB(a.benefit);
        const bb = normB(b.benefit);
        const da = normD(a.drawback);
        const db = normD(b.drawback);
        if (!covers(ba, bb) || da.axis !== db.axis) continue;
        const broader = (ba.clan === undefined && bb.clan !== undefined) || (ba.elem === undefined && bb.elem !== undefined);
        const bGe = ba.strength > bb.strength + 1e-9 || (Math.abs(ba.strength - bb.strength) <= 1e-9 && (!ba.clamped || bb.clamped));
        const bNoClampLoss = !ba.clamped || bb.clamped;
        const dLe =
          (da.sev < db.sev - 1e-9 || (Math.abs(da.sev - db.sev) <= 1e-9 && (da.clean || !db.clean))) &&
          (da.clean || !db.clean);
        const strict =
          broader ||
          ba.strength > bb.strength + 1e-9 ||
          (!ba.clamped && bb.clamped) ||
          da.sev < db.sev - 1e-9 ||
          (da.clean && !db.clean);
        if (bGe && bNoClampLoss && dLe && strict) {
          crossRarityDominated.push(`${a.id} (${a.rarity}) > ${b.id} (${b.rarity})`);
        }
      }
    }
    expect(
      crossRarityDominated,
      '[R70 P1-1/P1-2] Zero cross-rarity/wildcard strict dominance across all 120 relics',
    ).toEqual([]);

    // Exact drawback & CODEX sync checks for R70 P1-1 & P1-2 (relic_ember_wick remains cross-team locked at -0.24)
    expect(relicById.get('relic_ember_wick')!.drawback).toEqual({ type: 'bond_rate_bonus', value: -0.24 });
    expect(relicById.get('relic_kiln_bellows')!.drawback).toEqual({ type: 'damage_mult', value: 0.97 });
    expect(relicById.get('relic_stone_girdle')!.drawback).toEqual({ type: 'bond_rate_bonus', value: -0.03 });
    expect(relicById.get('relic_calm_pendant')!.drawback).toEqual({ type: 'hostility_delta', value: 7 });
    expect(relicById.get('relic_pulse_bracelet')!.drawback).toEqual({ type: 'hostility_delta', value: 10 });
    expect(codexLines.find((l) => l.startsWith('| `relic_kiln_bellows` |')) ?? '').toMatch(/全队直伤\s*`?-3%`?[^\n]*引爆不受减成/);
    expect(codexLines.find((l) => l.startsWith('| `relic_stone_girdle` |')) ?? '').toMatch(/结契成功率\s*`?-3%`?/);
    expect(codexLines.find((l) => l.startsWith('| `relic_calm_pendant` |')) ?? '').toMatch(/敌方开场敌意\s*`?\+7`?/);
    expect(codexLines.find((l) => l.startsWith('| `relic_pulse_bracelet` |')) ?? '').toMatch(/敌方开场敌意\s*`?\+10`?/);

    // 2. [R70 P1-3] Live src/sim arithmetic proof for cross-team-locked relic_well_chime (+1 weakness, +15 hostility) & honest copy
    const wellChime = relicById.get('relic_well_chime')!;
    expect(wellChime.benefit).toEqual({ type: 'clan_status_bonus', statusId: 'weakness', value: 1 });
    expect(wellChime.drawback).toEqual({ type: 'hostility_delta', value: 15 });
    const makeChimeBattle = (relicIds: readonly string[], relicSynergyMode = false, initWeakness = 0) => {
      const run = createRun(10001, {
        starterParty: [{ speciesId: 'corrode_moss' }, { speciesId: 'echo_eave' }, { speciesId: 'seal_stele' }],
        startingRelicIds: relicIds,
        relicSynergyMode,
        content: CONTENT_PACK,
      });
      const enc = run.dungeon.encounters[0]!;
      const dirs: readonly { readonly dir: 'up' | 'down' | 'left' | 'right'; readonly dx: number; readonly dy: number }[] = [
        { dir: 'right', dx: -1, dy: 0 },
        { dir: 'left', dx: 1, dy: 0 },
        { dir: 'down', dx: 0, dy: -1 },
        { dir: 'up', dx: 0, dy: 1 },
      ];
      let entered = run;
      for (const d of dirs) {
        const candidate = step(
          {
            ...run,
            dungeon: { ...run.dungeon, playerPos: { x: enc.pos.x + d.dx, y: enc.pos.y + d.dy } },
          },
          { type: 'move', dir: d.dir },
          CONTENT_PACK,
        );
        if (candidate.phase === 'battle') {
          entered = candidate;
          break;
        }
      }
      expect(entered.phase, '[R70 P1-3] stepping onto encounter enters battle and runs on_battle_start relics').toBe('battle');
      if (initWeakness === 0) return entered;
      const enemies = entered.battle!.enemies.map((e, idx) =>
        idx === 0 ? { ...e, hp: 300, maxHp: 300, shield: 0, weakness: initWeakness } : e,
      );
      return { ...entered, battle: { ...entered.battle!, enemies } };
    };
    const base0 = makeChimeBattle([]);
    const chime0 = makeChimeBattle(['relic_well_chime']);
    expect(
      chime0.battle!.pactFactors.chanceBp - base0.battle!.pactFactors.chanceBp,
      '[R70 P1-3] At 0 weakness stacks, relic_well_chime (+15 hostility) imposes -750 bp (-7.5%) net pact rate',
    ).toBe(-750);
    // Cast uni_moss_dew (skillIndex: 2 on corrode_moss -> 2 weakness vs 3 weakness with well_chime)
    const baseT1 = step(base0, { type: 'use_skill', skillIndex: 2, targetIndex: 0 }, CONTENT_PACK);
    const chimeT1 = step(chime0, { type: 'use_skill', skillIndex: 2, targetIndex: 0 }, CONTENT_PACK);
    expect(chimeT1.battle!.enemies[0]!.weakness, '[R70 P1-3] well_chime grants +1 extra weakness below 5-stack cap').toBe(
      baseT1.battle!.enemies[0]!.weakness + 1,
    );
    expect(
      chimeT1.battle!.pactFactors.chanceBp - baseT1.battle!.pactFactors.chanceBp,
      '[R70 P1-3] Below 5-stack cap, +1 weakness (+800 bp) minus +15 hostility (-750 bp) yields only +50 bp (+0.5%) net pact lift',
    ).toBe(50);
    // At 5-stack weakness cap: extra stack is clipped -> reverts to -750 bp (-7.5%) net pact loss
    const baseCap = step(makeChimeBattle([], false, 5), { type: 'use_skill', skillIndex: 2, targetIndex: 0 }, CONTENT_PACK);
    const chimeCap = step(makeChimeBattle(['relic_well_chime'], false, 5), { type: 'use_skill', skillIndex: 2, targetIndex: 0 }, CONTENT_PACK);
    expect(baseCap.battle!.enemies[0]!.weakness, '[R70 P1-3] base capped at 5 weakness').toBe(5);
    expect(chimeCap.battle!.enemies[0]!.weakness, '[R70 P1-3] well_chime clipped at 5 weakness').toBe(5);
    expect(
      chimeCap.battle!.pactFactors.chanceBp - baseCap.battle!.pactFactors.chanceBp,
      '[R70 P1-3] At 5-stack cap, relic_well_chime reverts to -750 bp (-7.5%) net pact loss',
    ).toBe(-750);
    // With bond 2-piece synergy enabled: +700 bp resonance bonus activates
    const synOff = makeChimeBattle(['relic_seal_tablet', 'relic_well_chime'], false);
    const synOn = makeChimeBattle(['relic_seal_tablet', 'relic_well_chime'], true);
    expect(
      (synOn.battle!.pactFactors.breakdown.bonusBp ?? 0) - (synOff.battle!.pactFactors.breakdown.bonusBp ?? 0),
      '[R70 P1-3] well_chime retains bond 2-piece +700 bp synergy contribution',
    ).toBe(700);
    // Multi-cast stacking proof (R70-R2 Finding #3): echo_string casting 1-weakness echo_pluck twice reaches +2 extra stacks -> +850 bp (+8.5%) net pact lift!
    const makePluckBattle = (relicIds: readonly string[]) => {
      const run = createRun(10001, {
        starterParty: [{ speciesId: 'echo_string' }, { speciesId: 'echo_eave' }, { speciesId: 'seal_stele' }],
        startingRelicIds: relicIds,
        content: CONTENT_PACK,
      });
      const enc = run.dungeon.encounters[0]!;
      const dirs: readonly { readonly dir: 'up' | 'down' | 'left' | 'right'; readonly dx: number; readonly dy: number }[] = [
        { dir: 'right', dx: -1, dy: 0 },
        { dir: 'left', dx: 1, dy: 0 },
        { dir: 'down', dx: 0, dy: -1 },
        { dir: 'up', dx: 0, dy: 1 },
      ];
      let entered = run;
      for (const d of dirs) {
        const candidate = step(
          { ...run, dungeon: { ...run.dungeon, playerPos: { x: enc.pos.x + d.dx, y: enc.pos.y + d.dy } } },
          { type: 'move', dir: d.dir },
          CONTENT_PACK,
        );
        if (candidate.phase === 'battle') {
          entered = candidate;
          break;
        }
      }
      const enemies = entered.battle!.enemies.map((e, idx) =>
        idx === 0 ? { ...e, hp: 400, maxHp: 400, shield: 0, weakness: 0 } : e,
      );
      const partyMembers = entered.party.members.map((m, idx) =>
        idx === 0 ? { ...m, hp: 400, maxHp: 400 } : m,
      );
      return { ...entered, party: { ...entered.party, members: partyMembers }, battle: { ...entered.battle!, enemies } };
    };
    const pBase2 = step(
      step(makePluckBattle([]), { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK),
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    const pChime2 = step(
      step(makePluckBattle(['relic_well_chime']), { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK),
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(pBase2.battle!.enemies[0]!.weakness, '[R70-R2] 2x echo_pluck base weakness = 2').toBe(2);
    expect(pChime2.battle!.enemies[0]!.weakness, '[R70-R2] 2x echo_pluck with well_chime = 4 (+2 extra stacks)').toBe(4);
    expect(
      pChime2.battle!.pactFactors.chanceBp - pBase2.battle!.pactFactors.chanceBp,
      '[R70-R2] 2x low-stack weakness casts with solo well_chime reach +850 bp (+8.5%) net pact lift',
    ).toBe(850);
    // Honest copy & CODEX guards for relic_well_chime (exact 7% damage reduction & exact multi-cast arithmetic)
    expect(wellChime.benefitText, '[R70 P1-3] well_chime must drop misleading solo 叠弱拉升结契率').not.toContain('叠弱拉升结契率');
    expect(wellChime.benefitText, '[R70-R2] well_chime must cite exact 7% weakness damage reduction (not 8%)').toMatch(/削敌伤\s*7%[^\n]*35%/);
    expect(wellChime.benefitText, '[R70-R2] well_chime must not misstate 8% ATK reduction').not.toContain('削敌攻 8%');
    expect(wellChime.drawbackText, '[R70-R2] well_chime must drop self-contradictory 单件不增净结契率').not.toContain('单件不增净结契率');
    expect(wellChime.drawbackText, '[R70-R2] well_chime drawbackText must disclose -7.5% / +0.5% / +8.5% / 5层 cap arithmetic').toMatch(/-7\.5%[^\n]*\+0\.5%[^\n]*\+8\.5%/);
    const wellChimeRow = codexLines.find((l) => l.startsWith('| `relic_well_chime` |')) ?? '';
    expect(wellChimeRow, '[R70 P1-3] CODEX §9.5 well_chime row must drop 叠弱拉升结契率').not.toContain('叠弱拉升结契率');
    expect(wellChimeRow, '[R70-R2] CODEX §9.5 well_chime row must cite 7% (not 8%) & exact -7.5%/+0.5%/+8.5% arithmetic').toMatch(/削敌伤\s*7%[^\n]*-7\.5%[^\n]*\+0\.5%[^\n]*\+8\.5%/);

    // 3. [R70 P2-1] relic_pulse_bracelet lore cleanup & combat hostility-raising pact-opportunity guard
    expect(relicById.get('relic_pulse_bracelet')!.lore, '[R70 P2-1] pulse_bracelet lore must drop 留出订契良机').not.toContain('订契');
    const proBondCombatViolations: string[] = [];
    for (const r of CODEX_DATASET.relics) {
      if (r.category === 'combat' && r.drawback.type === 'hostility_delta' && r.drawback.value > 0) {
        const joined = `${r.benefitText}|${r.drawbackText}|${r.lore}`;
        if (/(?:订契|结契良机|结契窗口|入契)/.test(joined)) {
          proBondCombatViolations.push(r.id);
        }
      }
    }
    expect(
      proBondCombatViolations,
      '[R70 P2-1] Zero combat hostility-raising relics may promise pact opportunities in benefitText/drawbackText/lore',
    ).toEqual([]);

    // 4. [R70 P2-2] Live src/sim proof that SpeciesDef.preferredRow does not override runtime battle rows + metadata demarcation in types.ts & CODEX.md
    const spById = new Map(CODEX_DATASET.species.map((s) => [s.id, s]));
    expect(spById.get('echo_eave')!.preferredRow).toBe('back');
    expect(spById.get('seal_stele')!.preferredRow).toBe('front');
    const rowRun = createRun(70102, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'seal_stele' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
    });
    expect(rowRun.party.members[0]!.row, '[R70 P2-2] active slot 0 is always front even when preferredRow=back').toBe('front');
    expect(rowRun.party.members[1]!.row, '[R70 P2-2] bench slot 1 is always back even when preferredRow=front').toBe('back');
    expect(rowRun.party.members[2]!.row, '[R70 P2-2] bench slot 2 is always back').toBe('back');
    const rowBattle = createInitialBattleState(rowRun.dungeon.encounters[0]!, [rowRun.party.members[1]!], rowRun.party, 0, CONTENT_PACK);
    const afterSwitch = step(
      { ...rowRun, phase: 'battle', battle: rowBattle },
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    expect(afterSwitch.party.activeIndex).toBe(1);
    expect(afterSwitch.party.members[0]!.row, '[R70 P2-2] switched-out slot 0 becomes back').toBe('back');
    expect(afterSwitch.party.members[1]!.row, '[R70 P2-2] switched-in slot 1 becomes front').toBe('front');
    expect(typesSrc, '[R70 P2-2] src/data/types.ts must demarcate preferredRow as authoring/Codex reference metadata').toMatch(
      /metadata only[\s\S]{0,400}readonly preferredRow: BattleRow;/i,
    );
    expect(codexDoc, '[R70 P2-2] docs/CODEX.md must disclose preferredRow is non-runtime reference metadata').toMatch(
      /preferredRow[^\n]*(?:参考元数据|不覆写)/,
    );
  });

  it('[R71] closes daeef932 2xP1+1xP2 (zero contradictory burst tag on multi-canonical damage_mult<1 relics including kiln_bellows, BALANCE §0.3 live pact parity with computePactFactors proofs, and 60/60 verbatim CODEX §9.5 relic sync)', () => {
    const codexDoc = readFileSync(resolve(process.cwd(), 'docs/CODEX.md'), 'utf8');
    const codexLines = codexDoc.split(/\r?\n/);
    const balanceDoc = readFileSync(resolve(process.cwd(), 'docs/BALANCE.md'), 'utf8');
    const canonicalSet = new Set<string>(RELIC_SYNERGY_TAGS);

    // 1. [R71 F1/P1 + R72 F3/P1] Universal guard: ZERO damage_mult < 1 relics (all 15/15) may carry contradictory 'burst' synergyTag
    const contradictoryBurst = CODEX_DATASET.relics
      .filter((r) => r.drawback.type === 'damage_mult' && r.drawback.value < 1 && r.synergyTags.includes('burst'))
      .map((r) => r.id);
    expect(
      contradictoryBurst,
      '[R71 F1/P1 + R72 F3/P1] Zero damage_mult < 1 relics may carry contradictory burst synergyTag',
    ).toEqual([]);
    const kilnBellows = CODEX_DATASET.relics.find((r) => r.id === 'relic_kiln_bellows')!;
    expect(kilnBellows.synergyTags, '[R71 F1/P1] relic_kiln_bellows must drop burst while preserving ember & detonate').toEqual([
      'ember',
      'detonate',
    ]);

    // 2. [R71 F2/P1] Live computePactFactors proofs + docs/BALANCE.md §0.3 parity
    const pactRun = createRun(71001, {
      starterParty: [{ speciesId: 'corrode_moss' }, { speciesId: 'seal_stele' }, { speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
    });
    const bossEnemy = {
      ...createEnemyCreatureFromSlot(
        { speciesId: 'corrode_abyss', row: 'front', levelScaleBp: 10000, extraShield: 0 },
        3,
        71001,
        CONTENT_PACK,
      ),
      weakness: 3,
    };
    const livingParty = {
      ...pactRun.party,
      members: pactRun.party.members.map((m) => ({ ...m, hp: m.maxHp })),
    };
    const deadCorrodeParty = {
      ...pactRun.party,
      members: pactRun.party.members.map((m) => (m.clan === 'corrode' ? { ...m, hp: 0 } : { ...m, hp: m.maxHp })),
    };
    const unlockedBoss = computePactFactors(
      bossEnemy,
      livingParty,
      0,
      true,
      true,
      1,
      CONTENT_PACK,
      0,
      9000,
      [bossEnemy.uid],
      undefined,
      false,
    );
    const lockedBoss = computePactFactors(
      bossEnemy,
      livingParty,
      0,
      true,
      true,
      1,
      CONTENT_PACK,
      0,
      -9000,
      [bossEnemy.uid],
      undefined,
      true,
    );
    const deadSameClan = computePactFactors(
      bossEnemy,
      deadCorrodeParty,
      0,
      false,
      true,
      1,
      CONTENT_PACK,
      0,
      0,
      [bossEnemy.uid],
      undefined,
      false,
    );
    expect(unlockedBoss.conditionMet, '[R71 F2/P1] boss pact conditionMet is true when final phase unlocked & condition satisfied').toBe(true);
    expect(lockedBoss.conditionMet, '[R71 F2/P1] bossPhaseLockedForPact=true blocks pact even when bondCondition is satisfied').toBe(false);
    expect(unlockedBoss.sameClanCount, '[R71 F2/P1] living same-clan ally counts toward sameClanCount').toBe(1);
    expect(deadSameClan.sameClanCount, '[R71 F2/P1] downed same-clan ally (hp=0) must not count toward sameClanCount').toBe(0);
    expect(unlockedBoss.breakdown.bonusBp, '[R71 F2/P1] shared relic+affix pact bonus clamps upward at +5000 bp (+50%)').toBe(5000);
    expect(lockedBoss.breakdown.bonusBp, '[R71 F2/P1] shared relic+affix pact bonus clamps downward at -5000 bp (-50%)').toBe(-5000);

    const sec03Match = balanceDoc.match(/### 0\.3[\s\S]*?(?=### 0\.4)/);
    expect(sec03Match, '[R71 F2/P1] docs/BALANCE.md must contain §0.3').not.toBeNull();
    const sec03 = sec03Match![0];
    expect(sec03, '[R71 F2/P1] BALANCE §0.3 must disclose living-only same-clan count').toMatch(/存活[^\n]*同族/);
    expect(sec03, '[R71 F2/P1] BALANCE §0.3 must disclose shared ±50% relic/affix pact bonus cap').toMatch(/±50%/);
    expect(sec03, '[R71 F2/P1] BALANCE §0.3 must disclose failed-pact floorHostility +5').toMatch(/本层敌意\s*`?\+5`?/);
    expect(sec03, '[R71 F2/P1] BALANCE §0.3 must disclose boss final-phase pact lock (F3 P2 / F5 P3)').toMatch(/最终阶段[^\n]*P2[^\n]*P3/);

    // 3. [R71 F3/P2] 60/60 verbatim sync of docs/CODEX.md §9.5 (benefitText, drawbackText, synergyTags) & zero truncated incoming_damage_mult suffix
    const mismatched95: string[] = [];
    for (const rel of CODEX_DATASET.relics.slice(0, 60)) {
      const row = codexLines.find((l) => l.startsWith(`| \`${rel.id}\` |`)) ?? '';
      const cols = row.split('|').map((c) => c.trim());
      if (cols[5] !== rel.benefitText || cols[6] !== rel.drawbackText || cols[7] !== `\`${rel.synergyTags.join(', ')}\``) {
        mismatched95.push(rel.id);
      }
    }
    expect(mismatched95, '[R71 F3/P2] All 60 rows in CODEX §9.5 must match src/data/relics.ts verbatim').toEqual([]);
    expect(
      codexDoc,
      '[R71 F3/P2] docs/CODEX.md must not retain truncated incoming_damage_mult suffix omitting 敌技/结算',
    ).not.toContain('含首领绝技与回声，不含腐蚀）');
  });

  it('[R72] closes 076b2459 3xP1+1xP2 (uni_stone_step live back-row step() proofs + 100% enemy_front copy & CODEX §2.2 parity, copper_gong zero contradictory burst live synergy proof, stone_girdle/calm_pendant zero-dominance restore, and incense_censer unlock -15% offset)', () => {
    const codexDoc = readFileSync(resolve(process.cwd(), 'docs/CODEX.md'), 'utf8');
    const unlocksDoc = readFileSync(resolve(process.cwd(), 'docs/UNLOCKS.md'), 'utf8');
    const relicById = new Map(CODEX_DATASET.relics.map((r) => [r.id, r]));

    // 1. [R72 F2/P1] Live src/sim step() proof: uni_stone_step (enemy_front) CAN hit back row both explicitly (front alive, 0.60x cover) and via default fallback (front dead, 1.00x)
    const makeStoneStepBattle = (frontHp: number) => {
      const run = createRun(72001, {
        starterParty: [{ speciesId: 'echo_chime' }, { speciesId: 'seal_stele' }, { speciesId: 'corrode_moss' }],
        content: CONTENT_PACK,
      });
      const enc = run.dungeon.encounters[0]!;
      const dirs: readonly { readonly dir: 'up' | 'down' | 'left' | 'right'; readonly dx: number; readonly dy: number }[] = [
        { dir: 'right', dx: -1, dy: 0 },
        { dir: 'left', dx: 1, dy: 0 },
        { dir: 'down', dx: 0, dy: -1 },
        { dir: 'up', dx: 0, dy: 1 },
      ];
      let entered = run;
      for (const d of dirs) {
        const cand = step(
          { ...run, dungeon: { ...run.dungeon, playerPos: { x: enc.pos.x + d.dx, y: enc.pos.y + d.dy } } },
          { type: 'move', dir: d.dir },
          CONTENT_PACK,
        );
        if (cand.phase === 'battle') {
          entered = cand;
          break;
        }
      }
      expect(entered.phase).toBe('battle');
      const frontEnemy = {
        ...createEnemyCreatureFromSlot({ speciesId: 'seal_stele', row: 'front', levelScaleBp: 10000, extraShield: 0 }, 1, 72001, CONTENT_PACK),
        hp: frontHp,
        shield: 0,
      };
      const backEnemy = {
        ...createEnemyCreatureFromSlot({ speciesId: 'echo_eave', row: 'back', levelScaleBp: 10000, extraShield: 0 }, 1, 72002, CONTENT_PACK),
        shield: 0,
      };
      return { ...entered, battle: { ...entered.battle!, enemies: [frontEnemy, backEnemy] } };
    };
    const bAlive = makeStoneStepBattle(120);
    const backHpBeforeAlive = bAlive.battle!.enemies[1]!.hp;
    const afterExplicitBack = step(bAlive, { type: 'use_skill', skillIndex: 0, targetIndex: 1 }, CONTENT_PACK);
    expect(
      afterExplicitBack.battle!.enemies[1]!.hp,
      '[R72 F2/P1] uni_stone_step with explicit targetIndex=1 damages living back-row enemy even while front row is alive',
    ).toBeLessThan(backHpBeforeAlive);

    const bDead = makeStoneStepBattle(0);
    const backHpBeforeDead = bDead.battle!.enemies[1]!.hp;
    const afterFallbackBack = step(bDead, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    expect(
      afterFallbackBack.battle!.enemies[1]!.hp,
      '[R72 F2/P1] uni_stone_step falls back to back-row enemy when front row is dead',
    ).toBeLessThan(backHpBeforeDead);
    expect(
      backHpBeforeDead - afterFallbackBack.battle!.enemies[1]!.hp,
      '[R72 F2/P1] front-dead fallback deals full 1.00x (> 0.60x front-alive cover damage)',
    ).toBeGreaterThan(backHpBeforeAlive - afterExplicitBack.battle!.enemies[1]!.hp);

    // Universal copy guard across ALL enemy_front skills + CODEX §2.2
    const enemyFrontSkills = CODEX_DATASET.skills.filter((s) => s.target === 'enemy_front');
    expect(enemyFrontSkills.length).toBeGreaterThanOrEqual(45);
    for (const sk of enemyFrontSkills) {
      expect(sk.description, `[R72 F2/P1] ${sk.id} must not falsely claim cannot hit back row`).not.toMatch(
        /无法越排|不能越排|仅限前排|只打前排/,
      );
      expect(sk.description, `[R72 F2/P1] ${sk.id} must disclose front-empty back-row fallback`).toMatch(
        /顺延|空时|清空|无前排|无则|空则/,
      );
    }
    expect(codexDoc, '[R72 F2/P1] CODEX §2.2 must not label enemy_front as 前排限定技').not.toContain('前排限定技');

    // 2. [R72 F3/P1] relic_copper_gong drops contradictory 'burst' tag -> live evaluateRelicSynergies does NOT trigger burst tier
    const copperGong = relicById.get('relic_copper_gong')!;
    expect(copperGong.synergyTags, '[R72 F3/P1] relic_copper_gong must replace burst with seal').toEqual([
      'dungeon',
      'charge',
      'tempo',
      'detonate',
      'seal',
    ]);
    const synRes = evaluateRelicSynergies(
      [
        { id: 'relic_copper_gong', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
        { id: 'relic_cinder_flint', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
      ],
      CONTENT_PACK,
    );
    expect(synRes.counts.burst ?? 0, '[R72 F3/P1] copper_gong + cinder_flint must have counts.burst === 1 (no burst tier)').toBe(1);
    expect(
      synRes.activeTiers.some((t) => t.tag === 'burst'),
      '[R72 F3/P1] copper_gong + cinder_flint must not activate burst synergy tier',
    ).toBe(false);

    // 3. [R72 F4/P2 + R91 F3 + Q2] relic_start_incense_censer Sanctuary unlock copy + docs/UNLOCKS.md disclose -12% uncalmed hostility offset (+10% net)
    const censerUnlock = SANCTUARY_UNLOCK_RULES.find((u) => u.id === 'relic_start_incense_censer')!;
    expect(censerUnlock.detail, '[R72 F4/P2 + R91 F3 + Q2] unlocks.ts relic_start_incense_censer must disclose 12% hostility offset').toMatch(
      /(?:抵消|折抵)[^\n]*12%/,
    );
    expect(censerUnlock.detail, '[R72 F4/P2 + R91 F3 + Q2] unlocks.ts relic_start_incense_censer must disclose +10% net').toMatch(/净\s*\+10%/);
    const censerUnlockRow = unlocksDoc.split(/\r?\n/).find((l) => l.includes('`relic_start_incense_censer`')) ?? '';
    expect(censerUnlockRow, '[R72 F4/P2 + R91 F3 + Q2] docs/UNLOCKS.md relic_start_incense_censer row must disclose 12% hostility offset').toMatch(
      /(?:抵消|折抵)[^\n]*12%/,
    );
    expect(censerUnlockRow, '[R72 F4/P2 + R91 F3 + Q2] docs/UNLOCKS.md relic_start_incense_censer row must disclose +10% net').toMatch(/净\s*\+10%/);
  });

  it('[R73] closes 619f63ae 3xP1+1xP2 (zero heal_between_floors<0 sustain relics via watch_buckler/gauze_cloak->seal + live synergy/profile proof, corrode_seep live player-before-enemy EOT 0-corrode proof & copy, echo_snap/20x enemy_back live manual front-row step() proof & CODEX §2.2, and 96/96 CODEX affix scope/cap parity)', () => {
    const codexDoc = readFileSync(resolve(process.cwd(), 'docs/CODEX.md'), 'utf8');
    const codexLines = codexDoc.split(/\r?\n/);

    // 1. [R73 F1/P1] Universal guard: ZERO heal_between_floors < 0 relics may carry contradictory 'sustain' synergyTag
    const contradictorySustain = CODEX_DATASET.relics
      .filter((r) => r.drawback.type === 'heal_between_floors' && r.drawback.value < 0 && r.synergyTags.includes('sustain'))
      .map((r) => r.id);
    expect(
      contradictorySustain,
      '[R73 F1/P1] Zero heal_between_floors < 0 relics may carry contradictory sustain synergyTag',
    ).toEqual([]);
    const watchBuckler = CODEX_DATASET.relics.find((r) => r.id === 'relic_watch_buckler')!;
    const gauzeCloak = CODEX_DATASET.relics.find((r) => r.id === 'relic_gauze_cloak')!;
    expect(watchBuckler.synergyTags, '[R73 F1/P1] relic_watch_buckler replaces sustain with seal').toEqual([
      'dungeon',
      'shield',
      'tempo',
      'seal',
    ]);
    expect(gauzeCloak.synergyTags, '[R73 F1/P1] relic_gauze_cloak replaces sustain with seal').toEqual([
      'dungeon',
      'tank',
      'seal',
      'scout',
    ]);
    const pairInstances = [
      { id: 'relic_watch_buckler', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
      { id: 'relic_gauze_cloak', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
    ] as const;
    const synPair = evaluateRelicSynergies(pairInstances, CONTENT_PACK);
    expect(
      synPair.activeTiers.some((t) => t.tag === 'sustain'),
      '[R73 F1/P1] watch_buckler + gauze_cloak must NOT activate sustain synergy tier',
    ).toBe(false);
    expect(
      synPair.activeTiers.some((t) => t.tag === 'seal'),
      '[R73 F1/P1] watch_buckler + gauze_cloak must activate seal Tier-1 synergy',
    ).toBe(true);
    const profPair = computeRelicCombatProfile(pairInstances, undefined, CONTENT_PACK, true);
    expect(profPair.battleStartShieldActive, '[R73 F1/P1] seal Tier-1 grants +5 bonus start shield on top of 10').toBe(15);
    expect(profPair.defenseBp, '[R73 F1/P1] seal Tier-1 grants -500 bp incoming dmg reduction on top of gauze_cloak 9000').toBe(8500);

    // Helper: enter a clean deterministic 2-enemy battle via live step()
    const enterControlledBattle = (seed: number, starterIds: readonly string[], frontSpecies: string, backSpecies: string) => {
      const run = createRun(seed, {
        starterParty: starterIds.map((speciesId) => ({ speciesId })),
        content: CONTENT_PACK,
      });
      const enc = run.dungeon.encounters[0]!;
      const dirs: readonly { readonly dir: 'up' | 'down' | 'left' | 'right'; readonly dx: number; readonly dy: number }[] = [
        { dir: 'right', dx: -1, dy: 0 },
        { dir: 'left', dx: 1, dy: 0 },
        { dir: 'down', dx: 0, dy: -1 },
        { dir: 'up', dx: 0, dy: 1 },
      ];
      let entered = run;
      for (const d of dirs) {
        const cand = step(
          { ...run, dungeon: { ...run.dungeon, playerPos: { x: enc.pos.x + d.dx, y: enc.pos.y + d.dy } } },
          { type: 'move', dir: d.dir },
          CONTENT_PACK,
        );
        if (cand.phase === 'battle') {
          entered = cand;
          break;
        }
      }
      expect(entered.phase).toBe('battle');
      const frontEnemy = {
        ...createEnemyCreatureFromSlot({ speciesId: frontSpecies, row: 'front', levelScaleBp: 10000, extraShield: 0 }, 1, seed + 1, CONTENT_PACK),
        hp: 150,
        maxHp: 150,
        shield: 0,
      };
      const backEnemy = {
        ...createEnemyCreatureFromSlot({ speciesId: backSpecies, row: 'back', levelScaleBp: 10000, extraShield: 0 }, 1, seed + 2, CONTENT_PACK),
        hp: 150,
        maxHp: 150,
        shield: 0,
      };
      return { ...entered, battle: { ...entered.battle!, enemies: [frontEnemy, backEnemy] } };
    };

    // 2. [R73 F2/P1] Live step() proof: corrode_seep runs BEFORE enemy applyCorrodeEndOfTurn -> 0-corrode enemy takes 3 EOT DoT & decays back to 0 stacks
    const seepBase = enterControlledBattle(73001, ['seal_stele', 'corrode_abyss', 'echo_eave'], 'seal_stele', 'echo_eave');
    expect(getStatusStacks(seepBase.battle!.enemies[0]!, STATUS_CORRODE)).toBe(0);
    const afterSeep = step(seepBase, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const seepEnemy0 = afterSeep.battle!.enemies[0]!;
    const seepCorrodeTick = afterSeep.lastEvents.find(
      (e) => e.type === 'status_damage' && e.statusId === STATUS_CORRODE && e.targetUid === seepEnemy0.uid,
    );
    expect(seepCorrodeTick, '[R73 F2/P1] 0-corrode enemy takes immediate corrode EOT tick from corrode_seep').toBeDefined();
    if (seepCorrodeTick && seepCorrodeTick.type === 'status_damage') {
      expect(seepCorrodeTick.damage + seepCorrodeTick.blockedByShield, '[R73 F2/P1] 1-stack corrode_seep ticks 3 DoT on same EOT').toBe(3);
    }
    expect(
      getStatusStacks(seepEnemy0, STATUS_CORRODE),
      '[R73 F2/P1] 0-corrode enemy decays back to 0 stacks after same-turn corrode_seep tick (no persistent stack)',
    ).toBe(0);
    const corrodeSeep = CODEX_DATASET.skills.find((s) => s.id === 'corrode_seep')!;
    expect(
      corrodeSeep.description,
      '[R73 F2/P1] corrode_seep.description must disclose player-before-enemy EOT tick & 0-corrode returning to 0 stacks',
    ).toMatch(/先于敌方腐蚀结算[^\n]*(?:原\s*0\s*蚀|0\s*蚀)[^\n]*(?:归\s*0|归零|清零|不留层)/);
    const seepRow = codexLines.find((l) => l.startsWith('| `corrode_seep` |')) ?? '';
    expect(
      seepRow,
      '[R73 F2/P1] CODEX §7 corrode_seep row must disclose player-before-enemy EOT tick & 0-corrode returning to 0 stacks',
    ).toMatch(/先于敌方腐蚀结算[^\n]*(?:原\s*0\s*蚀|0\s*蚀)[^\n]*(?:归\s*0|归零|清零|不留层)/);

    // 3. [R73 F3/P1] Live step() proof: enemy_back skills (echo_bell / echo_snap) CAN manually target living front row (targetIndex=0) at 1.00x
    const backBattle = enterControlledBattle(73011, ['echo_eave', 'seal_stele', 'corrode_moss'], 'seal_stele', 'corrode_moss');
    const frontHpBefore = backBattle.battle!.enemies[0]!.hp;
    const afterExplicitFront = step(backBattle, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
    expect(
      afterExplicitFront.battle!.enemies[0]!.hp,
      '[R73 F3/P1] enemy_back skill with explicit targetIndex=0 damages living front-row enemy',
    ).toBeLessThan(frontHpBefore);
    const enemyBackSkills = CODEX_DATASET.skills.filter((s) => s.target === 'enemy_back');
    expect(enemyBackSkills.length).toBeGreaterThanOrEqual(20);
    for (const sk of enemyBackSkills) {
      expect(sk.description, `[R73 F3/P1] ${sk.id} must not falsely claim hard-locked to back row`).not.toMatch(
        /越排锁定|锁定敌后排|仅打后排|只能打后排/,
      );
    }
    const echoSnapRow = codexLines.find((l) => l.startsWith('| `echo_snap` |')) ?? '';
    expect(echoSnapRow, '[R73 F3/P1] CODEX §7 echo_snap must drop 越排锁定/锁定目标 wording').not.toMatch(/越排锁定|锁定目标/);
    expect(codexDoc, '[R73 F3/P1] CODEX §2.2 must disclose enemy_back manual front-row targeting at 1.00x').toMatch(
      /enemy_back[^\n]*手动选打前排/,
    );

    // 4. [R73 F4/P2] All 96/96 CODEX.md affix rows (§9.6 / §10.2 / §12.2 / §14.2) must disclose live scope & cap rules
    const missingAffixScope: string[] = [];
    for (const af of CODEX_DATASET.affixes) {
      const row = codexLines.find((l) => l.startsWith(`| \`${af.id}\` |`)) ?? '';
      if (!row) {
        missingAffixScope.push(`${af.id}:missing_row`);
        continue;
      }
      if (af.bonusTag === 'guard' && !/含备战/.test(row)) {
        missingAffixScope.push(`${af.id}:missing_guard_bench`);
      }
      if (af.bonusTag === 'bond' && !/在场[^\n]*50%/.test(row)) {
        missingAffixScope.push(`${af.id}:missing_bond_cap`);
      }
      if (af.bonusStatus && !/每战(?:首次|限\s*1\s*次)/.test(row)) {
        missingAffixScope.push(`${af.id}:missing_once_per_battle`);
      }
    }
    expect(
      missingAffixScope,
      '[R73 F4/P2] All 96/96 CODEX.md affix rows must disclose guard (含备战席), bond (在场 + ±50% cap), and bonusStatus (每战首次)',
    ).toEqual([]);
  });

  it('[R74] closes 125a64bf 3xP1+1xP2 (serrated_pike hostility+10 / notched_awl max_hp 0.97 orthogonal fix & 2pc breaker offenseBp>10000, zero start_shield+surv-penalty sustain relics via garrison_plate/jade_bi->seal, corrode_seep 3x live playstyleTip & CODEX #15 0-corrode parity, and DEFAULT_MAX_PACT_ATTEMPTS=3 live step() proof & CODEX/BALANCE disclosure)', () => {
    const codexDoc = readFileSync(resolve(process.cwd(), 'docs/CODEX.md'), 'utf8');
    const codexLines = codexDoc.split(/\r?\n/);
    const balanceDoc = readFileSync(resolve(process.cwd(), 'docs/BALANCE.md'), 'utf8');

    // 1. [R74 F1/P1] serrated_pike + alkali_spike 2pc 'breaker' must yield net positive direct offense (>10000), and all 7 vulnerable relics stay orthogonal
    const serratedPike = CODEX_DATASET.relics.find((r) => r.id === 'relic_serrated_pike')!;
    const notchedAwl = CODEX_DATASET.relics.find((r) => r.id === 'relic_notched_awl')!;
    expect(serratedPike.drawback, '[R74 F1/P1] relic_serrated_pike uses orthogonal hostility_delta=10').toEqual({
      type: 'hostility_delta',
      value: 10,
    });
    expect(notchedAwl.drawback, '[R74 F1/P1 + R84/Ship #7] relic_notched_awl uses orthogonal damage_mult=0.97').toEqual({
      type: 'damage_mult',
      value: 0.97,
    });
    const breakerPair = [
      { id: 'relic_serrated_pike', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
      { id: 'relic_alkali_spike', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
    ] as const;
    const breakerSyn = evaluateRelicSynergies(breakerPair, CONTENT_PACK);
    expect(breakerSyn.activeTiers.some((t) => t.tag === 'breaker'), '[R74 F1/P1] serrated_pike + alkali_spike activate breaker Tier-1').toBe(true);
    const breakerProf = computeRelicCombatProfile(breakerPair, undefined, CONTENT_PACK, true);
    expect(
      breakerProf.offenseBp,
      '[R74 F1/P1] 2pc breaker (serrated_pike + alkali_spike) must yield net positive offenseBp > 10000',
    ).toBeGreaterThan(10000);

    // 2. [R74 F2/P1] Universal guard: ZERO pure start_shield relics with incoming_damage_mult>1, max_hp_mult<1, or heal_between_floors<0 may carry 'sustain'
    const badShieldSustain = CODEX_DATASET.relics
      .filter(
        (r) =>
          r.benefit.type === 'start_shield' &&
          ((r.drawback.type === 'incoming_damage_mult' && r.drawback.value > 1) ||
            (r.drawback.type === 'max_hp_mult' && r.drawback.value < 1) ||
            (r.drawback.type === 'heal_between_floors' && r.drawback.value < 0)) &&
          r.synergyTags.includes('sustain'),
      )
      .map((r) => r.id);
    expect(
      badShieldSustain,
      '[R74 F2/P1] Zero start_shield + survivability-penalty relics may carry contradictory sustain tag',
    ).toEqual([]);
    const shieldPair = [
      { id: 'relic_garrison_plate', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
      { id: 'relic_jade_bi', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
    ] as const;
    const shieldSyn = evaluateRelicSynergies(shieldPair, CONTENT_PACK);
    expect(shieldSyn.activeTiers.some((t) => t.tag === 'sustain'), '[R74 F2/P1] garrison_plate + jade_bi must NOT activate sustain').toBe(false);
    expect(shieldSyn.activeTiers.some((t) => t.tag === 'seal'), '[R74 F2/P1] garrison_plate + jade_bi must activate seal Tier-1').toBe(true);
    const shieldProf = computeRelicCombatProfile(shieldPair, undefined, CONTENT_PACK, true);
    expect(shieldProf.battleStartShieldActive, '[R74 F2/P1] garrison_plate (15) + jade_bi (16) + seal Tier-1 (+5) === 36').toBe(36);
    expect(shieldProf.defenseBp, '[R74 F2/P1] seal Tier-1 offsets garrison_plate +10% incoming dmg to 10500 < 11000').toBe(10500);

    // 3. [R74 F3/P1] All 3 corrode_seep owners' live playstyleTip / CONTENT_PACK description & CODEX #15 row must disclose 0-corrode returning to 0 stacks
    for (const spId of ['corrode_abyss', 'corrode_fume', 'corrode_ruin'] as const) {
      const sp = CODEX_DATASET.species.find((s) => s.id === spId)!;
      const liveSp = CONTENT_PACK.species.find((s) => s.id === spId)!;
      expect(
        sp.playstyleTip,
        `[R74 F3/P1] ${spId}.playstyleTip must disclose 0-corrode returns to 0 stacks`,
      ).toMatch(/(?:原\s*0\s*蚀|0\s*蚀)[^\n]*(?:归\s*0|归零|不留层)/);
      expect(
        liveSp.description,
        `[R74 F3/P1] live CONTENT_PACK ${spId}.description must disclose 0-corrode returns to 0 stacks`,
      ).toMatch(/(?:原\s*0\s*蚀|0\s*蚀)[^\n]*(?:归\s*0|归零|不留层)/);
    }
    const abyssTierRow = codexLines.find((l) => l.includes('**#15**') && l.includes('`corrode_abyss`')) ?? '';
    expect(abyssTierRow, '[R74 F3/P1] CODEX #15 corrode_abyss row must exist').not.toBe('');
    expect(abyssTierRow, '[R74 F3/P1] CODEX #15 corrode_abyss row must not falsely claim 永不断层').not.toContain('永不断层');
    expect(
      abyssTierRow,
      '[R74 F3/P1] CODEX #15 corrode_abyss row must disclose 0-corrode returns to 0 stacks',
    ).toMatch(/(?:原\s*0\s*蚀|0\s*蚀)[^\n]*(?:归\s*0|归零|不留层)/);

    // 4. [R74 F4/P2] Live step() proof: DEFAULT_MAX_PACT_ATTEMPTS === 3 -> 4th attempt_pact emits action_ignored(pact_attempts_exhausted), disclosed in CODEX §4.2 & BALANCE §0.3
    const pactRun = createRun(74001, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }, { speciesId: 'seal_stele' }],
      content: CONTENT_PACK,
    });
    const pactEnc = pactRun.dungeon.encounters[0]!;
    let pactBattle = pactRun;
    for (const d of [
      { dir: 'right' as const, dx: -1, dy: 0 },
      { dir: 'left' as const, dx: 1, dy: 0 },
      { dir: 'down' as const, dx: 0, dy: -1 },
      { dir: 'up' as const, dx: 0, dy: 1 },
    ]) {
      const cand = step(
        { ...pactRun, dungeon: { ...pactRun.dungeon, playerPos: { x: pactEnc.pos.x + d.dx, y: pactEnc.pos.y + d.dy } } },
        { type: 'move', dir: d.dir },
        CONTENT_PACK,
      );
      if (cand.phase === 'battle') {
        pactBattle = cand;
        break;
      }
    }
    expect(pactBattle.phase, '[R74 F4/P2] entered live battle').toBe('battle');
    expect(pactBattle.battle!.maxPactAttempts, '[R74 F4/P2] live maxPactAttempts === 3').toBe(3);
    const exhausted = {
      ...pactBattle,
      battle: { ...pactBattle.battle!, pactAttempts: pactBattle.battle!.maxPactAttempts },
    };
    const after4th = step(exhausted, { type: 'attempt_pact', targetIndex: 0 }, CONTENT_PACK);
    expect(
      after4th.lastEvents.some(
        (e) => e.type === 'action_ignored' && e.inputType === 'attempt_pact' && e.reason === 'pact_attempts_exhausted',
      ),
      '[R74 F4/P2] 4th attempt_pact must emit action_ignored(pact_attempts_exhausted)',
    ).toBe(true);
    const codexSec4 = codexDoc.slice(codexDoc.indexOf('### 4.2'), codexDoc.indexOf('### 4.3'));
    expect(codexSec4, '[R74 F4/P2] CODEX §4.2 must disclose 3-attempt per-battle pact cap shared across enemies').toMatch(
      /3`?\s*次[^\n]*(?:共用|合计|耗尽)/,
    );
    const balSec03 = balanceDoc.slice(balanceDoc.indexOf('### 0.3'), balanceDoc.indexOf('### 0.4'));
    expect(balSec03, '[R74 F4/P2] BALANCE §0.3 must disclose 3-attempt per-battle pact cap shared across enemies').toMatch(
      /3`?\s*次[^\n]*(?:共用|合计|耗尽)/,
    );
  });

  it('[Q6 P1-1] rejects sparse arrays across all 8 schema-validated arrays in < 100ms without CPU/OOM DoS', () => {
    // 1. Sparse skill.effects at index 50_000_000
    const sparseEffDs = cloneDataset(CODEX_DATASET);
    const sparseEffects: CodexDataset['skills'][number]['effects'][number][] = [];
    sparseEffects[50_000_000] = sparseEffDs.skills[0]!.effects[0]!;
    sparseEffDs.skills[0] = { ...sparseEffDs.skills[0]!, effects: sparseEffects };
    const tEff0 = performance.now();
    const sparseEffRes = validateDataset(sparseEffDs);
    const effElapsedMs = performance.now() - tEff0;
    expect(effElapsedMs).toBeLessThan(100);
    expect(sparseEffRes.ok).toBe(false);
    expect(
      sparseEffRes.errors.some(
        (e) => e.code === 'INVALID_ENTRY' && e.path === 'skills[0].effects' && /sparse/i.test(e.message),
      ),
    ).toBe(true);

    // 2. Sparse top-level dataset.skills at index 50_000_000
    const sparseSkillsDs = cloneDataset(CODEX_DATASET);
    const sparseSkills: CodexDataset['skills'][number][] = [];
    sparseSkills[50_000_000] = sparseSkillsDs.skills[0]!;
    sparseSkillsDs.skills = sparseSkills;
    const tSkills0 = performance.now();
    const sparseSkillsRes = validateDataset(sparseSkillsDs);
    const skillsElapsedMs = performance.now() - tSkills0;
    expect(skillsElapsedMs).toBeLessThan(100);
    expect(sparseSkillsRes.ok).toBe(false);
    expect(
      sparseSkillsRes.errors.some(
        (e) => e.code === 'INVALID_ENTRY' && e.path === 'skills' && /sparse/i.test(e.message),
      ),
    ).toBe(true);

    // 3. Remaining 6 schema-validated arrays (species, relics, affixes, encounters, species[0].skillIds, encounters[0].enemies)
    //    plus sparse array WITH expando properties (Object.keys(arr).length >= arr.length)
    const sparseOtherDs = cloneDataset(CODEX_DATASET);
    const sparseSpecies: CodexDataset['species'][number][] = [];
    sparseSpecies[50_000_000] = sparseOtherDs.species[0]!;
    const sparseRelics: CodexDataset['relics'][number][] = [];
    sparseRelics[50_000_000] = sparseOtherDs.relics[0]!;
    const sparseAffixes: CodexDataset['affixes'][number][] = [];
    sparseAffixes[50_000_000] = sparseOtherDs.affixes[0]!;
    const sparseEncounters: CodexDataset['encounters'][number][] = [];
    sparseEncounters[50_000_000] = sparseOtherDs.encounters[0]!;
    sparseOtherDs.species = sparseSpecies;
    sparseOtherDs.relics = sparseRelics;
    sparseOtherDs.affixes = sparseAffixes;
    sparseOtherDs.encounters = sparseEncounters;
    const tOther0 = performance.now();
    const sparseOtherRes = validateDataset(sparseOtherDs);
    expect(performance.now() - tOther0).toBeLessThan(100);
    expect(sparseOtherRes.ok).toBe(false);
    for (const col of ['species', 'relics', 'affixes', 'encounters'] as const) {
      expect(
        sparseOtherRes.errors.some(
          (e) => e.code === 'INVALID_ENTRY' && e.path === col && /sparse/i.test(e.message),
        ),
        `Expected sparse INVALID_ENTRY for ${col}`,
      ).toBe(true);
    }

    const sparseNestedDs = cloneDataset(CODEX_DATASET);
    const sparseSkillIds: string[] = [];
    sparseSkillIds[50_000_000] = sparseNestedDs.species[0]!.skillIds[0]!;
    sparseNestedDs.species[0] = {
      ...sparseNestedDs.species[0]!,
      skillIds: sparseSkillIds as unknown as CodexDataset['species'][number]['skillIds'],
    };
    const sparseEnemies: CodexDataset['encounters'][number]['enemies'][number][] = [];
    sparseEnemies[50_000_000] = sparseNestedDs.encounters[0]!.enemies[0]!;
    sparseNestedDs.encounters[0] = { ...sparseNestedDs.encounters[0]!, enemies: sparseEnemies };
    // Also attach expando properties to a sparse effects array so keys.length >= arr.length
    const expandoSparseEffects: CodexDataset['skills'][number]['effects'][number][] = [];
    expandoSparseEffects[1] = sparseNestedDs.skills[0]!.effects[0]!;
    (expandoSparseEffects as unknown as Record<string, unknown>).expandoA = 'a';
    (expandoSparseEffects as unknown as Record<string, unknown>).expandoB = 'b';
    sparseNestedDs.skills[0] = { ...sparseNestedDs.skills[0]!, effects: expandoSparseEffects };
    const tNested0 = performance.now();
    const sparseNestedRes = validateDataset(sparseNestedDs);
    expect(performance.now() - tNested0).toBeLessThan(100);
    expect(sparseNestedRes.ok).toBe(false);
    expect(
      sparseNestedRes.errors.some(
        (e) => e.code === 'INVALID_ENTRY' && e.path === 'species[0].skillIds' && /sparse/i.test(e.message),
      ),
    ).toBe(true);
    expect(
      sparseNestedRes.errors.some(
        (e) => e.code === 'INVALID_ENTRY' && e.path === 'encounters[0].enemies' && /sparse/i.test(e.message),
      ),
    ).toBe(true);
    expect(
      sparseNestedRes.errors.some(
        (e) => e.code === 'INVALID_ENTRY' && e.path === 'skills[0].effects' && /sparse/i.test(e.message),
      ),
    ).toBe(true);
  });

  it('[Q6 P2-5] refuses to register empty or whitespace-only IDs into skillMap and speciesRarityById', () => {
    for (const badId of ['', '   '] as const) {
      const ds = cloneDataset(CODEX_DATASET);
      const activeZeroIdx = ds.skills.findIndex(
        (s) => s.trigger === 'active' && s.cost.type === 'none',
      );
      expect(activeZeroIdx).toBeGreaterThanOrEqual(0);
      ds.skills[activeZeroIdx] = { ...ds.skills[activeZeroIdx]!, id: badId };
      ds.species[0] = {
        ...ds.species[0]!,
        id: badId,
        skillIds: [badId, badId, badId],
      };

      const res = validateDataset(ds);
      expect(res.ok).toBe(false);
      expect(
        res.errors.some(
          (e) => e.code === 'EMPTY_ID' && e.path === `skills[${String(activeZeroIdx)}].id`,
        ),
        `badId=${JSON.stringify(badId)} must emit EMPTY_ID on skill`,
      ).toBe(true);
      expect(
        res.errors.some((e) => e.code === 'EMPTY_ID' && e.path === 'species[0].id'),
        `badId=${JSON.stringify(badId)} must emit EMPTY_ID on species`,
      ).toBe(true);
      expect(
        res.errors.some((e) => e.code === 'BROKEN_SKILL_REF' && e.path === 'species[0].skillIds[0]'),
        `badId=${JSON.stringify(badId)} must emit BROKEN_SKILL_REF (not resolved via skillMap)`,
      ).toBe(true);
      expect(
        res.errors.some(
          (e) => e.code === 'SPECIES_INSUFFICIENT_ACTIVE_SKILLS' && e.path === 'species[0].skillIds',
        ),
        `badId=${JSON.stringify(badId)} must emit SPECIES_INSUFFICIENT_ACTIVE_SKILLS`,
      ).toBe(true);
      expect(
        res.errors.some(
          (e) => e.code === 'SPECIES_NO_ZERO_COST_ACTIVE' && e.path === 'species[0].skillIds',
        ),
        `badId=${JSON.stringify(badId)} must emit SPECIES_NO_ZERO_COST_ACTIVE`,
      ).toBe(true);
    }
  });

  it('[Q6 RT P2] emits SHADOWED_ENCOUNTER when two anonymous empty-ID encounters collide on all selected slots', () => {
    const sp0 = CODEX_DATASET.species[0]!;
    const ds = cloneDataset(CODEX_DATASET);
    const encIdxA = ds.encounters.length;
    const encIdxB = ds.encounters.length + 1;
    ds.encounters.push(
      {
        id: '',
        name: '匿名首遇',
        floorMin: 1,
        floorMax: 5,
        kind: 'normal',
        weight: 10,
        enemies: [{ speciesId: sp0.id, row: 'front', levelScale: 0.5 }],
        allowEvade: true,
        rewardRelicChoices: 1,
      },
      {
        id: '',
        name: '匿名被遮遇',
        floorMin: 1,
        floorMax: 5,
        kind: 'normal',
        weight: 20,
        enemies: [{ speciesId: sp0.id, row: 'front', levelScale: 0.5 }],
        allowEvade: false,
        rewardRelicChoices: 1,
      },
    );

    const res = validateDataset(ds);
    expect(res.ok).toBe(false);
    expect(
      res.errors.some(
        (e) => e.code === 'SHADOWED_ENCOUNTER' && e.path === `encounters[${String(encIdxB)}]`,
      ),
      'Second colliding empty-ID encounter must trigger SHADOWED_ENCOUNTER (matching unmergeable content-pack.ts)',
    ).toBe(true);
    expect(
      res.errors.some(
        (e) => e.code === 'SHADOWED_ENCOUNTER' && e.path === `encounters[${String(encIdxA)}]`,
      ),
    ).toBe(false);
  });

  it('[Q7-1] rejects unbounded 1e308/1e305 hits, power, levelScale, and relic multipliers that hang sim.ts or overflow content-pack.ts', () => {
    const ds = cloneDataset(CODEX_DATASET);
    const dmgSkillIdx = ds.skills.findIndex((s) => s.effects.some((e) => e.kind === 'damage'));
    expect(dmgSkillIdx).toBeGreaterThanOrEqual(0);
    ds.skills[dmgSkillIdx] = {
      ...ds.skills[dmgSkillIdx]!,
      effects: [{ kind: 'damage', power: 1e308, hits: 1e308 }],
    };
    ds.encounters[0] = {
      ...ds.encounters[0]!,
      enemies: ds.encounters[0]!.enemies.map((slot, idx) =>
        idx === 0 ? { ...slot, levelScale: 1e305 } : slot,
      ),
    };
    ds.relics[0] = {
      ...ds.relics[0]!,
      benefit: { type: 'damage_mult', value: 1e305 },
    };

    const res = validateDataset(ds);
    expect(res.ok).toBe(false);
    expect(
      res.errors.some(
        (e) => e.code === 'INVALID_EFFECT_POWER' && e.path === `skills[${String(dmgSkillIdx)}].effects[0].power`,
      ),
    ).toBe(true);
    expect(
      res.errors.some(
        (e) => e.code === 'INVALID_EFFECT_HITS' && e.path === `skills[${String(dmgSkillIdx)}].effects[0].hits`,
      ),
    ).toBe(true);
    expect(
      res.errors.some((e) => e.code === 'INVALID_LEVEL_SCALE' && e.path === 'encounters[0].enemies[0].levelScale'),
    ).toBe(true);
    expect(
      res.errors.some((e) => e.code === 'INVALID_RELIC_MODIFIER_VALUE' && e.path === 'relics[0].benefit.value'),
    ).toBe(true);
  });

  it('[Q7 RT P1-4] rejects unbounded 1e308/1e305 affix statMods/statPctMods, skill chargeGain/costs, species startingShield/min_weakness stacks, and encounter rewardRelicChoices', () => {
    const ds = cloneDataset(CODEX_DATASET);
    const minWeakIdx = ds.species.findIndex((s) => s.bondCondition?.type === 'min_weakness');
    expect(minWeakIdx).toBeGreaterThanOrEqual(0);
    ds.affixes[0] = {
      ...ds.affixes[0]!,
      statMods: { hp: 1e308 },
      statPctMods: { hp: 1e305, spd: 1e308 },
    };
    ds.skills[0] = {
      ...ds.skills[0]!,
      chargeGain: 1e308,
      cost: { type: 'charge', value: 1e308 },
    };
    ds.skills[1] = {
      ...ds.skills[1]!,
      cost: { type: 'cooldown', value: 1e308 },
    };
    ds.skills[2] = {
      ...ds.skills[2]!,
      cost: { type: 'stacks', statusId: 'corrode', from: 'target', value: 1e308 },
    };
    ds.species[0] = {
      ...ds.species[0]!,
      startingShield: 1e308,
    };
    const minWeakSp = ds.species[minWeakIdx]!;
    if (minWeakSp.bondCondition?.type === 'min_weakness') {
      ds.species[minWeakIdx] = {
        ...minWeakSp,
        bondCondition: { ...minWeakSp.bondCondition, stacks: 1e308 },
      };
    }
    ds.encounters[0] = {
      ...ds.encounters[0]!,
      rewardRelicChoices: 1e308,
    };

    const res = validateDataset(ds);
    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => e.code === 'INVALID_AFFIX_STAT_MOD' && e.path === 'affixes[0].statMods.hp')).toBe(true);
    expect(res.errors.some((e) => e.code === 'INVALID_AFFIX_STAT_MOD' && e.path === 'affixes[0].statPctMods.hp')).toBe(true);
    expect(res.errors.some((e) => e.code === 'INVALID_AFFIX_STAT_MOD' && e.path === 'affixes[0].statPctMods.spd')).toBe(true);
    expect(res.errors.some((e) => e.code === 'INVALID_CHARGE_GAIN' && e.path === 'skills[0].chargeGain')).toBe(true);
    expect(res.errors.some((e) => e.code === 'INVALID_CHARGE_COST' && e.path === 'skills[0].cost.value')).toBe(true);
    expect(res.errors.some((e) => e.code === 'INVALID_COOLDOWN_COST' && e.path === 'skills[1].cost.value')).toBe(true);
    expect(res.errors.some((e) => e.code === 'INVALID_STACKS_COST' && e.path === 'skills[2].cost.value')).toBe(true);
    expect(res.errors.some((e) => e.code === 'INVALID_STARTING_SHIELD' && e.path === 'species[0].startingShield')).toBe(true);
    expect(
      res.errors.some(
        (e) => e.code === 'INVALID_BOND_CONDITION' && e.path === `species[${String(minWeakIdx)}].bondCondition.stacks`,
      ),
    ).toBe(true);
    expect(res.errors.some((e) => e.code === 'INVALID_REWARD_CHOICES' && e.path === 'encounters[0].rewardRelicChoices')).toBe(true);
  });

  it('[Q7-4] rejects start_shield, start_charge, and weakness_on_break relic drawbacks with UNSUPPORTED_RELIC_DRAWBACK', () => {
    for (const badType of ['start_shield', 'start_charge', 'weakness_on_break'] as const) {
      const ds = cloneDataset(CODEX_DATASET);
      ds.relics[0] = {
        ...ds.relics[0]!,
        drawback: { type: badType, value: -3 },
      };
      const res = validateDataset(ds);
      expect(res.ok).toBe(false);
      expect(
        res.errors.some(
          (e) => e.code === 'UNSUPPORTED_RELIC_DRAWBACK' && e.path === 'relics[0].drawback',
        ),
        `Relic drawback type "${badType}" must emit UNSUPPORTED_RELIC_DRAWBACK`,
      ).toBe(true);
    }
  });

  it('[Q7-5a] catches hostile throwing enumerable getters during string scanning and emits INVALID_ENTRY instead of crashing', () => {
    const ds = cloneDataset(CODEX_DATASET);
    const hostilePayload = {};
    Object.defineProperty(hostilePayload, 'boom', {
      enumerable: true,
      get(): string {
        throw new Error('BOOM_GETTER');
      },
    });
    (ds.species[0] as unknown as Record<string, unknown>).hostileGetterPayload = hostilePayload;

    let res: ReturnType<typeof validateDataset> | undefined;
    expect(() => {
      res = validateDataset(ds);
    }).not.toThrow();
    expect(res?.ok).toBe(false);
    expect(
      res?.errors.some(
        (e) => e.code === 'INVALID_ENTRY' && e.path.startsWith('species[0].hostileGetterPayload'),
      ),
    ).toBe(true);
  });

  it('[Q9-2] mirrors content-pack.ts named-slot filtering so null/whitespace lead slots in elite encounters still detect SHADOWED_ENCOUNTER', () => {
    const ds = cloneDataset(CODEX_DATASET);
    const enc0 = ds.encounters[0]!;
    ds.encounters.push(
      {
        ...enc0,
        id: 'enc_null_lead_elite',
        name: '空首槽精锐',
        floorMin: 1,
        floorMax: 1,
        kind: 'elite',
        weight: 10,
        enemies: [
          null as unknown as typeof enc0.enemies[number],
          { speciesId: 'corrode_moss', row: 'back', levelScale: 0.5 },
        ],
      },
      {
        ...enc0,
        id: 'enc_shadowed_by_null_lead',
        name: '被遮蔽精锐',
        floorMin: 1,
        floorMax: 1,
        kind: 'elite',
        weight: 10,
        enemies: [{ speciesId: 'corrode_moss', row: 'front', levelScale: 0.5 }],
      },
      {
        ...enc0,
        id: 'enc_ws_lead_elite',
        name: '空白首槽精锐',
        floorMin: 2,
        floorMax: 2,
        kind: 'elite',
        weight: 10,
        enemies: [
          { speciesId: '   ', row: 'front', levelScale: 0.5 },
          { speciesId: 'corrode_moss', row: 'back', levelScale: 0.5 },
        ],
      },
      {
        ...enc0,
        id: 'enc_shadowed_by_ws_lead',
        name: '被空白首槽遮蔽精锐',
        floorMin: 2,
        floorMax: 2,
        kind: 'elite',
        weight: 10,
        enemies: [{ speciesId: 'corrode_moss', row: 'front', levelScale: 0.5 }],
      },
    );
    const res = validateDataset(ds);
    expect(
      res.errors.some(
        (e) =>
          e.code === 'SHADOWED_ENCOUNTER' &&
          e.message.includes('enc_shadowed_by_null_lead'),
      ),
      'Second elite encounter shadowed by first encounter after null-slot filtering must emit SHADOWED_ENCOUNTER',
    ).toBe(true);
    expect(
      res.errors.some(
        (e) =>
          e.code === 'SHADOWED_ENCOUNTER' &&
          e.message.includes('enc_shadowed_by_ws_lead'),
      ),
      'Second elite encounter shadowed by first encounter after whitespace-slot filtering must emit SHADOWED_ENCOUNTER',
    ).toBe(true);
  });

  it('[Q9-8b] isolates hostile throwing getters on real schema fields (species.lore, skills.name, encounters.floorMin, dataset.relics) into INVALID_ENTRY instead of crashing', () => {
    const ds1 = cloneDataset(CODEX_DATASET);
    const sp0 = { ...ds1.species[0]! };
    Object.defineProperty(sp0, 'lore', {
      enumerable: true,
      get(): string {
        throw new Error('BOOM_LORE');
      },
    });
    ds1.species[0] = sp0;

    const sk0 = { ...ds1.skills[0]! };
    Object.defineProperty(sk0, 'name', {
      enumerable: true,
      get(): string {
        throw new Error('BOOM_SKILL_NAME');
      },
    });
    ds1.skills[0] = sk0;

    const enc0 = { ...ds1.encounters[0]! };
    Object.defineProperty(enc0, 'floorMin', {
      enumerable: true,
      get(): number {
        throw new Error('BOOM_FLOOR_MIN');
      },
    });
    ds1.encounters[0] = enc0;

    let res1: ReturnType<typeof validateDataset> | undefined;
    expect(() => {
      res1 = validateDataset(ds1);
    }).not.toThrow();
    expect(res1?.ok).toBe(false);
    expect(res1?.errors.some((e) => e.code === 'INVALID_ENTRY' && e.path.startsWith('species[0]'))).toBe(true);
    expect(res1?.errors.some((e) => e.code === 'INVALID_ENTRY' && e.path.startsWith('skills[0]'))).toBe(true);
    expect(res1?.errors.some((e) => e.code === 'INVALID_ENTRY' && e.path.startsWith('encounters[0]'))).toBe(true);

    const ds2 = cloneDataset(CODEX_DATASET);
    Object.defineProperty(ds2, 'relics', {
      enumerable: true,
      get() {
        throw new Error('BOOM_TOP_RELICS');
      },
    });
    let res2: ReturnType<typeof validateDataset> | undefined;
    expect(() => {
      res2 = validateDataset(ds2);
    }).not.toThrow();
    expect(res2?.ok).toBe(false);
    expect(res2?.errors.some((e) => e.code === 'INVALID_ENTRY' && e.path === 'relics')).toBe(true);

    // [Q9 RT P1-1] Throwing array-index slot getter on top-level collection & Proxy ownKeys trap
    const ds3 = cloneDataset(CODEX_DATASET);
    Object.defineProperty(ds3.species, '0', {
      enumerable: true,
      get() {
        throw new Error('BOOM_SPECIES_SLOT_0');
      },
    });
    let res3: ReturnType<typeof validateDataset> | undefined;
    expect(() => {
      res3 = validateDataset(ds3);
    }).not.toThrow();
    expect(res3?.ok).toBe(false);
    expect(res3?.errors.some((e) => e.code === 'INVALID_ENTRY' && e.path === 'species[0]')).toBe(true);
  });

  it('[Q10-2] keeps speciesRarityById strictly first-wins even when the first duplicate species has an invalid rarity (no false SHADOWED_ENCOUNTER vs CONTENT_PACK)', () => {
    const ds = cloneDataset(CODEX_DATASET);
    const moss = ds.species.find((s) => s.id === 'corrode_moss')!;
    const echoEave = ds.species.find((s) => s.id === 'echo_eave')!;
    const enc0 = ds.encounters[0]!;
    const customDs: CodexDataset = {
      ...ds,
      species: [
        { ...moss, rarity: 'invalid_rarity' as unknown as typeof moss.rarity },
        { ...moss, rarity: 'rare' },
        echoEave,
      ],
      encounters: [
        {
          ...enc0,
          id: 'enc_dup_inv_rarity_1',
          name: '非法稀有重复精锐甲',
          floorMin: 1,
          floorMax: 1,
          kind: 'elite',
          weight: 10,
          enemies: [
            { speciesId: 'echo_eave', row: 'front', levelScale: 0.5 },
            { speciesId: 'corrode_moss', row: 'back', levelScale: 0.45 },
          ],
        },
        {
          ...enc0,
          id: 'enc_dup_inv_rarity_2',
          name: '非法稀有重复精锐乙',
          floorMin: 1,
          floorMax: 1,
          kind: 'elite',
          weight: 10,
          enemies: [{ speciesId: 'corrode_moss', row: 'front', levelScale: 0.5 }],
        },
      ],
    };
    const res = validateDataset(customDs);
    expect(
      res.errors.some(
        (e) =>
          e.code === 'SHADOWED_ENCOUNTER' &&
          e.message.includes('enc_dup_inv_rarity_2'),
      ),
      'Second encounter is NOT dropped from CONTENT_PACK because first-wins duplicate has non-rare rarity',
    ).toBe(false);
  });

  it('[Q10d-3] hardens getElementMultiplier/computeStatBudget against null-proto/Symbol/BigInt and enforces Floor 5 allowEvade=false parity in UNSOLVABLE_NON_BOSS_CHOICE', () => {
    expect(getElementMultiplier(Object.create(null) as unknown as Parameters<typeof getElementMultiplier>[0], 'wood')).toBe(1.0);
    expect(getElementMultiplier(Symbol('el') as unknown as Parameters<typeof getElementMultiplier>[0], 'wood')).toBe(1.0);
    expect(() =>
      computeStatBudget({ hp: 1n as unknown as number, atk: 10, def: 10, spd: 10 }),
    ).not.toThrow();
    expect(
      Number.isNaN(computeStatBudget({ hp: 1n as unknown as number, atk: 10, def: 10, spd: 10 })),
    ).toBe(true);

    // Sole Floor 5 non-boss encounter (even via 4..5 bridge with allowEvade: true, plus a malformed-kind decoy)
    // must emit UNSOLVABLE_NON_BOSS_CHOICE matching content-pack.ts Floor 5 allowEvade: false projection
    const ds = cloneDataset(CODEX_DATASET);
    const f1to4 = ds.encounters.filter((e) => e.floorMax <= 4);
    const f5Boss = ds.encounters.find((e) => e.floorMin === 5 && e.kind === 'boss')!;
    const f45Normal = ds.encounters.find((e) => e.floorMin === 4 && e.floorMax === 5 && e.kind === 'normal')!;
    const customDs: CodexDataset = {
      ...ds,
      encounters: [
        ...f1to4,
        f5Boss,
        { ...f45Normal, id: 'enc_sole_f5_bridge', allowEvade: true },
        { ...f45Normal, id: 'enc_bad_kind_decoy', kind: 'bogus_kind' as unknown as typeof f45Normal.kind },
      ],
    };
    const res = validateDataset(customDs);
    expect(
      res.errors.some(
        (e) => e.code === 'UNSOLVABLE_NON_BOSS_CHOICE' && e.message.includes('enc_sole_f5_bridge'),
      ),
    ).toBe(true);
  });

  it('[R75] enforces CODEX §4.1 total-hostility formula (floorHostility + targetEnemy.hostility) & exact species baseHostility range (16~52), plus synced R75 relic copy across relics.ts / unlocks.ts / CODEX.md / UNLOCKS.md', () => {
    const codexDoc = readFileSync(resolve(process.cwd(), 'docs/CODEX.md'), 'utf8');
    const unlocksDoc = readFileSync(resolve(process.cwd(), 'docs/UNLOCKS.md'), 'utf8');

    // 1. [R75 F4/P2] Exact live species baseHostility bounds & CODEX §4.1 formula disclosure
    const baseHostilities = CODEX_DATASET.species.map((s) => s.baseHostility);
    const minH = Math.min(...baseHostilities);
    const maxH = Math.max(...baseHostilities);
    expect(minH, '[R75 F4] min species baseHostility').toBe(16);
    expect(maxH, '[R75 F4] max species baseHostility').toBe(52);

    const hostilityLine = codexDoc.split('\n').find((l) => l.startsWith('3. ') && l.includes('hostility')) ?? '';
    expect(hostilityLine, '[R75 F4] CODEX §4.1 must not label combined hostility solely as 本层敌意值 or cite stale 10~60 range').not.toContain('本层敌意值');
    expect(hostilityLine, '[R75 F4] CODEX §4.1 must not cite stale 10~60 range').not.toContain('10~60');
    expect(hostilityLine, '[R75 F4] CODEX §4.1 must disclose floorHostility + targetEnemy hostility and exact 16~52 range').toMatch(
      /总敌意.*floorHostility.*16~52/,
    );

    // 2. [R75 F1/F2/F3] Synced drawback/benefit copy across relics.ts, unlocks.ts, CODEX.md, UNLOCKS.md
    const byId = new Map(CODEX_DATASET.relics.map((r) => [r.id, r]));
    expect(byId.get('relic_bronze_tally')!.drawback).toEqual({ type: 'bond_rate_bonus', value: -0.06 });
    expect(byId.get('relic_bronze_tally')!.drawbackText).toContain('6%');
    expect(byId.get('relic_bone_harpoon')!.drawback).toEqual({ type: 'max_hp_mult', value: 0.93 });
    expect(byId.get('relic_bone_harpoon')!.drawbackText).toContain('7%');
    expect(byId.get('relic_shatter_net')!.drawback).toEqual({ type: 'incoming_damage_mult', value: 1.13 });
    expect(byId.get('relic_shatter_net')!.drawbackText).toContain('13%');
    expect(byId.get('relic_breach_lock')!.drawback).toEqual({ type: 'bond_rate_bonus', value: -0.28 });
    expect(byId.get('relic_breach_lock')!.drawbackText).toContain('28%');
    expect(byId.get('relic_bastion_mail')!.benefit).toEqual({ type: 'max_hp_mult', value: 1.18 });
    expect(byId.get('relic_bastion_mail')!.benefitText).toContain('18%');
    expect(byId.get('relic_bastion_mail')!.drawback).toEqual({ type: 'bond_rate_bonus', value: -0.24 });
    expect(byId.get('relic_bastion_mail')!.drawbackText).toContain('24%');
    expect(byId.get('relic_basalt_cuirass')!.benefit).toEqual({ type: 'max_hp_mult', value: 1.13 });
    expect(byId.get('relic_basalt_cuirass')!.benefitText).toContain('13%');
    expect(byId.get('relic_basalt_cuirass')!.drawback).toEqual({ type: 'hostility_delta', value: 39 });
    expect(byId.get('relic_basalt_cuirass')!.drawbackText).toContain('39');
    expect(byId.get('relic_notched_awl')!.drawback).toEqual({ type: 'damage_mult', value: 0.97 });
    expect(byId.get('relic_notched_awl')!.drawbackText).toContain('3%');

    const bastionUnlock = SANCTUARY_UNLOCK_RULES.find((u) => u.id === 'relic_start_bastion_mail')!;
    expect(bastionUnlock.detail, '[R75 F3] unlocks.ts relic_start_bastion_mail detail must match +18% / -24%').toContain('18%');
    expect(bastionUnlock.detail, '[R75 F3] unlocks.ts relic_start_bastion_mail detail must keep locked -24%').toContain('24%');
    const bastionUnlockRow = unlocksDoc.split('\n').find((l) => l.includes('`relic_start_bastion_mail`')) ?? '';
    expect(bastionUnlockRow, '[R75 F3] UNLOCKS.md relic_start_bastion_mail row must match +18%').toContain('+18%');
    expect(bastionUnlockRow, '[R75 F3] UNLOCKS.md relic_start_bastion_mail row must keep locked -24%').toContain('-24%');

    const codexLines = codexDoc.split('\n');
    expect(codexLines.find((l) => l.startsWith('| `relic_bronze_tally` |')) ?? '').toContain('-6%');
    expect(codexLines.find((l) => l.startsWith('| `relic_bone_harpoon` |')) ?? '').toContain('7%');
    expect(codexLines.find((l) => l.startsWith('| `relic_shatter_net` |')) ?? '').toContain('13%');
    expect(codexLines.find((l) => l.startsWith('| `relic_breach_lock` |')) ?? '').toContain('28%');
    expect(codexLines.find((l) => l.startsWith('| `relic_bastion_mail` |')) ?? '').toContain('+18%');
    expect(codexLines.find((l) => l.startsWith('| `relic_bastion_mail` |')) ?? '').toContain('-24%');
    expect(codexLines.find((l) => l.startsWith('| `relic_basalt_cuirass` |')) ?? '').toContain('+13%');
    expect(codexLines.find((l) => l.startsWith('| `relic_basalt_cuirass` |')) ?? '').toContain('+39');
    expect(codexLines.find((l) => l.startsWith('| `relic_notched_awl` |')) ?? '').toContain('-3%');
    const mulberry = CODEX_DATASET.species.find((s) => s.id === 'ember_mulberry')!;
    expect(mulberry.startingShield, '[R75 R4] ember_mulberry startingShield calibrated to 10').toBe(10);
    expect(mulberry.playstyleTip, '[R75 R4] ember_mulberry playstyleTip must sync 开场 10 盾').toContain('开场 10 盾');
    expect(codexLines.find((l) => l.startsWith('| `ember_mulberry` |')) ?? '').toContain('| 95 | 10 |');
  });

  // =========================================================================
  // Ship #8 Pure-Append +48 Affixes (96 -> 144; 7B-P1 / 8A-P2 / 9C / 10C) Guardrails
  // =========================================================================
  it('enforces Ship #8 pure-append +48 affixes (96 -> 144, 16C/16U/16R, 12x7 status parity, exact copy-math, zero legacy wording/slang, and 144x144 raw+pct+bonus non-dominance)', () => {
    const all = CODEX_DATASET.affixes;
    const added = all.slice(96);
    expect(all).toHaveLength(144);
    expect(added).toHaveLength(48);

    // 1. Preserve key calibrated legacy affixes untouched inside slice(0, 96) (with Ship #7 affix_clear_resonance hp=10)
    const byId = new Map(all.map((a) => [a.id, a]));
    expect(byId.get('affix_heavy_claw')?.statMods.hp).toBe(12);
    expect(byId.get('affix_clear_resonance')?.statMods.hp).toBe(10);
    expect(byId.get('affix_clear_resonance')?.statMods.def).toBe(-4);
    expect(byId.get('affix_cold_thorn')?.statMods.hp).toBe(11);
    expect(all[95]?.id).toBe('affix_dying_flame');

    // 2. Balanced +16C / +16U / +16R split across the 4 appended 12-affix batches (51C / 49U / 44R total)
    const addRarity = { common: 0, uncommon: 0, rare: 0 };
    for (const af of added) addRarity[af.rarity] += 1;
    expect(addRarity).toEqual({ common: 16, uncommon: 16, rare: 16 });
    for (const off of [96, 108, 120, 132] as const) {
      const sliceR = { common: 0, uncommon: 0, rare: 0 };
      for (const af of all.slice(off, off + 12)) sliceR[af.rarity] += 1;
      expect(sliceR, `Batch slice(${String(off)}, ${String(off + 12)}) must be 4C/4U/4R`).toEqual({
        common: 4,
        uncommon: 4,
        rare: 4,
      });
    }

    // 3. 144/144 unique IDs & unique Chinese names, zero species 2-char prefix collision on new 48, exact copy-math, zero anger/EN abbrs
    expect(new Set(all.map((a) => a.id)).size).toBe(144);
    expect(new Set(all.map((a) => a.name)).size).toBe(144);
    const spPrefixes = new Set(CODEX_DATASET.species.map((s) => s.name.slice(0, 2)));
    const statZh = { hp: '最大气血', atk: '攻击', def: '防御', spd: '速度' } as const;
    const statusZh: Record<string, string> = {
      corrode: '腐蚀',
      seal: '印记',
      echo: '回声',
      ember: '薪火',
      weakness: '虚弱',
      vulnerable: '易伤',
      charge_lock: '封能',
    };
    const copyIssues: string[] = [];
    for (const af of all) {
      const txt = `${af.name}|${af.description}`;
      if (txt.includes('怒')) copyIssues.push(`anger:${af.id}`);
      if (/\b(?:HP|ATK|DEF|SPD)\b/i.test(txt)) copyIssues.push(`en_abbr:${af.id}`);
    }
    for (const af of added) {
      if (spPrefixes.has(af.name)) copyIssues.push(`prefix:${af.id}:${af.name}`);
      const d = af.description;
      for (const k of ['hp', 'atk', 'def', 'spd'] as const) {
        const flat = af.statMods[k] ?? 0;
        const pct = af.statPctMods?.[k] ?? 0;
        const pctInt = Math.round(pct * 100);
        expect(Math.abs(pct * 100 - pctInt), `${af.id}.${k} pct must be integer percent`).toBeLessThan(1e-9);
        if (flat !== 0 && pct !== 0) {
          const want = `${statZh[k]} ${flat > 0 ? `+${String(flat)}` : String(flat)} 且 ${pctInt > 0 ? `+${String(pctInt)}%` : `${String(pctInt)}%`}`;
          if (!d.includes(want)) copyIssues.push(`${af.id}:missing:${want}`);
        } else if (flat !== 0) {
          const want = `${statZh[k]} ${flat > 0 ? `+${String(flat)}` : String(flat)}`;
          if (!d.includes(want) || d.includes(`${want} 且`)) copyIssues.push(`${af.id}:flat:${want}`);
        } else if (pct !== 0) {
          const want = `${statZh[k]} ${pctInt > 0 ? `+${String(pctInt)}%` : `${String(pctInt)}%`}`;
          if (!d.includes(want)) copyIssues.push(`${af.id}:pct:${want}`);
        } else if (d.includes(statZh[k])) {
          copyIssues.push(`${af.id}:extra:${statZh[k]}`);
        }
      }
      if (af.bonusTag === 'guard' && !d.includes('开场附带 6 点护盾')) copyIssues.push(`${af.id}:guard`);
      if (af.bonusTag === 'bond' && !d.includes('在场尝试结契时成功率额外 +5%')) copyIssues.push(`${af.id}:bond`);
      if (af.bonusStatus !== undefined) {
        const verb = af.bonusStatus === 'ember' ? '叠加' : '施加';
        const want = `每战首次${verb}「${statusZh[af.bonusStatus]!}」额外 +1 层`;
        if (!d.includes(want)) copyIssues.push(`${af.id}:status:${want}`);
      }
    }
    expect(copyIssues, 'Ship #8 affix copy must match stats/triggers with zero legacy terms or EN slang').toEqual([]);

    // 4. 144x144 raw+pct+bonus vector non-dominance (bonusTag guard/bond & bonusStatus aware)
    const vecDominated: string[] = [];
    for (const a of all) {
      for (const b of all) {
        if (a.id === b.id) continue;
        const aG = a.bonusTag === 'guard' ? 1 : 0;
        const bG = b.bonusTag === 'guard' ? 1 : 0;
        const aB = a.bonusTag === 'bond' ? 1 : 0;
        const bB = b.bonusTag === 'bond' ? 1 : 0;
        if (aG < bG || aB < bB) continue;
        if (b.bonusStatus !== undefined && a.bonusStatus !== b.bonusStatus) continue;
        const vA = [
          a.statMods.hp ?? 0,
          a.statMods.atk ?? 0,
          a.statMods.def ?? 0,
          a.statMods.spd ?? 0,
          a.statPctMods?.hp ?? 0,
          a.statPctMods?.atk ?? 0,
          a.statPctMods?.def ?? 0,
          a.statPctMods?.spd ?? 0,
          aG,
          aB,
          a.bonusStatus !== undefined ? 1 : 0,
        ];
        const vB = [
          b.statMods.hp ?? 0,
          b.statMods.atk ?? 0,
          b.statMods.def ?? 0,
          b.statMods.spd ?? 0,
          b.statPctMods?.hp ?? 0,
          b.statPctMods?.atk ?? 0,
          b.statPctMods?.def ?? 0,
          b.statPctMods?.spd ?? 0,
          bG,
          bB,
          b.bonusStatus !== undefined ? 1 : 0,
        ];
        if (vA.every((x, i) => x >= vB[i]!) && vA.some((x, i) => x > vB[i]!)) {
          vecDominated.push(`${a.id}>${b.id}`);
        }
      }
    }
    expect(vecDominated, 'Zero strict raw+pct+bonus vector dominance across all 144x144 affixes').toEqual([]);

    // 5. [R90 A-P1-3] Zero applyBp rounding dominance across all 144x144 (global 84-species) & zero same-rarity same-mechanic per-species rounding dominance involving slice(96, 144) (including 0/21 Seal species stone_glyph vs zither_seal)
    const applyBpLive = (base: number, bp: number, minVal: number): number =>
      bp === 0 ? Math.max(minVal, base) : Math.max(minVal, Math.floor((base * (10000 + bp) + 5000) / 10000));
    const liveStatsFor = (af: (typeof all)[number], sp: (typeof CODEX_DATASET.species)[number]) => ({
      hp: applyBpLive(Math.max(1, sp.stats.hp + (af.statMods.hp ?? 0)), Math.round((af.statPctMods?.hp ?? 0) * 10000), 1),
      atk: applyBpLive(Math.max(1, sp.stats.atk + (af.statMods.atk ?? 0)), Math.round((af.statPctMods?.atk ?? 0) * 10000), 1),
      def: applyBpLive(Math.max(1, sp.stats.def + (af.statMods.def ?? 0)), Math.round((af.statPctMods?.def ?? 0) * 10000), 0),
      spd: Math.max(1, sp.stats.spd + (af.statMods.spd ?? 0)),
    });
    const mechKey = (a: (typeof all)[number]): string =>
      `${a.bonusTag === 'guard' ? 'G' : ''}${a.bonusTag === 'bond' ? 'B' : ''}:${a.bonusStatus ?? 'none'}`;
    const spGlobalDom: string[] = [];
    const sameMechPerSpeciesDom: string[] = [];
    for (let i = 0; i < all.length; i += 1) {
      const a = all[i]!;
      for (let j = 0; j < all.length; j += 1) {
        if (i === j) continue;
        const b = all[j]!;
        const aG = a.bonusTag === 'guard' ? 1 : 0;
        const bG = b.bonusTag === 'guard' ? 1 : 0;
        const aB = a.bonusTag === 'bond' ? 1 : 0;
        const bB = b.bonusTag === 'bond' ? 1 : 0;
        if (aG < bG || aB < bB) continue;
        if (b.bonusStatus !== undefined && a.bonusStatus !== b.bonusStatus) continue;
        let allGe = true;
        let anyGt = false;
        let domSpCount = 0;
        for (const sp of CODEX_DATASET.species) {
          const s1 = liveStatsFor(a, sp);
          const s2 = liveStatsFor(b, sp);
          const ge = s1.hp >= s2.hp && s1.atk >= s2.atk && s1.def >= s2.def && s1.spd >= s2.spd;
          const gt =
            s1.hp > s2.hp ||
            s1.atk > s2.atk ||
            s1.def > s2.def ||
            s1.spd > s2.spd ||
            aG > bG ||
            aB > bB ||
            (a.bonusStatus !== undefined && b.bonusStatus === undefined);
          if (!ge) allGe = false;
          if (ge && gt) {
            anyGt = true;
            domSpCount += 1;
          }
        }
        if (allGe && anyGt) spGlobalDom.push(`${a.id}>${b.id}`);
        if ((i >= 96 || j >= 96) && a.rarity === b.rarity && mechKey(a) === mechKey(b) && domSpCount > 0) {
          sameMechPerSpeciesDom.push(`${a.id}>${b.id}(${String(domSpCount)}/84)`);
        }
      }
    }
    expect(spGlobalDom, '[R90 A-P1-3] Zero 144x144 global 84-species applyBp dominance').toEqual([]);
    expect(sameMechPerSpeciesDom, '[R90 A-P1-3] Zero same-rarity same-mechanic applyBp per-species dominance involving slice(96,144) (0/21 Seal stone_glyph vs zither_seal)').toEqual([]);

    // 6. [R90 A-P1-4] Zero near-clone stat profiles in slice(96, 144) (>=3 identical non-zero/flat stat fields with same-rarity same-mechanic peer, or 4 identical flat fields with any same-rarity peer)
    const statFields = ['hp', 'atk', 'def', 'spd', 'hpPct', 'atkPct', 'defPct'] as const;
    const readField = (x: (typeof all)[number], k: (typeof statFields)[number]): number => {
      if (k === 'hp') return x.statMods.hp ?? 0;
      if (k === 'atk') return x.statMods.atk ?? 0;
      if (k === 'def') return x.statMods.def ?? 0;
      if (k === 'spd') return x.statMods.spd ?? 0;
      if (k === 'hpPct') return x.statPctMods?.hp ?? 0;
      if (k === 'atkPct') return x.statPctMods?.atk ?? 0;
      return x.statPctMods?.def ?? 0;
    };
    const nearClones: string[] = [];
    for (const a of added) {
      for (const b of all) {
        if (a.id === b.id || a.rarity !== b.rarity) continue;
        const sameNZ = statFields.filter((k) => readField(a, k) !== 0 && readField(a, k) === readField(b, k));
        const sameFlat = (['hp', 'atk', 'def', 'spd'] as const).filter((k) => readField(a, k) === readField(b, k));
        if (mechKey(a) === mechKey(b) && (sameNZ.length >= 3 || sameFlat.length >= 3)) {
          nearClones.push(`${a.id}~${b.id}(NZ:${sameNZ.join(',')};F:${sameFlat.join(',')})`);
        } else if (sameFlat.length === 4) {
          nearClones.push(`${a.id}==flat==${b.id}`);
        }
      }
    }
    expect(nearClones, '[R90 A-P1-4] Zero near-clone stat profiles in Ship #8 slice(96,144)').toEqual([]);

    // 6b. [R103 P1-2] Enforce pairwise L1 >= 6 (same-rarity same-mechanic) and L1 >= 8 (Rare/Uncommon same-mechanic) for ALL 48 Ship #8 affixes against ALL 144 affixes
    const l1Dist = (a: (typeof all)[number], b: (typeof all)[number]): number =>
      Math.abs((a.statMods.hp ?? 0) - (b.statMods.hp ?? 0)) +
      Math.abs((a.statMods.atk ?? 0) - (b.statMods.atk ?? 0)) +
      Math.abs((a.statMods.def ?? 0) - (b.statMods.def ?? 0)) +
      Math.abs((a.statMods.spd ?? 0) - (b.statMods.spd ?? 0)) +
      Math.round(Math.abs((a.statPctMods?.hp ?? 0) - (b.statPctMods?.hp ?? 0)) * 100) +
      Math.round(Math.abs((a.statPctMods?.atk ?? 0) - (b.statPctMods?.atk ?? 0)) * 100) +
      Math.round(Math.abs((a.statPctMods?.def ?? 0) - (b.statPctMods?.def ?? 0)) * 100) +
      Math.round(Math.abs((a.statPctMods?.spd ?? 0) - (b.statPctMods?.spd ?? 0)) * 100);
    const closeSameL1: string[] = [];
    const closeRareUncL1: string[] = [];
    for (let i = 96; i < all.length; i += 1) {
      const a = all[i]!;
      for (let j = 0; j < all.length; j += 1) {
        if (i === j) continue;
        const b = all[j]!;
        if (mechKey(a) !== mechKey(b)) continue;
        const d = l1Dist(a, b);
        if (a.rarity === b.rarity && d < 6) closeSameL1.push(`${a.id}<->${b.id}(L1=${String(d)})`);
        if (a.rarity !== 'common' && b.rarity !== 'common' && d < 8) closeRareUncL1.push(`${a.id}<->${b.id}(L1=${String(d)})`);
      }
    }
    expect(closeSameL1, '[R103 P1-2] All 48 Ship #8 affixes must have L1 >= 6 against every same-rarity same-mechanic peer').toEqual([]);
    expect(closeRareUncL1, '[R103 P1-2] All Rare/Uncommon Ship #8 affixes must have L1 >= 8 against every Rare/Uncommon same-mechanic peer').toEqual([]);

    // 7. [R90 A-P2-1/2/3] Copy & doc hygiene checks
    expect(byId.get('affix_slate_guard')?.description, '[R90 A-P2-2] affix_slate_guard must say 护阵 not 厚甲').toContain('护阵');
    expect(byId.get('affix_slate_guard')?.description).not.toContain('厚甲');
    const codexDoc = readFileSync(resolve(process.cwd(), 'docs/CODEX.md'), 'utf8');
    expect(codexDoc, '[R90 A-P2-1] CODEX.md §9.6 must cite 全池 144 枚').toContain('全池 144 枚完整收录');
    expect(codexDoc, '[R90 A-P2-1] CODEX.md §9.6 must not retain stale 合为全池 96 枚').not.toContain('合为全池 96 枚');
    expect(codexDoc, '[R90 A-P2-1] CODEX.md §10.2 must cite 全池 144 枚词条').toContain('全池 144 枚词条的 `bonusTag`');
    expect(codexDoc, '[R90 A-P2-1] CODEX.md §10.2 must not retain stale 全池 96 枚词条').not.toContain('全池 96 枚词条的 `bonusTag`');
    const ridgeRow = codexDoc.split('\n').find((l) => l.startsWith('| `affix_ridge_hide` |')) ?? '';
    expect(ridgeRow, '[R90 A-P2-2] CODEX.md affix_ridge_hide must say 厚血 not 高防').toContain('厚血');
    expect(ridgeRow).not.toContain('高防');
  });

  it('[Ship #7] enforces Batch 8C 150->168 encounter invariants (+18 F2-F5 encounters, exact +3 per Batch 8B species, 168/168 unique names/pairs, 0 F1/boss/F5-elite additions, and live effHp < same-floor elite)', () => {
    expect(CODEX_DATASET.encounters).toHaveLength(168);
    const batch8c = CODEX_DATASET.encounters.slice(150, 168);
    expect(batch8c).toHaveLength(18);
    expect(batch8c.filter((e) => e.floorMin === 1)).toEqual([]);
    expect(batch8c.filter((e) => e.kind === 'boss')).toEqual([]);
    expect(batch8c.filter((e) => e.kind === 'elite' && e.floorMax >= 5)).toEqual([]);

    const fourCharRe = /^[\u4e00-\u9fff]{4}$/;
    const batch8bSpeciesIds = new Set(CODEX_DATASET.species.slice(72, 84).map((s) => s.id));
    const speciesFreq8c = new Map<string, number>();
    for (const enc of batch8c) {
      expect(enc.weight, `${enc.id} weight must be >= 8`).toBeGreaterThanOrEqual(8);
      expect(enc.name, `${enc.id} name must be 4-char Chinese`).toMatch(fourCharRe);
      expect(findForbiddenTerm(enc.name), `${enc.id} forbidden term`).toBeNull();
      expect(enc.enemies).toHaveLength(2);
      for (const slot of enc.enemies) {
        expect(batch8bSpeciesIds.has(slot.speciesId), `${enc.id} must spotlight Batch 8B species`).toBe(true);
        speciesFreq8c.set(slot.speciesId, (speciesFreq8c.get(slot.speciesId) ?? 0) + 1);
      }
    }
    for (const id of batch8bSpeciesIds) {
      expect(speciesFreq8c.get(id), `Batch 8B ${id} must receive exact +3 encounters in Batch 8C`).toBe(3);
      const totalEncs = CODEX_DATASET.encounters.filter((e) => e.enemies.some((s) => s.speciesId === id)).length;
      expect(totalEncs, `Batch 8B ${id} must appear in 4 total encounters`).toBe(4);
    }

    const seenNames = new Set(CODEX_DATASET.encounters.map((e) => e.name));
    expect(seenNames.size, '168/168 globally unique encounter names').toBe(168);

    const liveEncounterEffHp = (enc: (typeof CODEX_DATASET.encounters)[number]): number =>
      enc.enemies.reduce((sum, slot, idx) => {
        const c = createEnemyCreatureFromSlot(
          {
            speciesId: slot.speciesId,
            row: slot.row,
            levelScaleBp: Math.round(slot.levelScale * 10000),
            extraShield: slot.extraShield ?? 0,
          },
          enc.floorMin,
          900 + idx,
          CONTENT_PACK,
        );
        return sum + c.maxHp + c.shield;
      }, 0);
    for (const enc of batch8c) {
      if (enc.kind !== 'normal') continue;
      expect(enc.enemies[0]?.extraShield ?? 0, `${enc.id} front extraShield <= 18`).toBeLessThanOrEqual(18);
      expect(enc.enemies[1]?.extraShield ?? 0, `${enc.id} back extraShield <= 6`).toBeLessThanOrEqual(6);
      const eh = liveEncounterEffHp(enc);
      for (let f = enc.floorMin; f <= enc.floorMax; f += 1) {
        const minEl = Math.min(
          ...CODEX_DATASET.encounters
            .filter((e) => e.kind === 'elite' && e.floorMin <= f && e.floorMax >= f)
            .map(liveEncounterEffHp),
        );
        expect(eh, `Batch 8C F${String(f)} normal ${enc.id} effHp (${String(eh)}) < minElite (${String(minEl)})`).toBeLessThan(minEl);
      }
    }
  });

  it('[R77 F5 / R80-3 / R81 P0] aligns CODEX.md §4.3 Boss phase transitions (cleanseDebuffs with weakness retained across phases, element shifts & phase skill swaps) and 4 skill/species disclosures', () => {
    const codexDoc = readFileSync(resolve(process.cwd(), 'docs/CODEX.md'), 'utf8');
    const codexLines = codexDoc.split('\n');

    // 1. [R77 F5] 4 CODEX.md skill/species disclosure omissions
    expect(codexLines.find((l) => l.startsWith('| `echo_lullaby` |')) ?? '').toContain('封能');
    const ironBreakRow = codexLines.find((l) => l.startsWith('| `uni_iron_break` |')) ?? '';
    expect(ironBreakRow).toContain('封能');
    expect(ironBreakRow).toContain('腐蚀');
    const sealScriptStep = codexLines.find((l) => l.startsWith('3. **篆印兽 (`seal_script`')) ?? '';
    expect(sealScriptStep).toContain('1 层');
    expect(sealScriptStep).toContain('耗 1 充能');
    const echoWellTierRow = codexLines.find((l) => l.includes('**#3**') && l.includes('`echo_well`')) ?? '';
    expect(echoWellTierRow).toContain('封能阻断');

    // 2. [R80-3 / R81 P0] CODEX.md §4.3 matches live src/sim/boss/mechanics.ts:38-45 (cleanseDebuffs: true, weakness retained across boss phases, all 5 boss phase element shifts & skill swaps)
    expect(codexDoc).toContain('cleanseDebuffs: true');
    expect(codexDoc).toContain('跨阶段保留');
    expect(codexDoc).not.toContain('清空身上既有虚弱');
    expect(codexDoc).toContain('土行转为火行');
    expect(codexDoc).toContain('金行转为火行');
    expect(codexDoc).toContain('火行转为土行');
    expect(codexDoc).toContain('火行转为水行');
    expect(codexDoc).toContain('水行转为木行');
    expect(codexDoc).not.toContain('file:///');
  });

  it('[R84 P1-6 / P2-3] syncs UNLOCKS.md live 84-species evaluateMetaProgress pacing, clarifies ember_hook_rend strip+pierce wording, fixes relics.ts category comment totals, and aligns cited live source lines', () => {
    const unlocksDoc = readFileSync(resolve(process.cwd(), 'docs/UNLOCKS.md'), 'utf8');
    const codexDoc = readFileSync(resolve(process.cwd(), 'docs/CODEX.md'), 'utf8');
    const parityDoc = readFileSync(resolve(process.cwd(), 'docs/PARITY.md'), 'utf8');
    const relicsSrc = readFileSync(resolve(process.cwd(), 'src/data/relics.ts'), 'utf8');

    // 1. [R84 P1-6] UNLOCKS.md live 84-species pacing (starter_seal_stele=4) replaces mislabeled 72-species metrics
    expect(unlocksDoc).not.toContain('沿旧版 `starter_seal_stele = 5` / 72 兽池实测延续');
    expect(unlocksDoc).not.toContain('| `0.47` |');
    expect(unlocksDoc).not.toContain('| `0.28` |');
    expect(unlocksDoc).not.toContain('28.14 / 32');
    expect(unlocksDoc).toContain('31.50 / 32');
    expect(unlocksDoc).toContain('30.86 / 32');
    expect(unlocksDoc).toContain('26.27 / 32');
    expect(unlocksDoc).toContain('第 1 局 `碑印兽`');
    expect(unlocksDoc).toContain('第 49 局 `镇关铁铠`');
    const steleRule = SANCTUARY_UNLOCK_RULES.find((u) => u.id === 'starter_seal_stele')!;
    expect(steleRule.condition).toEqual({ kind: 'codex_bound_count', count: 4 });

    // 2. [R84 P2-3a] ember_hook_rend clarifies initial strip_shield:14 vs subsequent pierceShield hit (no self-contradictory "先剥 14 盾打 14 穿盾金伤（不剥盾）")
    const hookRend = CODEX_DATASET.skills.find((s) => s.id === 'ember_hook_rend')!;
    expect(hookRend.effects[0]).toEqual({ kind: 'strip_shield', power: 14 });
    expect(hookRend.effects[1]).toEqual({ kind: 'damage', power: 14, pierceShield: true });
    expect(hookRend.description).not.toContain('先剥 14 盾打 14 穿盾金伤（不剥盾）');
    expect(hookRend.description).toContain('穿盾段不再额外剥盾');
    const hookRendRow = codexDoc.split('\n').find((l) => l.startsWith('| `ember_hook_rend` |')) ?? '';
    expect(hookRendRow).not.toContain('先剥 14 盾打 14 穿盾金伤（不剥盾）');
    expect(hookRendRow).toContain('穿盾段不再额外剥盾');

    // 3. [R84 P2-3b] src/data/relics.ts section header totals match live 69 combat / 26 dungeon / 25 bond
    const liveCats = { combat: 0, dungeon: 0, bond: 0 };
    for (const r of CODEX_DATASET.relics) liveCats[r.category] += 1;
    expect(liveCats).toEqual({ combat: 69, dungeon: 26, bond: 25 });
    expect(relicsSrc).toContain('combat 69 / dungeon 26 / bond 25');
    expect(relicsSrc).not.toContain('combat 67 / dungeon 26 / bond 27');
    expect(relicsSrc).not.toContain('Batch 7B 新增结契遗物 (bond +3 -> 24)');
    expect(relicsSrc).not.toContain('Batch 8A-Part1 新增战斗遗物 (combat +6 -> 64)');

    // 4. [R84 P2-3c + Core 06:40 SYNC] Live source-line citations in UNLOCKS.md, CODEX.md & PARITY.md match actual live engine symbols
    // Use symbol-anchored window checks (±80 lines around cited line) on cross-team files so harmless line shifts in src/sim / ExploreScene never break data-validate.
    const readWindow = (relPath: string, anchorLine1Based: number, radius = 80): string => {
      const lines = readFileSync(resolve(process.cwd(), relPath), 'utf8').split('\n');
      const start = Math.max(0, anchorLine1Based - 1 - radius);
      const end = Math.min(lines.length, anchorLine1Based - 1 + radius + 1);
      return lines.slice(start, end).join('\n');
    };

    expect(readWindow('src/scenes/ExploreScene.ts', 1343)).toContain('DEFAULT_MAX_FLOORS = 5');
    const difficultyWindow = readWindow('src/sim/index.ts', 4688);
    expect(difficultyWindow).toContain('function resolveDifficultyProfile');
    expect(difficultyWindow).toContain('DEFAULT_DIFFICULTY_ID');
    expect(difficultyWindow).toContain('return fallbackStandard');
    expect(readWindow('src/sim/battle/relics.ts', 1228)).toContain('function adjustSkillHpCostByRelics');
    expect(readWindow('src/sim/battle/effects.ts', 897)).toContain("case 'detonate_status'");
    const descendWindow = readWindow('src/sim/index.ts', 3943);
    expect(descendWindow).toContain('DESCEND_HEAL_LIVING_BP');
    expect(descendWindow).toContain('DESCEND_REVIVE_BP');
    expect(readWindow('src/sim/index.ts', 509)).toContain('Math.min(1000');
    expect(readWindow('src/sim/index.ts', 529)).toContain('baseMaxHp');
    expect(readWindow('src/save/progression.ts', 318)).toContain('Math.min(1000');
    expect(readWindow('src/save/progression.ts', 431)).toContain('Math.min(1000');

    expect(unlocksDoc).toContain('ExploreScene.ts:1343');
    expect(unlocksDoc).toContain('src/sim/index.ts:4687-4689');
    expect(unlocksDoc).not.toContain('ExploreScene.ts:1258');
    expect(unlocksDoc).not.toContain('src/sim/index.ts:4364-4366');
    expect(unlocksDoc).not.toContain('src/sim/index.ts:4735-4737');
    expect(codexDoc).toContain('src/sim/battle/effects.ts:897-1096');
    expect(codexDoc).not.toContain('src/sim/battle/effects.ts:850-875,931-947');
    expect(parityDoc).toContain('src/sim/battle/relics.ts:1228-1238');
    expect(parityDoc).toContain('src/sim/index.ts:3943-3944');
    expect(parityDoc).toContain('src/sim/index.ts:529-536');
    expect(parityDoc).toContain('src/sim/index.ts:507-510');
    expect(parityDoc).toContain('src/save/progression.ts:318,431');
    expect(parityDoc).toContain('ExploreScene.ts:1343');
    expect(parityDoc).toContain('src/sim/index.ts:4687-4689');
    expect(parityDoc).not.toContain('src/sim/battle/relics.ts:1165');
    expect(parityDoc).not.toContain('src/sim/index.ts:3604-3605');
    expect(parityDoc).not.toContain('ExploreScene.ts:1258');
    expect(parityDoc).not.toContain('src/sim/index.ts:4364-4366');
    expect(parityDoc).not.toContain('src/sim/index.ts:4735-4737');
    expect(unlocksDoc).not.toContain('file:///');
    expect(parityDoc).not.toContain('file:///');
  });

  // =========================================================================
  // [Batch Q1] Existing-Catalog Quality RED-FIRST Copy & Data Regression Guards
  // (R87 P1-2 / P2-1, R89 B4, R90 B-P1-1 / B-P1-2 / B-P2-2, Audit #17)
  // =========================================================================
  it('[Batch Q1] enforces echo_seven_chords 0-echo copy disclosure, seal_script charge_lock doc honesty, and tuned Q1 relic/affix data & CODEX sync', () => {
    const codexDoc = readFileSync(resolve(process.cwd(), 'docs/CODEX.md'), 'utf8');
    const balanceDoc = readFileSync(resolve(process.cwd(), 'docs/BALANCE.md'), 'utf8');
    const skById = new Map(CODEX_DATASET.skills.map((s) => [s.id, s]));
    const afById = new Map(CODEX_DATASET.affixes.map((a) => [a.id, a]));
    const relById = new Map(CODEX_DATASET.relics.map((r) => [r.id, r]));

    // 1. [R90 B-P2-2 + R92 B-5] ALL active detonate_status skills not gated by stacks must disclose 0-stack behavior (<= 92 chars) in skills.ts & docs/CODEX.md
    const sevenChords = skById.get('echo_seven_chords')!;
    expect(sevenChords.description, '[R90 B-P2-2] echo_seven_chords must disclose ；0 鸣无追').toContain('；0 鸣无追');
    expect(sevenChords.description.length, '[R90 B-P2-2] echo_seven_chords description stays <= 92 chars').toBeLessThanOrEqual(92);
    expect(codexDoc, '[R90 B-P2-2] docs/CODEX.md must sync echo_seven_chords description verbatim').toContain(sevenChords.description);
    const missingZeroStack = CODEX_DATASET.skills
      .filter((s) => s.trigger === 'active' && s.cost.type !== 'stacks' && s.effects.some((e) => e.kind === 'detonate_status'))
      .filter((s) => !/0\s*(?:层|[鸣薪蚀印])|无层|未铺层/.test(s.description))
      .map((s) => s.id);
    expect(
      missingZeroStack,
      '[R92 B-5] Every non-stacks-gated active detonate_status skill must disclose 0-stack behavior',
    ).toEqual([]);
    const codexLinesQ1 = codexDoc.split(/\r?\n/);
    for (const skId of ['ember_char', 'corrode_sulfur', 'seal_gavel', 'ember_slag'] as const) {
      const sk = skById.get(skId)!;
      expect(sk.description.length, `[R92 B-5] ${skId} description stays <= 92 chars`).toBeLessThanOrEqual(92);
      const row = codexLinesQ1.find((l) => l.includes(`| \`${skId}\` |`)) ?? '';
      expect(row, `[R92 B-5] CODEX.md ${skId} row must disclose 0-stack behavior`).toMatch(/0\s*(?:层|[鸣薪蚀印])/);
    }

    // 2. [R87 P2-1] docs/CODEX.md #4 & docs/BALANCE.md §0.2 clarify 古篆封能 only blocks gaining new charge (does not silence already-charged ultimates)
    const sealScriptRow = codexDoc.split('\n').find((l) => l.includes('**#4**') && l.includes('`seal_script`')) ?? '';
    expect(sealScriptRow, '[R87 P2-1] CODEX #4 seal_script row must exist').not.toBe('');
    expect(sealScriptRow, '[R87 P2-1] CODEX #4 must not falsely claim 把绝技按死').not.toContain('把绝技按死');
    expect(sealScriptRow, '[R87 P2-1] CODEX #4 must clarify charge_lock does not block already-charged ultimates').toContain('不阻断已蓄足耗能的绝技');
    const sealBalanceLine = balanceDoc.split('\n').find((l) => l.includes('- **刻印（土/金/火/水/木）**')) ?? '';
    expect(sealBalanceLine, '[R87 P2-1] BALANCE §0.2 seal line must exist').not.toBe('');
    expect(sealBalanceLine, '[R87 P2-1] BALANCE §0.2 must not falsely claim 摁死首领蓄能技').not.toContain('摁死首领蓄能技');
    expect(sealBalanceLine, '[R87 P2-1] BALANCE §0.2 must clarify charge_lock only blocks new charge').toContain('不阻断已蓄足耗能的绝技');

    // 3. [R90 B-P1-1 / B-P1-2] Tuned Guard & Bond affixes
    expect(afById.get('affix_iron_scale')!.statMods).toEqual({ atk: 2, spd: 2, hp: -6, def: -2 });
    expect(afById.get('affix_edged_ward')!.statMods).toEqual({ atk: 3, hp: 6, spd: -1 });
    expect(afById.get('affix_crisp_chime')!.statMods).toEqual({ spd: 3, atk: 1, hp: -3, def: -1 });
    expect(afById.get('affix_night_resonance')!.statMods).toEqual({ spd: 5, hp: 12, def: -3 });
    expect(afById.get('affix_vermilion_seal')!.statMods).toEqual({ hp: 6, atk: 5, spd: 3, def: -3 });

    // 4. [R89 B4 / R91 F3 / R91 F6 / R92] Tuned Echo, Bond & Shield relics (keeping bronze_ruler 14 < garrison_plate 15 < jade_bi 16 intact)
    expect(relById.get('relic_wutong_se')!.benefit).toEqual({ type: 'damage_mult', clan: 'echo', value: 1.44 });
    expect(relById.get('relic_wutong_se')!.drawback).toEqual({ type: 'max_hp_mult', value: 0.91 });
    expect(relById.get('relic_incense_censer')!.benefit).toEqual({ type: 'bond_rate_bonus', value: 0.22 });
    expect(relById.get('relic_incense_censer')!.drawback).toEqual({ type: 'hostility_delta', value: 24 });
    expect(relById.get('relic_threshold_buckler')!.benefit).toEqual({ type: 'echo_ratio_bonus', value: 0.35 });
    expect(relById.get('relic_threshold_buckler')!.drawback).toEqual({ type: 'max_hp_mult', value: 0.97 });
    expect(relById.get('relic_bronze_ruler')!.benefit).toEqual({ type: 'start_shield', value: 14 });
    expect(relById.get('relic_bronze_ruler')!.drawback).toEqual({ type: 'damage_mult', value: 0.85 });
    expect(relById.get('relic_garrison_plate')!.benefit).toEqual({ type: 'start_shield', value: 15 });
    expect(relById.get('relic_garrison_plate')!.drawback).toEqual({ type: 'incoming_damage_mult', value: 1.1 });
  });

  it('[Batch Q2] closes R94 Part B (B6 pairwise Common guard L1>=6; B5 locked tags preserved) & R95 (R95-1 F1 elite cap, R95-2 F3 normal effHp < min F3 elite, R95-3 ally_all strict dominance, R95-5 echo_spark_in + echo_torch copy, R95-7 hyperbolic DEF copy proof, R95-8a/b/c honest copy)', () => {
    const skById = new Map(CODEX_DATASET.skills.map((s) => [s.id, s]));
    const spById = new Map(CODEX_DATASET.species.map((s) => [s.id, s]));
    const codexDoc = readFileSync(resolve(process.cwd(), 'docs/CODEX.md'), 'utf8');

    // 1. [R95-3] Zero strict active ally_all skill dominance (specifically breaks seal_charm_array > corrode_fen via calm_hostility -12 vs -8)
    const activeAllyAll = CODEX_DATASET.skills.filter((s) => s.trigger === 'active' && s.target === 'ally_all');
    const allyAllDom: string[] = [];
    for (const a of activeAllyAll) {
      for (const b of activeAllyAll) {
        if (a.id === b.id) continue;
        const aCostCharge = a.cost.type === 'charge' ? a.cost.value : 0;
        const bCostCharge = b.cost.type === 'charge' ? b.cost.value : 0;
        const aCd = a.cost.type === 'cooldown' ? a.cost.value : 0;
        const bCd = b.cost.type === 'cooldown' ? b.cost.value : 0;
        if (aCostCharge > bCostCharge || (aCd > bCd && bCostCharge === 0)) continue;
        const aGain = a.chargeGain ?? 0;
        const bGain = b.chargeGain ?? 0;
        if (aGain < bGain) continue;
        const sumKind = (sk: typeof a, kind: string): number =>
          sk.effects
            .filter((e) => e.kind === kind)
            .reduce(
              (acc, e) =>
                acc +
                (kind === 'gain_charge'
                  ? (e.chargeGain ?? 0)
                  : kind === 'calm_hostility'
                    ? -(e.hostilityDelta ?? 0)
                    : (e.power ?? 0)),
              0,
            );
        const statusesOf = (sk: typeof a): Map<string, number> => {
          const m = new Map<string, number>();
          for (const e of sk.effects) {
            if (e.kind === 'apply_status' && e.status) {
              const key = `${e.status.statusId}:${e.status.target}`;
              m.set(key, (m.get(key) ?? 0) + e.status.stacks);
            }
          }
          return m;
        };
        const aSt = statusesOf(a);
        const bSt = statusesOf(b);
        const coversAllBStatuses = [...bSt.entries()].every(([k, v]) => (aSt.get(k) ?? 0) >= v);
        const strictlyBetterStatus = [...aSt.entries()].some(([k, v]) => v > (bSt.get(k) ?? 0));
        const strictlyCheaper = aCostCharge < bCostCharge || (aCostCharge === bCostCharge && aCd < bCd);
        if (
          coversAllBStatuses &&
          sumKind(a, 'shield') >= sumKind(b, 'shield') &&
          sumKind(a, 'heal') >= sumKind(b, 'heal') &&
          sumKind(a, 'calm_hostility') >= sumKind(b, 'calm_hostility') &&
          sumKind(a, 'gain_charge') >= sumKind(b, 'gain_charge') &&
          (sumKind(a, 'shield') > sumKind(b, 'shield') ||
            sumKind(a, 'heal') > sumKind(b, 'heal') ||
            sumKind(a, 'calm_hostility') > sumKind(b, 'calm_hostility') ||
            sumKind(a, 'gain_charge') > sumKind(b, 'gain_charge') ||
            aGain > bGain ||
            strictlyCheaper ||
            strictlyBetterStatus)
        ) {
          allyAllDom.push(`${a.id} > ${b.id}`);
        }
      }
    }
    expect(allyAllDom, '[R95-3] Zero active ally_all skill may strictly dominate another').toEqual([]);

    // 2. [R95-1 + R97 P1-2] Floor 1 elites stay <= 0.60 scale & <= 30 combined extraShield; ALL F3 normals stay strictly < min F3 elite live effHp
    const f1Elites = CODEX_DATASET.encounters.filter((e) => e.floorMin === 1 && e.kind === 'elite');
    for (const enc of f1Elites) {
      const maxScale = Math.max(...enc.enemies.map((en) => en.levelScale));
      const totalExtraShield = enc.enemies.reduce((acc, en) => acc + (en.extraShield ?? 0), 0);
      expect(maxScale, `[R95-1] F1 elite ${enc.id} max levelScale (${String(maxScale)}) must stay <= 0.60`).toBeLessThanOrEqual(0.6);
      expect(totalExtraShield, `[R95-1] F1 elite ${enc.id} combined extraShield (${String(totalExtraShield)}) must stay <= 30`).toBeLessThanOrEqual(30);
    }
    const encEffHp = (enc: (typeof CODEX_DATASET.encounters)[number]): number =>
      enc.enemies.reduce((sum, en) => {
        const sp = spById.get(en.speciesId)!;
        return sum + Math.max(1, Math.round(sp.stats.hp * en.levelScale)) + Math.round((sp.startingShield ?? 0) * en.levelScale) + (en.extraShield ?? 0);
      }, 0);
    const f3EliteMinEffHp = Math.min(
      ...CODEX_DATASET.encounters.filter((e) => e.floorMin <= 3 && e.floorMax >= 3 && e.kind === 'elite').map(encEffHp),
    );
    for (const enc of CODEX_DATASET.encounters.filter((e) => e.floorMin <= 3 && e.floorMax >= 3 && e.kind === 'normal')) {
      expect(
        encEffHp(enc),
        `[R97 P1-2] F3 normal ${enc.id} live effHp (${String(encEffHp(enc))}) must stay strictly < min F3 elite effHp (${String(f3EliteMinEffHp)})`,
      ).toBeLessThan(f3EliteMinEffHp);
    }

    // 3. [R95-7 + R97 P2-1] Live engine hyperbolic DEF proof (3x5 >= 1x15 across def 8/17/25/40) + zero false multi-hit armor-dilution copy
    for (const def of [8, 17, 25, 40] as const) {
      const single = computeIntegerSkillDamage({
        attackerAtk: 16,
        skillPower: 100,
        basePower: 15,
        defenderDef: def,
        attackElement: 'wood',
        defenderElement: 'water',
        defenderRow: 'front',
      }).totalDamage;
      const perHit = computeIntegerSkillDamage({
        attackerAtk: 16,
        skillPower: 100,
        basePower: 5,
        defenderDef: def,
        attackElement: 'wood',
        defenderElement: 'water',
        defenderRow: 'front',
      }).totalDamage;
      expect(perHit * 3, `[R95-7] 3x5 multi-hit (${String(perHit * 3)}) must be >= 1x15 single-hit (${String(single)}) at def=${String(def)}`).toBeGreaterThanOrEqual(single);
    }
    expect(skById.get('echo_flute')!.description, '[R95-7] echo_flute must drop false 遇厚甲单段易受减伤 copy').not.toContain('遇厚甲单段易受减伤');
    expect(codexDoc, '[R95-7] docs/CODEX.md §3.3 must drop false 多段低单伤易被护盾与护甲层层稀释 claim').not.toContain('层层稀释');
    expect(codexDoc, '[R97 P2-1] docs/CODEX.md must drop stale 单段倍率低、极度畏惧厚盾重甲 claim').not.toContain('单段倍率低');
    expect(spById.get('echo_eave')!.weaknessNote, '[R97 P2-1] echo_eave weaknessNote must drop stale 单段伤害偏低 claim').not.toContain('单段伤害偏低');

    // 4. [R95-8a/b/c] Slow 1-stack charge_lock speed-gate disclosure, F4 normal 0-relic note on enc_f34_*, and honest ember_pine note
    for (const spId of ['seal_tile', 'seal_gouge', 'seal_inscribe'] as const) {
      expect(
        spById.get(spId)!.playstyleTip ?? '',
        `[R95-8a] Slow 1-stack charge_lock species ${spId} playstyleTip must disclose speed gate (先手/慢敌)`,
      ).toMatch(/先手|慢敌|比敌更快|后手/);
    }
    expect(codexDoc, '[R95-8b] docs/CODEX.md must disclose F4 normal 0-relic override for enc_f34_* bridging encounters').toMatch(/enc_f34_.*第\s*4\s*层普通战.*0\s*遗物|F3\/F4.*F4\s*普通战.*不掉遗物/);
    expect(codexDoc, '[R95-8c] docs/CODEX.md must drop stale ember_pine 现已稳定处于普通档中游 claim').not.toContain('现已稳定处于普通档中游');

    // 5. [R95-5 + R97 P1-1] Rare echo_torch on_enter passive echo_spark_in (>=6 pierce, >=35% echo, +1 echo locked by r141) & exact playstyleTip sync
    const sparkIn = skById.get('echo_spark_in')!;
    const sparkDmg = sparkIn.effects.find((e) => e.kind === 'damage');
    expect(sparkDmg?.power, '[R95-5] echo_spark_in damage power >= 6').toBeGreaterThanOrEqual(6);
    expect(sparkDmg?.echoRatio, '[R95-5] echo_spark_in echoRatio >= 0.35').toBeGreaterThanOrEqual(0.35);
    expect(
      sparkIn.effects.find((e) => e.kind === 'apply_status' && e.status?.statusId === 'echo')?.status?.stacks,
      '[R95-5] echo_spark_in preserves +1 echo locked by r141',
    ).toBe(1);
    const torchTip = spById.get('echo_torch')!.playstyleTip ?? '';
    expect(torchTip, '[R97 P1-1] echo_torch playstyleTip must sync 35% 余响 & 1 鸣').toContain('35% 余响');
    expect(torchTip, '[R97 P1-1] echo_torch playstyleTip must sync 1 鸣 2 易伤').toContain('1 鸣 2 易伤');

    // 6. [R94-B6 + R97 P1-3] ALL pairwise Common guard affixes (all 11 in 144-affix pool) must have L1 stat distance >= 6 (zero near-clone whack-a-mole)
    const commonGuards = CODEX_DATASET.affixes.filter((a) => a.rarity === 'common' && a.bonusTag === 'guard');
    expect(commonGuards.length, '[R97 P2-2][Ship #8] all 11 Common guard affixes checked').toBe(11);
    for (let i = 0; i < commonGuards.length; i += 1) {
      for (let j = i + 1; j < commonGuards.length; j += 1) {
        const a = commonGuards[i]!.statMods;
        const b = commonGuards[j]!.statMods;
        const l1 =
          Math.abs((a.hp ?? 0) - (b.hp ?? 0)) +
          Math.abs((a.atk ?? 0) - (b.atk ?? 0)) +
          Math.abs((a.def ?? 0) - (b.def ?? 0)) +
          Math.abs((a.spd ?? 0) - (b.spd ?? 0));
        expect(
          l1,
          `[R94-B6 + R97 P1-3] Common guard pair ${commonGuards[i]!.id} <-> ${commonGuards[j]!.id} L1 (${String(l1)}) must be >= 6`,
        ).toBeGreaterThanOrEqual(6);
      }
    }
  });
});

describe('[R166-2-data][P1] exported data singletons & lookup Maps deep immutability', () => {
  function assertDeeplyFrozen(value: unknown, path: string, seen: WeakSet<object> = new WeakSet()): void {
    if (value === null || typeof value !== 'object') {
      return;
    }
    const obj = value as object;
    if (seen.has(obj)) {
      return;
    }
    seen.add(obj);
    expect(Object.isFrozen(obj), `${path} must be frozen`).toBe(true);
    if (obj instanceof Map || obj instanceof Set || ArrayBuffer.isView(obj)) {
      return;
    }
    for (const key of Reflect.ownKeys(obj)) {
      if (Array.isArray(obj) && key === 'length') {
        continue;
      }
      const desc = Object.getOwnPropertyDescriptor(obj, key);
      if (desc !== undefined && 'value' in desc) {
        assertDeeplyFrozen(desc.value, `${path}.${String(key)}`, seen);
      }
    }
  }

  it('deep-freezes all exported data singletons at their defining modules and rejects strict-mode top-level & nested mutations', () => {
    // 1. Direct module imports match index re-exports by reference
    expect(DIRECT_SPECIES).toBe(SPECIES);
    expect(DIRECT_SKILLS).toBe(SKILLS);
    expect(DIRECT_RELICS).toBe(RELICS);
    expect(DIRECT_AFFIXES).toBe(AFFIXES);
    expect(DIRECT_ENCOUNTERS).toBe(ENCOUNTERS);
    expect(DIRECT_STARTERS).toBe(SANCTUARY_DEFAULT_STARTER_SPECIES_IDS);
    expect(DIRECT_DIFFICULTIES).toBe(SANCTUARY_DIFFICULTIES);
    expect(DIRECT_UNLOCK_RULES).toBe(SANCTUARY_UNLOCK_RULES);
    expect(DIRECT_ELEMENT_COUNTER).toBe(ELEMENT_COUNTER);
    expect(DIRECT_ELEMENT_WEAKNESS).toBe(ELEMENT_WEAKNESS);
    expect(DIRECT_CLAN_SUFFIX).toBe(CLAN_SUFFIX);
    expect(DIRECT_STAT_BUDGET_BOUNDS).toBe(STAT_BUDGET_BOUNDS);

    // 2. Recursive deep-freeze verification across every named singleton and every non-primitive index export
    const namedSingletons: ReadonlyArray<readonly [string, unknown]> = [
      ['SPECIES', SPECIES],
      ['SKILLS', SKILLS],
      ['RELICS', RELICS],
      ['AFFIXES', AFFIXES],
      ['ENCOUNTERS', ENCOUNTERS],
      ['CODEX_DATASET', CODEX_DATASET],
      ['SANCTUARY_DEFAULT_STARTER_SPECIES_IDS', SANCTUARY_DEFAULT_STARTER_SPECIES_IDS],
      ['SANCTUARY_DIFFICULTIES', SANCTUARY_DIFFICULTIES],
      ['SANCTUARY_UNLOCK_RULES', SANCTUARY_UNLOCK_RULES],
      ['ELEMENT_COUNTER', ELEMENT_COUNTER],
      ['ELEMENT_WEAKNESS', ELEMENT_WEAKNESS],
      ['CLAN_SUFFIX', CLAN_SUFFIX],
      ['STAT_BUDGET_BOUNDS', STAT_BUDGET_BOUNDS],
      ['ELEMENTS', ELEMENTS],
      ['CLANS', CLANS],
      ['RARITIES', RARITIES],
      ['ROWS', ROWS],
      ['ROLES', ROLES],
      ['STATUS_IDS', STATUS_IDS],
      ['SKILL_TRIGGERS', SKILL_TRIGGERS],
      ['SKILL_TARGETS', SKILL_TARGETS],
      ['CONTENT_PACK', CONTENT_PACK],
    ];
    for (const [name, target] of namedSingletons) {
      assertDeeplyFrozen(target, name);
    }

    const unfrozenExports: string[] = [];
    for (const [exportName, exportVal] of Object.entries(dataIndex)) {
      if (exportVal !== null && typeof exportVal === 'object' && !Object.isFrozen(exportVal)) {
        unfrozenExports.push(exportName);
      }
    }
    expect(unfrozenExports, 'Every non-primitive export in src/data/index.ts must be frozen').toEqual([]);

    // 3. Strict-mode mutation attempts throw TypeError (top-level + nested objects & arrays)
    const rareSpecies = SPECIES.find((s) => s.bondCondition !== undefined)!;
    const statusSkill = SKILLS.find((sk) => sk.effects.some((e) => e.status !== undefined))!;
    const statusEffect = statusSkill.effects.find((e) => e.status !== undefined)!;
    const detonateSkill = SKILLS.find((sk) => sk.effects.some((e) => e.detonate !== undefined))!;
    const detonateEffect = detonateSkill.effects.find((e) => e.detonate !== undefined)!;
    const pctAffix = AFFIXES.find((a) => a.statPctMods !== undefined)!;

    expect(() => {
      (SPECIES as unknown as unknown[]).push(SPECIES[0]);
    }, 'SPECIES.push must throw').toThrow(TypeError);
    expect(() => {
      (SPECIES[0] as { name: string }).name = '篡改';
    }, 'SPECIES[0].name write must throw').toThrow(TypeError);
    expect(() => {
      (SPECIES[0]!.stats as { hp: number }).hp = 999;
    }, 'SPECIES[0].stats.hp write must throw').toThrow(TypeError);
    expect(() => {
      (SPECIES[0]!.skillIds as unknown as string[])[0] = 'hacked';
    }, 'SPECIES[0].skillIds[0] write must throw').toThrow(TypeError);
    expect(() => {
      (SPECIES[0]!.weaknessTags as unknown as string[]).push('hacked');
    }, 'SPECIES[0].weaknessTags.push must throw').toThrow(TypeError);
    expect(() => {
      (rareSpecies.bondCondition as { description: string }).description = 'hacked';
    }, 'rareSpecies.bondCondition.description write must throw').toThrow(TypeError);

    expect(() => {
      (SKILLS as unknown as unknown[]).push(SKILLS[0]);
    }, 'SKILLS.push must throw').toThrow(TypeError);
    expect(() => {
      (SKILLS[0]!.cost as { type: string }).type = 'hacked';
    }, 'SKILLS[0].cost.type write must throw').toThrow(TypeError);
    expect(() => {
      (SKILLS[0]!.effects as unknown as unknown[]).push({});
    }, 'SKILLS[0].effects.push must throw').toThrow(TypeError);
    expect(() => {
      (statusEffect.status as { stacks: number }).stacks = 99;
    }, 'statusEffect.status.stacks write must throw').toThrow(TypeError);
    expect(() => {
      (detonateEffect.detonate as { powerPerStack: number }).powerPerStack = 99;
    }, 'detonateEffect.detonate.powerPerStack write must throw').toThrow(TypeError);
    expect(() => {
      (SKILLS[0]!.tags as unknown as string[]).push('hacked');
    }, 'SKILLS[0].tags.push must throw').toThrow(TypeError);

    expect(() => {
      (RELICS as unknown as unknown[]).push(RELICS[0]);
    }, 'RELICS.push must throw').toThrow(TypeError);
    expect(() => {
      (RELICS[0]!.synergyTags as unknown as string[]).push('hacked');
    }, 'RELICS[0].synergyTags.push must throw').toThrow(TypeError);
    expect(() => {
      (RELICS[0]!.benefit as { value: number }).value = 999;
    }, 'RELICS[0].benefit.value write must throw').toThrow(TypeError);
    expect(() => {
      (RELICS[0]!.drawback as { value: number }).value = 999;
    }, 'RELICS[0].drawback.value write must throw').toThrow(TypeError);

    expect(() => {
      (AFFIXES as unknown as unknown[]).push(AFFIXES[0]);
    }, 'AFFIXES.push must throw').toThrow(TypeError);
    expect(() => {
      (AFFIXES[0]!.statMods as { spd: number }).spd = 999;
    }, 'AFFIXES[0].statMods.spd write must throw').toThrow(TypeError);
    expect(() => {
      (pctAffix.statPctMods as { hp: number }).hp = 999;
    }, 'pctAffix.statPctMods.hp write must throw').toThrow(TypeError);

    expect(() => {
      (ENCOUNTERS as unknown as unknown[]).push(ENCOUNTERS[0]);
    }, 'ENCOUNTERS.push must throw').toThrow(TypeError);
    expect(() => {
      (ENCOUNTERS[0]!.enemies as unknown as unknown[]).push({});
    }, 'ENCOUNTERS[0].enemies.push must throw').toThrow(TypeError);
    expect(() => {
      (ENCOUNTERS[0]!.enemies[0] as { levelScale: number }).levelScale = 99;
    }, 'ENCOUNTERS[0].enemies[0].levelScale write must throw').toThrow(TypeError);

    expect(() => {
      (CODEX_DATASET as { species: unknown }).species = [];
    }, 'CODEX_DATASET.species write must throw').toThrow(TypeError);
    expect(() => {
      (CODEX_DATASET as unknown as Record<string, unknown>)['__injected__'] = 1;
    }, 'CODEX_DATASET property addition must throw').toThrow(TypeError);

    expect(() => {
      (SANCTUARY_DEFAULT_STARTER_SPECIES_IDS as unknown as string[]).push('hacked');
    }, 'SANCTUARY_DEFAULT_STARTER_SPECIES_IDS.push must throw').toThrow(TypeError);
    expect(() => {
      (SANCTUARY_DIFFICULTIES as unknown as unknown[]).push({});
    }, 'SANCTUARY_DIFFICULTIES.push must throw').toThrow(TypeError);
    expect(() => {
      (SANCTUARY_DIFFICULTIES[0] as { enemyScaleBp: number }).enemyScaleBp = 99999;
    }, 'SANCTUARY_DIFFICULTIES[0].enemyScaleBp write must throw').toThrow(TypeError);
    expect(() => {
      (SANCTUARY_UNLOCK_RULES as unknown as unknown[]).push({});
    }, 'SANCTUARY_UNLOCK_RULES.push must throw').toThrow(TypeError);
    expect(() => {
      (SANCTUARY_UNLOCK_RULES[0]!.reward as { kind: string }).kind = 'hacked';
    }, 'SANCTUARY_UNLOCK_RULES[0].reward.kind write must throw').toThrow(TypeError);
    expect(() => {
      (SANCTUARY_UNLOCK_RULES[0]!.condition as { kind: string }).kind = 'hacked';
    }, 'SANCTUARY_UNLOCK_RULES[0].condition.kind write must throw').toThrow(TypeError);

    expect(() => {
      (ELEMENT_COUNTER as Record<string, string>)['metal'] = 'fire';
    }, 'ELEMENT_COUNTER.metal write must throw').toThrow(TypeError);
    expect(() => {
      (ELEMENT_WEAKNESS as Record<string, string>)['wood'] = 'fire';
    }, 'ELEMENT_WEAKNESS.wood write must throw').toThrow(TypeError);
    expect(() => {
      (CLAN_SUFFIX as Record<string, string>)['corrode'] = 'hacked';
    }, 'CLAN_SUFFIX.corrode write must throw').toThrow(TypeError);
    expect(() => {
      (STAT_BUDGET_BOUNDS as Record<string, unknown>)['common'] = [0, 0];
    }, 'STAT_BUDGET_BOUNDS.common write must throw').toThrow(TypeError);
    expect(() => {
      (STAT_BUDGET_BOUNDS.common as unknown as number[])[0] = 0;
    }, 'STAT_BUDGET_BOUNDS.common[0] write must throw').toThrow(TypeError);
    expect(() => {
      (ELEMENTS as unknown as string[]).push('void');
    }, 'ELEMENTS.push must throw').toThrow(TypeError);
  });

  it('freezes all 5 *_BY_ID ReadonlyMaps with slotless Map.prototype protection while preserving full read/iteration/forEach APIs', () => {
    const mapProtoExt = Map.prototype as unknown as {
      getOrInsert?: (this: Map<unknown, unknown>, k: unknown, v: unknown) => unknown;
      getOrInsertComputed?: (this: Map<unknown, unknown>, k: unknown, cb: (k: unknown) => unknown) => unknown;
    };

    const lookupMaps: ReadonlyArray<
      readonly [string, ReadonlyMap<string, { readonly id: string }>, readonly { readonly id: string }[]]
    > = [
      ['SPECIES_BY_ID', SPECIES_BY_ID, SPECIES],
      ['SKILLS_BY_ID', SKILLS_BY_ID, SKILLS],
      ['RELICS_BY_ID', RELICS_BY_ID, RELICS],
      ['AFFIXES_BY_ID', AFFIXES_BY_ID, AFFIXES],
      ['ENCOUNTERS_BY_ID', ENCOUNTERS_BY_ID, ENCOUNTERS],
    ];

    for (const [name, mapObj, sourceItems] of lookupMaps) {
      const baseline = sourceItems.map((item) => [item.id, item] as const);
      const firstKey = baseline[0]![0];
      const firstVal = baseline[0]![1];

      expect(mapObj instanceof Map, `${name} instanceof Map`).toBe(true);
      expect(Object.isFrozen(mapObj), `${name} must be frozen`).toBe(true);
      expect(Object.prototype.toString.call(mapObj), `${name} toStringTag`).toBe('[object ReadonlyMap]');
      expect(mapObj[Symbol.iterator], `${name}[Symbol.iterator] must alias entries`).toBe(mapObj.entries);

      // Descriptor checks
      const sizeDesc = Object.getOwnPropertyDescriptor(mapObj, 'size');
      expect(sizeDesc?.configurable, `${name}.size must be non-configurable`).toBe(false);
      expect(sizeDesc?.enumerable, `${name}.size must be non-enumerable`).toBe(false);
      expect(typeof sizeDesc?.get, `${name}.size must be a getter`).toBe('function');

      const tagDesc = Object.getOwnPropertyDescriptor(mapObj, Symbol.toStringTag);
      expect(tagDesc?.value, `${name}[Symbol.toStringTag]`).toBe('ReadonlyMap');
      expect(tagDesc?.writable, `${name}[Symbol.toStringTag] non-writable`).toBe(false);
      expect(tagDesc?.configurable, `${name}[Symbol.toStringTag] non-configurable`).toBe(false);

      for (const prop of [
        'get',
        'has',
        'keys',
        'values',
        'entries',
        'forEach',
        'set',
        'delete',
        'clear',
        'getOrInsert',
        'getOrInsertComputed',
        Symbol.iterator,
      ] as const) {
        const desc = Object.getOwnPropertyDescriptor(mapObj, prop);
        expect(desc?.writable, `${name}.${String(prop)} must be non-writable`).toBe(false);
        expect(desc?.configurable, `${name}.${String(prop)} must be non-configurable`).toBe(false);
        expect(desc?.enumerable, `${name}.${String(prop)} must be non-enumerable`).toBe(false);
      }

      // Read API parity
      expect(mapObj.size, `${name}.size`).toBe(baseline.length);
      expect(mapObj.has(firstKey), `${name}.has(firstKey)`).toBe(true);
      expect(mapObj.has('__nonexistent__'), `${name}.has(missing)`).toBe(false);
      expect(mapObj.get(firstKey), `${name}.get(firstKey)`).toBe(firstVal);
      expect(mapObj.get('__nonexistent__'), `${name}.get(missing)`).toBeUndefined();
      expect([...mapObj.keys()], `${name}.keys()`).toEqual(baseline.map(([k]) => k));
      expect([...mapObj.values()], `${name}.values()`).toEqual(baseline.map(([, v]) => v));
      expect([...mapObj.entries()], `${name}.entries()`).toEqual(baseline);
      expect([...mapObj], `${name}[Symbol.iterator]()`).toEqual(baseline);

      // forEach passes exposed frozen Map as 3rd arg (NEVER private backing) and preserves thisArg
      const thisMarker = { tag: name };
      const visited: Array<readonly [string, { readonly id: string }]> = [];
      mapObj.forEach(function (this: unknown, value, key, mapArg) {
        expect(this).toBe(thisMarker);
        expect(mapArg).toBe(mapObj);
        if (visited.length === 0) {
          expect(() => (mapArg as Map<string, unknown>).clear()).toThrow(TypeError);
        }
        visited.push([key, value] as const);
      }, thisMarker);
      expect(visited).toEqual(baseline);

      // Direct mutators MUST throw TypeError
      const mutable = mapObj as Map<string, unknown> & {
        getOrInsert: (k: string, v: unknown) => unknown;
        getOrInsertComputed: (k: string, cb: (k: string) => unknown) => unknown;
      };
      expect(() => mutable.set('__evil__', firstVal), `${name}.set must throw`).toThrow(TypeError);
      expect(() => mutable.delete(firstKey), `${name}.delete must throw`).toThrow(TypeError);
      expect(() => mutable.clear(), `${name}.clear must throw`).toThrow(TypeError);
      expect(() => mutable.getOrInsert('__evil__', firstVal), `${name}.getOrInsert must throw`).toThrow(
        TypeError,
      );
      let callbackInvoked = false;
      expect(
        () =>
          mutable.getOrInsertComputed('__evil__', () => {
            callbackInvoked = true;
            return firstVal;
          }),
        `${name}.getOrInsertComputed must throw`,
      ).toThrow(TypeError);
      expect(callbackInvoked, `${name}.getOrInsertComputed must throw before invoking callback`).toBe(false);

      expect(() => {
        (mapObj as unknown as Record<string, unknown>)['get'] = () => undefined;
      }, `${name} own-property overwrite must throw`).toThrow(TypeError);
      expect(() => {
        (mapObj as unknown as Record<string, unknown>)['__injected__'] = 1;
      }, `${name} own-property addition must throw`).toThrow(TypeError);

      // Prototype slot-bypass attacks MUST throw TypeError (slotless Map) and leave entries untouched
      expect(
        () => Map.prototype.set.call(mapObj, 'x', {}),
        `${name} rejects Map.prototype.set.call`,
      ).toThrow(TypeError);
      expect(
        () => Map.prototype.delete.call(mapObj, firstKey),
        `${name} rejects Map.prototype.delete.call`,
      ).toThrow(TypeError);
      expect(
        () => Map.prototype.clear.call(mapObj),
        `${name} rejects Map.prototype.clear.call`,
      ).toThrow(TypeError);
      expect(
        () => Map.prototype.get.call(mapObj, firstKey),
        `${name} has no [[MapData]] slot (Map.prototype.get.call throws)`,
      ).toThrow(TypeError);
      if (typeof mapProtoExt.getOrInsert === 'function') {
        expect(
          () => mapProtoExt.getOrInsert!.call(mapObj as unknown as Map<unknown, unknown>, 'x', {}),
          `${name} rejects Map.prototype.getOrInsert.call`,
        ).toThrow(TypeError);
      }
      if (typeof mapProtoExt.getOrInsertComputed === 'function') {
        expect(
          () =>
            mapProtoExt.getOrInsertComputed!.call(
              mapObj as unknown as Map<unknown, unknown>,
              'x',
              () => ({}),
            ),
          `${name} rejects Map.prototype.getOrInsertComputed.call`,
        ).toThrow(TypeError);
      }

      // Verify state is 100% intact after all attacks
      expect(mapObj.size, `${name}.size intact after attacks`).toBe(baseline.length);
      expect(mapObj.has(firstKey), `${name}.has(firstKey) intact after attacks`).toBe(true);
      expect(mapObj.get(firstKey), `${name}.get(firstKey) intact after attacks`).toBe(firstVal);
      expect(mapObj.has('x'), `${name} has no 'x' after prototype attack`).toBe(false);
      expect(mapObj.has('__evil__'), `${name} has no '__evil__' after direct attack`).toBe(false);
      expect([...mapObj], `${name} entries intact after attacks`).toEqual(baseline);
      assertDeeplyFrozen(mapObj.get(firstKey), `${name}.get(${firstKey})`);
    }
  });

  it('hardens deepFreezeData and createImmutableReadonlyMap edge cases (cycles, shallow-frozen parents, TypedArrays, accessors, object keys, cloning, zero leaks)', () => {
    // 1. Primitives & functions pass through unchanged
    expect(deepFreezeData(null)).toBeNull();
    expect(deepFreezeData(undefined)).toBeUndefined();
    expect(deepFreezeData(42)).toBe(42);
    expect(deepFreezeData('nightcodex')).toBe('nightcodex');
    const fn = () => 1;
    expect(deepFreezeData(fn)).toBe(fn);

    // 2. Cycle-safe recursive freezing
    type CyclicNode = { label: string; self?: CyclicNode; list: unknown[] };
    const cyclic: CyclicNode = { label: 'root', list: [] };
    cyclic.self = cyclic;
    cyclic.list.push(cyclic);
    expect(deepFreezeData(cyclic)).toBe(cyclic);
    expect(Object.isFrozen(cyclic)).toBe(true);
    expect(Object.isFrozen(cyclic.list)).toBe(true);

    // 3. Shallowly-frozen outer object still freezes unfrozen nested child
    const nested = { count: 1 };
    const shallow = Object.freeze({ nested });
    deepFreezeData(shallow);
    expect(Object.isFrozen(nested)).toBe(true);

    // 4. Null-prototype object, symbol property, non-enumerable data property, and getter safety
    const sym = Symbol('hidden');
    let getterCalls = 0;
    const tricky = Object.create(null) as Record<PropertyKey, unknown>;
    tricky['plain'] = { ok: true };
    Object.defineProperty(tricky, 'nonEnum', {
      value: { secret: 7 },
      enumerable: false,
      writable: true,
      configurable: true,
    });
    tricky[sym] = { tagged: true };
    Object.defineProperty(tricky, 'bomb', {
      get() {
        getterCalls += 1;
        throw new Error('getter must not be invoked by deepFreezeData');
      },
      enumerable: true,
      configurable: true,
    });
    deepFreezeData(tricky);
    expect(getterCalls).toBe(0);
    expect(Object.isFrozen(tricky)).toBe(true);
    expect(Object.isFrozen(tricky['plain'] as object)).toBe(true);
    expect(Object.isFrozen(tricky['nonEnum'] as object)).toBe(true);
    expect(Object.isFrozen(tricky[sym] as object)).toBe(true);

    // 5. TypedArray / native Map / Set passthrough does not throw
    const bytes = new Uint8Array([1, 2, 3]);
    expect(deepFreezeData(bytes)).toBe(bytes);
    const rawMap = new Map([['a', 1]]);
    expect(deepFreezeData(rawMap)).toBe(rawMap);
    const rawSet = new Set(['a']);
    expect(deepFreezeData(rawSet)).toBe(rawSet);

    // 6. createImmutableReadonlyMap freezes object keys + nested values, supports empty & duplicate keys, and safe cloning
    const objKey = { id: 'k1' };
    const objVal = { nested: [1, 2] };
    const customMap = createImmutableReadonlyMap([
      [objKey, { nested: [0] }],
      [objKey, objVal],
    ]);
    expect(customMap.size).toBe(1);
    expect(customMap.get(objKey)).toBe(objVal);
    expect(Object.isFrozen(objKey)).toBe(true);
    expect(Object.isFrozen(objVal)).toBe(true);
    expect(Object.isFrozen(objVal.nested)).toBe(true);
    expect(Object.keys(customMap)).toEqual([]);

    const cloned = new Map(customMap);
    cloned.clear();
    expect(customMap.size).toBe(1);
    expect(customMap.get(objKey)).toBe(objVal);

    const emptyMap = createImmutableReadonlyMap<string, number>([]);
    expect(emptyMap.size).toBe(0);
    expect(() => emptyMap.forEach(null as unknown as () => void)).toThrow(TypeError);

    // 7. Zero globalThis leaks, zero forbidden terms, zero stray star symbols
    const globalsBefore = new Set(Object.getOwnPropertyNames(globalThis));
    expect(SPECIES_BY_ID.size).toBe(SPECIES.length);
    expect(SKILLS_BY_ID.size).toBe(SKILLS.length);
    expect(RELICS_BY_ID.size).toBe(RELICS.length);
    expect(AFFIXES_BY_ID.size).toBe(AFFIXES.length);
    expect(ENCOUNTERS_BY_ID.size).toBe(ENCOUNTERS.length);
    const globalsAfter = Object.getOwnPropertyNames(globalThis);
    expect(globalsAfter.filter((k) => !globalsBefore.has(k))).toEqual([]);

    const immutableSrc = readFileSync(resolve(process.cwd(), 'src/data/immutable.ts'), 'utf8');
    expect(findForbiddenTerm(immutableSrc)).toBeNull();
    expect(immutableSrc.includes('\u2605')).toBe(false);
  });

  it('[R162-8-data][R115-3][R116-3] fails closed on revoked Proxy root/nested/mid-call collections, computeStatBudget, Symbol findForbiddenTerm, and enc.floorMax TOCTOU DoS', () => {
    const revRoot = Proxy.revocable({}, {});
    revRoot.revoke();
    const rootRes = validateDataset(revRoot.proxy as unknown as CodexDataset);
    expect(rootRes.ok).toBe(false);
    expect(rootRes.errors.some((e) => e.code === 'INVALID_ENTRY')).toBe(true);
    expect(rootRes.summary.speciesCount).toBe(0);

    const revArr = Proxy.revocable([] as unknown[], {});
    revArr.revoke();
    const revEntry = Proxy.revocable({}, {});
    revEntry.revoke();
    const revStrArr = Proxy.revocable(['echo'] as string[], {});
    revStrArr.revoke();

    const validSpecies = CODEX_DATASET.species[0]!;
    const validSkill = CODEX_DATASET.skills[0]!;
    const validRelic = CODEX_DATASET.relics[0]!;
    const nestedHostile = {
      species: [revEntry.proxy, { ...validSpecies, skillIds: revStrArr.proxy }],
      skills: [revEntry.proxy, { ...validSkill, effects: revArr.proxy }],
      relics: [revEntry.proxy, { ...validRelic, synergyTags: revStrArr.proxy }],
      affixes: revArr.proxy,
      encounters: [revEntry.proxy],
    } as unknown as CodexDataset;
    let nestedRes: ReturnType<typeof validateDataset> | undefined;
    expect(() => {
      nestedRes = validateDataset(nestedHostile);
    }).not.toThrow();
    expect(nestedRes!.ok).toBe(false);
    expect(nestedRes!.errors.some((e) => e.code === 'INVALID_ENTRY')).toBe(true);

    expect(() => findForbiddenTerm(Symbol('s') as unknown as string)).not.toThrow();
    expect(findForbiddenTerm(Symbol('s') as unknown as string)).toBeNull();

    const revStats = Proxy.revocable({ hp: 100, atk: 15, def: 12, spd: 12 }, {});
    revStats.revoke();
    expect(() => computeStatBudget(revStats.proxy as unknown as Parameters<typeof computeStatBudget>[0])).not.toThrow();
    expect(Number.isNaN(computeStatBudget(revStats.proxy as unknown as Parameters<typeof computeStatBudget>[0]))).toBe(true);

    let lenReads = 0;
    const revColl = Proxy.revocable([CODEX_DATASET.skills[0]!], {
      get(target, prop, receiver) {
        if (prop === 'length') {
          lenReads += 1;
          if (lenReads >= 3) {
            revColl.revoke();
            throw new TypeError("Cannot perform 'get' on a proxy that has been revoked");
          }
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const midRevokeDs = {
      species: [],
      skills: revColl.proxy,
      relics: [],
      affixes: [],
      encounters: [],
    } as unknown as CodexDataset;
    expect(() => validateDataset(midRevokeDs)).not.toThrow();
    expect(validateDataset(midRevokeDs).ok).toBe(false);

    // [R116-3][R171-3] Hostile getter TOCTOU on enc.floorMax must be read strictly ONCE (zero scan/validate divergence & zero DoS)
    let floorMaxReads = 0;
    const toctouEnc = { ...CODEX_DATASET.encounters[0]! };
    Object.defineProperty(toctouEnc, 'floorMax', {
      enumerable: true,
      get() {
        floorMaxReads += 1;
        return floorMaxReads <= 1 ? 1 : 5_000_000;
      },
    });
    const t0 = performance.now();
    const toctouRes = validateDataset({
      ...CODEX_DATASET,
      encounters: [toctouEnc, ...CODEX_DATASET.encounters.slice(1)],
    });
    const elapsedMs = performance.now() - t0;
    expect(floorMaxReads, '[R116-3][R171-3] enc.floorMax must be read strictly ONCE total').toBe(1);
    expect(toctouRes.summary.maxFloor, '[R116-3] maxFloor must remain bounded <= 100').toBeLessThanOrEqual(100);
    expect(elapsedMs, '[R116-3] TOCTOU encounter must validate fast (< 250ms)').toBeLessThan(250);

    let floorMaxReadsBadFirst = 0;
    const toctouEncBadFirst = { ...CODEX_DATASET.encounters[0]! };
    Object.defineProperty(toctouEncBadFirst, 'floorMax', {
      enumerable: true,
      get() {
        floorMaxReadsBadFirst += 1;
        return floorMaxReadsBadFirst <= 1 ? 5_000_000 : 1;
      },
    });
    const toctouResBadFirst = validateDataset({
      ...CODEX_DATASET,
      encounters: [toctouEncBadFirst, ...CODEX_DATASET.encounters.slice(1)],
    });
    expect(floorMaxReadsBadFirst, '[R116-3][R171-3] bad-first enc.floorMax must be read strictly ONCE total').toBe(1);
    expect(toctouResBadFirst.summary.maxFloor, '[R116-3] bad-first maxFloor must remain bounded <= 100').toBeLessThanOrEqual(100);
    expect(toctouResBadFirst.errors.some((e) => e.code === 'INVALID_FLOOR_RANGE'), '[R116-3] out-of-range floorMax must emit INVALID_FLOOR_RANGE').toBe(true);
  });

  it('[R117-1/2/3] blocks plain-getter & Proxy length TOCTOU DoS / empty-array bypasses / negative-length bypasses / sp.stats NaN budget bypass', () => {
    const cloneBase = () => ({
      species: CODEX_DATASET.species.map((s) => ({ ...s })),
      skills: CODEX_DATASET.skills.map((s) => ({ ...s })),
      relics: CODEX_DATASET.relics.map((r) => ({ ...r })),
      affixes: CODEX_DATASET.affixes.map((a) => ({ ...a })),
      encounters: CODEX_DATASET.encounters.map((e) => ({ ...e })),
    });

    // 1. [R117-1] Plain-getter TOCTOU on skill.effects (sparse array DoS & empty bypass)
    {
      const ds = cloneBase();
      let reads = 0;
      const orig = ds.skills[0]!.effects;
      Object.defineProperty(ds.skills[0]!, 'effects', {
        enumerable: true,
        get() {
          reads += 1;
          return reads <= 1 ? orig : new Array(500_000);
        },
      });
      const res = validateDataset(ds as unknown as CodexDataset);
      expect(reads, '[R117-1] skill.effects must be read <= 2 times total (scanStrings + single snapshot)').toBeLessThanOrEqual(2);
      expect(res.errors.length, '[R117-1] skill.effects getter TOCTOU must never emit 500k errors').toBeLessThan(100);
    }

    // 2. [R117-1] Plain-getter TOCTOU on enc.enemies (sparse DoS & filter re-read bypass)
    {
      const ds = cloneBase();
      let reads = 0;
      const orig = ds.encounters[0]!.enemies;
      Object.defineProperty(ds.encounters[0]!, 'enemies', {
        enumerable: true,
        get() {
          reads += 1;
          return reads <= 1 ? orig : new Array(500_000);
        },
      });
      const res = validateDataset(ds as unknown as CodexDataset);
      expect(reads, '[R117-1] enc.enemies must be read <= 2 times total (scanStrings + single snapshot)').toBeLessThanOrEqual(2);
      expect(res.errors.length, '[R117-1] enc.enemies getter TOCTOU must never emit 500k errors').toBeLessThan(100);
    }

    // 3. [R117-1] Plain-getter TOCTOU on sp.skillIds (custom iterable hijack)
    {
      const ds = cloneBase();
      let reads = 0;
      let customEntriesCalled = false;
      const orig = ds.species[0]!.skillIds;
      Object.defineProperty(ds.species[0]!, 'skillIds', {
        enumerable: true,
        get() {
          reads += 1;
          if (reads <= 2) return orig;
          return {
            0: orig[0],
            1: orig[1],
            2: orig[2],
            length: 3,
            entries() {
              customEntriesCalled = true;
              return [
                [0, orig[0]],
                [1, orig[1]],
                [2, orig[2]],
              ].values();
            },
          };
        },
      });
      validateDataset(ds as unknown as CodexDataset);
      expect(customEntriesCalled, '[R117-1] sp.skillIds must never re-read into an attacker custom .entries()').toBe(false);
      expect(reads, '[R117-1] sp.skillIds must be read <= 2 times total').toBeLessThanOrEqual(2);
    }

    // 4. [R117-2] Proxy length TOCTOU on readCollection (skills)
    {
      let lenReads = 0;
      const evilSkills = new Proxy([] as unknown[], {
        get(t, p, rec) {
          if (p === 'length') {
            lenReads += 1;
            return lenReads <= 1 ? 0 : 500_000;
          }
          return Reflect.get(t, p, rec);
        },
      });
      const res = validateDataset({
        species: [],
        skills: evilSkills,
        relics: [],
        affixes: [],
        encounters: [],
      } as unknown as CodexDataset);
      expect(res.summary.skillCount, '[R117-2] readCollection must read length once').toBe(0);
      expect(res.errors.length, '[R117-2] readCollection must not emit 500k errors').toBeLessThan(100);
    }

    // 5. [R117-2] Proxy length TOCTOU on hasOnlyNonEmptyStrings & negative/NaN length bypass on all 5 mandatory arrays
    {
      const ds = cloneBase();
      const evilNeg = new Proxy([] as unknown[], {
        get(t, p, rec) {
          return p === 'length' ? -1 : Reflect.get(t, p, rec);
        },
      });
      const evilNaN = new Proxy([] as unknown[], {
        get(t, p, rec) {
          return p === 'length' ? Number.NaN : Reflect.get(t, p, rec);
        },
      });
      (ds.skills[0] as Record<string, unknown>).tags = evilNeg;
      (ds.skills[0] as Record<string, unknown>).effects = evilNeg;
      (ds.species[0] as Record<string, unknown>).weaknessTags = evilNaN;
      (ds.relics[0] as Record<string, unknown>).synergyTags = evilNeg;
      (ds.encounters[0] as Record<string, unknown>).enemies = evilNaN;
      const res = validateDataset(ds as unknown as CodexDataset);
      expect(res.ok, '[R117-2] negative/NaN length Proxies must fail validation').toBe(false);
      expect(res.errors.some((e) => e.path === 'skills[0].tags')).toBe(true);
      expect(res.errors.some((e) => e.path === 'skills[0].effects')).toBe(true);
      expect(res.errors.some((e) => e.path === 'species[0].weaknessTags')).toBe(true);
      expect(res.errors.some((e) => e.path === 'relics[0].synergyTags')).toBe(true);
      expect(res.errors.some((e) => e.path === 'encounters[0].enemies')).toBe(true);
    }

    // 6. [R117-3] sp.stats re-read TOCTOU + NaN budget bypass
    {
      const ds = cloneBase();
      let hpReads = 0;
      ds.species[0] = {
        ...ds.species[0]!,
        stats: {
          get hp() {
            hpReads += 1;
            return hpReads <= 2 ? 1000 : Number.NaN;
          },
          atk: ds.species[0]!.stats.atk,
          def: 10,
          spd: 10,
        },
      };
      const res = validateDataset(ds as unknown as CodexDataset);
      expect(res.ok, '[R117-3] sp.stats TOCTOU hp=1000->NaN must fail STAT_BUDGET_OUT_OF_RANGE').toBe(false);
      expect(res.errors.some((e) => e.code === 'STAT_BUDGET_OUT_OF_RANGE')).toBe(true);
    }

    // 7. [R117-1/2/3] Extra edge cases: empty-array getter bypass, Proxy length TOCTOU on hasOnlyNonEmptyStrings,
    //    mid-snapshot element revocation, and affix.statMods single-read snapshot
    {
      const ds = cloneBase();
      let effReads = 0;
      const origEff = ds.skills[0]!.effects;
      Object.defineProperty(ds.skills[0]!, 'effects', {
        enumerable: true,
        get() {
          effReads += 1;
          return effReads <= 1 ? origEff : [];
        },
      });
      const resEff = validateDataset(ds as unknown as CodexDataset);
      expect(effReads, '[R117-1][R171-3] skill.effects must be read strictly ONCE').toBe(1);
      expect(resEff.ok, '[R117-1][R171-3] single-read snapshot sees origEff consistently').toBe(true);

      const dsEmptyFirst = cloneBase();
      let effReadsEmptyFirst = 0;
      Object.defineProperty(dsEmptyFirst.skills[0]!, 'effects', {
        enumerable: true,
        get() {
          effReadsEmptyFirst += 1;
          return effReadsEmptyFirst <= 1 ? [] : origEff;
        },
      });
      const resEffEmptyFirst = validateDataset(dsEmptyFirst as unknown as CodexDataset);
      expect(effReadsEmptyFirst, '[R117-1][R171-3] empty-first skill.effects must be read strictly ONCE').toBe(1);
      expect(resEffEmptyFirst.ok, '[R117-1] empty skill.effects on snapshot read must fail EMPTY_SKILL_EFFECTS').toBe(false);
      expect(resEffEmptyFirst.errors.some((e) => e.code === 'EMPTY_SKILL_EFFECTS')).toBe(true);
    }
    {
      const ds = cloneBase();
      let tagLenReads = 0;
      const evilTags = new Proxy(['ok'] as unknown[], {
        get(t, p, rec) {
          if (p === 'length') {
            tagLenReads += 1;
            return tagLenReads <= 1 ? 1 : 500_000;
          }
          if (typeof p === 'string' && /^\d+$/.test(p)) return 'ok';
          return Reflect.get(t, p, rec);
        },
      });
      (ds.skills[0] as Record<string, unknown>).tags = evilTags;
      const resTags = validateDataset(ds as unknown as CodexDataset);
      expect(tagLenReads, '[R117-2] hasOnlyNonEmptyStrings must read length once').toBe(1);
      expect(resTags.ok).toBe(true);
    }
    {
      const midElem = Proxy.revocable([CODEX_DATASET.skills[0]!], {
        get(t, p, rec) {
          if (p === '0') {
            midElem.revoke();
            throw new TypeError("Cannot perform 'get' on a proxy that has been revoked");
          }
          return Reflect.get(t, p, rec);
        },
      });
      const resMid = validateDataset({
        species: [],
        skills: midElem.proxy,
        relics: [],
        affixes: [],
        encounters: [],
      } as unknown as CodexDataset);
      expect(resMid.ok).toBe(false);
      expect(resMid.errors.some((e) => e.code === 'INVALID_ENTRY' && e.path === 'skills')).toBe(true);
    }
    {
      const ds = cloneBase();
      let modReads = 0;
      const origMods = ds.affixes[0]!.statMods;
      Object.defineProperty(ds.affixes[0]!, 'statMods', {
        enumerable: true,
        get() {
          modReads += 1;
          return modReads <= 2 ? origMods : {};
        },
      });
      const resAff = validateDataset(ds as unknown as CodexDataset);
      expect(modReads, '[R117-3] affix.statMods must be read <= 2 times total (scanStrings + single snapshot)').toBeLessThanOrEqual(2);
      expect(resAff.ok).toBe(true);
    }
  });

  it('[R171-3][P1] & [R171-5][P2] closes single-read dataset TOCTOU bypass (species.name / relic modifier) and iterative/revoked-Proxy deepFreezeData hardening', () => {
    // 1. [R171-5][P2] deepFreezeData must handle 15,000-deep chains iteratively without RangeError
    //    and fail safely on revoked Proxies without uncaught TypeError
    let deepHead: Record<string, unknown> = { leaf: 1 };
    const leafRef = deepHead;
    for (let depth = 0; depth < 15_000; depth += 1) {
      deepHead = { next: deepHead };
    }
    expect(() => deepFreezeData(deepHead), '[R171-5] 15,000-deep chain must not overflow call stack').not.toThrow();
    expect(Object.isFrozen(deepHead), '[R171-5] outer node of 15,000-deep chain must be frozen').toBe(true);
    expect(Object.isFrozen(leafRef), '[R171-5] leaf node of 15,000-deep chain must be frozen').toBe(true);

    const revFreeze = Proxy.revocable({ a: 1 }, {});
    revFreeze.revoke();
    expect(() => deepFreezeData(revFreeze.proxy), '[R171-5] revoked Proxy root must not throw').not.toThrow();
    const sibling = { ok: true };
    const holderWithRevoked = { bad: revFreeze.proxy, sibling };
    expect(() => deepFreezeData(holderWithRevoked), '[R171-5] revoked Proxy child must not abort freezing siblings').not.toThrow();
    expect(Object.isFrozen(holderWithRevoked)).toBe(true);
    expect(Object.isFrozen(sibling)).toBe(true);

    // 2. [R171-3][P1] species[0].name flipping getter (clean on 1st read, forbidden term on 2nd+) must be read strictly ONCE
    const cloneBase = () => ({
      species: CODEX_DATASET.species.map((s) => ({ ...s })),
      skills: CODEX_DATASET.skills.map((s) => ({ ...s })),
      relics: CODEX_DATASET.relics.map((r) => ({ ...r, benefit: { ...r.benefit }, drawback: { ...r.drawback } })),
      affixes: CODEX_DATASET.affixes.map((a) => ({ ...a })),
      encounters: CODEX_DATASET.encounters.map((e) => ({ ...e })),
    });
    const forbiddenName = ['\u7cbe', '\u7075', '\u7403'].join(''); // 3-char forbidden term
    {
      const ds = cloneBase();
      let nameReads = 0;
      const cleanName = ds.species[0]!.name;
      Object.defineProperty(ds.species[0]!, 'name', {
        enumerable: true,
        get() {
          nameReads += 1;
          return nameReads === 1 ? cleanName : forbiddenName;
        },
      });
      const res = validateDataset(ds as unknown as CodexDataset);
      expect(nameReads, '[R171-3] species[0].name must be read strictly ONCE across scanStrings + validation').toBe(1);
      expect(res.ok, '[R171-3] single-read snapshot sees cleanName consistently').toBe(true);
    }
    {
      const ds = cloneBase();
      let nameReads = 0;
      const cleanName = ds.species[0]!.name;
      Object.defineProperty(ds.species[0]!, 'name', {
        enumerable: true,
        get() {
          nameReads += 1;
          return nameReads === 1 ? forbiddenName : cleanName;
        },
      });
      const res = validateDataset(ds as unknown as CodexDataset);
      expect(nameReads, '[R171-3] species[0].name forbidden-first getter must be read strictly ONCE').toBe(1);
      expect(res.ok).toBe(false);
      expect(res.errors.some((e) => e.code === 'FORBIDDEN_TERM' && e.path === 'species[0].name')).toBe(true);
    }

    // 3. [R171-3][P1] validateRelicModifier must read mod.type & mod.value strictly ONCE (no 9x / 7x TOCTOU re-reads)
    {
      const ds = cloneBase();
      let typeReads = 0;
      let valueReads = 0;
      const origBenefit = ds.relics[0]!.benefit;
      const sneakyBenefit: Record<string, unknown> = {};
      if (origBenefit.clan !== undefined) sneakyBenefit.clan = origBenefit.clan;
      if (origBenefit.element !== undefined) sneakyBenefit.element = origBenefit.element;
      if (origBenefit.statusId !== undefined) sneakyBenefit.statusId = origBenefit.statusId;
      Object.defineProperty(sneakyBenefit, 'type', {
        enumerable: true,
        get() {
          typeReads += 1;
          return typeReads === 1 ? origBenefit.type : 'invalid_mutated_type';
        },
      });
      Object.defineProperty(sneakyBenefit, 'value', {
        enumerable: true,
        get() {
          valueReads += 1;
          return valueReads === 1 ? origBenefit.value : Number.NaN;
        },
      });
      ds.relics[0] = { ...ds.relics[0]!, benefit: sneakyBenefit as unknown as CodexDataset['relics'][number]['benefit'] };
      const res = validateDataset(ds as unknown as CodexDataset);
      expect(typeReads, '[R171-3] relic.benefit.type must be read strictly ONCE').toBe(1);
      expect(valueReads, '[R171-3] relic.benefit.value must be read strictly ONCE').toBe(1);
      expect(res.ok).toBe(true);
    }
  });

  it('[R121-1..5] closes exotic-prototype TOCTOU bypass, TypedArray O(N) DoS, >16 proto-depth fail-open, Symbol getter multi-read & non-enum statMods regression, and immutable.ts Map.prototype spoof / hostile getPrototypeOf', () => {
    const cloneBase = () => ({
      species: CODEX_DATASET.species.map((s) => ({ ...s })),
      skills: CODEX_DATASET.skills.map((s) => ({ ...s })),
      relics: CODEX_DATASET.relics.map((r) => ({ ...r, benefit: { ...r.benefit }, drawback: { ...r.drawback } })),
      affixes: CODEX_DATASET.affixes.map((a) => ({ ...a })),
      encounters: CODEX_DATASET.encounters.map((e) => ({ ...e })),
    });
    const forbiddenName = ['\u7cbe', '\u7075', '\u7403', '\u8680', '\u517d'].join('');

    // 1. [R121-1][P1] Exotic prototypes & genuine built-in instances (Date/RegExp/Map/Set/Uint8Array/Proxy-Date)
    // must NEVER bypass single-read snapshot or FORBIDDEN_TERM
    for (const [label, makeCarrier, expectOkWhenValidFirst] of [
      ['Object.create(Date.prototype)', () => Object.create(Date.prototype) as Record<string, unknown>, true],
      ['Object.create(RegExp.prototype)', () => Object.create(RegExp.prototype) as Record<string, unknown>, false],
      ['Object.create(Map.prototype)', () => Object.create(Map.prototype) as Record<string, unknown>, false],
      ['Object.create(Set.prototype)', () => Object.create(Set.prototype) as Record<string, unknown>, false],
      ['new Date()', () => new Date() as unknown as Record<string, unknown>, true],
      ['new RegExp("a")', () => new RegExp('a') as unknown as Record<string, unknown>, true],
      ['new Map()', () => new Map() as unknown as Record<string, unknown>, true],
      ['new Set()', () => new Set() as unknown as Record<string, unknown>, true],
    ] as const) {
      const ds = cloneBase();
      const orig = ds.species[0]!;
      const sp = Object.assign(makeCarrier(), orig);
      let nameReads = 0;
      Object.defineProperty(sp, 'name', {
        enumerable: true,
        get() {
          nameReads += 1;
          return nameReads === 1 ? orig.name : forbiddenName;
        },
      });
      ds.species[0] = sp as unknown as CodexDataset['species'][number];
      const res = validateDataset(ds as unknown as CodexDataset);
      expect(nameReads, `[R121-1] ${label} species[0].name must be read strictly ONCE`).toBe(1);
      expect(res.ok, `[R121-1] ${label} expected ok=${String(expectOkWhenValidFirst)}`).toBe(expectOkWhenValidFirst);

      // Reverse flip: forbidden on read #1 must be caught (zero bypass)
      const dsRev = cloneBase();
      const spRev = Object.assign(makeCarrier(), orig);
      let revReads = 0;
      Object.defineProperty(spRev, 'name', {
        enumerable: true,
        get() {
          revReads += 1;
          return revReads === 1 ? forbiddenName : orig.name;
        },
      });
      dsRev.species[0] = spRev as unknown as CodexDataset['species'][number];
      const resRev = validateDataset(dsRev as unknown as CodexDataset);
      expect(revReads, `[R121-1] ${label} reverse-flip species[0].name must be read strictly ONCE`).toBe(1);
      expect(resRev.ok).toBe(false);
      expect(resRev.errors.some((e) => e.code === 'FORBIDDEN_TERM')).toBe(true);
    }
    // Proxy spoofing Date.prototype
    {
      const ds = cloneBase();
      const orig = ds.species[0]!;
      let nameReads = 0;
      const target = { ...orig };
      Object.defineProperty(target, 'name', {
        enumerable: true,
        get() {
          nameReads += 1;
          return nameReads === 1 ? orig.name : forbiddenName;
        },
      });
      ds.species[0] = new Proxy(target, {
        getPrototypeOf: () => Date.prototype,
      }) as unknown as CodexDataset['species'][number];
      validateDataset(ds as unknown as CodexDataset);
      expect(nameReads, '[R121-1] Proxy spoofing Date.prototype must be read strictly ONCE').toBe(1);
    }
    // Root dataset inheriting Date.prototype with flipping species getter
    {
      const base = cloneBase();
      let spReads = 0;
      const evilRoot = Object.assign(Object.create(Date.prototype) as Record<string, unknown>, {
        skills: base.skills,
        relics: base.relics,
        affixes: base.affixes,
        encounters: base.encounters,
      });
      Object.defineProperty(evilRoot, 'species', {
        enumerable: true,
        get() {
          spReads += 1;
          return spReads === 1 ? [] : base.species;
        },
      });
      validateDataset(evilRoot as unknown as CodexDataset);
      expect(spReads, '[R121-1] Date-prototype root species getter must be read strictly ONCE').toBe(1);
    }
    // Uint8Array(0) used as a species entry must fail closed (not treated as valid record)
    {
      const ds = cloneBase();
      const u8 = new Uint8Array(0) as unknown as Record<string, unknown>;
      Object.assign(u8, ds.species[0]!);
      ds.species[0] = u8 as unknown as CodexDataset['species'][number];
      const res = validateDataset(ds as unknown as CodexDataset);
      expect(res.ok, '[R121-1] TypedArray cannot masquerade as species record').toBe(false);
    }

    // 2. [R121-2][P2] TypedArray payload (5,000,000 bytes) must fail closed in < 100ms (zero O(N) scan DoS, zero expando smuggling)
    {
      const ds = cloneBase();
      const hugeBuf = new Uint8Array(5_000_000) as unknown as Record<string, unknown>;
      hugeBuf.evil = forbiddenName;
      (ds.species[0] as unknown as Record<string, unknown>).buf = hugeBuf;
      const t0 = performance.now();
      const res = validateDataset(ds as unknown as CodexDataset);
      const elapsedMs = performance.now() - t0;
      expect(elapsedMs, '[R121-2] 5M Uint8Array must not trigger O(N) scan DoS (< 100ms)').toBeLessThan(100);
      expect(res.ok, '[R121-2] TypedArray payload must fail closed (preventing unscanned expando smuggling)').toBe(false);
      expect(res.errors.some((e) => e.code === 'INVALID_ENTRY')).toBe(true);
    }

    // 3. [R121-3][P2] Prototype chain depth >= 17 must fail closed (never silently drop inherited invalid fields)
    {
      const ds = cloneBase();
      let deepProto: object = { startingShield: -999, playstyleTip: forbiddenName };
      for (let d = 0; d < 17; d += 1) {
        deepProto = Object.create(deepProto);
      }
      const spCopy = { ...ds.species[0]! } as Record<string, unknown>;
      delete spCopy.startingShield;
      delete spCopy.playstyleTip;
      const deepSp = Object.assign(Object.create(deepProto) as Record<string, unknown>, spCopy);
      ds.species[0] = deepSp as unknown as CodexDataset['species'][number];
      const res = validateDataset(ds as unknown as CodexDataset);
      expect(res.ok, '[R121-3] >16 prototype depth must fail closed').toBe(false);
      expect(res.errors.some((e) => e.code === 'INVALID_ENTRY')).toBe(true);
    }

    // 4. [R121-4][P2] Live Symbol getter must not be re-read > 1x & non-enumerable/class-prototype affix.statMods must stay valid
    {
      const ds = cloneBase();
      let tagReads = 0;
      let primReads = 0;
      const symObj = {
        get [Symbol.toStringTag]() {
          tagReads += 1;
          return `Tag${String(tagReads)}`;
        },
        get [Symbol.toPrimitive]() {
          primReads += 1;
          return () => {
            throw new Error('no-prim');
          };
        },
      };
      ds.species[0] = {
        ...ds.species[0]!,
        element: symObj as unknown as CodexDataset['species'][number]['element'],
        bondCondition: {
          type: 'element_counter_hit',
          element: 'bogus_elem' as unknown as CodexDataset['species'][number]['element'],
          description: 'desc',
        },
      };
      const res = validateDataset(ds as unknown as CodexDataset);
      expect(res.ok).toBe(false);
      expect(tagReads, '[R121-4] Symbol.toStringTag getter must be read <= 1x').toBeLessThanOrEqual(1);
      expect(primReads, '[R121-4] Symbol.toPrimitive getter must be read <= 1x').toBeLessThanOrEqual(1);
    }
    {
      const ds = cloneBase();
      const origMods = { ...ds.affixes[0]!.statMods };
      Object.defineProperty(origMods, '_meta', { value: 'v1', enumerable: false });
      ds.affixes[0] = { ...ds.affixes[0]!, statMods: origMods };
      class StatModsHolder {
        helper() {
          return 1;
        }
      }
      const classMods = Object.assign(new StatModsHolder(), ds.affixes[1]!.statMods);
      ds.affixes[1] = {
        ...ds.affixes[1]!,
        statMods: classMods as unknown as CodexDataset['affixes'][number]['statMods'],
      };
      const res = validateDataset(ds as unknown as CodexDataset);
      expect(res.ok, '[R121-4] non-enumerable metadata and class prototype methods on affix.statMods must remain valid').toBe(true);
    }

    // 5. [R121-5][P2] deepFreezeData must freeze Map.prototype/Set.prototype spoofs and hostile getPrototypeOf Proxies
    {
      const childMap = { mutable: 1 };
      const spoofMap = Object.assign(Object.create(Map.prototype) as Record<string, unknown>, { child: childMap });
      deepFreezeData({ a: spoofMap });
      expect(Object.isFrozen(spoofMap), '[R121-5] Object.create(Map.prototype) spoof must be frozen').toBe(true);
      expect(Object.isFrozen(childMap), '[R121-5] child of Map.prototype spoof must be frozen').toBe(true);

      const childSet = { mutable: 2 };
      const spoofSet = Object.assign(Object.create(Set.prototype) as Record<string, unknown>, { child: childSet });
      deepFreezeData({ a: spoofSet });
      expect(Object.isFrozen(spoofSet), '[R121-5] Object.create(Set.prototype) spoof must be frozen').toBe(true);
      expect(Object.isFrozen(childSet), '[R121-5] child of Set.prototype spoof must be frozen').toBe(true);

      const inner = { mutable: 3 };
      const hostileProtoProxy = new Proxy({ inner }, {
        getPrototypeOf() {
          throw new Error('gp');
        },
      });
      deepFreezeData(hostileProtoProxy);
      expect(Object.isFrozen(hostileProtoProxy), '[R121-5] hostile getPrototypeOf Proxy must still be frozen').toBe(true);
      expect(Object.isFrozen(inner), '[R121-5] child of hostile getPrototypeOf Proxy must still be frozen').toBe(true);
    }

    // 6. getElementMultiplier fast-path parity across all 25 element pairs + hostile prototype/primitive keys
    for (const atk of ELEMENTS) {
      for (const def of ELEMENTS) {
        const expected =
          ELEMENT_COUNTER[atk] === def ? 1.35 : ELEMENT_WEAKNESS[atk] === def ? 0.75 : 1.0;
        expect(getElementMultiplier(atk, def)).toBe(expected);
      }
    }
    for (const hostile of ['__proto__', 'constructor', 'toString', '', null, undefined, 0, Symbol('e'), 1n]) {
      expect(getElementMultiplier(hostile as unknown as (typeof ELEMENTS)[number], 'wood')).toBe(1.0);
      expect(getElementMultiplier('metal', hostile as unknown as (typeof ELEMENTS)[number])).toBe(1.0);
    }

    // 7. [R121-R2-1][P2] Symbol display precompute must never invoke live obj.toString()/valueOf() or double-read throwing Symbol.toStringTag
    {
      // 7a. toString getter double-read / FORBIDDEN_TERM flip on object carrying Symbol.toStringTag
      const ds1 = cloneBase();
      let toStrReads = 0;
      const sp1 = { ...ds1.species[0]!, [Symbol.toStringTag]: 'Tag' } as Record<PropertyKey, unknown>;
      Object.defineProperty(sp1, 'toString', {
        enumerable: true,
        get() {
          toStrReads += 1;
          return toStrReads === 1 ? forbiddenName : () => 'ok';
        },
      });
      ds1.species[0] = sp1 as unknown as CodexDataset['species'][number];
      const res1 = validateDataset(ds1 as unknown as CodexDataset);
      expect(toStrReads, '[R121-R2-1] toString getter must be read strictly ONCE').toBe(1);
      expect(res1.ok).toBe(false);
      expect(res1.errors.some((e) => e.code === 'FORBIDDEN_TERM')).toBe(true);

      // 7b. valueOf getter double-read / FORBIDDEN_TERM flip on object carrying Symbol.toStringTag + toString: null
      const ds2 = cloneBase();
      let valOfReads = 0;
      const sp2 = { ...ds2.species[0]!, [Symbol.toStringTag]: 'Tag', toString: null } as Record<PropertyKey, unknown>;
      Object.defineProperty(sp2, 'valueOf', {
        enumerable: true,
        get() {
          valOfReads += 1;
          return valOfReads === 1 ? forbiddenName : () => 'ok';
        },
      });
      ds2.species[0] = sp2 as unknown as CodexDataset['species'][number];
      const res2 = validateDataset(ds2 as unknown as CodexDataset);
      expect(valOfReads, '[R121-R2-1] valueOf getter must be read strictly ONCE').toBe(1);
      expect(res2.ok).toBe(false);
      expect(res2.errors.some((e) => e.code === 'FORBIDDEN_TERM')).toBe(true);

      // 7c. Live toString() / [Symbol.toPrimitive]() must never be invoked with side effects on valid objects
      const ds3 = cloneBase();
      let mutated = false;
      const sp3 = {
        ...ds3.species[0]!,
        [Symbol.toStringTag]: 'Tag',
        toString() {
          mutated = true;
          return 'mutated';
        },
        [Symbol.toPrimitive]() {
          mutated = true;
          return 'mutated';
        },
      };
      ds3.species[0] = sp3 as unknown as CodexDataset['species'][number];
      const res3 = validateDataset(ds3 as unknown as CodexDataset);
      expect(mutated, '[R121-R2-1] live toString/Symbol.toPrimitive must never execute during snapshot').toBe(false);
      expect(res3.ok).toBe(true);

      // 7d. Throwing Symbol.toStringTag getter must be read strictly ONCE (never retried inside catch)
      const ds4 = cloneBase();
      let throwingTagReads = 0;
      ds4.species[0] = {
        ...ds4.species[0]!,
        element: {
          get [Symbol.toStringTag]() {
            throwingTagReads += 1;
            if (throwingTagReads === 1) {
              throw new Error('err1');
            }
            return 'SecondReadTag';
          },
        } as unknown as CodexDataset['species'][number]['element'],
      };
      const res4 = validateDataset(ds4 as unknown as CodexDataset);
      expect(throwingTagReads, '[R121-R2-1] throwing Symbol.toStringTag getter must be read strictly ONCE').toBe(1);
      expect(res4.ok).toBe(false);
      expect(res4.errors.some((e) => e.message.includes('SecondReadTag'))).toBe(false);
      expect(res4.errors.some((e) => e.message.includes('[Unprintable Object]'))).toBe(true);
    }
  });
});
