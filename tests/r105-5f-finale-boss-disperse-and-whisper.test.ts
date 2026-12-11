import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {},
  },
}));

import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  RUN_STORAGE_KEY,
  loadRunSave,
  saveRunState,
  type StorageLike,
} from '../src/save/storage';
import { resolveExploreLatestEventLine } from '../src/scenes/ExploreScene';
import * as simApi from '../src/sim/index';
import {
  createRun,
  stateHash,
  step,
  type Direction,
  type EncounterNode,
  type Point,
  type RunState,
  type SimEvent,
  type StarterCreatureSpec,
} from '../src/sim/index';
import { updateFloorVisibility } from '../src/sim/dungeon';
import { mountHud } from '../src/ui/hud';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

const SLANG_RE =
  /(?:普攻|掉血|集火|面板|构筑|破防|大招|真伤|吃满|遗物池|血线|气血压线|爆发输出|速攻收割)/;
const ENG_STAT_RE = /\b(?:HP|ATK|DEF|SPD)\b/;
const WHISPER_MAX_CHARS = 34;

const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

function measureCjkEm(text: string): number {
  let em = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (code <= 0x7f || ch === '·') {
      em += 0.55;
    } else {
      em += 1.0;
    }
  }
  return Math.round(em * 100) / 100;
}

function assertCleanCopy(text: string, label: string): void {
  expect(findForbiddenTerm(text), `${label}: forbidden term`).toBeNull();
  expect(text, `${label}: slang`).not.toMatch(SLANG_RE);
  expect(text, `${label}: English stat`).not.toMatch(ENG_STAT_RE);
  expect(text, `${label}: undefined`).not.toContain('undefined');
  expect(text, `${label}: NaN`).not.toContain('NaN');
}

function createMemoryStorage(): StorageLike & { readonly map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem(key: string): string | null {
      return map.has(key) ? (map.get(key) ?? null) : null;
    },
    setItem(key: string, value: string): void {
      map.set(key, value);
    },
    removeItem(key: string): void {
      map.delete(key);
    },
  };
}

function writeTamperedRunState(
  baseState: RunState,
  mutator: (state: RunState) => RunState,
): { readonly status: string; readonly reason?: string } {
  const storage = createMemoryStorage();
  const mutated = mutator(baseState);
  // Build a structurally valid envelope with freshly computed stateHash so ONLY semantic anti-tamper rejects it.
  const envelope = {
    schemaVersion: 1,
    savedAt: 1796101200000,
    stateHash: stateHash(mutated),
    state: mutated,
  };
  storage.setItem(RUN_STORAGE_KEY, JSON.stringify(envelope));
  return loadRunSave(storage);
}

function advanceToFloor(
  seed: number,
  targetFloor: number,
  options?: {
    readonly maxFloors?: number;
    readonly starterParty?: readonly StarterCreatureSpec[];
    readonly fullModes?: boolean;
  },
): RunState {
  const fullModes = options?.fullModes !== false;
  let state = createRun(seed, {
    starterParty: options?.starterParty ?? [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'seal_stele' },
    ],
    content: CONTENT_PACK,
    maxFloors: options?.maxFloors ?? 5,
    ...(fullModes
      ? {
          shrineChoiceMode: true,
          sanctuaryMode: true,
          vaultMode: true,
          altarMode: true,
          eliteTrialMode: true,
          floorThemeMode: true,
          battleRewardMode: true,
          secretRoomMode: true,
          trapMode: true,
        }
      : {}),
  });

  while (state.floor < targetFloor) {
    const unlocked: RunState = {
      ...state,
      phase: 'explore',
      battle: null,
      dungeon: {
        ...state.dungeon,
        playerPos: { ...state.dungeon.stairsPos },
        stairsUnlocked: true,
        encounters: state.dungeon.encounters.map((enc) =>
          enc.tier === 'boss' ? { ...enc, resolved: true } : enc,
        ),
      },
    };
    state = step(unlocked, { type: 'descend' }, CONTENT_PACK);
  }
  return state;
}

function findWalkablePath(
  state: RunState,
  from: Point,
  to: Point,
  options?: {
    readonly avoidUnresolvedEncounters?: boolean;
    readonly allowTargetEncounterId?: string;
    readonly avoidActivePois?: boolean;
  },
): Direction[] | null {
  const d = state.dungeon;
  const blocked = new Set<string>();
  if (options?.avoidUnresolvedEncounters !== false) {
    for (const enc of d.encounters) {
      if (!enc.resolved && enc.id !== options?.allowTargetEncounterId) {
        blocked.add(`${enc.pos.x},${enc.pos.y}`);
      }
    }
  }
  if (options?.avoidActivePois === true) {
    for (const sh of d.shrines) {
      if (!sh.claimed) blocked.add(`${sh.pos.x},${sh.pos.y}`);
    }
    for (const s of d.sanctuaries ?? []) {
      if (!s.used) blocked.add(`${s.pos.x},${s.pos.y}`);
    }
    for (const v of d.vaults ?? []) {
      if (!v.opened) blocked.add(`${v.pos.x},${v.pos.y}`);
    }
    for (const a of d.altars ?? []) {
      if (!a.used) blocked.add(`${a.pos.x},${a.pos.y}`);
    }
    for (const t of d.eliteTrials ?? []) {
      if (!t.resolved) blocked.add(`${t.pos.x},${t.pos.y}`);
    }
    for (const tr of d.traps ?? []) {
      if (!tr.triggered && !tr.disarmed) blocked.add(`${tr.pos.x},${tr.pos.y}`);
    }
    for (const sr of d.secretRooms ?? []) {
      if (sr.revealed && !sr.claimed) blocked.add(`${sr.pos.x},${sr.pos.y}`);
    }
  }
  blocked.delete(`${from.x},${from.y}`);
  blocked.delete(`${to.x},${to.y}`);

  const queue: Array<{ x: number; y: number; path: Direction[] }> = [
    { x: from.x, y: from.y, path: [] },
  ];
  const seen = new Set<string>([`${from.x},${from.y}`]);
  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (cur.x === to.x && cur.y === to.y) {
      return cur.path;
    }
    for (const entry of DIRS) {
      const nx = cur.x + entry.dx;
      const ny = cur.y + entry.dy;
      const key = `${nx},${ny}`;
      if (
        nx >= 0 &&
        ny >= 0 &&
        nx < d.width &&
        ny < d.height &&
        d.tiles[ny * d.width + nx] !== 'wall' &&
        !blocked.has(key) &&
        !seen.has(key)
      ) {
        seen.add(key);
        queue.push({ x: nx, y: ny, path: [...cur.path, entry.dir] });
      }
    }
  }
  return null;
}

