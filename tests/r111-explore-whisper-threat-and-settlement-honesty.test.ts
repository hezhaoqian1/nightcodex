import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  createRun,
  step,
  type DungeonFloor,
  type EncounterNode,
  type RunState,
  type SimEvent,
} from '../src/sim/index';
import {
  buildDefeatPostmortemTip,
  projectRunStateToViewModel,
  type DefeatPostmortemInput,
} from '../src/ui/liveAdapter';

const SLANG_RE =
  /(?:普攻|掉血|集火|面板|构筑|破防|大招|真伤|吃满|遗物池|血线|气血压线|爆发输出|速攻收割)/;
const ENG_STAT_RE = /\b(?:HP|ATK|DEF|SPD)\b/;
const FALSE_OPTION_B_HP_RE = /(?:压低敌兽血量|血量压低|压低血量)/;

function assertCleanCopy(text: string | null | undefined, label: string): void {
  expect(text, `${label}: expected non-empty whisper/copy`).toBeTruthy();
  const s = text!;
  expect(findForbiddenTerm(s), `${label}: forbidden term`).toBeNull();
  expect(s, `${label}: modern slang`).not.toMatch(SLANG_RE);
  expect(s, `${label}: English stat abbrev`).not.toMatch(ENG_STAT_RE);
  expect(s, `${label}: false Option B HP claim`).not.toMatch(FALSE_OPTION_B_HP_RE);
  expect(s, `${label}: leaked undefined`).not.toContain('undefined');
  expect(s, `${label}: leaked NaN`).not.toContain('NaN');
}

function estimateMono12WidthPx(text: string): number {
  let width = 0;
  for (let i = 0; i < text.length; i += 1) {
    width += text.charCodeAt(i) > 0x2e7f ? 12.2 : 7.4;
  }
  return width;
}

function createExploreBase(seed = 16780): RunState {
  const base = createRun(seed, {
    starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
    maxFloors: 5,
    content: CONTENT_PACK,
    sanctuaryMode: true,
    vaultMode: true,
    secretRoomMode: true,
    floorThemeMode: true,
  });
  return {
    ...base,
    tick: 18,
    dungeon: {
      ...base.dungeon,
      playerPos: { x: 4, y: 4 },
      visible: base.dungeon.visible.map(() => true),
      explored: base.dungeon.explored.map(() => true),
    },
  };
}

function withCodexSeen(state: RunState, speciesIds: readonly string[]): RunState {
  const nextEntries = { ...state.codex.entries };
  for (const sid of speciesIds) {
    nextEntries[sid] = {
      speciesId: sid,
      seenCount: 1,
      pactedCount: 0,
      discoveredAffixes: [],
    };
  }
  return {
    ...state,
    codex: {
      ...state.codex,
      entries: nextEntries,
    },
  };
}

function withCodexUnseen(state: RunState, speciesIds: readonly string[]): RunState {
  const nextEntries = { ...state.codex.entries };
  for (const sid of speciesIds) {
    nextEntries[sid] = {
      speciesId: sid,
      seenCount: 0,
      pactedCount: 0,
      discoveredAffixes: [],
    };
  }
  return {
    ...state,
    codex: {
      ...state.codex,
      entries: nextEntries,
    },
  };
}

// =============================================================================
// 1. [R111-Play-3] & [R109-Play-1] Explore Threat Tier Labeling & Chase Noise Control
// =============================================================================

