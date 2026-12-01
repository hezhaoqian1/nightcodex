import { describe, expect, it, vi } from 'vitest';

import { CONTENT_PACK } from '../src/data/content-pack';
import {
  loadRunSave,
  saveRunState,
  type StorageLike,
} from '../src/save/storage';
import { mountEliteTrialAndSynergyOverlay } from '../src/scenes/eliteTrialAndSynergyOverlay';
import {
  applyCorrodeEndOfTurn,
  addStatusStacks,
  clearBattleStatuses,
  decayTransientStatuses,
  effectiveUnitSpd,
  getStatusStacks,
  setStatusStacks,
} from '../src/sim/battle/statuses';
import * as simApi from '../src/sim/index';
import {
  createRun,
  stateHash,
  step,
  type CreatureInstance,
  type Direction,
  type Point,
  type RunState,
} from '../src/sim/index';

class MemoryStorage implements StorageLike {
  private readonly store = new Map<string, string>();
  getItem(key: string): string | null {
    return this.store.has(key) ? this.store.get(key)! : null;
  }
  setItem(key: string, value: string): void {
    this.store.set(key, value);
  }
  removeItem(key: string): void {
    this.store.delete(key);
  }
}

const KNOWN_SPECIES_SET = new Set(CONTENT_PACK.species.map((s) => s.id));
const FALLBACK_PLACEHOLDER_SPECIES = new Set([
  'wild_corrode_01',
  'wild_seal_01',
  'wild_echo_01',
  'wild_ember_01',
  'boss_ruin_warden',
]);

function makeBattleRun(
  members: readonly CreatureInstance[],
  activeIndex: number,
  extra?: Partial<RunState>,
): RunState {
  const base = createRun(42, {
    starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
    maxFloors: 5,
    content: CONTENT_PACK,
  });
  const enemyTemplate = createRun(77, {
    starterParty: [{ speciesId: 'ember_candle' }],
    maxFloors: 5,
    content: CONTENT_PACK,
  }).party.members[0]!;
  const enemy: CreatureInstance = {
    ...enemyTemplate,
    uid: 'enemy_r38_0',
    hp: 40,
    maxHp: 40,
    shield: 0,
    weakness: 5,
    hostility: 0,
    row: 'front',
    statuses: [],
  };
  return {
    ...base,
    ...extra,
    phase: 'battle',
    party: {
      ...base.party,
      activeIndex,
      members,
    },
    battle: {
      encounterId: base.dungeon.encounters[0]?.id ?? 'enc_r38_0',
      isBoss: false,
      turn: 1,
      awaitingAction: 'player',
      enemies: [enemy],
      enemyIntents: [
        {
          actorUid: enemy.uid,
          skillId: enemy.skillIds[0] ?? 'basic_strike',
          targetSide: 'player',
          targetRow: 'front',
          estimatedDamage: 8,
        },
      ],
      pactAttempts: 0,
      maxPactAttempts: 3,
      pactTargetUid: enemy.uid,
      pactFactors: {
        weakness: 5,
        sameClanCount: 0,
        hostility: 0,
        chanceBp: 9500,
        breakdown: {
          baseBp: 5000,
          weaknessBp: 4000,
          sameClanBp: 0,
          hostilityPenaltyBp: 0,
          bonusBp: 0,
        },
        bondCondition: null,
        conditionMet: true,
      },
      enemyShieldBroken: true,
      enemyAdvantageHits: 0,
      enemyEnrageStacks: 0,
      skillCooldowns: {},
    },
  };
}

function descendFloor(state: RunState): RunState {
  const unlockedEncounters = state.dungeon.encounters.map((enc) =>
    enc.tier === 'boss' ? { ...enc, resolved: true } : enc,
  );
  const onStairs: RunState = {
    ...state,
    dungeon: {
      ...state.dungeon,
      playerPos: { ...state.dungeon.stairsPos },
      stairsUnlocked: true,
      encounters: unlockedEncounters,
    },
  };
  const next = step(onStairs, { type: 'descend' }, CONTENT_PACK);
  expect(next.floor).toBe(state.floor + 1);
  return next;
}

