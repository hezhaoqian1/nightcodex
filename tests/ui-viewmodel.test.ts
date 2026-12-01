import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  createRun,
  step,
  type ContentPack,
  type CreatureInstance,
  type Direction,
  type DungeonFloor,
  type Point,
  type RunState,
  type SpeciesDef,
} from '../src/sim/index';
import { mountHud } from '../src/ui/hud';
import {
  computeEnemyBondProgress,
  createLiveViewModelSource,
  formatBondConditionLabel,
  projectRunStateToViewModel,
} from '../src/ui/liveAdapter';
import {
  createPreviewViewModelSource,
  isPreviewEnabled,
  parsePreviewScenario,
} from '../src/ui/previewAdapter';

function decodeCodes(codes: readonly number[]): string {
  return String.fromCharCode(...codes);
}

const SAMPLE_CONTENT: ContentPack = {
  version: 1,
  species: [
    {
      id: 'starter_echo',
      name: '月鸣兽',
      title: '檐下回声',
      description: '栖于古庭残檐的幽鸣兽。',
      element: 'metal',
      clan: 'echo',
      rarity: 'common',
      preferredRow: 'front',
      baseStats: { maxHp: 90, atk: 16, def: 12, spd: 14 },
      skillIds: ['skill_chime'],
      baseHostility: 10,
      bondCondition: { kind: 'shield_broken' },
      visualSeed: 101,
      silhouetteId: 'echo_ring',
      accentToken: 'clanEcho',
    },
  ],
  skills: [],
  affixes: [
    {
      id: 'afx_clear_tone',
      name: '清韵',
      description: '回合末回复 4 点护盾',
      rarity: 'common',
      effects: [{ hook: 'on_turn_end', op: { op: 'add_shield', amount: 4, target: 'self' } }],
    },
  ],
  relics: [
    {
      id: 'rel_night_lamp',
      name: '夜巡青灯',
      description: '古庭守夜人的残灯',
      category: 'dungeon',
      rarity: 'uncommon',
      synergyTags: ['vision'],
      upsideSummary: '视野半径 +1',
      downsideSummary: '敌意基础值 +5',
      effects: [],
      dungeonMod: { visionRadiusDelta: 1 },
    },
  ],
  encounters: [],
};

function findNextStepDirection(floor: DungeonFloor, target: Point): Direction | null {
  const { width, height, tiles, playerPos } = floor;
  if (playerPos.x === target.x && playerPos.y === target.y) {
    return null;
  }

  const startIdx = playerPos.y * width + playerPos.x;
  const targetIdx = target.y * width + target.x;
  const total = width * height;
  const visited = new Uint8Array(total);
  const parent = new Int32Array(total).fill(-1);
  const queue: number[] = [startIdx];
  visited[startIdx] = 1;

  const moves: readonly { readonly dx: number; readonly dy: number; readonly dir: Direction }[] = [
    { dx: 0, dy: -1, dir: 'up' },
    { dx: 1, dy: 0, dir: 'right' },
    { dx: 0, dy: 1, dir: 'down' },
    { dx: -1, dy: 0, dir: 'left' },
  ];

  let head = 0;
  let reached = false;
  while (head < queue.length) {
    const curr = queue[head] ?? -1;
    head += 1;
    if (curr === targetIdx) {
      reached = true;
      break;
    }
    const cx = curr % width;
    const cy = Math.floor(curr / width);
    for (const m of moves) {
      const nx = cx + m.dx;
      const ny = cy + m.dy;
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
      const nIdx = ny * width + nx;
      if (visited[nIdx] === 1 || tiles[nIdx] === 'wall') continue;
      visited[nIdx] = 1;
      parent[nIdx] = curr;
      queue.push(nIdx);
    }
  }

  if (!reached) {
    return null;
  }

  let stepIdx = targetIdx;
  while (parent[stepIdx] !== -1 && parent[stepIdx] !== startIdx) {
    stepIdx = parent[stepIdx] ?? -1;
  }
  const sx = stepIdx % width;
  const sy = Math.floor(stepIdx / width);
  const dx = sx - playerPos.x;
  const dy = sy - playerPos.y;
  if (dx === 0 && dy === -1) return 'up';
  if (dx === 1 && dy === 0) return 'right';
  if (dx === 0 && dy === 1) return 'down';
  if (dx === -1 && dy === 0) return 'left';
  return null;
}

function advanceIntoBattleViaBfs(initial: RunState, content?: ContentPack): RunState {
  let state = initial;
  for (let i = 0; i < 120 && state.phase === 'explore'; i++) {
    const target = state.dungeon.encounters.find((e) => !e.resolved);
    if (!target) {
      break;
    }
    const dir = findNextStepDirection(state.dungeon, target.pos);
    if (!dir) {
      break;
    }
    state = step(state, { type: 'move', dir }, content);
  }
  return state;
}

