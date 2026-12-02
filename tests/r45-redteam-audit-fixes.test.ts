import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = { exists: () => false, remove: () => {}, createCanvas: () => null };
      public readonly add = { image: () => null };
      public readonly input = {
        on: () => {},
        off: () => {},
        keyboard: { on: () => {}, off: () => {} },
      };
      public readonly events = { off: () => {}, once: () => {} };
      public readonly game = { canvas: null };
      constructor(_cfg?: unknown) {}
    },
    Scenes: { Events: { SHUTDOWN: 'shutdown', DESTROY: 'destroy' } },
  },
}));

import { CONTENT_PACK } from '../src/data/content-pack';
import {
  createDefaultMetaProgress,
  loadRunSave,
  saveRunState,
  type MetaProgress,
  type StorageLike,
} from '../src/save/storage';
import { ExploreScene, buildPreRunSettlementBaseline } from '../src/scenes/ExploreScene';
import { buildEnemyIntents } from '../src/sim/battle/combat';
import {
  createRun,
  step,
  type BossBattleState,
  type Direction,
  type EncounterNode,
  type RelicInstance,
  type RunState,
} from '../src/sim/index';

class MemoryStorage implements StorageLike {
  private readonly map = new Map<string, string>();
  public getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  public setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  public removeItem(key: string): void {
    this.map.delete(key);
  }
}

const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

function makeRelic(id: string): RelicInstance {
  return {
    id,
    active: true,
    charges: 0,
    maxCharges: null,
    triggeredCount: 0,
  };
}

function enterFloor3Boss(
  seed: number,
  leadSpeciesId: 'corrode_abyss' | 'ember_kiln' | 'corrode_fume',
  partySpeciesIds: readonly string[],
  prepareBeforeEnter?: (state: RunState) => RunState,
): RunState {
  let state = createRun(seed, {
    starterParty: partySpeciesIds.map((speciesId) => ({ speciesId })),
    content: CONTENT_PACK,
    maxFloors: 5,
  });
  for (let floor = 1; floor < 3; floor += 1) {
    const encounters = state.dungeon.encounters.map((e) =>
      e.tier === 'boss' ? { ...e, resolved: true } : e,
    );
    state = step(
      {
        ...state,
        dungeon: {
          ...state.dungeon,
          playerPos: state.dungeon.stairsPos,
          stairsUnlocked: true,
          encounters,
        },
      },
      { type: 'interact' },
      CONTENT_PACK,
    );
  }
  if (prepareBeforeEnter !== undefined) {
    state = prepareBeforeEnter(state);
  }
  const rawBoss = state.dungeon.encounters.find((e) => e.tier === 'boss' && !e.resolved);
  if (rawBoss === undefined) {
    throw new Error(`No Floor 3 boss encounter for seed=${seed}`);
  }
  const bossNode: EncounterNode = { ...rawBoss, speciesId: leadSpeciesId };
  const encounters = state.dungeon.encounters.map((e) =>
    e.id === bossNode.id ? bossNode : { ...e, resolved: true },
  );
  const shrines = state.dungeon.shrines.map((s) => ({ ...s, claimed: true }));
  const { width, height, tiles } = state.dungeon;
  for (const d of DIRS) {
    const px = bossNode.pos.x - d.dx;
    const py = bossNode.pos.y - d.dy;
    if (px < 0 || py < 0 || px >= width || py >= height || tiles[py * width + px] === 'wall') {
      continue;
    }
    const entered = step(
      {
        ...state,
        dungeon: {
          ...state.dungeon,
          playerPos: { x: px, y: py },
          encounters,
          shrines,
        },
      },
      { type: 'move', dir: d.dir },
      CONTENT_PACK,
    );
    if (entered.phase === 'battle' && entered.battle !== null) {
      return entered;
    }
  }
  throw new Error(`Could not enter Floor 3 boss ${leadSpeciesId} on seed=${seed}`);
}

interface PrewarmSceneAccess {
  runState: RunState | null;
  prewarmedFloorTag: string;
  prewarmFloorAssets: () => void;
  dispose: () => void;
}

