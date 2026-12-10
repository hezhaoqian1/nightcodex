import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  createRun,
  step,
  type Direction,
  type RunState,
  type SimEvent,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

function enterFirstBattle(seed: number): RunState {
  const dirs: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] = [
    { dir: 'right', dx: 1, dy: 0 },
    { dir: 'left', dx: -1, dy: 0 },
    { dir: 'down', dx: 0, dy: 1 },
    { dir: 'up', dx: 0, dy: -1 },
  ];
  let state = createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    content: CONTENT_PACK,
  });
  for (let stepCount = 0; stepCount < 80; stepCount += 1) {
    const d = state.dungeon;
    const enc = d.encounters.find((e) => !e.resolved);
    if (!enc) throw new Error('Expected at least one unresolved encounter');
    const queue: Array<{ x: number; y: number; firstDir: Direction | null }> = [
      { x: d.playerPos.x, y: d.playerPos.y, firstDir: null },
    ];
    const seen = new Set<string>([`${d.playerPos.x},${d.playerPos.y}`]);
    let nextDir: Direction | null = null;
    while (queue.length > 0) {
      const cur = queue.shift()!;
      if (cur.x === enc.pos.x && cur.y === enc.pos.y) {
        nextDir = cur.firstDir;
        break;
      }
      for (const entry of dirs) {
        const nx = cur.x + entry.dx;
        const ny = cur.y + entry.dy;
        const key = `${nx},${ny}`;
        if (
          nx >= 0 &&
          ny >= 0 &&
          nx < d.width &&
          ny < d.height &&
          d.tiles[ny * d.width + nx] !== 'wall' &&
          !seen.has(key)
        ) {
          seen.add(key);
          queue.push({ x: nx, y: ny, firstDir: cur.firstDir ?? entry.dir });
        }
      }
    }
    if (!nextDir) throw new Error('No path to encounter');
    const next = step(state, { type: 'move', dir: nextDir }, CONTENT_PACK);
    if (next.phase === 'battle') {
      return next;
    }
    state = next;
  }
  throw new Error('Failed to enter battle');
}