describe('[R111-Play-3] & [R109-Play-1] Explore encounter_moved threat tier & multi-chaser collapse', () => {
  it('explicitly tags discovered elite and boss chasers with 精锐·<名> / 镇守·<名> while preserving common & masked tier contracts', () => {
    const base = withCodexSeen(createExploreBase(16781), [
      'corrode_bronze',
      'corrode_fume',
      'seal_tile',
    ]);

    // 1. Discovered elite chasing -> 精锐·铜蚀兽 (single-event relative bearing format, zero raw (x, y))
    const eliteSeenState: RunState = {
      ...base,
      dungeon: {
        ...base.dungeon,
        encounters: [
          {
            id: 'enc_elite_1',
            speciesId: 'corrode_bronze',
            tier: 'elite',
            pos: { x: 6, y: 4 },
            aiState: 'chasing',
            aggroRadius: 3,
            resolved: false,
          },
        ],
      },
      lastEvents: [
        {
          type: 'encounter_moved',
          encounterId: 'enc_elite_1',
          from: { x: 7, y: 4 },
          to: { x: 6, y: 4 },
          aiState: 'chasing',
        },
      ],
    };
    const eliteSeenVm = projectRunStateToViewModel(eliteSeenState, { content: CONTENT_PACK });
    assertCleanCopy(eliteSeenVm.latestEventLine, 'discovered elite chasing');
    expect(eliteSeenVm.latestEventLine).toContain('精锐·铜蚀兽');
    expect(eliteSeenVm.latestEventLine).toContain('自东侧逼近');
    expect(eliteSeenVm.latestEventLine).toContain('距 2 格');
    expect(eliteSeenVm.latestEventLine).not.toMatch(/\(\s*\d+\s*,\s*\d+\s*\)/);
    expect(estimateMono12WidthPx(eliteSeenVm.latestEventLine!)).toBeLessThanOrEqual(277);

    // 2. Discovered boss chasing -> 镇守·瘴蚀兽
    const bossSeenState: RunState = {
      ...base,
      dungeon: {
        ...base.dungeon,
        encounters: [
          {
            id: 'enc_boss_1',
            speciesId: 'corrode_fume',
            tier: 'boss',
            pos: { x: 5, y: 4 },
            aiState: 'chasing',
            aggroRadius: 3,
            resolved: false,
          },
        ],
      },
      lastEvents: [
        {
          type: 'encounter_moved',
          encounterId: 'enc_boss_1',
          from: { x: 6, y: 4 },
          to: { x: 5, y: 4 },
          aiState: 'chasing',
        },
      ],
    };
    const bossSeenVm = projectRunStateToViewModel(bossSeenState, { content: CONTENT_PACK });
    assertCleanCopy(bossSeenVm.latestEventLine, 'discovered boss chasing');
    expect(bossSeenVm.latestEventLine).toContain('镇守·瘴蚀兽');
    expect(bossSeenVm.latestEventLine).toContain('自东侧逼近');
    expect(bossSeenVm.latestEventLine).toContain('距 1 格');
    expect(bossSeenVm.latestEventLine).not.toMatch(/\(\s*\d+\s*,\s*\d+\s*\)/);
    expect(estimateMono12WidthPx(bossSeenVm.latestEventLine!)).toBeLessThanOrEqual(277);

    // 3. Legacy/defensive isBoss: true node still identifies as 镇守 (both masked & discovered)
    const unseenBase = withCodexUnseen(createExploreBase(16782), ['corrode_fume', 'corrode_bronze']);
    const isBossFlagMaskedState: RunState = {
      ...unseenBase,
      dungeon: {
        ...unseenBase.dungeon,
        encounters: [
          {
            id: 'enc_legacy_boss',
            speciesId: 'corrode_fume',
            tier: 'common',
            pos: { x: 5, y: 4 },
            aiState: 'chasing',
            aggroRadius: 3,
            resolved: false,
            isBoss: true,
          } as unknown as EncounterNode,
        ],
      },
      lastEvents: [
        {
          type: 'encounter_moved',
          encounterId: 'enc_legacy_boss',
          from: { x: 6, y: 4 },
          to: { x: 5, y: 4 },
          aiState: 'chasing',
        },
      ],
    };
    const isBossFlagVm = projectRunStateToViewModel(isBossFlagMaskedState, {
      content: CONTENT_PACK,
    });
    assertCleanCopy(isBossFlagVm.latestEventLine, 'isBoss flag masked');
    expect(isBossFlagVm.latestEventLine).toContain('未知镇守');
    expect(isBossFlagVm.latestEventLine).not.toContain('未知夜兽');

    // 4. Undiscovered elite chasing -> 未知精锐 (never vague 未知夜兽)
    const unseenEliteState: RunState = {
      ...unseenBase,
      dungeon: {
        ...unseenBase.dungeon,
        encounters: [
          {
            id: 'enc_unseen_elite',
            speciesId: 'corrode_bronze',
            tier: 'elite',
            pos: { x: 6, y: 4 },
            aiState: 'chasing',
            aggroRadius: 3,
            resolved: false,
          },
        ],
      },
      lastEvents: [
        {
          type: 'encounter_moved',
          encounterId: 'enc_unseen_elite',
          from: { x: 7, y: 4 },
          to: { x: 6, y: 4 },
          aiState: 'chasing',
        },
      ],
    };
    const unseenEliteVm = projectRunStateToViewModel(unseenEliteState, { content: CONTENT_PACK });
    assertCleanCopy(unseenEliteVm.latestEventLine, 'unseen elite chasing');
    expect(unseenEliteVm.latestEventLine).toContain('未知精锐');
    expect(unseenEliteVm.latestEventLine).not.toContain('未知夜兽');
    expect(unseenEliteVm.latestEventLine).not.toContain('铜蚀兽');

    // 5. Discovered common chasing keeps exact existing format without tier prefix
    const commonSeenState: RunState = {
      ...base,
      dungeon: {
        ...base.dungeon,
        encounters: [
          {
            id: 'enc_common_1',
            speciesId: 'seal_tile',
            tier: 'common',
            pos: { x: 5, y: 4 },
            aiState: 'chasing',
            aggroRadius: 3,
            resolved: false,
          },
        ],
      },
      lastEvents: [
        {
          type: 'encounter_moved',
          encounterId: 'enc_common_1',
          from: { x: 6, y: 4 },
          to: { x: 5, y: 4 },
          aiState: 'chasing',
        },
      ],
    };
    const commonSeenVm = projectRunStateToViewModel(commonSeenState, { content: CONTENT_PACK });
    assertCleanCopy(commonSeenVm.latestEventLine, 'discovered common chasing');
    expect(commonSeenVm.latestEventLine).toBe('#18 瓦印兽 自东侧逼近 · 距 1 格');

    // 6. encounter_triggered also tags elite/boss clearly
    const eliteTriggeredVm = projectRunStateToViewModel(
      {
        ...base,
        lastEvents: [
          {
            type: 'encounter_triggered',
            encounterId: 'enc_elite_1',
            speciesId: 'corrode_bronze',
            tier: 'elite',
            initiatedBy: 'enemy',
          },
        ],
      },
      { content: CONTENT_PACK },
    );
    assertCleanCopy(eliteTriggeredVm.latestEventLine, 'elite encounter_triggered');
    expect(eliteTriggeredVm.latestEventLine).toContain('精锐·铜蚀兽');
  });

  it('collapses multiple same-step encounter_moved events by threat priority (elite > closer distance) with merged count, ignores fog/idle noise, and never overrides key explore headlines', () => {
    const base = withCodexSeen(createExploreBase(16783), [
      'corrode_bronze',
      'seal_tile',
      'echo_eave',
    ]);

    // 1. Multiple chasers: common@dist=1, elite@dist=3, common@dist=5 -> elite prioritized, count=3, nearest dist=1, no coordinate spam
    const multiChaserState: RunState = {
      ...base,
      tick: 99,
      dungeon: {
        ...base.dungeon,
        encounters: [
          {
            id: 'enc_c_near',
            speciesId: 'seal_tile',
            tier: 'common',
            pos: { x: 5, y: 4 }, // dist 1
            aiState: 'chasing',
            aggroRadius: 3,
            resolved: false,
          },
          {
            id: 'enc_elite_mid',
            speciesId: 'corrode_bronze',
            tier: 'elite',
            pos: { x: 7, y: 4 }, // dist 3
            aiState: 'chasing',
            aggroRadius: 4,
            resolved: false,
          },
          {
            id: 'enc_c_far',
            speciesId: 'echo_eave',
            tier: 'common',
            pos: { x: 9, y: 4 }, // dist 5
            aiState: 'chasing',
            aggroRadius: 3,
            resolved: false,
          },
        ],
      },
      lastEvents: [
        { type: 'moved', dir: 'right', from: { x: 3, y: 4 }, to: { x: 4, y: 4 }, floor: 1 },
        {
          type: 'encounter_moved',
          encounterId: 'enc_c_near',
          from: { x: 6, y: 4 },
          to: { x: 5, y: 4 },
          aiState: 'chasing',
        },
        {
          type: 'encounter_moved',
          encounterId: 'enc_elite_mid',
          from: { x: 8, y: 4 },
          to: { x: 7, y: 4 },
          aiState: 'chasing',
        },
        {
          type: 'encounter_moved',
          encounterId: 'enc_c_far',
          from: { x: 10, y: 4 },
          to: { x: 9, y: 4 },
          aiState: 'chasing',
        },
      ],
    };
    const multiChaserVm = projectRunStateToViewModel(multiChaserState, { content: CONTENT_PACK });
    assertCleanCopy(multiChaserVm.latestEventLine, 'multi-chaser elite priority');
    expect(multiChaserVm.latestEventLine).toContain('精锐·铜蚀兽');
    expect(multiChaserVm.latestEventLine).toContain('等 3 股追兵');
    expect(multiChaserVm.latestEventLine).toContain('最近距 1 格');
    expect(multiChaserVm.latestEventLine).not.toContain('(9, 4)');
    expect(estimateMono12WidthPx(multiChaserVm.latestEventLine!)).toBeLessThanOrEqual(277);

    // 2. Two common chasers (dist=2 then dist=5) -> picks closer dist=2, merges count=2
    const twoCommonVm = projectRunStateToViewModel(
      {
        ...multiChaserState,
        dungeon: {
          ...multiChaserState.dungeon,
          encounters: [
            {
              id: 'enc_c_2',
              speciesId: 'seal_tile',
              tier: 'common',
              pos: { x: 6, y: 4 }, // dist 2
              aiState: 'chasing',
              aggroRadius: 3,
              resolved: false,
            },
            {
              id: 'enc_c_5',
              speciesId: 'echo_eave',
              tier: 'common',
              pos: { x: 9, y: 4 }, // dist 5
              aiState: 'chasing',
              aggroRadius: 3,
              resolved: false,
            },
          ],
        },
        lastEvents: [
          { type: 'moved', dir: 'right', from: { x: 3, y: 4 }, to: { x: 4, y: 4 }, floor: 1 },
          {
            type: 'encounter_moved',
            encounterId: 'enc_c_2',
            from: { x: 7, y: 4 },
            to: { x: 6, y: 4 },
            aiState: 'chasing',
          },
          {
            type: 'encounter_moved',
            encounterId: 'enc_c_5',
            from: { x: 10, y: 4 },
            to: { x: 9, y: 4 },
            aiState: 'chasing',
          },
        ],
      },
      { content: CONTENT_PACK },
    );
    assertCleanCopy(twoCommonVm.latestEventLine, 'two common chasers nearest first');
    expect(twoCommonVm.latestEventLine).toContain('瓦印兽');
    expect(twoCommonVm.latestEventLine).toContain('等 2 股追兵');
    expect(twoCommonVm.latestEventLine).toContain('距 2 格');

    // 3. 1 chasing elite + 1 trailing idle common -> chasing elite wins (not overwritten by idle, not counted as 2 chasers)
    const oneChaseOneIdleVm = projectRunStateToViewModel(
      {
        ...multiChaserState,
        dungeon: {
          ...multiChaserState.dungeon,
          encounters: [
            {
              id: 'enc_elite_chase',
              speciesId: 'corrode_bronze',
              tier: 'elite',
              pos: { x: 6, y: 4 },
              aiState: 'chasing',
              aggroRadius: 3,
              resolved: false,
            },
            {
              id: 'enc_common_idle',
              speciesId: 'seal_tile',
              tier: 'common',
              pos: { x: 8, y: 4 },
              aiState: 'idle',
              aggroRadius: 3,
              resolved: false,
            },
          ],
        },
        lastEvents: [
          { type: 'moved', dir: 'right', from: { x: 3, y: 4 }, to: { x: 4, y: 4 }, floor: 1 },
          {
            type: 'encounter_moved',
            encounterId: 'enc_elite_chase',
            from: { x: 7, y: 4 },
            to: { x: 6, y: 4 },
            aiState: 'chasing',
          },
          {
            type: 'encounter_moved',
            encounterId: 'enc_common_idle',
            from: { x: 9, y: 4 },
            to: { x: 8, y: 4 },
            aiState: 'idle',
          },
        ],
      },
      { content: CONTENT_PACK },
    );
    assertCleanCopy(oneChaseOneIdleVm.latestEventLine, '1 chase + 1 idle');
    expect(oneChaseOneIdleVm.latestEventLine).toContain('精锐·铜蚀兽');
    expect(oneChaseOneIdleVm.latestEventLine).toContain('自东侧逼近 · 距 2 格');
    expect(oneChaseOneIdleVm.latestEventLine).not.toMatch(/\(\s*\d+\s*,\s*\d+\s*\)/);
    expect(oneChaseOneIdleVm.latestEventLine).not.toContain('游荡');
    expect(oneChaseOneIdleVm.latestEventLine).not.toContain('等 2 股追兵');

    // 4. Hidden-in-fog chaser + duplicate encounterId do NOT inflate visible count
    const visibleWithFogHole = base.dungeon.visible.map(() => true);
    const hiddenIdx = 4 * base.dungeon.width + 9;
    visibleWithFogHole[hiddenIdx] = false;
    const fogDedupVm = projectRunStateToViewModel(
      {
        ...multiChaserState,
        dungeon: {
          ...multiChaserState.dungeon,
          visible: visibleWithFogHole,
          encounters: [
            {
              id: 'enc_vis_1',
              speciesId: 'seal_tile',
              tier: 'common',
              pos: { x: 5, y: 4 },
              aiState: 'chasing',
              aggroRadius: 3,
              resolved: false,
            },
            {
              id: 'enc_fog_2',
              speciesId: 'corrode_bronze',
              tier: 'elite',
              pos: { x: 9, y: 4 },
              aiState: 'chasing',
              aggroRadius: 3,
              resolved: false,
            },
          ],
        },
        lastEvents: [
          {
            type: 'encounter_moved',
            encounterId: 'enc_vis_1',
            from: { x: 7, y: 4 },
            to: { x: 6, y: 4 },
            aiState: 'chasing',
          },
          {
            type: 'encounter_moved',
            encounterId: 'enc_vis_1',
            from: { x: 6, y: 4 },
            to: { x: 5, y: 4 },
            aiState: 'chasing',
          },
          {
            type: 'encounter_moved',
            encounterId: 'enc_fog_2',
            from: { x: 10, y: 4 },
            to: { x: 9, y: 4 },
            aiState: 'chasing',
          },
        ],
      },
      { content: CONTENT_PACK },
    );
    assertCleanCopy(fogDedupVm.latestEventLine, 'fog excluded + duplicate encounterId deduped');
    expect(fogDedupVm.latestEventLine).toContain('瓦印兽 自东侧逼近 · 距 1 格');
    expect(fogDedupVm.latestEventLine).not.toMatch(/\(\s*\d+\s*,\s*\d+\s*\)/);
    expect(fogDedupVm.latestEventLine).not.toContain('精锐');
    expect(fogDedupVm.latestEventLine).not.toContain('股追兵');

    // 5. Key explore headlines (relic pickup, skip reward, secret room, sanctuary, vault alarm, flee, battle entry)
    //    MUST NEVER be overwritten by trailing encounter_moved events!
    const trailingChaser: SimEvent = {
      type: 'encounter_moved',
      encounterId: 'enc_c_near',
      from: { x: 6, y: 4 },
      to: { x: 5, y: 4 },
      aiState: 'chasing',
    };
    const headlineCases: ReadonlyArray<{ readonly label: string; readonly event: SimEvent; readonly expectToken: string }> = [
      {
        label: 'shrine_claimed',
        event: { type: 'shrine_claimed', shrineId: 'sh_1', pos: { x: 4, y: 4 } },
        expectToken: '遗物',
      },
      {
        label: 'reward_chosen skip',
        event: { type: 'reward_chosen', optionIndex: -1 },
        expectToken: '跳过本次祭坛遗物',
      },
      {
        label: 'secret_room_claimed',
        event: {
          type: 'secret_room_claimed',
          secretRoomId: 'sr_1',
          kind: 'shrine_alcove',
          pos: { x: 4, y: 4 },
          healAmount: 18,
        },
        expectToken: '隐秘神龛',
      },
      {
        label: 'sanctuary_resolved',
        event: {
          type: 'sanctuary_resolved',
          sanctuaryId: 'sanc_1',
          choice: 'kindle',
          hostilityDelta: 10,
        },
        expectToken: '燃灯疗伤',
      },
      {
        label: 'vault_resolved',
        event: {
          type: 'vault_resolved',
          vaultId: 'vault_1',
          choice: 'plunder',
          relicId: CONTENT_PACK.relics[0]!.id,
          hostilityDelta: 8,
          alertedEncounterIds: ['enc_c_far'],
        },
        expectToken: '破印夺珍',
      },
      {
        label: 'fled',
        event: { type: 'fled', succeeded: true, hostilityDelta: 6 },
        expectToken: '撤退脱战',
      },
      {
        label: 'encounter_triggered',
        event: {
          type: 'encounter_triggered',
          encounterId: 'enc_elite_mid',
          speciesId: 'corrode_bronze',
          tier: 'elite',
          initiatedBy: 'enemy',
        },
        expectToken: '精锐·铜蚀兽',
      },
    ];
    for (const hc of headlineCases) {
      const vm = projectRunStateToViewModel(
        {
          ...multiChaserState,
          lastEvents: [hc.event, trailingChaser],
        },
        { content: CONTENT_PACK },
      );
      assertCleanCopy(vm.latestEventLine, `headline beats encounter_moved: ${hc.label}`);
      expect(vm.latestEventLine).toContain(hc.expectToken);
      expect(vm.latestEventLine).not.toContain('追击至');
      expect(vm.latestEventLine).not.toContain('逼近');
    }
  });

  it('[R2 P1-2 & P2-2 & P2-3] enforces <=277px on 2-digit coords & 3-digit ticks, masks unknown/proto/overlong speciesId, guards float playerPos & ev.to.y>=height, sparse lastEvents, and 2+ pure-idle collapse', () => {
    const base = createExploreBase(16787);
    const width = 24;
    const height = 16;
    const wideFloor: DungeonFloor = {
      ...base.dungeon,
      width,
      height,
      tiles: new Array<DungeonFloor['tiles'][number]>(width * height).fill('floor'),
      visible: new Array(width * height).fill(true),
      explored: new Array(width * height).fill(true),
      playerPos: { x: 6, y: 12 },
    };

    // 1. #99 and #120 with 2-digit coords (18, 12) for elite & boss (including 5-char 镇庭首领兽) <= 277px
    const widthCases: ReadonlyArray<{
      readonly tick: number;
      readonly tier: 'elite' | 'boss';
      readonly speciesId: string;
      readonly expectedName: string;
    }> = [
      { tick: 99, tier: 'elite', speciesId: 'corrode_bronze', expectedName: '精锐·铜蚀兽' },
      { tick: 120, tier: 'elite', speciesId: 'corrode_bronze', expectedName: '精锐·铜蚀兽' },
      { tick: 99, tier: 'boss', speciesId: 'floor_boss_x', expectedName: '镇守·镇庭首领兽' },
      { tick: 120, tier: 'boss', speciesId: 'floor_boss_x', expectedName: '镇守·镇庭首领兽' },
    ];
    for (const wc of widthCases) {
      const stateWithSeen = withCodexSeen(
        {
          ...base,
          tick: wc.tick,
          dungeon: {
            ...wideFloor,
            encounters: [
              {
                id: 'enc_wide',
                speciesId: wc.speciesId,
                tier: wc.tier,
                pos: { x: 18, y: 12 },
                aiState: 'chasing',
                aggroRadius: 4,
                resolved: false,
              },
            ],
          },
          lastEvents: [
            {
              type: 'encounter_moved',
              encounterId: 'enc_wide',
              from: { x: 19, y: 12 },
              to: { x: 18, y: 12 },
              aiState: 'chasing',
            },
          ],
        },
        [wc.speciesId],
      );
      const vm = projectRunStateToViewModel(stateWithSeen, { content: CONTENT_PACK });
      assertCleanCopy(vm.latestEventLine, `width check #${wc.tick} ${wc.expectedName}`);
      expect(vm.latestEventLine).toContain(wc.expectedName);
      expect(vm.latestEventLine).toContain('自东侧逼近');
      expect(vm.latestEventLine).toContain('距 12 格');
      expect(vm.latestEventLine).not.toMatch(/\(\s*\d+\s*,\s*\d+\s*\)/);
      expect(estimateMono12WidthPx(vm.latestEventLine!)).toBeLessThanOrEqual(277);
    }

    // 2. Unknown / prototype / overlong speciesId NEVER leaks raw string (even with codex: undefined or seenCount: 1)
    const leakCases: ReadonlyArray<{
      readonly speciesId: string;
      readonly tier: 'common' | 'elite' | 'boss';
      readonly expectedMask: string;
    }> = [
      { speciesId: 'unknown_raw_species_xyz', tier: 'elite', expectedMask: '未知精锐' },
      { speciesId: '__proto__', tier: 'boss', expectedMask: '未知镇守' },
      { speciesId: 'constructor', tier: 'common', expectedMask: '未知夜兽' },
      { speciesId: 'super_long_unknown_raw_species_identifier_999', tier: 'elite', expectedMask: '未知精锐' },
    ];
    for (const lc of leakCases) {
      const noCodexState: RunState = {
        ...base,
        tick: 120,
        codex: undefined as unknown as RunState['codex'],
        dungeon: {
          ...wideFloor,
          encounters: [
            {
              id: 'enc_leak',
              speciesId: lc.speciesId,
              tier: lc.tier,
              pos: { x: 18, y: 12 },
              aiState: 'chasing',
              aggroRadius: 3,
              resolved: false,
            },
          ],
        },
        lastEvents: [
          {
            type: 'encounter_moved',
            encounterId: 'enc_leak',
            from: { x: 19, y: 12 },
            to: { x: 18, y: 12 },
            aiState: 'chasing',
          },
        ],
      };
      const vm = projectRunStateToViewModel(noCodexState, { content: CONTENT_PACK });
      assertCleanCopy(vm.latestEventLine, `no-leak ${lc.speciesId}`);
      expect(vm.latestEventLine).toContain(lc.expectedMask);
      expect(vm.latestEventLine).not.toContain(lc.speciesId);
      expect(estimateMono12WidthPx(vm.latestEventLine!)).toBeLessThanOrEqual(277);

      // encounter_triggered also never leaks unknown/proto speciesId
      const trigVm = projectRunStateToViewModel(
        {
          ...noCodexState,
          lastEvents: [
            {
              type: 'encounter_triggered',
              encounterId: 'enc_leak',
              speciesId: lc.speciesId,
              tier: lc.tier,
              initiatedBy: 'enemy',
            },
          ],
        },
        { content: CONTENT_PACK },
      );
      assertCleanCopy(trigVm.latestEventLine, `triggered no-leak ${lc.speciesId}`);
      expect(trigVm.latestEventLine).toContain(lc.expectedMask);
      expect(trigVm.latestEventLine).not.toContain(lc.speciesId);
    }

    // 3. Overlong known species display name from custom ContentPack is truncated to fit <= 277px
    const overlongPack = {
      ...CONTENT_PACK,
      species: [
        ...CONTENT_PACK.species,
        {
          ...CONTENT_PACK.species[0]!,
          id: 'custom_long_name_beast',
          name: '超长九天玄冥暗影镇夜兽',
        },
      ],
    };
    const overlongVm = projectRunStateToViewModel(
      withCodexSeen(
        {
          ...base,
          tick: 120,
          dungeon: {
            ...wideFloor,
            encounters: [
              {
                id: 'enc_long_name',
                speciesId: 'custom_long_name_beast',
                tier: 'elite',
                pos: { x: 18, y: 12 },
                aiState: 'chasing',
                aggroRadius: 3,
                resolved: false,
              },
            ],
          },
          lastEvents: [
            {
              type: 'encounter_moved',
              encounterId: 'enc_long_name',
              from: { x: 19, y: 12 },
              to: { x: 18, y: 12 },
              aiState: 'chasing',
            },
          ],
        },
        ['custom_long_name_beast'],
      ),
      { content: overlongPack },
    );
    assertCleanCopy(overlongVm.latestEventLine, 'overlong known species name');
    expect(overlongVm.latestEventLine).toContain('精锐·');
    expect(estimateMono12WidthPx(overlongVm.latestEventLine!)).toBeLessThanOrEqual(277);

    // 4. Float playerPos never prints fractional distance like 距 2.5 格
    const floatPosVm = projectRunStateToViewModel(
      withCodexSeen(
        {
          ...base,
          tick: 20,
          dungeon: {
            ...wideFloor,
            playerPos: { x: 5.5, y: 12.25 },
            encounters: [
              {
                id: 'enc_float',
                speciesId: 'seal_tile',
                tier: 'common',
                pos: { x: 8, y: 12 },
                aiState: 'chasing',
                aggroRadius: 3,
                resolved: false,
              },
            ],
          },
          lastEvents: [
            {
              type: 'encounter_moved',
              encounterId: 'enc_float',
              from: { x: 9, y: 12 },
              to: { x: 8, y: 12 },
              aiState: 'chasing',
            },
          ],
        },
        ['seal_tile'],
      ),
      { content: CONTENT_PACK },
    );
    assertCleanCopy(floatPosVm.latestEventLine, 'float playerPos');
    expect(floatPosVm.latestEventLine).not.toMatch(/\d\.\d/);
    expect(floatPosVm.latestEventLine).not.toContain('距 ');

    // 5. Out-of-bounds ev.to.y >= dungeon.height is masked out even if dungeon.visible array is oversized
    const oversizedVisible = new Array(width * (height + 4)).fill(true);
    const oobYVm = projectRunStateToViewModel(
      withCodexSeen(
        {
          ...base,
          tick: 21,
          dungeon: {
            ...wideFloor,
            visible: oversizedVisible,
            encounters: [
              {
                id: 'enc_oob_y',
                speciesId: 'seal_tile',
                tier: 'common',
                pos: { x: 4, y: height },
                aiState: 'chasing',
                aggroRadius: 3,
                resolved: false,
              },
            ],
          },
          lastEvents: [
            {
              type: 'encounter_moved',
              encounterId: 'enc_oob_y',
              from: { x: 4, y: height - 1 },
              to: { x: 4, y: height }, // y === height -> out of bounds!
              aiState: 'chasing',
            },
          ],
        },
        ['seal_tile'],
      ),
      { content: CONTENT_PACK },
    );
    expect(oobYVm.latestEventLine).toBeNull();

    // 6. Empty / sparse lastEvents never throw
    const emptySparseVm = projectRunStateToViewModel(
      {
        ...base,
        dungeon: wideFloor,
        lastEvents: [null, undefined, 'bad'] as unknown as SimEvent[],
      },
      { content: CONTENT_PACK },
    );
    expect(emptySparseVm.latestEventLine).toBeNull();

    // 7. 2+ pure-idle visible moves collapse cleanly with elite priority & <= 277px
    const twoIdleVm = projectRunStateToViewModel(
      withCodexSeen(
        {
          ...base,
          tick: 120,
          dungeon: {
            ...wideFloor,
            encounters: [
              {
                id: 'enc_idle_a',
                speciesId: 'seal_tile',
                tier: 'common',
                pos: { x: 8, y: 12 }, // dist 2
                aiState: 'idle',
                aggroRadius: 3,
                resolved: false,
              },
              {
                id: 'enc_idle_b',
                speciesId: 'corrode_bronze',
                tier: 'elite',
                pos: { x: 10, y: 12 }, // dist 4
                aiState: 'idle',
                aggroRadius: 3,
                resolved: false,
              },
            ],
          },
          lastEvents: [
            {
              type: 'encounter_moved',
              encounterId: 'enc_idle_a',
              from: { x: 9, y: 12 },
              to: { x: 8, y: 12 },
              aiState: 'idle',
            },
            {
              type: 'encounter_moved',
              encounterId: 'enc_idle_b',
              from: { x: 11, y: 12 },
              to: { x: 10, y: 12 },
              aiState: 'idle',
            },
          ],
        },
        ['seal_tile', 'corrode_bronze'],
      ),
      { content: CONTENT_PACK },
    );
    assertCleanCopy(twoIdleVm.latestEventLine, '2+ pure-idle collapse');
    expect(twoIdleVm.latestEventLine).toContain('精锐·铜蚀兽');
    expect(twoIdleVm.latestEventLine).toContain('等 2 处游荡');
    expect(estimateMono12WidthPx(twoIdleVm.latestEventLine!)).toBeLessThanOrEqual(277);
  });
});