function enterBossBattleLeavingNonBossesAlive(
  floorState: RunState,
): {
  readonly battleState: RunState;
  readonly bossNode: EncounterNode;
  readonly livingNonBossesBefore: readonly EncounterNode[];
} {
  const bossNode = floorState.dungeon.encounters.find(
    (enc) => enc.tier === 'boss' && !enc.resolved,
  );
  if (!bossNode) {
    throw new Error(`Expected unresolved boss encounter on floor ${floorState.floor}`);
  }
  const d = floorState.dungeon;
  const adjacent = DIRS.map((entry) => ({
    dir: entry.dir,
    pos: { x: bossNode.pos.x - entry.dx, y: bossNode.pos.y - entry.dy },
  })).find(
    ({ pos }) =>
      pos.x >= 0 &&
      pos.y >= 0 &&
      pos.x < d.width &&
      pos.y < d.height &&
      d.tiles[pos.y * d.width + pos.x] !== 'wall' &&
      !d.encounters.some((enc) => !enc.resolved && enc.pos.x === pos.x && enc.pos.y === pos.y),
  );
  if (!adjacent) {
    throw new Error('Could not find adjacent walkable tile next to boss');
  }
  const livingNonBossesBefore = d.encounters.filter(
    (enc) => enc.tier !== 'boss' && !enc.resolved,
  );
  // Make the first living non-boss encounter actively chasing to verify chasing state is also dispersed.
  const encountersWithOneChasing = d.encounters.map((enc) =>
    livingNonBossesBefore[0] !== undefined && enc.id === livingNonBossesBefore[0].id
      ? { ...enc, aiState: 'chasing' as const }
      : enc,
  );
  const positionedDungeon = updateFloorVisibility({
    ...d,
    playerPos: adjacent.pos,
    encounters: encountersWithOneChasing,
  });
  const positioned: RunState = {
    ...floorState,
    dungeon: positionedDungeon,
  };
  const battleState = step(positioned, { type: 'move', dir: adjacent.dir }, CONTENT_PACK);
  if (battleState.phase !== 'battle' || battleState.battle === null || !battleState.battle.isBoss) {
    throw new Error('Failed to enter boss battle cleanly');
  }
  return {
    battleState,
    bossNode,
    livingNonBossesBefore: battleState.dungeon.encounters.filter(
      (enc) => enc.tier !== 'boss' && !enc.resolved,
    ),
  };
}

function findFloor5RunWithRichEncounters(options?: {
  readonly maxFloors?: number;
  readonly starterParty?: readonly StarterCreatureSpec[];
}): RunState {
  for (let seed = 10501; seed <= 10620; seed += 1) {
    const f5 = advanceToFloor(seed, 5, options);
    const livingCommon = f5.dungeon.encounters.filter(
      (enc) => enc.tier === 'common' && !enc.resolved,
    );
    const livingElite = f5.dungeon.encounters.filter(
      (enc) => enc.tier === 'elite' && !enc.resolved,
    );
    const livingBoss = f5.dungeon.encounters.find((enc) => enc.tier === 'boss' && !enc.resolved);
    if (livingBoss !== undefined && livingCommon.length >= 2 && livingElite.length >= 1) {
      return f5;
    }
  }
  throw new Error('Could not locate a 5F seed with boss + elite + >=2 common encounters');
}

