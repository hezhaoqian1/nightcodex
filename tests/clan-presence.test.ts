import { describe, expect, it } from 'vitest';
import { mapBattleEventToSfx } from '../src/audio/synth';
import { CONTENT_PACK } from '../src/data/content-pack';
import { BattleVfxDirector } from '../src/render/vfx';
import { loadRunSave, saveRunState } from '../src/save/storage';
import { createRun, stateHash, step, type RunState } from '../src/sim/index';
import { findPath } from '../src/sim/dungeon';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

function deepFreeze<T>(obj: T): T {
  if (obj === null || typeof obj !== 'object') {
    return obj;
  }
  Object.freeze(obj);
  for (const val of Object.values(obj as Record<string, unknown>)) {
    if (val !== null && typeof val === 'object' && !Object.isFrozen(val)) {
      deepFreeze(val);
    }
  }
  return obj;
}

class MemoryStorage {
  public readonly store = new Map<string, string>();
  getItem(k: string): string | null {
    return this.store.get(k) ?? null;
  }
  setItem(k: string, v: string): void {
    this.store.set(k, v);
  }
  removeItem(k: string): void {
    this.store.delete(k);
  }
}

function walkToFirstEncounter(initial: RunState): RunState {
  let state = initial;
  const targetEnc = state.dungeon.encounters.find((e) => !e.resolved);
  if (targetEnc === undefined) {
    throw new Error('Expected at least one unresolved encounter on Floor 1');
  }
  const targetId = targetEnc.id;
  for (let i = 0; i < 80 && state.phase === 'explore'; i += 1) {
    const enc = state.dungeon.encounters.find((e) => e.id === targetId && !e.resolved);
    if (enc === undefined) break;
    const p = findPath(state.dungeon, state.dungeon.playerPos, enc.pos);
    if (p === null || p.length < 2) {
      state = step(state, { type: 'wait' }, CONTENT_PACK);
      continue;
    }
    const next = p[1]!;
    const dx = next.x - state.dungeon.playerPos.x;
    const dy = next.y - state.dungeon.playerPos.y;
    const dir = dx > 0 ? 'right' : dx < 0 ? 'left' : dy > 0 ? 'down' : 'up';
    state = step(state, { type: 'move', dir }, CONTENT_PACK);
  }
  if (state.phase !== 'battle' || state.battle === null) {
    throw new Error('Failed to reach battle encounter');
  }
  return state;
}