describe('[R90-Play-2] formatLatestWhisper pact_resolved vs shield_broken priority', () => {
  const baseBattle = enterFirstBattle(9201);
  const allyUid = baseBattle.party.members[baseBattle.party.activeIndex]!.uid;
  const enemy = baseBattle.battle!.enemies[0]!;

  it('preserves 结契成功！ when ally shield_broken follows pact_resolved(succeeded:true) in the same turn', () => {
    const events: readonly SimEvent[] = [
      {
        type: 'pact_attempted',
        speciesId: enemy.speciesId,
        targetUid: enemy.uid,
        chanceBp: 7800,
      },
      {
        type: 'pact_resolved',
        speciesId: enemy.speciesId,
        succeeded: true,
        chanceBp: 7800,
        enraged: false,
      },
      {
        type: 'attack_resolved',
        actorUid: enemy.uid,
        targetUid: allyUid,
        skillId: enemy.skillIds[0]!,
        damage: 8,
        blockedByShield: 4,
        relation: 'neutral',
        isCrit: false,
      },
      { type: 'shield_broken', targetUid: allyUid },
    ];
    const vm = projectRunStateToViewModel(
      { ...baseBattle, tick: 21, lastEvents: events },
      { content: CONTENT_PACK },
    );
    const line = vm.latestEventLine ?? '';
    expect(line).toContain('结契成功！');
    expect(line).not.toContain('护盾碎裂');
    expect(findForbiddenTerm(line)).toBeNull();
  });

  it('preserves 结契未果 when ally shield_broken follows pact_resolved(succeeded:false, enraged:true) in the same turn', () => {
    const events: readonly SimEvent[] = [
      {
        type: 'pact_attempted',
        speciesId: enemy.speciesId,
        targetUid: enemy.uid,
        chanceBp: 3500,
      },
      {
        type: 'pact_resolved',
        speciesId: enemy.speciesId,
        succeeded: false,
        chanceBp: 3500,
        enraged: true,
      },
      {
        type: 'attack_resolved',
        actorUid: enemy.uid,
        targetUid: allyUid,
        skillId: enemy.skillIds[0]!,
        damage: 10,
        blockedByShield: 2,
        relation: 'neutral',
        isCrit: false,
      },
      { type: 'shield_broken', targetUid: allyUid },
    ];
    const vm = projectRunStateToViewModel(
      { ...baseBattle, tick: 22, lastEvents: events },
      { content: CONTENT_PACK },
    );
    const line = vm.latestEventLine ?? '';
    expect(line).toContain('结契未果');
    expect(line).toContain('陷入激怒');
    expect(line).not.toContain('护盾碎裂');
    expect(findForbiddenTerm(line)).toBeNull();
  });

  it('preserves 结契成功！ when enemy shield_broken follows pact_resolved(succeeded:true) in the same turn', () => {
    const events: readonly SimEvent[] = [
      {
        type: 'pact_attempted',
        speciesId: enemy.speciesId,
        targetUid: enemy.uid,
        chanceBp: 6600,
      },
      {
        type: 'pact_resolved',
        speciesId: enemy.speciesId,
        succeeded: true,
        chanceBp: 6600,
        enraged: false,
      },
      { type: 'shield_broken', targetUid: enemy.uid },
    ];
    const vm = projectRunStateToViewModel(
      { ...baseBattle, tick: 23, lastEvents: events },
      { content: CONTENT_PACK },
    );
    const line = vm.latestEventLine ?? '';
    expect(line).toContain('结契成功！');
    expect(line).not.toContain('护盾碎裂');
    expect(findForbiddenTerm(line)).toBeNull();
  });

  it('still surfaces 护盾碎裂！破绽大开 on attack_resolved + shield_broken(enemy) when no pact_resolved occurred', () => {
    const events: readonly SimEvent[] = [
      {
        type: 'attack_resolved',
        actorUid: allyUid,
        targetUid: enemy.uid,
        skillId: baseBattle.party.members[baseBattle.party.activeIndex]!.skillIds[0]!,
        damage: 12,
        blockedByShield: 6,
        relation: 'advantage',
        isCrit: false,
      },
      { type: 'shield_broken', targetUid: enemy.uid },
      { type: 'weakness_applied', targetUid: enemy.uid, stacks: 1, totalWeakness: 1 },
    ];
    const vm = projectRunStateToViewModel(
      { ...baseBattle, tick: 24, lastEvents: events },
      { content: CONTENT_PACK },
    );
    const line = vm.latestEventLine ?? '';
    expect(line).toContain('护盾碎裂！破绽大开');
    expect(findForbiddenTerm(line)).toBeNull();
  });

  it('keeps boss_defeated taking precedence over pact_resolved(succeeded:true)', () => {
    const events: readonly SimEvent[] = [
      {
        type: 'pact_attempted',
        speciesId: 'corrode_fume',
        targetUid: 'boss_f3',
        chanceBp: 9000,
      },
      {
        type: 'pact_resolved',
        speciesId: 'corrode_fume',
        succeeded: true,
        chanceBp: 9000,
        enraged: false,
      },
      {
        type: 'boss_defeated',
        bossUid: 'boss_f3',
        archetypeId: 'f3_fume',
        floor: 3,
        finalPhase: 2,
        outcome: 'pacted',
        partyHealAmount: 20,
        relicRewardGranted: false,
      },
    ];
    const vm = projectRunStateToViewModel(
      { ...baseBattle, floor: 3, tick: 25, lastEvents: events },
      { content: CONTENT_PACK },
    );
    const line = vm.latestEventLine ?? '';
    expect(line).toContain('镇守');
    expect(line).toContain('结契归降');
    expect(line).not.toContain('护盾碎裂');
    expect(findForbiddenTerm(line)).toBeNull();
  });

  it('keeps boss_charge_interrupted and boss_phase_changed taking precedence over trailing shield_broken', () => {
    const interruptEvents: readonly SimEvent[] = [
      { type: 'shield_broken', targetUid: 'boss_f3' },
      {
        type: 'boss_charge_interrupted',
        bossUid: 'boss_f3',
        ultimateId: 'fume_blight',
        reason: 'shield_break',
        selfDamage: 24,
        weaknessApplied: 1,
        vulnerableApplied: 1,
        phase: 1,
      },
      { type: 'shield_broken', targetUid: allyUid },
    ];
    const intVm = projectRunStateToViewModel(
      { ...baseBattle, floor: 3, tick: 26, lastEvents: interruptEvents },
      { content: CONTENT_PACK },
    );
    expect(intVm.latestEventLine ?? '').toContain('打断成功！');
    expect(intVm.latestEventLine ?? '').not.toContain('护盾碎裂');

    const pactThenPhaseEvents: readonly SimEvent[] = [
      {
        type: 'pact_resolved',
        speciesId: 'corrode_fume',
        succeeded: false,
        chanceBp: 2500,
        enraged: true,
      },
      {
        type: 'boss_phase_changed',
        bossUid: 'boss_f3',
        archetypeId: 'f3_fume',
        fromPhase: 1,
        toPhase: 2,
        shieldGained: 20,
        spdDelta: 2,
      },
    ];
    const phaseVm = projectRunStateToViewModel(
      { ...baseBattle, floor: 3, tick: 27, lastEvents: pactThenPhaseEvents },
      { content: CONTENT_PACK },
    );
    expect(phaseVm.latestEventLine ?? '').toContain('镇守转入第 2 阶');
  });
});
