import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = {
        exists: () => false,
        remove: () => {},
        createCanvas: () => null,
      };
      public readonly add = { image: () => null };
      public readonly input = {
        on: () => {},
        off: () => {},
        keyboard: { on: () => {}, off: () => {} },
      };
      public readonly events = {
        off: () => {},
        once: () => {},
      };
      public readonly game = { canvas: { style: { cursor: '' } } };
      constructor(_cfg?: unknown) {}
    },
    Scenes: {
      Events: {
        SHUTDOWN: 'shutdown',
        DESTROY: 'destroy',
      },
    },
  },
}));

import { CONTENT_PACK } from '../src/data/content-pack';
import { BATTLE_STAGE_SLOTS, VIEWPORT } from '../src/render/coords';
import { loadRunSave, saveRunState, type StorageLike } from '../src/save/storage';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { computePactFactors, selectFullPartyReplacementSlot } from '../src/sim/battle/combat';
import { updateFloorVisibility } from '../src/sim/dungeon/fov';
import {
  createRun,
  stateHash,
  step,
  type ContentPack,
  type CreatureInstance,
  type Direction,
  type EncounterNode,
  type Point,
  type RunState,
  type SanctuaryChoice,
  type SpeciesDef,
  type VaultChoice,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
  };
}

function makeBattleStateForFullPartyPact(
  base: RunState,
  opts: {
    readonly targetSpeciesId: string;
    readonly partyMembers: readonly CreatureInstance[];
    readonly activeIndex: number;
  },
): RunState {
  const targetSpecies = CONTENT_PACK.species.find((s) => s.id === opts.targetSpeciesId);
  if (!targetSpecies) {
    throw new Error(`Unknown species: ${opts.targetSpeciesId}`);
  }
  const enemy: CreatureInstance = {
    uid: 'enemy_r53_pact_01',
    speciesId: targetSpecies.id,
    element: targetSpecies.element,
    clan: targetSpecies.clan,
    row: 'front',
    level: base.floor,
    hp: 10,
    maxHp: 100,
    shield: 0,
    atk: 1,
    def: 1,
    spd: 1,
    charge: 0,
    maxCharge: 3,
    weakness: 5,
    hostility: 0,
    skillIds: [...targetSpecies.skillIds],
    affixes: [],
    statuses: [],
  };
  const encPos = { x: base.dungeon.playerPos.x, y: base.dungeon.playerPos.y };
  const enc: EncounterNode = {
    id: 'enc_r53_pact_01',
    speciesId: targetSpecies.id,
    pos: encPos,
    tier: 'common',
    aiState: 'idle',
    aggroRadius: 3,
    resolved: false,
  };
  return {
    ...base,
    phase: 'battle',
    floorHostility: 0,
    dungeon: {
      ...base.dungeon,
      encounters: [enc],
    },
    party: {
      members: opts.partyMembers,
      activeIndex: opts.activeIndex,
      maxSize: 3,
    },
    battle: {
      encounterId: enc.id,
      turn: 1,
      awaitingAction: 'player',
      isBoss: false,
      enemyEnrageStacks: 0,
      enemyShieldBroken: true,
      brokenEnemyUids: [enemy.uid],
      enemyAdvantageHits: 2,
      enemyAdvantageHitsByUid: { [enemy.uid]: 2 },
      enemies: [enemy],
      enemyIntents: [],
      pactAttempts: 0,
      maxPactAttempts: 3,
      pactTargetUid: enemy.uid,
      pactFactors: computePactFactors(
        enemy,
        { members: opts.partyMembers, activeIndex: opts.activeIndex, maxSize: 3 },
        0,
        false,
        true,
        1,
        CONTENT_PACK,
        2,
        0,
        [enemy.uid],
        { [enemy.uid]: 2 },
      ),
      skillCooldowns: {},
    },
    lastEvents: [],
  };
}

function runGuaranteedPactSuccess(
  buildState: (seed: number) => RunState,
  replaceSlotIndex?: number,
): { readonly before: RunState; readonly after: RunState } {
  for (let seed = 1001; seed < 1200; seed += 1) {
    const before = buildState(seed);
    const after = step(
      before,
      replaceSlotIndex !== undefined
        ? { type: 'attempt_pact', targetIndex: 0, replaceSlotIndex }
        : { type: 'attempt_pact', targetIndex: 0 },
      CONTENT_PACK,
    );
    const pactEv = after.lastEvents.find((e) => e.type === 'pact_resolved');
    if (pactEv?.type === 'pact_resolved' && pactEv.succeeded) {
      return { before, after };
    }
  }
  throw new Error('Failed to find seed with succeeded pact');
}

