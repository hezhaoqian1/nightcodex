/**
 * Read-only live simulation adapter projecting immutable `RunState` (from `src/sim/index.ts`)
 * plus optional `ContentPack` display metadata into `UiViewModel`.
 *
 * Strict architectural boundaries:
 * - Imports ONLY from `../sim/index` and `./viewModel`.
 * - ZERO gameplay formulas, probability recomputation, RNG, or state mutation.
 * - Converts sim basis points (`bp`, 10000 = 100%) to integer display percentages purely
 *   for formatting; missing sim presentation fields fall back explicitly without guessing.
 */

import type {
  AffixDef,
  ContentPack,
  CreatureInstance,
  PactConditionDef,
  RelicDef,
  RunState,
  SimEvent,
  SpeciesDef,
} from '../sim/index';
import type {
  AffixView,
  BattleEventView,
  BattleView,
  BindingTelemetryView,
  CodexEntryView,
  CodexView,
  DungeonView,
  FogState,
  MinimapCellView,
  RelicView,
  RoomMarker,
  SettlementView,
  UiViewModel,
  UiViewModelSource,
  UnitView,
} from './viewModel';

export interface LiveAdapterOptions {
  readonly content?: ContentPack;
  readonly getAudioMuted?: () => boolean;
}

interface ContentIndex {
  readonly speciesById: ReadonlyMap<string, SpeciesDef>;
  readonly affixesById: ReadonlyMap<string, AffixDef>;
  readonly relicsById: ReadonlyMap<string, RelicDef>;
}

const FLOOR_TITLES: readonly string[] = [
  '残灯外庭',
  '残碑回廊',
  '镇碑古庭',
  '蚀渊暗渠',
  '幽鸣钟廊',
  '残薪深坛',
];

function bpToDisplayPct(bp: number): number {
  if (!Number.isFinite(bp)) {
    return 0;
  }
  return Math.round(bp / 100);
}

function buildContentIndex(content?: ContentPack): ContentIndex {
  const speciesById = new Map<string, SpeciesDef>();
  const affixesById = new Map<string, AffixDef>();
  const relicsById = new Map<string, RelicDef>();

  if (content) {
    for (const sp of content.species) {
      speciesById.set(sp.id, sp);
    }
    for (const afx of content.affixes) {
      affixesById.set(afx.id, afx);
    }
    for (const rel of content.relics) {
      relicsById.set(rel.id, rel);
    }
  }

  return { speciesById, affixesById, relicsById };
}

export function formatBondConditionLabel(condition: PactConditionDef | null | undefined): string | null {
  if (!condition || condition.kind === 'none') {
    return null;
  }
  switch (condition.kind) {
    case 'shield_broken':
      return '需先击破其护盾';
    case 'min_weakness':
      return `目标需叠满 ${condition.value ?? 1} 层虚弱`;
    case 'clear_adds':
      return '需先清除场上随从';
    case 'advantage_hits':
      return `需以五行克制命中 ${condition.value ?? 1} 次`;
    case 'hp_below_pct':
      return `需将目标生命压至 ${condition.value ?? 50}% 以下`;
  }
}

function projectAffix(affixId: string, index: ContentIndex): AffixView {
  const def = index.affixesById.get(affixId);
  if (!def) {
    return {
      id: affixId,
      name: affixId,
      summary: '词条详情待内容包载入',
      polarity: 'positive',
    };
  }
  const hasPositive = (def.effects && def.effects.length > 0) || def.statMod !== undefined;
  const polarity: AffixView['polarity'] =
    def.downside !== undefined ? (hasPositive ? 'tradeoff' : 'cursed') : 'positive';
  return {
    id: def.id,
    name: def.name,
    summary: def.description,
    polarity,
  };
}

function projectUnit(
  unit: CreatureInstance,
  side: 'ally' | 'foe',
  isActive: boolean,
  isBoss: boolean,
  index: ContentIndex,
): UnitView {
  const sp = index.speciesById.get(unit.speciesId);
  return {
    instanceId: unit.uid,
    speciesId: unit.speciesId,
    name: sp?.name ?? unit.speciesId,
    clan: unit.clan,
    element: unit.element,
    side,
    row: unit.row,
    isActive,
    isBoss,
    hp: unit.hp,
    maxHp: unit.maxHp,
    shield: unit.shield,
    weakness: unit.weakness,
    hostility: unit.hostility,
    charge: unit.charge,
    // CreatureInstance does not expose maxCharge yet (requested via SYNC.md).
    maxCharge: null,
    affixes: unit.affixes.map((id) => projectAffix(id, index)),
  };
}