// =============================================================================
// 2. [R109-Play-2] Vault Plunder Alarm Honesty (md <= 1) & Preview Parity
// =============================================================================

describe('[R109-Play-2] Vault alarm whisper honesty when threatened at md <= 1 & preview parity', () => {
  it('warns accurately when alerted or chasing threats are already adjacent (md <= 1) on vault_resolved plunder without misleading approaching copy', () => {
    const base = createExploreBase(16784);
    const relicId = CONTENT_PACK.relics[0]!.id;

    // Case A: Plunder alerted an encounter already at md <= 1 (common)
    const adjCommonState: RunState = {
      ...base,
      dungeon: {
        ...base.dungeon,
        playerPos: { x: 4, y: 4 },
        encounters: [
          {
            id: 'enc_adj_1',
            speciesId: 'seal_tile',
            tier: 'common',
            pos: { x: 5, y: 4 }, // md = 1
            aiState: 'chasing',
            aggroRadius: 3,
            resolved: false,
          },
          {
            id: 'enc_far_2',
            speciesId: 'echo_eave',
            tier: 'common',
            pos: { x: 8, y: 4 }, // md = 4
            aiState: 'chasing',
            aggroRadius: 3,
            resolved: false,
          },
        ],
      },
      lastEvents: [
        {
          type: 'vault_resolved',
          vaultId: 'vault_1',
          choice: 'plunder',
          relicId,
          hostilityDelta: 8,
          alertedEncounterIds: ['enc_adj_1', 'enc_far_2'],
        },
      ],
    };
    const adjCommonVm = projectRunStateToViewModel(adjCommonState, { content: CONTENT_PACK });
    assertCleanCopy(adjCommonVm.latestEventLine, 'vault plunder md=1 common');
    expect(adjCommonVm.latestEventLine).toContain('夺珍');
    expect(adjCommonVm.latestEventLine).toContain('惊2兽');
    expect(adjCommonVm.latestEventLine).toContain('敌意+8');
    expect(adjCommonVm.latestEventLine).toContain('追兵贴身');
    expect(adjCommonVm.latestEventLine).toContain('▲');
    expect(adjCommonVm.latestEventLine).toContain('▼');
    expect(adjCommonVm.latestEventLine).not.toContain('已开始朝你靠近');
    expect(adjCommonVm.latestEventLine!.length).toBeLessThanOrEqual(56);
    expect(estimateMono12WidthPx(adjCommonVm.latestEventLine!)).toBeLessThanOrEqual(554);

    // Case B: Already-adjacent elite chasing at md === 1 when plundering (alertedIds empty)
    const adjEliteZeroNewState: RunState = {
      ...base,
      dungeon: {
        ...base.dungeon,
        playerPos: { x: 4, y: 4 },
        encounters: [
          {
            id: 'enc_adj_elite',
            speciesId: 'corrode_bronze',
            tier: 'elite',
            pos: { x: 4, y: 3 }, // md = 1
            aiState: 'chasing',
            aggroRadius: 3,
            resolved: false,
          },
        ],
      },
      lastEvents: [
        {
          type: 'vault_resolved',
          vaultId: 'vault_1',
          choice: 'plunder',
          relicId,
          hostilityDelta: 8,
          alertedEncounterIds: [],
        },
      ],
    };
    const adjEliteVm = projectRunStateToViewModel(adjEliteZeroNewState, { content: CONTENT_PACK });
    assertCleanCopy(adjEliteVm.latestEventLine, 'vault plunder md=1 elite');
    expect(adjEliteVm.latestEventLine).toContain('破印夺珍');
    expect(adjEliteVm.latestEventLine).toContain('敌意+8');
    expect(adjEliteVm.latestEventLine).toContain('精锐贴身');
    expect(adjEliteVm.latestEventLine).toContain('▲');
    expect(adjEliteVm.latestEventLine).toContain('▼');
    expect(adjEliteVm.latestEventLine).not.toContain('已开始朝你靠近');
    expect(adjEliteVm.latestEventLine!.length).toBeLessThanOrEqual(56);
    expect(estimateMono12WidthPx(adjEliteVm.latestEventLine!)).toBeLessThanOrEqual(554);

    // Case B2 [R2 P1-1 / R119-Play-2]: All close-range combinations ({4-char relic, +36 heal, long_unknown_relic} x {common, elite, boss})
    // for BOTH alertCount > 0 and alertCount === 0 at #99 AND #120: non-relic cases stay <= 277px, relic-bearing cases stay <= 56 chars & <= 554px!
    const closeTiers: ReadonlyArray<{
      readonly tier: 'common' | 'elite' | 'boss';
      readonly expectedTag: string;
    }> = [
      { tier: 'common', expectedTag: '追兵贴身' },
      { tier: 'elite', expectedTag: '精锐贴身' },
      { tier: 'boss', expectedTag: '镇守贴身' },
    ];
    for (const tick of [99, 120] as const) {
      for (const ct of closeTiers) {
        for (const gainKind of ['relic', 'heal', 'long_unknown_relic'] as const) {
          for (const alertIds of [['enc_adj_t', 'enc_far_t'], []] as const) {
            const ev: SimEvent =
              gainKind === 'relic'
                ? {
                    type: 'vault_resolved',
                    vaultId: 'vault_1',
                    choice: 'plunder',
                    relicId,
                    hostilityDelta: 8,
                    alertedEncounterIds: alertIds,
                  }
                : gainKind === 'long_unknown_relic'
                  ? {
                      type: 'vault_resolved',
                      vaultId: 'vault_1',
                      choice: 'plunder',
                      relicId: 'unknown_extremely_long_vault_relic_id_999999',
                      hostilityDelta: 8,
                      alertedEncounterIds: alertIds,
                    }
                  : {
                      type: 'vault_resolved',
                      vaultId: 'vault_1',
                      choice: 'plunder',
                      healed: 36,
                      hostilityDelta: 8,
                      alertedEncounterIds: alertIds,
                    };
            const st: RunState = {
              ...base,
              tick,
              dungeon: {
                ...base.dungeon,
                playerPos: { x: 4, y: 4 },
                encounters: [
                  {
                    id: 'enc_adj_t',
                    speciesId: 'corrode_bronze',
                    tier: ct.tier,
                    pos: { x: 5, y: 4 },
                    aiState: 'chasing',
                    aggroRadius: 3,
                    resolved: false,
                  },
                ],
              },
              lastEvents: [ev],
            };
            const vm = projectRunStateToViewModel(st, { content: CONTENT_PACK });
            const label = `vault close #${tick} ${ct.tier} ${gainKind} alert=${alertIds.length}`;
            assertCleanCopy(vm.latestEventLine, label);
            expect(vm.latestEventLine, label).toContain(ct.expectedTag);
            expect(vm.latestEventLine, label).toContain('敌意+8');
            expect(vm.latestEventLine, label).not.toContain('已开始朝你靠近');
            if (gainKind === 'long_unknown_relic') {
              expect(vm.latestEventLine, label).not.toContain('unknown_extremely_long');
            }
            const maxPx = gainKind === 'relic' ? 554 : 277;
            if (gainKind === 'relic') {
              expect(vm.latestEventLine!.length, `${label}: "${vm.latestEventLine}"`).toBeLessThanOrEqual(56);
              expect(vm.latestEventLine, label).toContain('▲');
              expect(vm.latestEventLine, label).toContain('▼');
            }
            expect(
              estimateMono12WidthPx(vm.latestEventLine!),
              `${label} exceeded ${maxPx}px: "${vm.latestEventLine}"`,
            ).toBeLessThanOrEqual(maxPx);
          }
        }
      }
    }

    // Case C: No encounter at md <= 1 -> keeps concise existing format <= 277px
    const farOnlyState: RunState = {
      ...base,
      tick: 99,
      dungeon: {
        ...base.dungeon,
        playerPos: { x: 4, y: 4 },
        encounters: [
          {
            id: 'enc_far_a',
            speciesId: 'seal_tile',
            tier: 'common',
            pos: { x: 7, y: 4 }, // md = 3
            aiState: 'chasing',
            aggroRadius: 3,
            resolved: false,
          },
        ],
      },
      lastEvents: [
        {
          type: 'vault_resolved',
          vaultId: 'vault_1',
          choice: 'plunder',
          healed: 36,
          hostilityDelta: 8,
          alertedEncounterIds: ['enc_far_a', 'enc_far_b'],
        },
      ],
    };
    const farOnlyVm = projectRunStateToViewModel(farOnlyState, { content: CONTENT_PACK });
    assertCleanCopy(farOnlyVm.latestEventLine, 'vault plunder far only');
    expect(farOnlyVm.latestEventLine).toContain('破印夺珍');
    expect(farOnlyVm.latestEventLine).toContain('惊2兽·敌意+8');
    expect(farOnlyVm.latestEventLine).not.toContain('贴身');
    expect(estimateMono12WidthPx(farOnlyVm.latestEventLine!)).toBeLessThanOrEqual(277);
  });

  it('excludes md <= 1 idle encounters from projectVaultPrompt.nearbyAlertableCount in 1:1 parity with sim alertEncountersNear', () => {
    const base = createExploreBase(16785);
    const width = 10;
    const height = 7;
    const tiles = new Array<DungeonFloor['tiles'][number]>(width * height).fill('floor');
    for (let x = 0; x < width; x += 1) {
      tiles[x] = 'wall';
      tiles[(height - 1) * width + x] = 'wall';
    }
    for (let y = 0; y < height; y += 1) {
      tiles[y * width] = 'wall';
      tiles[y * width + (width - 1)] = 'wall';
    }
    const vaultPos = { x: 3, y: 3 };
    const customState: RunState = {
      ...base,
      phase: 'explore',
      vaultMode: true,
      pendingVaultId: 'vault_md1_parity',
      dungeon: {
        ...base.dungeon,
        width,
        height,
        tiles,
        visible: new Array(width * height).fill(true),
        explored: new Array(width * height).fill(true),
        playerPos: vaultPos,
        stairsPos: { x: 8, y: 5 },
        shrines: [],
        sanctuaries: [],
        altars: [],
        traps: [],
        eliteTrials: [],
        vaults: [{ id: 'vault_md1_parity', pos: vaultPos, opened: false, alertRadius: 6 }],
        encounters: [
          {
            id: 'enc_idle_md1',
            speciesId: 'seal_tile',
            tier: 'common',
            pos: { x: 4, y: 3 }, // md = 1 from playerPos -> sim keeps idle!
            aiState: 'idle',
            aggroRadius: 3,
            resolved: false,
          },
          {
            id: 'enc_idle_md3',
            speciesId: 'echo_eave',
            tier: 'common',
            pos: { x: 6, y: 3 }, // md = 3 from playerPos -> sim alerts!
            aiState: 'idle',
            aggroRadius: 3,
            resolved: false,
          },
        ],
      },
    };

    const previewVm = projectRunStateToViewModel(customState, { content: CONTENT_PACK });
    const afterPlunder = step(customState, { type: 'choose_vault', choice: 'plunder' }, CONTENT_PACK);
    const vaultEv = afterPlunder.lastEvents.find((e) => e.type === 'vault_resolved');
    expect(vaultEv?.type).toBe('vault_resolved');
    const actualAlertedCount =
      vaultEv?.type === 'vault_resolved' ? (vaultEv.alertedEncounterIds?.length ?? 0) : -1;
    expect(actualAlertedCount).toBe(1);
    expect(previewVm.pendingVault?.nearbyAlertableCount).toBe(actualAlertedCount);
  });

  it('[R2 P2-1] matches sim alertEncountersNear 1:1 when active traps or static POIs block a 1-tile corridor and rejects malformed encounters', () => {
    const base = createExploreBase(16788);
    const width = 9;
    const height = 5;
    // 1-tile horizontal corridor at y = 2: (1,2) .. (7,2)
    const tiles = new Array<DungeonFloor['tiles'][number]>(width * height).fill('wall');
    for (let x = 1; x <= 7; x += 1) {
      tiles[2 * width + x] = 'floor';
    }
    const vaultPos = { x: 1, y: 2 };
    const baseCorridorFloor: DungeonFloor = {
      ...base.dungeon,
      width,
      height,
      tiles,
      visible: new Array(width * height).fill(true),
      explored: new Array(width * height).fill(true),
      playerPos: vaultPos,
      stairsPos: { x: 7, y: 2 },
      shrines: [],
      sanctuaries: [],
      altars: [],
      traps: [],
      eliteTrials: [],
      secretRooms: [],
      vaults: [{ id: 'vault_corridor', pos: vaultPos, opened: false, alertRadius: 6 }],
      encounters: [
        {
          id: 'enc_behind_blocker',
          speciesId: 'seal_tile',
          tier: 'common',
          pos: { x: 5, y: 2 }, // md = 4, only reachable through (3,2)
          aiState: 'idle',
          aggroRadius: 3,
          resolved: false,
        },
        // Malformed encounter with missing id & non-boolean resolved must NOT be counted
        {
          id: undefined,
          speciesId: 'echo_eave',
          tier: 'common',
          pos: { x: 3, y: 2 },
          aiState: 'idle',
          aggroRadius: 3,
          resolved: undefined,
        } as unknown as EncounterNode,
      ],
    };

    const blockerCases: ReadonlyArray<{
      readonly label: string;
      readonly patch: Partial<DungeonFloor>;
    }> = [
      {
        label: 'active trap blocks corridor at (3,2)',
        patch: {
          traps: [
            {
              id: 'trap_mid',
              kind: 'spike_plate',
              pos: { x: 3, y: 2 },
              visible: true,
              triggered: false,
              disarmed: false,
            },
          ],
        },
      },
      {
        label: 'unclaimed shrine blocks corridor at (3,2)',
        patch: {
          shrines: [{ id: 'sh_mid', pos: { x: 3, y: 2 }, claimed: false }],
        },
      },
      {
        label: 'unused sanctuary blocks corridor at (3,2)',
        patch: {
          sanctuaries: [{ id: 'sanc_mid', pos: { x: 3, y: 2 }, used: false }],
        },
      },
      {
        label: 'revealed unclaimed secret room blocks corridor at (3,2)',
        patch: {
          secretRooms: [
            {
              id: 'sr_mid',
              kind: 'shrine_alcove',
              crackedWallPos: { x: 3, y: 1 },
              pos: { x: 3, y: 2 },
              chamberTiles: [{ x: 3, y: 2 }],
              revealed: true,
              claimed: false,
            },
          ],
        },
      },
    ];

    for (const bc of blockerCases) {
      const blockedState: RunState = {
        ...base,
        phase: 'explore',
        vaultMode: true,
        pendingVaultId: 'vault_corridor',
        dungeon: {
          ...baseCorridorFloor,
          ...bc.patch,
        },
      };
      const previewVm = projectRunStateToViewModel(blockedState, { content: CONTENT_PACK });
      const afterPlunder = step(blockedState, { type: 'choose_vault', choice: 'plunder' }, CONTENT_PACK);
      const vaultEv = afterPlunder.lastEvents.find((e) => e.type === 'vault_resolved');
      const actualCount =
        vaultEv?.type === 'vault_resolved' ? (vaultEv.alertedEncounterIds?.length ?? 0) : -1;
      expect(actualCount, `${bc.label}: sim alerted 0`).toBe(0);
      expect(previewVm.pendingVault?.nearbyAlertableCount, `${bc.label}: preview parity`).toBe(
        actualCount,
      );
    }
  });
});