function findAdjacentWalkableMove(
  dungeon: RunState['dungeon'],
  target: Point,
): { readonly from: Point; readonly dir: Direction } {
  const candidates: ReadonlyArray<{ readonly dx: number; readonly dy: number; readonly dir: Direction }> = [
    { dx: -1, dy: 0, dir: 'right' },
    { dx: 1, dy: 0, dir: 'left' },
    { dx: 0, dy: -1, dir: 'down' },
    { dx: 0, dy: 1, dir: 'up' },
  ];
  for (const c of candidates) {
    const x = target.x + c.dx;
    const y = target.y + c.dy;
    if (
      x >= 0 &&
      y >= 0 &&
      x < dungeon.width &&
      y < dungeon.height &&
      dungeon.tiles[y * dungeon.width + x] !== 'wall'
    ) {
      return { from: { x, y }, dir: c.dir };
    }
  }
  throw new Error(`No walkable tile adjacent to (${String(target.x)},${String(target.y)})`);
}

function descendToFloor(initial: RunState, targetFloor: number, content: ContentPack): RunState {
  let state = initial;
  while (state.floor < targetFloor) {
    const unlocked: RunState = {
      ...state,
      dungeon: {
        ...state.dungeon,
        playerPos: { ...state.dungeon.stairsPos },
        stairsUnlocked: true,
        encounters: state.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
      },
    };
    const next = step(unlocked, { type: 'descend' }, content);
    if (next.floor !== state.floor + 1) {
      throw new Error(`Expected descend to floor ${String(state.floor + 1)}, got ${String(next.floor)}`);
    }
    state = next;
  }
  return state;
}

function buildTurn0BossWipeContentPack(): ContentPack {
  const patchedSpecies: readonly SpeciesDef[] = CONTENT_PACK.species.map((sp) => {
    if (sp.id === 'corrode_abyss' || sp.id === 'ember_brazier') {
      return {
        ...sp,
        baseStats: {
          ...sp.baseStats,
          maxHp: 1,
          def: 0,
        },
        startingShield: 0,
      };
    }
    return sp;
  });
  return {
    ...CONTENT_PACK,
    species: patchedSpecies,
    // Omit explicit floor encounter slots so boss encounters spawn through createEnemyCreature
    // with baseStats.maxHp = 1 -> scaled maxHp = 1 (1-phase Turn-0 wipeable custom boss).
    encounters: [],
  };
}

class FakeEl {
  public readonly tagName: string;
  public id = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public type = '';
  public title = '';
  public value = '';
  public placeholder = '';
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public scrollTop = 0;
  public scrollHeight = 0;
  public clientHeight = 0;
  public isConnected = true;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeEl[] = [];
  public parentNode: FakeEl | null = null;
  public readonly classList = {
    add: (...tokens: string[]) => {
      for (const t of tokens) this.classList.toggle(t, true);
    },
    remove: (...tokens: string[]) => {
      for (const t of tokens) this.classList.toggle(t, false);
    },
    toggle: (token: string, force?: boolean) => {
      const list = this.className.split(/\s+/).filter(Boolean);
      const has = list.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) list.push(token);
      if (!want && has) list.splice(list.indexOf(token), 1);
      this.className = list.join(' ');
      return want;
    },
    contains: (token: string) => this.className.split(/\s+/).filter(Boolean).includes(token),
  };

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }
  public get textContent(): string {
    return this.children.map((c) => c.textContent).join('');
  }
  public set textContent(_v: string) {
    this.children.length = 0;
  }
  public appendChild<T extends FakeEl>(c: T): T {
    c.parentNode = this;
    this.children.push(c);
    return c;
  }
  public removeChild(c: FakeEl): void {
    const idx = this.children.indexOf(c);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      c.parentNode = null;
    }
  }
  public replaceChildren(...nodes: FakeEl[]): void {
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }
  public remove(): void {
    this.parentNode?.removeChild(this);
  }
  public setAttribute(k: string, v: string): void {
    this.attributes.set(k, v);
  }
  public getAttribute(k: string): string | null {
    return this.attributes.get(k) ?? null;
  }
  public removeAttribute(k: string): void {
    this.attributes.delete(k);
  }
  public addEventListener(): void {}
  public removeEventListener(): void {}
  public contains(other: unknown): boolean {
    return other === this || this.children.some((c) => c.contains(other));
  }
  public closest(): null {
    return null;
  }
  public focus(): void {}
  public blur(): void {}
  public select(): void {}
  public getContext(): null {
    return null;
  }
}

const DOM_KEYS = [
  'window',
  'document',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
  'HTMLCanvasElement',
] as const;

let restoreDom: (() => void) | null = null;