function findNextStepToward(state: RunState, goal: Point): Direction | null {
  const { width, height, tiles, playerPos } = state.dungeon;
  if (playerPos.x === goal.x && playerPos.y === goal.y) return null;
  const dirs: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] = [
    { dir: 'up', dx: 0, dy: -1 },
    { dir: 'right', dx: 1, dy: 0 },
    { dir: 'down', dx: 0, dy: 1 },
    { dir: 'left', dx: -1, dy: 0 },
  ];
  const visited = new Set<number>([playerPos.y * width + playerPos.x]);
  const queue: Array<{ x: number; y: number; firstDir: Direction }> = [];
  for (const d of dirs) {
    const nx = playerPos.x + d.dx;
    const ny = playerPos.y + d.dy;
    if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
    const idx = ny * width + nx;
    if (tiles[idx] === 'wall') continue;
    if (nx === goal.x && ny === goal.y) return d.dir;
    visited.add(idx);
    queue.push({ x: nx, y: ny, firstDir: d.dir });
  }
  let head = 0;
  while (head < queue.length) {
    const cur = queue[head++]!;
    for (const d of dirs) {
      const nx = cur.x + d.dx;
      const ny = cur.y + d.dy;
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
      const idx = ny * width + nx;
      if (visited.has(idx) || tiles[idx] === 'wall') continue;
      if (nx === goal.x && ny === goal.y) return cur.firstDir;
      visited.add(idx);
      queue.push({ x: nx, y: ny, firstDir: cur.firstDir });
    }
  }
  return null;
}

function walkIntoBattle(start: RunState, targetTier: 'common' | 'boss'): RunState {
  let cur = start;
  for (let i = 0; i < 200 && cur.phase === 'explore'; i += 1) {
    // Clear any modal node that might block movement (sanctuary/vault/altar/eliteTrial)
    if (cur.pendingSanctuaryId) {
      cur = step(cur, { type: 'choose_sanctuary', choice: 'leave' }, CONTENT_PACK);
      continue;
    }
    if (cur.pendingVaultId) {
      cur = step(cur, { type: 'choose_vault', choice: 'leave' }, CONTENT_PACK);
      continue;
    }
    if (cur.pendingAltarId) {
      cur = step(cur, { type: 'choose_altar', choice: 'leave' }, CONTENT_PACK);
      continue;
    }
    if (cur.pendingEliteTrialId) {
      cur = step(cur, { type: 'choose_elite_trial', choice: 'leave' }, CONTENT_PACK);
      continue;
    }
    const enc =
      cur.dungeon.encounters.find((e) => !e.resolved && e.tier === targetTier) ??
      cur.dungeon.encounters.find((e) => !e.resolved);
    if (!enc) break;
    const dir = findNextStepToward(cur, enc.pos);
    if (!dir) break;
    cur = step(cur, { type: 'move', dir }, CONTENT_PACK);
  }
  return cur;
}

class OverlayMockEl {
  readonly tagName: string;
  readonly children: OverlayMockEl[] = [];
  readonly attributes = new Map<string, string>();
  readonly style: Record<string, string> = {};
  readonly listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  className = '';
  textContent = '';
  hidden = false;
  type = '';
  parentElement: OverlayMockEl | null = null;
  ownerDocument: OverlayMockDoc;
  focusCount = 0;

  constructor(tag: string, ownerDocument: OverlayMockDoc) {
    this.tagName = tag.toUpperCase();
    this.ownerDocument = ownerDocument;
  }
  get parentNode(): OverlayMockEl | null {
    return this.parentElement;
  }
  appendChild(child: OverlayMockEl): OverlayMockEl {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  removeChild(child: OverlayMockEl): OverlayMockEl {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentElement = null;
    }
    return child;
  }
  remove(): void {
    this.parentElement?.removeChild(this);
  }
  setAttribute(k: string, v: string): void {
    this.attributes.set(k, v);
  }
  getAttribute(k: string): string | null {
    return this.attributes.get(k) ?? null;
  }
  addEventListener(type: string, fn: (...args: unknown[]) => void): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(fn);
  }
  removeEventListener(type: string, fn: (...args: unknown[]) => void): void {
    this.listeners.get(type)?.delete(fn);
  }
  focus(): void {
    this.focusCount += 1;
    this.ownerDocument.activeElement = this;
  }
}