function projectDungeon(state: RunState): DungeonView {
  const { dungeon } = state;
  const { width, height } = dungeon;
  const markerMap = new Map<string, RoomMarker>();
  const lanternSet = new Set<string>();

  for (const room of dungeon.rooms) {
    if (room.kind === 'spawn') {
      markerMap.set(`${room.center.x},${room.center.y}`, 'entrance');
    }
    // Place decorative wall lanterns at room corners adjacent to walls (visual only).
    const topWallY = room.y - 1;
    if (topWallY >= 0) {
      lanternSet.add(`${room.x},${topWallY}`);
      lanternSet.add(`${room.x + room.width - 1},${topWallY}`);
    }
  }

  for (const shrine of dungeon.shrines) {
    if (!shrine.claimed) {
      markerMap.set(`${shrine.pos.x},${shrine.pos.y}`, 'sanctuary');
    }
  }

  for (const enc of dungeon.encounters) {
    if (!enc.resolved) {
      markerMap.set(`${enc.pos.x},${enc.pos.y}`, enc.tier === 'boss' ? 'boss' : 'encounter');
    }
  }

  markerMap.set(`${dungeon.stairsPos.x},${dungeon.stairsPos.y}`, 'exit');

  const cells: MinimapCellView[] = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      const tile = dungeon.tiles[idx] ?? 'wall';
      const isVisible = dungeon.visible[idx] === true;
      const isExplored = dungeon.explored[idx] === true;
      const fog: FogState = isVisible ? 'visible' : isExplored ? 'explored' : 'hidden';
      const key = `${x},${y}`;
      const marker: RoomMarker = tile === 'stairs_down' ? 'exit' : (markerMap.get(key) ?? 'none');

      cells.push({
        x,
        y,
        walkable: tile !== 'wall',
        fog,
        marker,
        hasLantern: tile === 'wall' && lanternSet.has(key),
      });
    }
  }

  const titleName = FLOOR_TITLES[(state.floor - 1) % FLOOR_TITLES.length] ?? '夜庭深处';
  return {
    floor: state.floor,
    maxFloor: state.maxFloors,
    floorTitle: `第 ${state.floor} 层 · ${titleName}`,
    width,
    height,
    playerX: dungeon.playerPos.x,
    playerY: dungeon.playerPos.y,
    turn: state.tick,
    cells,
  };
}

function projectRelics(state: RunState, index: ContentIndex): readonly RelicView[] {
  return state.relics.map((inst) => {
    const def = index.relicsById.get(inst.id);
    return {
      id: inst.id,
      name: def?.name ?? inst.id,
      category: def?.category ?? 'combat',
      upside: def?.upsideSummary ?? '遗物增益待内容包载入',
      downside: def?.downsideSummary ?? '无额外代价',
      // RelicInstance does not expose maxCharges/active yet (requested via SYNC.md).
      charges: inst.charges > 0 ? inst.charges : null,
      active: true,
    };
  });
}

function projectCodex(state: RunState, index: ContentIndex): CodexView {
  const { codex } = state;
  const seenIds = new Set<string>(Object.keys(codex.entries));
  const entries: CodexEntryView[] = [];

  for (const sp of index.speciesById.values()) {
    const rec = codex.entries[sp.id];
    const discovered = rec !== undefined && (rec.seenCount > 0 || rec.pactedCount > 0);
    entries.push({
      speciesId: sp.id,
      name: sp.name,
      clan: sp.clan,
      element: sp.element,
      discovered,
      boundCount: rec?.pactedCount ?? 0,
      rarity: sp.rarity,
      lore: sp.description,
      signatureAffixes: (rec?.discoveredAffixes ?? []).map((id) => projectAffix(id, index)),
      bondHint: formatBondConditionLabel(sp.bondCondition),
    });
    seenIds.delete(sp.id);
  }

  for (const speciesId of seenIds) {
    const rec = codex.entries[speciesId];
    if (!rec) continue;
    entries.push({
      speciesId,
      name: speciesId,
      clan: 'echo',
      element: 'metal',
      discovered: rec.seenCount > 0 || rec.pactedCount > 0,
      boundCount: rec.pactedCount,
      rarity: 'common',
      lore: '夜谱残页记录，待载入完整兽谱志异。',
      signatureAffixes: rec.discoveredAffixes.map((id) => projectAffix(id, index)),
      bondHint: null,
    });
  }

  const discoveredCount = entries.filter((e) => e.discovered).length;
  const totalSpecies = Math.max(codex.totalSpeciesCount, entries.length);
  const completionPct =
    totalSpecies > 0 ? Math.round((codex.pactedSpeciesCount / totalSpecies) * 100) : 0;
  const bonusPct = bpToDisplayPct(codex.globalBonusBp);

  return {
    totalSpecies,
    discoveredCount,
    boundSpeciesCount: codex.pactedSpeciesCount,
    completionPct,
    globalBonusSummary:
      bonusPct > 0
        ? `兽谱共鸣：全局加成 +${bonusPct}%`
        : '兽谱共鸣：结契更多兽种以点亮全局微幅加成',
    entries,
  };
}