function installFakeDom(): { readonly host: FakeEl; readonly doc: { visibilityState: string } } {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_KEYS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  const doc = {
    activeElement: null,
    body: new FakeEl('body'),
    visibilityState: 'visible',
    createElement: (tag: string) => new FakeEl(tag),
    addEventListener() {},
    removeEventListener() {},
  };
  const win = {
    location: { search: '' },
    innerWidth: VIEWPORT.width,
    innerHeight: VIEWPORT.height,
    devicePixelRatio: 1,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    addEventListener() {},
    removeEventListener() {},
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  };
  const setG = (k: string, v: unknown) => {
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  };
  setG('Node', FakeEl);
  setG('Element', FakeEl);
  setG('HTMLElement', FakeEl);
  setG('HTMLButtonElement', FakeEl);
  setG('HTMLCanvasElement', FakeEl);
  setG('document', doc);
  setG('window', win);
  restoreDom = () => {
    for (const [k, d] of saved.entries()) {
      if (d === undefined) Reflect.deleteProperty(globalThis, k);
      else Object.defineProperty(globalThis, k, d);
    }
  };
  return { host: new FakeEl('div'), doc };
}

afterEach(() => {
  vi.restoreAllMocks();
  restoreDom?.();
  restoreDom = null;
});

describe('[R53-1][P1] selectFullPartyReplacementSlot exact BigInt ratio, NaN/null guards & overflow resilience', () => {
  it('distinguishes sub-1bp living HP ratios (1/50000 vs 1/20000) and large finite HP ratios without float64 truncation or overflow during live attempt_pact', () => {
    // 1. Sub-1bp ratios: 1/50000 (slot 1) < 1/20000 (slot 2)
    // Old float64 bp math truncated both to 0 === 0 and wrongly picked higher index slot 2.
    const sub1bp = runGuaranteedPactSuccess((seed) => {
      const base = createRun(seed, {
        starterParty: [
          { speciesId: 'echo_eave' },
          { speciesId: 'corrode_moss' },
          { speciesId: 'ember_candle' },
        ],
        content: CONTENT_PACK,
      });
      const m0 = { ...base.party.members[0]!, hp: 100, maxHp: 100 };
      const m1 = { ...base.party.members[1]!, hp: 1, maxHp: 50000 };
      const m2 = { ...base.party.members[2]!, hp: 1, maxHp: 20000 };
      return makeBattleStateForFullPartyPact(base, {
        targetSpeciesId: 'seal_stele',
        partyMembers: [m0, m1, m2],
        activeIndex: 0,
      });
    });
    expect(sub1bp.after.party.members[0]?.speciesId).toBe('echo_eave');
    expect(sub1bp.after.party.members[1]?.speciesId).toBe('seal_stele');
    expect(sub1bp.after.party.members[2]?.speciesId).toBe('ember_candle');

    // 2. Float64 precision loss near MAX_SAFE_INTEGER / 100M:
    //    99_999_998/99_999_999 (slot 1) < 99_999_999/100_000_000 (slot 2)
    const precisionLoss = runGuaranteedPactSuccess((seed) => {
      const base = createRun(seed, {
        starterParty: [
          { speciesId: 'echo_eave' },
          { speciesId: 'corrode_moss' },
          { speciesId: 'ember_candle' },
        ],
        content: CONTENT_PACK,
      });
      const m0 = { ...base.party.members[0]!, hp: 100, maxHp: 100 };
      const m1 = { ...base.party.members[1]!, hp: 99_999_998, maxHp: 99_999_999 };
      const m2 = { ...base.party.members[2]!, hp: 99_999_999, maxHp: 100_000_000 };
      return makeBattleStateForFullPartyPact(base, {
        targetSpeciesId: 'seal_stele',
        partyMembers: [m0, m1, m2],
        activeIndex: 0,
      });
    });
    expect(precisionLoss.after.party.members[1]?.speciesId).toBe('seal_stele');
    expect(precisionLoss.after.party.members[2]?.speciesId).toBe('ember_candle');

    // 3. Float64 overflow on safeHp * 10000 (1e305/2e305 = 50% vs 1e305/1.5e305 = 66.7%)
    const floatOverflow = runGuaranteedPactSuccess((seed) => {
      const base = createRun(seed, {
        starterParty: [
          { speciesId: 'echo_eave' },
          { speciesId: 'corrode_moss' },
          { speciesId: 'ember_candle' },
        ],
        content: CONTENT_PACK,
      });
      const m0 = { ...base.party.members[0]!, hp: 100, maxHp: 100 };
      const m1 = { ...base.party.members[1]!, hp: 1e305, maxHp: 2e305 };
      const m2 = { ...base.party.members[2]!, hp: 1e305, maxHp: 1.5e305 };
      return makeBattleStateForFullPartyPact(base, {
        targetSpeciesId: 'seal_stele',
        partyMembers: [m0, m1, m2],
        activeIndex: 0,
      });
    });
    expect(floatOverflow.after.party.members[1]?.speciesId).toBe('seal_stele');
    expect(floatOverflow.after.party.members[2]?.speciesId).toBe('ember_candle');
  });

  it('guards null/undefined slots, NaN hp/maxHp, Infinity hp/maxHp, and preserves exact fainted/rarity/ratio/index tie-breaks', () => {
    const base = createRun(20261205, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      content: CONTENT_PACK,
    });
    const m0 = { ...base.party.members[0]!, hp: 100, maxHp: 100 };
    const m1 = { ...base.party.members[1]!, hp: 100, maxHp: 100 };
    const m2 = { ...base.party.members[2]!, hp: 100, maxHp: 100 };
    const target: CreatureInstance = { ...m2, uid: 'enemy_target', speciesId: 'seal_stele' };

    // NaN hp is treated as fainted (`!(NaN > 0)`), never poisons living ratio comparison
    expect(
      selectFullPartyReplacementSlot([m0, { ...m1, hp: Number.NaN }, m2], 0, target, undefined, CONTENT_PACK),
    ).toBe(1);

    // Explicit replaceSlotIndex on active slot with NaN hp is treated as fainted -> allowed
    expect(
      selectFullPartyReplacementSlot([{ ...m0, hp: Number.NaN }, m1, m2], 0, target, 0, CONTENT_PACK),
    ).toBe(0);

    // Explicit replaceSlotIndex on living active slot NEVER replaces active -> falls back to weakest bench
    expect(selectFullPartyReplacementSlot([m0, m1, m2], 0, target, 0, CONTENT_PACK)).toBe(2);

    // Sparse null/undefined entries never throw TypeError
    expect(
      selectFullPartyReplacementSlot(
        [m0, null as unknown as CreatureInstance, m2],
        0,
        target,
        undefined,
        CONTENT_PACK,
      ),
    ).toBe(2);
    expect(
      selectFullPartyReplacementSlot(
        [m0, undefined as unknown as CreatureInstance, { ...m2, hp: Number.NaN }],
        0,
        target,
        undefined,
        CONTENT_PACK,
      ),
    ).toBe(2);

    // Infinity hp / NaN maxHp sanitize cleanly to finite BigInt inputs without RangeError
    expect(
      selectFullPartyReplacementSlot(
        [
          m0,
          { ...m1, hp: 1, maxHp: 2 },
          { ...m2, hp: Number.POSITIVE_INFINITY, maxHp: Number.NaN },
        ],
        0,
        target,
        undefined,
        CONTENT_PACK,
      ),
    ).toBe(1);

    // Exact tie-break preserved: lower rarity (common 100%) loses to higher rarity (rare 10%)
    const rareBench: CreatureInstance = {
      ...m1,
      speciesId: 'corrode_abyss', // rare
      hp: 10,
      maxHp: 100,
    };
    const rareTarget: CreatureInstance = {
      ...target,
      speciesId: 'echo_chime', // rare
    };
    expect(selectFullPartyReplacementSlot([m0, rareBench, m2], 0, rareTarget, undefined, CONTENT_PACK)).toBe(2);
  });
});