describe('R45 Red-Team Audit Fixes (R45-1, R45-2, R45-5)', () => {
  describe('R45-1 [P1]: Legitimate Turn-1 Phase-2 boss saves pass while forged Turn-1 skips remain rejected', () => {
    it('allows real enterBattle Turn-1 Phase-2 transition on f3_abyss (echo_chime echo_toll + Floor-3 ATK/relics) to save & reload', () => {
      const entered = enterFloor3Boss(4501, 'corrode_abyss', ['echo_chime', 'seal_jade', 'corrode_moss'], (st) => ({
        ...st,
        party: {
          ...st.party,
          members: st.party.members.map((m, idx) =>
            idx === 0 ? { ...m, atk: m.atk + 36 } : m,
          ),
        },
        relics: [
          ...st.relics,
          makeRelic('relic_loess_seal'),
          makeRelic('relic_wutong_se'),
          makeRelic('relic_ruin_pestle'),
          makeRelic('relic_bronze_plectrum'),
        ],
      }));

      expect(entered.phase).toBe('battle');
      expect(entered.battle).not.toBeNull();
      expect(entered.battle!.turn).toBe(1);
      expect(entered.battle!.bossState?.archetypeId).toBe('f3_abyss');
      expect(entered.battle!.bossState?.phase).toBe(2);
      const bossUid = entered.battle!.bossState!.bossUid;
      expect(entered.lastEvents).toContainEqual(
        expect.objectContaining({
          type: 'boss_phase_changed',
          archetypeId: 'f3_abyss',
          bossUid,
          fromPhase: 1,
          toPhase: 2,
        }),
      );

      // Legitimate Turn-1 Phase-2 save MUST succeed and round-trip cleanly
      const mem = new MemoryStorage();
      const saveRes = saveRunState(entered, mem);
      expect(saveRes.ok, `Expected legitimate Turn-1 Phase-2 save to succeed: ${JSON.stringify(saveRes)}`).toBe(
        true,
      );
      const loadRes = loadRunSave(mem);
      expect(loadRes.status).toBe('ok');
      if (loadRes.status === 'ok') {
        expect(loadRes.data.state.battle?.turn).toBe(1);
        expect(loadRes.data.state.battle?.bossState?.phase).toBe(2);
      }

      // Forged Turn-1 Phase-2 without boss_phase_changed MUST STILL FAIL
      const strippedPhaseEv: RunState = {
        ...entered,
        lastEvents: entered.lastEvents.filter((ev) => ev.type !== 'boss_phase_changed'),
      };
      expect(
        saveRunState(strippedPhaseEv, new MemoryStorage()).ok,
        'Forged Turn-1 Phase-2 save missing boss_phase_changed must fail',
      ).toBe(false);

      // Forged Turn-1 Phase-2 with mismatched bossUid MUST STILL FAIL
      const wrongUidEv: RunState = {
        ...entered,
        lastEvents: entered.lastEvents.map((ev) =>
          ev.type === 'boss_phase_changed' ? { ...ev, bossUid: 'enemy_wrong_uid' } : ev,
        ),
      };
      expect(
        saveRunState(wrongUidEv, new MemoryStorage()).ok,
        'Forged Turn-1 Phase-2 save with wrong bossUid must fail',
      ).toBe(false);

      // Forged Turn-1 Phase-2 with mismatched toPhase (e.g. toPhase: 3) MUST STILL FAIL
      const wrongToPhaseEv: RunState = {
        ...entered,
        lastEvents: entered.lastEvents.map((ev) =>
          ev.type === 'boss_phase_changed' ? { ...ev, fromPhase: 2, toPhase: 3 } : ev,
        ),
      };
      expect(
        saveRunState(wrongToPhaseEv, new MemoryStorage()).ok,
        'Forged Turn-1 Phase-2 save with wrong toPhase must fail',
      ).toBe(false);

      // Forged Turn-1 Phase-2 with mismatched archetypeId MUST STILL FAIL
      const wrongArchetypeEv: RunState = {
        ...entered,
        lastEvents: entered.lastEvents.map((ev) =>
          ev.type === 'boss_phase_changed' ? { ...ev, archetypeId: 'f3_kiln' } : ev,
        ),
      };
      expect(
        saveRunState(wrongArchetypeEv, new MemoryStorage()).ok,
        'Forged Turn-1 Phase-2 save with wrong archetypeId must fail',
      ).toBe(false);

      // Forged Turn-1 Phase-2 with tampered shieldGained / spdDelta MUST STILL FAIL
      const tamperedPhaseEv: RunState = {
        ...entered,
        lastEvents: entered.lastEvents.map((ev) =>
          ev.type === 'boss_phase_changed'
            ? { ...ev, shieldGained: 99999, spdDelta: 99 }
            : ev,
        ),
      };
      expect(
        saveRunState(tamperedPhaseEv, new MemoryStorage()).ok,
        'Forged Turn-1 Phase-2 save with invalid shieldGained/spdDelta must fail',
      ).toBe(false);
    });
  });

  describe('R45-2: combat.ts guards bossState.charge: undefined without throwing', () => {
    it('buildEnemyIntents does not throw when bossState.charge is undefined', () => {
      const battleState = enterFloor3Boss(4502, 'corrode_abyss', [
        'echo_eave',
        'corrode_moss',
        'seal_jade',
      ]);
      const bossStateUndefinedCharge = {
        ...battleState.battle!.bossState!,
        charge: undefined,
      } as unknown as BossBattleState;

      let intents: ReturnType<typeof buildEnemyIntents> = [];
      expect(() => {
        intents = buildEnemyIntents(
          battleState.battle!.enemies,
          battleState.party.members[battleState.party.activeIndex],
          battleState.battle!.turn,
          CONTENT_PACK,
          battleState.battle!.skillCooldowns,
          battleState.party.members.filter((m) => m.hp > 0).length,
          battleState.party.members,
          10000,
          bossStateUndefinedCharge,
        );
      }).not.toThrow();

      const bossIntent = intents.find((i) => i.actorUid === bossStateUndefinedCharge.bossUid);
      expect(bossIntent).toBeDefined();
      expect(bossIntent!.skillId).not.toBe('abyss_deluge');
    });

    it('combat turn loop (bossChargingAtStart) treats bossState.charge: undefined as not charging instead of throwing', () => {
      const battleState = enterFloor3Boss(4503, 'corrode_abyss', ['echo_eave']);
      const bossEnemy = battleState.battle!.enemies[0]!;
      const soloMember = battleState.party.members[0]!;
      const bossFirstState: RunState = {
        ...battleState,
        party: {
          ...battleState.party,
          activeIndex: 0,
          members: [{ ...soloMember, hp: 1, shield: 0, spd: 1 }],
        },
        battle: {
          ...battleState.battle!,
          enemies: [{ ...bossEnemy, spd: 99, atk: 50 }],
          bossState: {
            ...battleState.battle!.bossState!,
            charge: undefined,
          } as unknown as BossBattleState,
        },
      };

      let next: RunState | undefined;
      expect(() => {
        next = step(bossFirstState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
      }).not.toThrow();
      expect(next?.phase).toBe('gameover');
    });
  });

  describe('R45-5 [P2]: ExploreScene guards sparse terminalState.relics and sparse/null dungeon.encounters', () => {
    it('buildPreRunSettlementBaseline survives sparse/malformed terminalState.relics entries without throwing', () => {
      const baseRun = createRun(4505, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
        maxFloors: 5,
      });
      const currentMeta: MetaProgress = {
        ...createDefaultMetaProgress(CONTENT_PACK),
        unlockedRelicIds: ['relic_bronze_tally', 'relic_ruin_pestle'],
      };
      const sparseTerminalState: RunState = {
        ...baseRun,
        phase: 'gameover',
        relics: [
          null as unknown as RelicInstance,
          makeRelic('relic_ruin_pestle'),
          { id: undefined } as unknown as RelicInstance,
          undefined as unknown as RelicInstance,
        ],
      };

      let baseline: MetaProgress | null = null;
      expect(() => {
        baseline = buildPreRunSettlementBaseline(
          currentMeta,
          sparseTerminalState,
          1,
          ['relic_bronze_tally'],
        );
      }).not.toThrow();
      expect(baseline).not.toBeNull();
      expect(baseline!.unlockedRelicIds).toEqual(['relic_bronze_tally']);
    });

    it('ExploreScene.prewarmFloorAssets survives sparse/null entries in dungeon.encounters and non-array encounters', () => {
      const baseRun = createRun(4506, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
        maxFloors: 5,
      });
      const validEnc = baseRun.dungeon.encounters[0]!;
      const stubCanvas = () => ({
        width: 0,
        height: 0,
        getContext: () => null,
      });
      vi.stubGlobal('document', {
        createElement: () => stubCanvas(),
        addEventListener: () => {},
        removeEventListener: () => {},
      });
      const scene = new ExploreScene() as unknown as PrewarmSceneAccess;
      try {
        // 1. Sparse / malformed encounters array
        scene.prewarmedFloorTag = '';
        scene.runState = {
          ...baseRun,
          dungeon: {
            ...baseRun.dungeon,
            encounters: [
              null as unknown as EncounterNode,
              { ...validEnc, speciesId: undefined as unknown as string },
              validEnc,
            ],
          },
        };
        expect(() => scene.prewarmFloorAssets()).not.toThrow();

        // 2. Non-array dungeon.encounters (null)
        scene.prewarmedFloorTag = '';
        scene.runState = {
          ...baseRun,
          dungeon: {
            ...baseRun.dungeon,
            encounters: null as unknown as readonly EncounterNode[],
          },
        };
        expect(() => scene.prewarmFloorAssets()).not.toThrow();
      } finally {
        scene.dispose();
        vi.unstubAllGlobals();
      }
    });
  });
});