function projectSimEvents(events: readonly SimEvent[], tick: number): readonly BattleEventView[] {
  const out: BattleEventView[] = [];
  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if (!ev) continue;
    const id = `sim_${tick}_${i}`;
    switch (ev.type) {
      case 'attack_resolved':
        out.push({
          id,
          kind: ev.isCrit ? 'crit' : 'hit',
          sourceId: ev.actorUid,
          targetId: ev.targetUid,
          value: ev.damage,
          effectiveness: ev.relation,
          label: `${ev.isCrit ? '暴击' : '命中'} ${ev.damage}`,
        });
        break;
      case 'shield_broken':
        out.push({
          id,
          kind: 'shield_break',
          sourceId: null,
          targetId: ev.targetUid,
          value: null,
          effectiveness: null,
          label: '破盾',
        });
        break;
      case 'weakness_applied':
        out.push({
          id,
          kind: 'weakness_add',
          sourceId: null,
          targetId: ev.targetUid,
          value: ev.stacks,
          effectiveness: null,
          label: `虚弱 +${ev.stacks}`,
        });
        break;
      case 'active_switched':
        out.push({
          id,
          kind: 'swap',
          sourceId: null,
          targetId: null,
          value: ev.toIndex,
          effectiveness: null,
          label: '换阵',
        });
        break;
      case 'pact_resolved':
        out.push({
          id,
          kind: ev.succeeded ? 'bind_success' : 'bind_fail_rage',
          sourceId: null,
          targetId: null,
          value: bpToDisplayPct(ev.chanceBp),
          effectiveness: null,
          label: ev.succeeded ? '结契成功 · 入谱' : '结契失败 · 激怒',
        });
        break;
      case 'boss_appeared':
        out.push({
          id,
          kind: 'boss_intro',
          sourceId: null,
          targetId: null,
          value: ev.floor,
          effectiveness: null,
          label: `第 ${ev.floor} 层 · 镇庭首领`,
        });
        break;
      default:
        break;
    }
  }
  return out;
}

function projectBattle(
  state: RunState,
  partyViews: readonly UnitView[],
  index: ContentIndex,
): BattleView | null {
  const { battle } = state;
  if (!battle) {
    return null;
  }

  const foes: UnitView[] = battle.enemies.map((enemy, idx) =>
    projectUnit(enemy, 'foe', idx === 0, battle.isBoss && idx === 0, index),
  );

  const primaryFoe = foes[0] ?? null;
  const { pactFactors } = battle;
  const binding: BindingTelemetryView | null = primaryFoe
    ? {
        targetInstanceId: primaryFoe.instanceId,
        targetSpeciesId: primaryFoe.speciesId,
        targetName: primaryFoe.name,
        chancePct: bpToDisplayPct(pactFactors.chanceBp),
        breakdown: {
          weaknessBonusPct: bpToDisplayPct(pactFactors.breakdown.weaknessBp),
          sameClanCount: pactFactors.sameClanCount,
          sameClanBonusPct: bpToDisplayPct(pactFactors.breakdown.sameClanBp),
          hostilityPenaltyPct: bpToDisplayPct(pactFactors.breakdown.hostilityPenaltyBp),
        },
        bondConditionLabel: formatBondConditionLabel(pactFactors.bondCondition),
        conditionMet: pactFactors.conditionMet,
      }
    : null;

  return {
    turn: battle.turn,
    allies: partyViews,
    foes,
    binding,
    recentEvents: projectSimEvents(state.lastEvents, state.tick),
  };
}

function projectSettlement(state: RunState): SettlementView | null {
  if (state.phase !== 'gameover' && state.phase !== 'victory') {
    return null;
  }
  return {
    outcome: state.phase === 'victory' ? 'victory' : 'defeat',
    floorReached: state.stats.maxFloorReached,
    turnsElapsed: state.stats.stepsTaken,
    // RunStats.newlyPactedSpeciesIds requested in SYNC.md.
    newlyBoundSpecies: [],
    relicsCollected: state.relics.length,
  };
}

function projectWithIndex(
  state: RunState,
  index: ContentIndex,
  audioMuted: boolean,
): UiViewModel {
  const party = state.party.members.map((member, idx) =>
    projectUnit(member, 'ally', idx === state.party.activeIndex, false, index),
  );

  return {
    phase: state.phase,
    seedLabel: `种子 · ${String(state.seed)}`,
    dungeon: projectDungeon(state),
    party,
    relics: projectRelics(state, index),
    codex: projectCodex(state, index),
    battle: projectBattle(state, party, index),
    settlement: projectSettlement(state),
    audioMuted,
  };
}

export function projectRunStateToViewModel(
  state: RunState,
  options?: { readonly content?: ContentPack; readonly audioMuted?: boolean },
): UiViewModel {
  return projectWithIndex(state, buildContentIndex(options?.content), Boolean(options?.audioMuted));
}

export function createLiveViewModelSource(
  getState: () => RunState,
  options?: LiveAdapterOptions,
): UiViewModelSource {
  const index = buildContentIndex(options?.content);
  return Object.freeze({
    mode: 'live' as const,
    getSnapshot(): UiViewModel {
      return projectWithIndex(getState(), index, options?.getAudioMuted?.() ?? false);
    },
  });
}