describe('4-Clan Combat Presence (corrode / seal / echo / ember)', () => {
  it('emits status_damage on corrode end-of-turn tick, projects corrode_tick VFX & telemetry, and validates save round-trip', () => {
    const base = walkToFirstEncounter(
      createRun(10001, {
        starterParty: [{ speciesId: 'corrode_abyss', affixes: [] }],
        content: CONTENT_PACK,
      }),
    );
    const foe = base.battle!.enemies[0]!;
    const setup: RunState = {
      ...base,
      battle: {
        ...base.battle!,
        enemies: base.battle!.enemies.map((e, i) =>
          i === 0
            ? {
                ...e,
                hp: 120,
                maxHp: 120,
                shield: 0,
                def: 20,
                statuses: [{ id: 'corrode', stacks: 3, duration: 0 }],
              }
            : { ...e, hp: 120, maxHp: 120, shield: 0 },
        ),
      },
    };

    // Before stepping, liveAdapter projects live corrode armor-shred & EOT DoT telemetry
    const preVm = projectRunStateToViewModel(setup, { content: CONTENT_PACK });
    const preFoe = preVm.battle!.foes[0]!;
    expect(preFoe.clanTelemetry?.corrodeStacks).toBe(3);
    expect(preFoe.clanTelemetry?.corrodeDefShred).toBe(4); // rawDef 20 -> effectiveDefInt(20, 3) = 16 => -4 DEF
    expect(preFoe.clanTelemetry?.corrodeEotDamage).toBe(9);

    // Step turn: corrode_spore adds +2 corrode (total 5) then EOT ticks for 5*3 = 15 corrode damage
    const after = step(deepFreeze(setup), { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
    const corrodeDamageEv = after.lastEvents.find(
      (ev) => ev.type === 'status_damage' && ev.statusId === 'corrode' && ev.targetUid === foe.uid,
    );
    expect(corrodeDamageEv).toBeDefined();
    if (corrodeDamageEv?.type === 'status_damage') {
      expect(corrodeDamageEv.damage).toBeGreaterThan(0);
      expect(corrodeDamageEv.stacks).toBeGreaterThanOrEqual(3);
      expect(Number.isInteger(corrodeDamageEv.damage)).toBe(true);
    }

    // ViewModel projects a distinct corrode_tick battle event (never swallowed silently)
    const postVm = projectRunStateToViewModel(after, { content: CONTENT_PACK });
    const tickEvent = postVm.battle?.recentEvents.find((ev) => ev.kind === 'corrode_tick');
    expect(tickEvent).toBeDefined();
    expect(tickEvent?.label).toContain('蚀');

    // Save storage validates and round-trips status_damage cleanly with invariant stateHash
    const storage = new MemoryStorage();
    expect(saveRunState(after, storage, () => 1000).ok).toBe(true);
    const loaded = loadRunSave(storage);
    expect(loaded.status).toBe('ok');
    if (loaded.status === 'ok') {
      expect(stateHash(loaded.data.state)).toBe(stateHash(after));
    }

    // VFX & audio handle corrode_tick cleanly
    const vfx = new BattleVfxDirector();
    vfx.trigger(tickEvent!, { targetPos: { x: 780, y: 312 } });
    expect(vfx.getActiveEffectCount()).toBeGreaterThan(0);
    expect(mapBattleEventToSfx(tickEvent!)).toBe('weakness-add');
  });

  it('projects seal stack telemetry and >=3 slow onto unit plates and turn-order rail slots', () => {
    const base = walkToFirstEncounter(
      createRun(10001, {
        starterParty: [{ speciesId: 'seal_stele', affixes: [] }],
        content: CONTENT_PACK,
      }),
    );
    const setup: RunState = {
      ...base,
      battle: {
        ...base.battle!,
        enemies: base.battle!.enemies.map((e, i) =>
          i === 0
            ? { ...e, spd: 14, statuses: [{ id: 'seal', stacks: 4, duration: 0 }] }
            : e,
        ),
      },
    };
    const vm = projectRunStateToViewModel(setup, { content: CONTENT_PACK });
    const foe = vm.battle!.foes[0]!;
    expect(foe.clanTelemetry?.sealStacks).toBe(4);
    expect(foe.clanTelemetry?.sealSlow).toBe(2); // min(4, 4 - 2) = 2
    expect(foe.spd).toBe(12); // 14 - 2

    const foeRailSlot = vm.battle!.turnOrder?.find((s) => s.instanceId === foe.instanceId);
    expect(foeRailSlot).toBeDefined();
    expect(foeRailSlot?.sealSlow).toBe(2);
  });

  it('projects echo_discharge as dedicated echo_discharge BattleEventKind and tracks echo mark telemetry', () => {
    const base = walkToFirstEncounter(
      createRun(10001, {
        starterParty: [{ speciesId: 'echo_tide', affixes: [] }],
        content: CONTENT_PACK,
      }),
    );
    const setup: RunState = {
      ...base,
      battle: {
        ...base.battle!,
        enemies: base.battle!.enemies.map((e) => ({ ...e, hp: 160, maxHp: 160, shield: 0 })),
      },
    };
    const after = step(deepFreeze(setup), { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
    const vm = projectRunStateToViewModel(after, { content: CONTENT_PACK });

    // Echo discharge is a dedicated BattleEventKind (no longer stripped into generic 'hit')
    const echoEv = vm.battle?.recentEvents.find((ev) => ev.kind === 'echo_discharge');
    expect(echoEv).toBeDefined();
    expect(echoEv?.label).toContain('回声');
    expect(vm.battle!.foes[0]!.clanTelemetry?.echoStacks).toBeGreaterThanOrEqual(2);

    const vfx = new BattleVfxDirector();
    vfx.trigger(echoEv!, { sourcePos: { x: 430, y: 312 }, targetPos: { x: 780, y: 312 } });
    expect(vfx.getActiveEffectCount()).toBeGreaterThan(0);
    expect(mapBattleEventToSfx(echoEv!)).toBe('hit-light');
  });

  it('emits ember_recoil status_damage on hp_pct casts and projects live ember offense boost telemetry', () => {
    const base = walkToFirstEncounter(
      createRun(10001, {
        starterParty: [{ speciesId: 'ember_candle', affixes: [] }],
        content: CONTENT_PACK,
      }),
    );
    const actor = base.party.members[0]!;
    const setup: RunState = {
      ...base,
      party: {
        ...base.party,
        members: base.party.members.map((m, i) =>
          i === 0 ? { ...m, hp: 60, maxHp: 100, shield: 30, statuses: [{ id: 'ember', stacks: 2, duration: 0 }] } : m,
        ),
      },
      battle: {
        ...base.battle!,
        enemies: base.battle!.enemies.map((e) => ({ ...e, hp: 160, maxHp: 160, shield: 0 })),
      },
    };

    // Missing 40% HP => floor(4000 * 2500 / 10000) = 1000 bp (+10%) + 2 ember stacks * 6% (+12%) = +22%
    const preVm = projectRunStateToViewModel(setup, { content: CONTENT_PACK });
    expect(preVm.party[0]!.clanTelemetry?.emberStacks).toBe(2);
    expect(preVm.party[0]!.clanTelemetry?.emberBonusPct).toBe(22);

    // Cast ember_sear (skillIndex 1, 10% hp_pct -> 10 HP self recoil)
    const after = step(deepFreeze(setup), { type: 'use_skill', skillIndex: 1, targetIndex: 0 }, CONTENT_PACK);
    const recoilEv = after.lastEvents.find(
      (ev) => ev.type === 'status_damage' && ev.statusId === 'ember_recoil' && ev.targetUid === actor.uid,
    );
    expect(recoilEv).toBeDefined();
    if (recoilEv?.type === 'status_damage') {
      expect(recoilEv.damage).toBe(10);
      expect(recoilEv.blockedByShield).toBe(0);
      expect(recoilEv.remainingHp).toBe(50);
    }

    const postVm = projectRunStateToViewModel(after, { content: CONTENT_PACK });
    const uiRecoil = postVm.battle?.recentEvents.find((ev) => ev.kind === 'ember_recoil');
    expect(uiRecoil).toBeDefined();
    expect(uiRecoil?.label).toBe('燃血 -10');
    expect(postVm.party[0]!.clanTelemetry?.emberBonusPct).toBeGreaterThan(22);

    const vfx = new BattleVfxDirector();
    vfx.trigger(uiRecoil!, { sourcePos: { x: 430, y: 312 }, targetPos: { x: 430, y: 312 } });
    expect(vfx.getActiveEffectCount()).toBeGreaterThan(0);
    expect(mapBattleEventToSfx(uiRecoil!)).toBe('hit-light');
  });

  it('validates status_damage save corruption boundaries and renders all 4 clan VFX cleanly on Canvas2D', () => {
    const base = walkToFirstEncounter(
      createRun(10001, {
        starterParty: [{ speciesId: 'corrode_abyss', affixes: [] }],
        content: CONTENT_PACK,
      }),
    );
    const storage = new MemoryStorage();
    const checkRejected = (badEvent: unknown, label: string): void => {
      const badState = { ...base, lastEvents: [badEvent] } as unknown as RunState;
      storage.setItem(
        'nightcodex.run.v1',
        JSON.stringify({
          schemaVersion: 1,
          savedAt: 1000,
          stateHash: stateHash(badState),
          state: badState,
        }),
      );
      expect(loadRunSave(storage).status, label).toBe('corrupted');
    };
    checkRejected(
      { type: 'status_damage', targetUid: '', statusId: 'corrode', damage: 3, blockedByShield: 0, remainingHp: 10, stacks: 1 },
      'empty targetUid',
    );
    checkRejected(
      { type: 'status_damage', targetUid: '   ', statusId: 'corrode', damage: 3, blockedByShield: 0, remainingHp: 10, stacks: 1 },
      'whitespace targetUid',
    );
    checkRejected(
      { type: 'status_damage', targetUid: '__proto__', statusId: 'corrode', damage: 3, blockedByShield: 0, remainingHp: 10, stacks: 1 },
      'proto targetUid',
    );
    checkRejected(
      { type: 'status_damage', targetUid: 'constructor', statusId: 'corrode', damage: 3, blockedByShield: 0, remainingHp: 10, stacks: 1 },
      'constructor targetUid',
    );
    checkRejected(
      { type: 'status_damage', targetUid: 'prototype', statusId: 'corrode', damage: 3, blockedByShield: 0, remainingHp: 10, stacks: 1 },
      'prototype targetUid',
    );
    checkRejected(
      { type: 'status_damage', targetUid: 'e0', statusId: 'corrode', damage: 3 },
      'missing required numeric fields',
    );
    checkRejected(
      { type: 'status_damage', targetUid: 'e0', statusId: 'unknown', damage: 3, blockedByShield: 0, remainingHp: 10, stacks: 1 },
      'invalid statusId',
    );
    checkRejected(
      { type: 'status_damage', targetUid: 'e0', statusId: 'corrode', damage: 1.5, blockedByShield: 0, remainingHp: 10, stacks: 1 },
      'float damage',
    );
    checkRejected(
      { type: 'status_damage', targetUid: 'e0', statusId: 'ember_recoil', damage: 4, blockedByShield: 0, remainingHp: 10, stacks: -1 },
      'negative stacks',
    );

    // Non-finite HP & malformed NaN status_damage payloads degrade safely without fabricating bonuses or 'NaN' labels
    const nanState: RunState = {
      ...base,
      party: {
        ...base.party,
        members: base.party.members.map((m, i) =>
          i === 0
            ? { ...m, clan: 'ember' as const, hp: Number.NaN, maxHp: 100, statuses: [{ id: 'ember', stacks: 2, duration: 0 }] }
            : m,
        ),
      },
      lastEvents: [
        {
          type: 'status_damage',
          targetUid: 'e0',
          statusId: 'corrode',
          damage: Number.NaN,
          blockedByShield: Number.NaN,
          remainingHp: 10,
          stacks: Number.NaN,
        },
        {
          type: 'status_damage',
          targetUid: 'p0',
          statusId: 'ember_recoil',
          damage: 0,
          blockedByShield: 5,
          remainingHp: 10,
          stacks: 1,
        },
      ],
    };
    const nanVm = projectRunStateToViewModel(nanState, { content: CONTENT_PACK });
    expect(nanVm.party[0]!.clanTelemetry).toBeUndefined();
    expect(nanVm.battle?.recentEvents).toEqual([]);
    expect(nanVm.latestEventLine).toBeNull();

    // Draw smoke check across all 4 clan stage effects + status apply glyphs
    const vfx = new BattleVfxDirector();
    const events = [
      { id: 'c1', kind: 'corrode_tick' as const, sourceId: null, targetId: 'e0', value: 9, effectiveness: null, label: '蚀 -9' },
      { id: 's1', kind: 'weakness_add' as const, sourceId: null, targetId: 'e0', value: 2, effectiveness: null, label: '印 +2' },
      { id: 'e1', kind: 'echo_discharge' as const, sourceId: 'p0', targetId: 'e0', value: 14, effectiveness: null, label: '回声 14' },
      { id: 'm1', kind: 'ember_recoil' as const, sourceId: 'p0', targetId: 'p0', value: 8, effectiveness: null, label: '燃血 -8' },
      { id: 'c2', kind: 'weakness_add' as const, sourceId: null, targetId: 'e0', value: 2, effectiveness: null, label: '蚀 +2' },
      { id: 'e2', kind: 'weakness_add' as const, sourceId: null, targetId: 'e0', value: 2, effectiveness: null, label: '鸣 +2' },
      { id: 'm2', kind: 'weakness_add' as const, sourceId: null, targetId: 'p0', value: 1, effectiveness: null, label: '烬 +1' },
    ];
    for (const ev of events) {
      vfx.trigger(ev, { sourcePos: { x: 430, y: 312 }, targetPos: { x: 780, y: 312 } });
    }
    expect(vfx.getActiveEffectCount()).toBeGreaterThan(0);

    const noop = (): void => {};
    const mockCtx = {
      save: noop,
      restore: noop,
      translate: noop,
      rotate: noop,
      scale: noop,
      beginPath: noop,
      closePath: noop,
      moveTo: noop,
      lineTo: noop,
      arc: noop,
      fill: noop,
      stroke: noop,
      fillRect: noop,
      strokeRect: noop,
      fillText: noop,
      strokeText: noop,
      setLineDash: noop,
      measureText: (txt: string) => ({ width: txt.length * 10 }),
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      miterLimit: 10,
      globalAlpha: 1,
      font: '',
      textAlign: 'left',
      textBaseline: 'alphabetic',
    } as unknown as CanvasRenderingContext2D;

    vfx.update(0.06);
    expect(() => vfx.draw(mockCtx, 1280, 720)).not.toThrow();
    vfx.update(0.8);
    expect(vfx.getActiveEffectCount()).toBe(0);
  });
});