// =============================================================================
// 3. [R111-Play-2a] Defeat Settlement Advice Honesty & Canonical Landmark Naming
// =============================================================================

describe('[R111-Play-2a] Defeat postmortem aligns with 憩息火盆 and gives honest 0-brazier 1F advice', () => {
  const baseCase6: DefeatPostmortemInput = {
    outcome: 'defeat',
    floorReached: 4,
    battlesWon: 4,
    pactsAttempted: 2,
    pactsSucceeded: 1,
    relicsCollected: 2,
    deathCauseName: '铜蚀兽',
    wasBossDefeat: false,
    codexBoundCount: 4,
  };

  it('replaces stale 神龛 with canonical 憩息火盆 in Case 6 when a sanctuary is available while preserving length <= 65 even for 16-char names', () => {
    const namedWithSanctuary = buildDefeatPostmortemTip({
      ...baseCase6,
      floorReached: 4,
      availableSanctuaryCount: 1,
    });
    assertCleanCopy(namedWithSanctuary, 'Case 6 named with sanctuary');
    expect(namedWithSanctuary!).toContain('面对「铜蚀兽」');
    expect(namedWithSanctuary!).toContain('五行克制');
    expect(namedWithSanctuary!).toContain('[1/2/3]');
    expect(namedWithSanctuary!).toContain('憩息火盆');
    expect(namedWithSanctuary!).not.toContain('神龛');
    expect(namedWithSanctuary!.length).toBeLessThanOrEqual(65);

    const unnamedWithSanctuary = buildDefeatPostmortemTip({
      ...baseCase6,
      floorReached: 3,
      deathCauseName: null,
      availableSanctuaryCount: 1,
    });
    assertCleanCopy(unnamedWithSanctuary, 'Case 6 unnamed with sanctuary');
    expect(unnamedWithSanctuary!).toContain('遇强敌可借五行克制');
    expect(unnamedWithSanctuary!).toContain('[1/2/3]');
    expect(unnamedWithSanctuary!).toContain('憩息火盆');
    expect(unnamedWithSanctuary!).not.toContain('神龛');
    expect(unnamedWithSanctuary!.length).toBeLessThanOrEqual(65);

    // 16-character enemy name still stays <= 65 chars
    const longNameWithSanctuary = buildDefeatPostmortemTip({
      ...baseCase6,
      floorReached: 4,
      deathCauseName: '甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉',
      availableSanctuaryCount: 1,
    });
    assertCleanCopy(longNameWithSanctuary, 'Case 6 long name with sanctuary');
    expect(longNameWithSanctuary!.length).toBeLessThanOrEqual(65);
    expect(longNameWithSanctuary!).toContain('憩息火盆');
    expect(longNameWithSanctuary!).not.toContain('神龛');
  });

  it('gives realistic tactical advice (避精锐 / [1/2/3] / [F] 暂避) instead of brazier/shrine healing on 1F or when 0 sanctuaries are available', () => {
    // 1. Direct buildDefeatPostmortemTip on 1F (with named enemy and with null enemy)
    const f1Named = buildDefeatPostmortemTip({
      ...baseCase6,
      floorReached: 1,
      availableSanctuaryCount: 0,
    });
    assertCleanCopy(f1Named, 'Case 6 1F named 0 sanctuary');
    expect(f1Named!).toContain('面对「铜蚀兽」');
    expect(f1Named!).toContain('五行克制');
    expect(f1Named!).toContain('[1/2/3]');
    expect(f1Named!).toContain('[F]');
    expect(f1Named!).toContain('精锐');
    expect(f1Named!).not.toContain('神龛');
    expect(f1Named!).not.toContain('火盆');
    expect(f1Named!.length).toBeLessThanOrEqual(65);

    const f1Unnamed = buildDefeatPostmortemTip({
      ...baseCase6,
      floorReached: 1,
      deathCauseName: null,
      availableSanctuaryCount: 0,
    });
    assertCleanCopy(f1Unnamed, 'Case 6 1F unnamed 0 sanctuary');
    expect(f1Unnamed!).toContain('遇强敌可借五行克制');
    expect(f1Unnamed!).toContain('[1/2/3]');
    expect(f1Unnamed!).toContain('[F]');
    expect(f1Unnamed!).toContain('精锐');
    expect(f1Unnamed!).not.toContain('神龛');
    expect(f1Unnamed!).not.toContain('火盆');
    expect(f1Unnamed!.length).toBeLessThanOrEqual(65);

    const f1LongName = buildDefeatPostmortemTip({
      ...baseCase6,
      floorReached: 1,
      deathCauseName: '甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉',
      availableSanctuaryCount: 0,
    });
    assertCleanCopy(f1LongName, 'Case 6 1F long name');
    expect(f1LongName!.length).toBeLessThanOrEqual(65);

    // 2. Live projectRunStateToViewModel on 1F defeat (real 1F has 0 sanctuaries)
    const liveBase = createExploreBase(16786);
    const liveF1DefeatState: RunState = {
      ...liveBase,
      phase: 'gameover',
      floor: 1,
      battle: null,
      relics: [
        {
          id: CONTENT_PACK.relics[0]!.id,
          active: true,
          charges: 0,
          maxCharges: null,
          triggeredCount: 0,
        },
      ],
      dungeon: {
        ...liveBase.dungeon,
        sanctuaries: [],
      },
      stats: {
        ...liveBase.stats,
        maxFloorReached: 1,
        battlesWon: 1,
        pactsAttempted: 1,
        pactsSucceeded: 1,
        deathCause: 'corrode_bronze',
      },
    };
    const liveF1Vm = projectRunStateToViewModel(liveF1DefeatState, { content: CONTENT_PACK });
    const liveF1Tip = liveF1Vm.settlement?.defeatPostmortem;
    assertCleanCopy(liveF1Tip, 'live 1F gameover postmortem');
    expect(liveF1Tip!).toContain('面对「铜蚀兽」');
    expect(liveF1Tip!).toContain('[1/2/3]');
    expect(liveF1Tip!).toContain('[F]');
    expect(liveF1Tip!).not.toContain('神龛');
    expect(liveF1Tip!).not.toContain('火盆');
    expect(liveF1Tip!.length).toBeLessThanOrEqual(65);

    // 3. Live projectRunStateToViewModel on 3F defeat WITH unused sanctuary on walkable floor -> recommends 憩息火盆 (never 神龛)
    const walkableIdx = liveF1DefeatState.dungeon.tiles.findIndex((t) => t !== 'wall');
    expect(walkableIdx).toBeGreaterThanOrEqual(0);
    const walkablePos = {
      x: walkableIdx % liveF1DefeatState.dungeon.width,
      y: Math.trunc(walkableIdx / liveF1DefeatState.dungeon.width),
    };
    const wallIdx = liveF1DefeatState.dungeon.tiles.findIndex((t) => t === 'wall');
    expect(wallIdx).toBeGreaterThanOrEqual(0);
    const wallPos = {
      x: wallIdx % liveF1DefeatState.dungeon.width,
      y: Math.trunc(wallIdx / liveF1DefeatState.dungeon.width),
    };

    const liveF3UnusedBrazierState: RunState = {
      ...liveF1DefeatState,
      floor: 3,
      sanctuaryMode: true,
      dungeon: {
        ...liveF1DefeatState.dungeon,
        sanctuaries: [{ id: 'sanc_f3_0', pos: walkablePos, used: false }],
      },
      stats: {
        ...liveF1DefeatState.stats,
        maxFloorReached: 3,
      },
    };
    const liveF3UnusedVm = projectRunStateToViewModel(liveF3UnusedBrazierState, {
      content: CONTENT_PACK,
    });
    const liveF3UnusedTip = liveF3UnusedVm.settlement?.defeatPostmortem;
    assertCleanCopy(liveF3UnusedTip, 'live 3F unused brazier postmortem');
    expect(liveF3UnusedTip!).toContain('憩息火盆');
    expect(liveF3UnusedTip!).not.toContain('神龛');

    // 4. Live projectRunStateToViewModel on 3F defeat when ALL sanctuaries are already used -> does NOT tell player to heal at brazier
    const liveF3UsedBrazierState: RunState = {
      ...liveF3UnusedBrazierState,
      dungeon: {
        ...liveF3UnusedBrazierState.dungeon,
        sanctuaries: [{ id: 'sanc_f3_0', pos: walkablePos, used: true }],
      },
    };
    const liveF3UsedVm = projectRunStateToViewModel(liveF3UsedBrazierState, {
      content: CONTENT_PACK,
    });
    const liveF3UsedTip = liveF3UsedVm.settlement?.defeatPostmortem;
    assertCleanCopy(liveF3UsedTip, 'live 3F used brazier postmortem');
    expect(liveF3UsedTip!).toContain('[F]');
    expect(liveF3UsedTip!).not.toContain('神龛');
    expect(liveF3UsedTip!).not.toContain('火盆');

    // 5. [R2 P1-3 & P2-3] sanctuaryMode: false (even with unused walkable sanctuary) and malformed sanctuaries
    //    (missing id / non-false used / float pos / OOB pos / wall tile) MUST NOT be miscounted as available!
    const invalidSanctuaryCases: ReadonlyArray<{
      readonly label: string;
      readonly sanctuaryMode: boolean;
      readonly sanctuaries: unknown[];
    }> = [
      {
        label: 'sanctuaryMode=false with unused walkable brazier',
        sanctuaryMode: false,
        sanctuaries: [{ id: 'sanc_disabled', pos: walkablePos, used: false }],
      },
      {
        label: 'missing/blank sanctuary id',
        sanctuaryMode: true,
        sanctuaries: [
          { id: '', pos: walkablePos, used: false },
          { id: '   ', pos: walkablePos, used: false },
        ],
      },
      {
        label: 'non-false used field (undefined)',
        sanctuaryMode: true,
        sanctuaries: [{ id: 'sanc_undef_used', pos: walkablePos }],
      },
      {
        label: 'float pos',
        sanctuaryMode: true,
        sanctuaries: [{ id: 'sanc_float', pos: { x: walkablePos.x + 0.5, y: walkablePos.y }, used: false }],
      },
      {
        label: 'out-of-bounds pos',
        sanctuaryMode: true,
        sanctuaries: [
          {
            id: 'sanc_oob',
            pos: { x: liveF1DefeatState.dungeon.width, y: walkablePos.y },
            used: false,
          },
        ],
      },
      {
        label: 'sanctuary sitting on a wall tile',
        sanctuaryMode: true,
        sanctuaries: [{ id: 'sanc_wall', pos: wallPos, used: false }],
      },
    ];
    for (const ic of invalidSanctuaryCases) {
      const vm = projectRunStateToViewModel(
        {
          ...liveF3UnusedBrazierState,
          sanctuaryMode: ic.sanctuaryMode,
          dungeon: {
            ...liveF3UnusedBrazierState.dungeon,
            sanctuaries: ic.sanctuaries as DungeonFloor['sanctuaries'],
          },
        },
        { content: CONTENT_PACK },
      );
      const tip = vm.settlement?.defeatPostmortem;
      assertCleanCopy(tip, `invalid sanctuary case: ${ic.label}`);
      expect(tip!, ic.label).toContain('[F]');
      expect(tip!, ic.label).not.toContain('神龛');
      expect(tip!, ic.label).not.toContain('火盆');
    }

    // Duplicate valid sanctuaries on the same walkable cell still safely count without throwing
    const dupCellVm = projectRunStateToViewModel(
      {
        ...liveF3UnusedBrazierState,
        dungeon: {
          ...liveF3UnusedBrazierState.dungeon,
          sanctuaries: [
            { id: 'sanc_dup_1', pos: walkablePos, used: false },
            { id: 'sanc_dup_2', pos: walkablePos, used: false },
          ],
        },
      },
      { content: CONTENT_PACK },
    );
    assertCleanCopy(dupCellVm.settlement?.defeatPostmortem, 'duplicate cell sanctuary');
    expect(dupCellVm.settlement?.defeatPostmortem).toContain('憩息火盆');
  });
});