describe('Live RunState -> UiViewModel read-only adapter', () => {
  it('projects real createRun() state and codex cleanly without mutating RunState or inventing missing fields', () => {
    const run = createRun(20261129, {
      starterParty: [{ speciesId: 'starter_echo', affixes: ['afx_clear_tone'] }],
      content: SAMPLE_CONTENT,
    });
    const source = createLiveViewModelSource(() => run, {
      content: SAMPLE_CONTENT,
      getAudioMuted: () => true,
    });

    expect(source.mode).toBe('live');
    const vm = source.getSnapshot();
    expect(vm.phase).toBe('explore');
    expect(vm.audioMuted).toBe(true);
    expect(vm.dungeon.floor).toBe(1);
    expect(vm.dungeon.width).toBe(run.dungeon.width);
    expect(vm.dungeon.height).toBe(run.dungeon.height);
    expect(vm.dungeon.cells.length).toBe(run.dungeon.width * run.dungeon.height);
    expect(vm.dungeon.playerX).toBe(run.dungeon.playerPos.x);
    expect(vm.dungeon.playerY).toBe(run.dungeon.playerPos.y);

    expect(vm.party.length).toBe(1);
    const active = vm.party[0];
    expect(active?.name).toBe('月鸣兽');
    expect(active?.isActive).toBe(true);
    expect(active?.maxCharge).toBe(run.party.members[0]?.maxCharge ?? null);
    expect(active?.skills?.length).toBe(1);
    expect(active?.affixes[0]?.name).toBe('清韵');

    // Verify codex projection from ContentPack + RunState.codex
    expect(vm.codex.totalSpecies).toBeGreaterThanOrEqual(1);
    expect(vm.codex.boundSpeciesCount).toBe(run.codex.pactedSpeciesCount);
    expect(vm.codex.entries.some((e) => e.speciesId === 'starter_echo' && e.name === '月鸣兽')).toBe(
      true,
    );
    expect(vm.dungeon.exploredPct).toBeGreaterThan(0);
    expect(vm.dungeon.exploredPct).toBeLessThanOrEqual(100);
    expect(vm.dungeon.floorHostility).toBe(run.floorHostility);
    expect(vm.dungeon.chasingCount).toBe(0);
    expect(vm.dungeon.stairsUnlocked).toBe(run.dungeon.stairsUnlocked);
    expect(vm.latestEventLine).toBeTruthy();

    // Strict FOV privacy: unseen encounters must NEVER leak onto dungeon/minimap cells.
    for (const cell of vm.dungeon.cells) {
      if (cell.fog !== 'visible') {
        expect(cell.marker).not.toBe('encounter');
        expect(cell.marker).not.toBe('boss');
        expect(cell.chasing).toBeUndefined();
      }
    }

    expect(vm.battle).toBeNull();
    expect(vm.settlement).toBeNull();
  });

  it('reaches battle via BFS and unconditionally projects pactFactors and live battle events from sim', () => {
    const initial = createRun(42, {
      starterParty: [{ speciesId: 'starter_echo' }, { speciesId: 'starter_seal' }],
      content: SAMPLE_CONTENT,
    });
    const battled = advanceIntoBattleViaBfs(initial);
    expect(battled.phase).toBe('battle');
    expect(battled.battle).not.toBeNull();
    if (!battled.battle) {
      throw new Error('Expected live RunState to enter battle');
    }

    const vm = projectRunStateToViewModel(battled, { content: SAMPLE_CONTENT });
    expect(vm.phase).toBe('battle');
    expect(vm.battle).not.toBeNull();
    expect(vm.battle?.foes.length).toBe(battled.battle.enemies.length);
    expect(vm.battle?.enemyIntents?.length).toBeGreaterThanOrEqual(1);
    expect(vm.battle?.turnOrder?.length).toBeGreaterThanOrEqual(2);
    expect(vm.battle?.activeSkills?.length).toBe(1);

    const binding = vm.battle?.binding;
    expect(binding).not.toBeNull();
    expect(binding?.chancePct).toBe(Math.round(battled.battle.pactFactors.chanceBp / 100));
    expect(binding?.breakdown.weaknessBonusPct).toBe(
      Math.round(battled.battle.pactFactors.breakdown.weaknessBp / 100),
    );
    expect(binding?.breakdown.sameClanCount).toBe(battled.battle.pactFactors.sameClanCount);
    expect(binding?.breakdown.sameClanBonusPct).toBe(
      Math.round(battled.battle.pactFactors.breakdown.sameClanBp / 100),
    );
    expect(binding?.breakdown.hostilityPenaltyPct).toBe(
      Math.round(battled.battle.pactFactors.breakdown.hostilityPenaltyBp / 100),
    );
    expect(binding?.conditionMet).toBe(battled.battle.pactFactors.conditionMet);

    // Execute a live battle swap step (active_switched is live in M0 sim) and verify event projection
    const afterSwap = step(battled, { type: 'switch_active', memberIndex: 1 });
    const afterVm = projectRunStateToViewModel(afterSwap, { content: SAMPLE_CONTENT });
    expect(afterVm.battle).not.toBeNull();
    expect(afterVm.party[1]?.isActive).toBe(true);
    expect(afterVm.battle?.recentEvents.some((ev) => ev.kind === 'swap' && ev.value === 1)).toBe(
      true,
    );

    // Also verify projection of combat/pact/boss SimEvent variants on a real RunState snapshot
    const withCombatEvents: RunState = {
      ...afterSwap,
      lastEvents: [
        {
          type: 'attack_resolved',
          actorUid: afterSwap.party.members[1]?.uid ?? 'a1',
          targetUid: afterSwap.battle?.enemies[0]?.uid ?? 'e1',
          skillId: 'skill_chime',
          damage: 28,
          relation: 'advantage',
          isCrit: true,
          blockedByShield: 6,
        },
        { type: 'shield_broken', targetUid: afterSwap.battle?.enemies[0]?.uid ?? 'e1' },
        {
          type: 'weakness_applied',
          targetUid: afterSwap.battle?.enemies[0]?.uid ?? 'e1',
          stacks: 2,
          totalWeakness: 2,
        },
        {
          type: 'pact_resolved',
          speciesId: afterSwap.battle?.enemies[0]?.speciesId ?? 'e1',
          succeeded: true,
          chanceBp: 6200,
          enraged: false,
        },
      ],
    };
    const eventVm = projectRunStateToViewModel(withCombatEvents, { content: SAMPLE_CONTENT });
    expect(eventVm.battle?.recentEvents.map((e) => e.kind)).toEqual([
      'crit',
      'shield_break',
      'weakness_add',
      'bind_success',
    ]);
    expect(eventVm.battle?.recentEvents[0]?.effectiveness).toBe('advantage');
    expect(eventVm.battle?.recentEvents[0]?.value).toBe(34);
    expect(eventVm.battle?.recentEvents[3]?.value).toBe(62);

    // Shield-absorbed hit (damage === 0, blockedByShield > 0) must show shield impact rather than 0
    const shieldOnlyState: RunState = {
      ...afterSwap,
      lastEvents: [
        {
          type: 'attack_resolved',
          actorUid: afterSwap.party.members[1]?.uid ?? 'a1',
          targetUid: afterSwap.battle?.enemies[0]?.uid ?? 'e1',
          skillId: 'skill_chime',
          damage: 0,
          relation: 'neutral',
          isCrit: false,
          blockedByShield: 14,
        },
      ],
    };
    const shieldVm = projectRunStateToViewModel(shieldOnlyState, { content: SAMPLE_CONTENT });
    expect(shieldVm.battle?.recentEvents[0]?.value).toBe(14);
    expect(shieldVm.battle?.recentEvents[0]?.label).toBe('盾 -14');
    expect(shieldVm.latestEventLine).toContain('削减护盾 14');
  });

  it('formats all PactConditionDef variants to readable Chinese guidance', () => {
    expect(formatBondConditionLabel(null)).toBeNull();
    expect(formatBondConditionLabel({ kind: 'none' })).toBeNull();
    expect(formatBondConditionLabel({ kind: 'shield_broken' })).toBe('需先击破其护盾');
    expect(formatBondConditionLabel({ kind: 'min_weakness', value: 3 })).toContain('3');
    expect(formatBondConditionLabel({ kind: 'clear_adds' })).toContain('随从');
    expect(formatBondConditionLabel({ kind: 'advantage_hits', value: 2 })).toContain('2');
    expect(formatBondConditionLabel({ kind: 'hp_below_pct', value: 40 })).toContain('40%');
  });

  it('projects M2-B active skill costs, cooldowns, passive filtering, action_ignored whispers, and tradeoff affix polarity', () => {
    const run = createRun(20261128, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      content: CONTENT_PACK,
    });
    const battled = advanceIntoBattleViaBfs(run);
    expect(battled.phase).toBe('battle');
    expect(battled.battle).not.toBeNull();
    if (!battled.battle) {
      throw new Error('Expected battle state');
    }

    const activeMember = battled.party.members[0];
    if (!activeMember) {
      throw new Error('Expected active party member');
    }

    // Inject a skill cooldown & low charge on the active member's skills to verify pure read-only gating
    const chargedSkill = CONTENT_PACK.skills.find((s) => s.trigger === 'active' && s.cost.type === 'charge');
    const hpPctSkill = CONTENT_PACK.skills.find((s) => s.trigger === 'active' && s.cost.type === 'hp_pct');
    const passiveSkill = CONTENT_PACK.skills.find((s) => s.trigger !== 'active');
    const cdSkill = CONTENT_PACK.skills.find((s) => s.trigger === 'active' && s.cost.type === 'cooldown');
    expect(chargedSkill && hpPctSkill && passiveSkill && cdSkill).toBeTruthy();
    if (!chargedSkill || !hpPctSkill || !passiveSkill || !cdSkill) {
      return;
    }

    const syntheticBattleState: RunState = {
      ...battled,
      party: {
        ...battled.party,
        members: [
          {
            ...activeMember,
            hp: 1,
            charge: 0,
            skillIds: [chargedSkill.id, passiveSkill.id, hpPctSkill.id, cdSkill.id],
            affixes: CONTENT_PACK.affixes.slice(0, 8).map((a) => a.id),
          },
          ...battled.party.members.slice(1),
        ],
      },
      battle: {
        ...battled.battle,
        skillCooldowns: {
          [`${activeMember.uid}:${cdSkill.id}`]: 2,
        },
      },
      lastEvents: [
        { type: 'action_ignored', inputType: 'use_skill', reason: 'insufficient_charge' },
      ],
    };

    const vm = projectRunStateToViewModel(syntheticBattleState, { content: CONTENT_PACK });
    const activeSkills = vm.battle?.activeSkills ?? [];
    // Passive skill at raw index 1 is filtered out, while active skills keep exact raw skillIndex [0, 2, 3]
    expect(activeSkills.map((s) => s.keyHint)).toEqual(['J', 'K', 'L']);
    expect(activeSkills.map((s) => s.skillIndex)).toEqual([0, 2, 3]);
    expect(activeSkills[0]?.costTag).toBe(`充${chargedSkill.cost.amount}`);
    expect(activeSkills[0]?.castable).toBe(false);
    expect(activeSkills[1]?.costTag).toMatch(/^血-\d+%$/);
    expect(activeSkills[1]?.castable).toBe(false);
    expect(activeSkills[2]?.cooldownRemaining).toBe(2);
    expect(activeSkills[2]?.costTag).toBe('冷2');
    expect(activeSkills[2]?.castable).toBe(false);
    expect(vm.latestEventLine).toContain('充能不足');

    const pactCondBlockedState: RunState = {
      ...syntheticBattleState,
      lastEvents: [
        { type: 'action_ignored', inputType: 'attempt_pact', reason: 'pact_condition_not_met' },
      ],
    };
    const pactCondVm = projectRunStateToViewModel(pactCondBlockedState, { content: CONTENT_PACK });
    expect(pactCondVm.latestEventLine).toContain('尚未满足稀有结契条件');

    // Tradeoff affixes with negative statMod must project as 'tradeoff' rather than 'positive'
    const projectedAffixes = vm.party[0]?.affixes ?? [];
    expect(projectedAffixes.some((a) => a.polarity === 'tradeoff')).toBe(true);
  });

  it('projects M2-C dual-enemy formation, typed non-damage intents, SPD turn order, and front-row promotion', () => {
    const run = createRun(20261128, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      content: CONTENT_PACK,
    });
    const battled = advanceIntoBattleViaBfs(run, CONTENT_PACK);
    expect(battled.phase).toBe('battle');
    expect(battled.battle).not.toBeNull();
    if (!battled.battle) {
      throw new Error('Expected live CONTENT_PACK battle');
    }

    // Live Floor 1 multi-species encounter spawns front + back dual enemies
    expect(battled.battle.enemies.length).toBe(2);
    const vm = projectRunStateToViewModel(battled, { content: CONTENT_PACK });
    expect(vm.battle?.foes.length).toBe(2);
    expect(vm.battle?.livingFoeCount).toBe(2);
    expect(vm.battle?.foes[0]?.row).toBe('front');
    expect(vm.battle?.foes[0]?.isActive).toBe(true);
    expect(vm.battle?.foes[1]?.row).toBe('back');
    expect(vm.battle?.foes[1]?.isActive).toBe(false);

    // Non-damage enemy intents must never claim "预计 0 伤"
    const intents = vm.battle?.enemyIntents ?? [];
    expect(intents.length).toBe(2);
    for (const intent of intents) {
      if (intent.estimatedDamage === 0) {
        expect(['shield', 'heal', 'debuff']).toContain(intent.kind);
        expect(intent.label).not.toContain('预计 0 伤');
      } else {
        expect(['attack', 'sweep', 'snipe']).toContain(intent.kind);
      }
    }

    // Turn order must carry SPD and be sorted strictly by SPD desc -> ally tiebreak -> slotIndex
    const order = vm.battle?.turnOrder ?? [];
    expect(order.length).toBe(3);
    for (let i = 1; i < order.length; i++) {
      const prevSpd = order[i - 1]?.spd ?? 0;
      const currSpd = order[i]?.spd ?? 0;
      expect(prevSpd).toBeGreaterThanOrEqual(currSpd);
    }

    // Verify faster enemy acts first, speed tie favors ally, and typed shield/heal/debuff/sweep projection
    const shieldSkill = CONTENT_PACK.skills.find((s) => s.effect === 'shield');
    const healSkill = CONTENT_PACK.skills.find((s) => s.effect === 'heal');
    const weakSkill = CONTENT_PACK.skills.find((s) => s.effect === 'apply_weakness');
    const ally0 = battled.party.members[0];
    const foe0 = battled.battle.enemies[0];
    const foe1 = battled.battle.enemies[1];
    if (!shieldSkill || !healSkill || !weakSkill || !ally0 || !foe0 || !foe1) {
      throw new Error('Expected CONTENT_PACK skills and dual enemies');
    }

    const slowerAllyState: RunState = {
      ...battled,
      party: {
        ...battled.party,
        members: [{ ...ally0, spd: 12 }, ...battled.party.members.slice(1)],
      },
      battle: {
        ...battled.battle,
        enemies: [
          { ...foe0, spd: 15 },
          { ...foe1, spd: 12 },
        ],
        enemyIntents: [
          {
            actorUid: foe0.uid,
            skillId: shieldSkill.id,
            targetSide: 'enemy',
            targetRow: 'front',
            estimatedDamage: 0,
          },
          {
            actorUid: foe1.uid,
            skillId: healSkill.id,
            targetSide: 'enemy',
            targetRow: 'back',
            estimatedDamage: 0,
          },
        ],
      },
    };
    const slowerVm = projectRunStateToViewModel(slowerAllyState, { content: CONTENT_PACK });
    // Speed order: foe0 (15) -> ally0 (12, wins tie over foe1) -> foe1 (12)
    expect(slowerVm.battle?.turnOrder?.map((s) => s.instanceId)).toEqual([
      foe0.uid,
      ally0.uid,
      foe1.uid,
    ]);
    expect(slowerVm.battle?.enemyIntents?.[0]?.kind).toBe('shield');
    expect(slowerVm.battle?.enemyIntents?.[0]?.label).toContain('叠盾');
    expect(slowerVm.battle?.enemyIntents?.[1]?.kind).toBe('heal');
    expect(slowerVm.battle?.enemyIntents?.[1]?.label).toContain('回复');

    // Verify front-row promotion when enemies[0] faints and enemies[1] promotes to front
    const promotedState: RunState = {
      ...battled,
      battle: {
        ...battled.battle,
        enemies: [
          { ...foe0, hp: 0, row: 'front' },
          { ...foe1, hp: foe1.maxHp, row: 'front' },
        ],
        enemyIntents: [
          {
            actorUid: foe1.uid,
            skillId: weakSkill.id,
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: 0,
          },
        ],
      },
      lastEvents: [{ type: 'action_ignored', inputType: 'use_skill', reason: 'target_fainted' }],
    };
    const promotedVm = projectRunStateToViewModel(promotedState, { content: CONTENT_PACK });
    expect(promotedVm.battle?.livingFoeCount).toBe(1);
    expect(promotedVm.battle?.foes[0]?.isActive).toBe(false);
    expect(promotedVm.battle?.foes[1]?.isActive).toBe(true);
    expect(promotedVm.battle?.turnOrder?.some((s) => s.instanceId === foe0.uid)).toBe(false);
    expect(promotedVm.battle?.enemyIntents?.[0]?.kind).toBe('debuff');
    expect(promotedVm.latestEventLine).toContain('目标已退场');
  });

  it('projects M2-D2 clan/combat statuses, filters zero/weakness entries, and formats stacks costs & status_applied whispers', () => {
    const run = createRun(20261128, {
      starterParty: [{ speciesId: 'ember_candle' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
    });
    const battled = advanceIntoBattleViaBfs(run, CONTENT_PACK);
    if (!battled.battle || !battled.party.members[0] || !battled.battle.enemies[0]) {
      throw new Error('Expected live battle state');
    }

    const selfStacksSkill = CONTENT_PACK.skills.find(
      (s) => s.trigger === 'active' && s.cost.type === 'stacks' && s.cost.from === 'self',
    );
    const shieldSkill = CONTENT_PACK.skills.find((s) => s.effect === 'shield');
    expect(selfStacksSkill).toBeDefined();
    expect(shieldSkill).toBeDefined();
    if (!selfStacksSkill || !shieldSkill) {
      return;
    }
    const requiredSelfStatusId = selfStacksSkill.cost.statusId ?? 'ember';
    const requiredSelfAmount = selfStacksSkill.cost.amount;

    const withStatuses: RunState = {
      ...battled,
      party: {
        ...battled.party,
        members: [
          {
            ...battled.party.members[0],
            skillIds: [selfStacksSkill.id],
            statuses: [
              { id: requiredSelfStatusId, stacks: requiredSelfAmount, duration: 2 },
              { id: 'charge_lock', stacks: 1, duration: 1 },
              { id: 'pending_echo', stacks: 9, duration: 1 },
              { id: 'weakness', stacks: 2, duration: 2 },
              { id: 'corrode', stacks: 0, duration: 1 },
              { id: 'seal', stacks: 0.5, duration: 1 },
              { id: '   ', stacks: 2, duration: 1 },
              { id: 'constructor', stacks: 2, duration: 1 },
            ],
          },
          ...battled.party.members.slice(1),
        ],
      },
      battle: {
        ...battled.battle,
        enemies: [
          {
            ...battled.battle.enemies[0],
            statuses: [
              { id: 'corrode', stacks: 2, duration: 3 },
              { id: 'vulnerable', stacks: 1, duration: 2 },
            ],
          },
          ...battled.battle.enemies.slice(1),
        ],
        enemyIntents: [
          {
            actorUid: battled.battle.enemies[0].uid,
            skillId: 'corrode_spore',
            targetSide: 'player',
            targetRow: 'back',
            estimatedDamage: 12,
          },
          {
            actorUid: battled.battle.enemies[1]?.uid ?? battled.battle.enemies[0].uid,
            skillId: shieldSkill.id,
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: 10,
          },
        ],
      },
      lastEvents: [
        {
          type: 'status_applied',
          targetUid: battled.battle.enemies[0].uid,
          statusId: 'corrode',
          stacks: 2,
        },
        {
          type: 'action_ignored',
          inputType: 'use_skill',
          reason: 'insufficient_stacks',
        },
      ],
    };

    const vm = projectRunStateToViewModel(withStatuses, { content: CONTENT_PACK });
    expect(vm.party[0]?.statuses).toEqual([
      {
        id: requiredSelfStatusId,
        shortLabel: '烬',
        stacks: requiredSelfAmount,
        duration: 2,
        tone: 'ember',
      },
      { id: 'charge_lock', shortLabel: '封能', stacks: 1, duration: 1, tone: 'debuff' },
      { id: 'pending_echo', shortLabel: '余响', stacks: 9, duration: 1, tone: 'echo' },
      { id: 'constructor', shortLabel: 'constructor', stacks: 2, duration: 1, tone: 'debuff' },
    ]);
    expect(vm.battle?.foes[0]?.statuses).toEqual([
      { id: 'corrode', shortLabel: '蚀', stacks: 2, duration: 3, tone: 'corrode' },
      { id: 'vulnerable', shortLabel: '易伤', stacks: 1, duration: 2, tone: 'debuff' },
    ]);
    expect(vm.battle?.enemyIntents?.[0]?.kind).toBe('snipe');
    expect(vm.battle?.enemyIntents?.[0]?.label).toContain('袭后排');
    expect(vm.battle?.enemyIntents?.[1]?.kind).toBe('attack');
    expect(vm.battle?.enemyIntents?.[1]?.label).not.toContain('无直伤');
    expect(vm.battle?.activeSkills?.[0]?.costTag).toBe(`烬×${requiredSelfAmount}`);
    expect(vm.battle?.activeSkills?.[0]?.castable).toBe(true);
    expect(vm.latestEventLine).toContain('层数不足');

    // Insufficient self stacks must disable the button and report blockedReason
    const lowSelfStacks: RunState = {
      ...withStatuses,
      party: {
        ...withStatuses.party,
        members: [
          {
            ...withStatuses.party.members[0]!,
            statuses: [{ id: requiredSelfStatusId, stacks: Math.max(0, requiredSelfAmount - 1), duration: 2 }],
          },
          ...withStatuses.party.members.slice(1),
        ],
      },
      lastEvents: [
        {
          type: 'attack_resolved',
          actorUid: battled.party.members[0].uid,
          targetUid: battled.battle.enemies[0].uid,
          skillId: 'echo_discharge',
          damage: 9,
          relation: 'neutral',
          isCrit: false,
          blockedByShield: 0,
        },
      ],
    };
    const lowVm = projectRunStateToViewModel(lowSelfStacks, { content: CONTENT_PACK });
    expect(lowVm.battle?.activeSkills?.[0]?.castable).toBe(false);
    expect(lowVm.battle?.activeSkills?.[0]?.blockedReason).toContain(`烬`);
    expect(lowVm.latestEventLine).toContain('余响回击');
    expect(lowVm.latestEventLine).not.toContain('echo_discharge');

    // Non-species deathCause values ('corrode' / 'passive_counter') localize cleanly
    const corrodeDeathVm = projectRunStateToViewModel(
      {
        ...withStatuses,
        phase: 'gameover',
        battle: null,
        stats: { ...withStatuses.stats, deathCause: 'corrode' },
      },
      { content: CONTENT_PACK },
    );
    expect(corrodeDeathVm.settlement?.deathCauseName).toBe('侵蚀余毒');
    const passiveDeathVm = projectRunStateToViewModel(
      {
        ...withStatuses,
        phase: 'gameover',
        battle: null,
        stats: { ...withStatuses.stats, deathCause: 'passive_counter' },
      },
      { content: CONTENT_PACK },
    );
    expect(passiveDeathVm.settlement?.deathCauseName).toBe('被动反震');

    // M2-D2 seal >= 3 effective SPD slow (min(4, seal - 2), floor 1) updates unit.spd and turnOrder honestly
    const allyBase = battled.party.members[0];
    const foe0 = battled.battle.enemies[0];
    const foe1 = battled.battle.enemies[1];
    if (foe1) {
      const sealedSlowState: RunState = {
        ...battled,
        party: {
          ...battled.party,
          members: [
            {
              ...allyBase,
              spd: 14,
              statuses: [{ id: 'seal', stacks: 4, duration: 2 }], // 14 - 2 = 12
            },
            ...battled.party.members.slice(1),
          ],
        },
        battle: {
          ...battled.battle,
          enemies: [
            { ...foe0, spd: 14, statuses: [] }, // 14 -> acts before slowed ally (12)
            {
              ...foe1,
              spd: 13,
              statuses: [
                { id: 'seal', stacks: 4, duration: 2 },
                { id: 'seal', stacks: 5, duration: 2 }, // total 9 -> slow capped at 4 -> 9
              ],
            },
          ],
        },
      };
      const sealedVm = projectRunStateToViewModel(sealedSlowState, { content: CONTENT_PACK });
      expect(sealedVm.party[0]?.spd).toBe(12);
      expect(sealedVm.battle?.foes[1]?.spd).toBe(9);
      expect(sealedVm.battle?.turnOrder?.map((s) => [s.instanceId, s.spd])).toEqual([
        [foe0.uid, 14],
        [allyBase.uid, 12],
        [foe1.uid, 9],
      ]);
    }

    // Fail-closed guard when weakness is NaN or status stacks are negative/NaN/duplicated
    const weakCostPack = {
      ...CONTENT_PACK,
      skills: [
        ...CONTENT_PACK.skills,
        {
          ...selfStacksSkill,
          id: 'test_self_weak_cost',
          name: '自损试招',
          cost: { type: 'stacks' as const, statusId: 'weakness', from: 'self' as const, amount: 2 },
        },
      ],
    };
    const nanWeakVm = projectRunStateToViewModel(
      {
        ...withStatuses,
        party: {
          ...withStatuses.party,
          members: [
            {
              ...allyBase,
              skillIds: ['test_self_weak_cost', selfStacksSkill.id],
              weakness: Number.NaN,
              statuses: [
                { id: requiredSelfStatusId, stacks: -2, duration: 1 },
                { id: requiredSelfStatusId, stacks: Number.NaN, duration: 1 },
                { id: requiredSelfStatusId, stacks: 1, duration: 1 },
                { id: requiredSelfStatusId, stacks: 1, duration: 1 },
              ],
            },
            ...withStatuses.party.members.slice(1),
          ],
        },
      },
      { content: weakCostPack },
    );
    expect(nanWeakVm.battle?.activeSkills?.[0]?.castable).toBe(false);
    expect(nanWeakVm.battle?.activeSkills?.[1]?.castable).toBe(requiredSelfAmount <= 2);
  });

  it('projects floor habitats for all 24 CONTENT_PACK species, next unbound codex target, and rich post-death settlement', () => {
    const run = createRun(20261128, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      content: CONTENT_PACK,
    });
    const vm = projectRunStateToViewModel(run, { content: CONTENT_PACK });

    // Every CONTENT_PACK species must have an actionable floor habitat label & floor-ascending order
    expect(vm.codex.entries.length).toBe(CONTENT_PACK.species.length);
    for (const entry of vm.codex.entries) {
      expect(entry.minFloor).toBeGreaterThanOrEqual(1);
      expect(entry.minFloor).toBeLessThanOrEqual(5);
      expect(entry.habitatLabel).toMatch(/^第 \d/);
    }
    for (let i = 1; i < vm.codex.entries.length; i++) {
      expect(vm.codex.entries[i]?.minFloor ?? 99).toBeGreaterThanOrEqual(
        vm.codex.entries[i - 1]?.minFloor ?? 0,
      );
    }

    // Next target must point to an unbound Floor 1 species
    expect(vm.codex.nextTarget).not.toBeNull();
    expect(vm.codex.nextTarget?.floorLabel).toMatch(/^第 1/);
    expect(vm.codex.nextTarget?.summary).toMatch(/^第 1/);

    // Post-death settlement must resolve deathCauseName, newlyBoundBeasts, and next-run resonance bonus
    const defeatedRun: RunState = {
      ...run,
      phase: 'gameover',
      stats: {
        ...run.stats,
        maxFloorReached: 3,
        stepsTaken: 88,
        battlesWon: 5,
        pactsAttempted: 3,
        pactsSucceeded: 1,
        newlyPactedSpeciesIds: ['seal_ink'],
        deathFloor: 3,
        deathCause: 'corrode_abyss',
      },
    };
    const defeatVm = projectRunStateToViewModel(defeatedRun, { content: CONTENT_PACK });
    expect(defeatVm.settlement?.outcome).toBe('defeat');
    expect(defeatVm.settlement?.floorReached).toBe(3);
    expect(defeatVm.settlement?.maxFloor).toBe(run.maxFloors);
    expect(defeatVm.settlement?.deathCauseName).toBe('渊蚀兽');
    expect(defeatVm.settlement?.newlyBoundBeasts?.[0]).toEqual({
      speciesId: 'seal_ink',
      name: '墨印兽',
      clan: 'seal',
      element: 'water',
    });
    expect(defeatVm.settlement?.codexBoundCount).toBe(defeatVm.codex.boundSpeciesCount);
    expect(defeatVm.settlement?.previousCodexBoundCount).toBe(
      Math.max(0, defeatVm.codex.boundSpeciesCount - 1),
    );
    expect(defeatVm.settlement?.nextRunBonusPct).toBe(defeatVm.codex.globalBonusPct);
    expect(defeatVm.settlement?.nextRunBonusLabel).toMatch(/^\+\d+(\.\d)?%$/);
    expect(defeatVm.settlement?.runBonusDeltaLabel).toMatch(/^\+\d+(\.\d)?%$/);
    expect(defeatVm.settlement?.nextMilestoneLabel).toContain('再结契 1 种新夜兽');
    expect(defeatVm.settlement?.carryoverBullets?.length).toBe(3);
    expect(defeatVm.settlement?.carryoverBullets?.[0]).toContain('→');
    expect(defeatVm.settlement?.carryoverBullets?.[1]).toContain('全局共鸣');
    expect(defeatVm.settlement?.nextTargetHint).toBeTruthy();

    // Restarting with inherited Codex announces the carried-over count and resonance percentage
    const restartedVm = projectRunStateToViewModel(
      {
        ...run,
        lastEvents: [{ type: 'run_restarted', seed: run.seed }],
      },
      { content: CONTENT_PACK },
    );
    expect(restartedVm.latestEventLine).toContain('已继承兽谱');
    expect(restartedVm.latestEventLine).toContain('共鸣 +');
  });

  it('projects all CONTENT_PACK relics cleanly, scales dynamically with pack size, names newly claimed shrine relics, and reports 60% back-row damage on enemy AoE intents', () => {
    expect(CONTENT_PACK.relics.length).toBeGreaterThanOrEqual(40);
    const run = createRun(20261128, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
    });

    const allRelicsState: RunState = {
      ...run,
      relics: CONTENT_PACK.relics.map((def, idx) => ({
        id: def.id,
        charges: idx % 3 === 0 ? 2 : 0,
        maxCharges: idx % 3 === 0 ? 3 : null,
        active: idx % 5 !== 0,
        triggeredCount: 0,
      })),
      lastEvents: [{ type: 'shrine_claimed', shrineId: 'shrine_1', pos: { x: 4, y: 4 } }],
    };

    const vm = projectRunStateToViewModel(allRelicsState, { content: CONTENT_PACK });
    expect(vm.relics).toHaveLength(CONTENT_PACK.relics.length);
    const categories = new Set(vm.relics.map((r) => r.category));
    expect(categories).toEqual(new Set(['combat', 'dungeon', 'pact']));

    for (let i = 0; i < CONTENT_PACK.relics.length; i += 1) {
      const def = CONTENT_PACK.relics[i]!;
      const view = vm.relics[i]!;
      expect(view.id).toBe(def.id);
      expect(view.name).toBe(def.name);
      expect(view.name.length).toBeGreaterThanOrEqual(2);
      expect(view.name.length).toBeLessThanOrEqual(6);
      expect(view.upside).toBe(def.upsideSummary);
      expect(view.downside).toBe(def.downsideSummary);
      expect(view.upside.trim().length).toBeGreaterThan(0);
      expect(view.downside.trim().length).toBeGreaterThan(0);
    }

    const lastDef = CONTENT_PACK.relics[CONTENT_PACK.relics.length - 1]!;
    expect(vm.latestEventLine).toContain(`获「${lastDef.name}」`);
    expect((vm.latestEventLine ?? '').length).toBeLessThanOrEqual(42);

    // X-P1-1: Enemy structured AoE intent (enemy_all with effects[]) must report (后排60%) matching effects.ts:295
    const aoeSkill = CONTENT_PACK.skills.find(
      (sk) => sk.target === 'enemy_all' && (sk.effects?.length ?? 0) > 0,
    );
    expect(aoeSkill).toBeDefined();
    const foeUnit = {
      uid: 'foe_aoe_1',
      speciesId: 'corrode_moss',
      name: '苔蚀兽',
      clan: 'corrode' as const,
      element: 'wood' as const,
      row: 'front' as const,
      level: 1,
      hp: 60,
      maxHp: 60,
      atk: 14,
      def: 10,
      spd: 12,
      shield: 0,
      weakness: 0,
      hostility: 18,
      charge: 1,
      maxCharge: 4,
      affixes: [] as readonly string[],
      statuses: [] as const,
      skillIds: [aoeSkill!.id],
    };
    const battleWithEnemyAoe: RunState = {
      ...run,
      phase: 'battle',
      battle: {
        encounterId: 'enc_aoe_test',
        isBoss: false,
        turn: 1,
        enemies: [foeUnit],
        enemyIntents: [
          {
            actorUid: foeUnit.uid,
            skillId: aoeSkill!.id,
            targetSide: 'player',
            targetRow: 'all',
            estimatedDamage: 18,
          },
        ],
        enemyEnrageStacks: 0,
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        skillCooldowns: {},
        pactAttempts: 0,
        maxPactAttempts: 3,
        pactTargetUid: foeUnit.uid,
        pactFactors: {
          weakness: 0,
          sameClanCount: 0,
          hostility: 18,
          chanceBp: 3900,
          breakdown: {
            baseBp: 4800,
            weaknessBp: 0,
            sameClanBp: 0,
            hostilityPenaltyBp: 900,
          },
          bondCondition: null,
          conditionMet: true,
        },
        awaitingAction: 'player',
      },
    };
    const aoeVm = projectRunStateToViewModel(battleWithEnemyAoe, { content: CONTENT_PACK });
    expect(aoeVm.battle?.enemyIntents?.[0]?.label).toContain('(后排60%)');
    expect(aoeVm.battle?.enemyIntents?.[0]?.label).not.toContain('后排85%');
  });

  it('guards settlement and codex resonance against totalSpecies mismatch, sub-tenth deltas, NaN/Infinity fields, and dirty newlyPactedSpeciesIds', () => {
    const run = createRun(20261128, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
    });

    // 1. Legacy meta save with smaller totalSpeciesCount and 0 newly pacted species must NEVER emit a phantom delta
    const mismatchZeroPact: RunState = {
      ...run,
      phase: 'gameover',
      codex: {
        ...run.codex,
        pactedSpeciesCount: 3,
        totalSpeciesCount: 12,
        globalBonusBp: 250,
      },
      stats: {
        ...run.stats,
        newlyPactedSpeciesIds: [],
      },
    };
    const mismatchVm = projectRunStateToViewModel(mismatchZeroPact, { content: CONTENT_PACK });
    expect(mismatchVm.settlement?.runBonusDeltaLabel).toBeNull();
    expect(mismatchVm.settlement?.nextRunBonusLabel).toBe('+2.5%');
    expect(mismatchVm.settlement?.carryoverBullets?.[0]).toContain('兽谱进度永久保留');
    expect(mismatchVm.settlement?.carryoverBullets?.[1]).toContain('兽谱全局共鸣保留');

    // 2. Tiny sub-tenth delta (0 < delta < 5bp) must never leak "+0%" as a delta label
    const tinyDeltaState: RunState = {
      ...run,
      phase: 'gameover',
      codex: {
        ...run.codex,
        pactedSpeciesCount: 1,
        totalSpeciesCount: 500,
        globalBonusBp: 2,
      },
      stats: {
        ...run.stats,
        newlyPactedSpeciesIds: ['seal_ink'],
      },
    };
    const tinyVm = projectRunStateToViewModel(tinyDeltaState, { content: CONTENT_PACK });
    expect(tinyVm.settlement?.runBonusDeltaLabel).toBeNull();
    expect(tinyVm.codex.globalBonusSummary).not.toContain('+0%');

    // 3. NaN/Infinity codex telemetry and duplicate/blank newlyPactedSpeciesIds sanitize cleanly
    const corruptCodexState: RunState = {
      ...run,
      phase: 'gameover',
      codex: {
        ...run.codex,
        pactedSpeciesCount: Number.NaN,
        totalSpeciesCount: Number.NaN,
        globalBonusBp: Number.POSITIVE_INFINITY,
      },
      stats: {
        ...run.stats,
        newlyPactedSpeciesIds: ['  ', 'seal_ink', 'seal_ink', ''],
      },
      lastEvents: [{ type: 'run_restarted', seed: run.seed }],
    };
    const corruptVm = projectRunStateToViewModel(corruptCodexState, { content: CONTENT_PACK });
    expect(corruptVm.latestEventLine).not.toContain('NaN');
    expect(corruptVm.latestEventLine).not.toContain('+0%');
    expect(corruptVm.codex.globalBonusSummary).not.toContain('NaN');
    expect(corruptVm.codex.globalBonusSummary).not.toContain('+0%');
    expect(corruptVm.settlement?.newlyBoundBeasts).toHaveLength(1);
    expect(corruptVm.settlement?.newlyBoundBeasts?.[0]?.speciesId).toBe('seal_ink');
    for (const bullet of corruptVm.settlement?.carryoverBullets ?? []) {
      expect(bullet).not.toContain('NaN');
      expect(bullet).not.toContain('Infinity');
    }
  });

  it('[X-P2-1] projects independent per-enemy brokenEnemyUids & enemyAdvantageHitsByUid badges and live bondConditionProgress', () => {
    const makeTestSpecies = (
      id: string,
      name: string,
      bondCondition?: SpeciesDef['bondCondition'],
    ): SpeciesDef => ({
      id,
      name,
      title: '夜墟异兽',
      description: '结契进度测试兽。',
      element: 'earth',
      clan: 'seal',
      rarity: bondCondition ? 'rare' : 'common',
      preferredRow: 'front',
      baseStats: { maxHp: 100, atk: 12, def: 10, spd: 10 },
      skillIds: [],
      baseHostility: 10,
      ...(bondCondition !== undefined ? { bondCondition } : {}),
      visualSeed: 201,
      silhouetteId: 'seal_stele',
      accentToken: 'clanSeal',
    });

    const bondPack: ContentPack = {
      version: 1,
      species: [
        {
          ...makeTestSpecies('hero_wood_tester', '青木试兽'),
          element: 'wood',
          clan: 'corrode',
          baseStats: { maxHp: 220, atk: 14, def: 14, spd: 20 },
          skillIds: ['wood_poke'],
        },
        makeTestSpecies('foe_shield_front', '前盾兽', { kind: 'shield_broken' }),
        makeTestSpecies('foe_shield_back', '后盾兽', { kind: 'shield_broken' }),
        makeTestSpecies('foe_adv_front', '前克兽', { kind: 'advantage_hits', value: 2 }),
        makeTestSpecies('foe_adv_back', '后克兽', { kind: 'advantage_hits', value: 2 }),
        makeTestSpecies('foe_weak_front', '前弱兽', { kind: 'min_weakness', value: 3 }),
        makeTestSpecies('foe_hp_back', '后血兽', { kind: 'hp_below_pct', value: 50 }),
        makeTestSpecies('foe_adds_boss', '清场兽', { kind: 'clear_adds' }),
        makeTestSpecies('foe_plain', '常兽'),
      ],
      skills: [
        {
          id: 'wood_poke',
          name: '木刺',
          description: '木行轻刺。',
          element: 'wood',
          trigger: 'active',
          target: 'enemy_active',
          effect: 'damage',
          power: 70,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'damage', power: 10 }],
        },
      ],
      affixes: [],
      relics: [],
      encounters: [],
    };

    const makeEnemy = (
      uid: string,
      speciesId: string,
      row: 'front' | 'back',
      overrides?: Partial<CreatureInstance>,
    ): CreatureInstance => ({
      uid,
      speciesId,
      element: 'earth',
      clan: 'seal',
      row,
      level: 1,
      hp: 100,
      maxHp: 100,
      shield: 12,
      atk: 12,
      def: 10,
      spd: 10,
      charge: 0,
      maxCharge: 4,
      weakness: 0,
      hostility: 10,
      skillIds: [],
      affixes: [],
      statuses: [],
      ...overrides,
    });

    const baseRun = createRun(20261129, {
      starterParty: [{ speciesId: 'hero_wood_tester' }],
      content: bondPack,
    });

    const makeBattleRun = (
      enemies: readonly CreatureInstance[],
      bondCondition: NonNullable<RunState['battle']>['pactFactors']['bondCondition'],
      conditionMet: boolean,
      extra?: Partial<NonNullable<RunState['battle']>>,
    ): RunState => ({
      ...baseRun,
      phase: 'battle',
      battle: {
        turn: 2,
        encounterId: 'enc_bond_progress',
        enemies,
        enemyIntents: [],
        enemyEnrageStacks: 0,
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        skillCooldowns: {},
        pactAttempts: 0,
        maxPactAttempts: 3,
        pactTargetUid: enemies[0]?.uid ?? null,
        pactFactors: {
          weakness: enemies[0]?.weakness ?? 0,
          sameClanCount: 0,
          hostility: 10,
          chanceBp: 4500,
          breakdown: {
            baseBp: 5000,
            weaknessBp: 0,
            sameClanBp: 0,
            hostilityPenaltyBp: 500,
          },
          bondCondition,
          conditionMet,
        },
        awaitingAction: 'player',
        isBoss: false,
        ...extra,
      },
    });

    // 1a. Independent brokenEnemyUids: front broken vs back untouched
    const shieldFrontBroken = makeBattleRun(
      [
        makeEnemy('e_front', 'foe_shield_front', 'front', { shield: 0 }),
        makeEnemy('e_back', 'foe_shield_back', 'back', { shield: 12 }),
      ],
      { kind: 'shield_broken' },
      true,
      { enemyShieldBroken: true, brokenEnemyUids: ['e_front'] },
    );
    const shieldFrontVm = projectRunStateToViewModel(shieldFrontBroken, { content: bondPack });
    expect(shieldFrontVm.battle?.foes[0]?.bondStatusBadge).toEqual({ label: '破盾✓', met: true });
    expect(shieldFrontVm.battle?.foes[1]?.bondStatusBadge).toEqual({ label: '待破盾', met: false });
    expect(shieldFrontVm.battle?.binding?.bondConditionLabel).toBe('需先击破其护盾');
    expect(shieldFrontVm.battle?.binding?.bondConditionProgress).toBeNull();

    // 1b. Vice versa: back broken vs front untouched
    const shieldBackBroken = makeBattleRun(
      [
        makeEnemy('e_front', 'foe_shield_front', 'front', { shield: 12 }),
        makeEnemy('e_back', 'foe_shield_back', 'back', { shield: 0 }),
      ],
      { kind: 'shield_broken' },
      false,
      { enemyShieldBroken: true, brokenEnemyUids: ['e_back'] },
    );
    const shieldBackVm = projectRunStateToViewModel(shieldBackBroken, { content: bondPack });
    expect(shieldBackVm.battle?.foes[0]?.bondStatusBadge).toEqual({ label: '待破盾', met: false });
    expect(shieldBackVm.battle?.foes[1]?.bondStatusBadge).toEqual({ label: '破盾✓', met: true });

    // 2a. Independent enemyAdvantageHitsByUid: front met (2/2) vs back untouched (0/2)
    // Must NOT fall back to battle-wide enemyAdvantageHits === 2 for the untouched back foe!
    const advFrontMet = makeBattleRun(
      [
        makeEnemy('e_front', 'foe_adv_front', 'front'),
        makeEnemy('e_back', 'foe_adv_back', 'back'),
      ],
      { kind: 'advantage_hits', value: 2 },
      true,
      { enemyAdvantageHits: 2, enemyAdvantageHitsByUid: { e_front: 2 } },
    );
    const advFrontVm = projectRunStateToViewModel(advFrontMet, { content: bondPack });
    expect(advFrontVm.battle?.foes[0]?.bondStatusBadge).toEqual({ label: '克制✓', met: true });
    expect(advFrontVm.battle?.foes[1]?.bondStatusBadge).toEqual({ label: '克0/2', met: false });
    expect(advFrontVm.battle?.binding?.bondConditionProgress).toBe('2/2');

    // 2b. Vice versa: back hit once (1/2) while front untouched (0/2)
    const advBackOne = makeBattleRun(
      [
        makeEnemy('e_front', 'foe_adv_front', 'front'),
        makeEnemy('e_back', 'foe_adv_back', 'back'),
      ],
      { kind: 'advantage_hits', value: 2 },
      false,
      { enemyAdvantageHits: 1, enemyAdvantageHitsByUid: { e_back: 1 } },
    );
    const advBackVm = projectRunStateToViewModel(advBackOne, { content: bondPack });
    expect(advBackVm.battle?.foes[0]?.bondStatusBadge).toEqual({ label: '克0/2', met: false });
    expect(advBackVm.battle?.foes[1]?.bondStatusBadge).toEqual({ label: '克1/2', met: false });
    expect(advBackVm.battle?.binding?.bondConditionProgress).toBe('0/2');

    // 2c. Front hit once (1/2) & legacy fallback when per-UID map is omitted
    const advFrontOne = makeBattleRun(
      [
        makeEnemy('e_front', 'foe_adv_front', 'front'),
        makeEnemy('e_plain', 'foe_plain', 'back'),
      ],
      { kind: 'advantage_hits', value: 2 },
      false,
      { enemyAdvantageHits: 1, enemyAdvantageHitsByUid: { e_front: 1 } },
    );
    const advFrontOneVm = projectRunStateToViewModel(advFrontOne, { content: bondPack });
    expect(advFrontOneVm.battle?.foes[0]?.bondStatusBadge).toEqual({ label: '克1/2', met: false });
    expect(advFrontOneVm.battle?.foes[1]?.bondStatusBadge).toBeUndefined();
    expect(advFrontOneVm.battle?.binding?.bondConditionProgress).toBe('1/2');

    const legacyAdv = makeBattleRun(
      [makeEnemy('e_front', 'foe_adv_front', 'front')],
      { kind: 'advantage_hits', value: 2 },
      true,
      { enemyAdvantageHits: 3 },
    );
    const legacyAdvVm = projectRunStateToViewModel(legacyAdv, { content: bondPack });
    expect(legacyAdvVm.battle?.foes[0]?.bondStatusBadge).toEqual({ label: '克制✓', met: true });
    expect(legacyAdvVm.battle?.binding?.bondConditionProgress).toBe('2/2');

    // 3. min_weakness & hp_below_pct progress projection (including exact 50% strict '<' boundary)
    const weakAndHpUnmet = makeBattleRun(
      [
        makeEnemy('e_weak', 'foe_weak_front', 'front', { weakness: 2 }),
        makeEnemy('e_hp', 'foe_hp_back', 'back', { hp: 50, maxHp: 100 }),
      ],
      { kind: 'min_weakness', value: 3 },
      false,
    );
    const weakUnmetVm = projectRunStateToViewModel(weakAndHpUnmet, { content: bondPack });
    expect(weakUnmetVm.battle?.foes[0]?.bondStatusBadge).toEqual({ label: '弱2/3', met: false });
    expect(weakUnmetVm.battle?.foes[1]?.bondStatusBadge).toEqual({ label: '血50%/50%', met: false });
    expect(weakUnmetVm.battle?.binding?.bondConditionProgress).toBe('2/3');

    const weakMetAndHpMet = makeBattleRun(
      [
        makeEnemy('e_hp', 'foe_hp_back', 'front', { hp: 38, maxHp: 100 }),
        makeEnemy('e_weak', 'foe_weak_front', 'back', { weakness: 4 }),
      ],
      { kind: 'hp_below_pct', value: 50 },
      true,
    );
    const hpMetVm = projectRunStateToViewModel(weakMetAndHpMet, { content: bondPack });
    expect(hpMetVm.battle?.foes[0]?.bondStatusBadge).toEqual({ label: '血38%✓', met: true });
    expect(hpMetVm.battle?.foes[1]?.bondStatusBadge).toEqual({ label: '弱4/3✓', met: true });
    expect(hpMetVm.battle?.binding?.bondConditionProgress).toBe('38%');

    // Unmet hp_below_pct on pact target (62% > 50%) & fainted foe omits badge
    const hpUnmet = makeBattleRun(
      [
        makeEnemy('e_hp', 'foe_hp_back', 'front', { hp: 62, maxHp: 100 }),
        makeEnemy('e_dead', 'foe_shield_back', 'back', { hp: 0, maxHp: 100 }),
      ],
      { kind: 'hp_below_pct', value: 50 },
      false,
    );
    const hpUnmetVm = projectRunStateToViewModel(hpUnmet, { content: bondPack });
    expect(hpUnmetVm.battle?.foes[0]?.bondStatusBadge).toEqual({ label: '血62%/50%', met: false });
    expect(hpUnmetVm.battle?.foes[1]?.bondStatusBadge).toBeUndefined();
    expect(hpUnmetVm.battle?.binding?.bondConditionProgress).toBe('62%');

    // Direct helper safety: clear_adds & prototype key ('constructor') safety
    const clearAddsBattle = makeBattleRun(
      [
        makeEnemy('e_boss', 'foe_adds_boss', 'front'),
        makeEnemy('e_add', 'foe_plain', 'back'),
      ],
      { kind: 'clear_adds' },
      false,
    ).battle!;
    expect(
      computeEnemyBondProgress(
        clearAddsBattle.enemies[0]!,
        bondPack.species.find((s) => s.id === 'foe_adds_boss'),
        clearAddsBattle,
      ),
    ).toEqual({ badge: { label: '余1随', met: false }, progress: '余 1 随从' });

    const protoEnemy = makeEnemy('constructor', 'foe_adv_front', 'front');
    expect(
      computeEnemyBondProgress(
        protoEnemy,
        bondPack.species.find((s) => s.id === 'foe_adv_front'),
        {
          enemies: [protoEnemy],
          enemyShieldBroken: false,
          enemyAdvantageHits: 2,
          enemyAdvantageHitsByUid: {},
        },
      ),
    ).toEqual({ badge: { label: '克0/2', met: false }, progress: '0/2' });

    // Live sim step() round-trip: wood advantage hit on front foe increments ONLY front foe's badge & progress
    const liveAdvStart = makeBattleRun(
      [
        makeEnemy('live_e_front', 'foe_adv_front', 'front', { hp: 180, maxHp: 180, shield: 0 }),
        makeEnemy('live_e_back', 'foe_adv_back', 'back', { hp: 180, maxHp: 180, shield: 0 }),
      ],
      { kind: 'advantage_hits', value: 2 },
      false,
    );
    const afterLiveHit1 = step(liveAdvStart, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, bondPack);
    const liveHit1Vm = projectRunStateToViewModel(afterLiveHit1, { content: bondPack });
    expect(liveHit1Vm.battle?.foes[0]?.bondStatusBadge).toEqual({ label: '克1/2', met: false });
    expect(liveHit1Vm.battle?.foes[1]?.bondStatusBadge).toEqual({ label: '克0/2', met: false });
    expect(liveHit1Vm.battle?.binding?.bondConditionProgress).toBe('1/2');
    expect(liveHit1Vm.battle?.binding?.conditionMet).toBe(false);

    const afterLiveHit2 = step(afterLiveHit1, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, bondPack);
    const liveHit2Vm = projectRunStateToViewModel(afterLiveHit2, { content: bondPack });
    expect(liveHit2Vm.battle?.foes[0]?.bondStatusBadge).toEqual({ label: '克制✓', met: true });
    expect(liveHit2Vm.battle?.foes[1]?.bondStatusBadge).toEqual({ label: '克0/2', met: false });
    expect(liveHit2Vm.battle?.binding?.bondConditionProgress).toBe('2/2');
    expect(liveHit2Vm.battle?.binding?.conditionMet).toBe(true);

    // Codex bondHint strings remain untouched
    const advCodexEntry = advFrontVm.codex.entries.find((e) => e.speciesId === 'foe_adv_front');
    expect(advCodexEntry?.bondHint).toBe('需以五行克制命中 2 次');
  });

  it('[X-P2-1] renders live （1/2） bondConditionProgress suffix on HUD .nc-condition-pill without mutating binary pills', () => {
    class MinimalEl {
      public readonly tagName: string;
      public className = '';
      public hidden = false;
      public disabled = false;
      public type = '';
      public title = '';
      public width = 0;
      public height = 0;
      public parentNode: MinimalEl | null = null;
      public readonly style: Record<string, string> = {};
      public readonly dataset: Record<string, string> = {};
      public readonly attributes = new Map<string, string>();
      public readonly children: MinimalEl[] = [];
      public textContent = '';
      public readonly classList = {
        add: (token: string) => this.classList.toggle(token, true),
        remove: (token: string) => this.classList.toggle(token, false),
        toggle: (token: string, force?: boolean): boolean => {
          const tokens = new Set(this.className.split(/\s+/).filter(Boolean));
          const want = force !== undefined ? force : !tokens.has(token);
          if (want) tokens.add(token);
          else tokens.delete(token);
          this.className = Array.from(tokens).join(' ');
          return want;
        },
      };
      constructor(tag: string) {
        this.tagName = tag.toUpperCase();
      }
      public appendChild<T extends MinimalEl>(child: T): T {
        child.parentNode = this;
        this.children.push(child);
        return child;
      }
      public replaceChildren(...nodes: MinimalEl[]): void {
        for (const c of this.children) c.parentNode = null;
        this.children.length = 0;
        for (const n of nodes) this.appendChild(n);
      }
      public remove(): void {
        if (!this.parentNode) return;
        const idx = this.parentNode.children.indexOf(this);
        if (idx >= 0) this.parentNode.children.splice(idx, 1);
        this.parentNode = null;
      }
      public setAttribute(name: string, val: string): void {
        this.attributes.set(name, val);
      }
      public removeAttribute(name: string): void {
        this.attributes.delete(name);
      }
      public addEventListener(): void {}
      public removeEventListener(): void {}
      public getContext(): null {
        return null;
      }
      public findByClass(token: string): MinimalEl | null {
        if (this.className.split(/\s+/).includes(token)) return this;
        for (const child of this.children) {
          const found = child.findByClass(token);
          if (found) return found;
        }
        return null;
      }
    }

    const keys = ['document', 'window', 'Node', 'Element', 'HTMLElement', 'HTMLButtonElement'] as const;
    const prev = new Map<string, PropertyDescriptor | undefined>();
    for (const k of keys) {
      prev.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
    }

    const host = new MinimalEl('div');
    try {
      Object.defineProperty(globalThis, 'Node', { value: MinimalEl, configurable: true, writable: true });
      Object.defineProperty(globalThis, 'Element', { value: MinimalEl, configurable: true, writable: true });
      Object.defineProperty(globalThis, 'HTMLElement', { value: MinimalEl, configurable: true, writable: true });
      Object.defineProperty(globalThis, 'HTMLButtonElement', { value: MinimalEl, configurable: true, writable: true });
      Object.defineProperty(globalThis, 'document', {
        value: {
          createElement: (tag: string) => new MinimalEl(tag),
          addEventListener: () => {},
          removeEventListener: () => {},
        },
        configurable: true,
        writable: true,
      });
      Object.defineProperty(globalThis, 'window', {
        value: {
          innerWidth: 1280,
          innerHeight: 720,
          devicePixelRatio: 1,
          addEventListener: () => {},
          removeEventListener: () => {},
        },
        configurable: true,
        writable: true,
      });

      const hud = mountHud(host as unknown as HTMLElement);
      const baseSnap = createPreviewViewModelSource('battle').getSnapshot();
      const baseBattle = baseSnap.battle!;
      const baseBinding = baseBattle.binding!;

      // Unmet advantage_hits with live progress suffix （1/2）
      hud.update(
        {
          ...baseSnap,
          battle: {
            ...baseBattle,
            binding: {
              ...baseBinding,
              bondConditionLabel: '需以五行克制命中 2 次',
              bondConditionProgress: '1/2',
              conditionMet: false,
            },
          },
        },
        { isPreview: false },
      );
      const pill = host.findByClass('nc-condition-pill');
      expect(pill?.hidden).toBe(false);
      expect(pill?.className).toContain('nc-condition-pill--unmet');
      expect(pill?.textContent).toBe('✕ 未满足：需以五行克制命中 2 次（1/2）');

      // Met min_weakness with live progress suffix （2/2）
      hud.update(
        {
          ...baseSnap,
          battle: {
            ...baseBattle,
            binding: {
              ...baseBinding,
              bondConditionLabel: '目标需叠满 2 层虚弱',
              bondConditionProgress: '2/2',
              conditionMet: true,
            },
          },
        },
        { isPreview: false },
      );
      expect(pill?.className).toContain('nc-condition-pill--met');
      expect(pill?.textContent).toBe('✓ 条件达成：目标需叠满 2 层虚弱（2/2）');

      // Binary shield_broken (progress: null) renders cleanly without empty parentheses
      hud.update(
        {
          ...baseSnap,
          battle: {
            ...baseBattle,
            binding: {
              ...baseBinding,
              bondConditionLabel: '需先击破其护盾',
              bondConditionProgress: null,
              conditionMet: true,
            },
          },
        },
        { isPreview: false },
      );
      expect(pill?.textContent).toBe('✓ 条件达成：需先击破其护盾');

      // No bondCondition hides pill and clears stale text
      hud.update(
        {
          ...baseSnap,
          battle: {
            ...baseBattle,
            binding: {
              ...baseBinding,
              bondConditionLabel: null,
              bondConditionProgress: null,
              conditionMet: true,
            },
          },
        },
        { isPreview: false },
      );
      expect(pill?.hidden).toBe(true);
      expect(pill?.textContent).toBe('');

      hud.destroy();
    } finally {
      for (const k of keys) {
        const desc = prev.get(k);
        if (desc === undefined) Reflect.deleteProperty(globalThis, k);
        else Object.defineProperty(globalThis, k, desc);
      }
    }
  });
});

