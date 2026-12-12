import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { createRun, type EncounterNode, type RunState } from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

const SLANG_RE =
  /(?:普攻|掉血|集火|面板|构筑|破防|大招|真伤|吃满|遗物池|血线|气血压线|爆发输出|速攻收割)/;
const ENG_STAT_RE = /\b(?:HP|ATK|DEF|SPD)\b/;
const BARE_PLUS_HOSTILITY_RE = /·\+\d+(?:·|$)/;

function assertCleanCopy(text: string | null | undefined, label: string): void {
  expect(text, `${label}: expected non-empty copy`).toBeTruthy();
  const s = text!;
  expect(findForbiddenTerm(s), `${label}: forbidden term`).toBeNull();
  expect(s, `${label}: modern slang`).not.toMatch(SLANG_RE);
  expect(s, `${label}: English stat abbrev`).not.toMatch(ENG_STAT_RE);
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

function countOpenParens(text: string): number {
  return (text.match(/（/g) ?? []).length;
}

function countCloseParens(text: string): number {
  return (text.match(/）/g) ?? []).length;
}

function assertNumericRelicCue(
  line: string,
  upsideSummary: string,
  downsideSummary: string,
  label: string,
): void {
  expect(line, `${label}: zero ellipsis in "${line}"`).not.toContain('…');
  expect(countOpenParens(line), `${label}: balanced parens in "${line}"`).toBe(
    countCloseParens(line),
  );
  const cueMatch = line.match(/（▲([^；）]+)(?:；▼([^）]+))?）/);
  expect(cueMatch, `${label}: expected ▲/▼ cue in "${line}"`).not.toBeNull();
  const upClause = cueMatch?.[1] ?? '';
  const downClause = cueMatch?.[2] ?? '';
  if (/\d/.test(upsideSummary)) {
    expect(upClause, `${label}: ▲ must keep number in "${line}"`).toMatch(/\d/);
  }
  if (/\d/.test(downsideSummary)) {
    expect(downClause, `${label}: ▼ must keep number in "${line}"`).toMatch(/\d/);
  }
}

function createExploreBase(seed = 16780): RunState {
  const base = createRun(seed, {
    starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
    maxFloors: 5,
    content: CONTENT_PACK,
    battleRewardMode: true,
    vaultMode: true,
    altarMode: true,
    sanctuaryMode: true,
    secretRoomMode: true,
    floorThemeMode: true,
  });
  return {
    ...base,
    phase: 'explore',
    tick: 15,
    dungeon: {
      ...base.dungeon,
      playerPos: { x: 4, y: 4 },
      visible: base.dungeon.visible.map(() => true),
      explored: base.dungeon.explored.map(() => true),
      encounters: [],
    },
  };
}

function makeAdjacentEncounter(
  id: string,
  tier: 'common' | 'elite' | 'boss',
  x = 5,
  y = 4,
): EncounterNode {
  return {
    id,
    speciesId: tier === 'common' ? 'seal_tile' : 'corrode_bronze',
    tier,
    pos: { x, y },
    aiState: 'chasing',
    aggroRadius: 4,
    resolved: false,
  };
}

// =============================================================================
// 1. [R119-Play-2][P2] battle_reward_claimed Relic Upside/Downside Numeric Cues
// =============================================================================

describe('[R119-Play-2][P2] battle_reward_claimed appends compact numeric ▲/▼ relic cues within <= 42 chars', () => {
  it('reproduces R119 #211 藏雾提灯 battle_reward_claimed with concrete numeric upside/downside cue', () => {
    const base = createExploreBase(16780);
    const mistLantern = CONTENT_PACK.relics.find((r) => r.name === '藏雾提灯');
    expect(mistLantern).toBeDefined();

    const vm = projectRunStateToViewModel(
      {
        ...base,
        tick: 211,
        lastEvents: [
          {
            type: 'battle_reward_claimed',
            encounterId: 'enc_r119_211',
            source: 'elite',
            relicId: mistLantern!.id,
          },
        ],
      },
      { content: CONTENT_PACK },
    );

    const line = vm.latestEventLine ?? '';
    assertCleanCopy(line, 'R119 #211 藏雾提灯 battle_reward_claimed');
    expect(line).toContain('#211 ');
    expect(line).toContain('战利择遗');
    expect(line).toContain('获「藏雾提灯」');
    expect(line.length, `"${line}" exceeded 42 chars`).toBeLessThanOrEqual(42);
    assertNumericRelicCue(
      line,
      mistLantern!.upsideSummary,
      mistLantern!.downsideSummary,
      'R119 #211 藏雾提灯',
    );
  });

  it('preserves numeric ▲/▼ cues with zero ellipsis and <= 42 chars across ALL 120 relics x {elite, boss} x ticks {0, 15, 120}', () => {
    const base = createExploreBase(16780);
    for (const source of ['elite', 'boss'] as const) {
      const expectedLabel = source === 'boss' ? '镇守战利择遗' : '战利择遗';
      for (const tick of [0, 15, 120] as const) {
        for (const relic of CONTENT_PACK.relics) {
          const vm = projectRunStateToViewModel(
            {
              ...base,
              tick,
              lastEvents: [
                {
                  type: 'battle_reward_claimed',
                  encounterId: `enc_${source}_${tick}`,
                  source,
                  relicId: relic.id,
                },
              ],
            },
            { content: CONTENT_PACK },
          );
          const line = vm.latestEventLine ?? '';
          const label = `battle_reward ${source} ${relic.id} @ tick ${tick}`;
          assertCleanCopy(line, label);
          expect(line, label).toContain(expectedLabel);
          expect(line, label).toContain(`获「${relic.name}」`);
          expect(line.length, `${label}: "${line}"`).toBeLessThanOrEqual(42);
          assertNumericRelicCue(line, relic.upsideSummary, relic.downsideSummary, label);
        }
      }
    }
  });

  it('handles unknown/padded/long-name relics and battleRewardMode=false defensively', () => {
    const base = createExploreBase(16780);
    const sample = CONTENT_PACK.relics[0]!;

    // Whitespace-padded relicId still resolves cue cleanly
    const paddedVm = projectRunStateToViewModel(
      {
        ...base,
        tick: 15,
        lastEvents: [
          {
            type: 'battle_reward_claimed',
            encounterId: 'enc_pad',
            source: 'elite',
            relicId: `  ${sample.id}  `,
          },
        ],
      },
      { content: CONTENT_PACK },
    );
    expect(paddedVm.latestEventLine).toContain(`获「${sample.name}」`);
    expect(paddedVm.latestEventLine).toContain('▲');
    expect(paddedVm.latestEventLine!.length).toBeLessThanOrEqual(42);

    // Unknown relicId degrades cleanly without leaking undefined/parens
    const unknownVm = projectRunStateToViewModel(
      {
        ...base,
        tick: 15,
        lastEvents: [
          {
            type: 'battle_reward_claimed',
            encounterId: 'enc_unk',
            source: 'elite',
            relicId: '__proto__',
          },
        ],
      },
      { content: CONTENT_PACK },
    );
    assertCleanCopy(unknownVm.latestEventLine, 'unknown battle_reward relicId');
    expect(unknownVm.latestEventLine).toContain('战利择遗');
    expect(unknownVm.latestEventLine).not.toContain('▲');

    // Mode gate off -> does not emit battle_reward_claimed whisper
    const gatedVm = projectRunStateToViewModel(
      {
        ...base,
        battleRewardMode: false,
        tick: 15,
        lastEvents: [
          {
            type: 'battle_reward_claimed',
            encounterId: 'enc_off',
            source: 'elite',
            relicId: sample.id,
          },
        ],
      },
      { content: CONTENT_PACK },
    );
    expect(gatedVm.latestEventLine ?? '').not.toContain('战利择遗');
  });
});

// =============================================================================
// 2. [R119-Play-2][P2] vault_resolved Blind Pickup Relic Cues & Zero Bare +N
// =============================================================================

describe('[R119-Play-2][P2] vault_resolved emits explicit 敌意+N, 「relicName」, and compact numeric ▲/▼ cues', () => {
  it('fixes all three R119 live playtest examples (#30 裂障玄锁, #34 玄金古剑 bare +8, #184 盐露契扣 skim)', () => {
    const base = createExploreBase(16780);
    const lockRelic = CONTENT_PACK.relics.find((r) => r.name === '裂障玄锁');
    const swordRelic = CONTENT_PACK.relics.find((r) => r.name === '玄金古剑');
    const saltRelic = CONTENT_PACK.relics.find((r) => r.name === '盐露契扣');
    expect(lockRelic).toBeDefined();
    expect(swordRelic).toBeDefined();
    expect(saltRelic).toBeDefined();

    // #30: plunder adjacent chasing + 0 newly alerted
    const vm30 = projectRunStateToViewModel(
      {
        ...base,
        tick: 30,
        dungeon: {
          ...base.dungeon,
          encounters: [makeAdjacentEncounter('enc_30', 'common', 5, 4)],
        },
        lastEvents: [
          {
            type: 'vault_resolved',
            vaultId: 'v30',
            choice: 'plunder',
            relicId: lockRelic!.id,
            hostilityDelta: 8,
            alertedEncounterIds: [],
          },
        ],
      },
      { content: CONTENT_PACK },
    );
    const line30 = vm30.latestEventLine ?? '';
    assertCleanCopy(line30, 'R119 #30 裂障玄锁');
    expect(line30).toContain('#30 破印夺珍');
    expect(line30).toContain('「裂障玄锁」');
    expect(line30).toContain('敌意+8');
    expect(line30).toContain('追兵贴身');
    expect(line30).not.toMatch(BARE_PLUS_HOSTILITY_RE);
    expect(line30.length, `"${line30}"`).toBeLessThanOrEqual(56);
    expect(estimateMono12WidthPx(line30), `"${line30}"`).toBeLessThanOrEqual(554);
    assertNumericRelicCue(
      line30,
      lockRelic!.upsideSummary,
      lockRelic!.downsideSummary,
      'R119 #30 裂障玄锁',
    );

    // #34: plunder adjacent chasing + 1 alerted -> MUST keep 「玄金古剑」 AND explicit 敌意+8 (ZERO bare +8!)
    const vm34 = projectRunStateToViewModel(
      {
        ...base,
        tick: 34,
        dungeon: {
          ...base.dungeon,
          encounters: [makeAdjacentEncounter('enc_34', 'common', 5, 4)],
        },
        lastEvents: [
          {
            type: 'vault_resolved',
            vaultId: 'v34',
            choice: 'plunder',
            relicId: swordRelic!.id,
            hostilityDelta: 8,
            alertedEncounterIds: ['enc_34'],
          },
        ],
      },
      { content: CONTENT_PACK },
    );
    const line34 = vm34.latestEventLine ?? '';
    assertCleanCopy(line34, 'R119 #34 玄金古剑');
    expect(line34).toContain('#34 破印夺珍');
    expect(line34).toContain('「玄金古剑」');
    expect(line34).toContain('惊1兽');
    expect(line34).toContain('敌意+8');
    expect(line34).toContain('追兵贴身');
    expect(line34).not.toMatch(BARE_PLUS_HOSTILITY_RE);
    expect(line34.length, `"${line34}"`).toBeLessThanOrEqual(56);
    expect(estimateMono12WidthPx(line34), `"${line34}"`).toBeLessThanOrEqual(554);
    assertNumericRelicCue(
      line34,
      swordRelic!.upsideSummary,
      swordRelic!.downsideSummary,
      'R119 #34 玄金古剑',
    );

    // #184: skim relic pickup
    const vm184 = projectRunStateToViewModel(
      {
        ...base,
        tick: 184,
        lastEvents: [
          {
            type: 'vault_resolved',
            vaultId: 'v184',
            choice: 'skim',
            relicId: saltRelic!.id,
            hostilityDelta: 0,
          },
        ],
      },
      { content: CONTENT_PACK },
    );
    const line184 = vm184.latestEventLine ?? '';
    assertCleanCopy(line184, 'R119 #184 盐露契扣');
    expect(line184).toContain('#184 慎启偏匣');
    expect(line184).toContain('获「盐露契扣」');
    expect(line184).toContain('零敌意');
    expect(line184.length, `"${line184}"`).toBeLessThanOrEqual(56);
    expect(estimateMono12WidthPx(line184), `"${line184}"`).toBeLessThanOrEqual(554);
    assertNumericRelicCue(
      line184,
      saltRelic!.upsideSummary,
      saltRelic!.downsideSummary,
      'R119 #184 盐露契扣',
    );
  });

  it('preserves numeric ▲/▼ cues, explicit 敌意+N, zero bare +N, zero ellipsis, <= 56 chars & <= 554px across ALL 120 relics x 4 vault modes x ticks {0, 15, 120}', () => {
    const base = createExploreBase(16780);
    const adjElite = makeAdjacentEncounter('enc_adj_elite', 'elite', 4, 3);
    const adjBoss = makeAdjacentEncounter('enc_adj_boss', 'boss', 5, 4);

    for (const tick of [0, 15, 120] as const) {
      for (const relic of CONTENT_PACK.relics) {
        // Mode 1: plunder calm (no adjacent threat, 2 alerted)
        const calmVm = projectRunStateToViewModel(
          {
            ...base,
            tick,
            lastEvents: [
              {
                type: 'vault_resolved',
                vaultId: 'v_calm',
                choice: 'plunder',
                relicId: relic.id,
                hostilityDelta: 8,
                alertedEncounterIds: ['e_far_1', 'e_far_2'],
              },
            ],
          },
          { content: CONTENT_PACK },
        );
        const calmLine = calmVm.latestEventLine ?? '';
        const calmLabel = `vault plunder calm ${relic.id} @ tick ${tick}`;
        assertCleanCopy(calmLine, calmLabel);
        expect(calmLine, calmLabel).toContain('破印夺珍');
        expect(calmLine, calmLabel).toContain(`获「${relic.name}」`);
        expect(calmLine, calmLabel).toContain('惊2兽·敌意+8');
        expect(calmLine, calmLabel).not.toMatch(BARE_PLUS_HOSTILITY_RE);
        expect(calmLine.length, `${calmLabel}: "${calmLine}"`).toBeLessThanOrEqual(56);
        expect(estimateMono12WidthPx(calmLine), `${calmLabel}: "${calmLine}"`).toBeLessThanOrEqual(
          554,
        );
        assertNumericRelicCue(calmLine, relic.upsideSummary, relic.downsideSummary, calmLabel);

        // Mode 2: plunder adjacent elite + 0 new alerts
        const adjZeroVm = projectRunStateToViewModel(
          {
            ...base,
            tick,
            dungeon: { ...base.dungeon, encounters: [adjElite] },
            lastEvents: [
              {
                type: 'vault_resolved',
                vaultId: 'v_adj0',
                choice: 'plunder',
                relicId: relic.id,
                hostilityDelta: 8,
                alertedEncounterIds: [],
              },
            ],
          },
          { content: CONTENT_PACK },
        );
        const adjZeroLine = adjZeroVm.latestEventLine ?? '';
        const adjZeroLabel = `vault plunder adj0 ${relic.id} @ tick ${tick}`;
        assertCleanCopy(adjZeroLine, adjZeroLabel);
        expect(adjZeroLine, adjZeroLabel).toContain('破印夺珍');
        expect(adjZeroLine, adjZeroLabel).toContain(`「${relic.name}」`);
        expect(adjZeroLine, adjZeroLabel).toContain('敌意+8');
        expect(adjZeroLine, adjZeroLabel).toContain('精锐贴身');
        expect(adjZeroLine, adjZeroLabel).not.toMatch(BARE_PLUS_HOSTILITY_RE);
        expect(adjZeroLine.length, `${adjZeroLabel}: "${adjZeroLine}"`).toBeLessThanOrEqual(56);
        expect(
          estimateMono12WidthPx(adjZeroLine),
          `${adjZeroLabel}: "${adjZeroLine}"`,
        ).toBeLessThanOrEqual(554);
        assertNumericRelicCue(
          adjZeroLine,
          relic.upsideSummary,
          relic.downsideSummary,
          adjZeroLabel,
        );

        // Mode 3: plunder adjacent boss + 2 alerted
        const adjAlertVm = projectRunStateToViewModel(
          {
            ...base,
            tick,
            dungeon: { ...base.dungeon, encounters: [adjBoss] },
            lastEvents: [
              {
                type: 'vault_resolved',
                vaultId: 'v_adj2',
                choice: 'plunder',
                relicId: relic.id,
                hostilityDelta: 8,
                alertedEncounterIds: ['enc_adj_boss', 'enc_far'],
              },
            ],
          },
          { content: CONTENT_PACK },
        );
        const adjAlertLine = adjAlertVm.latestEventLine ?? '';
        const adjAlertLabel = `vault plunder adj+alert ${relic.id} @ tick ${tick}`;
        assertCleanCopy(adjAlertLine, adjAlertLabel);
        expect(adjAlertLine, adjAlertLabel).toContain('破印夺珍');
        expect(adjAlertLine, adjAlertLabel).toContain(`「${relic.name}」`);
        expect(adjAlertLine, adjAlertLabel).toContain('惊2兽');
        expect(adjAlertLine, adjAlertLabel).toContain('敌意+8');
        expect(adjAlertLine, adjAlertLabel).toContain('镇守贴身');
        expect(adjAlertLine, adjAlertLabel).not.toMatch(BARE_PLUS_HOSTILITY_RE);
        expect(adjAlertLine.length, `${adjAlertLabel}: "${adjAlertLine}"`).toBeLessThanOrEqual(56);
        expect(
          estimateMono12WidthPx(adjAlertLine),
          `${adjAlertLabel}: "${adjAlertLine}"`,
        ).toBeLessThanOrEqual(554);
        assertNumericRelicCue(
          adjAlertLine,
          relic.upsideSummary,
          relic.downsideSummary,
          adjAlertLabel,
        );

        // Mode 4: skim relic pickup
        const skimVm = projectRunStateToViewModel(
          {
            ...base,
            tick,
            lastEvents: [
              {
                type: 'vault_resolved',
                vaultId: 'v_skim',
                choice: 'skim',
                relicId: relic.id,
                hostilityDelta: 0,
              },
            ],
          },
          { content: CONTENT_PACK },
        );
        const skimLine = skimVm.latestEventLine ?? '';
        const skimLabel = `vault skim ${relic.id} @ tick ${tick}`;
        assertCleanCopy(skimLine, skimLabel);
        expect(skimLine, skimLabel).toContain('慎启偏匣');
        expect(skimLine, skimLabel).toContain(`获「${relic.name}」`);
        expect(skimLine, skimLabel).toContain('零敌意');
        expect(skimLine.length, `${skimLabel}: "${skimLine}"`).toBeLessThanOrEqual(56);
        expect(estimateMono12WidthPx(skimLine), `${skimLabel}: "${skimLine}"`).toBeLessThanOrEqual(
          554,
        );
        assertNumericRelicCue(skimLine, relic.upsideSummary, relic.downsideSummary, skimLabel);
      }
    }
  });

  it('eliminates bare +N on non-relic heal fallback & unknown relic plunder while staying strictly <= 277px', () => {
    const base = createExploreBase(16780);
    const adjBoss = makeAdjacentEncounter('enc_adj_boss', 'boss', 5, 4);

    // Heal fallback with adjacent boss + 2 alerted at tick 120
    const healAdjVm = projectRunStateToViewModel(
      {
        ...base,
        tick: 120,
        dungeon: { ...base.dungeon, encounters: [adjBoss] },
        lastEvents: [
          {
            type: 'vault_resolved',
            vaultId: 'v_heal_adj',
            choice: 'plunder',
            healed: 36,
            hostilityDelta: 8,
            alertedEncounterIds: ['enc_adj_boss', 'enc_far'],
          },
        ],
      },
      { content: CONTENT_PACK },
    );
    const healLine = healAdjVm.latestEventLine ?? '';
    assertCleanCopy(healLine, 'vault plunder heal adj+alert #120');
    expect(healLine).toContain('夺珍');
    expect(healLine).toContain('+36血充+1');
    expect(healLine).toContain('惊2兽');
    expect(healLine).toContain('敌意+8');
    expect(healLine).toContain('镇守贴身');
    expect(healLine).not.toMatch(BARE_PLUS_HOSTILITY_RE);
    expect(estimateMono12WidthPx(healLine), `"${healLine}"`).toBeLessThanOrEqual(277);

    // Long unknown relicId with adjacent boss + 2 alerted at tick 120
    const unkAdjVm = projectRunStateToViewModel(
      {
        ...base,
        tick: 120,
        dungeon: { ...base.dungeon, encounters: [adjBoss] },
        lastEvents: [
          {
            type: 'vault_resolved',
            vaultId: 'v_unk_adj',
            choice: 'plunder',
            relicId: 'unknown_extremely_long_vault_relic_id_999999',
            hostilityDelta: 8,
            alertedEncounterIds: ['enc_adj_boss', 'enc_far'],
          },
        ],
      },
      { content: CONTENT_PACK },
    );
    const unkLine = unkAdjVm.latestEventLine ?? '';
    assertCleanCopy(unkLine, 'vault plunder long_unknown adj+alert #120');
    expect(unkLine).toContain('夺珍');
    expect(unkLine).toContain('敌意+8');
    expect(unkLine).toContain('镇守贴身');
    expect(unkLine).not.toContain('unknown_extremely_long');
    expect(unkLine).not.toMatch(BARE_PLUS_HOSTILITY_RE);
    expect(estimateMono12WidthPx(unkLine), `"${unkLine}"`).toBeLessThanOrEqual(277);

    // NaN hostilityDelta guard
    const nanVm = projectRunStateToViewModel(
      {
        ...base,
        tick: 15,
        dungeon: { ...base.dungeon, encounters: [adjBoss] },
        lastEvents: [
          {
            type: 'vault_resolved',
            vaultId: 'v_nan',
            choice: 'plunder',
            healed: Number.NaN,
            hostilityDelta: Number.NaN,
            alertedEncounterIds: ['enc_adj_boss'],
          },
        ],
      },
      { content: CONTENT_PACK },
    );
    assertCleanCopy(nanVm.latestEventLine, 'vault plunder NaN guard');
    expect(nanVm.latestEventLine).toContain('敌意+0');
    expect(nanVm.latestEventLine).not.toMatch(BARE_PLUS_HOSTILITY_RE);
  });
});

// =============================================================================
// 3. [R119-Play-3][P2] altar_resolved (charge_and_relic) Condensed Whisper
// =============================================================================

describe('[R119-Play-3][P2] altar_resolved condenses charge_and_relic whisper from 86 chars to <= 58 chars with numeric ▲/▼ cues', () => {
  it('condenses R119 #124 沧泉玉璜 altar_resolved cleanly from 86 chars to <= 58 chars while keeping 献血 -34, 满充能, 48%, 6%', () => {
    const base = createExploreBase(16780);
    const azureJade = CONTENT_PACK.relics.find((r) => r.name === '沧泉玉璜');
    expect(azureJade).toBeDefined();

    const vm = projectRunStateToViewModel(
      {
        ...base,
        tick: 124,
        lastEvents: [
          {
            type: 'altar_resolved',
            altarId: 'altar_r119_124',
            kind: 'charge_pact',
            choice: 'offer',
            hpSacrificed: 34,
            effect: 'charge_and_relic',
            relicId: azureJade!.id,
          },
        ],
      },
      { content: CONTENT_PACK },
    );
    const line = vm.latestEventLine ?? '';
    assertCleanCopy(line, 'R119 #124 沧泉玉璜 altar_resolved');
    expect(line).toContain('#124 ');
    expect(line).toContain('灵势血契已成');
    expect(line).toContain('献血 -34');
    expect(line).toContain('满充能');
    expect(line).toContain('获「沧泉玉璜」');
    expect(line).toContain('48%');
    expect(line).toContain('6%');
    expect(line.length, `"${line}" exceeded 58 chars`).toBeLessThanOrEqual(58);
    assertNumericRelicCue(
      line,
      azureJade!.upsideSummary,
      azureJade!.downsideSummary,
      'R119 #124 沧泉玉璜',
    );
  });

  it('stays <= 58 chars with zero ellipsis and numeric ▲/▼ cues across ALL 120 relics x {献血 -34, 1 血保底未损} x ticks {0, 15, 124}', () => {
    const base = createExploreBase(16780);
    for (const hpSacrificed of [34, 0] as const) {
      const expectedSac = hpSacrificed > 0 ? '献血 -34' : '1 血保底未损';
      for (const tick of [0, 15, 124] as const) {
        for (const relic of CONTENT_PACK.relics) {
          const vm = projectRunStateToViewModel(
            {
              ...base,
              tick,
              lastEvents: [
                {
                  type: 'altar_resolved',
                  altarId: `altar_${tick}_${hpSacrificed}`,
                  kind: 'charge_pact',
                  choice: 'offer',
                  hpSacrificed,
                  effect: 'charge_and_relic',
                  relicId: relic.id,
                },
              ],
            },
            { content: CONTENT_PACK },
          );
          const line = vm.latestEventLine ?? '';
          const label = `altar ${relic.id} sac=${hpSacrificed} @ tick ${tick}`;
          assertCleanCopy(line, label);
          expect(line, label).toContain('灵势血契已成');
          expect(line, label).toContain(expectedSac);
          expect(line, label).toContain('满充能');
          expect(line, label).toContain(`获「${relic.name}」`);
          expect(line.length, `${label}: "${line}"`).toBeLessThanOrEqual(58);
          assertNumericRelicCue(line, relic.upsideSummary, relic.downsideSummary, label);
        }
      }
    }
  });

  it('guards NaN hpSacrificed, unknown relicId, and hostile 50k unbalanced parens in linear time (< 50ms)', () => {
    const base = createExploreBase(16780);

    // Unknown relicId + NaN hpSacrificed
    const unkVm = projectRunStateToViewModel(
      {
        ...base,
        tick: 15,
        lastEvents: [
          {
            type: 'altar_resolved',
            altarId: 'altar_unk',
            kind: 'charge_pact',
            choice: 'offer',
            hpSacrificed: Number.NaN,
            effect: 'charge_and_relic',
            relicId: '__proto__',
          },
        ],
      },
      { content: CONTENT_PACK },
    );
    assertCleanCopy(unkVm.latestEventLine, 'altar unknown relicId + NaN sac');
    expect(unkVm.latestEventLine).toContain('1 血保底未损');
    expect(unkVm.latestEventLine).toContain('满充能');

    // Hostile 50k unbalanced parens stays linear-time (< 50ms) and balanced
    const redosRelic = {
      ...CONTENT_PACK.relics[0]!,
      id: 'relic_r119_altar_redos',
      name: '测速血鉴',
      upsideSummary: '（'.repeat(50_000),
      downsideSummary: '全队直接伤害降低 5%',
    };
    const customPack = {
      ...CONTENT_PACK,
      relics: [...CONTENT_PACK.relics, redosRelic],
    };
    const t0 = performance.now();
    const redosVm = projectRunStateToViewModel(
      {
        ...base,
        tick: 124,
        lastEvents: [
          {
            type: 'altar_resolved',
            altarId: 'altar_redos',
            kind: 'charge_pact',
            choice: 'offer',
            hpSacrificed: 34,
            effect: 'charge_and_relic',
            relicId: redosRelic.id,
          },
        ],
      },
      { content: customPack },
    );
    const elapsedMs = performance.now() - t0;
    expect(elapsedMs).toBeLessThan(50);
    assertCleanCopy(redosVm.latestEventLine, 'altar 50k parens ReDoS guard');
    expect(redosVm.latestEventLine!.length).toBeLessThanOrEqual(58);
    expect(countOpenParens(redosVm.latestEventLine!)).toBe(
      countCloseParens(redosVm.latestEventLine!),
    );
    expect(redosVm.latestEventLine).toContain('▼');
    expect(redosVm.latestEventLine).toContain('5%');
  });
});
