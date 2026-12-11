import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  loadRunSave,
  saveRunState,
  type StorageLike,
} from '../src/save/storage';
import {
  buildEnemyIntents,
  computePactFactors,
  createInitialBattleState,
} from '../src/sim/battle/combat';
import {
  STATUS_CHARGE_LOCK,
  STATUS_CORRODE,
  STATUS_PENDING_ECHO,
  STATUS_VULNERABLE,
  STATUS_WEAKNESS,
  getStatusStacks,
  setStatusStacks,
} from '../src/sim/battle/statuses';
import {
  getBossArchetypeSpec,
  getNextBossPhaseThresholdHp,
  type BossBattleState,
  type BossChargeState,
} from '../src/sim/boss/index';
import {
  createRun,
  stateHash,
  step,
  type ContentPack,
  type CreatureInstance,
  type Direction,
  type EncounterNode,
  type RunState,
  type SimEvent,
  type SkillDef,
} from '../src/sim/index';

class MemoryStorage implements StorageLike {
  private readonly store = new Map<string, string>();
  public getItem(key: string): string | null {
    return this.store.get(key) ?? null;
  }
  public setItem(key: string, value: string): void {
    this.store.set(key, value);
  }
  public removeItem(key: string): void {
    this.store.delete(key);
  }
}

const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

function assertSaveRoundTripOk(
  state: RunState,
  label: string,
  content?: ContentPack,
): void {
  const mem = new MemoryStorage();
  const opts = content !== undefined ? { content } : undefined;
  const saved = saveRunState(state, mem, undefined, opts);
  expect(saved.ok, `${label}: saveRunState must succeed`).toBe(true);
  const loaded = loadRunSave(mem, opts);
  expect(loaded.status, `${label}: loadRunSave must return ok`).toBe('ok');
}

function assertTamperedSaveRejected(
  state: RunState,
  label: string,
  content?: ContentPack,
): void {
  const mem = new MemoryStorage();
  const opts = content !== undefined ? { content } : undefined;
  mem.setItem(
    RUN_STORAGE_KEY,
    JSON.stringify({
      schemaVersion: SAVE_SCHEMA_VERSION,
      savedAt: 1796200000000,
      stateHash: stateHash(state),
      state,
    }),
  );
  expect(loadRunSave(mem, opts).status, `${label}: tampered save must be corrupted`).toBe(
    'corrupted',
  );
  expect(saveRunState(state, new MemoryStorage(), undefined, opts).ok, `${label}: saveRunState must reject`).toBe(
    false,
  );
}

function withConsistentBattleMeta(state: RunState, content: ContentPack = CONTENT_PACK): RunState {
  if (state.battle === null) return state;
  const enemies = state.battle.enemies;
  const pactTarget = enemies.find((e) => e.hp > 0) ?? enemies[0];
  return {
    ...state,
    battle: {
      ...state.battle,
      enemyIntents: buildEnemyIntents(
        enemies,
        state.party.members[state.party.activeIndex],
        state.battle.turn,
        content,
        state.battle.skillCooldowns,
        state.party.members.filter((m) => m.hp > 0).length,
        state.party.members,
        10000,
        state.battle.bossState,
      ),
      ...(pactTarget !== undefined
        ? {
            pactTargetUid: pactTarget.uid,
            pactFactors: computePactFactors(
              pactTarget,
              state.party,
              state.floorHostility,
              state.battle.isBoss,
              state.battle.enemyShieldBroken,
              enemies.filter((e) => e.hp > 0).length,
              content,
              state.battle.enemyAdvantageHits,
              0,
              state.battle.brokenEnemyUids,
              state.battle.enemyAdvantageHitsByUid,
              state.battle.bossState !== undefined &&
                state.battle.bossState.bossUid === pactTarget.uid &&
                state.battle.bossState.phase < state.battle.bossState.maxPhases,
            ),
          }
        : {}),
    },
  };
}

function withExtraSkills(extraSkills: readonly SkillDef[]): ContentPack {
  return {
    ...CONTENT_PACK,
    skills: [...CONTENT_PACK.skills, ...extraSkills],
  };
}

function withSpeciesSkillOverrides(
  extraSkills: readonly SkillDef[],
  speciesOverrides: Readonly<Record<string, readonly string[]>>,
): ContentPack {
  return {
    ...CONTENT_PACK,
    skills: [...CONTENT_PACK.skills, ...extraSkills],
    species: CONTENT_PACK.species.map((sp) => {
      const override = speciesOverrides[sp.id];
      return override !== undefined ? { ...sp, skillIds: [...override] } : sp;
    }),
  };
}

function makeUnit(overrides: Partial<CreatureInstance> & { readonly uid: string }): CreatureInstance {
  return {
    speciesId: 'corrode_silt',
    element: 'metal',
    clan: 'corrode',
    row: 'front',
    level: 3,
    hp: 200,
    maxHp: 200,
    shield: 0,
    atk: 15,
    def: 5,
    spd: 10,
    charge: 2,
    maxCharge: 4,
    weakness: 0,
    hostility: 20,
    skillIds: ['corrode_rend'],
    affixes: [],
    statuses: [],
    ...overrides,
  };
}

function makeBossCharge(
  archetypeId: 'f3_kiln' | 'f3_fume',
  phase: 1 | 2,
  remainingTurns = 2,
): BossChargeState {
  const spec = getBossArchetypeSpec(archetypeId);
  if (spec === undefined) {
    throw new Error(`Missing boss spec for ${archetypeId}`);
  }
  const chargeSpec = spec.phaseCharges[phase];
  if (chargeSpec === undefined) {
    throw new Error(`Missing phase ${String(phase)} charge spec for ${archetypeId}`);
  }
  return {
    ultimateId: chargeSpec.ultimateId,
    element: chargeSpec.element,
    targetRow: chargeSpec.targetRow,
    basePower: chargeSpec.basePower,
    pierceShield: chargeSpec.pierceShield,
    remainingTurns,
    totalTurns: chargeSpec.chargeTurns,
    interruptKinds: [...chargeSpec.interruptKinds],
    ...(chargeSpec.interruptMinWeakness !== undefined
      ? { interruptMinWeakness: chargeSpec.interruptMinWeakness }
      : {}),
    backlashDamageBp: chargeSpec.backlashDamageBp,
    backlashWeakness: chargeSpec.backlashWeakness,
    backlashVulnerable: chargeSpec.backlashVulnerable,
    ...(chargeSpec.applyCorrode !== undefined ? { applyCorrode: chargeSpec.applyCorrode } : {}),
    ...(chargeSpec.applySeal !== undefined ? { applySeal: chargeSpec.applySeal } : {}),
    ...(chargeSpec.applyWeakness !== undefined ? { applyWeakness: chargeSpec.applyWeakness } : {}),
    ...(chargeSpec.applyVulnerable !== undefined
      ? { applyVulnerable: chargeSpec.applyVulnerable }
      : {}),
    ...(chargeSpec.applySelfEmber !== undefined
      ? { applySelfEmber: chargeSpec.applySelfEmber }
      : {}),
  };
}

function makeBossRunState(params: {
  readonly partyMembers: readonly CreatureInstance[];
  readonly activeIndex?: number;
  readonly enemies: readonly CreatureInstance[];
  readonly bossState: BossBattleState;
  readonly relicIds?: readonly string[];
  readonly content: ContentPack;
}): RunState {
  const base = createRun(90401, {
    starterParty: [{ speciesId: 'corrode_silt' }],
    startingRelicIds: params.relicIds !== undefined ? [...params.relicIds] : [],
    content: params.content,
    maxFloors: 5,
  });
  const encounter: EncounterNode = {
    id: `enc_test_${params.bossState.archetypeId}`,
    speciesId: params.enemies[0]?.speciesId ?? 'ember_kiln',
    pos: { x: 1, y: 1 },
    tier: 'boss',
    aiState: 'idle',
    aggroRadius: 0,
    resolved: false,
  };
  const party = {
    ...base.party,
    members: params.partyMembers,
    activeIndex: params.activeIndex ?? 0,
  };
  const battle = createInitialBattleState(
    encounter,
    params.enemies,
    party,
    base.floorHostility,
    params.content,
    base.relics,
  );
  return {
    ...base,
    floor: 3,
    phase: 'battle',
    party,
    dungeon: {
      ...base.dungeon,
      encounters: [encounter],
    },
    battle: {
      ...battle,
      turn: 2,
      bossState: params.bossState,
    },
    lastEvents: [],
  };
}

/**
 * Reaches a 100% genuine Turn 3+ `f3_fume` battle state where boss has `weakness === 5`
 * and is actively charging `min_weakness`, suitable for full `saveRunState` + `loadRunSave` validation.
 */
function buildGenuineCappedF3Fume(
  party: readonly string[],
  options?: {
    readonly wantBreakWeakRelic?: boolean;
    readonly activeIdxAtCap?: number;
    readonly content?: ContentPack;
    readonly shieldBenchDuringSetup?: boolean;
    readonly minRemainingTurns?: number;
    readonly avoidMemberIdx?: number;
  },
): RunState {
  const content = options?.content ?? CONTENT_PACK;
  let start: RunState;
  if (options?.wantBreakWeakRelic === true) {
    const breakWeakRelicIds = new Set(
      content.relics
        .filter((r) =>
          r.effects.some(
            (eff) =>
              eff.hook === 'on_break' &&
              eff.op.op === 'apply_weakness' &&
              eff.op.target === 'enemy' &&
              eff.op.stacks > 0,
          ),
        )
        .map((r) => r.id),
    );
    let claimedState: RunState | null = null;
    for (let s = 1; s <= 500; s += 1) {
      const init = createRun(s, {
        starterParty: party.map((speciesId) => ({ speciesId })),
        content,
        maxFloors: 5,
      });
      const f1Shrine = init.dungeon.shrines[0];
      if (f1Shrine === undefined) continue;
      const claimed = step(
        { ...init, dungeon: { ...init.dungeon, playerPos: f1Shrine.pos } },
        { type: 'interact' },
        content,
      );
      if (claimed.relics.some((r) => r.active && breakWeakRelicIds.has(r.id))) {
        claimedState = claimed;
        break;
      }
    }
    expect(claimedState, 'must find seed with active on_break weakness relic').not.toBeNull();
    let cur = claimedState!;
    for (let f = 1; f < 3; f += 1) {
      cur = step(
        {
          ...cur,
          dungeon: {
            ...cur.dungeon,
            playerPos: cur.dungeon.stairsPos,
            stairsUnlocked: true,
            encounters: cur.dungeon.encounters.map((e) =>
              e.tier === 'boss' ? { ...e, resolved: true } : e,
            ),
          },
        },
        { type: 'interact' },
        content,
      );
    }
    const rawBoss = cur.dungeon.encounters.find((e) => e.tier === 'boss' && !e.resolved)!;
    const bossNode: EncounterNode = { ...rawBoss, speciesId: 'corrode_fume' };
    let entered: RunState | null = null;
    for (const d of DIRS) {
      const px = bossNode.pos.x - d.dx;
      const py = bossNode.pos.y - d.dy;
      if (
        px < 0 ||
        py < 0 ||
        px >= cur.dungeon.width ||
        py >= cur.dungeon.height ||
        cur.dungeon.tiles[py * cur.dungeon.width + px] === 'wall'
      ) {
        continue;
      }
      const next = step(
        {
          ...cur,
          dungeon: {
            ...cur.dungeon,
            playerPos: { x: px, y: py },
            encounters: cur.dungeon.encounters.map((e) =>
              e.id === bossNode.id ? bossNode : { ...e, resolved: true },
            ),
            shrines: cur.dungeon.shrines.map((s) => ({ ...s, claimed: true })),
          },
        },
        { type: 'move', dir: d.dir },
        content,
      );
      if (next.phase === 'battle' && next.battle !== null) {
        entered = next;
        break;
      }
    }
    expect(entered).not.toBeNull();
    start = {
      ...entered!,
      party: {
        ...entered!.party,
        members: entered!.party.members.map((m) => ({ ...m, hp: 300, maxHp: 300 })),
      },
    };
  } else {
    let cur = createRun(101, {
      starterParty: party.map((speciesId) => ({ speciesId })),
      content,
      maxFloors: 5,
    });
    for (let f = 1; f < 3; f += 1) {
      cur = step(
        {
          ...cur,
          dungeon: {
            ...cur.dungeon,
            playerPos: cur.dungeon.stairsPos,
            stairsUnlocked: true,
            encounters: cur.dungeon.encounters.map((e) =>
              e.tier === 'boss' ? { ...e, resolved: true } : e,
            ),
          },
        },
        { type: 'interact' },
        content,
      );
    }
    const rawBoss = cur.dungeon.encounters.find((e) => e.tier === 'boss' && !e.resolved)!;
    const bossNode: EncounterNode = { ...rawBoss, speciesId: 'corrode_fume' };
    let entered: RunState | null = null;
    for (const d of DIRS) {
      const px = bossNode.pos.x - d.dx;
      const py = bossNode.pos.y - d.dy;
      if (
        px < 0 ||
        py < 0 ||
        px >= cur.dungeon.width ||
        py >= cur.dungeon.height ||
        cur.dungeon.tiles[py * cur.dungeon.width + px] === 'wall'
      ) {
        continue;
      }
      const next = step(
        {
          ...cur,
          dungeon: {
            ...cur.dungeon,
            playerPos: { x: px, y: py },
            encounters: cur.dungeon.encounters.map((e) =>
              e.id === bossNode.id ? bossNode : { ...e, resolved: true },
            ),
            shrines: cur.dungeon.shrines.map((s) => ({ ...s, claimed: true })),
          },
        },
        { type: 'move', dir: d.dir },
        content,
      );
      if (next.phase === 'battle' && next.battle !== null) {
        entered = next;
        break;
      }
    }
    expect(entered).not.toBeNull();
    start = {
      ...entered!,
      party: {
        ...entered!.party,
        members: entered!.party.members.map((m) => ({
          ...m,
          hp: 300,
          maxHp: 300,
          ...(options?.shieldBenchDuringSetup === true ? { shield: 200 } : {}),
        })),
      },
    };
  }

  let cur = start;
  const targetActive = options?.activeIdxAtCap ?? 0;
  const minRemainingTurns = options?.minRemainingTurns ?? 1;
  const avoidIdx = options?.avoidMemberIdx;
  for (let turn = 1; turn <= 30 && cur.phase === 'battle' && cur.battle !== null; turn += 1) {
    const boss = cur.battle.enemies[0]!;
    const chargeNow = cur.battle.bossState?.charge ?? null;
    if (
      boss.weakness >= 5 &&
      chargeNow !== null &&
      chargeNow.remainingTurns >= minRemainingTurns &&
      cur.party.activeIndex === targetActive &&
      cur.battle.turn >= 3
    ) {
      return cur;
    }
    if (options?.shieldBenchDuringSetup === true) {
      cur = {
        ...cur,
        party: {
          ...cur.party,
          members: cur.party.members.map((m) => (m.hp > 0 ? { ...m, shield: 200 } : m)),
        },
      };
    }
    if (boss.weakness < 5) {
      const dewMemberIdx = cur.party.members.findIndex((m) => {
        if (m.hp <= 0 || !m.skillIds.includes('uni_moss_dew')) return false;
        return (cur.battle!.skillCooldowns[`${m.uid}:uni_moss_dew`] ?? 0) === 0;
      });
      if (dewMemberIdx >= 0 && cur.party.activeIndex === dewMemberIdx) {
        const skIdx = cur.party.members[dewMemberIdx]!.skillIds.indexOf('uni_moss_dew');
        cur = step(cur, { type: 'use_skill', skillIndex: skIdx, targetIndex: 0 }, content);
        continue;
      }
      if (dewMemberIdx >= 0 && cur.party.activeIndex !== dewMemberIdx) {
        cur = step(cur, { type: 'switch_active', memberIndex: dewMemberIdx }, content);
        continue;
      }
    }
    const turnsSinceCharge = cur.battle!.bossState?.turnsSinceCharge ?? 0;
    const shouldSwitchToTargetNow =
      minRemainingTurns >= 2
        ? chargeNow === null && turnsSinceCharge >= 2
        : chargeNow !== null;
    if (shouldSwitchToTargetNow && cur.party.activeIndex !== targetActive) {
      cur = step(cur, { type: 'switch_active', memberIndex: targetActive }, content);
      continue;
    }
    if (shouldSwitchToTargetNow && cur.party.activeIndex === targetActive) {
      const active = cur.party.members[cur.party.activeIndex]!;
      const dewIdx = active.skillIds.indexOf('uni_moss_dew');
      if (dewIdx >= 0 && (cur.battle!.skillCooldowns[`${active.uid}:uni_moss_dew`] ?? 0) === 0) {
        cur = step(cur, { type: 'use_skill', skillIndex: dewIdx, targetIndex: 0 }, content);
        continue;
      }
    }
    const nextSwitch = cur.party.members.findIndex(
      (m, idx) =>
        idx !== cur.party.activeIndex && m.hp > 0 && idx !== targetActive && idx !== avoidIdx,
    );
    const fallbackSwitch = cur.party.members.findIndex(
      (m, idx) => idx !== cur.party.activeIndex && m.hp > 0 && idx !== avoidIdx,
    );
    const anySwitch = cur.party.members.findIndex(
      (m, idx) => idx !== cur.party.activeIndex && m.hp > 0,
    );
    cur = step(
      cur,
      {
        type: 'switch_active',
        memberIndex: nextSwitch >= 0 ? nextSwitch : fallbackSwitch >= 0 ? fallbackSwitch : anySwitch,
      },
      content,
    );
  }
  throw new Error('Failed to reach genuine capped weakness===5 charging state on f3_fume');
}

