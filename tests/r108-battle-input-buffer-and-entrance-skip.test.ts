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
      public readonly game = { canvas: null };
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
import {
  BATTLE_ENTRANCE_MS,
  BattleEntranceDirector,
  type BattleEntranceStartOptions,
} from '../src/render/battleEntrance';
import * as battleEntranceMod from '../src/render/battleEntrance';
import * as exploreSceneMod from '../src/scenes/ExploreScene';
import { resolveBattleEntranceTimings } from '../tools/playtest/playthrough';
import {
  BATTLE_TURN_CADENCE_REDUCED_SEC,
  BATTLE_TURN_CADENCE_SEC,
  ExploreScene,
  type DeferredBattleTurnAction,
} from '../src/scenes/ExploreScene';
import {
  createRun,
  step,
  type Direction,
  type Input,
  type RunState,
  type StarterCreatureSpec,
} from '../src/sim/index';
import type { UiViewModel } from '../src/ui/viewModel';

interface ExploreSceneR108Access {
  runState: RunState | null;
  currentVm: UiViewModel;
  battleEntrance: BattleEntranceDirector;
  battleTurnCadenceRemainingSec: number;
  deferredBattleTurnAction: DeferredBattleTurnAction | null;
  lastDispatchedBattleTurnAction: DeferredBattleTurnAction | null;
  bufferedBattleEntranceAction: unknown;
  selectedTargetIndex: number;
  hasManualTargetSelection: boolean;
  reducedMotion: boolean;
  onKeyDown(ev: KeyboardEvent): void;
  onKeyUp(ev: KeyboardEvent): void;
  toggleMotionMode(): void;
  update(time: number, delta: number): void;
  dispatch(input: Input, isRepeat?: boolean, glideCarryoverSec?: number): void;
  refreshViewModel(): void;
  create(): void;
  dispose(): void;
}

const DIR_TO_KEY: Readonly<Record<Direction, string>> = {
  right: 'ArrowRight',
  left: 'ArrowLeft',
  down: 'ArrowDown',
  up: 'ArrowUp',
};

function makeKey(code: string, repeat = false, shiftKey = false): KeyboardEvent {
  return {
    code,
    key: code,
    repeat,
    shiftKey,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    defaultPrevented: false,
    target: null,
    preventDefault() {},
  } as unknown as KeyboardEvent;
}

function findEncounterApproach(
  seed = 3,
  starterParty: readonly StarterCreatureSpec[] = [
    { speciesId: 'echo_eave' },
    { speciesId: 'corrode_moss' },
    { speciesId: 'ember_candle' },
  ],
): { readonly preState: RunState; readonly triggerDir: Direction } {
  const dirs: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] = [
    { dir: 'right', dx: 1, dy: 0 },
    { dir: 'left', dx: -1, dy: 0 },
    { dir: 'down', dx: 0, dy: 1 },
    { dir: 'up', dx: 0, dy: -1 },
  ];
  let st = createRun(seed, {
    starterParty,
    content: CONTENT_PACK,
    rollStarterAffixes: true,
    shrineChoiceMode: true,
  });
  const d = st.dungeon;
  const enc = d.encounters.find((e) => !e.resolved);
  if (!enc) throw new Error('No unresolved encounter');
  const q: Array<{ x: number; y: number; path: Direction[] }> = [
    { x: d.playerPos.x, y: d.playerPos.y, path: [] },
  ];
  const seen = new Set<string>([`${d.playerPos.x},${d.playerPos.y}`]);
  let pathDirs: Direction[] = [];
  while (q.length > 0) {
    const cur = q.shift()!;
    if (Math.abs(cur.x - enc.pos.x) + Math.abs(cur.y - enc.pos.y) <= 1) {
      pathDirs = cur.path;
      break;
    }
    for (const entry of dirs) {
      const nx = cur.x + entry.dx;
      const ny = cur.y + entry.dy;
      const k = `${nx},${ny}`;
      if (
        nx >= 0 &&
        ny >= 0 &&
        nx < d.width &&
        ny < d.height &&
        d.tiles[ny * d.width + nx] !== 'wall' &&
        !seen.has(k)
      ) {
        seen.add(k);
        q.push({ x: nx, y: ny, path: [...cur.path, entry.dir] });
      }
    }
  }
  for (const dir of pathDirs) {
    const next = step(st, { type: 'move', dir }, CONTENT_PACK);
    if (next.phase === 'battle') return { preState: st, triggerDir: dir };
    st = next;
  }
  throw new Error('Failed to reach battle trigger step');
}

function findThreeActiveSkillStarter(): string {
  const sp = CONTENT_PACK.species.find((s) => {
    const activeSkills = s.skillIds
      .map((id) => CONTENT_PACK.skills.find((sk) => sk.id === id))
      .filter((sk) => sk !== undefined && sk.trigger === 'active');
    return activeSkills.length >= 3;
  });
  return sp?.id ?? 'echo_eave';
}

function stepFrames(scene: ExploreSceneR108Access, totalMs: number, stepMs = 20): void {
  const frames = Math.floor(totalMs / stepMs);
  let t = 2000;
  for (let i = 0; i < frames; i += 1) {
    scene.update(t, stepMs);
    t += stepMs;
  }
  const rem = totalMs - frames * stepMs;
  if (rem > 0.001) {
    scene.update(t, rem);
  }
}