interface OverlayMockWin {
  addEventListener: (type: string, fn: (ev: KeyboardEvent) => void, capture?: boolean) => void;
  removeEventListener: (type: string, fn: (ev: KeyboardEvent) => void, capture?: boolean) => void;
  dispatchKeyDown: (ev: KeyboardEvent) => void;
}

interface OverlayMockDoc {
  defaultView: OverlayMockWin;
  activeElement: OverlayMockEl | null;
  createElement: (tag: string) => OverlayMockEl;
}

function createOverlayDomHarness() {
  const captureListeners: Array<(ev: KeyboardEvent) => void> = [];
  const win: OverlayMockWin = {
    addEventListener(type, fn) {
      if (type === 'keydown' && !captureListeners.includes(fn)) {
        captureListeners.push(fn);
      }
    },
    removeEventListener(type, fn) {
      if (type === 'keydown') {
        const idx = captureListeners.indexOf(fn);
        if (idx >= 0) captureListeners.splice(idx, 1);
      }
    },
    dispatchKeyDown(ev) {
      for (const fn of [...captureListeners]) {
        fn(ev);
      }
    },
  };
  const doc: OverlayMockDoc = {
    defaultView: win,
    activeElement: null,
    createElement(tag: string) {
      return new OverlayMockEl(tag, doc);
    },
  };
  const host = new OverlayMockEl('div', doc);
  return { host, doc, win };
}

