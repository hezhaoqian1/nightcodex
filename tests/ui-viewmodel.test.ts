import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  createRun,
  step,
  type ContentPack,
  type Direction,
  type DungeonFloor,
  type Point,
  type RunState,
} from '../src/sim/index';
import {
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
        expect(['attack', 'sweep']).toContain(intent.kind);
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

    const stacksSkill = CONTENT_PACK.skills.find(
      (s) => s.trigger === 'active' && s.cost.type === 'stacks',
    );
    expect(stacksSkill).toBeDefined();
    if (!stacksSkill) {
      return;
    }

    const withStatuses: RunState = {
      ...battled,
      party: {
        ...battled.party,
        members: [
          {
            ...battled.party.members[0],
            skillIds: [stacksSkill.id],
            statuses: [
              { id: 'ember', stacks: 3, duration: 2 },
              { id: 'charge_lock', stacks: 1, duration: 1 },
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
      },
      lastEvents: [
        {
          type: 'status_applied',
          targetUid: battled.battle.enemies[0].uid,
          statusId: 'corrode',
          stacks: 2,
        },
      ],
    };

    const vm = projectRunStateToViewModel(withStatuses, { content: CONTENT_PACK });
    expect(vm.party[0]?.statuses).toEqual([
      { id: 'ember', shortLabel: '烬', stacks: 3, duration: 2, tone: 'ember' },
      { id: 'charge_lock', shortLabel: '封能', stacks: 1, duration: 1, tone: 'debuff' },
      { id: 'constructor', shortLabel: 'constructor', stacks: 2, duration: 1, tone: 'debuff' },
    ]);
    expect(vm.battle?.foes[0]?.statuses).toEqual([
      { id: 'corrode', shortLabel: '蚀', stacks: 2, duration: 3, tone: 'corrode' },
      { id: 'vulnerable', shortLabel: '易伤', stacks: 1, duration: 2, tone: 'debuff' },
    ]);
    expect(vm.battle?.activeSkills?.[0]?.costTag).toMatch(/×\d+$/);
    expect(vm.latestEventLine).toContain('施加「蚀」×2');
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
    expect(detSkill0?.blockedReason).toContain('蚀×2');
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