describe('R108 [R107-Play-4][P2] — Battle Same-Key Tail Buffer & Non-Boss Fast Entrance Feel', () => {
  const origWindow = (globalThis as { window?: unknown }).window;
  const origDocument = (globalThis as { document?: unknown }).document;
  const origHTMLElement = (globalThis as { HTMLElement?: unknown }).HTMLElement;
  const origHTMLButtonElement = (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement;

  function installGlobals(): void {
    const store = new Map<string, string>();
    (globalThis as { window?: unknown }).window = {
      innerWidth: 1280,
      innerHeight: 720,
      devicePixelRatio: 1,
      location: { search: '?new=1&seed=3' },
      matchMedia: (query: string) => ({
        matches: false,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
      },
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    (globalThis as { document?: unknown }).document = {
      visibilityState: 'visible',
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    if (typeof (globalThis as { HTMLElement?: unknown }).HTMLElement === 'undefined') {
      class MockHTMLElement {}
      class MockHTMLButtonElement extends MockHTMLElement {}
      (globalThis as { HTMLElement?: unknown }).HTMLElement = MockHTMLElement;
      (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement = MockHTMLButtonElement;
    }
  }

  afterEach(() => {
    if (origWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = origWindow;
    if (origDocument === undefined) delete (globalThis as { document?: unknown }).document;
    else (globalThis as { document?: unknown }).document = origDocument;
    if (origHTMLElement === undefined) delete (globalThis as { HTMLElement?: unknown }).HTMLElement;
    else (globalThis as { HTMLElement?: unknown }).HTMLElement = origHTMLElement;
    if (origHTMLButtonElement === undefined) {
      delete (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement;
    } else {
      (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement = origHTMLButtonElement;
    }
  });

  function enterUnlockedBattle(
    scene: ExploreSceneR108Access,
    starterParty?: readonly StarterCreatureSpec[],
  ): void {
    const { preState, triggerDir } = findEncounterApproach(3, starterParty);
    scene.runState = preState;
    scene.onKeyDown(makeKey(DIR_TO_KEY[triggerDir]));
    scene.onKeyUp(makeKey(DIR_TO_KEY[triggerDir]));
    expect(scene.runState?.phase).toBe('battle');
    stepFrames(scene, 1100, 20);
    expect(scene.battleEntrance.isActive()).toBe(false);
    expect(scene.battleEntrance.isInputLocked()).toBe(false);
    const b = scene.runState!.battle!;
    scene.runState = {
      ...scene.runState!,
      party: {
        ...scene.runState!.party,
        members: scene.runState!.party.members.map((m) => ({
          ...m,
          hp: Math.max(m.hp, 250),
          maxHp: Math.max(m.maxHp, 250),
          charge: Math.max(m.charge, 10),
        })),
      },
      battle: {
        ...b,
        maxPactAttempts: 3,
        pactAttempts: 0,
        enemies: b.enemies.map((e) => ({ ...e, hp: 350, maxHp: 350, shield: 0, weakness: 0 })),
      },
    };
    scene.refreshViewModel();
    expect(scene.runState!.battle!.turn).toBe(1);
    expect(scene.battleTurnCadenceRemainingSec).toBe(0);
  }

  function enterBattleWithStats(
    scene: ExploreSceneR108Access,
    opts?: { readonly isBoss?: boolean; readonly battlesWon?: number },
  ): void {
    const isBoss = opts?.isBoss === true;
    const { preState, triggerDir } = findEncounterApproach(3);
    const preparedPre: RunState = {
      ...preState,
      ...(isBoss ? { floor: 3 } : {}),
      stats: {
        ...preState.stats,
        battlesWon: opts?.battlesWon ?? 0,
      },
      dungeon: isBoss
        ? {
            ...preState.dungeon,
            floorIndex: 3,
            isBossFloor: true,
            encounters: preState.dungeon.encounters.map((e) =>
              !e.resolved ? { ...e, tier: 'boss' as const, speciesId: 'corrode_abyss' } : e,
            ),
          }
        : preState.dungeon,
    };
    scene.runState = preparedPre;
    scene.onKeyDown(makeKey(DIR_TO_KEY[triggerDir]));
    scene.onKeyUp(makeKey(DIR_TO_KEY[triggerDir]));
    expect(scene.runState?.phase).toBe('battle');
    expect(scene.runState?.battle?.isBoss).toBe(isBoss);
    expect(scene.battleEntrance.isActive()).toBe(true);
    expect(scene.battleEntrance.isInputLocked()).toBe(true);
  }

  it('exports R108 cadence tail & non-boss entrance timing constants without altering locked BATTLE_TURN_CADENCE_SEC / BATTLE_ENTRANCE_MS', () => {
    expect(BATTLE_TURN_CADENCE_SEC).toBeCloseTo(0.18, 4);
    expect(BATTLE_TURN_CADENCE_REDUCED_SEC).toBeCloseTo(0.08, 4);
    expect(BATTLE_ENTRANCE_MS).toEqual({
      normalTotal: 1020,
      bossTotal: 1560,
      reducedTotal: 840,
    });

    const tailFull = (exploreSceneMod as { BATTLE_TURN_SAME_ACTION_BUFFER_TAIL_SEC?: number })
      .BATTLE_TURN_SAME_ACTION_BUFFER_TAIL_SEC;
    const tailReduced = (
      exploreSceneMod as { BATTLE_TURN_SAME_ACTION_BUFFER_TAIL_REDUCED_SEC?: number }
    ).BATTLE_TURN_SAME_ACTION_BUFFER_TAIL_REDUCED_SEC;
    const confirmBufferMs = (
      exploreSceneMod as { BATTLE_ENTRANCE_NON_BOSS_CONFIRM_BUFFER_MS?: number }
    ).BATTLE_ENTRANCE_NON_BOSS_CONFIRM_BUFFER_MS;
    const fastNonBossMs = (
      battleEntranceMod as {
        BATTLE_ENTRANCE_FAST_NON_BOSS_MS?: { readonly totalMs: number; readonly unlockMs: number };
      }
    ).BATTLE_ENTRANCE_FAST_NON_BOSS_MS;

    expect(tailFull).toBeDefined();
    expect(tailFull!).toBeGreaterThanOrEqual(0.025);
    expect(tailFull!).toBeLessThan(0.035); // Strictly protects R45 +145ms catch-target drop guard
    expect(tailReduced).toBeDefined();
    expect(tailReduced!).toBeGreaterThanOrEqual(0.02);
    expect(tailReduced!).toBeLessThan(0.04); // Strictly protects R45 +40ms reduced-motion drop guard
    expect(confirmBufferMs).toBe(250);
    expect(fastNonBossMs).toBeDefined();
    expect(fastNonBossMs!.unlockMs).toBeLessThanOrEqual(300);
    expect(fastNonBossMs!.unlockMs).toBeGreaterThanOrEqual(220);
    expect(fastNonBossMs!.totalMs).toBeGreaterThan(fastNonBossMs!.unlockMs);
    expect(fastNonBossMs!.totalMs).toBeLessThan(BATTLE_ENTRANCE_MS.normalTotal);
  });

  it('buffers intentional same-key [J]/[K]/[L]/[P] presses after bounce guard (45..180ms skills / 148..180ms pact full, 40..80ms skills / 50..80ms pact reduced) and executes ONCE on unlock while keeping double-tap drop intact', () => {
    installGlobals();
    const threeSkillStarter: readonly StarterCreatureSpec[] = [
      { speciesId: findThreeActiveSkillStarter() },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ];
    const scene = new ExploreScene() as unknown as ExploreSceneR108Access;
    try {
      enterUnlockedBattle(scene, threeSkillStarter);
      const dispatchSpy = vi.spyOn(scene, 'dispatch');

      // 1. Same-key [J] -> [J]: dropped at +40ms (<=45ms accidental bounce guard), BUFFERED at +150ms (30ms before unlock) -> flushes at 180ms!
      const skill0Idx = scene.currentVm.battle!.activeSkills![0]!.skillIndex;
      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.runState!.battle!.turn).toBe(2);
      expect(dispatchSpy).toHaveBeenCalledTimes(1);

      stepFrames(scene, 40, 20);
      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.deferredBattleTurnAction).toBeNull();

      stepFrames(scene, 110, 10); // t = +150ms (remaining = 30ms)
      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.runState!.battle!.turn).toBe(2);
      expect(scene.deferredBattleTurnAction).toEqual({ kind: 'skill', skillIndex: skill0Idx });

      stepFrames(scene, 30, 15); // t = 180ms -> flushes buffered [J] ONCE
      expect(scene.runState!.battle!.turn).toBe(3);
      expect(dispatchSpy).toHaveBeenCalledTimes(2);
      expect(scene.deferredBattleTurnAction).toBeNull();

      // 2. Same-key [K] -> [K] in tail (+160ms) buffers & flushes cleanly at 180ms
      stepFrames(scene, 200, 20);
      const skill1Idx = scene.currentVm.battle!.activeSkills![1]!.skillIndex;
      const callsBeforeK = dispatchSpy.mock.calls.length;
      scene.onKeyDown(makeKey('KeyK'));
      expect(scene.runState!.battle!.turn).toBe(4);
      // Clear cooldown, keep charge full, and restore target status stacks (preserving turn/tick cadence key) so sim executes the 2nd [K]
      scene.runState = {
        ...scene.runState!,
        party: {
          ...scene.runState!.party,
          members: scene.runState!.party.members.map((m) => ({ ...m, charge: 20 })),
        },
        battle: {
          ...scene.runState!.battle!,
          skillCooldowns: {},
          enemies: scene.runState!.battle!.enemies.map((e) => ({
            ...e,
            statuses: [{ id: 'corrode', stacks: 3, duration: 3 }],
          })),
        },
      };
      scene.refreshViewModel();
      stepFrames(scene, 160, 20);
      scene.onKeyDown(makeKey('KeyK'));
      expect(scene.deferredBattleTurnAction).toEqual({ kind: 'skill', skillIndex: skill1Idx });
      stepFrames(scene, 20, 20);
      expect(dispatchSpy).toHaveBeenCalledTimes(callsBeforeK + 2);
      expect(dispatchSpy.mock.calls[callsBeforeK + 1]?.[0]).toMatchObject({
        type: 'use_skill',
        skillIndex: skill1Idx,
      });
      expect(scene.runState!.battle!.turn).toBe(5);
      expect(scene.deferredBattleTurnAction).toBeNull();

      // 3. Same-key [L] -> [L] in tail (+160ms) when 3rd active skill exists
      stepFrames(scene, 200, 20);
      const skill2Slot = scene.currentVm.battle?.activeSkills?.[2];
      if (skill2Slot !== undefined) {
        const turnBeforeL = scene.runState!.battle!.turn;
        const callsBeforeL = dispatchSpy.mock.calls.length;
        scene.onKeyDown(makeKey('KeyL'));
        expect(scene.runState!.battle!.turn).toBe(turnBeforeL + 1);
        scene.runState = {
          ...scene.runState!,
          party: {
            ...scene.runState!.party,
            members: scene.runState!.party.members.map((m) => ({ ...m, charge: 20 })),
          },
          battle: { ...scene.runState!.battle!, skillCooldowns: {} },
        };
        scene.refreshViewModel();
        stepFrames(scene, 160, 20);
        scene.onKeyDown(makeKey('KeyL'));
        expect(scene.deferredBattleTurnAction).toEqual({
          kind: 'skill',
          skillIndex: skill2Slot.skillIndex,
        });
        stepFrames(scene, 20, 20);
        expect(dispatchSpy).toHaveBeenCalledTimes(callsBeforeL + 2);
        expect(dispatchSpy.mock.calls[callsBeforeL + 1]?.[0]).toMatchObject({
          type: 'use_skill',
          skillIndex: skill2Slot.skillIndex,
        });
        expect(scene.runState!.battle!.turn).toBe(turnBeforeL + 2);
        expect(scene.deferredBattleTurnAction).toBeNull();
      }

      // 4. Same-key [P] -> [P] in tail (+160ms) on non-full party buffers & flushes cleanly (while +60ms stays dropped)
      stepFrames(scene, 200, 20);
      const bNow = scene.runState!.battle!;
      scene.runState = {
        ...scene.runState!,
        floorHostility: 250,
        party: {
          ...scene.runState!.party,
          activeIndex: 0,
          members: scene.runState!.party.members.slice(0, 2),
        },
        battle: {
          ...bNow,
          maxPactAttempts: 3,
          pactAttempts: 0,
          enemies: bNow.enemies.map((e) => ({
            ...e,
            hp: 350,
            maxHp: 350,
            shield: 0,
            weakness: 0,
            hostility: 100,
          })),
        },
      };
      scene.refreshViewModel();
      const turnBeforeP = scene.runState!.battle!.turn;
      scene.onKeyDown(makeKey('KeyP'));
      expect(scene.runState!.battle!.turn).toBe(turnBeforeP + 1);
      stepFrames(scene, 60, 20);
      scene.onKeyDown(makeKey('KeyP'));
      expect(scene.deferredBattleTurnAction).toBeNull(); // still dropped at +60ms
      stepFrames(scene, 100, 20); // t = +160ms
      scene.onKeyDown(makeKey('KeyP'));
      expect(scene.deferredBattleTurnAction).toEqual({ kind: 'pact' });
      stepFrames(scene, 20, 20);
      expect(scene.runState!.battle!.turn).toBe(turnBeforeP + 2);
      expect(scene.deferredBattleTurnAction).toBeNull();

      // 5. Reduced motion (80ms cadence): +40ms still dropped, +60ms (20ms before unlock) buffers & flushes at 80ms!
      stepFrames(scene, 200, 20);
      scene.toggleMotionMode();
      expect(scene.reducedMotion).toBe(true);
      const turnBeforeRed = scene.runState!.battle!.turn;
      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.runState!.battle!.turn).toBe(turnBeforeRed + 1);
      stepFrames(scene, 40, 20);
      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.deferredBattleTurnAction).toBeNull();
      stepFrames(scene, 20, 20); // t = +60ms (remaining = 20ms)
      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.deferredBattleTurnAction).toEqual({ kind: 'skill', skillIndex: skill0Idx });
      stepFrames(scene, 20, 20); // t = 80ms -> flushes cleanly
      expect(scene.runState!.battle!.turn).toBe(turnBeforeRed + 2);
      expect(scene.deferredBattleTurnAction).toBeNull();

      // 6. Control: duplicate switch to already-active slot [1] stays dropped even in tail (never buffers a no-op)
      stepFrames(scene, 100, 20);
      scene.onKeyDown(makeKey('Digit2'));
      expect(scene.runState!.party.activeIndex).toBe(1);
      stepFrames(scene, 60, 20);
      scene.onKeyDown(makeKey('Digit2'));
      expect(scene.deferredBattleTurnAction).toBeNull();
    } finally {
      scene.dispose();
    }
  });

  it('shortens repeat non-boss battle entrance lock to <=300ms (after first battle won) while keeping opening non-boss (820ms), Boss (1200ms), and reduced-motion (340ms) ceremonies intact', () => {
    // 1. Direct BattleEntranceDirector fastNonBoss timeline + safety invariants
    const fastDir = new BattleEntranceDirector();
    fastDir.start({
      isBoss: false,
      reducedMotion: false,
      fastNonBoss: true,
      enemyWorldPos: { x: 8, y: 6 },
      playerWorldPos: { x: 7, y: 6 },
      enemyName: '苔蚀幼傀',
      seed: 42,
    } as BattleEntranceStartOptions);

    expect(fastDir.getSnapshot().mode).toBe('normal');
    expect(fastDir.getSnapshot().phase).toBe('alert');
    expect(fastDir.getSnapshot().renderScene).toBe('explore');
    expect(fastDir.isInputLocked()).toBe(true);

    // Advances cleanly through alert -> wipe -> arrive and unlocks by 280ms
    const phases: string[] = [fastDir.getSnapshot().phase];
    let unlockedAtMs: number | null = null;
    for (let ms = 10; ms <= 500; ms += 10) {
      fastDir.update(0.01);
      const snap = fastDir.getSnapshot();
      if (phases[phases.length - 1] !== snap.phase) {
        phases.push(snap.phase);
      }
      if (unlockedAtMs === null && !snap.inputLocked) {
        unlockedAtMs = ms;
      }
    }
    expect(phases).toEqual(['alert', 'wipe', 'arrive', 'idle']);
    expect(unlockedAtMs).not.toBeNull();
    expect(unlockedAtMs!).toBeLessThanOrEqual(300);
    expect(fastDir.isActive()).toBe(false);

    // Boss ignores fastNonBoss flag completely (preserves full 1560ms / 1200ms Boss ceremony)
    const bossDir = new BattleEntranceDirector();
    bossDir.start({
      isBoss: true,
      reducedMotion: false,
      fastNonBoss: true,
      enemyWorldPos: { x: 8, y: 6 },
      playerWorldPos: { x: 7, y: 6 },
      enemyName: '镇碑兽尊',
      seed: 42,
    } as BattleEntranceStartOptions);
    expect(bossDir.getSnapshot().mode).toBe('boss');
    expect(bossDir.getSnapshot().totalMs).toBe(BATTLE_ENTRANCE_MS.bossTotal);
    bossDir.update(0.6);
    expect(bossDir.isInputLocked()).toBe(true);

    // 2. ExploreScene integration: repeat non-boss battle (battlesWon >= 1) unlocks in <= 300ms
    installGlobals();
    {
      const scene = new ExploreScene() as unknown as ExploreSceneR108Access;
      try {
        enterBattleWithStats(scene, { isBoss: false, battlesWon: 1 });
        expect(scene.battleEntrance.getSnapshot().totalMs).toBeLessThan(BATTLE_ENTRANCE_MS.normalTotal);
        stepFrames(scene, 300, 20);
        expect(scene.battleEntrance.isInputLocked()).toBe(false);
        const tickBefore = scene.runState!.tick;
        scene.onKeyDown(makeKey('KeyJ'));
        expect(scene.runState!.tick).toBeGreaterThan(tickBefore);
      } finally {
        scene.dispose();
      }
    }

    // 3. ExploreScene Boss fight with battlesWon >= 3 STILL plays full 1560ms / 1200ms ceremony
    {
      const scene = new ExploreScene() as unknown as ExploreSceneR108Access;
      try {
        enterBattleWithStats(scene, { isBoss: true, battlesWon: 5 });
        expect(scene.battleEntrance.getSnapshot().totalMs).toBe(BATTLE_ENTRANCE_MS.bossTotal);
        stepFrames(scene, 600, 20);
        expect(scene.battleEntrance.isInputLocked()).toBe(true);
      } finally {
        scene.dispose();
      }
    }

    // 4. Opening non-boss battle (battlesWon === 0) STILL plays full 1020ms / 820ms ceremony
    {
      const scene = new ExploreScene() as unknown as ExploreSceneR108Access;
      try {
        enterBattleWithStats(scene, { isBoss: false, battlesWon: 0 });
        expect(scene.battleEntrance.getSnapshot().totalMs).toBe(BATTLE_ENTRANCE_MS.normalTotal);
        stepFrames(scene, 640, 20);
        expect(scene.battleEntrance.isInputLocked()).toBe(true);
      } finally {
        scene.dispose();
      }
    }
  });

  it('buffers Skill 0 on [Space]/[Enter]/[NumpadEnter] after >=250ms in locked non-boss entrance while keeping <250ms, [Escape], and Boss entrances pure-skip (0 turns consumed)', () => {
    installGlobals();

    // 1. Non-boss entrance at >= 250ms: [Space], [Enter], [NumpadEnter] skip AND buffer Skill 0 for next update()
    for (const code of ['Space', 'Enter', 'NumpadEnter'] as const) {
      const scene = new ExploreScene() as unknown as ExploreSceneR108Access;
      try {
        enterBattleWithStats(scene, { isBoss: false, battlesWon: 0 });
        stepFrames(scene, 260, 20); // elapsed = 260ms >= 250ms, still locked
        expect(scene.battleEntrance.isInputLocked()).toBe(true);

        const tickBefore = scene.runState!.tick;
        const dispatchSpy = vi.spyOn(scene, 'dispatch');
        scene.onKeyDown(makeKey(code));
        expect(scene.battleEntrance.isActive(), `${code} skips non-boss entrance at 260ms`).toBe(false);
        expect(scene.battleEntrance.isInputLocked()).toBe(false);
        expect(dispatchSpy).not.toHaveBeenCalled();
        expect(scene.runState!.tick).toBe(tickBefore);

        scene.update(3016, 16.67);
        expect(dispatchSpy, `${code} at >=250ms executes buffered Skill 0 on next frame`).toHaveBeenCalledTimes(1);
        expect(dispatchSpy.mock.calls[0]?.[0]).toMatchObject({ type: 'use_skill', skillIndex: 0 });
      } finally {
        scene.dispose();
      }
    }

    // 2. Non-boss entrance at >= 250ms: [Escape] ALWAYS stays pure-skip (0 turns consumed)
    {
      const scene = new ExploreScene() as unknown as ExploreSceneR108Access;
      try {
        enterBattleWithStats(scene, { isBoss: false, battlesWon: 0 });
        stepFrames(scene, 260, 20);
        const dispatchSpy = vi.spyOn(scene, 'dispatch');
        scene.onKeyDown(makeKey('Escape'));
        expect(scene.battleEntrance.isActive()).toBe(false);
        scene.update(3016, 16.67);
        expect(dispatchSpy).not.toHaveBeenCalled();
      } finally {
        scene.dispose();
      }
    }

    // 3. Non-boss entrance at < 250ms (e.g. 120ms): [Space]/[Enter] stay pure-skip (protects explore inertia!)
    for (const code of ['Space', 'Enter'] as const) {
      const scene = new ExploreScene() as unknown as ExploreSceneR108Access;
      try {
        enterBattleWithStats(scene, { isBoss: false, battlesWon: 0 });
        stepFrames(scene, 120, 20);
        const dispatchSpy = vi.spyOn(scene, 'dispatch');
        scene.onKeyDown(makeKey(code));
        expect(scene.battleEntrance.isActive()).toBe(false);
        scene.update(3016, 16.67);
        expect(dispatchSpy, `${code} at <250ms must NOT blindly attack`).not.toHaveBeenCalled();
      } finally {
        scene.dispose();
      }
    }

    // 4. Boss entrance at >= 250ms (e.g. 400ms): [Space]/[Enter]/[NumpadEnter] stay pure-skip (0 blind attacks on Boss!)
    for (const code of ['Space', 'Enter', 'NumpadEnter'] as const) {
      const scene = new ExploreScene() as unknown as ExploreSceneR108Access;
      try {
        enterBattleWithStats(scene, { isBoss: true, battlesWon: 3 });
        stepFrames(scene, 400, 20);
        expect(scene.battleEntrance.isInputLocked()).toBe(true);
        const dispatchSpy = vi.spyOn(scene, 'dispatch');
        scene.onKeyDown(makeKey(code));
        expect(scene.battleEntrance.isActive()).toBe(false);
        scene.update(3016, 16.67);
        expect(dispatchSpy, `Boss ${code} at 400ms must remain pure-skip`).not.toHaveBeenCalled();
      } finally {
        scene.dispose();
      }
    }
  });

  it('hardens edge cases: Escape cancels tail-buffered same-key press, post-flush re-arms 0..145ms guard, fastNonBoss preserves prewarm()/reset()/opaque wipe seam, and bare prototype stubs never throw', () => {
    installGlobals();

    // 1. Escape cancels a tail-buffered [J]; subsequent tail-buffered [J] flushes ONCE and freshly re-arms accidental guard
    {
      const scene = new ExploreScene() as unknown as ExploreSceneR108Access;
      try {
        enterUnlockedBattle(scene);
        const dispatchSpy = vi.spyOn(scene, 'dispatch');
        scene.onKeyDown(makeKey('KeyJ'));
        expect(scene.runState!.battle!.turn).toBe(2);

        stepFrames(scene, 160, 20);
        scene.onKeyDown(makeKey('KeyJ'));
        expect(scene.deferredBattleTurnAction).toEqual({ kind: 'skill', skillIndex: 0 });

        // Escape before 180ms cancels cleanly -> 0 extra turn!
        scene.onKeyDown(makeKey('Escape'));
        expect(scene.deferredBattleTurnAction).toBeNull();
        stepFrames(scene, 40, 20);
        expect(scene.runState!.battle!.turn).toBe(2);
        expect(dispatchSpy).toHaveBeenCalledTimes(1);

        // Fresh [J] -> tail buffer [J] at +160ms -> flushes at 180ms -> immediate +40ms bounce is STILL dropped!
        scene.onKeyDown(makeKey('KeyJ'));
        expect(scene.runState!.battle!.turn).toBe(3);
        stepFrames(scene, 160, 20);
        scene.onKeyDown(makeKey('KeyJ'));
        stepFrames(scene, 20, 20);
        expect(scene.runState!.battle!.turn).toBe(4);
        expect(scene.battleTurnCadenceRemainingSec).toBeCloseTo(BATTLE_TURN_CADENCE_SEC, 4);

        stepFrames(scene, 40, 20);
        scene.onKeyDown(makeKey('KeyJ'));
        expect(scene.deferredBattleTurnAction).toBeNull();
        stepFrames(scene, 160, 20);
        expect(scene.runState!.battle!.turn).toBe(4);
      } finally {
        scene.dispose();
      }
    }

    // 2. fastNonBoss preserves 100% opaque wipe seam at wp >= 0.5, prewarm() state restore, and reset()
    {
      const dir = new BattleEntranceDirector();
      dir.start({
        isBoss: false,
        reducedMotion: false,
        fastNonBoss: true,
        enemyWorldPos: { x: 8, y: 6 },
        playerWorldPos: { x: 7, y: 6 },
        seed: 77,
      } as BattleEntranceStartOptions);
      dir.update(0.135); // exact wipeMidMs (wp === 0.5)
      const seamSnap = dir.getSnapshot();
      expect(seamSnap.phase).toBe('wipe');
      expect(seamSnap.wipeProgress).toBeCloseTo(0.5, 4);
      expect(seamSnap.renderScene).toBe('battle');

      // prewarm() must restore fastNonBoss state cleanly without reverting to 1020ms normalTotal!
      const noop = () => {};
      const mockCtx = {
        save: noop,
        restore: noop,
        translate: noop,
        scale: noop,
        rotate: noop,
        beginPath: noop,
        closePath: noop,
        moveTo: noop,
        lineTo: noop,
        fill: noop,
        stroke: noop,
        fillRect: noop,
        fillText: noop,
        strokeText: noop,
        setLineDash: noop,
        measureText: (t: string) => ({ width: t.length * 10 }),
        createLinearGradient: () => ({ addColorStop: noop }),
        globalAlpha: 1,
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        lineCap: 'butt',
        lineJoin: 'miter',
        miterLimit: 10,
        font: '12px sans-serif',
        textAlign: 'center',
        textBaseline: 'middle',
      } as unknown as CanvasRenderingContext2D;
      dir.prewarm(mockCtx, 1280, 720);
      expect(dir.getSnapshot().totalMs).toBe(420);
      expect(dir.getSnapshot().phase).toBe('wipe');

      // After reset(), a normal start (without fastNonBoss) cleanly restores 1020ms normalTotal
      dir.reset();
      dir.start({
        isBoss: false,
        reducedMotion: false,
        enemyWorldPos: { x: 8, y: 6 },
        playerWorldPos: { x: 7, y: 6 },
        seed: 77,
      });
      expect(dir.getSnapshot().totalMs).toBe(BATTLE_ENTRANCE_MS.normalTotal);
    }

    // 3. Bare Object.create(ExploreScene.prototype) stub safety for R108 helpers
    {
      const stub = Object.create(ExploreScene.prototype) as {
        getBattleTurnSameActionBufferTailSec: () => number;
        shouldBufferConfirmKeyDuringBattleEntrance: () => boolean;
      };
      expect(() => stub.getBattleTurnSameActionBufferTailSec()).not.toThrow();
      expect(stub.getBattleTurnSameActionBufferTailSec()).toBeGreaterThan(0);
      expect(() => stub.shouldBufferConfirmKeyDuringBattleEntrance()).not.toThrow();
      expect(stub.shouldBufferConfirmKeyDuringBattleEntrance()).toBe(false);
    }
  });

  it('[P1-1] accelerates repeat non-boss reducedMotion entrance (200ms unlock / 360ms total < normal 280ms / 420ms) with 0 camera/slide motion, 100% opaque wipe seam, and clean fastNonBoss -> normal reuse without reset()', () => {
    const fastReducedMs = (
      battleEntranceMod as {
        BATTLE_ENTRANCE_FAST_REDUCED_NON_BOSS_MS?: { readonly totalMs: number; readonly unlockMs: number };
      }
    ).BATTLE_ENTRANCE_FAST_REDUCED_NON_BOSS_MS;
    const fastNormalMs = (
      battleEntranceMod as {
        BATTLE_ENTRANCE_FAST_NON_BOSS_MS?: { readonly totalMs: number; readonly unlockMs: number };
      }
    ).BATTLE_ENTRANCE_FAST_NON_BOSS_MS;
    expect(fastReducedMs).toEqual({ totalMs: 360, unlockMs: 200 });
    expect(fastNormalMs).toBeDefined();
    expect(fastReducedMs!.unlockMs).toBeLessThan(fastNormalMs!.unlockMs);
    expect(fastReducedMs!.totalMs).toBeLessThan(fastNormalMs!.totalMs);

    // 1. Direct BattleEntranceDirector: fastNonBoss + reducedMotion unlocks at exact 200ms, total 360ms, 0 zoom/slide
    const dir = new BattleEntranceDirector();
    dir.start({
      isBoss: false,
      reducedMotion: true,
      fastNonBoss: true,
      enemyWorldPos: { x: 10, y: 6 },
      playerWorldPos: { x: 6, y: 4 },
      enemyName: '苔蚀幼傀',
      seed: 108,
    } as BattleEntranceStartOptions);
    expect(dir.getSnapshot().mode).toBe('reduced');
    expect(dir.getSnapshot().totalMs).toBe(360);
    expect(dir.isInputLocked()).toBe(true);

    // Mid-wipe seam (130ms -> wp === 0.5): battle revealed under 100% opaque reduced veil, zero zoom/slide/particles
    dir.update(0.13);
    const seamSnap = dir.getSnapshot();
    expect(seamSnap.phase).toBe('wipe');
    expect(seamSnap.wipeProgress).toBeCloseTo(0.5, 4);
    expect(seamSnap.renderScene).toBe('battle');
    expect(seamSnap.cameraZoom).toBe(1);
    expect(seamSnap.cameraFocusX).toBe(6);
    expect(seamSnap.cameraFocusY).toBe(4);
    expect(seamSnap.allySlideX).toBe(0);
    expect(seamSnap.foeSlideX).toBe(0);
    expect(seamSnap.inputLocked).toBe(true);

    const opaqueRects: Array<{ readonly w: number; readonly h: number; readonly alpha: number }> = [];
    let reducedPathFills = 0;
    const noop = () => {};
    let curAlpha = 1;
    const reducedCtx = {
      save: noop,
      restore: noop,
      translate: noop,
      scale: noop,
      rotate: noop,
      beginPath: noop,
      closePath: noop,
      moveTo: noop,
      lineTo: noop,
      fill: () => {
        reducedPathFills += 1;
      },
      stroke: noop,
      fillRect: (_x: number, _y: number, w: number, h: number) => {
        opaqueRects.push({ w, h, alpha: curAlpha });
      },
      fillText: noop,
      strokeText: noop,
      setLineDash: noop,
      get globalAlpha() {
        return curAlpha;
      },
      set globalAlpha(v: number) {
        curAlpha = v;
      },
      fillStyle: '',
      strokeStyle: '',
    } as unknown as CanvasRenderingContext2D;
    dir.drawOverlay(reducedCtx, 1280, 720);
    expect(reducedPathFills).toBe(0);
    expect(opaqueRects.some((r) => r.w >= 1280 && r.h >= 720 && r.alpha === 1)).toBe(true);

    // 199ms still locked, 200ms exact unlock while active === true for banner fade
    dir.update(0.069);
    expect(dir.isInputLocked()).toBe(true);
    dir.update(0.001);
    const unlockSnap = dir.getSnapshot();
    expect(unlockSnap.phase).toBe('arrive');
    expect(unlockSnap.active).toBe(true);
    expect(unlockSnap.hudAlpha).toBe(1);
    expect(unlockSnap.inputLocked).toBe(false);
    expect(unlockSnap.cameraZoom).toBe(1);
    expect(unlockSnap.allySlideX).toBe(0);
    expect(unlockSnap.foeSlideX).toBe(0);

    // Completes cleanly at 360ms
    dir.update(0.16);
    expect(dir.isActive()).toBe(false);
    expect(dir.getSnapshot().phase).toBe('idle');

    // 2. Boss in reducedMotion ignores fastNonBoss (stays 840ms total / 340ms unlock)
    dir.start({
      isBoss: true,
      reducedMotion: true,
      fastNonBoss: true,
      enemyWorldPos: { x: 10, y: 6 },
      playerWorldPos: { x: 6, y: 4 },
      seed: 108,
    } as BattleEntranceStartOptions);
    expect(dir.getSnapshot().totalMs).toBe(BATTLE_ENTRANCE_MS.reducedTotal);
    dir.update(0.25);
    expect(dir.isInputLocked()).toBe(true);

    // 3. Reuse WITHOUT reset(): fastNonBoss -> normal cleanly restores 1020ms normalTotal & 820ms lock
    dir.start({
      isBoss: false,
      reducedMotion: false,
      fastNonBoss: true,
      enemyWorldPos: { x: 8, y: 6 },
      playerWorldPos: { x: 7, y: 6 },
      seed: 108,
    } as BattleEntranceStartOptions);
    expect(dir.getSnapshot().totalMs).toBe(420);
    dir.start({
      isBoss: false,
      reducedMotion: false,
      enemyWorldPos: { x: 8, y: 6 },
      playerWorldPos: { x: 7, y: 6 },
      seed: 108,
    });
    expect(dir.getSnapshot().totalMs).toBe(BATTLE_ENTRANCE_MS.normalTotal);
    dir.update(0.64);
    expect(dir.isInputLocked()).toBe(true);

    // 4. ExploreScene integration: reducedMotion + battlesWon >= 1 unlocks at 200ms (< 280ms normal fastNonBoss)
    //    while reducedMotion opening fight (battlesWon === 0) stays 340ms / 840ms!
    installGlobals();
    {
      const scene = new ExploreScene() as unknown as ExploreSceneR108Access;
      try {
        scene.toggleMotionMode();
        expect(scene.reducedMotion).toBe(true);

        // Opening reduced fight (battlesWon === 0): stays 840ms / 340ms unlock
        enterBattleWithStats(scene, { isBoss: false, battlesWon: 0 });
        expect(scene.battleEntrance.getSnapshot().totalMs).toBe(BATTLE_ENTRANCE_MS.reducedTotal);
        stepFrames(scene, 200, 20);
        expect(scene.battleEntrance.isInputLocked()).toBe(true);
        stepFrames(scene, 160, 20); // finish opening lock cleanly before starting battle #2
        expect(scene.battleEntrance.isInputLocked()).toBe(false);

        // Repeat non-boss reduced fight (battlesWon >= 1): 360ms total / 200ms unlock!
        scene.battleEntrance.reset();
        enterBattleWithStats(scene, { isBoss: false, battlesWon: 1 });
        expect(scene.battleEntrance.getSnapshot().mode).toBe('reduced');
        expect(scene.battleEntrance.getSnapshot().totalMs).toBe(360);
        stepFrames(scene, 200, 20);
        expect(scene.battleEntrance.isInputLocked()).toBe(false);
        expect(scene.battleEntrance.isActive()).toBe(true);
      } finally {
        scene.dispose();
      }
    }
  });

  it('[P1-2] syncs resolveBattleEntranceTimings(preset, isBoss, fastNonBoss) with BattleEntranceDirector for normal, os-reduced, ui-reduced, and Boss', () => {
    const resolveFn = resolveBattleEntranceTimings as (
      preset: 'normal' | 'os-reduced' | 'ui-reduced',
      isBoss: boolean,
      fastNonBoss?: boolean,
    ) => {
      readonly expectedTotalMs: number;
      readonly expectedInputUnlockMs: number;
      readonly exactHudThresholdMs: number;
    };

    // Battle #1 (fastNonBoss omitted / false) stays bit-exact with legacy thresholds
    expect(resolveFn('normal', false)).toEqual({
      expectedTotalMs: 1020,
      expectedInputUnlockMs: 820,
      exactHudThresholdMs: 820,
    });
    expect(resolveFn('ui-reduced', false)).toEqual({
      expectedTotalMs: 840,
      expectedInputUnlockMs: 340,
      exactHudThresholdMs: 340,
    });

    // Battle #2+ non-boss (fastNonBoss = true): normal & os-reduced = 280/420, ui-reduced = 200/360 (< normal!)
    const fastNormal = resolveFn('normal', false, true);
    const fastOsReduced = resolveFn('os-reduced', false, true);
    const fastUiReduced = resolveFn('ui-reduced', false, true);
    expect(fastNormal).toEqual({
      expectedTotalMs: 420,
      expectedInputUnlockMs: 280,
      exactHudThresholdMs: 280,
    });
    expect(fastOsReduced).toEqual(fastNormal);
    expect(fastUiReduced).toEqual({
      expectedTotalMs: 360,
      expectedInputUnlockMs: 200,
      exactHudThresholdMs: 200,
    });
    expect(fastUiReduced.expectedInputUnlockMs).toBeLessThan(fastNormal.expectedInputUnlockMs);

    // Boss ignores fastNonBoss = true across all presets
    expect(resolveFn('normal', true, true)).toEqual({
      expectedTotalMs: 1560,
      expectedInputUnlockMs: 1200,
      exactHudThresholdMs: 1200,
    });
    expect(resolveFn('ui-reduced', true, true)).toEqual({
      expectedTotalMs: 840,
      expectedInputUnlockMs: 340,
      exactHudThresholdMs: 340,
    });
  });

  it('[P2-1] shouldBufferConfirmKeyDuringBattleEntrance returns false whenever entrance is inactive or already unlocked (even when elapsedMs >= 250)', () => {
    installGlobals();
    const scene = new ExploreScene() as unknown as ExploreSceneR108Access & {
      shouldBufferConfirmKeyDuringBattleEntrance(): boolean;
    };
    try {
      enterBattleWithStats(scene, { isBoss: false, battlesWon: 0 });

      // Locked at 260ms -> true
      stepFrames(scene, 260, 20);
      expect(scene.battleEntrance.isActive()).toBe(true);
      expect(scene.battleEntrance.isInputLocked()).toBe(true);
      expect(scene.shouldBufferConfirmKeyDuringBattleEntrance()).toBe(true);

      // Unlocked arrive at 820ms (active === true, inputLocked === false, elapsedMs === 820 >= 250) -> MUST be false!
      stepFrames(scene, 560, 20);
      expect(scene.battleEntrance.isActive()).toBe(true);
      expect(scene.battleEntrance.isInputLocked()).toBe(false);
      expect(scene.battleEntrance.getSnapshot().elapsedMs).toBeGreaterThanOrEqual(250);
      expect(scene.shouldBufferConfirmKeyDuringBattleEntrance()).toBe(false);

      // Idle after finish (active === false, inputLocked === false, elapsedMs === 1020 >= 250) -> MUST be false!
      stepFrames(scene, 220, 20);
      expect(scene.battleEntrance.isActive()).toBe(false);
      expect(scene.battleEntrance.isInputLocked()).toBe(false);
      expect(scene.battleEntrance.getSnapshot().elapsedMs).toBeGreaterThanOrEqual(250);
      expect(scene.shouldBufferConfirmKeyDuringBattleEntrance()).toBe(false);
    } finally {
      scene.dispose();
    }
  });
});