describe('R38 RedTeam Deep Quality Audit Fixes (mon-core)', () => {
  it('[R38-1] handles mixed null/sparse party.members ([null, living] & [living, null]) across explore/battle without throwing TypeError', () => {
    const base = createRun(42, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const livingA = base.party.members[0]!;
    const livingB = base.party.members[1]!;

    // 1. Explore switch_active on [null, living] and [living, null]
    const exploreNullLead: RunState = {
      ...base,
      party: {
        ...base.party,
        activeIndex: 0,
        members: [null as unknown as CreatureInstance, livingA],
      },
    };
    const switchedToLiving = step(exploreNullLead, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(switchedToLiving.party.activeIndex).toBe(1);

    const switchBackToNull = step(switchedToLiving, { type: 'switch_active', memberIndex: 0 }, CONTENT_PACK);
    expect(switchBackToNull.lastEvents[0]).toMatchObject({
      type: 'action_ignored',
      reason: 'member_fainted',
    });

    const exploreNullBench: RunState = {
      ...base,
      party: {
        ...base.party,
        activeIndex: 0,
        members: [livingA, null as unknown as CreatureInstance],
      },
    };
    const switchToNullBench = step(exploreNullBench, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(switchToNullBench.lastEvents[0]).toMatchObject({
      type: 'action_ignored',
      reason: 'member_fainted',
    });

    // 2. Battle use_skill on [null, living] (activeIndex=0 and activeIndex=1) & [living, null]
    const battleNullActive = makeBattleRun([null as unknown as CreatureInstance, livingA], 0);
    const skillNullActive = step(battleNullActive, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    expect(skillNullActive.lastEvents[0]).toMatchObject({
      type: 'action_ignored',
      reason: 'no_active_creature',
    });

    const battleNullSlot0Active1 = makeBattleRun(
      [null as unknown as CreatureInstance, { ...livingA, row: 'front' }],
      1,
    );
    expect(() =>
      step(battleNullSlot0Active1, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK),
    ).not.toThrow();

    const battleLivingNull = makeBattleRun([livingA, null as unknown as CreatureInstance], 0);
    expect(() =>
      step(battleLivingNull, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK),
    ).not.toThrow();

    // 3. Battle attempt_pact on [null, living] & [living, null]
    const pactNullActive = step(battleNullActive, { type: 'attempt_pact', targetIndex: 0 }, CONTENT_PACK);
    expect(pactNullActive.lastEvents[0]).toMatchObject({
      type: 'action_ignored',
      reason: 'no_active_creature',
    });
    expect(() =>
      step(battleLivingNull, { type: 'attempt_pact', targetIndex: 0 }, CONTENT_PACK),
    ).not.toThrow();
    expect(() =>
      step(battleNullSlot0Active1, { type: 'attempt_pact', targetIndex: 0 }, CONTENT_PACK),
    ).not.toThrow();

    // 4. Battle switch_active (forced from null active & voluntary across sparse null slot)
    const forcedSwitchRes = step(battleNullActive, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(forcedSwitchRes.phase).toBe('battle');
    expect(forcedSwitchRes.party.members[forcedSwitchRes.party.activeIndex]?.hp).toBeGreaterThan(0);

    const battleSparseThree = makeBattleRun(
      [livingA, null as unknown as CreatureInstance, { ...livingB, row: 'back' }],
      0,
    );
    const voluntarySwitchRes = step(battleSparseThree, { type: 'switch_active', memberIndex: 2 }, CONTENT_PACK);
    expect(['battle', 'explore', 'gameover']).toContain(voluntarySwitchRes.phase);

    // 5. Battle flee on [null, living] & [living, null]
    const fledNullLead = step(battleNullActive, { type: 'flee' }, CONTENT_PACK);
    expect(fledNullLead.phase).toBe('explore');
    expect(fledNullLead.party.members.some((m) => m != null && m.hp > 0)).toBe(true);

    const fledLivingNull = step(battleLivingNull, { type: 'flee' }, CONTENT_PACK);
    expect(fledLivingNull.phase).toBe('explore');
    expect(fledLivingNull.party.members.some((m) => m != null && m.hp > 0)).toBe(true);

    // 6. clearBattleStatuses null safety & simApi export surface invariant
    expect(() => clearBattleStatuses(null as unknown as CreatureInstance)).not.toThrow();
    expect(Object.keys(simApi).sort()).toEqual(['createRun', 'stateHash', 'step']);
  });

  it('[R38-2] handles malformed creature objects ({}, missing skillIds/statuses, whitespace speciesId) without crashing or emitting unsaveable state', () => {
    const base = createRun(42, {
      starterParty: [{ speciesId: 'echo_eave' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const validLead = base.party.members[0]!;

    const malformedCases: readonly { readonly label: string; readonly members: readonly CreatureInstance[] }[] = [
      { label: 'empty object {}', members: [{} as CreatureInstance] },
      { label: 'whitespace speciesId', members: [{ ...validLead, speciesId: '   ' }] },
      { label: 'empty speciesId', members: [{ ...validLead, speciesId: '' }] },
      { label: 'unsafe prototype speciesId', members: [{ ...validLead, speciesId: '__proto__' }] },
      { label: 'missing skillIds', members: [{ ...validLead, skillIds: undefined as unknown as readonly string[] }] },
      { label: 'missing affixes', members: [{ ...validLead, affixes: undefined as unknown as readonly string[] }] },
      { label: 'non-positive maxHp', members: [{ ...validLead, maxHp: 0, hp: 0 }] },
    ];

    for (let i = 0; i < malformedCases.length; i += 1) {
      const tc = malformedCases[i]!;
      const malformedState: RunState = {
        ...base,
        party: { ...base.party, activeIndex: 0, members: tc.members },
      };
      const restarted = step(malformedState, { type: 'restart', seed: 500 + i }, CONTENT_PACK);
      expect(restarted.phase, tc.label).toBe('explore');
      expect(restarted.party.members.length, tc.label).toBeGreaterThanOrEqual(1);
      const lead = restarted.party.members[0]!;
      expect(lead.speciesId.trim().length, tc.label).toBeGreaterThan(0);
      expect(KNOWN_SPECIES_SET.has(lead.speciesId), tc.label).toBe(true);

      const storage = new MemoryStorage();
      const saveRes = saveRunState(restarted, storage);
      expect(saveRes, `${tc.label}: saveRunState`).toEqual({ ok: true });
      const loadRes = loadRunSave(storage);
      expect(loadRes.status, `${tc.label}: loadRunSave`).toBe('ok');
    }

    // Mixed valid + malformed members on restart: retains valid member, discards malformed entries, remains saveable
    const mixedState: RunState = {
      ...base,
      party: {
        ...base.party,
        activeIndex: 0,
        members: [
          validLead,
          {} as CreatureInstance,
          { ...validLead, speciesId: '   ' },
        ],
      },
    };
    const restartedMixed = step(mixedState, { type: 'restart', seed: 601 }, CONTENT_PACK);
    expect(restartedMixed.party.members.length).toBe(1);
    expect(restartedMixed.party.members[0]!.speciesId).toBe(validLead.speciesId);
    expect(saveRunState(restartedMixed, new MemoryStorage())).toEqual({ ok: true });

    // Battle use_skill on malformed creature missing skillIds and statuses must not throw
    const missingArraysCreature: CreatureInstance = {
      ...validLead,
      skillIds: undefined as unknown as readonly string[],
      statuses: undefined as unknown as readonly CreatureInstance['statuses'][number][],
      affixes: undefined as unknown as readonly string[],
    };
    const malformedBattle = makeBattleRun([missingArraysCreature], 0);
    expect(() =>
      step(malformedBattle, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK),
    ).not.toThrow();

    // Direct status helper safety on null and missing statuses
    expect(getStatusStacks(null as unknown as CreatureInstance, 'corrode')).toBe(0);
    expect(getStatusStacks(missingArraysCreature, 'corrode')).toBe(0);
    expect(() => setStatusStacks(null as unknown as CreatureInstance, 'corrode', 2)).not.toThrow();
    expect(() => setStatusStacks(missingArraysCreature, 'corrode', 2)).not.toThrow();
    expect(() => addStatusStacks(null as unknown as CreatureInstance, 'corrode', 1)).not.toThrow();
    expect(() => addStatusStacks(missingArraysCreature, 'corrode', 1)).not.toThrow();
    expect(() => decayTransientStatuses(null as unknown as CreatureInstance)).not.toThrow();
    expect(() => decayTransientStatuses(missingArraysCreature)).not.toThrow();
    expect(() => clearBattleStatuses(missingArraysCreature)).not.toThrow();
    expect(() => applyCorrodeEndOfTurn(null as unknown as CreatureInstance, 'player')).not.toThrow();
    expect(() => applyCorrodeEndOfTurn(missingArraysCreature, 'player')).not.toThrow();
    expect(effectiveUnitSpd(null as unknown as CreatureInstance)).toBe(1);
    expect(effectiveUnitSpd(missingArraysCreature)).toBeGreaterThanOrEqual(1);
  });

  it('[R38-3] clamps Floor 6+ encounter pools to maxEncounterFloor (no placeholder species), passes saveRunState/loadRunSave on Floor 6 & 8, and preserves 1-5 floor determinism', () => {
    // A. Default maxFloors (= 6) run descending from Floor 1 -> Floor 6
    let runDefault = createRun(42, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      floorThemeMode: true,
      dedupeFloorEncounters: true,
      sanctuaryMode: true,
      vaultMode: true,
      altarMode: true,
      eliteTrialMode: true,
      secretRoomMode: true,
      trapMode: true,
    });
    expect(runDefault.maxFloors).toBe(6);

    // Track Floors 1..5 encounter validity
    for (let f = 1; f <= 5; f += 1) {
      expect(runDefault.floor).toBe(f);
      expect(runDefault.dungeon.encounters.length).toBeGreaterThan(0);
      for (const enc of runDefault.dungeon.encounters) {
        expect(KNOWN_SPECIES_SET.has(enc.speciesId)).toBe(true);
        expect(FALLBACK_PLACEHOLDER_SPECIES.has(enc.speciesId)).toBe(false);
      }
      runDefault = descendFloor(runDefault);
    }

    // Now on Floor 6 (default maxFloors = 6, boss floor!)
    expect(runDefault.floor).toBe(6);
    expect(runDefault.dungeon.isBossFloor).toBe(true);
    expect(runDefault.dungeon.encounters.length).toBeGreaterThan(0);
    expect(runDefault.dungeon.encounters.some((e) => e.tier === 'boss')).toBe(true);
    for (const enc of runDefault.dungeon.encounters) {
      expect(KNOWN_SPECIES_SET.has(enc.speciesId), `F6 encounter ${enc.id} (${enc.speciesId})`).toBe(true);
      expect(FALLBACK_PLACEHOLDER_SPECIES.has(enc.speciesId), `F6 placeholder ${enc.speciesId}`).toBe(false);
    }

    const storageF6 = new MemoryStorage();
    const saveF6 = saveRunState(runDefault, storageF6);
    expect(saveF6).toEqual({ ok: true });
    const loadF6 = loadRunSave(storageF6);
    expect(loadF6.status).toBe('ok');
    if (loadF6.status === 'ok') {
      expect(loadF6.data.state.floor).toBe(6);
      expect(stateHash(loadF6.data.state)).toBe(stateHash(runDefault));
    }

    // Real Floor 6 in-battle save/load roundtrip (both common/wild encounter AND boss encounter)
    const f6Battle = walkIntoBattle(runDefault, 'boss');
    expect(f6Battle.phase).toBe('battle');
    expect(f6Battle.battle).not.toBeNull();
    expect(f6Battle.battle!.enemies.length).toBeGreaterThanOrEqual(2);
    for (const foe of f6Battle.battle!.enemies) {
      expect(KNOWN_SPECIES_SET.has(foe.speciesId)).toBe(true);
      expect(FALLBACK_PLACEHOLDER_SPECIES.has(foe.speciesId)).toBe(false);
    }
    const storageF6Battle = new MemoryStorage();
    expect(saveRunState(f6Battle, storageF6Battle)).toEqual({ ok: true });
    const loadedF6Battle = loadRunSave(storageF6Battle);
    expect(loadedF6Battle.status).toBe('ok');
    if (loadedF6Battle.status === 'ok') {
      expect(stateHash(loadedF6Battle.data.state)).toBe(stateHash(f6Battle));
    }

    // B. Extended maxFloors = 8 run descending all the way to Floor 8 + save/load roundtrip on Floor 6, 7, 8
    let run8 = createRun(108, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      maxFloors: 8,
      content: CONTENT_PACK,
      floorThemeMode: true,
      dedupeFloorEncounters: true,
    });
    for (let targetFloor = 2; targetFloor <= 8; targetFloor += 1) {
      run8 = descendFloor(run8);
      if (targetFloor >= 6) {
        expect(run8.dungeon.encounters.length).toBeGreaterThan(0);
        for (const enc of run8.dungeon.encounters) {
          expect(KNOWN_SPECIES_SET.has(enc.speciesId), `F${targetFloor} ${enc.speciesId}`).toBe(true);
          expect(FALLBACK_PLACEHOLDER_SPECIES.has(enc.speciesId)).toBe(false);
        }
        const st = new MemoryStorage();
        expect(saveRunState(run8, st), `F${targetFloor} saveRunState`).toEqual({ ok: true });
        const loaded = loadRunSave(st);
        expect(loaded.status, `F${targetFloor} loadRunSave`).toBe('ok');
        if (loaded.status === 'ok') {
          expect(stateHash(loaded.data.state)).toBe(stateHash(run8));
        }
      }
    }
    expect(run8.floor).toBe(8);
    expect(run8.dungeon.isBossFloor).toBe(true);

    // C. Verify Floor 1..5 determinism against identical fresh 5-floor run (zero drift)
    let fiveA = createRun(42, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    let fiveB = createRun(42, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    for (let f = 1; f <= 5; f += 1) {
      expect(stateHash(fiveA)).toBe(stateHash(fiveB));
      if (f < 5) {
        fiveA = descendFloor(fiveA);
        fiveB = descendFloor(fiveB);
      }
    }
  });

  it('[R38-6] consumes event.repeat === true shortcuts in eliteTrialAndSynergyOverlay without leaking or re-triggering choose', () => {
    const { host, doc, win } = createOverlayDomHarness();
    const choices: string[] = [];
    const overlay = mountEliteTrialAndSynergyOverlay(host as unknown as HTMLElement, {
      onChooseEliteTrial: (choice) => choices.push(choice),
    });

    const base = createRun(42, {
      starterParty: [{ speciesId: 'echo_eave' }],
      maxFloors: 5,
      content: CONTENT_PACK,
      eliteTrialMode: true,
    });
    const pendingState: RunState = {
      ...base,
      eliteTrialMode: true,
      pendingEliteTrialId: 'trial_r38_1',
      dungeon: {
        ...base.dungeon,
        eliteTrials: [
          {
            id: 'trial_r38_1',
            pos: { ...base.dungeon.playerPos },
            kind: 'iron_gauntlet',
            rewardKind: 'rare_relic',
            resolved: false,
          },
        ],
      },
    };

    try {
      overlay.update(pendingState, CONTENT_PACK, false);
      expect(overlay.isEliteTrialOpen()).toBe(true);

      const initialFocused = doc.activeElement;
      const repeatCases: readonly { readonly code: string; readonly key: string }[] = [
        { code: 'Digit1', key: '1' },
        { code: 'Digit2', key: '2' },
        { code: 'Digit0', key: '0' },
        { code: 'Escape', key: 'Escape' },
        { code: 'KeyS', key: 's' },
        { code: 'Enter', key: 'Enter' },
        { code: 'Tab', key: 'Tab' },
      ];

      for (const tc of repeatCases) {
        const preventDefault = vi.fn();
        const stopPropagation = vi.fn();
        const stopImmediatePropagation = vi.fn();
        const ev = {
          code: tc.code,
          key: tc.key,
          repeat: true,
          defaultPrevented: false,
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          shiftKey: false,
          isComposing: false,
          target: null,
          preventDefault,
          stopPropagation,
          stopImmediatePropagation,
        } as unknown as KeyboardEvent;

        win.dispatchKeyDown(ev);
        expect(preventDefault, `repeat ${tc.code} preventDefault`).toHaveBeenCalledTimes(1);
        expect(stopPropagation, `repeat ${tc.code} stopPropagation`).toHaveBeenCalledTimes(1);
        expect(stopImmediatePropagation, `repeat ${tc.code} stopImmediatePropagation`).toHaveBeenCalledTimes(1);
      }

      // Repeat events must NOT trigger choose() or toggle focus on Tab
      expect(choices).toEqual([]);
      expect(doc.activeElement).toBe(initialFocused);

      // Non-repeat Tab toggles focus, and non-repeat Digit1 / Escape still invoke choose
      const tabEv = {
        code: 'Tab',
        key: 'Tab',
        repeat: false,
        defaultPrevented: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        isComposing: false,
        target: null,
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
        stopImmediatePropagation: vi.fn(),
      } as unknown as KeyboardEvent;
      win.dispatchKeyDown(tabEv);
      expect(tabEv.preventDefault).toHaveBeenCalledTimes(1);
      expect(doc.activeElement).not.toBe(initialFocused);

      const acceptEv = {
        code: 'Digit1',
        key: '1',
        repeat: false,
        defaultPrevented: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        isComposing: false,
        target: null,
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
        stopImmediatePropagation: vi.fn(),
      } as unknown as KeyboardEvent;
      win.dispatchKeyDown(acceptEv);
      expect(acceptEv.preventDefault).toHaveBeenCalledTimes(1);
      expect(choices).toEqual(['accept']);

      const escEv = {
        code: 'Escape',
        key: 'Escape',
        repeat: false,
        defaultPrevented: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        isComposing: false,
        target: null,
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
        stopImmediatePropagation: vi.fn(),
      } as unknown as KeyboardEvent;
      win.dispatchKeyDown(escEv);
      expect(escEv.preventDefault).toHaveBeenCalledTimes(1);
      expect(choices).toEqual(['accept', 'leave']);
    } finally {
      overlay.destroy();
    }
  });
});