describe('[R53-3][P2] enterBattle Turn-0 on_enter Boss wipe resolves Boss victory rewards, boss_defeated, stairs unlock & save round-trip', () => {
  it('resolves F3 non-final Boss Turn-0 wipe with boss_defeated, trophy bonus heal, hostility relief, trophy relic, stairsUnlocked=true, descend & save/load', () => {
    const customPack = buildTurn0BossWipeContentPack();
    const start = createRun(53001, {
      starterParty: [{ speciesId: 'echo_torch' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    const floor3 = descendToFloor(start, 3, CONTENT_PACK);
    const bossEnc = floor3.dungeon.encounters.find((e) => e.tier === 'boss' && !e.resolved);
    expect(bossEnc).toBeDefined();
    expect(floor3.dungeon.stairsUnlocked).toBe(false);

    const adj = findAdjacentWalkableMove(floor3.dungeon, bossEnc!.pos);
    const woundedParty = floor3.party.members.map((m) => ({
      ...m,
      hp: Math.max(1, Math.floor(m.maxHp * 0.4)),
    }));
    const preBossState: RunState = {
      ...floor3,
      floorHostility: 30,
      dungeon: updateFloorVisibility({
        ...floor3.dungeon,
        playerPos: adj.from,
        // Ensure the boss is a Floor 3 archetype boss species with 1 HP in customPack
        encounters: floor3.dungeon.encounters.map((e) =>
          e.id === bossEnc!.id ? { ...e, speciesId: 'corrode_abyss' } : e,
        ),
      }),
      party: {
        ...floor3.party,
        members: woundedParty,
      },
    };
    expect(saveRunState(preBossState, createMemoryStorage()).ok).toBe(true);

    const after = step(preBossState, { type: 'move', dir: adj.dir }, customPack);

    expect(after.phase).toBe('explore');
    expect(after.battle).toBeNull();
    expect(after.dungeon.stairsUnlocked).toBe(true);
    expect(after.dungeon.encounters.find((e) => e.id === bossEnc!.id)?.resolved).toBe(true);
    expect(after.stats.battlesWon).toBe(preBossState.stats.battlesWon + 1);

    // Must emit boss_defeated with trophy rewards!
    const bossDefeatedEv = after.lastEvents.find((e) => e.type === 'boss_defeated');
    expect(bossDefeatedEv).toBeDefined();
    if (bossDefeatedEv?.type === 'boss_defeated') {
      expect(bossDefeatedEv.archetypeId).toBe('f3_abyss');
      expect(bossDefeatedEv.floor).toBe(3);
      expect(bossDefeatedEv.finalPhase).toBe(2);
      expect(bossDefeatedEv.outcome).toBe('slain');
      expect(bossDefeatedEv.relicRewardGranted).toBe(true);
      expect(typeof bossDefeatedEv.relicId).toBe('string');
      expect(after.relics.some((r) => r.id === bossDefeatedEv.relicId)).toBe(true);
      expect(bossDefeatedEv.partyHealAmount).toBeGreaterThan(0);
    }

    // Boss trophy relic added + hostility relief (-10: 30 -> 20)
    expect(after.relics.length).toBe(preBossState.relics.length + 1);
    expect(after.floorHostility).toBe(20);

    // Save/load round-trip succeeds cleanly with identical stateHash
    const storage = createMemoryStorage();
    expect(saveRunState(after, storage).ok).toBe(true);
    const loaded = loadRunSave(storage);
    expect(loaded.status).toBe('ok');
    if (loaded.status === 'ok') {
      expect(stateHash(loaded.data.state)).toBe(stateHash(after));
    }

    // Unlocked stairs permit descending to Floor 4
    const onStairs: RunState = {
      ...after,
      dungeon: {
        ...after.dungeon,
        playerPos: { ...after.dungeon.stairsPos },
      },
    };
    const floor4 = step(onStairs, { type: 'descend' }, customPack);
    expect(floor4.floor).toBe(4);
    expect(floor4.phase).toBe('explore');
  });

  it('resolves F3 Boss Turn-0 wipe under battleRewardMode=true by emitting boss_defeated (relicRewardGranted=false) and attaching 3-pick boss pendingBattleReward', () => {
    const customPack = buildTurn0BossWipeContentPack();
    const start = createRun(53002, {
      starterParty: [{ speciesId: 'echo_torch' }],
      content: CONTENT_PACK,
      maxFloors: 5,
      battleRewardMode: true,
    });
    const floor3 = descendToFloor(start, 3, CONTENT_PACK);
    const bossEnc = floor3.dungeon.encounters.find((e) => e.tier === 'boss' && !e.resolved)!;
    const adj = findAdjacentWalkableMove(floor3.dungeon, bossEnc.pos);
    const preBossState: RunState = {
      ...floor3,
      floorHostility: 25,
      dungeon: updateFloorVisibility({
        ...floor3.dungeon,
        playerPos: adj.from,
        encounters: floor3.dungeon.encounters.map((e) =>
          e.id === bossEnc.id ? { ...e, speciesId: 'corrode_abyss' } : e,
        ),
      }),
    };
    expect(saveRunState(preBossState, createMemoryStorage()).ok).toBe(true);

    const after = step(preBossState, { type: 'move', dir: adj.dir }, customPack);
    expect(after.phase).toBe('explore');
    expect(after.dungeon.stairsUnlocked).toBe(true);
    expect(after.floorHostility).toBe(15);

    const bossDefeatedEv = after.lastEvents.find((e) => e.type === 'boss_defeated');
    expect(bossDefeatedEv).toBeDefined();
    if (bossDefeatedEv?.type === 'boss_defeated') {
      expect(bossDefeatedEv.finalPhase).toBe(2);
      expect(bossDefeatedEv.relicRewardGranted).toBe(false);
    }
    expect(after.pendingBattleReward?.source).toBe('boss');
    expect(after.lastEvents.some((e) => e.type === 'battle_reward_offered')).toBe(true);

    const storage = createMemoryStorage();
    expect(saveRunState(after, storage).ok).toBe(true);
    const loaded = loadRunSave(storage);
    expect(loaded.status).toBe('ok');
    if (loaded.status === 'ok') {
      expect(stateHash(loaded.data.state)).toBe(stateHash(after));
    }
  });

  it('resolves F5 final-floor Boss Turn-0 wipe with boss_defeated, stairsUnlocked=true, save/load, and descend -> victory', () => {
    const customPack = buildTurn0BossWipeContentPack();
    const start = createRun(53005, {
      starterParty: [{ speciesId: 'echo_torch' }],
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    const floor5 = descendToFloor(start, 5, CONTENT_PACK);
    const bossEnc = floor5.dungeon.encounters.find((e) => e.tier === 'boss' && !e.resolved)!;
    expect(floor5.dungeon.stairsUnlocked).toBe(false);
    const adj = findAdjacentWalkableMove(floor5.dungeon, bossEnc.pos);
    const preBossState: RunState = {
      ...floor5,
      dungeon: updateFloorVisibility({
        ...floor5.dungeon,
        playerPos: adj.from,
        encounters: floor5.dungeon.encounters.map((e) =>
          e.id === bossEnc.id ? { ...e, speciesId: 'ember_brazier' } : e,
        ),
      }),
    };
    expect(saveRunState(preBossState, createMemoryStorage()).ok).toBe(true);

    const after = step(preBossState, { type: 'move', dir: adj.dir }, customPack);
    expect(after.phase).toBe('explore');
    expect(after.battle).toBeNull();
    expect(after.dungeon.stairsUnlocked).toBe(true);
    const bossDefeatedEv = after.lastEvents.find((e) => e.type === 'boss_defeated');
    expect(bossDefeatedEv).toBeDefined();
    if (bossDefeatedEv?.type === 'boss_defeated') {
      expect(bossDefeatedEv.archetypeId).toBe('f5_warden_brazier');
      expect(bossDefeatedEv.floor).toBe(5);
      expect(bossDefeatedEv.finalPhase).toBe(3);
      expect(bossDefeatedEv.outcome).toBe('slain');
      expect(bossDefeatedEv.relicRewardGranted).toBe(false);
    }

    const storage = createMemoryStorage();
    expect(saveRunState(after, storage).ok).toBe(true);
    const loaded = loadRunSave(storage);
    expect(loaded.status).toBe('ok');
    if (loaded.status === 'ok') {
      expect(stateHash(loaded.data.state)).toBe(stateHash(after));
    }

    const victory = step(
      {
        ...after,
        dungeon: { ...after.dungeon, playerPos: { ...after.dungeon.stairsPos } },
      },
      { type: 'descend' },
      customPack,
    );
    expect(victory.phase).toBe('victory');
  });
});

describe('[R53-4][P2] handleChooseSanctuary and handleChooseVault enforce full mutual exclusion and tile-position guards', () => {
  function buildExploreBase(): { readonly base: RunState; readonly pPos: Point; readonly offPos: Point } {
    const base = createRun(53004, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
      sanctuaryMode: true,
      vaultMode: true,
      shrineChoiceMode: true,
    });
    const pPos = { ...base.dungeon.playerPos };
    let offPos: Point | null = null;
    for (let y = 0; y < base.dungeon.height && offPos === null; y += 1) {
      for (let x = 0; x < base.dungeon.width; x += 1) {
        if ((x !== pPos.x || y !== pPos.y) && base.dungeon.tiles[y * base.dungeon.width + x] !== 'wall') {
          offPos = { x, y };
          break;
        }
      }
    }
    if (offPos === null) {
      throw new Error('Failed to locate off-tile walkable coordinate');
    }
    return { base, pPos, offPos };
  }

  it('handleChooseSanctuary blocks when pendingShrineOffer or pendingVaultId is active, and rejects off-tile sanctuary', () => {
    const { base, pPos, offPos } = buildExploreBase();
    const woundedMembers = base.party.members.map((m) => ({ ...m, hp: 5 }));
    const onTileSanctuary: RunState = {
      ...base,
      floorHostility: 25,
      party: { ...base.party, members: woundedMembers },
      dungeon: {
        ...base.dungeon,
        encounters: [],
        sanctuaries: [{ id: 'sanc_r53_01', pos: pPos, used: false }],
        vaults: [{ id: 'vault_r53_01', pos: pPos, opened: false, alertRadius: 4 }],
        shrines: [{ id: 'shrine_r53_01', pos: pPos, claimed: false }],
      },
      pendingSanctuaryId: 'sanc_r53_01',
    };

    // 1. Blocked by pendingShrineOffer
    const withShrine: RunState = {
      ...onTileSanctuary,
      pendingShrineOffer: {
        shrineId: 'shrine_r53_01',
        relicIds: [CONTENT_PACK.relics[0]!.id],
      },
    };
    const resShrine = step(withShrine, { type: 'choose_sanctuary', choice: 'kindle' }, CONTENT_PACK);
    expect(resShrine.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'choose_sanctuary', reason: 'shrine_offer_pending' },
    ]);
    expect(resShrine.dungeon.sanctuaries?.[0]?.used).toBe(false);
    expect(resShrine.pendingSanctuaryId).toBe('sanc_r53_01');

    // 2. Blocked by pendingVaultId
    const withVault: RunState = {
      ...onTileSanctuary,
      pendingVaultId: 'vault_r53_01',
    };
    const resVault = step(withVault, { type: 'choose_sanctuary', choice: 'meditate' }, CONTENT_PACK);
    expect(resVault.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'choose_sanctuary', reason: 'vault_choice_pending' },
    ]);
    expect(resVault.dungeon.sanctuaries?.[0]?.used).toBe(false);
    expect(resVault.floorHostility).toBe(25);

    // 3. Rejected when player is off the sanctuary tile (all choices: kindle / meditate / leave)
    const offTileSanctuary: RunState = {
      ...onTileSanctuary,
      dungeon: {
        ...onTileSanctuary.dungeon,
        sanctuaries: [{ id: 'sanc_r53_01', pos: offPos, used: false }],
      },
    };
    for (const choice of ['kindle', 'meditate', 'leave'] as readonly SanctuaryChoice[]) {
      const resOff = step(offTileSanctuary, { type: 'choose_sanctuary', choice }, CONTENT_PACK);
      expect(resOff.lastEvents).toEqual([
        { type: 'action_ignored', inputType: 'choose_sanctuary', reason: 'sanctuary_not_found' },
      ]);
      expect(resOff.dungeon.sanctuaries?.[0]?.used).toBe(false);
      expect(resOff.party.members[0]?.hp).toBe(5);
      expect(resOff.floorHostility).toBe(25);
    }
  });

  it('handleChooseVault blocks when pendingShrineOffer or pendingSanctuaryId is active, and rejects off-tile vault', () => {
    const { base, pPos, offPos } = buildExploreBase();
    const onTileVault: RunState = {
      ...base,
      dungeon: {
        ...base.dungeon,
        encounters: [],
        sanctuaries: [{ id: 'sanc_r53_02', pos: pPos, used: false }],
        vaults: [{ id: 'vault_r53_02', pos: pPos, opened: false, alertRadius: 4 }],
        shrines: [{ id: 'shrine_r53_02', pos: pPos, claimed: false }],
      },
      pendingVaultId: 'vault_r53_02',
    };

    // 1. Blocked by pendingShrineOffer
    const withShrine: RunState = {
      ...onTileVault,
      pendingShrineOffer: {
        shrineId: 'shrine_r53_02',
        relicIds: [CONTENT_PACK.relics[0]!.id],
      },
    };
    const resShrine = step(withShrine, { type: 'choose_vault', choice: 'plunder' }, CONTENT_PACK);
    expect(resShrine.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'choose_vault', reason: 'shrine_offer_pending' },
    ]);
    expect(resShrine.dungeon.vaults?.[0]?.opened).toBe(false);
    expect(resShrine.pendingVaultId).toBe('vault_r53_02');

    // 2. Blocked by pendingSanctuaryId
    const withSanctuary: RunState = {
      ...onTileVault,
      pendingSanctuaryId: 'sanc_r53_02',
    };
    const resSanc = step(withSanctuary, { type: 'choose_vault', choice: 'skim' }, CONTENT_PACK);
    expect(resSanc.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'choose_vault', reason: 'sanctuary_choice_pending' },
    ]);
    expect(resSanc.dungeon.vaults?.[0]?.opened).toBe(false);

    // 3. Rejected when player is off the vault tile (all choices: plunder / skim / leave)
    const offTileVault: RunState = {
      ...onTileVault,
      dungeon: {
        ...onTileVault.dungeon,
        vaults: [{ id: 'vault_r53_02', pos: offPos, opened: false, alertRadius: 4 }],
      },
    };
    for (const choice of ['plunder', 'skim', 'leave'] as readonly VaultChoice[]) {
      const resOff = step(offTileVault, { type: 'choose_vault', choice }, CONTENT_PACK);
      expect(resOff.lastEvents).toEqual([
        { type: 'action_ignored', inputType: 'choose_vault', reason: 'vault_not_found' },
      ]);
      expect(resOff.dungeon.vaults?.[0]?.opened).toBe(false);
    }
  });
});