function slayBossInFinalPhase(battleState: RunState): RunState {
  const battle = battleState.battle!;
  const bossState = battle.bossState;
  const prepared: RunState = {
    ...battleState,
    party: {
      ...battleState.party,
      members: battleState.party.members.map((m) => ({ ...m, hp: m.maxHp })),
    },
    battle: {
      ...battle,
      ...(bossState !== undefined
        ? { bossState: { ...bossState, phase: bossState.maxPhases, charge: null } }
        : {}),
      enemies: battle.enemies.map((e, idx) =>
        idx === 0 ? { ...e, hp: 1, shield: 0 } : { ...e, hp: 0, shield: 0 },
      ),
    },
  };
  return step(prepared, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
}

function createFakeDomForHud() {
  class FakeEl {
    public readonly tagName: string;
    public className = '';
    public id = '';
    public hidden = false;
    public disabled = false;
    public title = '';
    public tabIndex = -1;
    public type = '';
    public value = '';
    public placeholder = '';
    public width = 0;
    public height = 0;
    public textContent = '';
    public readonly style: Record<string, string> = {};
    public readonly dataset: Record<string, string> = {};
    public readonly attributes = new Map<string, string>();
    public readonly children: FakeEl[] = [];
    public parentNode: FakeEl | null = null;
    public readonly classList = {
      add: (...tokens: string[]) => {
        const set = new Set(this.className.split(/\s+/).filter(Boolean));
        for (const t of tokens) set.add(t);
        this.className = [...set].join(' ');
      },
      remove: (...tokens: string[]) => {
        const set = new Set(this.className.split(/\s+/).filter(Boolean));
        for (const t of tokens) set.delete(t);
        this.className = [...set].join(' ');
      },
      toggle: (token: string, force?: boolean) => {
        const set = new Set(this.className.split(/\s+/).filter(Boolean));
        const has = set.has(token);
        const next = force !== undefined ? force : !has;
        if (next) set.add(token);
        else set.delete(token);
        this.className = [...set].join(' ');
        return next;
      },
      contains: (token: string) => this.className.split(/\s+/).includes(token),
    };

    constructor(tag: string) {
      this.tagName = tag.toUpperCase();
    }

    appendChild<T extends FakeEl>(child: T): T {
      child.parentNode = this;
      this.children.push(child);
      return child;
    }

    replaceChildren(...nodes: FakeEl[]): void {
      this.children.length = 0;
      for (const n of nodes) this.appendChild(n);
    }

    removeChild(child: FakeEl): FakeEl {
      const idx = this.children.indexOf(child);
      if (idx >= 0) this.children.splice(idx, 1);
      child.parentNode = null;
      return child;
    }

    remove(): void {
      this.parentNode?.removeChild(this);
    }

    setAttribute(name: string, val: string): void {
      this.attributes.set(name, String(val));
    }

    getAttribute(name: string): string | null {
      return this.attributes.get(name) ?? null;
    }

    removeAttribute(name: string): void {
      this.attributes.delete(name);
    }

    addEventListener(): void {}
    removeEventListener(): void {}
    focus(): void {}
    blur(): void {}
    getBoundingClientRect() {
      return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
    }
    getContext() {
      const noop = () => {};
      return {
        save: noop,
        restore: noop,
        clearRect: noop,
        fillRect: noop,
        strokeRect: noop,
        beginPath: noop,
        arc: noop,
        fill: noop,
        stroke: noop,
        moveTo: noop,
        lineTo: noop,
        closePath: noop,
        setTransform: noop,
        scale: noop,
        translate: noop,
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        globalAlpha: 1,
      };
    }

    findByClass(cls: string): FakeEl | null {
      if (this.className.split(/\s+/).includes(cls)) return this;
      for (const child of this.children) {
        const found = child.findByClass(cls);
        if (found) return found;
      }
      return null;
    }
  }

  const head = new FakeEl('head');
  const body = new FakeEl('body');
  const host = new FakeEl('div');
  body.appendChild(host);
  const doc = {
    head,
    body,
    activeElement: null,
    createElement: (tag: string) => new FakeEl(tag),
    getElementById: () => null,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  return { doc, host, FakeEl };
}

describe('[R105] 5F Finale Boss Disperse, Save Integrity & Climax Framing', () => {
  it('1. 5F Boss defeat (slain) disperses ALL remaining living non-boss encounters (common + elite + chasing), consumes ZERO extra RNG, and leaves stairs/POIs intact', () => {
    const f5 = findFloor5RunWithRichEncounters({ maxFloors: 5 });
    const { battleState, bossNode, livingNonBossesBefore } =
      enterBossBattleLeavingNonBossesAlive(f5);
    expect(livingNonBossesBefore.length).toBeGreaterThanOrEqual(3);
    expect(livingNonBossesBefore.some((e) => e.tier === 'common')).toBe(true);
    expect(livingNonBossesBefore.some((e) => e.tier === 'elite')).toBe(true);
    expect(livingNonBossesBefore.some((e) => e.aiState === 'chasing')).toBe(true);

    const preShrines = f5.dungeon.shrines;
    const preSanctuaries = f5.dungeon.sanctuaries;
    const preVaults = f5.dungeon.vaults;
    const preAltars = f5.dungeon.altars;
    const preEliteTrials = f5.dungeon.eliteTrials;
    const preStairsPos = f5.dungeon.stairsPos;

    // Baseline comparison: same battle state with non-bosses already resolved -> verify ZERO extra RNG consumed!
    const preClearedBattle: RunState = {
      ...battleState,
      dungeon: {
        ...battleState.dungeon,
        encounters: battleState.dungeon.encounters.map((enc) =>
          enc.tier === 'boss' ? enc : { ...enc, resolved: true, aiState: 'idle' as const },
        ),
      },
    };
    const wonFromPreCleared = slayBossInFinalPhase(preClearedBattle);
    const won = slayBossInFinalPhase(battleState);

    expect(won.phase).toBe('explore');
    expect(won.battle).toBeNull();
    expect(won.dungeon.stairsUnlocked).toBe(true);

    // Boss encounter resolved + ALL non-boss encounters dispersed (resolved: true, aiState: 'idle')
    const bossAfter = won.dungeon.encounters.find((e) => e.id === bossNode.id);
    expect(bossAfter?.resolved).toBe(true);
    expect(won.dungeon.encounters.every((e) => e.resolved === true)).toBe(true);
    for (const before of livingNonBossesBefore) {
      const after = won.dungeon.encounters.find((e) => e.id === before.id);
      expect(after?.resolved).toBe(true);
      expect(after?.aiState).toBe('idle');
    }

    // Zero extra RNG consumed vs pre-cleared run
    expect(won.rngState).toEqual(wonFromPreCleared.rngState);

    // Zero extra event emitted when 0 non-bosses remained (wonFromPreCleared)
    expect(wonFromPreCleared.lastEvents.some((ev) => ev.type === 'encounters_dispersed')).toBe(
      false,
    );

    // Clean English-only sim event emitted when >=1 non-bosses dispersed
    const expectedIds = livingNonBossesBefore.map((e) => e.id);
    expect(won.lastEvents).toContainEqual({
      type: 'encounters_dispersed',
      floor: 5,
      count: expectedIds.length,
      encounterIds: expectedIds,
    });
    expect(won.lastEvents).toContainEqual(
      expect.objectContaining({
        type: 'boss_defeated',
        floor: 5,
        outcome: 'slain',
      }),
    );

    // Stairs and all static POIs remain 100% intact
    expect(won.dungeon.stairsPos).toEqual(preStairsPos);
    expect(won.dungeon.shrines).toEqual(preShrines);
    expect(won.dungeon.sanctuaries).toEqual(preSanctuaries);
    expect(won.dungeon.vaults).toEqual(preVaults);
    expect(won.dungeon.altars).toEqual(preAltars);
    expect(won.dungeon.eliteTrials).toEqual(preEliteTrials);

    // Telemetry drops remainingRoamers and chasingCount to 0 immediately
    const vm = projectRunStateToViewModel(won, { content: CONTENT_PACK });
    expect(vm.dungeon.floorTelemetry?.remainingRoamers).toBe(0);
    expect(vm.dungeon.chasingCount).toBe(0);
  });

  it('2. 5F Boss pact victory ALSO disperses all remaining living non-boss encounters (both solo Phase-3 pact and mid-battle pact + escort clear)', () => {
    const f5 = findFloor5RunWithRichEncounters({
      maxFloors: 5,
      starterParty: [{ speciesId: 'echo_well' }, { speciesId: 'corrode_rust' }],
    });
    const { battleState, livingNonBossesBefore } = enterBossBattleLeavingNonBossesAlive(f5);
    const expectedIds = livingNonBossesBefore.map((e) => e.id);
    expect(expectedIds.length).toBeGreaterThanOrEqual(2);

    // 2A. Solo Phase-3 Boss Pact (escorts already defeated) -> immediate battle win + disperse!
    let soloPactWin: RunState | null = null;
    for (let lane = 1; lane <= 40; lane += 1) {
      const bossState = battleState.battle!.bossState!;
      const candidate = step(
        {
          ...battleState,
          rngState: [lane, lane * 5 + 1, lane * 9 + 2, lane * 13 + 3],
          floorHostility: 0,
          battle: {
            ...battleState.battle!,
            turn: 4,
            bossState: { ...bossState, phase: bossState.maxPhases, charge: null },
            enemies: battleState.battle!.enemies.map((e, idx) =>
              idx === 0
                ? { ...e, hp: 10, shield: 0, weakness: 5, hostility: 0 }
                : { ...e, hp: 0, shield: 0 },
            ),
          },
        },
        { type: 'attempt_pact', targetIndex: 0 },
        CONTENT_PACK,
      );
      if (candidate.phase === 'explore') {
        soloPactWin = candidate;
        break;
      }
    }
    expect(soloPactWin).not.toBeNull();
    expect(soloPactWin!.dungeon.stairsUnlocked).toBe(true);
    expect(soloPactWin!.dungeon.encounters.every((e) => e.resolved)).toBe(true);
    expect(soloPactWin!.lastEvents).toContainEqual(
      expect.objectContaining({ type: 'boss_defeated', floor: 5, outcome: 'pacted' }),
    );
    expect(soloPactWin!.lastEvents).toContainEqual({
      type: 'encounters_dispersed',
      floor: 5,
      count: expectedIds.length,
      encounterIds: expectedIds,
    });

    // 2B. Mid-battle Phase-3 Boss Pact with 1 escort still alive -> NOT dispersed mid-battle (2087273a whisper preserved!),
    // then defeating the escort concludes battle and disperses ALL remaining living non-boss encounters!
    let midPactBattle: RunState | null = null;
    for (let lane = 1; lane <= 40; lane += 1) {
      const bossState = battleState.battle!.bossState!;
      const candidate = step(
        {
          ...battleState,
          rngState: [lane, lane * 3 + 1, lane * 7 + 2, lane * 11 + 3],
          floorHostility: 0,
          battle: {
            ...battleState.battle!,
            turn: 4,
            bossState: { ...bossState, phase: bossState.maxPhases, charge: null },
            enemies: battleState.battle!.enemies.map((e, idx) =>
              idx === 0
                ? { ...e, hp: 10, shield: 0, weakness: 5, hostility: 0 }
                : { ...e, hp: 15, shield: 0 },
            ),
          },
        },
        { type: 'attempt_pact', targetIndex: 0 },
        CONTENT_PACK,
      );
      if (candidate.phase === 'battle' && candidate.battle?.bossState?.bossPacted === true) {
        midPactBattle = candidate;
        break;
      }
    }
    expect(midPactBattle).not.toBeNull();
    // Still in battle -> non-boss encounters NOT dispersed yet, and 2087273a climax escort whisper preserved!
    expect(
      midPactBattle!.dungeon.encounters.filter((e) => e.tier !== 'boss' && !e.resolved).length,
    ).toBe(expectedIds.length);
    const midVm = projectRunStateToViewModel(midPactBattle!, { content: CONTENT_PACK });
    expect(midVm.latestEventLine ?? '').toContain('破晓告捷');

    // Now finish the surviving escort -> battle ends with outcome: 'pacted' + disperse!
    const afterEscortClear = step(
      {
        ...midPactBattle!,
        party: {
          ...midPactBattle!.party,
          members: midPactBattle!.party.members.map((m, idx) =>
            idx === 0 ? { ...m, atk: 400, hp: m.maxHp } : { ...m, hp: m.maxHp },
          ),
        },
        battle: {
          ...midPactBattle!.battle!,
          enemies: midPactBattle!.battle!.enemies.map((e, idx) =>
            idx > 0 ? { ...e, hp: 3, shield: 0 } : e,
          ),
        },
      },
      { type: 'use_skill', skillIndex: 0, targetIndex: 1 },
      CONTENT_PACK,
    );
    expect(afterEscortClear.phase).toBe('explore');
    expect(afterEscortClear.dungeon.encounters.every((e) => e.resolved)).toBe(true);
    expect(afterEscortClear.lastEvents).toContainEqual(
      expect.objectContaining({ type: 'boss_defeated', floor: 5, outcome: 'pacted' }),
    );
    expect(afterEscortClear.lastEvents).toContainEqual({
      type: 'encounters_dispersed',
      floor: 5,
      count: expectedIds.length,
      encounterIds: expectedIds,
    });

    // 2C. Full 3/3 party Phase-3 Boss Pact with explicit replaceSlotIndex (slot 2 replacement) ALSO disperses!
    const f5FullParty = findFloor5RunWithRichEncounters({
      maxFloors: 5,
      starterParty: [
        { speciesId: 'echo_well' },
        { speciesId: 'corrode_rust' },
        { speciesId: 'seal_stele' },
      ],
    });
    const {
      battleState: fullPartyBattle,
      livingNonBossesBefore: fullPartyNonBosses,
    } = enterBossBattleLeavingNonBossesAlive(f5FullParty);
    expect(fullPartyBattle.party.members.length).toBe(3);
    const fullPartyExpectedIds = fullPartyNonBosses.map((e) => e.id);
    const bossSpeciesId = fullPartyBattle.battle!.enemies[0]!.speciesId;
    let replacePactWin: RunState | null = null;
    for (let lane = 1; lane <= 40; lane += 1) {
      const bossState = fullPartyBattle.battle!.bossState!;
      const candidate = step(
        {
          ...fullPartyBattle,
          rngState: [lane, lane * 7 + 3, lane * 11 + 5, lane * 17 + 7],
          floorHostility: 0,
          battle: {
            ...fullPartyBattle.battle!,
            turn: 4,
            bossState: { ...bossState, phase: bossState.maxPhases, charge: null },
            enemies: fullPartyBattle.battle!.enemies.map((e, idx) =>
              idx === 0
                ? { ...e, hp: 10, shield: 0, weakness: 5, hostility: 0 }
                : { ...e, hp: 0, shield: 0 },
            ),
          },
        },
        { type: 'attempt_pact', targetIndex: 0, replaceSlotIndex: 2 },
        CONTENT_PACK,
      );
      if (candidate.phase === 'explore') {
        replacePactWin = candidate;
        break;
      }
    }
    expect(replacePactWin).not.toBeNull();
    expect(replacePactWin!.party.members.length).toBe(3);
    expect(replacePactWin!.party.members[2]!.speciesId).toBe(bossSpeciesId);
    expect(replacePactWin!.dungeon.encounters.every((e) => e.resolved)).toBe(true);
    expect(replacePactWin!.lastEvents).toContainEqual(
      expect.objectContaining({ type: 'boss_defeated', floor: 5, outcome: 'pacted' }),
    );
    expect(replacePactWin!.lastEvents).toContainEqual({
      type: 'encounters_dispersed',
      floor: 5,
      count: fullPartyExpectedIds.length,
      encounterIds: fullPartyExpectedIds,
    });
  });

  it('3. 1F-4F Boss defeat (3F on 5F run; 5F on 6F run) and 5F non-boss defeat do NOT disperse remaining non-boss encounters', () => {
    // 3A. Floor 3 Boss defeat on 5-floor run -> non-boss encounters 100% preserved!
    const f3 = advanceToFloor(10505, 3, { maxFloors: 5 });
    const { battleState: f3Battle, livingNonBossesBefore: f3LivingBefore } =
      enterBossBattleLeavingNonBossesAlive(f3);
    expect(f3LivingBefore.length).toBeGreaterThanOrEqual(1);
    const f3Won = slayBossInFinalPhase(f3Battle);
    expect(f3Won.phase).toBe('explore');
    expect(f3Won.dungeon.stairsUnlocked).toBe(true);
    expect(f3Won.lastEvents.some((ev) => ev.type === 'encounters_dispersed')).toBe(false);
    for (const enc of f3LivingBefore) {
      const after = f3Won.dungeon.encounters.find((e) => e.id === enc.id);
      expect(after?.resolved).toBe(false);
      expect(after?.aiState).toBe(enc.aiState);
    }

    // 3B. Floor 3 Boss defeat on 6-floor run (floor < maxFloors) -> non-boss encounters 100% preserved!
    const f3Of6 = advanceToFloor(10507, 3, { maxFloors: 6 });
    const { battleState: f3Of6Battle, livingNonBossesBefore: f3Of6LivingBefore } =
      enterBossBattleLeavingNonBossesAlive(f3Of6);
    expect(f3Of6LivingBefore.length).toBeGreaterThanOrEqual(1);
    const f3Of6Won = slayBossInFinalPhase(f3Of6Battle);
    expect(f3Of6Won.phase).toBe('explore');
    expect(f3Of6Won.dungeon.stairsUnlocked).toBe(true);
    expect(f3Of6Won.lastEvents.some((ev) => ev.type === 'encounters_dispersed')).toBe(false);
    for (const enc of f3Of6LivingBefore) {
      const after = f3Of6Won.dungeon.encounters.find((e) => e.id === enc.id);
      expect(after?.resolved).toBe(false);
    }

    // 3C. Defeating a normal non-boss encounter on 5F (while Boss is still alive) does NOT disperse anything!
    const f5 = findFloor5RunWithRichEncounters({ maxFloors: 5 });
    const commonNode = f5.dungeon.encounters.find((e) => e.tier === 'common' && !e.resolved)!;
    const adj = DIRS.map((entry) => ({
      dir: entry.dir,
      pos: { x: commonNode.pos.x - entry.dx, y: commonNode.pos.y - entry.dy },
    })).find(
      ({ pos }) =>
        pos.x >= 0 &&
        pos.y >= 0 &&
        pos.x < f5.dungeon.width &&
        pos.y < f5.dungeon.height &&
        f5.dungeon.tiles[pos.y * f5.dungeon.width + pos.x] !== 'wall' &&
        !f5.dungeon.encounters.some((e) => !e.resolved && e.pos.x === pos.x && e.pos.y === pos.y),
    )!;
    const commonBattle = step(
      { ...f5, dungeon: { ...f5.dungeon, playerPos: adj.pos } },
      { type: 'move', dir: adj.dir },
      CONTENT_PACK,
    );
    expect(commonBattle.phase).toBe('battle');
    expect(commonBattle.battle?.isBoss).toBe(false);
    const commonWon = slayBossInFinalPhase(commonBattle);
    expect(commonWon.phase).toBe('explore');
    expect(commonWon.lastEvents.some((ev) => ev.type === 'encounters_dispersed')).toBe(false);
    const stillLivingNonBosses = commonWon.dungeon.encounters.filter(
      (e) => e.tier !== 'boss' && !e.resolved,
    );
    expect(stillLivingNonBosses.length).toBeGreaterThanOrEqual(1);
  });

  it('4. Save/reload round-trip via src/save/storage.ts preserves dispersed 5F state with exact stateHash parity, and anti-tamper rejects forged dispersals', () => {
    const f5 = findFloor5RunWithRichEncounters({ maxFloors: 5 });
    const { battleState, bossNode, livingNonBossesBefore } =
      enterBossBattleLeavingNonBossesAlive(f5);
    const won = slayBossInFinalPhase(battleState);
    const storage = createMemoryStorage();

    // 4A. Immediate post-5F-Boss save/reload (with encounters_dispersed in lastEvents) -> exact stateHash parity!
    expect(saveRunState(won, storage, () => 1796101200000)).toEqual({ ok: true });
    const loaded = loadRunSave(storage);
    expect(loaded.status).toBe('ok');
    if (loaded.status === 'ok') {
      expect(stateHash(loaded.data.state)).toBe(stateHash(won));
      expect(loaded.data.state.dungeon.encounters.every((e) => e.resolved)).toBe(true);
      expect(loaded.data.state.lastEvents).toContainEqual({
        type: 'encounters_dispersed',
        floor: 5,
        count: livingNonBossesBefore.length,
        encounterIds: livingNonBossesBefore.map((e) => e.id),
      });
    }

    // 4B. Mid-5F post-Boss walk save/reload (after moving 1 step so lastEvents is now 'moved') -> exact stateHash parity!
    const stepDir = DIRS.find(({ dx, dy }) => {
      const nx = won.dungeon.playerPos.x + dx;
      const ny = won.dungeon.playerPos.y + dy;
      return (
        nx >= 0 &&
        ny >= 0 &&
        nx < won.dungeon.width &&
        ny < won.dungeon.height &&
        won.dungeon.tiles[ny * won.dungeon.width + nx] !== 'wall'
      );
    })!.dir;
    const walked = step(won, { type: 'move', dir: stepDir }, CONTENT_PACK);
    expect(walked.phase).toBe('explore');
    const storage2 = createMemoryStorage();
    expect(saveRunState(walked, storage2, () => 1796101201000)).toEqual({ ok: true });
    const loadedWalked = loadRunSave(storage2);
    expect(loadedWalked.status).toBe('ok');
    if (loadedWalked.status === 'ok') {
      expect(stateHash(loadedWalked.data.state)).toBe(stateHash(walked));
      expect(loadedWalked.data.state.dungeon.encounters.every((e) => e.resolved)).toBe(true);
    }

    // 4C. Anti-tamper rejection cases (all with valid envelope + recomputed stateHash!):
    // Positive control: identity mutation MUST pass with status === 'ok'
    expect(writeTamperedRunState(won, (s) => s).status, 'positive control envelope').toBe('ok');

    // (i) Forged encounters_dispersed when floor < maxFloors (e.g. maxFloors bumped to 6)
    expect(
      writeTamperedRunState(won, (s) => ({ ...s, maxFloors: 6 })),
      'forged encounters_dispersed on floor < maxFloors',
    ).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });

    // (ii) Forged encounters_dispersed when boss is NOT defeated (boss.resolved === false, stairsUnlocked === false)
    expect(
      writeTamperedRunState(won, (s) => ({
        ...s,
        dungeon: {
          ...s.dungeon,
          stairsUnlocked: false,
          encounters: s.dungeon.encounters.map((enc) =>
            enc.id === bossNode.id ? { ...enc, resolved: false } : enc,
          ),
        },
        lastEvents: s.lastEvents.filter((ev) => ev.type !== 'boss_defeated'),
      })),
      'forged encounters_dispersed while boss unresolved',
    ).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });

    // (iii) Forged encounters_dispersed while a non-boss encounter is still unresolved
    const firstNonBossId = livingNonBossesBefore[0]!.id;
    expect(
      writeTamperedRunState(won, (s) => ({
        ...s,
        dungeon: {
          ...s.dungeon,
          encounters: s.dungeon.encounters.map((enc) =>
            enc.id === firstNonBossId ? { ...enc, resolved: false } : enc,
          ),
        },
      })),
      'forged encounters_dispersed with leftover unresolved non-boss encounter',
    ).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });

    // (iv) Forged encounters_dispersed containing the Boss encounter ID
    expect(
      writeTamperedRunState(won, (s) => ({
        ...s,
        lastEvents: s.lastEvents.map((ev) =>
          ev.type === 'encounters_dispersed'
            ? {
                ...ev,
                count: ev.encounterIds.length + 1,
                encounterIds: [...ev.encounterIds, bossNode.id],
              }
            : ev,
        ),
      })),
      'forged encounters_dispersed referencing boss encounter id',
    ).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });

    // (v) Forged encounters_dispersed on an explore-only turn (no phase_changed battle -> explore)
    expect(
      writeTamperedRunState(walked, (s) => ({
        ...s,
        lastEvents: [
          ...s.lastEvents,
          {
            type: 'encounters_dispersed',
            floor: 5,
            count: livingNonBossesBefore.length,
            encounterIds: livingNonBossesBefore.map((e) => e.id),
          },
        ],
      })),
      'forged encounters_dispersed without battle->explore exit',
    ).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });

    // (vi) Forged encounters_dispersed with count mismatch
    expect(
      writeTamperedRunState(won, (s) => ({
        ...s,
        lastEvents: s.lastEvents.map((ev) =>
          ev.type === 'encounters_dispersed' ? { ...ev, count: ev.count + 1 } : ev,
        ),
      })),
      'forged encounters_dispersed with count mismatch',
    ).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });

    // (vii) [R2-P1] Forged encounters_dispersed on a flee-turn (fled + phase_changed battle->explore)
    expect(
      writeTamperedRunState(won, (s) => ({
        ...s,
        stats: { ...s.stats, encountersAvoided: s.stats.encountersAvoided + 1 },
        lastEvents: [
          { type: 'fled', succeeded: true, hostilityDelta: 10 },
          { type: 'phase_changed', from: 'battle', to: 'explore' },
          {
            type: 'encounters_dispersed',
            floor: 5,
            count: livingNonBossesBefore.length,
            encounterIds: livingNonBossesBefore.map((e) => e.id),
          },
        ],
      })),
      'forged encounters_dispersed on a flee turn',
    ).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });

    // (viii) [R2-P1] Forged encounters_dispersed on registered 5F boss floor WITHOUT prior boss_defeated
    expect(
      writeTamperedRunState(won, (s) => ({
        ...s,
        lastEvents: s.lastEvents.filter((ev) => ev.type !== 'boss_defeated'),
      })),
      'forged encounters_dispersed missing boss_defeated on registered 5F boss',
    ).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });

    // (ix) [R2-P1] Forged encounters_dispersed placed BEFORE phase_changed (reversed order)
    expect(
      writeTamperedRunState(won, (s) => {
        const dispersed = s.lastEvents.find((ev) => ev.type === 'encounters_dispersed')!;
        const rest = s.lastEvents.filter((ev) => ev.type !== 'encounters_dispersed');
        const exitIdx = rest.findIndex(
          (ev) => ev.type === 'phase_changed' && ev.from === 'battle' && ev.to === 'explore',
        );
        return {
          ...s,
          lastEvents: [...rest.slice(0, exitIdx), dispersed, ...rest.slice(exitIdx)],
        };
      }),
      'forged encounters_dispersed ordered before phase_changed battle->explore',
    ).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });

    // (x) [R2-P1] Forged encounters_dispersed with non-idle aiState ('chasing') on a dispersed encounter
    expect(
      writeTamperedRunState(won, (s) => ({
        ...s,
        dungeon: {
          ...s.dungeon,
          encounters: s.dungeon.encounters.map((enc) =>
            enc.id === firstNonBossId ? { ...enc, aiState: 'chasing' as const } : enc,
          ),
        },
      })),
      'forged encounters_dispersed with non-idle aiState on dispersed encounter',
    ).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });

    // (xi) [R2-P1] Forged encounters_dispersed with duplicate encounterIds
    expect(
      writeTamperedRunState(won, (s) => ({
        ...s,
        lastEvents: s.lastEvents.map((ev) =>
          ev.type === 'encounters_dispersed'
            ? { ...ev, count: 2, encounterIds: [firstNonBossId, firstNonBossId] }
            : ev,
        ),
      })),
      'forged encounters_dispersed with duplicate encounterIds',
    ).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });

    // (xii) [R2-P1] Forged encounters_dispersed with count: 0 and empty encounterIds
    expect(
      writeTamperedRunState(won, (s) => ({
        ...s,
        lastEvents: s.lastEvents.map((ev) =>
          ev.type === 'encounters_dispersed' ? { ...ev, count: 0, encounterIds: [] } : ev,
        ),
      })),
      'forged encounters_dispersed with count: 0',
    ).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });

    // (xiii) [R2-P1] Forged encounters_dispersed while phase === 'battle'
    expect(
      writeTamperedRunState(battleState, (s) => ({
        ...s,
        lastEvents: [
          ...s.lastEvents,
          {
            type: 'encounters_dispersed',
            floor: 5,
            count: livingNonBossesBefore.length,
            encounterIds: livingNonBossesBefore.map((e) => e.id),
          },
        ],
      })),
      'forged encounters_dispersed during active battle phase',
    ).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });
  });

  it('5. Post-Boss walk on 5F traverses formerly occupied tiles with ZERO stray battles and reaches stairsPos victory cleanly', () => {
    const f5 = findFloor5RunWithRichEncounters({ maxFloors: 5 });
    const { battleState, livingNonBossesBefore } = enterBossBattleLeavingNonBossesAlive(f5);
    let cur = slayBossInFinalPhase(battleState);
    expect(cur.phase).toBe('explore');

    // Pick a formerly occupied non-boss tile reachable without hitting static POIs, walk onto it, then to stairsPos!
    let targetFormerPos: Point | null = null;
    let leg1: Direction[] | null = null;
    let leg2: Direction[] | null = null;
    for (const former of livingNonBossesBefore) {
      const p1 = findWalkablePath(cur, cur.dungeon.playerPos, former.pos, {
        avoidUnresolvedEncounters: false,
        avoidActivePois: true,
      });
      if (p1 === null || p1.length === 0) continue;
      const p2 = findWalkablePath(cur, former.pos, cur.dungeon.stairsPos, {
        avoidUnresolvedEncounters: false,
        avoidActivePois: true,
      });
      if (p2 !== null) {
        targetFormerPos = former.pos;
        leg1 = p1;
        leg2 = p2;
        break;
      }
    }
    expect(targetFormerPos).not.toBeNull();
    expect(leg1).not.toBeNull();
    expect(leg2).not.toBeNull();

    // Walk across the formerly occupied tile
    for (const dir of leg1!) {
      cur = step(cur, { type: 'move', dir }, CONTENT_PACK);
      expect(cur.phase).toBe('explore');
      expect(cur.battle).toBeNull();
      expect(cur.lastEvents.some((ev) => ev.type === 'encounter_triggered')).toBe(false);
    }
    expect(cur.dungeon.playerPos).toEqual(targetFormerPos);

    // Continue walking to stairsPos
    for (const dir of leg2!) {
      cur = step(cur, { type: 'move', dir }, CONTENT_PACK);
      expect(cur.phase).toBe('explore');
      expect(cur.battle).toBeNull();
      expect(cur.lastEvents.some((ev) => ev.type === 'encounter_triggered')).toBe(false);
    }
    expect(cur.dungeon.playerPos).toEqual(cur.dungeon.stairsPos);

    // Descend at 5F unlocked stairs -> clean victory!
    const victory = step(cur, { type: 'descend' }, CONTENT_PACK);
    expect(victory.phase).toBe('victory');
    expect(victory.lastEvents).toEqual([
      { type: 'phase_changed', from: 'explore', to: 'victory' },
    ]);
  });

  it('6. Final-floor entry framing (终层 · 镇渊首领) & post-Boss disperse climax whispers & HUD topbar badge work cleanly without regressing 1F-4F', () => {
    // 6A. Descending onto 5F (maxFloors: 5, isBossFloor: true) -> full-HP and recovery whispers both signal 终层 · 镇渊首领 within <= 34 chars
    const f4Full = advanceToFloor(10511, 4, { maxFloors: 5 });
    const f4ReadyFull: RunState = {
      ...f4Full,
      party: {
        ...f4Full.party,
        members: f4Full.party.members.map((m) => ({ ...m, hp: m.maxHp })),
      },
      dungeon: {
        ...f4Full.dungeon,
        playerPos: { ...f4Full.dungeon.stairsPos },
        stairsUnlocked: true,
      },
    };
    const f5EntryFull = step(f4ReadyFull, { type: 'descend' }, CONTENT_PACK);
    const f5FullLine =
      projectRunStateToViewModel(f5EntryFull, { content: CONTENT_PACK }).latestEventLine ?? '';
    expect(f5FullLine).toContain('终层 · 镇渊首领');
    expect(f5FullLine.length).toBeLessThanOrEqual(WHISPER_MAX_CHARS);
    assertCleanCopy(f5FullLine, '5F full-HP entry whisper');

    const f4ReadyRecovery: RunState = {
      ...f4ReadyFull,
      party: {
        ...f4ReadyFull.party,
        members: f4ReadyFull.party.members.map((m, idx) =>
          idx === 0 ? { ...m, hp: 0 } : { ...m, hp: Math.max(1, Math.floor(m.maxHp / 2)) },
        ),
      },
    };
    const f5EntryRecovery = step(f4ReadyRecovery, { type: 'descend' }, CONTENT_PACK);
    const f5RecLine =
      projectRunStateToViewModel(f5EntryRecovery, { content: CONTENT_PACK }).latestEventLine ?? '';
    expect(f5RecLine).toContain('5F（终层 · 镇渊首领）');
    expect(f5RecLine).toContain('复苏');
    expect(f5RecLine).toContain('回血');
    expect(f5RecLine.length).toBeLessThanOrEqual(WHISPER_MAX_CHARS);
    assertCleanCopy(f5RecLine, '5F recovery entry whisper');

    // Legacy 3F Boss floor on 5-floor run keeps exact legacy 镇庭首领层 copy!
    const f2Full = advanceToFloor(10511, 2, { maxFloors: 5 });
    const f3Entry = step(
      {
        ...f2Full,
        party: {
          ...f2Full.party,
          members: f2Full.party.members.map((m) => ({ ...m, hp: m.maxHp })),
        },
        dungeon: {
          ...f2Full.dungeon,
          playerPos: { ...f2Full.dungeon.stairsPos },
          stairsUnlocked: true,
        },
      },
      { type: 'descend' },
      CONTENT_PACK,
    );
    const f3Line =
      projectRunStateToViewModel(f3Entry, { content: CONTENT_PACK }).latestEventLine ?? '';
    expect(f3Line).toContain('镇庭首领层');
    expect(f3Line).not.toContain('终层');

    // 6B. Post-5F-Boss disperse whispers (real damaged-party heal + #1000/+128 budget + pacted + fallback unregistered boss)
    const f5 = findFloor5RunWithRichEncounters({ maxFloors: 5 });
    const { battleState, livingNonBossesBefore } = enterBossBattleLeavingNonBossesAlive(f5);
    // Damage party before slaying so real post-battle recovery produces partyHealAmount > 0!
    const damagedBattle: RunState = {
      ...battleState,
      party: {
        ...battleState.party,
        members: battleState.party.members.map((m) => ({
          ...m,
          hp: Math.max(1, Math.floor(m.maxHp * 0.4)),
        })),
      },
      battle: {
        ...battleState.battle!,
        bossState: {
          ...battleState.battle!.bossState!,
          phase: battleState.battle!.bossState!.maxPhases,
          charge: null,
        },
        enemies: battleState.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, hp: 1, shield: 0 } : { ...e, hp: 0, shield: 0 },
        ),
      },
    };
    const wonSlain = step(
      damagedBattle,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    const defeatedEv = wonSlain.lastEvents.find((ev) => ev.type === 'boss_defeated');
    expect(defeatedEv?.type === 'boss_defeated' && defeatedEv.partyHealAmount > 0).toBe(true);
    const slainVm = projectRunStateToViewModel(wonSlain, { content: CONTENT_PACK });
    const slainLine = slainVm.latestEventLine ?? '';
    expect(slainLine).toContain('终夜伏诛 · 破晓归亭');
    expect(slainLine).toContain('镇渊既平，余孽尽散');
    expect(slainLine).toContain('直赴终阶');
    expect(slainLine).toContain('全队回血 +');
    expect(slainLine).not.toContain('（伏诛退散）');
    expect(slainLine).not.toContain('石阶解封');
    expect(measureCjkEm(slainLine)).toBeLessThanOrEqual(44);
    assertCleanCopy(slainLine, '5F boss slain disperse whisper with real heal');
    expect(resolveExploreLatestEventLine(wonSlain, slainLine)).toBe(slainLine);

    // High-tick (#1000) + large heal (+128) stress case stays <= 44 CJK-em (<= 39 em)
    const highTickHealSlain: RunState = {
      ...wonSlain,
      tick: 1000,
      lastEvents: wonSlain.lastEvents.map((ev) =>
        ev.type === 'boss_defeated' ? { ...ev, partyHealAmount: 128 } : ev,
      ),
    };
    const highTickLine =
      projectRunStateToViewModel(highTickHealSlain, { content: CONTENT_PACK }).latestEventLine ??
      '';
    expect(highTickLine).toContain('#1000 ');
    expect(highTickLine).toContain('全队回血 +128');
    expect(measureCjkEm(highTickLine)).toBeLessThanOrEqual(44);
    assertCleanCopy(highTickLine, '5F high-tick +128 heal disperse whisper');

    // Pacted 5F boss + dispersed whisper (with +51 heal)
    const pactedEvs: SimEvent[] = wonSlain.lastEvents.map((ev) =>
      ev.type === 'boss_defeated'
        ? { ...ev, outcome: 'pacted' as const, partyHealAmount: 51 }
        : ev,
    );
    const wonPactedSynth: RunState = { ...wonSlain, tick: 1000, lastEvents: pactedEvs };
    const pactedLine =
      projectRunStateToViewModel(wonPactedSynth, { content: CONTENT_PACK }).latestEventLine ?? '';
    expect(pactedLine).toContain('终夜归契 · 破晓归亭');
    expect(pactedLine).toContain('镇渊既平，余孽尽散');
    expect(pactedLine).toContain('直赴终阶');
    expect(pactedLine).toContain('全队回血 +51');
    expect(pactedLine).not.toContain('（结契归降）');
    expect(measureCjkEm(pactedLine)).toBeLessThanOrEqual(44);
    assertCleanCopy(pactedLine, '5F boss pacted disperse whisper');
    expect(resolveExploreLatestEventLine(wonPactedSynth, pactedLine)).toBe(pactedLine);

    // Unregistered final-floor boss (encounters_dispersed without boss_defeated)
    const noBossEvState: RunState = {
      ...wonSlain,
      lastEvents: [
        { type: 'phase_changed', from: 'battle', to: 'explore' },
        {
          type: 'encounters_dispersed',
          floor: 5,
          count: livingNonBossesBefore.length,
          encounterIds: livingNonBossesBefore.map((e) => e.id),
        },
      ],
    };
    const fallbackDisperseLine =
      projectRunStateToViewModel(noBossEvState, { content: CONTENT_PACK }).latestEventLine ?? '';
    expect(fallbackDisperseLine).toContain('镇渊既平，余孽尽散');
    expect(fallbackDisperseLine).toContain('直赴终阶');
    expect(measureCjkEm(fallbackDisperseLine)).toBeLessThanOrEqual(55);
    assertCleanCopy(fallbackDisperseLine, 'fallback final-floor disperse whisper');
    expect(resolveExploreLatestEventLine(noBossEvState, fallbackDisperseLine)).toBe(
      fallbackDisperseLine,
    );

    // 6C. HUD floorBadge shows final-floor climax framing on 5/5 while preserving 1F-4F exact copy
    const origDoc = (globalThis as { document?: unknown }).document;
    const origWin = (globalThis as { window?: unknown }).window;
    const fake = createFakeDomForHud();
    (globalThis as { document?: unknown }).document = fake.doc;
    (globalThis as { window?: unknown }).window = {
      matchMedia: () => ({ matches: false }),
      addEventListener: () => {},
      removeEventListener: () => {},
      requestAnimationFrame: () => 0,
      cancelAnimationFrame: () => {},
    };
    try {
      const hud = mountHud(fake.host as unknown as HTMLElement);
      const vm3F = projectRunStateToViewModel(f3Entry, { content: CONTENT_PACK });
      hud.update(vm3F);
      const badge = fake.host.findByClass('nc-floor-badge');
      expect(badge?.textContent).toBe('第 3/5 层');

      const vm5F = projectRunStateToViewModel(f5EntryFull, { content: CONTENT_PACK });
      hud.update(vm5F);
      expect(badge?.textContent).toBe('第 5/5 层 · 终层');
      expect(badge?.title).toBe('第 5/5 层（终层 · 镇渊首领）');

      // Custom non-boss final floor (maxFloors: 4, floor: 4, isBossFloor: false) -> uses （终层） without 镇渊首领!
      const f4CustomFinal = advanceToFloor(10511, 4, { maxFloors: 4 });
      expect(f4CustomFinal.dungeon.isBossFloor).toBe(false);
      const vm4FCustomFinal = projectRunStateToViewModel(f4CustomFinal, { content: CONTENT_PACK });
      hud.update(vm4FCustomFinal);
      expect(badge?.textContent).toBe('第 4/4 层 · 终层');
      expect(badge?.title).toBe('第 4/4 层（终层）');
      expect(badge?.title).not.toContain('镇渊首领');
      hud.destroy();
    } finally {
      if (origDoc === undefined) delete (globalThis as { document?: unknown }).document;
      else (globalThis as { document?: unknown }).document = origDoc;
      if (origWin === undefined) delete (globalThis as { window?: unknown }).window;
      else (globalThis as { window?: unknown }).window = origWin;
    }

    // 6D. Strict simApi public surface guard
    expect(Object.keys(simApi).sort()).toEqual(['createRun', 'stateHash', 'step']);
  });
});
