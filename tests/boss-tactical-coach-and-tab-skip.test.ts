import fs from 'node:fs';
import path from 'node:path';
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
import type { BattleEntranceDirector, BattleEntrancePhase } from '../src/render/battleEntrance';
import { ExploreScene } from '../src/scenes/ExploreScene';
import {
  resolveBossBattleTacticalHint,
  resolveExploreOnboardingHint,
  shouldForwardTargetCycleAfterEntranceSkip,
} from '../src/scenes/sceneHelpers';
import {
  createRun,
  step,
  type BattleState,
  type CreatureInstance,
  type Direction,
  type RunState,
  type StarterCreatureSpec,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type { UiViewModel } from '../src/ui/viewModel';

const FORBIDDEN_TERMS = [
  '野兽',
  '收服',
  '驯兽',
  '捕兽',
  '精灵',
  '捕获',
  '捕捉',
  '抓捕',
  '图鉴',
  '道馆',
  '训练家',
  '训练师',
] as const;

const FALSE_OPTION_B_HP_CLAIMS = ['压低敌兽血量', '血量压低', '压低血量'] as const;

function assertCleanTerminology(text: string): void {
  for (const term of FORBIDDEN_TERMS) {
    expect(text, `Forbidden term "${term}" appeared in "${text}"`).not.toContain(term);
  }
  for (const phrase of FALSE_OPTION_B_HP_CLAIMS) {
    expect(text, `False HP pact claim "${phrase}" appeared in "${text}"`).not.toContain(phrase);
  }
}

interface ExploreSceneTrackHAccess {
  runState: RunState | null;
  currentVm: UiViewModel;
  battleEntrance: BattleEntranceDirector;
  selectedTargetIndex: number;
  hasManualTargetSelection: boolean;
  onboardingDismissed: boolean;
  bossCoachDismissed: boolean;
  onKeyDown(ev: KeyboardEvent): void;
  onKeyUp(ev: KeyboardEvent): void;
  update(time: number, delta: number): void;
  refreshViewModel(): void;
  resolveOnboardingHint(snapshot: UiViewModel): ReturnType<typeof resolveExploreOnboardingHint>;
  updatePresentationState(
    input: unknown,
    prevState: RunState,
    nextState: RunState,
    prevBattleView: UiViewModel['battle'],
    glideCarryoverSec?: number,
  ): void;
  dispose(): void;
}

const DIR_TO_KEY: Readonly<Record<Direction, string>> = {
  right: 'ArrowRight',
  left: 'ArrowLeft',
  down: 'ArrowDown',
  up: 'ArrowUp',
};

function makeKey(code: string, repeat = false): KeyboardEvent {
  return {
    code,
    repeat,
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
  let path: Direction[] = [];
  while (q.length > 0) {
    const cur = q.shift()!;
    if (Math.abs(cur.x - enc.pos.x) + Math.abs(cur.y - enc.pos.y) <= 1) {
      path = cur.path;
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
  for (const dir of path) {
    const next = step(st, { type: 'move', dir }, CONTENT_PACK);
    if (next.phase === 'battle') {
      return { preState: st, triggerDir: dir };
    }
    st = next;
  }
  throw new Error('Failed to reach battle trigger step');
}

function makeBossPreState(
  seed = 3,
  starterParty: readonly StarterCreatureSpec[] = [
    { speciesId: 'corrode_rust' },
    { speciesId: 'echo_eave' },
    { speciesId: 'ember_candle' },
  ],
): { readonly preState: RunState; readonly triggerDir: Direction } {
  const { preState, triggerDir } = findEncounterApproach(seed, starterParty);
  const bossEncs = preState.dungeon.encounters.map((e) =>
    !e.resolved ? { ...e, tier: 'boss' as const, speciesId: 'corrode_abyss' } : e,
  );
  return {
    preState: {
      ...preState,
      floor: 3,
      stats: {
        ...preState.stats,
        battlesWon: 4,
        pactsSucceeded: 2,
        pactsAttempted: 3,
      },
      codex: {
        ...preState.codex,
        pactedSpeciesCount: 5,
      },
      dungeon: {
        ...preState.dungeon,
        floorIndex: 3,
        isBossFloor: true,
        encounters: bossEncs,
      },
    },
    triggerDir,
  };
}

function makeFloor3BossBattle(overrides?: {
  readonly floor?: number;
  readonly partySpecs?: readonly StarterCreatureSpec[];
  readonly activeIndex?: number;
  readonly modifyMembers?: (members: readonly CreatureInstance[]) => readonly CreatureInstance[];
  readonly bossSpeciesId?: string;
  readonly bossShield?: number;
  readonly bossHp?: number;
  readonly bossWeakness?: number;
  readonly addSpeciesId?: string;
  readonly addShield?: number;
  readonly enemyShieldBroken?: boolean;
  readonly brokenEnemyUids?: readonly string[];
  readonly pactConditionMet?: boolean;
  readonly pactChanceBp?: number;
  readonly pactAttempts?: number;
  readonly maxPactAttempts?: number;
  readonly isBoss?: boolean;
  readonly battlesWon?: number;
  readonly pactsSucceeded?: number;
  readonly pactsAttempted?: number;
  readonly pactedSpeciesCount?: number;
  readonly selectedTargetIndex?: number;
}): { readonly state: RunState; readonly vm: UiViewModel } {
  const partySpecs = overrides?.partySpecs ?? [
    { speciesId: 'echo_eave' },
    { speciesId: 'corrode_moss' },
    { speciesId: 'ember_candle' },
  ];
  const { preState, triggerDir } = findEncounterApproach(3, partySpecs);
  const baseBattleState = step(preState, { type: 'move', dir: triggerDir }, CONTENT_PACK);
  if (baseBattleState.phase !== 'battle' || baseBattleState.battle === null) {
    throw new Error('Expected battle state');
  }

  const bossSpeciesId = overrides?.bossSpeciesId ?? 'corrode_abyss';
  const bossDef = CONTENT_PACK.species.find((s) => s.id === bossSpeciesId);
  if (!bossDef) throw new Error(`Unknown boss species: ${bossSpeciesId}`);

  const addSpeciesId = overrides?.addSpeciesId ?? 'corrode_rust';
  const addDef = CONTENT_PACK.species.find((s) => s.id === addSpeciesId);
  if (!addDef) throw new Error(`Unknown add species: ${addSpeciesId}`);

  const baseEnemy0 = baseBattleState.battle.enemies[0]!;
  const baseEnemy1 = baseBattleState.battle.enemies[1] ?? baseEnemy0;
  const bossMaxHp = Math.max(80, bossDef.baseStats.maxHp);
  const boss: CreatureInstance = {
    ...baseEnemy0,
    uid: 'foe_boss_0',
    speciesId: bossDef.id,
    element: bossDef.element,
    clan: bossDef.clan,
    row: 'front',
    hp: overrides?.bossHp ?? bossMaxHp,
    maxHp: bossMaxHp,
    shield: overrides?.bossShield ?? 24,
    weakness: overrides?.bossWeakness ?? 0,
    skillIds: bossDef.skillIds,
  };
  const add: CreatureInstance = {
    ...baseEnemy1,
    uid: 'foe_add_1',
    speciesId: addDef.id,
    element: addDef.element,
    clan: addDef.clan,
    row: 'back',
    hp: Math.max(40, addDef.baseStats.maxHp),
    maxHp: Math.max(40, addDef.baseStats.maxHp),
    shield: overrides?.addShield ?? 6,
    weakness: 0,
    skillIds: addDef.skillIds,
  };

  const rawMembers = baseBattleState.party.members;
  const members = overrides?.modifyMembers ? overrides.modifyMembers(rawMembers) : rawMembers;
  const activeIndex = overrides?.activeIndex ?? baseBattleState.party.activeIndex;
  const enemyShieldBroken = overrides?.enemyShieldBroken ?? false;
  const conditionMet = overrides?.pactConditionMet ?? enemyShieldBroken;
  const chanceBp = overrides?.pactChanceBp ?? (enemyShieldBroken ? 4500 : 2200);

  const battle: BattleState = {
    ...baseBattleState.battle,
    isBoss: overrides?.isBoss ?? true,
    enemies: [boss, add],
    enemyShieldBroken,
    ...(overrides?.brokenEnemyUids !== undefined
      ? { brokenEnemyUids: overrides.brokenEnemyUids }
      : {}),
    pactTargetUid: boss.uid,
    pactAttempts: overrides?.pactAttempts ?? 0,
    maxPactAttempts: overrides?.maxPactAttempts ?? 2,
    pactFactors: {
      ...baseBattleState.battle.pactFactors,
      weakness: boss.weakness,
      chanceBp,
      bondCondition: { kind: 'shield_broken' },
      conditionMet,
    },
  };

  const state: RunState = {
    ...baseBattleState,
    floor: overrides?.floor ?? 3,
    party: {
      ...baseBattleState.party,
      activeIndex,
      members,
    },
    stats: {
      ...baseBattleState.stats,
      battlesWon: overrides?.battlesWon ?? 4,
      pactsSucceeded: overrides?.pactsSucceeded ?? 2,
      pactsAttempted: overrides?.pactsAttempted ?? 3,
    },
    codex: {
      ...baseBattleState.codex,
      pactedSpeciesCount: overrides?.pactedSpeciesCount ?? 5,
    },
    battle,
  };

  const vm = projectRunStateToViewModel(state, {
    content: CONTENT_PACK,
    ...(overrides?.selectedTargetIndex !== undefined
      ? { selectedTargetIndex: overrides.selectedTargetIndex }
      : {}),
  });

  return { state, vm };
}

describe('Track H: Smooth Non-Swallowed [Tab]/[Q] During Battle Entrance `arrive`', () => {
  const origWindow = (globalThis as { window?: unknown }).window;
  const origHTMLElement = (globalThis as { HTMLElement?: unknown }).HTMLElement;
  const origHTMLButtonElement = (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement;

  function installWindow(): void {
    if (typeof (globalThis as { HTMLElement?: unknown }).HTMLElement === 'undefined') {
      class MockHTMLElement {}
      class MockHTMLButtonElement extends MockHTMLElement {}
      (globalThis as { HTMLElement?: unknown }).HTMLElement = MockHTMLElement;
      (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement = MockHTMLButtonElement;
    }
    const store = new Map<string, string>();
    (globalThis as { window?: unknown }).window = {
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
  }

  afterEach(() => {
    if (origWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = origWindow;
    if (origHTMLElement === undefined) delete (globalThis as { HTMLElement?: unknown }).HTMLElement;
    else (globalThis as { HTMLElement?: unknown }).HTMLElement = origHTMLElement;
    if (origHTMLButtonElement === undefined) {
      delete (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement;
    } else {
      (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement = origHTMLButtonElement;
    }
  });

  it('shouldForwardTargetCycleAfterEntranceSkip returns true ONLY for arrive and false for idle/alert/wipe', () => {
    const cases: readonly { readonly phase: BattleEntrancePhase; readonly expected: boolean }[] = [
      { phase: 'idle', expected: false },
      { phase: 'alert', expected: false },
      { phase: 'wipe', expected: false },
      { phase: 'arrive', expected: true },
    ];
    for (const c of cases) {
      expect(shouldForwardTargetCycleAfterEntranceSkip(c.phase)).toBe(c.expected);
    }
  });

  it('pressing [Tab] or [Q] during arrive skips entrance AND cycles target in ONE keypress with 0 turns consumed', () => {
    installWindow();
    const { preState, triggerDir } = findEncounterApproach(3);

    for (const keyCode of ['Tab', 'KeyQ'] as const) {
      const scene = new ExploreScene() as unknown as ExploreSceneTrackHAccess;
      try {
        scene.runState = preState;
        scene.onKeyDown(makeKey(DIR_TO_KEY[triggerDir]));
        scene.onKeyUp(makeKey(DIR_TO_KEY[triggerDir]));

        expect(scene.runState?.phase).toBe('battle');
        expect(scene.runState!.battle!.enemies.filter((e) => e.hp > 0).length).toBeGreaterThanOrEqual(
          2,
        );

        // Advance into `arrive` phase
        let t = 1000;
        let guard = 0;
        while (scene.battleEntrance.getSnapshot().phase !== 'arrive' && guard < 80) {
          scene.update(t, 16.67);
          t += 16.67;
          guard += 1;
        }
        expect(scene.battleEntrance.isActive()).toBe(true);
        expect(scene.battleEntrance.getSnapshot().phase).toBe('arrive');
        expect(scene.selectedTargetIndex).toBe(0);
        expect(scene.hasManualTargetSelection).toBe(false);

        const tickBefore = scene.runState!.tick;
        const foe1Name = scene.currentVm.battle!.foes[1]!.name;

        // ONE keypress during `arrive`: skips entrance AND immediately forwards cycleBattleTarget:
        // for echo_eave (`rowTarget='back'`) facing front+back foes, 1st press locks front foe 0 ([R105-Play-1]),
        // and 2nd press shifts target 0 -> 1 with 0 turns consumed!
        scene.onKeyDown(makeKey(keyCode));

        expect(scene.battleEntrance.isActive()).toBe(false);
        expect(scene.selectedTargetIndex).toBe(0);
        expect(scene.hasManualTargetSelection).toBe(true);
        expect(scene.runState!.tick).toBe(tickBefore);

        scene.onKeyDown(makeKey(keyCode));
        expect(scene.selectedTargetIndex).toBe(1);
        expect(scene.hasManualTargetSelection).toBe(true);
        expect(scene.currentVm.battle?.selectedTargetName).toBe(foe1Name);
        expect(scene.runState!.tick).toBe(tickBefore);
      } finally {
        scene.dispose();
      }
    }
  });

  it('pressing [Tab] during wipe or alert skips entrance ONLY (no blind target shift)', () => {
    installWindow();
    const { preState, triggerDir } = findEncounterApproach(3);

    // 1. During `alert`
    const alertScene = new ExploreScene() as unknown as ExploreSceneTrackHAccess;
    try {
      alertScene.runState = preState;
      alertScene.onKeyDown(makeKey(DIR_TO_KEY[triggerDir]));
      alertScene.onKeyUp(makeKey(DIR_TO_KEY[triggerDir]));

      expect(alertScene.battleEntrance.getSnapshot().phase).toBe('alert');
      const tickBefore = alertScene.runState!.tick;

      alertScene.onKeyDown(makeKey('Tab'));

      expect(alertScene.battleEntrance.isActive()).toBe(false);
      expect(alertScene.selectedTargetIndex).toBe(0);
      expect(alertScene.hasManualTargetSelection).toBe(false);
      expect(alertScene.runState!.tick).toBe(tickBefore);
    } finally {
      alertScene.dispose();
    }

    // 2. During `wipe`
    const wipeScene = new ExploreScene() as unknown as ExploreSceneTrackHAccess;
    try {
      wipeScene.runState = preState;
      wipeScene.onKeyDown(makeKey(DIR_TO_KEY[triggerDir]));
      wipeScene.onKeyUp(makeKey(DIR_TO_KEY[triggerDir]));

      let t = 1000;
      let guard = 0;
      while (wipeScene.battleEntrance.getSnapshot().phase !== 'wipe' && guard < 40) {
        wipeScene.update(t, 16.67);
        t += 16.67;
        guard += 1;
      }
      expect(wipeScene.battleEntrance.isActive()).toBe(true);
      expect(wipeScene.battleEntrance.getSnapshot().phase).toBe('wipe');
      const tickBefore = wipeScene.runState!.tick;

      wipeScene.onKeyDown(makeKey('Tab'));

      expect(wipeScene.battleEntrance.isActive()).toBe(false);
      expect(wipeScene.selectedTargetIndex).toBe(0);
      expect(wipeScene.hasManualTargetSelection).toBe(false);
      expect(wipeScene.runState!.tick).toBe(tickBefore);
    } finally {
      wipeScene.dispose();
    }
  });

  it('pressing turn-consuming keys ([J]/[K]/[L]/[P]/[F]/[2]) during arrive skips entrance ONLY and never executes blind actions', () => {
    installWindow();
    const { preState, triggerDir } = findEncounterApproach(3);
    // [R102-Play-1]: Use a 3-active-skill lead (corrode_moss) for [L] so KeyL is a real bound skill,
    // while confirming unbound KeyL on a 2-active-skill starter (echo_eave) stays safely ignored!
    const { preState: threeSkillPreState, triggerDir: threeSkillTriggerDir } = findEncounterApproach(3, [
      { speciesId: 'corrode_moss' },
      { speciesId: 'echo_eave' },
      { speciesId: 'ember_candle' },
    ]);

    for (const code of ['KeyJ', 'KeyK', 'KeyL', 'KeyP', 'KeyF', 'Digit2'] as const) {
      const scene = new ExploreScene() as unknown as ExploreSceneTrackHAccess;
      try {
        const useThreeSkill = code === 'KeyL';
        scene.runState = useThreeSkill ? threeSkillPreState : preState;
        const dir = useThreeSkill ? threeSkillTriggerDir : triggerDir;
        scene.onKeyDown(makeKey(DIR_TO_KEY[dir]));
        scene.onKeyUp(makeKey(DIR_TO_KEY[dir]));

        let t = 1000;
        let guard = 0;
        while (scene.battleEntrance.getSnapshot().phase !== 'arrive' && guard < 80) {
          scene.update(t, 16.67);
          t += 16.67;
          guard += 1;
        }
        expect(scene.battleEntrance.isActive()).toBe(true);
        expect(scene.battleEntrance.getSnapshot().phase).toBe('arrive');

        const tickBefore = scene.runState!.tick;
        const activeIdxBefore = scene.runState!.party.activeIndex;
        const pactsBefore = scene.runState!.stats.pactsAttempted;

        scene.onKeyDown(makeKey(code));

        expect(scene.battleEntrance.isActive()).toBe(false);
        expect(scene.runState!.phase).toBe('battle');
        expect(scene.runState!.tick).toBe(tickBefore);
        expect(scene.runState!.party.activeIndex).toBe(activeIdxBefore);
        expect(scene.runState!.stats.pactsAttempted).toBe(pactsBefore);
        expect(scene.selectedTargetIndex).toBe(0);
      } finally {
        scene.dispose();
      }
    }

    // Unbound KeyL on 2-active-skill lead (echo_eave) stays ignored during locked arrive without aborting entrance
    {
      const scene = new ExploreScene() as unknown as ExploreSceneTrackHAccess;
      try {
        scene.runState = preState;
        scene.onKeyDown(makeKey(DIR_TO_KEY[triggerDir]));
        scene.onKeyUp(makeKey(DIR_TO_KEY[triggerDir]));
        let t = 1000;
        let guard = 0;
        while (scene.battleEntrance.getSnapshot().phase !== 'arrive' && guard < 80) {
          scene.update(t, 16.67);
          t += 16.67;
          guard += 1;
        }
        expect(scene.battleEntrance.isActive()).toBe(true);
        scene.onKeyDown(makeKey('KeyL'));
        expect(scene.battleEntrance.isActive()).toBe(true);
      } finally {
        scene.dispose();
      }
    }
  });
});

describe('Track H: Boss-Floor Tactical Shield-Break & Heavy-Corrode Coach', () => {
  const origWindow = (globalThis as { window?: unknown }).window;
  const origHTMLElement = (globalThis as { HTMLElement?: unknown }).HTMLElement;
  const origHTMLButtonElement = (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement;

  function installWindow(): void {
    if (typeof (globalThis as { HTMLElement?: unknown }).HTMLElement === 'undefined') {
      class MockHTMLElement {}
      class MockHTMLButtonElement extends MockHTMLElement {}
      (globalThis as { HTMLElement?: unknown }).HTMLElement = MockHTMLElement;
      (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement = MockHTMLButtonElement;
    }
    const store = new Map<string, string>();
    (globalThis as { window?: unknown }).window = {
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
  }

  afterEach(() => {
    if (origWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = origWindow;
    if (origHTMLElement === undefined) delete (globalThis as { HTMLElement?: unknown }).HTMLElement;
    else (globalThis as { HTMLElement?: unknown }).HTMLElement = origHTMLElement;
    if (origHTMLButtonElement === undefined) {
      delete (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement;
    } else {
      (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement = origHTMLButtonElement;
    }
  });

  it('Priority 1: coaches exact active [J]/[K]/[L] strip_shield skill with accurate highlightAction on Floor 3/5 Boss', () => {
    // Case A: [J] (`skill0`) strip_shield on explicit `shield_broken` Boss (`seal_edict`) -> claims `[P]` unlock!
    const caseJ = makeFloor3BossBattle({
      partySpecs: [
        { speciesId: 'corrode_rust' },
        { speciesId: 'echo_eave' },
        { speciesId: 'ember_candle' },
      ],
      bossSpeciesId: 'seal_edict',
      bossShield: 24,
      enemyShieldBroken: false,
    });
    const hintJ = resolveBossBattleTacticalHint(caseJ.state, caseJ.vm, CONTENT_PACK);
    expect(hintJ).not.toBeNull();
    expect(hintJ!.stepTag).toBe('镇守破盾');
    expect(hintJ!.highlightAction).toBe('skill0');
    expect(hintJ!.text).toBe(
      '镇守「敕印兽」尚余 24 盾：先按 [J] 施放「锈牙裂甲」剥盾裂甲，击碎护盾后解锁 [P] 结契！',
    );
    assertCleanTerminology(hintJ!.text);

    // Case B: [K] (`skill1`) strip_shield (`corrode_dissolve` `化盾溶骨`, cost 1 charge) on non-`shield_broken` F5 Boss (`corrode_fume`)
    const caseK = makeFloor3BossBattle({
      floor: 5,
      bossSpeciesId: 'corrode_fume',
      bossShield: 30,
      enemyShieldBroken: false,
      modifyMembers: (members) =>
        members.map((m, idx) =>
          idx === 0
            ? { ...m, charge: 1, skillIds: ['echo_chirp', 'corrode_dissolve'] }
            : m,
        ),
    });
    const hintK = resolveBossBattleTacticalHint(caseK.state, caseK.vm, CONTENT_PACK);
    expect(hintK).not.toBeNull();
    expect(hintK!.stepTag).toBe('镇守破盾');
    expect(hintK!.highlightAction).toBe('skill1');
    expect(hintK!.text).toBe(
      '镇守「瘴蚀兽」尚余 30 盾：先按 [K] 施放「化盾溶骨」剥盾裂甲，击碎护盾后再推进结契或集中攻破！',
    );
    expect(hintK!.text).not.toContain('解锁 [P] 结契');
    assertCleanTerminology(hintK!.text);

    // Case C: [L] (`skill2`) strip_shield (`ember_split_root` `燃根破垒`, hp_pct cost 10%) on non-`shield_broken` F5 Boss (`ember_kiln`)
    const caseL = makeFloor3BossBattle({
      floor: 5,
      bossSpeciesId: 'ember_kiln',
      bossShield: 18,
      enemyShieldBroken: false,
      modifyMembers: (members) =>
        members.map((m, idx) =>
          idx === 0
            ? {
                ...m,
                hp: 80,
                maxHp: 80,
                skillIds: ['echo_chirp', 'echo_resonator', 'ember_split_root'],
              }
            : m,
        ),
    });
    const hintL = resolveBossBattleTacticalHint(caseL.state, caseL.vm, CONTENT_PACK);
    expect(hintL).not.toBeNull();
    expect(hintL!.stepTag).toBe('镇守破盾');
    expect(hintL!.highlightAction).toBe('skill2');
    expect(hintL!.text).toBe(
      '镇守「窑烬兽」尚余 18 盾：先按 [L] 施放「燃根破垒」剥盾裂甲，击碎护盾后再推进结契或集中攻破！',
    );
    expect(hintL!.text).not.toContain('解锁 [P] 结契');
    assertCleanTerminology(hintL!.text);
  });

  it('Priority 1: falls back to living bench strip_shield ally when active ally lacks castable strip_shield, and ignores on_enter passives', () => {
    // Active ally has NO active strip_shield (only an `on_enter` passive `ember_quench` + non-strip active skills);
    // Bench slot [2] (`corrode_rust`) has castable `corrode_rend` (`锈牙裂甲`).
    const benchCase = makeFloor3BossBattle({
      partySpecs: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_rust' },
        { speciesId: 'ember_candle' },
      ],
      bossSpeciesId: 'corrode_abyss',
      bossShield: 20,
      enemyShieldBroken: false,
      modifyMembers: (members) =>
        members.map((m, idx) =>
          idx === 0 ? { ...m, skillIds: ['ember_quench', 'echo_chirp', 'echo_resonator'] } : m,
        ),
    });
    const benchHint = resolveBossBattleTacticalHint(benchCase.state, benchCase.vm, CONTENT_PACK);
    expect(benchHint).not.toBeNull();
    expect(benchHint!.stepTag).toBe('镇守破盾');
    expect(benchHint!.highlightAction).toBeNull();
    expect(benchHint!.text).toBe(
      '镇守「渊蚀兽」尚余 20 盾：可按 [2] 切出「锈蚀兽」施放「锈牙裂甲」破盾，击碎护盾后再推进结契或集中攻破！',
    );
    expect(benchHint!.text).not.toContain('解锁 [P] 结契');
    assertCleanTerminology(benchHint!.text);

    // Same bench case against an explicit `shield_broken` boss (`seal_edict`) -> unlocks `[P]`
    const benchShieldBoss = makeFloor3BossBattle({
      partySpecs: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_rust' },
        { speciesId: 'ember_candle' },
      ],
      bossSpeciesId: 'seal_edict',
      bossShield: 20,
      enemyShieldBroken: false,
      modifyMembers: (members) =>
        members.map((m, idx) =>
          idx === 0 ? { ...m, skillIds: ['ember_quench', 'echo_chirp', 'echo_resonator'] } : m,
        ),
    });
    const benchShieldHint = resolveBossBattleTacticalHint(
      benchShieldBoss.state,
      benchShieldBoss.vm,
      CONTENT_PACK,
    );
    expect(benchShieldHint!.text).toBe(
      '镇守「敕印兽」尚余 20 盾：可按 [2] 切出「锈蚀兽」施放「锈牙裂甲」破盾，击碎护盾后解锁 [P] 结契！',
    );
    assertCleanTerminology(benchShieldHint!.text);

    // When active ally's strip_shield (`corrode_dissolve`) is blocked by insufficient charge (0 < 1)
    // AND bench has no strip_shield -> generic WuXing shield-break fallback (honest non-shield_broken vs shield_broken)
    const genericCase = makeFloor3BossBattle({
      partySpecs: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      bossSpeciesId: 'corrode_abyss',
      bossShield: 16,
      enemyShieldBroken: false,
      modifyMembers: (members) =>
        members.map((m, idx) =>
          idx === 0 ? { ...m, charge: 0, skillIds: ['echo_chirp', 'corrode_dissolve'] } : m,
        ),
    });
    const genericHint = resolveBossBattleTacticalHint(
      genericCase.state,
      genericCase.vm,
      CONTENT_PACK,
    );
    expect(genericHint).not.toBeNull();
    expect(genericHint!.stepTag).toBe('镇守破盾');
    expect(genericHint!.highlightAction).toBeNull();
    expect(genericHint!.text).toBe(
      '镇守「渊蚀兽」尚余 16 盾：集中攻击或用五行克制击碎护盾！',
    );
    expect(genericHint!.text).not.toContain('破盾后方可按 [P] 结契');
    assertCleanTerminology(genericHint!.text);

    const genericShieldBoss = makeFloor3BossBattle({
      partySpecs: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      bossSpeciesId: 'seal_edict',
      bossShield: 16,
      enemyShieldBroken: false,
      modifyMembers: (members) =>
        members.map((m, idx) =>
          idx === 0 ? { ...m, charge: 0, skillIds: ['echo_chirp', 'corrode_dissolve'] } : m,
        ),
    });
    const genericShieldHint = resolveBossBattleTacticalHint(
      genericShieldBoss.state,
      genericShieldBoss.vm,
      CONTENT_PACK,
    );
    expect(genericShieldHint!.text).toBe(
      '镇守「敕印兽」尚余 16 盾：集中攻击或用五行克制击碎护盾，破盾后方可按 [P] 结契！',
    );
    assertCleanTerminology(genericShieldHint!.text);

    // Per-UID shield_broken isolation: add's shield broken (`brokenEnemyUids: ['foe_add_1']`)
    // does NOT silence Boss shield-break coaching while Boss still holds shield!
    const addBrokenOnly = makeFloor3BossBattle({
      partySpecs: [
        { speciesId: 'corrode_rust' },
        { speciesId: 'echo_eave' },
        { speciesId: 'ember_candle' },
      ],
      bossSpeciesId: 'corrode_abyss',
      bossShield: 14,
      enemyShieldBroken: true,
      brokenEnemyUids: ['foe_add_1'],
    });
    const addOnlyHint = resolveBossBattleTacticalHint(
      addBrokenOnly.state,
      addBrokenOnly.vm,
      CONTENT_PACK,
    );
    expect(addOnlyHint).not.toBeNull();
    expect(addOnlyHint!.stepTag).toBe('镇守破盾');
    expect(addOnlyHint!.highlightAction).toBe('skill0');
  });

  it('Priority 2: warns on heavy corrode (>= 3 stacks, or >= 2 stacks at <= 35% HP) after boss shield is down', () => {
    // 3 stacks corrode at full HP -> Priority 2 fires
    const heavyCorrode = makeFloor3BossBattle({
      bossShield: 0,
      enemyShieldBroken: true,
      brokenEnemyUids: ['foe_boss_0'],
      modifyMembers: (members) =>
        members.map((m, idx) =>
          idx === 0
            ? {
                ...m,
                hp: m.maxHp,
                statuses: [{ id: 'corrode', stacks: 3, duration: 2 }],
              }
            : m,
        ),
    });
    const corrodeHint = resolveBossBattleTacticalHint(
      heavyCorrode.state,
      heavyCorrode.vm,
      CONTENT_PACK,
    );
    expect(corrodeHint).not.toBeNull();
    expect(corrodeHint!.stepTag).toBe('镇守腐毒');
    expect(corrodeHint!.highlightAction).toBeNull();
    expect(corrodeHint!.text).toBe(
      '当前主战身中 3 层「腐蚀」，回合末将受重创并削甲，注意回复、叠盾或按 [1/2/3] 换阵止损！',
    );
    assertCleanTerminology(corrodeHint!.text);

    // 2 stacks corrode at exact 35% HP boundary -> Priority 2 fires
    const lowHpCorrode = makeFloor3BossBattle({
      bossShield: 0,
      enemyShieldBroken: true,
      brokenEnemyUids: ['foe_boss_0'],
      modifyMembers: (members) =>
        members.map((m, idx) =>
          idx === 0
            ? {
                ...m,
                hp: 35,
                maxHp: 100,
                statuses: [{ id: 'corrode', stacks: 2, duration: 2 }],
              }
            : m,
        ),
    });
    const lowHpHint = resolveBossBattleTacticalHint(
      lowHpCorrode.state,
      lowHpCorrode.vm,
      CONTENT_PACK,
    );
    expect(lowHpHint).not.toBeNull();
    expect(lowHpHint!.stepTag).toBe('镇守腐毒');
    expect(lowHpHint!.text).toContain('2 层「腐蚀」');
    expect(lowHpHint!.highlightAction).toBeNull();

    // 2 stacks corrode at 36% HP -> does NOT trigger Priority 2 (falls through to Priority 3)
    const aboveThreshold = makeFloor3BossBattle({
      bossShield: 0,
      enemyShieldBroken: true,
      brokenEnemyUids: ['foe_boss_0'],
      pactConditionMet: true,
      pactChanceBp: 4500,
      modifyMembers: (members) =>
        members.map((m, idx) =>
          idx === 0
            ? {
                ...m,
                hp: 36,
                maxHp: 100,
                statuses: [{ id: 'corrode', stacks: 2, duration: 2 }],
              }
            : m,
        ),
    });
    const aboveHint = resolveBossBattleTacticalHint(
      aboveThreshold.state,
      aboveThreshold.vm,
      CONTENT_PACK,
    );
    expect(aboveHint).not.toBeNull();
    expect(aboveHint!.stepTag).toBe('破盾契机');

    // Priority 1 (Boss shield intact) takes precedence over Priority 2 (heavy corrode)
    const shieldAndCorrode = makeFloor3BossBattle({
      bossShield: 12,
      enemyShieldBroken: false,
      modifyMembers: (members) =>
        members.map((m, idx) =>
          idx === 0 ? { ...m, statuses: [{ id: 'corrode', stacks: 4, duration: 2 }] } : m,
        ),
    });
    const p1Wins = resolveBossBattleTacticalHint(
      shieldAndCorrode.state,
      shieldAndCorrode.vm,
      CONTENT_PACK,
    );
    expect(p1Wins).not.toBeNull();
    expect(p1Wins!.stepTag).toBe('镇守破盾');
  });

  it('Priority 3: coaches post-shield-break pact opening accurately for shield_broken vs non-shield_broken bosses and highlights [P] only when chancePct >= 40', () => {
    // 1. Explicit `shield_broken` boss (`seal_edict`) with high chance (>= 40%) -> highlights `'pact'` & says `护盾已破、结契口已开！`
    const shieldBossReady = makeFloor3BossBattle({
      bossSpeciesId: 'seal_edict',
      bossShield: 0,
      bossWeakness: 3,
      enemyShieldBroken: true,
      brokenEnemyUids: ['foe_boss_0'],
      pactConditionMet: true,
      pactChanceBp: 4600,
    });
    const shieldBossHint = resolveBossBattleTacticalHint(
      shieldBossReady.state,
      shieldBossReady.vm,
      CONTENT_PACK,
    );
    expect(shieldBossHint).not.toBeNull();
    expect(shieldBossHint!.mode).toBe('battle_pact');
    expect(shieldBossHint!.stepTag).toBe('破盾契机');
    expect(shieldBossHint!.highlightAction).toBe('pact');
    expect(shieldBossHint!.text).toBe(
      '「敕印兽」护盾已破、结契口已开！叠高「虚弱」后按 [P] 尝试结契，或趁碎盾击溃解锁石阶！',
    );
    assertCleanTerminology(shieldBossHint!.text);

    // 2. Non-`shield_broken` boss (`corrode_abyss`, `min_weakness`) once BOTH shield broken AND conditionMet -> accurate copy
    const readyHigh = makeFloor3BossBattle({
      bossSpeciesId: 'corrode_abyss',
      bossShield: 0,
      bossWeakness: 3,
      enemyShieldBroken: true,
      brokenEnemyUids: ['foe_boss_0'],
      pactConditionMet: true,
      pactChanceBp: 4600,
    });
    const highHint = resolveBossBattleTacticalHint(readyHigh.state, readyHigh.vm, CONTENT_PACK);
    expect(highHint).not.toBeNull();
    expect(highHint!.mode).toBe('battle_pact');
    expect(highHint!.stepTag).toBe('破盾契机');
    expect(highHint!.highlightAction).toBe('pact');
    expect(highHint!.text).toBe(
      '「渊蚀兽」护盾已破且结契条件已达成！叠高「虚弱」后按 [P] 尝试结契，或趁碎盾击溃解锁石阶！',
    );
    assertCleanTerminology(highHint!.text);

    // 3. Non-`shield_broken` boss (`corrode_abyss`) with shield broken but conditionMet === false -> null (never lies!)
    const condUnmet = makeFloor3BossBattle({
      bossSpeciesId: 'corrode_abyss',
      bossShield: 0,
      bossWeakness: 0,
      enemyShieldBroken: true,
      brokenEnemyUids: ['foe_boss_0'],
      pactConditionMet: false,
      pactChanceBp: 4600,
    });
    expect(resolveBossBattleTacticalHint(condUnmet.state, condUnmet.vm, CONTENT_PACK)).toBeNull();

    // 4. Lower chance (< 40%) -> still shows `破盾契机` copy, `highlightAction: null`
    const readyLow = makeFloor3BossBattle({
      bossSpeciesId: 'corrode_abyss',
      bossShield: 0,
      bossWeakness: 0,
      enemyShieldBroken: true,
      brokenEnemyUids: ['foe_boss_0'],
      pactConditionMet: true,
      pactChanceBp: 2800,
    });
    const lowHint = resolveBossBattleTacticalHint(readyLow.state, readyLow.vm, CONTENT_PACK);
    expect(lowHint).not.toBeNull();
    expect(lowHint!.stepTag).toBe('破盾契机');
    expect(lowHint!.highlightAction).toBeNull();
    assertCleanTerminology(lowHint!.text);

    // 5. Targeting back add (`selectedTargetIndex: 1`) -> off-target Priority 3 coaches [Tab] -> [P] with highlightAction: null (R20 #3 [P1])
    const targetingAdd = makeFloor3BossBattle({
      bossSpeciesId: 'corrode_abyss',
      bossShield: 0,
      enemyShieldBroken: true,
      brokenEnemyUids: ['foe_boss_0'],
      pactConditionMet: true,
      pactChanceBp: 5000,
      selectedTargetIndex: 1,
    });
    const offTargetHint = resolveBossBattleTacticalHint(
      targetingAdd.state,
      targetingAdd.vm,
      CONTENT_PACK,
    );
    expect(offTargetHint).not.toBeNull();
    expect(offTargetHint!.mode).toBe('battle_pact');
    expect(offTargetHint!.stepTag).toBe('破盾契机');
    expect(offTargetHint!.highlightAction).toBeNull();
    expect(offTargetHint!.text).toContain('先按 [Tab] 切回镇守');
    assertCleanTerminology(offTargetHint!.text);
  });

  it('RedTeam R1 regressions: P1-1 fallback boss, P1-2 single-target vs AoE Tab targeting, P2-3 empty brokenEnemyUids, P2-4 pierce-shield omission, P2-5 maxHp/overflow safety', () => {
    // [P1-1] Fallback boss (species without explicit bondCondition promoted to Boss -> defaults to `shield_broken`)
    const fallbackBoss = makeFloor3BossBattle({
      partySpecs: [
        { speciesId: 'corrode_rust' },
        { speciesId: 'echo_eave' },
        { speciesId: 'ember_candle' },
      ],
      bossSpeciesId: 'corrode_moss', // common species: bondCondition === undefined -> boss default shield_broken
      bossShield: 15,
      enemyShieldBroken: false,
    });
    const fallbackHint = resolveBossBattleTacticalHint(
      fallbackBoss.state,
      fallbackBoss.vm,
      CONTENT_PACK,
    );
    expect(fallbackHint).not.toBeNull();
    expect(fallbackHint!.stepTag).toBe('镇守破盾');
    expect(fallbackHint!.highlightAction).toBe('skill0');
    expect(fallbackHint!.text).toContain('击碎护盾后解锁 [P] 结契！');
    assertCleanTerminology(fallbackHint!.text);

    // [P1-2] Single-target `strip_shield` (`corrode_rend`) while `[Tab]` targets sidekick (`selectedTargetIndex: 1`)
    // MUST NOT pulse `[J]` — coaches `[Tab]` back to Boss first with `highlightAction: null`!
    const singleTargetSidekick = makeFloor3BossBattle({
      partySpecs: [
        { speciesId: 'corrode_rust' },
        { speciesId: 'echo_eave' },
        { speciesId: 'ember_candle' },
      ],
      bossSpeciesId: 'seal_edict',
      bossShield: 22,
      enemyShieldBroken: false,
      selectedTargetIndex: 1,
    });
    const singleSidekickHint = resolveBossBattleTacticalHint(
      singleTargetSidekick.state,
      singleTargetSidekick.vm,
      CONTENT_PACK,
    );
    expect(singleSidekickHint).not.toBeNull();
    expect(singleSidekickHint!.stepTag).toBe('镇守破盾');
    expect(singleSidekickHint!.highlightAction).toBeNull();
    expect(singleSidekickHint!.text).toBe(
      '镇守「敕印兽」尚余 22 盾：先按 [Tab] 切回镇守，再按 [J] 施放「锈牙裂甲」剥盾裂甲，击碎护盾后解锁 [P] 结契！',
    );
    assertCleanTerminology(singleSidekickHint!.text);

    // [P1-2] AoE `strip_shield` (`seal_sear`, `target: 'enemy_all'`) while `[Tab]` targets sidekick (`selectedTargetIndex: 1`)
    // STILL pulses `[J]` directly because AoE strips the Boss's shield too!
    const aoeSidekick = makeFloor3BossBattle({
      partySpecs: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      bossSpeciesId: 'corrode_abyss',
      bossShield: 22,
      enemyShieldBroken: false,
      selectedTargetIndex: 1,
      modifyMembers: (members) =>
        members.map((m, idx) => (idx === 0 ? { ...m, skillIds: ['seal_sear', 'echo_chirp'] } : m)),
    });
    const aoeSidekickHint = resolveBossBattleTacticalHint(
      aoeSidekick.state,
      aoeSidekick.vm,
      CONTENT_PACK,
    );
    expect(aoeSidekickHint).not.toBeNull();
    expect(aoeSidekickHint!.stepTag).toBe('镇守破盾');
    expect(aoeSidekickHint!.highlightAction).toBe('skill0');
    expect(aoeSidekickHint!.text).not.toContain('[Tab]');
    expect(aoeSidekickHint!.text).toContain('烙铁压印');
    assertCleanTerminology(aoeSidekickHint!.text);

    // [P2-3] Explicit empty `brokenEnemyUids: []` with `enemyShieldBroken: true` mirrors `combat.ts:1647-1650`:
    // `bossShieldBroken` MUST be `false` -> Priority 1 STILL fires (and Priority 3 does NOT fire when shield === 0)!
    const emptyBrokenUidsShielded = makeFloor3BossBattle({
      partySpecs: [
        { speciesId: 'corrode_rust' },
        { speciesId: 'echo_eave' },
        { speciesId: 'ember_candle' },
      ],
      bossSpeciesId: 'seal_edict',
      bossShield: 16,
      enemyShieldBroken: true,
      brokenEnemyUids: [],
    });
    const emptyBrokenP1 = resolveBossBattleTacticalHint(
      emptyBrokenUidsShielded.state,
      emptyBrokenUidsShielded.vm,
      CONTENT_PACK,
    );
    expect(emptyBrokenP1).not.toBeNull();
    expect(emptyBrokenP1!.stepTag).toBe('镇守破盾');

    const emptyBrokenUidsZeroShield = makeFloor3BossBattle({
      bossSpeciesId: 'seal_edict',
      bossShield: 0,
      enemyShieldBroken: true,
      brokenEnemyUids: [],
      pactConditionMet: true,
      pactChanceBp: 5000,
    });
    expect(
      resolveBossBattleTacticalHint(
        emptyBrokenUidsZeroShield.state,
        emptyBrokenUidsZeroShield.vm,
        CONTENT_PACK,
      ),
    ).toBeNull();

    // [P2-4] Omitted `ContentPack` fallback MUST NOT misclassify pierce-shield skills (`uni_cinder_thrust` / `corrode_amalgam`)
    // as `strip_shield`, while still recognizing genuine `strip_shield` descriptions (`corrode_rend`)!
    const pierceFallback = makeFloor3BossBattle({
      bossSpeciesId: 'seal_edict',
      bossShield: 20,
      enemyShieldBroken: false,
      modifyMembers: (members) =>
        members.map((m, idx) =>
          idx === 0 ? { ...m, skillIds: ['uni_cinder_thrust', 'corrode_amalgam'] } : m,
        ),
    });
    const pierceHint = resolveBossBattleTacticalHint(
      pierceFallback.state,
      pierceFallback.vm,
      undefined, // ContentPack omitted!
    );
    expect(pierceHint).not.toBeNull();
    expect(pierceHint!.stepTag).toBe('镇守破盾');
    expect(pierceHint!.highlightAction).toBeNull();
    expect(pierceHint!.text).toContain('集中攻击或用五行克制击碎护盾');
    expect(pierceHint!.text).not.toContain('残火穿锋');
    expect(pierceHint!.text).not.toContain('寒汞浸锋');

    const realStripFallback = makeFloor3BossBattle({
      partySpecs: [
        { speciesId: 'corrode_rust' },
        { speciesId: 'echo_eave' },
        { speciesId: 'ember_candle' },
      ],
      bossSpeciesId: 'seal_edict',
      bossShield: 20,
      enemyShieldBroken: false,
    });
    const realStripFallbackHint = resolveBossBattleTacticalHint(
      realStripFallback.state,
      realStripFallback.vm,
      undefined, // ContentPack omitted!
    );
    expect(realStripFallbackHint).not.toBeNull();
    expect(realStripFallbackHint!.highlightAction).toBe('skill0');
    expect(realStripFallbackHint!.text).toContain('锈牙裂甲');

    // [P2-5] Invalid `maxHp` (`0` / `NaN` / `-50`) and huge-number overflow (`1e308`) with `corrode: 2`
    for (const badMaxHp of [0, -50, Number.NaN, Number.POSITIVE_INFINITY]) {
      const badMaxCase = makeFloor3BossBattle({
        bossShield: 0,
        enemyShieldBroken: true,
        brokenEnemyUids: ['foe_boss_0'],
        pactConditionMet: false,
        modifyMembers: (members) =>
          members.map((m, idx) =>
            idx === 0
              ? {
                  ...m,
                  hp: 10,
                  maxHp: badMaxHp,
                  statuses: [{ id: 'corrode', stacks: 2, duration: 2 }],
                }
              : m,
          ),
      });
      expect(
        resolveBossBattleTacticalHint(badMaxCase.state, badMaxCase.vm, CONTENT_PACK),
      ).toBeNull();
    }

    // Overflow guard: `1e308 * 100 === Infinity` must NOT falsely satisfy `Infinity <= Infinity`
    const overflowHealthy = makeFloor3BossBattle({
      bossShield: 0,
      enemyShieldBroken: true,
      brokenEnemyUids: ['foe_boss_0'],
      pactConditionMet: false,
      modifyMembers: (members) =>
        members.map((m, idx) =>
          idx === 0
            ? {
                ...m,
                hp: 1e308,
                maxHp: 1e308,
                statuses: [{ id: 'corrode', stacks: 2, duration: 2 }],
              }
            : m,
        ),
    });
    expect(
      resolveBossBattleTacticalHint(overflowHealthy.state, overflowHealthy.vm, CONTENT_PACK),
    ).toBeNull();

    // Overflow guard: huge numbers genuinely at 30% HP DO trigger Priority 2!
    const overflowLow = makeFloor3BossBattle({
      bossShield: 0,
      enemyShieldBroken: true,
      brokenEnemyUids: ['foe_boss_0'],
      pactConditionMet: false,
      modifyMembers: (members) =>
        members.map((m, idx) =>
          idx === 0
            ? {
                ...m,
                hp: 3e307,
                maxHp: 1e308,
                statuses: [{ id: 'corrode', stacks: 2, duration: 2 }],
              }
            : m,
        ),
    });
    const overflowLowHint = resolveBossBattleTacticalHint(
      overflowLow.state,
      overflowLow.vm,
      CONTENT_PACK,
    );
    expect(overflowLowHint).not.toBeNull();
    expect(overflowLowHint!.stepTag).toBe('镇守腐毒');
  });

  it('Priority 0: safely returns null on empty party and forced-switch hint on fainted active ally', () => {
    // Empty party -> null (never crashes)
    const emptyParty = makeFloor3BossBattle({
      modifyMembers: () => [],
    });
    expect(resolveBossBattleTacticalHint(emptyParty.state, emptyParty.vm, CONTENT_PACK)).toBeNull();

    // Active ally fainted -> forced-switch hint (`highlightAction: null`), prefers bench strip_shield
    const faintedActive = makeFloor3BossBattle({
      partySpecs: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_rust' },
        { speciesId: 'ember_candle' },
      ],
      bossShield: 18,
      enemyShieldBroken: false,
      modifyMembers: (members) =>
        members.map((m, idx) => (idx === 0 ? { ...m, hp: 0 } : m)),
    });
    const faintedHint = resolveBossBattleTacticalHint(
      faintedActive.state,
      faintedActive.vm,
      CONTENT_PACK,
    );
    expect(faintedHint).not.toBeNull();
    expect(faintedHint!.highlightAction).toBeNull();
    expect(faintedHint!.text).toContain('当前主战已倒下');
    expect(faintedHint!.text).toContain('[2]');
    expect(faintedHint!.text).toContain('锈蚀兽');
    assertCleanTerminology(faintedHint!.text);

    // All allies fainted -> null
    const allFainted = makeFloor3BossBattle({
      modifyMembers: (members) => members.map((m) => ({ ...m, hp: 0 })),
    });
    expect(resolveBossBattleTacticalHint(allFainted.state, allFainted.vm, CONTENT_PACK)).toBeNull();
  });

  it('wires cleanly into resolveExploreOnboardingHint with coachDismissed suppression and zero non-boss Floor 1 interference', () => {
    // 1. Boss battle with pactedSpeciesCount > 0, battlesWon > 0, metaRunsAttempted > 0
    const bossFight = makeFloor3BossBattle({
      partySpecs: [
        { speciesId: 'corrode_rust' },
        { speciesId: 'echo_eave' },
        { speciesId: 'ember_candle' },
      ],
      bossShield: 22,
      enemyShieldBroken: false,
      battlesWon: 5,
      pactsSucceeded: 3,
      pactsAttempted: 4,
      pactedSpeciesCount: 6,
    });
    const bossFromOnboarding = resolveExploreOnboardingHint(
      bossFight.state,
      bossFight.vm,
      3, // veteran player with prior runs!
      false,
      CONTENT_PACK,
    );
    expect(bossFromOnboarding).not.toBeNull();
    expect(bossFromOnboarding!.stepTag).toBe('镇守破盾');
    expect(bossFromOnboarding!.highlightAction).toBe('skill0');

    // 2. Dismissed suppresses boss hint completely
    expect(
      resolveExploreOnboardingHint(bossFight.state, bossFight.vm, 3, true, CONTENT_PACK),
    ).toBeNull();

    // 3. Non-boss Floor 1 fresh player onboarding is 100% unaffected
    const { preState, triggerDir } = findEncounterApproach(3);
    const f1Battle = step(preState, { type: 'move', dir: triggerDir }, CONTENT_PACK);
    const f1Vm = projectRunStateToViewModel(f1Battle, { content: CONTENT_PACK });
    expect(f1Battle.battle?.isBoss).toBe(false);
    expect(resolveBossBattleTacticalHint(f1Battle, f1Vm, CONTENT_PACK)).toBeNull();
    const f1Hint = resolveExploreOnboardingHint(f1Battle, f1Vm, 0, false, CONTENT_PACK);
    expect(f1Hint).not.toBeNull();
    expect(f1Hint!.stepTag).toBe('首战指引 · 2/2');

    // 4. Non-boss Floor 3 battle for veteran player still returns null
    const nonBossF3 = makeFloor3BossBattle({
      isBoss: false,
      battlesWon: 5,
      pactedSpeciesCount: 6,
    });
    expect(resolveBossBattleTacticalHint(nonBossF3.state, nonBossF3.vm, CONTENT_PACK)).toBeNull();
    expect(
      resolveExploreOnboardingHint(nonBossF3.state, nonBossF3.vm, 2, false, CONTENT_PACK),
    ).toBeNull();
  });

  it('ExploreScene dismisses Boss tactical hints per battle and resets cleanly on new boss battle or floor descent', () => {
    installWindow();
    const { preState, triggerDir } = makeBossPreState(3);
    const scene = new ExploreScene() as unknown as ExploreSceneTrackHAccess;
    try {
      // Even if player dismissed Floor 1 onboarding earlier, entering Floor 3 Boss STILL shows Boss coach!
      scene.onboardingDismissed = true;
      scene.runState = preState;
      scene.onKeyDown(makeKey(DIR_TO_KEY[triggerDir]));
      scene.onKeyUp(makeKey(DIR_TO_KEY[triggerDir]));

      expect(scene.runState?.phase).toBe('battle');
      expect(scene.runState?.battle?.isBoss).toBe(true);
      expect(scene.bossCoachDismissed).toBe(false);

      // Ensure Boss has intact shield for deterministic Priority 1 check
      const bossWithShield: RunState = {
        ...scene.runState!,
        battle: {
          ...scene.runState!.battle!,
          enemyShieldBroken: false,
          enemies: scene.runState!.battle!.enemies.map((e, idx) =>
            idx === 0 ? { ...e, shield: 20 } : e,
          ),
        },
      };
      scene.runState = bossWithShield;
      scene.refreshViewModel();
      expect(scene.currentVm.onboarding?.stepTag).toBe('镇守破盾');

      // Dismissing Boss coach hides it for the rest of this Boss fight (without affecting anything else)
      scene.bossCoachDismissed = true;
      scene.refreshViewModel();
      expect(scene.currentVm.onboarding ?? null).toBeNull();

      // Descending to a new floor resets `bossCoachDismissed` cleanly!
      const descendedState: RunState = {
        ...preState,
        floor: 5,
        lastEvents: [{ type: 'floor_descended', floor: 5, isBossFloor: true }],
      };
      scene.updatePresentationState(
        { type: 'interact' },
        bossWithShield,
        descendedState,
        scene.currentVm.battle,
      );
      expect(scene.bossCoachDismissed).toBe(false);

      // Entering a new Boss battle (different encounterId) also resets `bossCoachDismissed` cleanly!
      scene.bossCoachDismissed = true;
      const floor5BossState: RunState = {
        ...bossWithShield,
        floor: 5,
        battle: {
          ...bossWithShield.battle!,
          encounterId: 'enc_f5_boss_new',
        },
      };
      scene.updatePresentationState(
        { type: 'move', dir: 'right' },
        bossWithShield,
        floor5BossState,
        scene.currentVm.battle,
      );
      expect(scene.bossCoachDismissed).toBe(false);
    } finally {
      scene.dispose();
    }
  });

  it('ExploreScene HUD buttons wire real onCycleTarget (arrive forwards vs wipe skips only) and [知道了] boss dismiss', () => {
    const origDocument = (globalThis as { document?: unknown }).document;
    const origNode = (globalThis as { Node?: unknown }).Node;
    const origElement = (globalThis as { Element?: unknown }).Element;
    const origCanvas = (globalThis as { HTMLCanvasElement?: unknown }).HTMLCanvasElement;

    function createNoopCtx(): CanvasRenderingContext2D {
      return {
        fillStyle: '#000',
        strokeStyle: '#000',
        lineWidth: 1,
        lineCap: 'butt',
        lineJoin: 'miter',
        miterLimit: 10,
        textAlign: 'left',
        textBaseline: 'alphabetic',
        font: '600 12px monospace',
        globalAlpha: 1,
        save() {},
        restore() {},
        setTransform() {},
        translate() {},
        scale() {},
        rotate() {},
        setLineDash() {},
        clearRect() {},
        fillRect() {},
        strokeRect() {},
        drawImage() {},
        beginPath() {},
        closePath() {},
        moveTo() {},
        lineTo() {},
        quadraticCurveTo() {},
        bezierCurveTo() {},
        arc() {},
        ellipse() {},
        rect() {},
        clip() {},
        fill() {},
        stroke() {},
        strokeText() {},
        fillText() {},
        measureText: (t: string) => ({ width: t.length * 9 }),
        createLinearGradient: () => ({ addColorStop() {} }),
        createRadialGradient: () => ({ addColorStop() {} }),
      } as unknown as CanvasRenderingContext2D;
    }

    class FakeEl {
      public readonly tagName: string;
      public id = '';
      public className = '';
      public hidden = false;
      public disabled = false;
      public type = '';
      public title = '';
      public tabIndex = -1;
      public isContentEditable = false;
      public width = 0;
      public height = 0;
      public parentNode: FakeEl | null = null;
      public readonly children: FakeEl[] = [];
      public readonly style: Record<string, string> = {};
      public readonly dataset: Record<string, string> = {};
      public readonly attributes = new Map<string, string>();
      public readonly listeners: Array<{ readonly type: string; readonly fn: (e: unknown) => void }> = [];
      private _text = '';

      public readonly classList = {
        add: (...tokens: string[]) => {
          for (const t of tokens) this.classList.toggle(t, true);
        },
        remove: (...tokens: string[]) => {
          for (const t of tokens) this.classList.toggle(t, false);
        },
        toggle: (token: string, force?: boolean) => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean));
          const next = force !== undefined ? force : !set.has(token);
          if (next) set.add(token);
          else set.delete(token);
          this.className = Array.from(set).join(' ');
          return next;
        },
        contains: (token: string) => this.className.split(/\s+/).filter(Boolean).includes(token),
      };

      constructor(tag: string) {
        this.tagName = tag.toUpperCase();
      }
      public get textContent(): string {
        return this.children.length === 0
          ? this._text
          : this._text + this.children.map((c) => c.textContent).join('');
      }
      public set textContent(v: string) {
        this._text = v;
        this.children.length = 0;
      }
      public appendChild<T extends FakeEl>(child: T): T {
        child.parentNode = this;
        this.children.push(child);
        return child;
      }
      public removeChild(child: FakeEl): void {
        const i = this.children.indexOf(child);
        if (i >= 0) {
          this.children.splice(i, 1);
          child.parentNode = null;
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
      public contains(t: unknown): boolean {
        return t === this || this.children.some((c) => c.contains(t));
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
      public addEventListener(type: string, fn: (e: unknown) => void): void {
        this.listeners.push({ type, fn });
      }
      public removeEventListener(type: string, fn: (e: unknown) => void): void {
        const i = this.listeners.findIndex((l) => l.type === type && l.fn === fn);
        if (i >= 0) this.listeners.splice(i, 1);
      }
      public dispatch(type: string): void {
        for (const l of [...this.listeners]) {
          if (l.type === type) l.fn({ type, target: this, preventDefault() {}, stopPropagation() {} });
        }
      }
      public blur(): void {}
      public focus(): void {}
      public getBoundingClientRect() {
        return { left: 0, top: 0, width: 100, height: 32 };
      }
      public getContext(): CanvasRenderingContext2D {
        return createNoopCtx();
      }
      public findByClass(cls: string): FakeEl | null {
        if (this.classList.contains(cls)) return this;
        for (const c of this.children) {
          const hit = c.findByClass(cls);
          if (hit) return hit;
        }
        return null;
      }
    }

    const fakeDoc = {
      body: new FakeEl('body'),
      visibilityState: 'visible',
      createElement: (tag: string) => new FakeEl(tag),
      getElementById: () => null,
      addEventListener: () => {},
      removeEventListener: () => {},
    };

    installWindow();
    (globalThis as { document?: unknown }).document = fakeDoc;
    (globalThis as { Node?: unknown }).Node = FakeEl;
    (globalThis as { Element?: unknown }).Element = FakeEl;
    (globalThis as { HTMLElement?: unknown }).HTMLElement = FakeEl;
    (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement = FakeEl;
    (globalThis as { HTMLCanvasElement?: unknown }).HTMLCanvasElement = FakeEl;

    const uiContainer = new FakeEl('div');
    const scene = new ExploreScene({
      uiContainer: uiContainer as unknown as HTMLElement,
    }) as unknown as ExploreSceneTrackHAccess & { create(): void };
    try {
      scene.create();
      const targetBtn = uiContainer.findByClass('nc-battle-action-btn--target');
      const dismissBtn = uiContainer.findByClass('nc-coach-dismiss');
      const coachStrip = uiContainer.findByClass('nc-coach-strip');
      expect(targetBtn).not.toBeNull();
      expect(dismissBtn).not.toBeNull();
      expect(coachStrip).not.toBeNull();

      // 1. Click targetBtn during `wipe` -> skips entrance ONLY (target stays 0)
      const { preState, triggerDir } = findEncounterApproach(3);
      scene.runState = preState;
      scene.onKeyDown(makeKey(DIR_TO_KEY[triggerDir]));
      scene.onKeyUp(makeKey(DIR_TO_KEY[triggerDir]));
      let t = 1000;
      while (scene.battleEntrance.getSnapshot().phase !== 'wipe' && t < 3000) {
        scene.update(t, 16.67);
        t += 16.67;
      }
      expect(scene.battleEntrance.getSnapshot().phase).toBe('wipe');
      targetBtn!.dispatch('click');
      expect(scene.battleEntrance.isActive()).toBe(false);
      expect(scene.selectedTargetIndex).toBe(0);

      // 2. Re-enter and click targetBtn during `arrive` -> skips entrance AND forwards cycleBattleTarget
      //    (for echo_eave front+back, 1st click locks 0, 2nd click shifts 0 -> 1)!
      scene.runState = preState;
      scene.onKeyDown(makeKey(DIR_TO_KEY[triggerDir]));
      scene.onKeyUp(makeKey(DIR_TO_KEY[triggerDir]));
      while (scene.battleEntrance.getSnapshot().phase !== 'arrive' && t < 6000) {
        scene.update(t, 16.67);
        t += 16.67;
      }
      expect(scene.battleEntrance.getSnapshot().phase).toBe('arrive');
      targetBtn!.dispatch('click');
      expect(scene.battleEntrance.isActive()).toBe(false);
      expect(scene.selectedTargetIndex).toBe(0);
      expect(scene.hasManualTargetSelection).toBe(true);
      targetBtn!.dispatch('click');
      expect(scene.selectedTargetIndex).toBe(1);
      expect(scene.hasManualTargetSelection).toBe(true);

      // 3. Enter Floor 3 Boss fight -> coach strip shows `镇守破盾`, clicking [知道了] dismisses bossCoachDismissed only
      const bossSetup = makeBossPreState(3);
      scene.runState = bossSetup.preState;
      scene.onKeyDown(makeKey(DIR_TO_KEY[bossSetup.triggerDir]));
      scene.onKeyUp(makeKey(DIR_TO_KEY[bossSetup.triggerDir]));
      scene.onKeyDown(makeKey('Space')); // skip boss entrance
      scene.runState = {
        ...scene.runState!,
        battle: {
          ...scene.runState!.battle!,
          enemyShieldBroken: false,
          enemies: scene.runState!.battle!.enemies.map((e, i) => (i === 0 ? { ...e, shield: 20 } : e)),
        },
      };
      scene.refreshViewModel();
      expect(coachStrip!.hidden).toBe(false);
      expect(scene.currentVm.onboarding?.stepTag).toBe('镇守破盾');

      dismissBtn!.dispatch('click');
      expect(scene.bossCoachDismissed).toBe(true);
      expect(scene.onboardingDismissed).toBe(false);
      expect(coachStrip!.hidden).toBe(true);
    } finally {
      scene.dispose();
      if (origDocument === undefined) delete (globalThis as { document?: unknown }).document;
      else (globalThis as { document?: unknown }).document = origDocument;
      if (origNode === undefined) delete (globalThis as { Node?: unknown }).Node;
      else (globalThis as { Node?: unknown }).Node = origNode;
      if (origElement === undefined) delete (globalThis as { Element?: unknown }).Element;
      else (globalThis as { Element?: unknown }).Element = origElement;
      if (origCanvas === undefined) delete (globalThis as { HTMLCanvasElement?: unknown }).HTMLCanvasElement;
      else (globalThis as { HTMLCanvasElement?: unknown }).HTMLCanvasElement = origCanvas;
    }
  });

  it('source guard: sceneHelpers.ts and ExploreScene.ts contain zero forbidden terms', () => {
    const repoRoot = path.resolve(process.cwd());
    for (const rel of ['src/scenes/sceneHelpers.ts', 'src/scenes/ExploreScene.ts']) {
      const content = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
      for (const term of FORBIDDEN_TERMS) {
        expect(content, `${rel} must not contain forbidden term "${term}"`).not.toContain(term);
      }
    }
  });
});