describe('Isolated preview ViewModel adapter', () => {
  it('parses preview query params strictly and leaves non-preview URLs in live mode', () => {
    expect(parsePreviewScenario('')).toBeNull();
    expect(parsePreviewScenario('?foo=bar')).toBeNull();
    expect(parsePreviewScenario('?preview=unknown')).toBeNull();
    expect(isPreviewEnabled('?seed=123')).toBe(false);

    expect(parsePreviewScenario('?preview=ui')).toBe('dungeon');
    expect(parsePreviewScenario('?preview=dungeon')).toBe('dungeon');
    expect(parsePreviewScenario('?preview=battle')).toBe('battle');
    expect(parsePreviewScenario('?preview=settlement')).toBe('settlement');
    expect(isPreviewEnabled('?preview=battle#top')).toBe(true);
  });

  it('returns frozen static read-only snapshots across all scenarios', () => {
    const dungeonSrc = createPreviewViewModelSource('dungeon');
    expect(dungeonSrc.mode).toBe('preview');
    const dungeonSnap = dungeonSrc.getSnapshot();
    expect(Object.isFrozen(dungeonSnap)).toBe(true);
    expect(Object.isFrozen(dungeonSnap.party)).toBe(true);
    expect(dungeonSnap.phase).toBe('explore');
    expect(dungeonSnap.party.length).toBe(3);

    const battleSnap = createPreviewViewModelSource('battle').getSnapshot();
    expect(battleSnap.phase).toBe('battle');
    expect(battleSnap.battle?.binding?.chancePct).toBe(62);
    expect(battleSnap.battle?.binding?.conditionMet).toBe(true);

    const settlementSnap = createPreviewViewModelSource('settlement').getSnapshot();
    expect(settlementSnap.phase).toBe('victory');
    expect(settlementSnap.settlement?.outcome).toBe('victory');
  });

  it('guards missing statuses/enemyIntents, evaluates stacks costs per selectedTargetIndex, handles insufficient_stacks/status_applied/echo_discharge, and emits empty activeSkills when all allies faint', () => {
    const run = createRun(20261128, {
      starterParty: [{ speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
    });
    const battled = advanceIntoBattleViaBfs(run);
    expect(battled.phase).toBe('battle');
    expect(battled.battle).not.toBeNull();
    if (!battled.battle) {
      throw new Error('Expected battle state');
    }

    // 1. Legacy/corrupt partial RunState missing statuses and enemyIntents never throws
    const partialState = {
      ...battled,
      party: {
        ...battled.party,
        members: battled.party.members.map((m) => ({
          ...m,
          statuses: undefined as unknown as typeof m.statuses,
        })),
      },
      battle: {
        ...battled.battle,
        enemyIntents: undefined as unknown as typeof battled.battle.enemyIntents,
      },
    };
    const partialVm = projectRunStateToViewModel(partialState, { content: CONTENT_PACK });
    expect(partialVm.battle?.enemyIntents).toEqual([]);
    expect(partialVm.party[0]?.statuses ?? []).toEqual([]);

    // 2. cost.type === 'stacks' (corrode_detonate: target corrode x2) accurately flips castable per selectedTargetIndex
    const stackedEnemiesState: RunState = {
      ...battled,
      battle: {
        ...battled.battle,
        enemies: battled.battle.enemies.map((e, i) => ({
          ...e,
          statuses: i === 1 ? [{ id: 'corrode', stacks: 2, duration: 2 }] : [],
        })),
      },
      lastEvents: [
        { type: 'action_ignored', inputType: 'use_skill', reason: 'insufficient_stacks' },
        { type: 'status_applied', targetUid: battled.battle.enemies[0]!.uid, statusId: 'corrode', stacks: 2 },
        {
          type: 'attack_resolved',
          actorUid: battled.party.members[0]!.uid,
          targetUid: battled.battle.enemies[0]!.uid,
          skillId: 'echo_discharge',
          damage: 9,
          relation: 'neutral',
          isCrit: false,
          blockedByShield: 0,
        },
      ],
    };
    const vmTarget0 = projectRunStateToViewModel(stackedEnemiesState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 0,
    });
    const stackSkillDef = CONTENT_PACK.skills.find(
      (s) => s.trigger === 'active' && s.cost.type === 'stacks' && s.cost.from === 'target',
    );
    expect(stackSkillDef).toBeDefined();
    const detSkill0 = vmTarget0.battle?.activeSkills?.find((s) => s.id === stackSkillDef?.id);
    expect(detSkill0?.castable).toBe(false);
    expect(detSkill0?.blockedReason).toContain('「蚀」×2');
    expect(vmTarget0.battle?.recentEvents.some((e) => e.label === '蚀 +2')).toBe(true);
    expect(vmTarget0.battle?.recentEvents.some((e) => e.label === '回声 9')).toBe(true);

    if (battled.battle.enemies.length >= 2) {
      const vmTarget1 = projectRunStateToViewModel(stackedEnemiesState, {
        content: CONTENT_PACK,
        selectedTargetIndex: 1,
      });
      const detSkill1 = vmTarget1.battle?.activeSkills?.find((s) => s.id === stackSkillDef?.id);
      expect(detSkill1?.castable).toBe(true);
    }

    // 3. action_ignored insufficient_stacks produces clear whisper text
    const stacksBlockedVm = projectRunStateToViewModel(
      {
        ...battled,
        lastEvents: [{ type: 'action_ignored', inputType: 'use_skill', reason: 'insufficient_stacks' }],
      },
      { content: CONTENT_PACK },
    );
    expect(stacksBlockedVm.latestEventLine).toContain('状态层数不足');

    // 4. All-fainted party in battle emits explicit activeSkills: [] (never undefined fallback)
    // and non-battle phase with stale battle object returns battle: null
    const allDeadVm = projectRunStateToViewModel(
      {
        ...battled,
        party: {
          ...battled.party,
          members: battled.party.members.map((m) => ({ ...m, hp: 0 })),
        },
      },
      { content: CONTENT_PACK },
    );
    expect(allDeadVm.battle?.activeSkills).toEqual([]);

    const staleGameoverVm = projectRunStateToViewModel(
      { ...battled, phase: 'gameover' },
      { content: CONTENT_PACK },
    );
    expect(staleGameoverVm.battle).toBeNull();

    // Defensive projection under malformed lastEvents (to:null / pos:null / null element) must never throw
    const malformedEventsRun = {
      ...battled,
      lastEvents: [
        null,
        { type: 'moved', dir: 'up', from: { x: 1, y: 1 }, to: null, floor: 1 },
        { type: 'shrine_claimed', shrineId: 's1', pos: null },
        { type: 'encounter_moved', encounterId: 'e1', from: { x: 1, y: 1 }, to: null, aiState: 'chasing' },
      ],
    } as unknown as RunState;
    expect(() => projectRunStateToViewModel(malformedEventsRun, { content: CONTENT_PACK })).not.toThrow();
  });
});

describe('UI import boundary and originality redlines', () => {
  it('never deep-imports src/sim internals and contains zero forbidden terms across src/ui/**', () => {
    const forbidden = [
      decodeCodes([112, 111, 107, 101, 109, 111, 110]),
      decodeCodes([112, 111, 107, 233, 109, 111, 110]),
      decodeCodes([112, 111, 107, 101]),
      decodeCodes([112, 111, 99, 107, 101, 116, 32, 109, 111, 110, 115, 116, 101, 114]),
      decodeCodes([31934, 28789, 29699]),
      decodeCodes([22823, 24072, 29699]),
    ];

    const uiFiles = [
      'src/ui/viewModel.ts',
      'src/ui/liveAdapter.ts',
      'src/ui/previewAdapter.ts',
      'src/ui/hud.ts',
      'src/ui/codexModal.ts',
      'src/ui/settlementOverlay.ts',
      'src/ui/styles.css',
    ];

    for (const rel of uiFiles) {
      const text = fs.readFileSync(path.resolve(rel), 'utf8');
      const lower = text.toLowerCase();
      for (const word of forbidden) {
        expect(lower.includes(word)).toBe(false);
      }
      // Enforce public sim entry point boundary (never import ../sim/types, ../sim/rng, etc.)
      expect(text).not.toMatch(/from\s+['"]\.\.\/sim\/(?!index['"])[^'"]+['"]/);
    }
  });
});