describe('Audit 0b5d854b #2 [P1] Combat Boss Hook Regressions (Commit 4 v2)', () => {
  describe('Bug 1: Same-turn cleanseDebuffs phase transition preserves same-turn interrupt vulnerable while decaying post-cleanse non-interrupt vulnerable (R18 #1)', () => {
    it('preserves same-turn interrupt vulnerable (2) across mid-turn cleanseDebuffs while still decaying post-cleanse non-interrupt +1 (3 -> 2)', () => {
      const customContent = withExtraSkills([
        {
          id: 'test_lock_only',
          name: '锁息试印',
          description: '施加 1 层封能。',
          element: 'metal',
          trigger: 'active',
          target: 'enemy_active',
          effect: 'apply_status',
          power: 0,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'apply_status', statusId: STATUS_CHARGE_LOCK, stacks: 1, target: 'target' }],
        },
        {
          id: 'test_on_hit_aoe_burst',
          name: '受击震返',
          description: '受击时对敌全体造成固定伤害以压过阶段线。',
          element: 'metal',
          trigger: 'on_hit',
          target: 'enemy_all',
          effect: 'damage',
          power: 50,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'damage', power: 50, pierceShield: true }],
        },
        {
          id: 'test_eot_apply_vuln',
          name: '末息挂易',
          description: '回合末对敌全体施加 1 层易伤。',
          element: 'metal',
          trigger: 'on_turn_end',
          target: 'enemy_all',
          effect: 'apply_status',
          power: 0,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'apply_status', statusId: STATUS_VULNERABLE, stacks: 1, target: 'enemy_all' }],
        },
        {
          id: 'test_add_tap',
          name: '轻叩',
          description: '造成少量无视护盾伤害。',
          element: 'metal',
          trigger: 'active',
          target: 'enemy_active',
          effect: 'damage',
          power: 12,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'damage', power: 12, pierceShield: true }],
        },
      ]);

      const boss = makeUnit({
        uid: 'boss_kiln_1',
        speciesId: 'ember_kiln',
        element: 'earth',
        clan: 'ember',
        row: 'front',
        hp: 130,
        maxHp: 200,
        shield: 0,
        atk: 12,
        def: 2,
        spd: 10,
        skillIds: ['test_add_tap'],
      });
      const add = makeUnit({
        uid: 'enemy_add_1',
        speciesId: 'corrode_moss',
        element: 'metal',
        row: 'back',
        hp: 120,
        maxHp: 120,
        atk: 20,
        def: 4,
        spd: 15,
        skillIds: ['test_add_tap'],
      });
      const player = makeUnit({
        uid: 'player_1',
        element: 'metal',
        row: 'front',
        hp: 250,
        maxHp: 250,
        atk: 25,
        def: 4,
        spd: 25,
        skillIds: ['test_lock_only', 'test_on_hit_aoe_burst', 'test_eot_apply_vuln'],
      });

      const bossState: BossBattleState = {
        archetypeId: 'f3_kiln',
        bossUid: boss.uid,
        phase: 1,
        maxPhases: 2,
        phaseThresholdsBp: [5000],
        turnsSinceCharge: 1,
        summonCount: 0,
        charge: makeBossCharge('f3_kiln', 1, 2),
      };

      const start = makeBossRunState({
        partyMembers: [player],
        enemies: [boss, add],
        bossState,
        content: customContent,
      });

      const next = step(start, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, customContent);
      expect(next.battle).not.toBeNull();

      const interruptIdx = next.lastEvents.findIndex((ev) => ev.type === 'boss_charge_interrupted');
      const phaseIdx = next.lastEvents.findIndex((ev) => ev.type === 'boss_phase_changed');
      const postCleanseVulnIdx = next.lastEvents.findIndex(
        (ev, idx) =>
          idx > phaseIdx &&
          ev.type === 'status_applied' &&
          ev.targetUid === boss.uid &&
          ev.statusId === STATUS_VULNERABLE,
      );

      expect(interruptIdx).toBeGreaterThanOrEqual(0);
      expect(phaseIdx).toBeGreaterThan(interruptIdx);
      expect(postCleanseVulnIdx).toBeGreaterThan(phaseIdx);
      const postCleanseVulnEv = next.lastEvents[postCleanseVulnIdx];
      expect(postCleanseVulnEv?.type === 'status_applied' ? postCleanseVulnEv.stacks : -1).toBe(1);

      const bossAfter = next.battle!.enemies.find((e) => e.uid === boss.uid)!;
      expect(next.battle!.bossState?.phase).toBe(2);
      // Same-turn interrupt backlash vulnerable (2) survives mid-turn cleanseDebuffs;
      // post-cleanse non-interrupt +1 raises total to 3 and still decays 3 -> 2 at EOT.
      expect(getStatusStacks(bossAfter, STATUS_VULNERABLE)).toBe(2);
      expect(getStatusStacks(bossAfter, STATUS_CHARGE_LOCK)).toBe(0);
    });

    it('cleanses non-interrupt / prior-turn vulnerable to 0 on cleanseDebuffs phase transition and decays post-cleanse +1 (1 -> 0)', () => {
      const customContent = withExtraSkills([
        {
          id: 'test_phase_push_hit',
          name: '破阶重击',
          description: '无视护盾压过阶段线。',
          element: 'metal',
          trigger: 'active',
          target: 'enemy_active',
          effect: 'damage',
          power: 80,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'damage', power: 80, pierceShield: true }],
        },
        {
          id: 'test_eot_apply_vuln',
          name: '末息挂易',
          description: '回合末对敌全体施加 1 层易伤。',
          element: 'metal',
          trigger: 'on_turn_end',
          target: 'enemy_all',
          effect: 'apply_status',
          power: 0,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'apply_status', statusId: STATUS_VULNERABLE, stacks: 1, target: 'enemy_all' }],
        },
        {
          id: 'test_add_tap',
          name: '轻叩',
          description: '造成少量无视护盾伤害。',
          element: 'metal',
          trigger: 'active',
          target: 'enemy_active',
          effect: 'damage',
          power: 12,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'damage', power: 12, pierceShield: true }],
        },
      ]);

      // Pre-existing non-interrupt / prior-turn vulnerable (2), no active charge -> no same-turn interrupt
      const boss = makeUnit({
        uid: 'boss_kiln_prior_vuln',
        speciesId: 'ember_kiln',
        element: 'earth',
        clan: 'ember',
        row: 'front',
        hp: 115,
        maxHp: 200,
        shield: 0,
        atk: 12,
        def: 2,
        spd: 10,
        skillIds: ['test_add_tap'],
        statuses: [{ id: STATUS_VULNERABLE, stacks: 2, duration: 0 }],
      });
      const player = makeUnit({
        uid: 'player_prior_vuln',
        element: 'metal',
        row: 'front',
        hp: 250,
        maxHp: 250,
        atk: 30,
        def: 4,
        spd: 25,
        skillIds: ['test_phase_push_hit', 'test_eot_apply_vuln'],
      });
      const bossState: BossBattleState = {
        archetypeId: 'f3_kiln',
        bossUid: boss.uid,
        phase: 1,
        maxPhases: 2,
        phaseThresholdsBp: [5000],
        turnsSinceCharge: 1,
        summonCount: 0,
        charge: null,
      };

      const start = makeBossRunState({
        partyMembers: [player],
        enemies: [boss],
        bossState,
        content: customContent,
      });

      const next = step(start, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, customContent);
      expect(next.battle).not.toBeNull();

      const phaseIdx = next.lastEvents.findIndex((ev) => ev.type === 'boss_phase_changed');
      const postCleanseVulnIdx = next.lastEvents.findIndex(
        (ev, idx) =>
          idx > phaseIdx &&
          ev.type === 'status_applied' &&
          ev.targetUid === boss.uid &&
          ev.statusId === STATUS_VULNERABLE,
      );

      expect(phaseIdx).toBeGreaterThanOrEqual(0);
      expect(postCleanseVulnIdx).toBeGreaterThan(phaseIdx);
      const postCleanseVulnEv = next.lastEvents[postCleanseVulnIdx];
      // Prior/non-interrupt vulnerable (2) was cleansed to 0 before EOT applied +1 (then decayed 1 -> 0).
      expect(postCleanseVulnEv?.type === 'status_applied' ? postCleanseVulnEv.stacks : -1).toBe(1);

      const bossAfter = next.battle!.enemies.find((e) => e.uid === boss.uid)!;
      expect(next.battle!.bossState?.phase).toBe(2);
      // Post-cleanse non-interrupt +1 decays cleanly 1 -> 0 at EOT.
      expect(getStatusStacks(bossAfter, STATUS_VULNERABLE)).toBe(0);
    });

    it('positive control: same-action interrupt + cleanseDebuffs phase transition still preserves interrupt vulnerable across EOT', () => {
      const customContent = withExtraSkills([
        {
          id: 'test_lock_only',
          name: '锁息试印',
          description: '施加 1 层封能。',
          element: 'metal',
          trigger: 'active',
          target: 'enemy_active',
          effect: 'apply_status',
          power: 0,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'apply_status', statusId: STATUS_CHARGE_LOCK, stacks: 1, target: 'target' }],
        },
      ]);

      const boss = makeUnit({
        uid: 'boss_kiln_same',
        speciesId: 'ember_kiln',
        element: 'earth',
        clan: 'ember',
        row: 'front',
        hp: 110,
        maxHp: 200,
        shield: 0,
        atk: 12,
        def: 2,
        spd: 10,
        skillIds: ['corrode_rend'],
      });
      const player = makeUnit({
        uid: 'player_same',
        element: 'metal',
        row: 'front',
        hp: 250,
        maxHp: 250,
        atk: 20,
        def: 4,
        spd: 25,
        skillIds: ['test_lock_only'],
      });

      const bossState: BossBattleState = {
        archetypeId: 'f3_kiln',
        bossUid: boss.uid,
        phase: 1,
        maxPhases: 2,
        phaseThresholdsBp: [5000],
        turnsSinceCharge: 1,
        summonCount: 0,
        charge: makeBossCharge('f3_kiln', 1, 2),
      };

      const start = makeBossRunState({
        partyMembers: [player],
        enemies: [boss],
        bossState,
        content: customContent,
      });

      const next = step(start, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, customContent);
      expect(next.battle).not.toBeNull();
      expect(next.battle!.bossState?.phase).toBe(2);
      expect(next.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(true);
      expect(next.lastEvents.some((ev) => ev.type === 'boss_phase_changed')).toBe(true);

      const bossAfter = next.battle!.enemies.find((e) => e.uid === boss.uid)!;
      expect(getStatusStacks(bossAfter, STATUS_VULNERABLE)).toBe(2);
    });
  });

  describe('Bug 2: Legacy enemy non-damage skill continue paths must invoke runBossPostAction', () => {
    const legacyCases: ReadonlyArray<{
      readonly label: string;
      readonly effect: 'shield' | 'heal' | 'apply_weakness' | 'apply_status';
      readonly power: number;
      readonly cost: SkillDef['cost'];
      readonly initialBossHpDeltaFromThreshold: number;
    }> = [
      {
        label: 'shield (L3217)',
        effect: 'shield',
        power: 8,
        cost: { type: 'hp_pct', amount: 1500 },
        initialBossHpDeltaFromThreshold: 5,
      },
      {
        label: 'heal (L3260)',
        effect: 'heal',
        power: 2,
        cost: { type: 'none', amount: 0 },
        initialBossHpDeltaFromThreshold: -10,
      },
      {
        label: 'apply_weakness (L3280)',
        effect: 'apply_weakness',
        power: 0,
        cost: { type: 'hp_pct', amount: 1500 },
        initialBossHpDeltaFromThreshold: 5,
      },
      {
        label: 'apply_status power<=0 (L3284)',
        effect: 'apply_status',
        power: 0,
        cost: { type: 'hp_pct', amount: 1500 },
        initialBossHpDeltaFromThreshold: 5,
      },
    ];

    it.each(legacyCases)(
      'triggers boss_phase_changed immediately after legacy enemy $label before slower player acts',
      ({ effect, power, cost, initialBossHpDeltaFromThreshold }) => {
        const legacySkillId = `test_legacy_enemy_${effect}`;
        const customContent = withExtraSkills([
          {
            id: legacySkillId,
            name: '旧式非伤敌技',
            description: '无结构化效果表的非伤害技。',
            element: 'earth',
            trigger: 'active',
            target: effect === 'shield' || effect === 'heal' ? 'self' : 'enemy_active',
            effect,
            power,
            cost,
            ...(effect === 'apply_weakness' ? { weaknessStacks: 1 } : {}),
          },
          {
            id: 'test_slow_poke',
            name: '迟缓轻刺',
            description: '造成少量伤害。',
            element: 'metal',
            trigger: 'active',
            target: 'enemy_active',
            effect: 'damage',
            power: 10,
            cost: { type: 'none', amount: 0 },
            effects: [{ kind: 'damage', power: 10 }],
          },
        ]);

        const baseBoss = makeUnit({
          uid: 'boss_kiln_legacy',
          speciesId: 'ember_kiln',
          element: 'earth',
          clan: 'ember',
          row: 'front',
          hp: 200,
          maxHp: 200,
          shield: 0,
          atk: 12,
          def: 5,
          spd: 30,
          skillIds: [legacySkillId],
        });
        const bossState: BossBattleState = {
          archetypeId: 'f3_kiln',
          bossUid: baseBoss.uid,
          phase: 1,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 0,
          summonCount: 0,
          charge: null,
        };
        const thresholdHp = getNextBossPhaseThresholdHp(baseBoss, bossState)!;
        const boss: CreatureInstance = {
          ...baseBoss,
          hp: thresholdHp + initialBossHpDeltaFromThreshold,
        };
        const player = makeUnit({
          uid: 'player_slow',
          element: 'metal',
          row: 'front',
          hp: 200,
          maxHp: 200,
          atk: 15,
          def: 5,
          spd: 5,
          skillIds: ['test_slow_poke'],
        });

        const start = makeBossRunState({
          partyMembers: [player],
          enemies: [boss],
          bossState,
          content: customContent,
        });

        const next = step(start, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, customContent);
        expect(next.battle).not.toBeNull();
        expect(next.battle!.bossState?.phase).toBe(2);

        const phaseIdx = next.lastEvents.findIndex((ev) => ev.type === 'boss_phase_changed');
        const playerAttackIdx = next.lastEvents.findIndex(
          (ev) => ev.type === 'attack_resolved' && ev.actorUid === player.uid,
        );
        expect(phaseIdx).toBeGreaterThanOrEqual(0);
        expect(playerAttackIdx).toBeGreaterThan(phaseIdx);
      },
    );
  });

  describe('Bug 3: Ground-truth execution-time weaknessAttemptedUids across all combat & EOT hooks', () => {
    const ON_ENTER_WEAKNESS_SKILL: SkillDef = {
      id: 'test_enter_weakness',
      name: '入阵压弱',
      description: '入阵时对敌全体施加 1 层虚弱。',
      element: 'wood',
      trigger: 'on_enter',
      target: 'enemy_all',
      effect: 'apply_status',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'apply_status', statusId: STATUS_WEAKNESS, stacks: 1, target: 'enemy_all' }],
    };

    const ON_HIT_AOE_WEAKNESS_SKILL: SkillDef = {
      id: 'test_on_hit_aoe_weakness',
      name: '受击散弱',
      description: '受击时对敌全体施加 1 层虚弱。',
      element: 'wood',
      trigger: 'on_hit',
      target: 'enemy_all',
      effect: 'apply_status',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'apply_status', statusId: STATUS_WEAKNESS, stacks: 1, target: 'enemy_all' }],
    };

    const ON_TURN_END_WEAKNESS_SKILL: SkillDef = {
      id: 'test_eot_weakness',
      name: '末息施弱',
      description: '回合末对敌全体施加 1 层虚弱。',
      element: 'wood',
      trigger: 'on_turn_end',
      target: 'enemy_all',
      effect: 'apply_status',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'apply_status', statusId: STATUS_WEAKNESS, stacks: 1, target: 'enemy_all' }],
    };

    const STRUCTURED_LETHAL_STRIKE: SkillDef = {
      id: 'test_structured_lethal',
      name: '定式重击',
      description: '结构化单体攻击。',
      element: 'metal',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 35,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 35, pierceShield: true }],
    };

    const STRUCTURED_AOE_STRIKE: SkillDef = {
      id: 'test_structured_aoe',
      name: '定式横扫',
      description: '结构化群体无视护盾攻击。',
      element: 'metal',
      trigger: 'active',
      target: 'enemy_all',
      effect: 'damage',
      power: 12,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 12, pierceShield: true }],
    };

    const LEGACY_LETHAL_STRIKE: SkillDef = {
      id: 'test_legacy_lethal',
      name: '旧式重击',
      description: '无结构化效果表的单体攻击。',
      element: 'metal',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 160,
      cost: { type: 'none', amount: 0 },
    };

    const SAFE_SELF_SHIELD: SkillDef = {
      id: 'test_self_guard',
      name: '静守',
      description: '仅自凝护盾，不触及敌阵。',
      element: 'earth',
      trigger: 'active',
      target: 'self',
      effect: 'shield',
      power: 5,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'shield', power: 5 }],
    };

    const NOOP_SELF_HEAL: SkillDef = {
      id: 'test_noop_self',
      name: '蓄神',
      description: '仅略作吐纳，不凝护盾。',
      element: 'earth',
      trigger: 'active',
      target: 'self',
      effect: 'heal',
      power: 1,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'heal', power: 1 }],
    };

    function makeF3FumeMaxWeakChargingState(params: {
      readonly partyMembers: readonly CreatureInstance[];
      readonly addSkillId?: string;
      readonly addExtraSkillIds?: readonly string[];
      readonly addHp?: number;
      readonly bossShield?: number;
      readonly bossExtraSkillIds?: readonly string[];
      readonly bossCorrode?: number;
      readonly bossPendingEcho?: number;
      readonly relicIds?: readonly string[];
      readonly content: ContentPack;
      readonly archetypeId?: 'f3_fume' | 'f3_kiln';
    }): RunState {
      const archetypeId = params.archetypeId ?? 'f3_fume';
      let boss = makeUnit({
        uid: archetypeId === 'f3_kiln' ? 'boss_kiln_p2' : 'boss_fume_p2',
        speciesId: archetypeId === 'f3_kiln' ? 'ember_kiln' : 'corrode_fume',
        element: archetypeId === 'f3_kiln' ? 'earth' : 'fire',
        clan: archetypeId === 'f3_kiln' ? 'ember' : 'corrode',
        row: 'front',
        hp: 220,
        maxHp: 220,
        shield: params.bossShield ?? 0,
        atk: 18,
        def: 6,
        spd: 10,
        skillIds: params.bossExtraSkillIds ? [...params.bossExtraSkillIds] : ['corrode_rend'],
      });
      boss = setStatusStacks(boss, STATUS_WEAKNESS, 5);
      if (params.bossCorrode !== undefined && params.bossCorrode > 0) {
        boss = setStatusStacks(boss, STATUS_CORRODE, params.bossCorrode);
      }
      if (params.bossPendingEcho !== undefined && params.bossPendingEcho > 0) {
        boss = setStatusStacks(boss, STATUS_PENDING_ECHO, params.bossPendingEcho);
      }

      const enemies: CreatureInstance[] = [boss];
      if (params.addSkillId !== undefined) {
        enemies.push(
          makeUnit({
            uid: 'enemy_add_fast',
            speciesId: 'corrode_moss',
            element: 'metal',
            row: 'back',
            hp: params.addHp ?? 150,
            maxHp: 150,
            atk: 25,
            def: 4,
            spd: 30,
            skillIds: [params.addSkillId, ...(params.addExtraSkillIds ?? [])],
          }),
        );
      }

      const bossState: BossBattleState = {
        archetypeId,
        bossUid: boss.uid,
        phase: 2,
        maxPhases: 2,
        phaseThresholdsBp: [5000],
        turnsSinceCharge: 1,
        summonCount: 1,
        charge: makeBossCharge(archetypeId, 2, 2),
      };

      return makeBossRunState({
        partyMembers: params.partyMembers,
        enemies,
        bossState,
        ...(params.relicIds !== undefined ? { relicIds: params.relicIds } : {}),
        content: params.content,
      });
    }

    it('interrupts min_weakness charge on normalized enemy action (L3185) when promoted replacement on_enter attempts weakness at cap 5', () => {
      const content = withExtraSkills([
        ON_ENTER_WEAKNESS_SKILL,
        STRUCTURED_LETHAL_STRIKE,
        SAFE_SELF_SHIELD,
      ]);
      const lead = makeUnit({
        uid: 'ally_lead',
        row: 'front',
        hp: 1,
        maxHp: 120,
        spd: 5,
        skillIds: ['test_self_guard'],
      });
      const bench = makeUnit({
        uid: 'ally_bench',
        row: 'back',
        hp: 150,
        maxHp: 150,
        spd: 5,
        skillIds: ['test_self_guard', 'test_enter_weakness'],
      });
      const start = makeF3FumeMaxWeakChargingState({
        partyMembers: [lead, bench],
        addSkillId: 'test_structured_lethal',
        content,
      });

      const next = step(start, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);
      const interruptEv = next.lastEvents.find((ev) => ev.type === 'boss_charge_interrupted');
      expect(interruptEv).toBeDefined();
      expect(interruptEv?.type === 'boss_charge_interrupted' && interruptEv.reason).toBe('min_weakness');
      expect(next.battle?.bossState?.charge).toBeNull();
    });

    it('interrupts min_weakness charge on legacy enemy action (L3402) when promoted replacement on_enter attempts weakness at cap 5', () => {
      const content = withExtraSkills([
        ON_ENTER_WEAKNESS_SKILL,
        LEGACY_LETHAL_STRIKE,
        SAFE_SELF_SHIELD,
      ]);
      const lead = makeUnit({
        uid: 'ally_lead_legacy',
        row: 'front',
        hp: 1,
        maxHp: 120,
        spd: 5,
        skillIds: ['test_self_guard'],
      });
      const bench = makeUnit({
        uid: 'ally_bench_legacy',
        row: 'back',
        hp: 150,
        maxHp: 150,
        spd: 5,
        skillIds: ['test_self_guard', 'test_enter_weakness'],
      });
      const start = makeF3FumeMaxWeakChargingState({
        partyMembers: [lead, bench],
        addSkillId: 'test_legacy_lethal',
        content,
      });

      const next = step(start, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);
      const interruptEv = next.lastEvents.find((ev) => ev.type === 'boss_charge_interrupted');
      expect(interruptEv).toBeDefined();
      expect(interruptEv?.type === 'boss_charge_interrupted' && interruptEv.reason).toBe('min_weakness');
      expect(next.battle?.bossState?.charge).toBeNull();
    });

    it('interrupts min_weakness charge on enemy action when promoted ember_quench breaks boss shield with relic_shatter_net at cap 5', () => {
      const content = withExtraSkills([STRUCTURED_LETHAL_STRIKE, SAFE_SELF_SHIELD]);

      const stateRelic = makeF3FumeMaxWeakChargingState({
        partyMembers: [
          makeUnit({
            uid: 'ally_lead_brk_relic',
            row: 'front',
            hp: 1,
            maxHp: 120,
            spd: 5,
            skillIds: ['test_self_guard'],
          }),
          makeUnit({
            uid: 'ally_bench_brk_relic',
            row: 'back',
            hp: 150,
            maxHp: 150,
            atk: 20,
            spd: 5,
            skillIds: ['test_self_guard', 'ember_quench'],
          }),
        ],
        addSkillId: 'test_structured_lethal',
        bossShield: 5,
        relicIds: ['relic_shatter_net'],
        content,
      });
      const nextRelic = step(stateRelic, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);
      const relicInterrupt = nextRelic.lastEvents.find((ev) => ev.type === 'boss_charge_interrupted');
      expect(relicInterrupt).toBeDefined();
      expect(relicInterrupt?.type === 'boss_charge_interrupted' && relicInterrupt.reason).toBe(
        'min_weakness',
      );
    });

    it('interrupts min_weakness charge on enemy action when promoted ember_quench breaks boss shield with uni_iron_break at cap 5', () => {
      const content = withExtraSkills([STRUCTURED_LETHAL_STRIKE, SAFE_SELF_SHIELD]);

      const statePassive = makeF3FumeMaxWeakChargingState({
        partyMembers: [
          makeUnit({
            uid: 'ally_lead_brk_pass',
            row: 'front',
            hp: 1,
            maxHp: 120,
            spd: 5,
            skillIds: ['test_self_guard'],
          }),
          makeUnit({
            uid: 'ally_bench_brk_pass',
            row: 'back',
            hp: 150,
            maxHp: 150,
            atk: 20,
            spd: 5,
            skillIds: ['test_self_guard', 'ember_quench', 'uni_iron_break'],
          }),
        ],
        addSkillId: 'test_structured_lethal',
        bossShield: 5,
        content,
      });
      const nextPassive = step(
        statePassive,
        { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
        content,
      );
      const passiveInterrupt = nextPassive.lastEvents.find(
        (ev) => ev.type === 'boss_charge_interrupted',
      );
      expect(passiveInterrupt).toBeDefined();
      expect(passiveInterrupt?.type === 'boss_charge_interrupted' && passiveInterrupt.reason).toBe(
        'min_weakness',
      );
    });

    it('interrupts min_weakness charge via enemy_all on_hit weakness passive during enemy action (L3185) at cap 5', () => {
      const content = withExtraSkills([
        ON_HIT_AOE_WEAKNESS_SKILL,
        STRUCTURED_LETHAL_STRIKE,
        SAFE_SELF_SHIELD,
      ]);
      const stateAoeOnHit = makeF3FumeMaxWeakChargingState({
        partyMembers: [
          makeUnit({
            uid: 'ally_onhit_aoe',
            row: 'front',
            hp: 200,
            maxHp: 200,
            spd: 5,
            skillIds: ['test_self_guard', 'test_on_hit_aoe_weakness'],
          }),
        ],
        addSkillId: 'test_structured_lethal',
        content,
      });
      const nextAoeOnHit = step(
        stateAoeOnHit,
        { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
        content,
      );
      const aoeInterrupt = nextAoeOnHit.lastEvents.find(
        (ev) => ev.type === 'boss_charge_interrupted',
      );
      expect(aoeInterrupt).toBeDefined();
      expect(aoeInterrupt?.type === 'boss_charge_interrupted' && aoeInterrupt.reason).toBe(
        'min_weakness',
      );
    });

    it('interrupts min_weakness charge via uni_rubble_ward on_hit when boss on_turn_end damages ally at enemy EOT (L3733) at cap 5', () => {
      const noShieldContent = withExtraSkills([NOOP_SELF_HEAL]);
      const stateBossEotOnHit = makeF3FumeMaxWeakChargingState({
        partyMembers: [
          makeUnit({
            uid: 'ally_rubble_boss_eot',
            row: 'front',
            hp: 200,
            maxHp: 200,
            shield: 0,
            def: 1,
            spd: 20,
            skillIds: ['test_noop_self', 'uni_rubble_ward'],
          }),
        ],
        bossExtraSkillIds: ['corrode_seep'],
        content: noShieldContent,
      });
      const nextBossEot = step(
        stateBossEotOnHit,
        { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
        noShieldContent,
      );
      const eotInterrupt = nextBossEot.lastEvents.find(
        (ev) => ev.type === 'boss_charge_interrupted',
      );
      expect(eotInterrupt).toBeDefined();
      expect(eotInterrupt?.type === 'boss_charge_interrupted' && eotInterrupt.reason).toBe(
        'min_weakness',
      );
    });

    it('negative control: single-target uni_rubble_ward countering an Add does NOT falsely interrupt boss min_weakness at cap 5', () => {
      const content = withExtraSkills([STRUCTURED_LETHAL_STRIKE, SAFE_SELF_SHIELD]);
      const stateNegAddOnly = makeF3FumeMaxWeakChargingState({
        partyMembers: [
          makeUnit({
            uid: 'ally_rubble_add_only',
            row: 'front',
            hp: 200,
            maxHp: 200,
            spd: 5,
            skillIds: ['test_self_guard', 'uni_rubble_ward'],
          }),
        ],
        addSkillId: 'test_structured_lethal',
        content,
      });
      const nextNeg = step(
        stateNegAddOnly,
        { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
        content,
      );
      expect(nextNeg.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(false);
      expect(nextNeg.battle?.bossState?.charge).not.toBeNull();
    });

    it('interrupts min_weakness charge at player EOT (L3549) when active ally faints from corrode and promoted bench ally on_enter attempts weakness at cap 5', () => {
      const zeroShieldContent = withExtraSkills([
        ON_ENTER_WEAKNESS_SKILL,
        {
          id: 'test_pass_turn',
          name: '调息',
          description: '不伤敌、不凝盾。',
          element: 'earth',
          trigger: 'active',
          target: 'self',
          effect: 'apply_status',
          power: 0,
          cost: { type: 'none', amount: 0 },
        },
      ]);
      const dyingLead = setStatusStacks(
        makeUnit({
          uid: 'ally_corrode_lead',
          row: 'front',
          hp: 2,
          maxHp: 120,
          shield: 0,
          spd: 20,
          skillIds: ['test_pass_turn'],
        }),
        STATUS_CORRODE,
        2,
      );
      const stateCorrodeProm = makeF3FumeMaxWeakChargingState({
        partyMembers: [
          dyingLead,
          makeUnit({
            uid: 'ally_corrode_bench',
            row: 'back',
            hp: 150,
            maxHp: 150,
            spd: 10,
            skillIds: ['test_pass_turn', 'test_enter_weakness'],
          }),
        ],
        content: zeroShieldContent,
      });
      const nextCorrodeProm = step(
        stateCorrodeProm,
        { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
        zeroShieldContent,
      );
      const corrodePromInterrupt = nextCorrodeProm.lastEvents.find(
        (ev) => ev.type === 'boss_charge_interrupted',
      );
      expect(corrodePromInterrupt).toBeDefined();
      expect(
        corrodePromInterrupt?.type === 'boss_charge_interrupted' && corrodePromInterrupt.reason,
      ).toBe('min_weakness');
    });

    it('interrupts min_weakness charge at player EOT (L3549) when active ally on_turn_end attempts weakness at cap 5', () => {
      const content = withExtraSkills([ON_TURN_END_WEAKNESS_SKILL, SAFE_SELF_SHIELD]);
      const stateEotWeak = makeF3FumeMaxWeakChargingState({
        partyMembers: [
          makeUnit({
            uid: 'ally_eot_weak',
            row: 'front',
            hp: 200,
            maxHp: 200,
            spd: 20,
            skillIds: ['test_self_guard', 'test_eot_weakness'],
          }),
        ],
        content,
      });
      const nextEotWeak = step(
        stateEotWeak,
        { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
        content,
      );
      const eotWeakInterrupt = nextEotWeak.lastEvents.find(
        (ev) => ev.type === 'boss_charge_interrupted',
      );
      expect(eotWeakInterrupt).toBeDefined();
      expect(eotWeakInterrupt?.type === 'boss_charge_interrupted' && eotWeakInterrupt.reason).toBe(
        'min_weakness',
      );
    });

    it('interrupts min_weakness charge at bench EOT (L3616) when newly promoted active faints from corrode and promotes third ally with on_enter weakness at cap 5', () => {
      const zeroShieldContent = withExtraSkills([
        ON_ENTER_WEAKNESS_SKILL,
        {
          id: 'test_pass_turn',
          name: '调息',
          description: '不伤敌、不凝盾。',
          element: 'earth',
          trigger: 'active',
          target: 'self',
          effect: 'apply_status',
          power: 0,
          cost: { type: 'none', amount: 0 },
        },
      ]);
      const leadDying = setStatusStacks(
        makeUnit({
          uid: 'ally_chain_1',
          row: 'front',
          hp: 2,
          maxHp: 120,
          shield: 0,
          spd: 20,
          skillIds: ['test_pass_turn'],
        }),
        STATUS_CORRODE,
        2,
      );
      const secondDying = setStatusStacks(
        makeUnit({
          uid: 'ally_chain_2',
          row: 'back',
          hp: 2,
          maxHp: 120,
          shield: 0,
          spd: 10,
          skillIds: ['test_pass_turn'],
        }),
        STATUS_CORRODE,
        2,
      );
      const thirdWeak = makeUnit({
        uid: 'ally_chain_3',
        row: 'back',
        hp: 150,
        maxHp: 150,
        spd: 10,
        skillIds: ['test_pass_turn', 'test_enter_weakness'],
      });
      const stateBenchChain = makeF3FumeMaxWeakChargingState({
        partyMembers: [leadDying, secondDying, thirdWeak],
        content: zeroShieldContent,
      });
      const nextBenchChain = step(
        stateBenchChain,
        { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
        zeroShieldContent,
      );
      const benchInterrupt = nextBenchChain.lastEvents.find(
        (ev) => ev.type === 'boss_charge_interrupted',
      );
      expect(benchInterrupt).toBeDefined();
      expect(benchInterrupt?.type === 'boss_charge_interrupted' && benchInterrupt.reason).toBe(
        'min_weakness',
      );
    });

    it('negative control: boss EOT corrode shield break (L3653) does NOT falsely interrupt min_weakness even with relic_shatter_net + uni_iron_break', () => {
      const content = withExtraSkills([SAFE_SELF_SHIELD]);
      const stateCorrodeBreakNeg = makeF3FumeMaxWeakChargingState({
        partyMembers: [
          makeUnit({
            uid: 'ally_corrode_neg',
            row: 'front',
            hp: 200,
            maxHp: 200,
            spd: 20,
            skillIds: ['test_self_guard', 'uni_iron_break'],
          }),
        ],
        bossShield: 1,
        bossCorrode: 2,
        relicIds: ['relic_shatter_net'],
        content,
      });
      const nextCorrodeNeg = step(
        stateCorrodeBreakNeg,
        { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
        content,
      );
      expect(
        nextCorrodeNeg.lastEvents.some(
          (ev) => ev.type === 'shield_broken' && ev.targetUid === 'boss_fume_p2',
        ),
      ).toBe(true);
      expect(nextCorrodeNeg.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(
        false,
      );
      expect(nextCorrodeNeg.battle?.bossState?.charge).not.toBeNull();
    });

    // =========================================================================
    // R1 Auditor 7d56bed7 Negative Controls (Zero False-Positive Interrupts)
    // =========================================================================

    it('negative control N1: dead lead with uni_iron_break + promoted bench ember_quench breaking boss shield does NOT interrupt', () => {
      const content = withExtraSkills([STRUCTURED_LETHAL_STRIKE, SAFE_SELF_SHIELD]);
      const state = makeF3FumeMaxWeakChargingState({
        partyMembers: [
          makeUnit({
            uid: 'n1_dead_lead_iron',
            row: 'front',
            hp: 1,
            maxHp: 120,
            spd: 5,
            skillIds: ['test_self_guard', 'uni_iron_break'],
          }),
          makeUnit({
            uid: 'n1_bench_quench',
            row: 'back',
            hp: 150,
            maxHp: 150,
            atk: 20,
            spd: 5,
            skillIds: ['test_self_guard', 'ember_quench'],
          }),
        ],
        addSkillId: 'test_structured_lethal',
        bossShield: 5,
        content,
      });
      const next = step(state, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);
      expect(
        next.lastEvents.some((ev) => ev.type === 'shield_broken' && ev.targetUid === 'boss_fume_p2'),
      ).toBe(true);
      expect(next.lastEvents.some((ev) => ev.type === 'active_switched')).toBe(true);
      expect(next.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(false);
      expect(next.battle?.bossState?.charge).not.toBeNull();
    });

    it('negative control N2: player active skill breaks boss shield -> counter KOs active -> promotes bench with uni_iron_break does NOT interrupt', () => {
      const content = withExtraSkills([
        SAFE_SELF_SHIELD,
        {
          id: 'test_neutral_break_hit',
          name: '平击破盾',
          description: '无虚弱、非克制的破盾直击。',
          element: 'earth',
          trigger: 'active',
          target: 'enemy_active',
          effect: 'damage',
          power: 25,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'damage', power: 25 }],
        },
        {
          id: 'test_boss_lethal_counter',
          name: '灼返',
          description: '受击反伤主战。',
          element: 'fire',
          trigger: 'on_hit',
          target: 'enemy_active',
          effect: 'damage',
          power: 50,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'damage', power: 50, pierceShield: true }],
        },
      ]);
      const state = makeF3FumeMaxWeakChargingState({
        partyMembers: [
          makeUnit({
            uid: 'n2_active_no_iron',
            element: 'earth',
            row: 'front',
            hp: 1,
            maxHp: 120,
            atk: 25,
            spd: 25,
            skillIds: ['test_neutral_break_hit'],
          }),
          makeUnit({
            uid: 'n2_bench_iron',
            element: 'earth',
            row: 'back',
            hp: 150,
            maxHp: 150,
            spd: 5,
            skillIds: ['test_self_guard', 'uni_iron_break'],
          }),
        ],
        bossShield: 5,
        bossExtraSkillIds: ['corrode_rend', 'test_boss_lethal_counter'],
        content,
      });
      const next = step(state, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);
      expect(
        next.lastEvents.some((ev) => ev.type === 'shield_broken' && ev.targetUid === 'boss_fume_p2'),
      ).toBe(true);
      expect(
        next.lastEvents.some((ev) => ev.type === 'unit_fainted' && ev.uid === 'n2_active_no_iron'),
      ).toBe(true);
      expect(next.lastEvents.some((ev) => ev.type === 'active_switched')).toBe(true);
      expect(next.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(false);
      expect(next.battle?.bossState?.charge).not.toBeNull();
    });

    it('negative control N3: enemy AoE damages Active A (whose on_hit breaks boss shield) + Bystander Bench B (uni_iron_break) does NOT interrupt', () => {
      const content = withExtraSkills([
        STRUCTURED_AOE_STRIKE,
        SAFE_SELF_SHIELD,
        {
          id: 'test_on_hit_aoe_strip',
          name: '受击卸甲',
          description: '受击时剥离敌全阵护盾。',
          element: 'earth',
          trigger: 'on_hit',
          target: 'enemy_all',
          effect: 'strip_shield',
          power: 20,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'strip_shield', power: 20 }],
        },
      ]);
      const state = makeF3FumeMaxWeakChargingState({
        partyMembers: [
          makeUnit({
            uid: 'n3_active_stripper',
            row: 'front',
            hp: 200,
            maxHp: 200,
            spd: 5,
            skillIds: ['test_self_guard', 'test_on_hit_aoe_strip'],
          }),
          makeUnit({
            uid: 'n3_bystander_iron',
            row: 'back',
            hp: 200,
            maxHp: 200,
            spd: 5,
            skillIds: ['test_self_guard', 'uni_iron_break'],
          }),
        ],
        addSkillId: 'test_structured_aoe',
        bossShield: 5,
        content,
      });
      const next = step(state, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);
      expect(
        next.lastEvents.some((ev) => ev.type === 'shield_broken' && ev.targetUid === 'boss_fume_p2'),
      ).toBe(true);
      expect(
        next.lastEvents.some(
          (ev) => ev.type === 'attack_resolved' && ev.targetUid === 'n3_bystander_iron' && ev.damage > 0,
        ),
      ).toBe(true);
      expect(next.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(false);
      expect(next.battle?.bossState?.charge).not.toBeNull();
    });

    it('negative control N4: enemy EOT Boss echo_discharge hits Ally (uni_rubble_ward) + Add corrode_seep hits Ally does NOT interrupt boss', () => {
      const content = withExtraSkills([SAFE_SELF_SHIELD, NOOP_SELF_HEAL]);
      const state = makeF3FumeMaxWeakChargingState({
        partyMembers: [
          makeUnit({
            uid: 'n4_ally_rubble',
            row: 'front',
            hp: 200,
            maxHp: 200,
            shield: 0,
            def: 1,
            spd: 20,
            skillIds: ['test_noop_self', 'uni_rubble_ward'],
          }),
        ],
        addSkillId: 'test_self_guard',
        addExtraSkillIds: ['corrode_seep'],
        bossExtraSkillIds: ['corrode_rend'],
        bossPendingEcho: 12,
        content,
      });
      const next = step(state, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);
      expect(
        next.lastEvents.some(
          (ev) =>
            ev.type === 'attack_resolved' &&
            ev.actorUid === 'boss_fume_p2' &&
            ev.skillId === 'echo_discharge' &&
            ev.damage > 0,
        ),
      ).toBe(true);
      expect(
        next.lastEvents.some(
          (ev) =>
            ev.type === 'attack_resolved' &&
            ev.actorUid === 'enemy_add_fast' &&
            ev.skillId === 'corrode_seep' &&
            ev.damage > 0,
        ),
      ).toBe(true);
      expect(
        next.lastEvents.some(
          (ev) => ev.type === 'weakness_applied' && ev.targetUid === 'enemy_add_fast',
        ),
      ).toBe(true);
      expect(next.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(false);
      expect(next.battle?.bossState?.charge).not.toBeNull();
    });

    it('negative control N5: Add AoE hits Ally 1 (uni_rubble_ward) then Ally 2 (on_hit damage KOs Add) does NOT interrupt boss', () => {
      const content = withExtraSkills([
        STRUCTURED_AOE_STRIKE,
        SAFE_SELF_SHIELD,
        {
          id: 'test_on_hit_kill_add',
          name: '受击反斩',
          description: '受击时反击击倒施袭者。',
          element: 'earth',
          trigger: 'on_hit',
          target: 'enemy_active',
          effect: 'damage',
          power: 200,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'damage', power: 200, pierceShield: true }],
        },
      ]);
      // Use f3_kiln (interruptKinds: counter_element, min_weakness, charge_lock — NO clear_adds)
      // so Add KO isolates min_weakness false-positive check cleanly.
      const state = makeF3FumeMaxWeakChargingState({
        archetypeId: 'f3_kiln',
        partyMembers: [
          makeUnit({
            uid: 'n5_ally1_rubble',
            element: 'earth',
            row: 'front',
            hp: 200,
            maxHp: 200,
            spd: 5,
            skillIds: ['test_self_guard', 'uni_rubble_ward'],
          }),
          makeUnit({
            uid: 'n5_ally2_killer',
            element: 'earth',
            row: 'back',
            hp: 200,
            maxHp: 200,
            atk: 40,
            spd: 5,
            skillIds: ['test_self_guard', 'test_on_hit_kill_add'],
          }),
        ],
        addSkillId: 'test_structured_aoe',
        addHp: 10,
        content,
      });
      const next = step(state, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);
      expect(
        next.lastEvents.some(
          (ev) => ev.type === 'weakness_applied' && ev.targetUid === 'enemy_add_fast',
        ),
      ).toBe(true);
      expect(
        next.lastEvents.some((ev) => ev.type === 'unit_fainted' && ev.uid === 'enemy_add_fast'),
      ).toBe(true);
      expect(next.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(false);
      expect(next.battle?.bossState?.charge).not.toBeNull();
    });

    it('negative control N6: ally owning [ember_flare, uni_rubble_ward] consumes onHitTriggeredUids on ember_flare and does NOT interrupt boss', () => {
      const content = withExtraSkills([NOOP_SELF_HEAL]);
      const state = makeF3FumeMaxWeakChargingState({
        partyMembers: [
          makeUnit({
            uid: 'n6_ally_dual_onhit',
            row: 'front',
            hp: 200,
            maxHp: 200,
            shield: 0,
            def: 1,
            spd: 20,
            skillIds: ['test_noop_self', 'ember_flare', 'uni_rubble_ward'],
          }),
        ],
        bossExtraSkillIds: ['corrode_seep'],
        content,
      });
      const next = step(state, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);
      expect(
        next.lastEvents.some(
          (ev) =>
            ev.type === 'status_applied' &&
            ev.targetUid === 'n6_ally_dual_onhit' &&
            ev.statusId === 'ember',
        ),
      ).toBe(true);
      expect(next.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(false);
      expect(next.battle?.bossState?.charge).not.toBeNull();
    });

    it('negative control N7: unaffordable charge-cost passive weakness (charge=0) does NOT interrupt boss', () => {
      const content = withExtraSkills([
        SAFE_SELF_SHIELD,
        {
          id: 'test_costly_eot_weakness',
          name: '耗能末弱',
          description: '耗 3 点充能：回合末对敌全体施加 1 层虚弱。',
          element: 'wood',
          trigger: 'on_turn_end',
          target: 'enemy_all',
          effect: 'apply_status',
          power: 0,
          cost: { type: 'charge', amount: 3 },
          effects: [{ kind: 'apply_status', statusId: STATUS_WEAKNESS, stacks: 1, target: 'enemy_all' }],
        },
      ]);
      const state = makeF3FumeMaxWeakChargingState({
        partyMembers: [
          makeUnit({
            uid: 'n7_ally_low_charge',
            row: 'front',
            hp: 200,
            maxHp: 200,
            charge: 0,
            spd: 20,
            skillIds: ['test_self_guard', 'test_costly_eot_weakness'],
          }),
        ],
        content,
      });
      const next = step(state, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);
      expect(next.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(false);
      expect(next.battle?.bossState?.charge).not.toBeNull();
    });
  });

  describe('Save Validator Lockstep (storage.ts hasCappedMinWeaknessEvidenceForSave)', () => {
    const CUSTOM_ON_ENTER_WEAK: SkillDef = {
      id: 'test_save_enter_weak',
      name: '入阵压弱',
      description: '入阵时对敌全体施加 1 层虚弱。',
      element: 'wood',
      trigger: 'on_enter',
      target: 'enemy_all',
      effect: 'apply_status',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'apply_status', statusId: STATUS_WEAKNESS, stacks: 1, target: 'enemy_all' }],
    };

    const CUSTOM_ON_TURN_END_WEAK: SkillDef = {
      id: 'test_save_eot_weak',
      name: '末息施弱',
      description: '回合末对敌全体施加 1 层虚弱。',
      element: 'wood',
      trigger: 'on_turn_end',
      target: 'enemy_all',
      effect: 'apply_status',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'apply_status', statusId: STATUS_WEAKNESS, stacks: 1, target: 'enemy_all' }],
    };

    it('accepts live stock CONTENT_PACK save after ember_quench forced replacement + break-weakness relic cap-5 interrupt, and rejects dead-lead uni_iron_break forge', () => {
      const cap = buildGenuineCappedF3Fume(['seal_stele', 'ember_forge', 'corrode_moss'], {
        wantBreakWeakRelic: true,
        activeIdxAtCap: 0,
      });
      // seal_stele has natural spd=8 (slower than F3 escort); stage legal in-battle hp=1, shield=0 and boss shield=5
      const staged: RunState = withConsistentBattleMeta({
        ...cap,
        party: {
          ...cap.party,
          members: cap.party.members.map((m, idx) =>
            idx === 0 ? { ...m, hp: 1, shield: 0 } : m,
          ),
        },
        battle: {
          ...cap.battle!,
          enemies: cap.battle!.enemies.map((e, idx) =>
            idx === 0 ? { ...e, shield: 5, hp: e.maxHp } : { ...e, hp: e.maxHp },
          ),
        },
      });
      const bulwarkIdx = staged.party.members[0]!.skillIds.indexOf('seal_bulwark');
      expect(bulwarkIdx).toBeGreaterThanOrEqual(0);
      const next = step(staged, { type: 'use_skill', skillIndex: bulwarkIdx, targetIndex: 0 }, CONTENT_PACK);
      const bossUid = next.battle!.bossState!.bossUid;
      expect(next.lastEvents.some((ev) => ev.type === 'active_switched')).toBe(true);
      expect(
        next.lastEvents.some((ev) => ev.type === 'shield_broken' && ev.targetUid === bossUid),
      ).toBe(true);
      expect(
        next.lastEvents.some(
          (ev) => ev.type === 'boss_charge_interrupted' && ev.reason === 'min_weakness',
        ),
      ).toBe(true);
      expect(
        next.lastEvents.some((ev) => ev.type === 'weakness_applied' && ev.targetUid === bossUid),
      ).toBe(false);
      assertSaveRoundTripOk(next, 'stock ember_quench forced replacement + break-weakness relic');

      // Anti-tamper: strip all relics AND give uni_iron_break only to the dead lead -> MUST be rejected!
      const forgedDeadLeadIron: RunState = withConsistentBattleMeta({
        ...next,
        relics: [],
        party: {
          ...next.party,
          members: next.party.members.map((m, idx) =>
            idx === 0 ? { ...m, skillIds: ['corrode_rend', 'uni_iron_break'] } : m,
          ),
        },
      });
      assertTamperedSaveRejected(
        forgedDeadLeadIron,
        'forged ember_quench without relic/breaker uni_iron_break (dead lead only)',
      );
    });

    it('accepts live save after ember_quench forced replacement + uni_iron_break on promoted unit at cap 5', () => {
      const customContent = withSpeciesSkillOverrides([], {
        ember_forge: ['ember_kindle', 'ember_quench', 'uni_iron_break'],
      });
      const cap = buildGenuineCappedF3Fume(['seal_stele', 'ember_forge', 'corrode_moss'], {
        activeIdxAtCap: 0,
        content: customContent,
      });
      const staged: RunState = withConsistentBattleMeta(
        {
          ...cap,
          party: {
            ...cap.party,
            members: cap.party.members.map((m, idx) =>
              idx === 0 ? { ...m, hp: 1, shield: 0 } : m,
            ),
          },
          battle: {
            ...cap.battle!,
            enemies: cap.battle!.enemies.map((e, idx) =>
              idx === 0 ? { ...e, shield: 5, hp: e.maxHp } : { ...e, hp: e.maxHp },
            ),
          },
        },
        customContent,
      );
      const bulwarkIdx = staged.party.members[0]!.skillIds.indexOf('seal_bulwark');
      const next = step(staged, { type: 'use_skill', skillIndex: bulwarkIdx, targetIndex: 0 }, customContent);
      const bossUid = next.battle!.bossState!.bossUid;
      expect(
        next.lastEvents.some(
          (ev) => ev.type === 'boss_charge_interrupted' && ev.reason === 'min_weakness',
        ),
      ).toBe(true);
      expect(
        next.lastEvents.some((ev) => ev.type === 'weakness_applied' && ev.targetUid === bossUid),
      ).toBe(false);
      assertSaveRoundTripOk(
        next,
        'forced replacement ember_quench + uni_iron_break at cap 5',
        customContent,
      );
    });

    it('accepts live stock CONTENT_PACK save after uni_rubble_ward on_hit via Boss corrode_seep at enemy EOT and via Boss active attack, while rejecting forged echo_discharge/add-only hits', () => {
      // 1. Stock CONTENT_PACK: bench corrode_salt (uni_rubble_ward, shield=0) gets hit by Boss corrode_seep (AoE on_turn_end) at enemy EOT!
      const cap = buildGenuineCappedF3Fume(['seal_stele', 'corrode_salt', 'corrode_moss'], {
        activeIdxAtCap: 0,
        shieldBenchDuringSetup: true,
        minRemainingTurns: 2,
      });
      const staged: RunState = withConsistentBattleMeta({
        ...cap,
        party: {
          ...cap.party,
          members: cap.party.members.map((m, idx) =>
            idx === 1 ? { ...m, shield: 0, hp: m.maxHp } : { ...m, shield: 0 },
          ),
        },
        battle: {
          ...cap.battle!,
          enemies: cap.battle!.enemies.map((e) => ({ ...e, hp: e.maxHp })),
        },
      });
      const bulwarkIdx = staged.party.members[0]!.skillIds.indexOf('seal_bulwark');
      const next = step(staged, { type: 'use_skill', skillIndex: bulwarkIdx, targetIndex: 0 }, CONTENT_PACK);
      const bossUid = next.battle!.bossState!.bossUid;
      const saltUid = next.party.members[1]!.uid;
      expect(
        next.lastEvents.some(
          (ev) =>
            ev.type === 'attack_resolved' &&
            ev.actorUid === bossUid &&
            ev.targetUid === saltUid &&
            ev.skillId === 'corrode_seep' &&
            ev.damage > 0,
        ),
      ).toBe(true);
      expect(
        next.lastEvents.some(
          (ev) => ev.type === 'boss_charge_interrupted' && ev.reason === 'min_weakness',
        ),
      ).toBe(true);
      expect(
        next.lastEvents.some((ev) => ev.type === 'weakness_applied' && ev.targetUid === bossUid),
      ).toBe(false);
      assertSaveRoundTripOk(next, 'stock uni_rubble_ward on_hit via Boss corrode_seep at EOT');

      // 2. [Audit d24a4874 #1 P1] Anti-tamper: Add hits corrode_salt BEFORE Boss corrode_seep ->
      //    uni_rubble_ward already consumed onHitTriggeredUids against Add, so Boss corrode_seep cannot re-trigger -> MUST reject!
      const addUid = next.battle!.enemies[1]!.uid;
      const bossSeepIdx = next.lastEvents.findIndex(
        (ev) =>
          ev.type === 'attack_resolved' &&
          ev.actorUid === bossUid &&
          ev.targetUid === saltUid &&
          ev.skillId === 'corrode_seep',
      );
      expect(bossSeepIdx).toBeGreaterThanOrEqual(0);
      const forgedSpentOnHitSave: RunState = {
        ...next,
        lastEvents: [
          ...next.lastEvents.slice(0, bossSeepIdx),
          {
            type: 'attack_resolved',
            actorUid: addUid,
            targetUid: saltUid,
            skillId: 'corrode_spore',
            damage: 4,
            relation: 'neutral',
            isCrit: false,
            blockedByShield: 0,
          } satisfies SimEvent,
          ...next.lastEvents.slice(bossSeepIdx),
        ],
      };
      assertTamperedSaveRejected(
        forgedSpentOnHitSave,
        'forged Boss corrode_seep after Add already spent corrode_salt onHitTriggeredUids must be rejected',
      );

      // 3. [Audit d24a4874 #1 P1] Anti-tamper: rewrite boss corrode_seep to Boss ultimate fume_blight ->
      //    resolveBossUltimateExecution clears charge=null BEFORE player on_hit -> MUST reject!
      const forgedBossUltHitSave: RunState = {
        ...next,
        lastEvents: next.lastEvents.map((ev) =>
          ev.type === 'attack_resolved' && ev.actorUid === bossUid && ev.skillId === 'corrode_seep'
            ? { ...ev, skillId: 'fume_blight' }
            : ev,
        ),
      };
      assertTamperedSaveRejected(
        forgedBossUltHitSave,
        'forged Boss ultimate fume_blight + uni_rubble_ward must be rejected',
      );

      // 4. Anti-tamper: rewrite boss corrode_seep to echo_discharge -> MUST be rejected!
      const forgedEchoSave: RunState = {
        ...next,
        lastEvents: next.lastEvents.map((ev) =>
          ev.type === 'attack_resolved' && ev.actorUid === bossUid && ev.skillId === 'corrode_seep'
            ? { ...ev, skillId: 'echo_discharge' }
            : ev,
        ),
      };
      assertTamperedSaveRejected(
        forgedEchoSave,
        'forged Boss echo_discharge + uni_rubble_ward must be rejected',
      );

      // 5. Anti-tamper: rewrite boss corrode_seep actorUid to Add UID -> single-target uni_rubble_ward CANNOT reach Boss -> MUST be rejected!
      const forgedAddHitSave: RunState = {
        ...next,
        lastEvents: next.lastEvents.map((ev) =>
          ev.type === 'attack_resolved' && ev.actorUid === bossUid && ev.skillId === 'corrode_seep'
            ? { ...ev, actorUid: addUid }
            : ev,
        ),
      };
      assertTamperedSaveRejected(
        forgedAddHitSave,
        'forged Add-only hit + single-target uni_rubble_ward must be rejected',
      );
    });

    it('accepts live save after forced replacement on_enter weakness passive at cap 5', () => {
      const customContent = withSpeciesSkillOverrides([CUSTOM_ON_ENTER_WEAK], {
        ember_forge: ['ember_kindle', 'test_save_enter_weak'],
      });
      const cap = buildGenuineCappedF3Fume(['seal_stele', 'ember_forge', 'corrode_moss'], {
        activeIdxAtCap: 0,
        content: customContent,
      });
      const staged: RunState = withConsistentBattleMeta(
        {
          ...cap,
          party: {
            ...cap.party,
            members: cap.party.members.map((m, idx) =>
              idx === 0 ? { ...m, hp: 1, shield: 0 } : m,
            ),
          },
          battle: {
            ...cap.battle!,
            enemies: cap.battle!.enemies.map((e) => ({ ...e, hp: e.maxHp })),
          },
        },
        customContent,
      );
      const bulwarkIdx = staged.party.members[0]!.skillIds.indexOf('seal_bulwark');
      const next = step(staged, { type: 'use_skill', skillIndex: bulwarkIdx, targetIndex: 0 }, customContent);
      const bossUid = next.battle!.bossState!.bossUid;
      expect(next.lastEvents.some((ev) => ev.type === 'active_switched')).toBe(true);
      expect(
        next.lastEvents.some(
          (ev) => ev.type === 'boss_charge_interrupted' && ev.reason === 'min_weakness',
        ),
      ).toBe(true);
      expect(
        next.lastEvents.some((ev) => ev.type === 'weakness_applied' && ev.targetUid === bossUid),
      ).toBe(false);
      assertSaveRoundTripOk(
        next,
        'forced replacement on_enter weakness passive at cap 5',
        customContent,
      );
    });

    it('accepts live save after active on_turn_end weakness passive at cap 5, and rejects untouched bench on_turn_end weakness forge', () => {
      const customContent = withSpeciesSkillOverrides([CUSTOM_ON_TURN_END_WEAK], {
        seal_stele: ['seal_etch', 'seal_bulwark', 'test_save_eot_weak'],
      });
      // Keep corrode_moss (idx 1) active while building cap-5 charging state so seal_stele's on_turn_end does not prematurely interrupt
      const cap = buildGenuineCappedF3Fume(['seal_stele', 'corrode_moss', 'corrode_bronze'], {
        activeIdxAtCap: 1,
        content: customContent,
        minRemainingTurns: 2,
        avoidMemberIdx: 0,
      });
      const staged: RunState = withConsistentBattleMeta(
        {
          ...cap,
          battle: {
            ...cap.battle!,
            enemies: cap.battle!.enemies.map((e) => ({ ...e, hp: e.maxHp })),
          },
        },
        customContent,
      );
      // Switch into seal_stele (idx 0) so seal_stele is active at Player EOT and fires test_save_eot_weak!
      const next = step(staged, { type: 'switch_active', memberIndex: 0 }, customContent);
      const bossUid = next.battle!.bossState!.bossUid;
      expect(
        next.lastEvents.some(
          (ev) => ev.type === 'boss_charge_interrupted' && ev.reason === 'min_weakness',
        ),
      ).toBe(true);
      expect(
        next.lastEvents.some((ev) => ev.type === 'weakness_applied' && ev.targetUid === bossUid),
      ).toBe(false);
      assertSaveRoundTripOk(next, 'active on_turn_end weakness passive at cap 5', customContent);

      // Anti-tamper: forge same cap-5 interrupt when only an untouched bench member owns on_turn_end weakness -> MUST be rejected!
      const benchOnlyContent = withSpeciesSkillOverrides([CUSTOM_ON_TURN_END_WEAK], {
        corrode_bronze: ['corrode_verdigris', 'test_save_eot_weak'],
      });
      const benchCap = buildGenuineCappedF3Fume(['ember_brazier', 'corrode_moss', 'corrode_bronze'], {
        activeIdxAtCap: 0,
        content: benchOnlyContent,
      });
      const benchBoss = benchCap.battle!.enemies[0]!;
      const forgedBenchEot: RunState = withConsistentBattleMeta(
        {
          ...benchCap,
          stats: { ...benchCap.stats, damageDealt: Math.max(benchCap.stats.damageDealt, 20) },
          battle: {
            ...benchCap.battle!,
            enemies: benchCap.battle!.enemies.map((e, idx) =>
              idx === 0 ? { ...e, hp: Math.max(1, e.hp - 4) } : e,
            ),
            bossState: { ...benchCap.battle!.bossState!, charge: null, turnsSinceCharge: 1 },
          },
          lastEvents: [
            {
              type: 'boss_charge_interrupted',
              bossUid: benchBoss.uid,
              ultimateId: 'fume_blight',
              reason: 'min_weakness',
              selfDamage: 4,
              weaknessApplied: 0,
              vulnerableApplied: 0,
              phase: benchCap.battle!.bossState!.phase,
            } satisfies SimEvent,
          ],
        },
        benchOnlyContent,
      );
      assertTamperedSaveRejected(
        forgedBenchEot,
        'forged untouched bench on_turn_end weakness passive must be rejected',
        benchOnlyContent,
      );
    });

    it('Audit cbb999eb #1 [P1]: accepts live Turn-2 save after pacting a Turn-1-spawned boss summon, and rejects forged un-pacted dead Turn-2 summon', () => {
      const customEnterBurst: SkillDef = {
        id: 'test_save_enter_p2_burst',
        name: '入阵焚潮',
        description: '入场直击首领，令其即刻入二阶唤出增援。',
        element: 'water',
        trigger: 'on_enter',
        target: 'enemy_active',
        effect: 'damage',
        power: 350,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'damage', power: 350, pierceShield: true }],
      };
      const customContent = withSpeciesSkillOverrides([customEnterBurst], {
        seal_stele: ['seal_etch', 'seal_bulwark', 'test_save_enter_p2_burst'],
      });
      let pactedTurn2State: RunState | null = null;
      let summonUid = '';
      let realSummonEv: SimEvent | undefined;
      for (let seed = 1; seed <= 60; seed += 1) {
        let cur = createRun(seed, {
          starterParty: [{ speciesId: 'seal_stele' }, { speciesId: 'corrode_moss' }],
          content: customContent,
          maxFloors: 5,
        });
        for (let f = 1; f < 3; f += 1) {
          cur = step(
            {
              ...cur,
              dungeon: {
                ...cur.dungeon,
                playerPos: cur.dungeon.stairsPos,
                stairsUnlocked: true,
                encounters: cur.dungeon.encounters.map((e) =>
                  e.tier === 'boss' ? { ...e, resolved: true } : e,
                ),
              },
            },
            { type: 'interact' },
            customContent,
          );
        }
        const rawBoss = cur.dungeon.encounters.find((e) => e.tier === 'boss' && !e.resolved);
        if (rawBoss === undefined) continue;
        const bossNode: EncounterNode = { ...rawBoss, speciesId: 'corrode_fume' };
        let entered: RunState | null = null;
        for (const d of DIRS) {
          const px = bossNode.pos.x - d.dx;
          const py = bossNode.pos.y - d.dy;
          if (
            px < 0 ||
            py < 0 ||
            px >= cur.dungeon.width ||
            py >= cur.dungeon.height ||
            cur.dungeon.tiles[py * cur.dungeon.width + px] === 'wall'
          ) {
            continue;
          }
          const next = step(
            {
              ...cur,
              dungeon: {
                ...cur.dungeon,
                playerPos: { x: px, y: py },
                encounters: cur.dungeon.encounters.map((e) =>
                  e.id === bossNode.id ? bossNode : { ...e, resolved: true },
                ),
                shrines: cur.dungeon.shrines.map((s) => ({ ...s, claimed: true })),
              },
            },
            { type: 'move', dir: d.dir },
            customContent,
          );
          if (next.phase === 'battle' && next.battle !== null) {
            entered = next;
            break;
          }
        }
        if (entered?.battle == null || entered.battle.turn !== 1) continue;
        const summonIdx = entered.battle.enemies.findIndex(
          (e) => e.uid.startsWith('enemy_summon_') && e.hp > 0,
        );
        if (summonIdx < 0) continue;
        const afterPact = step(
          entered,
          { type: 'attempt_pact', targetIndex: summonIdx },
          customContent,
        );
        if (
          afterPact.phase === 'battle' &&
          afterPact.battle !== null &&
          afterPact.battle.turn === 2 &&
          afterPact.battle.enemies[summonIdx]?.hp === 0 &&
          afterPact.battle.enemies[summonIdx]?.shield === 0 &&
          afterPact.lastEvents.some((ev) => ev.type === 'pact_resolved' && ev.succeeded === true) &&
          !afterPact.lastEvents.some(
            (ev) =>
              ev.type === 'unit_fainted' &&
              ev.side === 'enemy' &&
              ev.uid === entered.battle!.enemies[summonIdx]!.uid,
          )
        ) {
          pactedTurn2State = afterPact;
          summonUid = entered.battle.enemies[summonIdx]!.uid;
          realSummonEv = entered.lastEvents.find(
            (ev) => ev.type === 'boss_summoned' && ev.summonedUid === summonUid,
          );
          break;
        }
      }
      expect(pactedTurn2State, 'must reproduce live Turn-1 summon -> Turn-2 pacted save').not.toBeNull();
      assertSaveRoundTripOk(
        pactedTurn2State!,
        'live Turn-2 save after pacting Turn-1-spawned boss summon',
        customContent,
      );

      // Anti-tamper 1: strip pact events while leaving Turn-2 summon dead (hp=0, no unit_fainted) -> MUST reject!
      const forgedUnpactedDeadSummon: RunState = {
        ...pactedTurn2State!,
        lastEvents: pactedTurn2State!.lastEvents.filter(
          (ev) => ev.type !== 'pact_attempted' && ev.type !== 'pact_resolved',
        ),
      };
      assertTamperedSaveRejected(
        forgedUnpactedDeadSummon,
        'forged Turn-2 dead boss summon without pact or unit_fainted must be rejected',
        customContent,
      );

      // Anti-tamper 2: keep pact_attempted/pact_resolved on summon, but forge nonzero shield on pacted dead summon -> MUST reject!
      const forgedShieldedDeadSummon: RunState = {
        ...pactedTurn2State!,
        battle: {
          ...pactedTurn2State!.battle!,
          enemies: pactedTurn2State!.battle!.enemies.map((e) =>
            e.uid === summonUid ? { ...e, shield: 5 } : e,
          ),
        },
      };
      assertTamperedSaveRejected(
        forgedShieldedDeadSummon,
        'forged Turn-2 pacted boss summon with shield > 0 must be rejected',
        customContent,
      );

      // Anti-tamper 3 [Audit d24a4874 #5 P2]: same-turn boss_summoned (exact real scaleRatioBp) + pact on identical summonUid -> MUST reject!
      expect(realSummonEv, 'must capture exact real boss_summoned event from Turn-1 entry').toBeDefined();
      const forgedSameTurnSummonAndPact: RunState = {
        ...pactedTurn2State!,
        lastEvents: [realSummonEv!, ...pactedTurn2State!.lastEvents],
      };
      assertTamperedSaveRejected(
        forgedSameTurnSummonAndPact,
        'forged same-turn boss_summoned + pact on identical summonUid must be rejected',
        customContent,
      );
    });

    it('Audit d24a4874 #2 [P1]: rejects forged cap-5 min_weakness interrupt inserted before voluntary active_switched away from on_turn_end weakness member', () => {
      const customContent = withSpeciesSkillOverrides([CUSTOM_ON_TURN_END_WEAK], {
        seal_stele: ['seal_etch', 'seal_bulwark', 'test_save_eot_weak'],
      });
      const cap = buildGenuineCappedF3Fume(['seal_stele', 'corrode_moss', 'corrode_bronze'], {
        activeIdxAtCap: 1,
        content: customContent,
        minRemainingTurns: 2,
        avoidMemberIdx: 0,
      });
      // Build a real voluntary switch-out turn where seal_stele (idx 0, owning on_turn_end weakness) voluntarily switches to corrode_moss (idx 1)
      // after faster enemy hits seal_stele: live sim runs Player EOT on corrode_moss (NOT seal_stele) so boss is NOT interrupted.
      const bossUid = cap.battle!.bossState!.bossUid;
      const addUid = cap.battle!.enemies[1]!.uid;
      const steleUid = cap.party.members[0]!.uid;
      const forgedPreVoluntarySwitch: RunState = withConsistentBattleMeta(
        {
          ...cap,
          party: { ...cap.party, activeIndex: 1 },
          stats: { ...cap.stats, damageDealt: Math.max(cap.stats.damageDealt, 20) },
          battle: {
            ...cap.battle!,
            enemies: cap.battle!.enemies.map((e, idx) =>
              idx === 0 ? { ...e, hp: Math.max(1, e.hp - 4) } : e,
            ),
            bossState: { ...cap.battle!.bossState!, charge: null, turnsSinceCharge: 1 },
          },
          lastEvents: [
            {
              type: 'attack_resolved',
              actorUid: addUid,
              targetUid: steleUid,
              skillId: 'corrode_spore',
              damage: 5,
              relation: 'neutral',
              isCrit: false,
              blockedByShield: 0,
            } satisfies SimEvent,
            {
              type: 'boss_charge_interrupted',
              bossUid,
              ultimateId: 'fume_blight',
              reason: 'min_weakness',
              selfDamage: 4,
              weaknessApplied: 0,
              vulnerableApplied: 0,
              phase: cap.battle!.bossState!.phase,
            } satisfies SimEvent,
            {
              type: 'active_switched',
              fromIndex: 0,
              toIndex: 1,
            } satisfies SimEvent,
          ],
        },
        customContent,
      );
      assertTamperedSaveRejected(
        forgedPreVoluntarySwitch,
        'forged min_weakness interrupt before voluntary switch out of on_turn_end weakness member must be rejected',
        customContent,
      );
    });

    it('Audit d24a4874 #3 [P1]: accepts live save after pure strip_shield on_hit passive breaks boss shield with break-weakness relic at cap 5', () => {
      const customOnHitStrip: SkillDef = {
        id: 'test_save_on_hit_aoe_strip',
        name: '碎盾反震',
        description: '受击扣血后剥除敌全体 20 点护盾。',
        element: 'earth',
        trigger: 'on_hit',
        target: 'enemy_all',
        effect: 'strip_shield',
        power: 20,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'strip_shield', power: 20 }],
      };
      const customContent = withSpeciesSkillOverrides([customOnHitStrip], {
        corrode_salt: ['corrode_brine', 'test_save_on_hit_aoe_strip'],
      });
      const cap = buildGenuineCappedF3Fume(['seal_stele', 'corrode_salt', 'corrode_moss'], {
        wantBreakWeakRelic: true,
        activeIdxAtCap: 0,
        content: customContent,
        shieldBenchDuringSetup: true,
        minRemainingTurns: 2,
      });
      const staged: RunState = withConsistentBattleMeta(
        {
          ...cap,
          party: {
            ...cap.party,
            members: cap.party.members.map((m, idx) =>
              idx === 1 ? { ...m, shield: 0, hp: m.maxHp } : { ...m, shield: 0 },
            ),
          },
          battle: {
            ...cap.battle!,
            enemies: cap.battle!.enemies.map((e, idx) =>
              idx === 0 ? { ...e, shield: 5, hp: e.maxHp } : { ...e, hp: e.maxHp },
            ),
          },
        },
        customContent,
      );
      const bulwarkIdx = staged.party.members[0]!.skillIds.indexOf('seal_bulwark');
      const next = step(staged, { type: 'use_skill', skillIndex: bulwarkIdx, targetIndex: 0 }, customContent);
      const bossUid = next.battle!.bossState!.bossUid;
      expect(
        next.lastEvents.some((ev) => ev.type === 'shield_broken' && ev.targetUid === bossUid),
      ).toBe(true);
      expect(
        next.lastEvents.some(
          (ev) => ev.type === 'boss_charge_interrupted' && ev.reason === 'min_weakness',
        ),
      ).toBe(true);
      expect(
        next.lastEvents.some((ev) => ev.type === 'weakness_applied' && ev.targetUid === bossUid),
      ).toBe(false);
      assertSaveRoundTripOk(
        next,
        'live pure strip_shield on_hit passive + break-weakness relic cap-5 interrupt',
        customContent,
      );
    });

    it('Audit d24a4874 #4 [P2]: unscoped on_hit apply_weakness relic records weaknessAttemptedUids at cap 5 and round-trips cleanly through storage.ts', () => {
      // Obtain a 100% genuine F1-shrine-claimed relic ID, then replace ONLY that relic's effects
      // in customContent with an unscoped on_hit apply_weakness op (no triggerStatusId, no on_break).
      const probe = buildGenuineCappedF3Fume(['seal_stele', 'corrode_moss', 'corrode_bronze'], {
        wantBreakWeakRelic: true,
        activeIdxAtCap: 0,
      });
      const claimedRelicId = probe.relics.find((r) => r.active)?.id;
      expect(claimedRelicId).toBeDefined();
      const customContent: ContentPack = {
        ...CONTENT_PACK,
        relics: CONTENT_PACK.relics.map((r) =>
          r.id === claimedRelicId
            ? {
                ...r,
                synergyTags: ['corrode'],
                effects: [
                  {
                    hook: 'on_hit' as const,
                    op: { op: 'apply_weakness' as const, target: 'enemy' as const, stacks: 1 },
                  },
                ],
              }
            : r,
        ),
      };
      const staged: RunState = withConsistentBattleMeta(
        {
          ...probe,
          battle: {
            ...probe.battle!,
            enemies: probe.battle!.enemies.map((e, idx) =>
              idx === 0 ? { ...e, shield: 50, hp: e.maxHp } : { ...e, hp: e.maxHp },
            ),
          },
        },
        customContent,
      );
      // seal_etch is pure damage (zero innate weakness), boss has 50 shield (no shield break) -> ONLY unscoped on_hit relic attempts weakness!
      const etchIdx = staged.party.members[0]!.skillIds.indexOf('seal_etch');
      expect(etchIdx).toBeGreaterThanOrEqual(0);
      const next = step(staged, { type: 'use_skill', skillIndex: etchIdx, targetIndex: 0 }, customContent);
      const bossUid = next.battle!.bossState!.bossUid;
      expect(
        next.lastEvents.some(
          (ev) => ev.type === 'boss_charge_interrupted' && ev.reason === 'min_weakness',
        ),
      ).toBe(true);
      expect(
        next.lastEvents.some((ev) => ev.type === 'weakness_applied' && ev.targetUid === bossUid),
      ).toBe(false);
      assertSaveRoundTripOk(
        next,
        'live unscoped on_hit apply_weakness relic cap-5 interrupt',
        customContent,
      );
    });

    it('Audit 8f4f6116 #1 [P1]: rejects forged cap-5 min_weakness interrupt after forced replacement onto stock uni_moss_dew or before forced replacement onto bench on_turn_end', () => {
      // Path 1A (100% stock CONTENT_PACK): faster enemy KOs seal_stele (idx 0) -> forced switch (0->1) into corrode_moss (owns uni_moss_dew).
      // Per combat.ts:2118, corrode_moss gets NO player active turn -> forging boss_charge_interrupted after active_switched(0->1) MUST be rejected!
      const cap1A = buildGenuineCappedF3Fume(['seal_stele', 'corrode_moss', 'corrode_bronze'], {
        activeIdxAtCap: 0,
        minRemainingTurns: 2,
      });
      const staged1A: RunState = withConsistentBattleMeta({
        ...cap1A,
        party: {
          ...cap1A.party,
          members: cap1A.party.members.map((m, idx) =>
            idx === 0 ? { ...m, hp: 1, shield: 0 } : m,
          ),
        },
        battle: {
          ...cap1A.battle!,
          enemies: cap1A.battle!.enemies.map((e) => ({ ...e, hp: e.maxHp })),
        },
      });
      const bulwarkIdx = staged1A.party.members[0]!.skillIds.indexOf('seal_bulwark');
      const live1A = step(staged1A, { type: 'use_skill', skillIndex: bulwarkIdx, targetIndex: 0 }, CONTENT_PACK);
      expect(live1A.party.activeIndex).toBe(1);
      expect(live1A.lastEvents.some((ev) => ev.type === 'active_switched')).toBe(true);
      expect(live1A.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(false);
      const bossUid1A = live1A.battle!.bossState!.bossUid;
      const swIdx1A = live1A.lastEvents.findIndex((ev) => ev.type === 'active_switched');
      const forged1A: RunState = withConsistentBattleMeta({
        ...live1A,
        stats: { ...live1A.stats, damageDealt: Math.max(live1A.stats.damageDealt, 20) },
        battle: {
          ...live1A.battle!,
          enemies: live1A.battle!.enemies.map((e, idx) =>
            idx === 0 ? { ...e, hp: Math.max(1, e.hp - 4) } : e,
          ),
          bossState: { ...live1A.battle!.bossState!, charge: null, turnsSinceCharge: 1 },
        },
        lastEvents: [
          ...live1A.lastEvents.slice(0, swIdx1A + 1),
          {
            type: 'boss_charge_interrupted',
            bossUid: bossUid1A,
            ultimateId: 'fume_blight',
            reason: 'min_weakness',
            selfDamage: 4,
            weaknessApplied: 0,
            vulnerableApplied: 0,
            phase: live1A.battle!.bossState!.phase,
          } satisfies SimEvent,
          ...live1A.lastEvents.slice(swIdx1A + 1),
        ],
      });
      assertTamperedSaveRejected(
        forged1A,
        'stock CONTENT_PACK forged min_weakness after forced replacement onto uni_moss_dew must be rejected',
      );

      // Path 1B: seal_stele (idx 0, no EOT weakness) dies at Enemy EOT -> forced switch (0->1) into corrode_bronze (bench on_turn_end weakness).
      // Forging min_weakness BEFORE enemy EOT kill (or AFTER enemy EOT) must NOT credit bench corrode_bronze's on_turn_end!
      const customContent1B = withSpeciesSkillOverrides([CUSTOM_ON_TURN_END_WEAK], {
        corrode_bronze: ['corrode_verdigris', 'test_save_eot_weak'],
      });
      const cap1B = buildGenuineCappedF3Fume(['seal_stele', 'corrode_bronze', 'corrode_moss'], {
        activeIdxAtCap: 0,
        content: customContent1B,
        avoidMemberIdx: 1,
      });
      const bossUid1B = cap1B.battle!.bossState!.bossUid;
      const steleUid1B = cap1B.party.members[0]!.uid;
      const forged1BPreSwitch: RunState = withConsistentBattleMeta(
        {
          ...cap1B,
          party: {
            ...cap1B.party,
            activeIndex: 1,
            members: cap1B.party.members.map((m, idx) => (idx === 0 ? { ...m, hp: 0, shield: 0 } : m)),
          },
          stats: {
            ...cap1B.stats,
            damageDealt: Math.max(cap1B.stats.damageDealt, 20),
            creaturesLost: cap1B.stats.creaturesLost + 1,
          },
          battle: {
            ...cap1B.battle!,
            enemies: cap1B.battle!.enemies.map((e, idx) =>
              idx === 0 ? { ...e, hp: Math.max(1, e.hp - 4) } : e,
            ),
            bossState: { ...cap1B.battle!.bossState!, charge: null, turnsSinceCharge: 1 },
          },
          lastEvents: [
            {
              type: 'boss_charge_interrupted',
              bossUid: bossUid1B,
              ultimateId: 'fume_blight',
              reason: 'min_weakness',
              selfDamage: 4,
              weaknessApplied: 0,
              vulnerableApplied: 0,
              phase: cap1B.battle!.bossState!.phase,
            } satisfies SimEvent,
            {
              type: 'attack_resolved',
              actorUid: bossUid1B,
              targetUid: steleUid1B,
              skillId: 'corrode_seep',
              damage: 10,
              relation: 'neutral',
              isCrit: false,
              blockedByShield: 0,
            } satisfies SimEvent,
            {
              type: 'unit_fainted',
              side: 'player',
              uid: steleUid1B,
            } satisfies SimEvent,
            {
              type: 'active_switched',
              fromIndex: 0,
              toIndex: 1,
            } satisfies SimEvent,
          ],
        },
        customContent1B,
      );
      assertTamperedSaveRejected(
        forged1BPreSwitch,
        'forged min_weakness before forced switch onto bench on_turn_end weakness member must be rejected',
        customContent1B,
      );
    });

    it('Audit 8f4f6116 #2 [P1]: rejects forged non-attack shield_broken + min_weakness inserted before player active attack_resolved', () => {
      const pureActiveStrip: SkillDef = {
        id: 'test_save_active_pure_strip',
        name: '净盾破壁',
        description: '纯粹剥除目标 20 点护盾。',
        element: 'earth',
        trigger: 'active',
        target: 'enemy_active',
        effect: 'strip_shield',
        power: 20,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'strip_shield', power: 20 }],
      };
      const customContent = withSpeciesSkillOverrides([pureActiveStrip], {
        seal_stele: ['seal_etch', 'seal_bulwark', 'test_save_active_pure_strip'],
      });
      const cap = buildGenuineCappedF3Fume(['seal_stele', 'corrode_moss', 'corrode_bronze'], {
        wantBreakWeakRelic: true,
        activeIdxAtCap: 0,
        content: customContent,
        minRemainingTurns: 2,
      });
      const bossUid = cap.battle!.bossState!.bossUid;
      // Execute a genuine live turn where seal_stele uses seal_etch on the Add (idx 1) while Boss already has brokenEnemyUids=[bossUid]
      const staged2: RunState = withConsistentBattleMeta(
        {
          ...cap,
          battle: {
            ...cap.battle!,
            enemyShieldBroken: true,
            brokenEnemyUids: [bossUid],
            enemies: cap.battle!.enemies.map((e, idx) =>
              idx === 0 ? { ...e, shield: 0, hp: e.maxHp } : { ...e, hp: e.maxHp },
            ),
          },
        },
        customContent,
      );
      const etchIdx2 = staged2.party.members[0]!.skillIds.indexOf('seal_etch');
      const live2 = step(staged2, { type: 'use_skill', skillIndex: etchIdx2, targetIndex: 1 }, customContent);
      expect(live2.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(false);
      assertSaveRoundTripOk(live2, 'live baseline before forging pre-attack shield_broken', customContent);
      const bossObj2 = live2.battle!.enemies[0]!;
      const expectedBacklash2 = Math.max(1, Math.floor((bossObj2.maxHp * 1200) / 10000));
      const forgedBeforeActiveAttack: RunState = withConsistentBattleMeta(
        {
          ...live2,
          stats: { ...live2.stats, damageDealt: live2.stats.damageDealt + expectedBacklash2 },
          battle: {
            ...live2.battle!,
            enemies: live2.battle!.enemies.map((e, idx) =>
              idx === 0 ? { ...e, hp: Math.max(1, e.hp - expectedBacklash2), shield: 0 } : e,
            ),
            bossState: { ...live2.battle!.bossState!, charge: null, turnsSinceCharge: 1 },
          },
          lastEvents: [
            {
              type: 'shield_broken',
              targetUid: bossUid,
            } satisfies SimEvent,
            {
              type: 'boss_charge_interrupted',
              bossUid,
              ultimateId: 'fume_blight',
              reason: 'min_weakness',
              selfDamage: expectedBacklash2,
              weaknessApplied: 0,
              vulnerableApplied: 0,
              phase: live2.battle!.bossState!.phase,
            } satisfies SimEvent,
            ...live2.lastEvents,
          ],
        },
        customContent,
      );
      assertTamperedSaveRejected(
        forgedBeforeActiveAttack,
        'forged non-attack shield_broken + min_weakness before player active attack_resolved must be rejected',
        customContent,
      );
    });

    it('Audit 8f4f6116 #3 [P1]: accepts live save after pure strip_shield active skill triggers unscoped on_hit weakness relic at cap 5 without breaking shield', () => {
      const pureActiveStrip: SkillDef = {
        id: 'test_save_active_pure_strip_unbroken',
        name: '微隙剥盾',
        description: '剥除目标 10 点护盾。',
        element: 'earth',
        trigger: 'active',
        target: 'enemy_active',
        effect: 'strip_shield',
        power: 10,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'strip_shield', power: 10 }],
      };
      const baseCustom = withSpeciesSkillOverrides([pureActiveStrip], {
        seal_stele: ['seal_etch', 'seal_bulwark', 'test_save_active_pure_strip_unbroken'],
      });
      const probe = buildGenuineCappedF3Fume(['seal_stele', 'corrode_moss', 'corrode_bronze'], {
        wantBreakWeakRelic: true,
        activeIdxAtCap: 0,
        content: baseCustom,
      });
      const claimedRelicId = probe.relics.find((r) => r.active)?.id;
      expect(claimedRelicId).toBeDefined();
      const customContent: ContentPack = {
        ...baseCustom,
        relics: baseCustom.relics.map((r) =>
          r.id === claimedRelicId
            ? {
                ...r,
                synergyTags: ['corrode'],
                effects: [
                  {
                    hook: 'on_hit' as const,
                    op: { op: 'apply_weakness' as const, target: 'enemy' as const, stacks: 1 },
                  },
                ],
              }
            : r,
        ),
      };
      const staged: RunState = withConsistentBattleMeta(
        {
          ...probe,
          battle: {
            ...probe.battle!,
            enemies: probe.battle!.enemies.map((e, idx) =>
              idx === 0 ? { ...e, shield: 50, hp: e.maxHp } : { ...e, hp: e.maxHp },
            ),
          },
        },
        customContent,
      );
      const stripIdx = staged.party.members[0]!.skillIds.indexOf('test_save_active_pure_strip_unbroken');
      const next = step(staged, { type: 'use_skill', skillIndex: stripIdx, targetIndex: 0 }, customContent);
      const bossUid = next.battle!.bossState!.bossUid;
      expect(next.lastEvents.some((ev) => ev.type === 'shield_broken' && ev.targetUid === bossUid)).toBe(false);
      expect(
        next.lastEvents.some(
          (ev) => ev.type === 'boss_charge_interrupted' && ev.reason === 'min_weakness',
        ),
      ).toBe(true);
      assertSaveRoundTripOk(
        next,
        'live pure strip_shield active + unscoped on_hit weakness relic cap-5 interrupt without shield break',
        customContent,
      );
    });

    it('Audit 8f4f6116 #4 [P2]: consumes oncePerBattle on cap-5 unscoped on_hit weakness relic and enforces clanFilter/elementFilter in storage.ts', () => {
      // 4A: oncePerBattle: true unscoped on_hit weakness relic consumes its onceKey on first cap-5 interrupt so it cannot re-interrupt a second time!
      const probe = buildGenuineCappedF3Fume(['seal_stele', 'corrode_moss', 'corrode_bronze'], {
        wantBreakWeakRelic: true,
        activeIdxAtCap: 0,
      });
      const claimedRelicId = probe.relics.find((r) => r.active)?.id!;
      const onceCustomContent: ContentPack = {
        ...CONTENT_PACK,
        relics: CONTENT_PACK.relics.map((r) =>
          r.id === claimedRelicId
            ? {
                ...r,
                synergyTags: ['corrode'],
                effects: [
                  {
                    hook: 'on_hit' as const,
                    oncePerBattle: true,
                    op: { op: 'apply_weakness' as const, target: 'enemy' as const, stacks: 1 },
                  },
                ],
              }
            : r,
        ),
      };
      const stagedOnce: RunState = withConsistentBattleMeta(
        {
          ...probe,
          battle: {
            ...probe.battle!,
            enemies: probe.battle!.enemies.map((e, idx) =>
              idx === 0 ? { ...e, shield: 50, hp: e.maxHp } : { ...e, hp: e.maxHp },
            ),
          },
        },
        onceCustomContent,
      );
      const etchIdx = stagedOnce.party.members[0]!.skillIds.indexOf('seal_etch');
      const firstHit = step(stagedOnce, { type: 'use_skill', skillIndex: etchIdx, targetIndex: 0 }, onceCustomContent);
      expect(
        firstHit.lastEvents.some(
          (ev) => ev.type === 'boss_charge_interrupted' && ev.reason === 'min_weakness',
        ),
      ).toBe(true);
      expect(
        firstHit.battle!.triggeredOnceKeys?.includes(`relic:${claimedRelicId}:0`),
        'oncePerBattle on_hit weakness relic must consume its onceKey even at weakness cap 5',
      ).toBe(true);
      // Re-stage boss charging with triggeredOnceKeys preserved -> second seal_etch MUST NOT re-interrupt!
      const secondStage: RunState = {
        ...firstHit,
        battle: {
          ...firstHit.battle!,
          enemies: firstHit.battle!.enemies.map((e, idx) =>
            idx === 0 ? { ...e, shield: 50, weakness: 5, hp: e.maxHp } : e,
          ),
          bossState: {
            ...firstHit.battle!.bossState!,
            charge: {
              ultimateId: 'fume_blight',
              element: 'fire',
              targetRow: 'back',
              basePower: 140,
              pierceShield: false,
              remainingTurns: 2,
              totalTurns: 2,
              interruptKinds: ['min_weakness'],
              interruptMinWeakness: 2,
              backlashDamageBp: 1200,
              backlashWeakness: 2,
              backlashVulnerable: 2,
            },
          },
        },
      };
      const secondHit = step(secondStage, { type: 'use_skill', skillIndex: etchIdx, targetIndex: 0 }, onceCustomContent);
      expect(
        secondHit.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted'),
        'consumed oncePerBattle on_hit weakness relic must NOT infinitely re-interrupt boss',
      ).toBe(false);

      // 4B: clanFilter/elementFilter mismatch in storage.ts MUST reject forged min_weakness!
      const scopedCustomContent: ContentPack = {
        ...CONTENT_PACK,
        relics: CONTENT_PACK.relics.map((r) =>
          r.id === claimedRelicId
            ? {
                ...r,
                synergyTags: ['corrode'],
                effects: [
                  {
                    hook: 'on_hit' as const,
                    clanFilter: 'corrode' as const,
                    elementFilter: 'water' as const,
                    op: { op: 'apply_weakness' as const, target: 'enemy' as const, stacks: 1 },
                  },
                ],
              }
            : r,
        ),
      };
      const liveNoMatch = step(
        withConsistentBattleMeta(
          {
            ...probe,
            battle: {
              ...probe.battle!,
              enemies: probe.battle!.enemies.map((e, idx) =>
                idx === 0 ? { ...e, shield: 50, hp: e.maxHp } : { ...e, hp: e.maxHp },
              ),
            },
          },
          scopedCustomContent,
        ),
        { type: 'use_skill', skillIndex: etchIdx, targetIndex: 0 },
        scopedCustomContent,
      );
      expect(liveNoMatch.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(false);
      const forgedScopeBypass: RunState = withConsistentBattleMeta(
        {
          ...liveNoMatch,
          stats: { ...liveNoMatch.stats, damageDealt: Math.max(liveNoMatch.stats.damageDealt, 30) },
          battle: {
            ...liveNoMatch.battle!,
            enemies: liveNoMatch.battle!.enemies.map((e, idx) =>
              idx === 0 ? { ...e, hp: Math.max(1, e.hp - 4) } : e,
            ),
            bossState: { ...liveNoMatch.battle!.bossState!, charge: null, turnsSinceCharge: 1 },
          },
          lastEvents: [
            ...liveNoMatch.lastEvents,
            {
              type: 'boss_charge_interrupted',
              bossUid: liveNoMatch.battle!.bossState!.bossUid,
              ultimateId: 'fume_blight',
              reason: 'min_weakness',
              selfDamage: 4,
              weaknessApplied: 0,
              vulnerableApplied: 0,
              phase: liveNoMatch.battle!.bossState!.phase,
            } satisfies SimEvent,
          ],
        },
        scopedCustomContent,
      );
      assertTamperedSaveRejected(
        forgedScopeBypass,
        'forged min_weakness via clanFilter/elementFilter-mismatched on_hit weakness relic must be rejected',
        scopedCustomContent,
      );
    });

    it('Audit dc3fe048 #1 [P1]: rejects forged Player-EOT min_weakness before main-turn enemy active attack (1A) and after Player-EOT corrode fatal forced switch (1B)', () => {
      const customContent = withSpeciesSkillOverrides([CUSTOM_ON_TURN_END_WEAK], {
        seal_stele: ['seal_etch', 'seal_bulwark', 'test_save_eot_weak'],
      });
      // 1A: seal_stele (idx 0, owns test_save_eot_weak) is KO'd by a main-turn enemy active attack (corrode_spore),
      // so Player EOT runs on corrode_moss (idx 1, no on_turn_end) and boss is NOT interrupted.
      // Inserting forged boss_charge_interrupted BEFORE the enemy active attack MUST be rejected!
      const cap1A = buildGenuineCappedF3Fume(['seal_stele', 'corrode_moss', 'corrode_bronze'], {
        activeIdxAtCap: 1,
        content: customContent,
        avoidMemberIdx: 0,
      });
      const bossUid1A = cap1A.battle!.bossState!.bossUid;
      const addUid1A = cap1A.battle!.enemies[1]!.uid;
      const steleUid1A = cap1A.party.members[0]!.uid;
      const forged1A: RunState = withConsistentBattleMeta(
        {
          ...cap1A,
          party: {
            ...cap1A.party,
            activeIndex: 1,
            members: cap1A.party.members.map((m, idx) => (idx === 0 ? { ...m, hp: 0, shield: 0 } : m)),
          },
          stats: {
            ...cap1A.stats,
            damageDealt: Math.max(cap1A.stats.damageDealt, 30),
            creaturesLost: cap1A.stats.creaturesLost + 1,
          },
          battle: {
            ...cap1A.battle!,
            enemies: cap1A.battle!.enemies.map((e, idx) =>
              idx === 0 ? { ...e, hp: Math.max(1, e.hp - 4) } : e,
            ),
            bossState: { ...cap1A.battle!.bossState!, charge: null, turnsSinceCharge: 1 },
          },
          lastEvents: [
            {
              type: 'attack_resolved',
              actorUid: steleUid1A,
              targetUid: bossUid1A,
              skillId: 'seal_etch',
              damage: 10,
              relation: 'neutral',
              isCrit: false,
              blockedByShield: 0,
            } satisfies SimEvent,
            {
              type: 'boss_charge_interrupted',
              bossUid: bossUid1A,
              ultimateId: 'fume_blight',
              reason: 'min_weakness',
              selfDamage: 4,
              weaknessApplied: 0,
              vulnerableApplied: 0,
              phase: cap1A.battle!.bossState!.phase,
            } satisfies SimEvent,
            {
              type: 'attack_resolved',
              actorUid: addUid1A,
              targetUid: steleUid1A,
              skillId: 'corrode_spore',
              damage: 10,
              relation: 'neutral',
              isCrit: false,
              blockedByShield: 0,
            } satisfies SimEvent,
            {
              type: 'unit_fainted',
              side: 'player',
              uid: steleUid1A,
            } satisfies SimEvent,
            {
              type: 'active_switched',
              fromIndex: 0,
              toIndex: 1,
            } satisfies SimEvent,
          ],
        },
        customContent,
      );
      assertTamperedSaveRejected(
        forged1A,
        '1A: forged Player-EOT min_weakness before main-turn enemy active attack must be rejected',
        customContent,
      );

      // 1B: Player EOT corrode KOs lead corrode_moss (idx 1, no on_turn_end) -> forced switch (1->0) onto seal_stele (owns test_save_eot_weak).
      // Per combat.ts:3466, corrodeTick.fainted skips on_turn_end -> appending forged boss_charge_interrupted AFTER active_switched MUST be rejected!
      const mossUid1B = cap1A.party.members[1]!.uid;
      const forged1B: RunState = withConsistentBattleMeta(
        {
          ...cap1A,
          party: {
            ...cap1A.party,
            activeIndex: 0,
            members: cap1A.party.members.map((m, idx) => (idx === 1 ? { ...m, hp: 0, shield: 0 } : m)),
          },
          stats: {
            ...cap1A.stats,
            damageDealt: Math.max(cap1A.stats.damageDealt, 30),
            creaturesLost: cap1A.stats.creaturesLost + 1,
          },
          battle: {
            ...cap1A.battle!,
            enemies: cap1A.battle!.enemies.map((e, idx) =>
              idx === 0 ? { ...e, hp: Math.max(1, e.hp - 4) } : e,
            ),
            bossState: { ...cap1A.battle!.bossState!, charge: null, turnsSinceCharge: 1 },
          },
          lastEvents: [
            {
              type: 'status_damage',
              targetUid: mossUid1B,
              statusId: 'corrode',
              damage: 5,
              blockedByShield: 0,
              remainingHp: 0,
              stacks: 1,
            } satisfies SimEvent,
            {
              type: 'unit_fainted',
              side: 'player',
              uid: mossUid1B,
            } satisfies SimEvent,
            {
              type: 'active_switched',
              fromIndex: 1,
              toIndex: 0,
            } satisfies SimEvent,
            {
              type: 'boss_charge_interrupted',
              bossUid: bossUid1A,
              ultimateId: 'fume_blight',
              reason: 'min_weakness',
              selfDamage: 4,
              weaknessApplied: 0,
              vulnerableApplied: 0,
              phase: cap1A.battle!.bossState!.phase,
            } satisfies SimEvent,
          ],
        },
        customContent,
      );
      assertTamperedSaveRejected(
        forged1B,
        '1B: forged Player-EOT min_weakness after Player-EOT corrode fatal forced switch must be rejected',
        customContent,
      );
    });

    it('Audit dc3fe048 #2 [P2]: rejects forged min_weakness relying on custom affix downside apply_weakness (relics.ts never executes affix.downside)', () => {
      const downsideAffix: ContentPack['affixes'][number] = {
        id: 'affix_test_downside_weak',
        name: '残裂副蚀',
        description: '测试词条：仅在 downside 声明 on_hit apply_weakness（实机不执行）。',
        rarity: 'common',
        effects: [],
        downside: {
          hook: 'on_hit',
          op: { op: 'apply_weakness', target: 'enemy', stacks: 1 },
        },
      };
      const customContent: ContentPack = {
        ...CONTENT_PACK,
        affixes: [...CONTENT_PACK.affixes, downsideAffix],
      };
      const cap = buildGenuineCappedF3Fume(['seal_stele', 'corrode_moss', 'corrode_bronze'], {
        activeIdxAtCap: 0,
        content: customContent,
      });
      const bossUid = cap.battle!.bossState!.bossUid;
      const steleUid = cap.party.members[0]!.uid;
      const forgedAffixDownside: RunState = withConsistentBattleMeta(
        {
          ...cap,
          party: {
            ...cap.party,
            members: cap.party.members.map((m, idx) =>
              idx === 0 ? { ...m, affixes: [downsideAffix.id] } : m,
            ),
          },
          stats: { ...cap.stats, damageDealt: Math.max(cap.stats.damageDealt, 30) },
          battle: {
            ...cap.battle!,
            enemies: cap.battle!.enemies.map((e, idx) =>
              idx === 0 ? { ...e, hp: Math.max(1, e.hp - 4), shield: 50 } : e,
            ),
            bossState: { ...cap.battle!.bossState!, charge: null, turnsSinceCharge: 1 },
          },
          lastEvents: [
            {
              type: 'attack_resolved',
              actorUid: steleUid,
              targetUid: bossUid,
              skillId: 'seal_etch',
              damage: 10,
              relation: 'neutral',
              isCrit: false,
              blockedByShield: 0,
            } satisfies SimEvent,
            {
              type: 'boss_charge_interrupted',
              bossUid,
              ultimateId: 'fume_blight',
              reason: 'min_weakness',
              selfDamage: 4,
              weaknessApplied: 0,
              vulnerableApplied: 0,
              phase: cap.battle!.bossState!.phase,
            } satisfies SimEvent,
          ],
        },
        customContent,
      );
      assertTamperedSaveRejected(
        forgedAffixDownside,
        'forged min_weakness relying on custom affix downside must be rejected',
        customContent,
      );
    });

    it('Audit 5867f9ec #1 [P1]: rejects 1C (post-interrupt active corrode), 1D (wedged after fatal corrode), and 1E (wedged between lethal enemy hit & unit_fainted for EOT and stock uni_moss_dew), while accepting legit Player-EOT interrupt followed by Enemy-EOT echo_discharge KO', () => {
      const customContent = withSpeciesSkillOverrides([CUSTOM_ON_TURN_END_WEAK], {
        seal_stele: ['seal_etch', 'seal_bulwark', 'test_save_eot_weak'],
      });
      const cap = buildGenuineCappedF3Fume(['seal_stele', 'corrode_moss', 'corrode_bronze'], {
        activeIdxAtCap: 1,
        content: customContent,
        avoidMemberIdx: 0,
      });
      const bossUid = cap.battle!.bossState!.bossUid;
      const addUid = cap.battle!.enemies[1]!.uid;
      const steleUid = cap.party.members[0]!.uid;

      const makeSteleDeadBase = (lastEvents: SimEvent[]): RunState =>
        withConsistentBattleMeta(
          {
            ...cap,
            party: {
              ...cap.party,
              activeIndex: 1,
              members: cap.party.members.map((m, idx) => (idx === 0 ? { ...m, hp: 0, shield: 0 } : m)),
            },
            stats: {
              ...cap.stats,
              damageDealt: Math.max(cap.stats.damageDealt, 30),
              creaturesLost: cap.stats.creaturesLost + 1,
            },
            battle: {
              ...cap.battle!,
              enemies: cap.battle!.enemies.map((e, idx) =>
                idx === 0 ? { ...e, hp: Math.max(1, e.hp - 4) } : e,
              ),
              bossState: { ...cap.battle!.bossState!, charge: null, turnsSinceCharge: 1 },
            },
            lastEvents,
          },
          customContent,
        );

      const intEv: SimEvent = {
        type: 'boss_charge_interrupted',
        bossUid,
        ultimateId: 'fume_blight',
        reason: 'min_weakness',
        selfDamage: 4,
        weaknessApplied: 0,
        vulnerableApplied: 0,
        phase: cap.battle!.bossState!.phase,
      };

      // 1C: forged interrupt BEFORE Player-EOT corrode on interruptActiveUid
      const forged1C = makeSteleDeadBase([
        {
          type: 'attack_resolved',
          actorUid: steleUid,
          targetUid: bossUid,
          skillId: 'seal_etch',
          damage: 10,
          relation: 'neutral',
          isCrit: false,
          blockedByShield: 0,
        },
        intEv,
        {
          type: 'status_damage',
          targetUid: steleUid,
          statusId: 'corrode',
          damage: 5,
          blockedByShield: 0,
          remainingHp: 0,
          stacks: 1,
        },
        { type: 'unit_fainted', side: 'player', uid: steleUid },
        { type: 'active_switched', fromIndex: 0, toIndex: 1 },
      ]);
      assertTamperedSaveRejected(
        forged1C,
        '1C: forged Player-EOT min_weakness before active corrode tick must be rejected',
        customContent,
      );

      // 1D: forged interrupt wedged BETWEEN fatal corrode (remainingHp: 0) and unit_fainted
      const forged1D = makeSteleDeadBase([
        {
          type: 'status_damage',
          targetUid: steleUid,
          statusId: 'corrode',
          damage: 5,
          blockedByShield: 0,
          remainingHp: 0,
          stacks: 1,
        },
        intEv,
        { type: 'unit_fainted', side: 'player', uid: steleUid },
        { type: 'active_switched', fromIndex: 0, toIndex: 1 },
      ]);
      assertTamperedSaveRejected(
        forged1D,
        '1D: forged Player-EOT min_weakness wedged between fatal corrode and unit_fainted must be rejected',
        customContent,
      );

      // 1E-EOT: forged interrupt wedged BETWEEN lethal main-turn enemy attack and unit_fainted
      const forged1EEot = makeSteleDeadBase([
        {
          type: 'attack_resolved',
          actorUid: steleUid,
          targetUid: bossUid,
          skillId: 'seal_etch',
          damage: 10,
          relation: 'neutral',
          isCrit: false,
          blockedByShield: 0,
        },
        {
          type: 'attack_resolved',
          actorUid: addUid,
          targetUid: steleUid,
          skillId: 'corrode_spore',
          damage: 10,
          relation: 'neutral',
          isCrit: false,
          blockedByShield: 0,
        },
        intEv,
        { type: 'unit_fainted', side: 'player', uid: steleUid },
        { type: 'active_switched', fromIndex: 0, toIndex: 1 },
      ]);
      assertTamperedSaveRejected(
        forged1EEot,
        '1E-EOT: forged Player-EOT min_weakness wedged between lethal enemy hit and unit_fainted must be rejected',
        customContent,
      );

      // 1E-stock: 100% stock CONTENT_PACK corrode_moss (uni_moss_dew) — wedged between lethal enemy hit and unit_fainted
      const stockCap = buildGenuineCappedF3Fume(['corrode_moss', 'seal_stele', 'corrode_bronze'], {
        activeIdxAtCap: 0,
      });
      const stockBossUid = stockCap.battle!.bossState!.bossUid;
      const stockAddUid = stockCap.battle!.enemies[1]!.uid;
      const stockMossUid = stockCap.party.members[0]!.uid;
      const forged1EStock = withConsistentBattleMeta({
        ...stockCap,
        party: {
          ...stockCap.party,
          activeIndex: 1,
          members: stockCap.party.members.map((m, idx) => (idx === 0 ? { ...m, hp: 0, shield: 0 } : m)),
        },
        stats: {
          ...stockCap.stats,
          damageDealt: Math.max(stockCap.stats.damageDealt, 30),
          creaturesLost: stockCap.stats.creaturesLost + 1,
        },
        battle: {
          ...stockCap.battle!,
          enemies: stockCap.battle!.enemies.map((e, idx) =>
            idx === 0 ? { ...e, hp: Math.max(1, e.hp - 4) } : e,
          ),
          bossState: { ...stockCap.battle!.bossState!, charge: null, turnsSinceCharge: 1 },
        },
        lastEvents: [
          {
            type: 'attack_resolved',
            actorUid: stockAddUid,
            targetUid: stockMossUid,
            skillId: 'corrode_spore',
            damage: 10,
            relation: 'neutral',
            isCrit: false,
            blockedByShield: 0,
          },
          {
            type: 'boss_charge_interrupted',
            bossUid: stockBossUid,
            ultimateId: 'fume_blight',
            reason: 'min_weakness',
            selfDamage: 4,
            weaknessApplied: 0,
            vulnerableApplied: 0,
            phase: stockCap.battle!.bossState!.phase,
          },
          { type: 'unit_fainted', side: 'player', uid: stockMossUid },
          { type: 'active_switched', fromIndex: 0, toIndex: 1 },
        ],
      });
      assertTamperedSaveRejected(
        forged1EStock,
        '1E-stock: forged stock uni_moss_dew min_weakness wedged between lethal enemy hit and unit_fainted must be rejected',
      );

      // Positive control: Player-EOT on_turn_end legitimately interrupts Boss, THEN Enemy-EOT echo_discharge KOs seal_stele -> MUST accept!
      const validPlayerEotThenEnemyEotKo = makeSteleDeadBase([
        {
          type: 'attack_resolved',
          actorUid: steleUid,
          targetUid: bossUid,
          skillId: 'seal_etch',
          damage: 10,
          relation: 'neutral',
          isCrit: false,
          blockedByShield: 0,
        },
        intEv,
        {
          type: 'attack_resolved',
          actorUid: bossUid,
          targetUid: steleUid,
          skillId: 'echo_discharge',
          damage: 12,
          relation: 'neutral',
          isCrit: false,
          blockedByShield: 0,
        },
        { type: 'unit_fainted', side: 'player', uid: steleUid },
        { type: 'active_switched', fromIndex: 0, toIndex: 1 },
      ]);
      assertSaveRoundTripOk(
        validPlayerEotThenEnemyEotKo,
        'positive control: legit Player-EOT interrupt followed by Enemy-EOT echo_discharge KO',
        customContent,
      );
    });
  });
});