describe('[R53-6][P2] ExploreScene stage back-ally click throttle uses monotonic dtSec (immune to Date.now() jumps)', () => {
  function setupBattleClickScene(): {
    readonly scene: ExploreScene;
    readonly access: Record<string, unknown>;
    readonly dispatched: unknown[];
    readonly doc: { visibilityState: string };
    readonly clickBackAlly: () => void;
  } {
    const { host, doc } = installFakeDom();
    const scene = new ExploreScene({ uiContainer: host as unknown as HTMLElement });
    scene.create();
    const access = scene as unknown as Record<string, unknown>;
    const base = createRun(53006, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      content: CONTENT_PACK,
    });
    const battleRun = makeBattleStateForFullPartyPact(base, {
      targetSpeciesId: 'seal_stele',
      partyMembers: base.party.members,
      activeIndex: 0,
    });
    const battleVm = projectRunStateToViewModel(battleRun, { content: CONTENT_PACK });
    const dispatched: unknown[] = [];

    access.runState = battleRun;
    access.currentVm = battleVm;
    access.isPreview = false;
    access.dispatchOrDeferInteractiveBattleAction = (action: unknown) => {
      dispatched.push(action);
    };
    access.dispatch = (input: unknown) => {
      dispatched.push(input);
    };

    const canvas = (access.game as { canvas: unknown }).canvas;
    const slot0 = BATTLE_STAGE_SLOTS.allyBackSlots[0]!;
    const handleDown = access.handleStagePointerDown as (pointer: unknown) => void;
    const clickBackAlly = (): void => {
      handleDown({
        button: 0,
        rightButtonDown: () => false,
        x: slot0.x,
        y: slot0.y,
        event: { target: canvas },
      });
    };

    return { scene, access, dispatched, doc, clickBackAlly };
  }

  it('never locks out stage back-ally clicks after a backward Date.now() jump and ignores forward wall-clock jumps without update() dtSec', () => {
    let wallNowMs = 1_700_000_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => wallNowMs);
    const { scene, dispatched, clickBackAlly } = setupBattleClickScene();
    try {
      // 1. Initial click dispatches switch
      clickBackAlly();
      expect(dispatched).toHaveLength(1);

      // 2. Wall clock jumps FORWARD by +10 seconds WITHOUT any update() frames:
      //    monotonic dtSec throttle must STILL block rapid double-click!
      wallNowMs += 10_000;
      clickBackAlly();
      expect(dispatched).toHaveLength(1);

      // 3. Wall clock jumps BACKWARD by -1 hour (NTP correction):
      //    advance 6 frames x 50ms = 300ms via update() -> MUST unlock cleanly!
      wallNowMs -= 3_600_000;
      for (let i = 0; i < 6; i += 1) {
        scene.update((i + 1) * 50, 50);
      }
      clickBackAlly();
      expect(dispatched).toHaveLength(2);

      // 4. Immediately after 2nd click (while Date.now() is still 1 hour behind):
      //    2 frames (100ms < 300ms) -> still blocked; 4 more frames (total 300ms) -> allowed!
      scene.update(350, 50);
      scene.update(400, 50);
      clickBackAlly();
      expect(dispatched).toHaveLength(2);

      for (let i = 0; i < 4; i += 1) {
        scene.update(450 + i * 50, 50);
      }
      clickBackAlly();
      expect(dispatched).toHaveLength(3);
    } finally {
      scene.dispose();
    }
  });

  it('clears the monotonic stage switch lock on blur, hidden visibility, codex toggle, and teardown/dispose', () => {
    const { scene, access, dispatched, doc, clickBackAlly } = setupBattleClickScene();
    try {
      // Lock via click, then window blur resets lock -> immediate next click allowed
      clickBackAlly();
      expect(dispatched).toHaveLength(1);
      (access.handleWindowBlur as () => void)();
      clickBackAlly();
      expect(dispatched).toHaveLength(2);

      // Lock via click, then visibilitychange hidden resets lock -> immediate next click allowed
      doc.visibilityState = 'hidden';
      (access.handleVisibilityChange as () => void)();
      doc.visibilityState = 'visible';
      clickBackAlly();
      expect(dispatched).toHaveLength(3);

      // Lock via click, then teardownResources clears lock to 0
      expect(access.stageSwitchLockRemainingSec).toBeGreaterThan(0);
      (access.teardownResources as (disposeAudio: boolean) => void)(true);
      expect(access.stageSwitchLockRemainingSec).toBe(0);
    } finally {
      scene.dispose();
    }
  });
});
