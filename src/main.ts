/// <reference types="vite/client" />
import Phaser from 'phaser';
import { CONTENT_PACK } from './data/content-pack';
import {
  createRun,
  stateHash,
  step,
  type BattleState,
  type Clan,
  type CreatureInstance,
  type Direction,
  type DungeonFloor,
  type Element,
  type EncounterNode,
  type EncounterTier,
  type EnemyIntent,
  type Input,
  type PactConditionDef,
  type Point,
  type RunPhase,
  type RunState,
  type SimEvent,
  type StarterCreatureSpec,
  type TileKind,
  type WuXingRelation,
} from './sim/index';
import {
  clearRunSave,
  hasCodexChanged,
  hasNewRelics,
  loadMetaSave,
  loadRunSave,
  mergeMetaFromRun,
  parseBootQuery,
  resolveBootPlan,
  saveMetaProgress,
  saveRunState,
  type BootSaveNotice,
  type MetaProgress,
} from './save/storage';

const CANVAS_WIDTH = 1280;
const CANVAS_HEIGHT = 720;

const HEADER_HEIGHT = 48;
const FOOTER_TOP = 656;

const MAP_BOX_X = 20;
const MAP_BOX_Y = 58;
const MAP_BOX_W = 924;
const MAP_BOX_H = 588;

const PANEL_X = 960;
const PANEL_Y = 58;
const PANEL_W = 300;
const PANEL_H = 588;
const PANEL_PAD = 14;
const PANEL_CONTENT_X = PANEL_X + PANEL_PAD;
const PANEL_RIGHT_X = PANEL_X + PANEL_W - PANEL_PAD;

const SEC1_DIVIDER_Y = 196;
const SEC2_DIVIDER_Y = 326;
const SEC3_DIVIDER_Y = 462;

const MAX_VISIBLE_BEAST_ROWS = 4;
const MAX_LOG_LINES = 8;
// Store up to 5 previous steps plus current position (6 points total).
const MAX_TRAIL_POINTS = 6;
const MAX_BATTLE_ENEMIES = 3;
const MAX_PARTY_SLOTS = 3;

const DEFAULT_SEED = 20261128;
const DEFAULT_RUN_FLOORS = 5;

const DEFAULT_STARTER_PARTY: readonly StarterCreatureSpec[] = [
  { speciesId: 'echo_eave' },
  { speciesId: 'corrode_moss' },
  { speciesId: 'ember_candle' },
];

const SPECIES_NAME_BY_ID: ReadonlyMap<string, string> = new Map(
  CONTENT_PACK.species.map((s) => [s.id, s.name]),
);
const SKILL_DEF_BY_ID = new Map(CONTENT_PACK.skills.map((s) => [s.id, s]));
const RELIC_NAME_BY_ID: ReadonlyMap<string, string> = new Map(
  CONTENT_PACK.relics.map((r) => [r.id, r.name]),
);

function getSpeciesName(speciesId: string): string {
  return SPECIES_NAME_BY_ID.get(speciesId) ?? speciesId;
}

function getSkillName(skillId: string): string {
  if (skillId === 'basic_strike') {
    return '基础击';
  }
  if (skillId === 'probe_weakness') {
    return '压制破绽';
  }
  return SKILL_DEF_BY_ID.get(skillId)?.name ?? skillId;
}

function getRelicName(relicId: string): string {
  return RELIC_NAME_BY_ID.get(relicId) ?? relicId;
}

const FONT_SERIF = '"Songti SC", "Noto Serif SC", "STSong", Georgia, serif';
const FONT_MONO =
  'ui-monospace, "Cascadia Mono", Consolas, "PingFang SC", "Microsoft YaHei", monospace';

const COLORS = {
  bgCanvas: '#080b10',
  barFill: 0x0d121c,
  barBorder: 0x1f2838,
  panelBorder: 0x222c40,
  panelDivider: 0x1c2536,
  mapFrame: 0x242f44,
  mapCorner: 0x3b4d6b,

  unexplored: 0x06080d,
  fogWall: 0x242e40,
  fogWallEdge: 0x303e56,
  fogFloor: 0x151b26,
  fogFloorStroke: 0x1d2534,
  fogCorridor: 0x111722,
  fogStairsUnlocked: 0x3f6e5f,
  fogStairsLocked: 0x6e3939,
  fogShrine: 0x806538,
  fogShrineStroke: 0xa6844b,

  visWall: 0x42526d,
  visWallBevel: 0x5c7091,
  visWallShadow: 0x2e3b50,
  visFloor: 0x253046,
  visFloorStroke: 0x303e59,
  visCorridor: 0x1e283c,
  visCorridorStroke: 0x28354f,
  fovEdge: 0x9ec5e6,

  stairsUnlocked: 0x6bc4a6,
  stairsUnlockedCore: 0xc9f2e3,
  stairsLocked: 0xc75858,
  stairsLockedCore: 0xf2c2c2,

  shrineAmber: 0xe0b25c,
  shrineCore: 0xfff0cc,
  shrineClaimed: 0x3a465c,

  beastCommon: 0x9a8cc9,
  beastCommonCore: 0xd9d2f2,
  beastElite: 0xc9886b,
  beastEliteStroke: 0xe6b096,
  beastBoss: 0xc96b6b,
  beastBossStroke: 0xf0a896,

  chasingFill: 0xe05a47,
  chasingRing: 0xf2a359,
  chasingCore: 0xfde4cf,

  playerBody: 0xefe9dc,
  playerGlow: 0x9ec5e6,
  playerIris: 0x161d2b,

  bannerFill: 0x0a0f18,
  bannerBorderVictory: 0x6bc4a6,
  bannerBorderGameover: 0xc75858,

  battleArenaFill: 0x090d15,
  battleArenaBorder: 0x28364d,
  battleArenaHeader: 0x0d1320,
  battleArenaDivider: 0x192336,
  battleCardFill: 0x0e1523,
  battleCardBorder: 0x2f3f5c,
  battleCardBossFill: 0x161017,
  battleCardBossBorder: 0xc96b6b,
  battleCardFaintedFill: 0x0a0e16,
  battleCardFaintedBorder: 0x1c2433,
  battleCardActiveFill: 0x0f1d22,
  battleCardActiveHeader: 0x16302c,
  battleCardActiveBorder: 0x6bc4a6,
  battleCardBenchHeader: 0x141d2e,
  battleCardHitFill: 0x24170d,
  battleCardHitHeader: 0x382210,
  battleCardHitBorder: 0xf2a359,
  battleIntentFrontFill: 0x121a28,
  battleIntentFrontBorder: 0x354866,
  battleIntentFrontAccent: 0x6f88ad,
  battleIntentSweepFill: 0x24170c,
  battleIntentSweepBorder: 0xf2a359,
  battleFeedbackFill: 0x101724,
  battleFeedbackBorder: 0x25334a,
  battleFeedbackHintFill: 0x0c121d,
  battleFeedbackHintBorder: 0x1e293d,
  battleBackAlertFill: 0x29190c,
  battleHpTrack: 0x1a2232,
  battleHpTrackBorder: 0x2a3852,
  battleEnemyHpFill: 0xd95b4a,
  battleShieldTrack: 0x141d2b,
  battleShieldFill: 0x6d9bc4,
  battleActionFrontFill: 0x142b26,
  battleActionBenchFill: 0x131c2b,
  battleActionDisabledFill: 0x0d121b,
  battleCardEnragedFill: 0x220d10,
  battleCardEnragedBorder: 0xe85040,
  battlePactFill: 0x0d1522,
  battlePactBorder: 0x2d405c,
  battlePactReadyBorder: 0x6bc4a6,
  battlePactTrack: 0x161f2e,
  battleEnrageBannerFill: 0x2b1014,
  battleWeakBannerFill: 0x102421,
  resolvedAsh: 0x364359,
  resolvedPactSeal: 0x3b7a68,
  settlementFill: 0x0b101a,
  settlementSubFill: 0x101725,
} as const;

const TEXT_COLORS = {
  title: '#e8e2d5',
  section: '#d9d0be',
  body: '#b4c2d6',
  bodyBright: '#d6e1f0',
  muted: '#6f7f99',
  subtle: '#58677f',
  logNormal: '#9eb0c9',
  logAlert: '#f08065',
  logDanger: '#e8735a',
  logAmber: '#e0b25c',
  logJade: '#6bc4a6',
  logJadeBright: '#c9f2e3',
  logViolet: '#b2a6db',
  battleAmber: '#f2a359',
  battleAmberSoft: '#e6bc8a',
  battleShield: '#88b8e0',
  battleEnrage: '#ff6f5c',
  battleEnrageSoft: '#f2a599',
  alertActive: '#e8735a',
  alertCalm: '#6f7f99',
  footer: '#8c9cb5',
} as const;

const ELEMENT_TEXT_COLORS: Readonly<Record<Element, string>> = {
  metal: '#d9d0be',
  wood: '#7fd19e',
  water: '#84b9e6',
  fire: '#f08a6c',
  earth: '#dbb474',
};

const WUXING_ADVANTAGE_TARGET: Readonly<Record<Element, Element>> = {
  metal: 'wood',
  wood: 'earth',
  earth: 'water',
  water: 'fire',
  fire: 'metal',
};

const KEY_TO_DIR: Readonly<Record<string, Direction>> = {
  ArrowUp: 'up',
  KeyW: 'up',
  ArrowDown: 'down',
  KeyS: 'down',
  ArrowLeft: 'left',
  KeyA: 'left',
  ArrowRight: 'right',
  KeyD: 'right',
};

const PREVENT_DEFAULT_CODES: ReadonlySet<string> = new Set([
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Space',
  'Tab',
]);

const DIR_LABELS: Readonly<Record<Direction, string>> = {
  up: '北',
  down: '南',
  left: '西',
  right: '东',
};

const PHASE_LABELS: Readonly<Record<RunPhase, string>> = {
  explore: '探索中',
  battle: '遭遇战',
  reward: '择赏中',
  gameover: '探查陨落',
  victory: '夜墟通关',
};

const TIER_LABELS: Readonly<Record<EncounterTier, string>> = {
  common: '常',
  elite: '精',
  boss: '镇',
};

const ELEMENT_LABELS: Readonly<Record<Element, string>> = {
  metal: '金',
  wood: '木',
  water: '水',
  fire: '火',
  earth: '土',
};

const CLAN_LABELS: Readonly<Record<Clan, string>> = {
  corrode: '蚀',
  seal: '印',
  echo: '鸣',
  ember: '烬',
};

const LEGEND_ITEMS: readonly { readonly id: string; readonly label: string }[] = [
  { id: 'player', label: '行者（玩家）' },
  { id: 'idle_beast', label: '游荡异兽' },
  { id: 'chasing_beast', label: '追击异兽' },
  { id: 'shrine', label: '遗物祭坛' },
  { id: 'stairs', label: '石阶出口' },
  { id: 'fog', label: '已探迷雾' },
];

interface LogEntry {
  readonly text: string;
  readonly color: string;
}

interface VisibleBeastRow {
  readonly encounter: EncounterNode;
  readonly distance: number;
}

interface EnemyCardWidgets {
  readonly titleText: Phaser.GameObjects.Text;
  readonly badgeText: Phaser.GameObjects.Text;
  readonly statsText: Phaser.GameObjects.Text;
  readonly hpText: Phaser.GameObjects.Text;
  readonly intentTitleText: Phaser.GameObjects.Text;
  readonly intentSubText: Phaser.GameObjects.Text;
}

interface PactCardWidgets {
  readonly titleText: Phaser.GameObjects.Text;
  readonly chanceText: Phaser.GameObjects.Text;
  readonly factorRow1Text: Phaser.GameObjects.Text;
  readonly factorRow2Text: Phaser.GameObjects.Text;
  readonly statusText: Phaser.GameObjects.Text;
  readonly actionText: Phaser.GameObjects.Text;
}

interface SettlementWidgets {
  readonly titleText: Phaser.GameObjects.Text;
  readonly subtitleText: Phaser.GameObjects.Text;
  readonly statsLeftText: Phaser.GameObjects.Text;
  readonly statsRightText: Phaser.GameObjects.Text;
  readonly codexTitleText: Phaser.GameObjects.Text;
  readonly codexBodyText: Phaser.GameObjects.Text;
  readonly ctaText: Phaser.GameObjects.Text;
}

interface PartyCardWidgets {
  readonly roleText: Phaser.GameObjects.Text;
  readonly hitPillText: Phaser.GameObjects.Text;
  readonly nameText: Phaser.GameObjects.Text;
  readonly elementText: Phaser.GameObjects.Text;
  readonly matchupText: Phaser.GameObjects.Text;
  readonly statusHitText: Phaser.GameObjects.Text;
  readonly statsText: Phaser.GameObjects.Text;
  readonly actionText: Phaser.GameObjects.Text;
}

interface PartyHitRecord {
  readonly memberIndex: number;
  readonly member: CreatureInstance;
  readonly hpDamage: number;
  readonly blockedByShield: number;
  readonly relation: WuXingRelation;
  readonly fainted: boolean;
}

interface PlayerHitRecord {
  readonly actorIndex: number;
  readonly targetUid: string;
  readonly skillId: string;
  readonly hpDamage: number;
  readonly blockedByShield: number;
  readonly relation: WuXingRelation;
  readonly shieldBroken: boolean;
}

interface SwitchRecord {
  readonly fromIndex: number;
  readonly toIndex: number;
}

interface PactOutcomeRecord {
  readonly speciesId: string;
  readonly succeeded: boolean;
  readonly chanceBp: number;
  readonly enraged: boolean;
}

interface StepCombatAnalysis {
  readonly backRowEventIndices: ReadonlySet<number>;
  readonly backRowHitByUid: ReadonlyMap<string, PartyHitRecord>;
  readonly frontHitByUid: ReadonlyMap<string, PartyHitRecord>;
  readonly backRowHits: readonly PartyHitRecord[];
  readonly frontHits: readonly PartyHitRecord[];
  readonly playerHits: readonly PlayerHitRecord[];
  readonly manualSwitch: SwitchRecord | null;
  readonly autoSwitches: readonly SwitchRecord[];
  readonly ignoredReason: string | null;
  readonly fleeBlocked: boolean;
  readonly weaknessApplied: number;
  readonly weaknessTotal: number;
  readonly pactOutcome: PactOutcomeRecord | null;
  readonly healTotal: number;
  readonly shieldGained: number;
  readonly castSkillId: string | null;
  readonly shrineClaimed: boolean;
  readonly floorDescended: boolean;
}

function createEmptyStepCombatAnalysis(): StepCombatAnalysis {
  return {
    backRowEventIndices: new Set<number>(),
    backRowHitByUid: new Map<string, PartyHitRecord>(),
    frontHitByUid: new Map<string, PartyHitRecord>(),
    backRowHits: [],
    frontHits: [],
    playerHits: [],
    manualSwitch: null,
    autoSwitches: [],
    ignoredReason: null,
    fleeBlocked: false,
    weaknessApplied: 0,
    weaknessTotal: 0,
    pactOutcome: null,
    healTotal: 0,
    shieldGained: 0,
    castSkillId: null,
    shrineClaimed: false,
    floorDescended: false,
  };
}

function resolveWuXingMatchup(attacker: Element, defender: Element): WuXingRelation {
  if (WUXING_ADVANTAGE_TARGET[attacker] === defender) {
    return 'advantage';
  }
  if (WUXING_ADVANTAGE_TARGET[defender] === attacker) {
    return 'disadvantage';
  }
  return 'neutral';
}

function formatRelationShort(relation: WuXingRelation): string {
  if (relation === 'advantage') {
    return '克制';
  }
  if (relation === 'disadvantage') {
    return '被克';
  }
  return '';
}

function formatEnemyHitRelationShort(relation: WuXingRelation): string {
  if (relation === 'advantage') {
    return '遭克';
  }
  if (relation === 'disadvantage') {
    return '抵御';
  }
  return '';
}

function formatRelationDetail(relation: WuXingRelation): string {
  if (relation === 'advantage') {
    return '克制 1.35×';
  }
  if (relation === 'disadvantage') {
    return '被克 0.75×';
  }
  return '均势 1.0×';
}

function fitTextToWidth(
  textObj: Phaser.GameObjects.Text,
  text: string,
  maxWidth: number,
): void {
  textObj.setText(text);
  if (maxWidth <= 0 || textObj.width <= maxWidth) {
    return;
  }
  let lo = 1;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    textObj.setText(`${text.slice(0, mid)}…`);
    if (textObj.width <= maxWidth) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  textObj.setText(`${text.slice(0, lo)}…`);
}

function formatHitAmount(hpDamage: number, blockedByShield: number): string {
  if (hpDamage > 0 && blockedByShield > 0) {
    return `-${String(hpDamage)}(盾-${String(blockedByShield)})`;
  }
  if (hpDamage > 0) {
    return `-${String(hpDamage)}`;
  }
  if (blockedByShield > 0) {
    return `盾-${String(blockedByShield)}`;
  }
  return '-0';
}

function partyHpBarColor(hp: number, maxHp: number): number {
  const ratio = maxHp > 0 ? hp / maxHp : 0;
  if (ratio > 0.5) {
    return COLORS.stairsUnlocked;
  }
  if (ratio > 0.25) {
    return COLORS.shrineAmber;
  }
  return COLORS.chasingFill;
}

function didHitCauseFaint(
  events: readonly SimEvent[],
  attackEventIndex: number,
  targetUid: string,
): boolean {
  for (let j = attackEventIndex + 1; j < events.length; j += 1) {
    const nextEvent = events[j];
    if (nextEvent === undefined) {
      continue;
    }
    if (nextEvent.type === 'attack_resolved' || nextEvent.type === 'active_switched') {
      break;
    }
    if (nextEvent.type === 'unit_fainted' && nextEvent.uid === targetUid) {
      return true;
    }
  }
  return false;
}

function formatBondCondition(condition: PactConditionDef | null): string {
  if (condition === null || condition.kind === 'none') {
    return '无特殊前置条件';
  }
  switch (condition.kind) {
    case 'shield_broken':
      return '需先击破敌方护盾';
    case 'min_weakness':
      return `需虚弱达 ${String(condition.value ?? 1)} 层`;
    case 'clear_adds':
      return '需先清空其余随从';
    case 'hp_below_pct':
      return `需敌血降至 ${String(condition.value ?? 50)}% 以下`;
    case 'advantage_hits':
      return `需五行克制命中 ${String(condition.value ?? 1)} 次`;
    default: {
      const _exhaustive: never = condition.kind;
      return _exhaustive;
    }
  }
}

function pactChanceColor(chanceBp: number): { readonly hex: number; readonly text: string } {
  if (chanceBp >= 5500) {
    return { hex: COLORS.stairsUnlocked, text: TEXT_COLORS.logJade };
  }
  if (chanceBp >= 3000) {
    return { hex: COLORS.shrineAmber, text: TEXT_COLORS.battleAmber };
  }
  return { hex: COLORS.chasingFill, text: TEXT_COLORS.logAlert };
}

function formatBpPct(bp: number): string {
  const safe = Math.max(0, Math.floor(bp));
  const whole = Math.floor(safe / 100);
  const rem = safe % 100;
  if (rem === 0) {
    return `${String(whole)}%`;
  }
  if (rem % 10 === 0) {
    return `${String(whole)}.${String(rem / 10)}%`;
  }
  return `${String(whole)}.${String(rem).padStart(2, '0')}%`;
}

function hasActiveSlot2Skill(member: CreatureInstance | undefined): boolean {
  const sk2Id = member?.skillIds[2];
  return sk2Id !== undefined && SKILL_DEF_BY_ID.get(sk2Id)?.trigger === 'active';
}

function formatSkillCompactTag(
  skillId: string,
  actor: CreatureInstance,
  skillCooldowns: Readonly<Record<string, number>>,
): string {
  const def = SKILL_DEF_BY_ID.get(skillId);
  const name = truncateText(getSkillName(skillId), 4);
  if (def === undefined) {
    return name;
  }

  const tags: string[] = [];
  const cdKey = `${actor.uid}:${skillId}`;
  const rawCd = Object.prototype.hasOwnProperty.call(skillCooldowns, cdKey)
    ? skillCooldowns[cdKey]
    : 0;
  const cdLeft = rawCd !== undefined && Number.isFinite(rawCd) && rawCd > 0 ? Math.floor(rawCd) : 0;

  if (cdLeft > 0) {
    tags.push(`冷${String(cdLeft)}✗`);
  } else if (def.cost.type === 'cooldown' && def.cost.amount > 0) {
    tags.push(`冷${String(Math.floor(def.cost.amount))}`);
  } else if (
    (def.cost.type === 'charge' || def.cost.type === 'stacks') &&
    def.cost.amount > 0
  ) {
    const sufficient = actor.charge >= def.cost.amount;
    tags.push(sufficient ? `充${String(def.cost.amount)}` : `充${String(def.cost.amount)}✗`);
  } else if (def.cost.type === 'hp_pct' && def.cost.amount > 0) {
    const hpCostBp = Math.max(0, Math.min(10000, Math.floor(def.cost.amount)));
    const hpCost = Math.max(1, Math.floor((actor.maxHp * hpCostBp) / 10000));
    const sufficient = actor.hp > hpCost;
    const pctStr = formatBpPct(hpCostBp);
    tags.push(sufficient ? `血-${pctStr}` : `血-${pctStr}✗`);
  } else if (
    def.cost.type === 'none' &&
    (def.effect === 'damage' || def.effect === 'strip_shield')
  ) {
    tags.push('+1充');
  }

  if (def.effect === 'shield') {
    tags.push('护盾');
  } else if (def.effect === 'heal') {
    tags.push('回血');
  }

  const weakStacks =
    def.weaknessStacks !== undefined && def.weaknessStacks > 0
      ? Math.floor(def.weaknessStacks)
      : def.effect === 'apply_weakness'
        ? 1
        : 0;
  if (weakStacks > 0) {
    tags.push(`虚+${String(weakStacks)}`);
  }

  return tags.length > 0 ? `${name}(${tags.join('/')})` : name;
}

function analyzeLastStepCombat(
  state: RunState,
  initialFrontIndex: number,
  prevPartyMembers?: readonly CreatureInstance[],
  castSkillId?: string | null,
): StepCombatAnalysis {
  const backRowEventIndices = new Set<number>();
  const backRowHitByUid = new Map<string, PartyHitRecord>();
  const frontHitByUid = new Map<string, PartyHitRecord>();
  const playerHits: PlayerHitRecord[] = [];
  const brokenShieldUids = new Set<string>();

  for (const event of state.lastEvents) {
    if (event.type === 'shield_broken') {
      brokenShieldUids.add(event.targetUid);
    }
  }

  let currentFrontIndex = initialFrontIndex;
  const partyUids = new Set(state.party.members.map((m) => m.uid));
  const faintedPartyUids = new Set<string>();
  let manualSwitch: SwitchRecord | null = null;
  const autoSwitches: SwitchRecord[] = [];
  let ignoredReason: string | null = null;
  let fleeBlocked = false;
  let weaknessApplied = 0;
  let weaknessTotal = 0;
  let pactOutcome: PactOutcomeRecord | null = null;
  let healTotal = 0;
  let shrineClaimed = false;
  let floorDescended = false;

  for (let i = 0; i < state.lastEvents.length; i += 1) {
    const event = state.lastEvents[i];
    if (event === undefined) {
      continue;
    }
    if (event.type === 'unit_fainted' && event.side === 'player') {
      faintedPartyUids.add(event.uid);
      continue;
    }
    if (event.type === 'active_switched') {
      const fromMember = state.party.members[event.fromIndex];
      const wasFainted = fromMember !== undefined && faintedPartyUids.has(fromMember.uid);
      if (wasFainted) {
        autoSwitches.push({ fromIndex: event.fromIndex, toIndex: event.toIndex });
      } else {
        manualSwitch = { fromIndex: event.fromIndex, toIndex: event.toIndex };
      }
      currentFrontIndex = event.toIndex;
      continue;
    }
    if (event.type === 'action_ignored') {
      ignoredReason = event.reason;
      continue;
    }
    if (event.type === 'fled' && !event.succeeded) {
      fleeBlocked = true;
      continue;
    }
    if (event.type === 'weakness_applied') {
      if (!partyUids.has(event.targetUid)) {
        weaknessApplied += event.stacks;
        weaknessTotal = event.totalWeakness;
      }
      continue;
    }
    if (event.type === 'pact_resolved') {
      pactOutcome = {
        speciesId: event.speciesId,
        succeeded: event.succeeded,
        chanceBp: event.chanceBp,
        enraged: event.enraged,
      };
      continue;
    }
    if (event.type === 'heal_resolved') {
      if (partyUids.has(event.targetUid)) {
        healTotal += event.amount;
      }
      continue;
    }
    if (event.type === 'shrine_claimed') {
      shrineClaimed = true;
      continue;
    }
    if (event.type === 'floor_descended') {
      floorDescended = true;
      continue;
    }
    if (event.type !== 'attack_resolved') {
      continue;
    }

    const targetPartyIdx = state.party.members.findIndex((m) => m.uid === event.targetUid);
    if (targetPartyIdx !== -1) {
      const member = state.party.members[targetPartyIdx];
      if (member === undefined) {
        continue;
      }
      const isBackRow = targetPartyIdx !== currentFrontIndex;
      const targetMap = isBackRow ? backRowHitByUid : frontHitByUid;
      if (isBackRow) {
        backRowEventIndices.add(i);
      }
      const causedFaint = didHitCauseFaint(state.lastEvents, i, member.uid);
      const existing = targetMap.get(member.uid);
      const mergedRelation: WuXingRelation =
        existing === undefined
          ? event.relation
          : existing.relation === event.relation
            ? existing.relation
            : 'neutral';
      targetMap.set(member.uid, {
        memberIndex: targetPartyIdx,
        member,
        hpDamage: (existing?.hpDamage ?? 0) + event.damage,
        blockedByShield: (existing?.blockedByShield ?? 0) + event.blockedByShield,
        relation: mergedRelation,
        fainted: (existing?.fainted ?? false) || causedFaint,
      });
    } else {
      const actorPartyIdx = state.party.members.findIndex((m) => m.uid === event.actorUid);
      playerHits.push({
        actorIndex: actorPartyIdx,
        targetUid: event.targetUid,
        skillId: event.skillId,
        hpDamage: event.damage,
        blockedByShield: event.blockedByShield,
        relation: event.relation,
        shieldBroken: brokenShieldUids.has(event.targetUid),
      });
    }
  }

  let shieldGained = 0;
  if (ignoredReason === null && prevPartyMembers !== undefined) {
    for (const member of state.party.members) {
      const prevMember = prevPartyMembers.find((m) => m.uid === member.uid);
      if (prevMember === undefined) {
        continue;
      }
      const blocked =
        (frontHitByUid.get(member.uid)?.blockedByShield ?? 0) +
        (backRowHitByUid.get(member.uid)?.blockedByShield ?? 0);
      const gained = member.shield + blocked - prevMember.shield;
      if (gained > 0) {
        shieldGained += gained;
      }
    }
  }

  return {
    backRowEventIndices,
    backRowHitByUid,
    frontHitByUid,
    backRowHits: [...backRowHitByUid.values()],
    frontHits: [...frontHitByUid.values()],
    playerHits,
    manualSwitch,
    autoSwitches,
    ignoredReason,
    fleeBlocked,
    weaknessApplied,
    weaknessTotal,
    pactOutcome,
    healTotal,
    shieldGained,
    castSkillId: ignoredReason === null ? (castSkillId ?? null) : null,
    shrineClaimed,
    floorDescended,
  };
}

function resolveBootSaveBadge(
  notice: BootSaveNotice,
  pactedSpeciesCount: number,
  totalSpeciesCount: number,
): { readonly text: string; readonly color: string } | null {
  switch (notice) {
    case 'resumed':
      return { text: '✦ 已续档', color: TEXT_COLORS.logJade };
    case 'run_degraded':
      return { text: '⚠ 存档已重置', color: TEXT_COLORS.logAmber };
    case 'meta_loaded':
      return {
        text: `✦ 兽谱 ${String(pactedSpeciesCount)}/${String(totalSpeciesCount)}`,
        color: TEXT_COLORS.logJade,
      };
    case 'none':
      return null;
    default: {
      const _exhaustive: never = notice;
      return _exhaustive;
    }
  }
}

function manhattan(a: Point, b: Point): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

function samePoint(a: Point, b: Point): boolean {
  return a.x === b.x && a.y === b.y;
}

function cellIndex(floor: DungeonFloor, pos: Point): number {
  return pos.y * floor.width + pos.x;
}

function isInBounds(floor: DungeonFloor, pos: Point): boolean {
  return pos.x >= 0 && pos.y >= 0 && pos.x < floor.width && pos.y < floor.height;
}

function isTileVisible(floor: DungeonFloor, pos: Point): boolean {
  if (!isInBounds(floor, pos)) {
    return false;
  }
  return floor.visible[cellIndex(floor, pos)] === true;
}

function isTileExplored(floor: DungeonFloor, pos: Point): boolean {
  if (!isInBounds(floor, pos)) {
    return false;
  }
  return floor.explored[cellIndex(floor, pos)] === true;
}

function isInBoundsNonVisible(floor: DungeonFloor, x: number, y: number): boolean {
  if (x < 0 || y < 0 || x >= floor.width || y >= floor.height) {
    return false;
  }
  return floor.visible[y * floor.width + x] !== true;
}

function truncateText(value: string, maxChars: number): string {
  if (value.length <= maxChars) {
    return value;
  }
  return `${value.slice(0, Math.max(1, maxChars - 1))}…`;
}

function formatActionIgnored(state: RunState, reason: string): string {
  switch (reason) {
    case 'not_in_explore_phase':
      if (state.phase === 'victory') {
        return '已踏破夜墟，按 [R] 开启新局';
      }
      if (state.phase === 'gameover') {
        return '探查已陨落，按 [R] 重开';
      }
      if (state.phase === 'reward') {
        return '请先完成择赏';
      }
      if (state.phase === 'battle') {
        const activeMember = state.party.members[state.party.activeIndex];
        const skillHint = hasActiveSlot2Skill(activeMember) ? '[J/K/L] 出招' : '[J/K] 出招';
        if (state.battle?.isBoss === true) {
          return `激战镇守中：${skillHint} · [P] 结契 · [1-3] 换人`;
        }
        return `激战中：${skillHint} · [P] 结契 · [1-3] 换人 · [F] 撤退`;
      }
      return '激战中：[J/K/L] 出招 · [P] 结契 · [1-3] 换人 · [F] 撤退';
    case 'not_in_battle_phase':
      return '当前未处于遭遇战';
    case 'not_on_stairs':
      return '需立于石阶处方可下探';
    case 'boss_locks_stairs':
      return '镇守未除，石阶仍被封印';
    case 'member_already_active':
      return '该异兽已在前锋主战位';
    case 'member_fainted':
      return '该异兽已力竭，无法出战';
    case 'member_index_out_of_bounds':
      return '该编队栏位暂无异兽';
    case 'invalid_phase_for_switch':
      return '当前阶段不可切换前锋';
    case 'no_active_creature':
      return '当前无存活主战异兽';
    case 'skill_index_out_of_bounds':
      return '该招式栏位不可用';
    case 'skill_on_cooldown':
      return '该招式冷却中，请改用其他招式或换人';
    case 'insufficient_charge':
      return '充能不足，先按 [J] 基础招式蓄能';
    case 'insufficient_hp':
      return '气血不足，无法燃血施放此招';
    case 'passive_skill_not_castable':
      return '该招式为被动触发技，无需主动施放';
    case 'target_index_out_of_bounds':
      return '目标敌兽栏位不可用';
    case 'no_living_enemy':
    case 'target_fainted':
      return '目标敌兽已倒下';
    case 'pact_condition_not_met':
      return '结契条件尚未达成，尚不可结契';
    case 'pact_attempts_exhausted':
      return '本场结契次数已耗尽';
    default:
      return `操作未生效（${truncateText(reason, 12)}）`;
  }
}

function fillDiamond(
  gfx: Phaser.GameObjects.Graphics,
  cx: number,
  cy: number,
  radius: number,
): void {
  gfx.beginPath();
  gfx.moveTo(cx, cy - radius);
  gfx.lineTo(cx + radius, cy);
  gfx.lineTo(cx, cy + radius);
  gfx.lineTo(cx - radius, cy);
  gfx.closePath();
  gfx.fillPath();
}

function strokeDiamond(
  gfx: Phaser.GameObjects.Graphics,
  cx: number,
  cy: number,
  radius: number,
): void {
  gfx.beginPath();
  gfx.moveTo(cx, cy - radius);
  gfx.lineTo(cx + radius, cy);
  gfx.lineTo(cx, cy + radius);
  gfx.lineTo(cx - radius, cy);
  gfx.closePath();
  gfx.strokePath();
}

class ExploreScene extends Phaser.Scene {
  private runState: RunState;
  private metaProgress: MetaProgress | null;
  private persistRun: boolean;
  private persistMeta: boolean;
  private attemptRecorded: boolean;
  private bootSaveBadge: { readonly text: string; readonly color: string } | null;
  private eventLog: LogEntry[] = [];
  private chasingTrails = new Map<string, Point[]>();
  private pactedEncounterIds = new Set<string>();
  private lastEncounterInitiatedBy: 'player' | 'enemy' | null = null;
  private bossJustUnlockedStairs = false;
  private selectedEnemyIndex = 0;
  private lastStepCombat: StepCombatAnalysis;

  private mapGraphics: Phaser.GameObjects.Graphics | null = null;
  private overlayGraphics: Phaser.GameObjects.Graphics | null = null;
  private legendGraphics: Phaser.GameObjects.Graphics | null = null;
  private battleGraphics: Phaser.GameObjects.Graphics | null = null;
  private settlementGraphics: Phaser.GameObjects.Graphics | null = null;

  private headerStatusText: Phaser.GameObjects.Text | null = null;
  private headerSaveBadgeText: Phaser.GameObjects.Text | null = null;
  private headerChasingText: Phaser.GameObjects.Text | null = null;
  private headerMetaText: Phaser.GameObjects.Text | null = null;

  private overviewText: Phaser.GameObjects.Text | null = null;

  private beastCountText: Phaser.GameObjects.Text | null = null;
  private beastRowTexts: Phaser.GameObjects.Text[] = [];

  private section3HeaderText: Phaser.GameObjects.Text | null = null;
  private battleDetailText: Phaser.GameObjects.Text | null = null;
  private legendLabelTexts: Phaser.GameObjects.Text[] = [];

  private logRowTexts: Phaser.GameObjects.Text[] = [];

  private stairsHintText: Phaser.GameObjects.Text | null = null;
  private bannerTitleText: Phaser.GameObjects.Text | null = null;
  private bannerDetailText: Phaser.GameObjects.Text | null = null;

  private battleTitleText: Phaser.GameObjects.Text | null = null;
  private battleSubText: Phaser.GameObjects.Text | null = null;
  private battleIntentPillText: Phaser.GameObjects.Text | null = null;
  private battleEnemyCards: EnemyCardWidgets[] = [];
  private battlePactCard: PactCardWidgets | null = null;
  private battleFeedbackPrimaryText: Phaser.GameObjects.Text | null = null;
  private battleFeedbackSecondaryText: Phaser.GameObjects.Text | null = null;
  private battlePartyCards: PartyCardWidgets[] = [];
  private battleActionHintText: Phaser.GameObjects.Text | null = null;

  private settlementWidgets: SettlementWidgets | null = null;

  private footerText: Phaser.GameObjects.Text | null = null;

  constructor() {
    super({ key: 'ExploreScene' });
    const query = parseBootQuery(typeof window !== 'undefined' ? window.location.search : '');
    const metaResult = query.freshMeta ? ({ status: 'empty' } as const) : loadMetaSave();
    const runResult =
      (query.explicitSeed !== null || query.freshMeta) && !query.forceResume
        ? ({ status: 'empty' } as const)
        : loadRunSave();
    const bootPlan = resolveBootPlan(query, metaResult, runResult, {
      defaultSeed: DEFAULT_SEED,
      defaultFloors: DEFAULT_RUN_FLOORS,
    });
    this.persistRun = bootPlan.persistRun;
    this.persistMeta = bootPlan.persistMeta;

    this.metaProgress =
      !query.freshMeta && metaResult.status === 'ok'
        ? {
            codex: metaResult.data.codex,
            unlockedRelicIds: metaResult.data.unlockedRelicIds,
            bestFloor: metaResult.data.bestFloor,
            runsCompleted: metaResult.data.runsCompleted,
            runsAttempted: metaResult.data.runsAttempted,
          }
        : null;

    if (bootPlan.mode === 'resume' && bootPlan.resumedState !== null) {
      this.runState = bootPlan.resumedState;
      this.attemptRecorded = true;
      this.lastStepCombat = createEmptyStepCombatAnalysis();
      this.eventLog.push({
        text: `已从本地存档精确恢复：第 ${String(this.runState.floor)} 层 · 第 ${String(this.runState.stats.stepsTaken)} 步`,
        color: TEXT_COLORS.logJade,
      });
      this.bootSaveBadge = resolveBootSaveBadge(
        bootPlan.notice,
        this.runState.codex.pactedSpeciesCount,
        this.runState.codex.totalSpeciesCount,
      );
    } else {
      this.runState = createRun(bootPlan.seed, {
        starterParty: DEFAULT_STARTER_PARTY,
        maxFloors: bootPlan.maxFloors,
        content: CONTENT_PACK,
        ...(bootPlan.initialCodex !== undefined ? { codex: bootPlan.initialCodex } : {}),
        ...(bootPlan.initialUnlockedRelicIds !== undefined
          ? { unlockedRelicIds: bootPlan.initialUnlockedRelicIds }
          : {}),
      });
      this.attemptRecorded = false;
      this.lastStepCombat = analyzeLastStepCombat(this.runState, this.runState.party.activeIndex);
      this.appendEventsFromState(this.runState, this.lastStepCombat);
      if (bootPlan.notice === 'run_degraded') {
        this.eventLog.push({
          text: '本地局内存档异常，已安全开启新局',
          color: TEXT_COLORS.logAmber,
        });
        if (bootPlan.metaLoaded) {
          this.eventLog.push({
            text: `已载入本地兽谱 ${String(this.runState.codex.pactedSpeciesCount)}/${String(this.runState.codex.totalSpeciesCount)}`,
            color: TEXT_COLORS.logJade,
          });
        }
      } else if (bootPlan.notice === 'meta_loaded') {
        this.eventLog.push({
          text: `已载入本地兽谱 ${String(this.runState.codex.pactedSpeciesCount)}/${String(this.runState.codex.totalSpeciesCount)}`,
          color: TEXT_COLORS.logJade,
        });
      }
      this.bootSaveBadge = resolveBootSaveBadge(
        bootPlan.notice,
        this.runState.codex.pactedSpeciesCount,
        this.runState.codex.totalSpeciesCount,
      );
    }
  }

  public create(): void {
    this.drawStaticChrome();
    this.createHeaderTexts();
    this.createSidePanelWidgets();
    this.createMapLayers();
    this.createBattleLayer();
    this.createSettlementLayer();
    this.createFooterBar();
    this.bindKeyboard();
    this.renderState();
  }

  private drawStaticChrome(): void {
    const chrome = this.add.graphics();

    // Top Header Bar (y = 0..48)
    chrome.fillStyle(COLORS.barFill, 1);
    chrome.fillRect(0, 0, CANVAS_WIDTH, HEADER_HEIGHT);
    chrome.lineStyle(1, COLORS.barBorder, 1);
    chrome.lineBetween(0, HEADER_HEIGHT, CANVAS_WIDTH, HEADER_HEIGHT);

    // Right Side Panel Card (x = 960, y = 58, w = 300, h = 588)
    chrome.fillStyle(COLORS.barFill, 0.96);
    chrome.fillRect(PANEL_X, PANEL_Y, PANEL_W, PANEL_H);
    chrome.lineStyle(1, COLORS.panelBorder, 1);
    chrome.strokeRect(PANEL_X + 0.5, PANEL_Y + 0.5, PANEL_W - 1, PANEL_H - 1);

    // Subtle section dividers inside the right side panel
    chrome.lineStyle(1, COLORS.panelDivider, 1);
    chrome.lineBetween(PANEL_CONTENT_X, SEC1_DIVIDER_Y, PANEL_RIGHT_X, SEC1_DIVIDER_Y);
    chrome.lineBetween(PANEL_CONTENT_X, SEC2_DIVIDER_Y, PANEL_RIGHT_X, SEC2_DIVIDER_Y);
    chrome.lineBetween(PANEL_CONTENT_X, SEC3_DIVIDER_Y, PANEL_RIGHT_X, SEC3_DIVIDER_Y);

    // Small restrained architectural accent ticks beside section titles
    chrome.fillStyle(COLORS.stairsUnlocked, 0.9);
    chrome.fillRect(PANEL_CONTENT_X, PANEL_Y + 13, 3, 12);
    chrome.fillStyle(COLORS.chasingRing, 0.9);
    chrome.fillRect(PANEL_CONTENT_X, SEC1_DIVIDER_Y + 11, 3, 12);
    chrome.fillStyle(COLORS.shrineAmber, 0.9);
    chrome.fillRect(PANEL_CONTENT_X, SEC2_DIVIDER_Y + 11, 3, 12);
    chrome.fillStyle(COLORS.playerGlow, 0.85);
    chrome.fillRect(PANEL_CONTENT_X, SEC3_DIVIDER_Y + 11, 3, 12);

    // Bottom Footer Bar (y = 656..720)
    chrome.fillStyle(COLORS.barFill, 1);
    chrome.fillRect(0, FOOTER_TOP, CANVAS_WIDTH, CANVAS_HEIGHT - FOOTER_TOP);
    chrome.lineStyle(1, COLORS.barBorder, 1);
    chrome.lineBetween(0, FOOTER_TOP, CANVAS_WIDTH, FOOTER_TOP);
  }

  private createHeaderTexts(): void {
    const midY = HEADER_HEIGHT / 2;

    this.add
      .text(20, midY, '夜谱 · Nightcodex', {
        fontFamily: FONT_SERIF,
        fontSize: '22px',
        fontStyle: 'bold',
        color: TEXT_COLORS.title,
      })
      .setOrigin(0, 0.5);

    this.headerStatusText = this.add
      .text(228, midY, '', {
        fontFamily: FONT_MONO,
        fontSize: '14px',
        color: TEXT_COLORS.body,
      })
      .setOrigin(0, 0.5);

    this.headerSaveBadgeText = this.add
      .text(816, midY, '', {
        fontFamily: FONT_MONO,
        fontSize: '12px',
        color: TEXT_COLORS.logJade,
      })
      .setOrigin(1, 0.5)
      .setVisible(false);

    this.headerChasingText = this.add
      .text(964, midY, '', {
        fontFamily: FONT_MONO,
        fontSize: '14px',
        color: TEXT_COLORS.alertCalm,
      })
      .setOrigin(1, 0.5);

    this.headerMetaText = this.add
      .text(CANVAS_WIDTH - 20, midY, '', {
        fontFamily: FONT_MONO,
        fontSize: '13px',
        color: TEXT_COLORS.muted,
      })
      .setOrigin(1, 0.5);
  }

  private createSidePanelWidgets(): void {
    const titleX = PANEL_CONTENT_X + 10;

    // Section 1: 当前探查
    this.add.text(titleX, PANEL_Y + 10, '当前探查', {
      fontFamily: FONT_SERIF,
      fontSize: '14px',
      fontStyle: 'bold',
      color: TEXT_COLORS.section,
    });

    this.overviewText = this.add.text(PANEL_CONTENT_X, PANEL_Y + 34, '', {
      fontFamily: FONT_MONO,
      fontSize: '12px',
      color: TEXT_COLORS.body,
      lineSpacing: 6,
    });

    // Section 2: 视距内异兽
    this.add.text(titleX, SEC1_DIVIDER_Y + 8, '视距内异兽', {
      fontFamily: FONT_SERIF,
      fontSize: '14px',
      fontStyle: 'bold',
      color: TEXT_COLORS.section,
    });

    this.beastCountText = this.add
      .text(PANEL_RIGHT_X, SEC1_DIVIDER_Y + 10, '', {
        fontFamily: FONT_MONO,
        fontSize: '12px',
        color: TEXT_COLORS.muted,
      })
      .setOrigin(1, 0);

    this.beastRowTexts = [];
    for (let i = 0; i < MAX_VISIBLE_BEAST_ROWS; i += 1) {
      const rowText = this.add.text(PANEL_CONTENT_X, SEC1_DIVIDER_Y + 33 + i * 21, '', {
        fontFamily: FONT_MONO,
        fontSize: '12px',
        color: TEXT_COLORS.body,
      });
      this.beastRowTexts.push(rowText);
    }

    // Section 3: 遭遇战况 / 图例说明
    this.section3HeaderText = this.add.text(titleX, SEC2_DIVIDER_Y + 8, '图例说明', {
      fontFamily: FONT_SERIF,
      fontSize: '14px',
      fontStyle: 'bold',
      color: TEXT_COLORS.section,
    });

    this.battleDetailText = this.add
      .text(PANEL_CONTENT_X, SEC2_DIVIDER_Y + 32, '', {
        fontFamily: FONT_MONO,
        fontSize: '12px',
        color: TEXT_COLORS.body,
        lineSpacing: 6,
      })
      .setVisible(false);

    this.legendGraphics = this.add.graphics();
    this.legendLabelTexts = [];
    for (let i = 0; i < LEGEND_ITEMS.length; i += 1) {
      const item = LEGEND_ITEMS[i];
      if (item === undefined) {
        continue;
      }
      const col = i % 2;
      const row = Math.floor(i / 2);
      const labelX = PANEL_CONTENT_X + col * 136 + 24;
      const labelY = SEC2_DIVIDER_Y + 40 + row * 30;
      const label = this.add
        .text(labelX, labelY, item.label, {
          fontFamily: FONT_MONO,
          fontSize: '12px',
          color: TEXT_COLORS.body,
        })
        .setOrigin(0, 0.5);
      this.legendLabelTexts.push(label);
    }

    // Section 4: 夜行记录
    this.add.text(titleX, SEC3_DIVIDER_Y + 8, '夜行记录', {
      fontFamily: FONT_SERIF,
      fontSize: '14px',
      fontStyle: 'bold',
      color: TEXT_COLORS.section,
    });

    this.logRowTexts = [];
    for (let i = 0; i < MAX_LOG_LINES; i += 1) {
      const logLine = this.add.text(PANEL_CONTENT_X, SEC3_DIVIDER_Y + 32 + i * 18, '', {
        fontFamily: FONT_MONO,
        fontSize: '12px',
        color: TEXT_COLORS.logNormal,
      });
      this.logRowTexts.push(logLine);
    }
  }

  private createMapLayers(): void {
    this.mapGraphics = this.add.graphics();
    this.overlayGraphics = this.add.graphics();

    const mapCenterX = MAP_BOX_X + MAP_BOX_W / 2;

    this.stairsHintText = this.add
      .text(mapCenterX, MAP_BOX_Y + MAP_BOX_H - 22, '', {
        fontFamily: FONT_MONO,
        fontSize: '13px',
        color: TEXT_COLORS.logJade,
      })
      .setOrigin(0.5)
      .setVisible(false);

    this.bannerTitleText = this.add
      .text(MAP_BOX_X + 26, MAP_BOX_Y + 22, '', {
        fontFamily: FONT_SERIF,
        fontSize: '15px',
        fontStyle: 'bold',
        color: TEXT_COLORS.title,
      })
      .setOrigin(0, 0)
      .setVisible(false);

    this.bannerDetailText = this.add
      .text(MAP_BOX_X + 26, MAP_BOX_Y + 46, '', {
        fontFamily: FONT_MONO,
        fontSize: '12px',
        color: TEXT_COLORS.logAmber,
      })
      .setOrigin(0, 0)
      .setVisible(false);
  }

  private createBattleLayer(): void {
    this.battleGraphics = this.add.graphics();

    const headerMidY = MAP_BOX_Y + 23;
    this.battleTitleText = this.add
      .text(MAP_BOX_X + 28, headerMidY, '', {
        fontFamily: FONT_SERIF,
        fontSize: '18px',
        fontStyle: 'bold',
        color: TEXT_COLORS.title,
      })
      .setOrigin(0, 0.5)
      .setVisible(false);

    this.battleSubText = this.add
      .text(MAP_BOX_X + 216, headerMidY, '', {
        fontFamily: FONT_MONO,
        fontSize: '12px',
        color: TEXT_COLORS.footer,
      })
      .setOrigin(0, 0.5)
      .setVisible(false);

    this.battleIntentPillText = this.add
      .text(MAP_BOX_X + MAP_BOX_W - 26, headerMidY, '', {
        fontFamily: FONT_MONO,
        fontSize: '12px',
        fontStyle: 'bold',
        color: TEXT_COLORS.body,
      })
      .setOrigin(1, 0.5)
      .setVisible(false);

    this.battleEnemyCards = [];
    for (let i = 0; i < MAX_BATTLE_ENEMIES; i += 1) {
      this.battleEnemyCards.push({
        titleText: this.add
          .text(0, 0, '', {
            fontFamily: FONT_SERIF,
            fontSize: '16px',
            fontStyle: 'bold',
            color: TEXT_COLORS.title,
          })
          .setOrigin(0, 0)
          .setVisible(false),
        badgeText: this.add
          .text(0, 0, '', {
            fontFamily: FONT_MONO,
            fontSize: '12px',
            fontStyle: 'bold',
            color: TEXT_COLORS.bodyBright,
          })
          .setOrigin(1, 0)
          .setVisible(false),
        statsText: this.add
          .text(0, 0, '', {
            fontFamily: FONT_MONO,
            fontSize: '12px',
            color: TEXT_COLORS.logNormal,
          })
          .setOrigin(0, 0)
          .setVisible(false),
        hpText: this.add
          .text(0, 0, '', {
            fontFamily: FONT_MONO,
            fontSize: '12px',
            fontStyle: 'bold',
            color: TEXT_COLORS.title,
          })
          .setOrigin(1, 0)
          .setVisible(false),
        intentTitleText: this.add
          .text(0, 0, '', {
            fontFamily: FONT_MONO,
            fontSize: '13px',
            fontStyle: 'bold',
            color: TEXT_COLORS.bodyBright,
          })
          .setOrigin(0, 0)
          .setVisible(false),
        intentSubText: this.add
          .text(0, 0, '', {
            fontFamily: FONT_MONO,
            fontSize: '11px',
            color: TEXT_COLORS.muted,
          })
          .setOrigin(0, 0)
          .setVisible(false),
      });
    }

    this.battlePactCard = {
      titleText: this.add
        .text(0, 0, '', {
          fontFamily: FONT_SERIF,
          fontSize: '14px',
          fontStyle: 'bold',
          color: TEXT_COLORS.section,
        })
        .setOrigin(0, 0)
        .setVisible(false),
      chanceText: this.add
        .text(0, 0, '', {
          fontFamily: FONT_MONO,
          fontSize: '20px',
          fontStyle: 'bold',
          color: TEXT_COLORS.logJade,
        })
        .setOrigin(1, 0)
        .setVisible(false),
      factorRow1Text: this.add
        .text(0, 0, '', {
          fontFamily: FONT_MONO,
          fontSize: '12px',
          color: TEXT_COLORS.body,
        })
        .setOrigin(0, 0)
        .setVisible(false),
      factorRow2Text: this.add
        .text(0, 0, '', {
          fontFamily: FONT_MONO,
          fontSize: '12px',
          color: TEXT_COLORS.body,
        })
        .setOrigin(0, 0)
        .setVisible(false),
      statusText: this.add
        .text(0, 0, '', {
          fontFamily: FONT_MONO,
          fontSize: '12px',
          fontStyle: 'bold',
          color: TEXT_COLORS.battleAmber,
        })
        .setOrigin(0, 0)
        .setVisible(false),
      actionText: this.add
        .text(0, 0, '', {
          fontFamily: FONT_MONO,
          fontSize: '12px',
          fontStyle: 'bold',
          color: TEXT_COLORS.logJadeBright,
        })
        .setOrigin(0.5, 0.5)
        .setVisible(false),
    };

    this.battleFeedbackPrimaryText = this.add
      .text(MAP_BOX_X + 32, MAP_BOX_Y + 254, '', {
        fontFamily: FONT_MONO,
        fontSize: '13px',
        color: TEXT_COLORS.bodyBright,
      })
      .setOrigin(0, 0.5)
      .setVisible(false);

    this.battleFeedbackSecondaryText = this.add
      .text(MAP_BOX_X + 34, MAP_BOX_Y + 296, '', {
        fontFamily: FONT_MONO,
        fontSize: '12px',
        color: TEXT_COLORS.footer,
      })
      .setOrigin(0, 0.5)
      .setVisible(false);

    this.battlePartyCards = [];
    for (let i = 0; i < MAX_PARTY_SLOTS; i += 1) {
      this.battlePartyCards.push({
        roleText: this.add
          .text(0, 0, '', {
            fontFamily: FONT_MONO,
            fontSize: '12px',
            fontStyle: 'bold',
            color: TEXT_COLORS.body,
          })
          .setOrigin(0, 0.5)
          .setVisible(false),
        hitPillText: this.add
          .text(0, 0, '', {
            fontFamily: FONT_MONO,
            fontSize: '11px',
            fontStyle: 'bold',
            color: TEXT_COLORS.battleAmber,
          })
          .setOrigin(1, 0.5)
          .setVisible(false),
        nameText: this.add
          .text(0, 0, '', {
            fontFamily: FONT_SERIF,
            fontSize: '15px',
            fontStyle: 'bold',
            color: TEXT_COLORS.title,
          })
          .setOrigin(0, 0)
          .setVisible(false),
        elementText: this.add
          .text(0, 0, '', {
            fontFamily: FONT_MONO,
            fontSize: '12px',
            fontStyle: 'bold',
            color: TEXT_COLORS.body,
          })
          .setOrigin(1, 0)
          .setVisible(false),
        matchupText: this.add
          .text(0, 0, '', {
            fontFamily: FONT_MONO,
            fontSize: '12px',
            color: TEXT_COLORS.muted,
          })
          .setOrigin(0, 0)
          .setVisible(false),
        statusHitText: this.add
          .text(0, 0, '', {
            fontFamily: FONT_MONO,
            fontSize: '11px',
            fontStyle: 'bold',
            color: TEXT_COLORS.battleAmber,
          })
          .setOrigin(1, 0)
          .setVisible(false),
        statsText: this.add
          .text(0, 0, '', {
            fontFamily: FONT_MONO,
            fontSize: '12px',
            color: TEXT_COLORS.body,
          })
          .setOrigin(0, 0)
          .setVisible(false),
        actionText: this.add
          .text(0, 0, '', {
            fontFamily: FONT_MONO,
            fontSize: '12px',
            color: TEXT_COLORS.body,
          })
          .setOrigin(0.5, 0.5)
          .setVisible(false),
      });
    }

    this.battleActionHintText = this.add
      .text(MAP_BOX_X + MAP_BOX_W / 2, MAP_BOX_Y + MAP_BOX_H - 41, '', {
        fontFamily: FONT_MONO,
        fontSize: '12px',
        color: TEXT_COLORS.logNormal,
      })
      .setOrigin(0.5, 0.5)
      .setVisible(false);
  }

  private createSettlementLayer(): void {
    this.settlementGraphics = this.add.graphics();

    const cx = MAP_BOX_X + MAP_BOX_W / 2;
    const panelY = MAP_BOX_Y + 86;

    this.settlementWidgets = {
      titleText: this.add
        .text(cx, panelY + 38, '', {
          fontFamily: FONT_SERIF,
          fontSize: '26px',
          fontStyle: 'bold',
          color: TEXT_COLORS.title,
        })
        .setOrigin(0.5, 0.5)
        .setVisible(false),
      subtitleText: this.add
        .text(cx, panelY + 76, '', {
          fontFamily: FONT_MONO,
          fontSize: '13px',
          color: TEXT_COLORS.body,
        })
        .setOrigin(0.5, 0.5)
        .setVisible(false),
      statsLeftText: this.add
        .text(cx - 296, panelY + 118, '', {
          fontFamily: FONT_MONO,
          fontSize: '13px',
          color: TEXT_COLORS.bodyBright,
          lineSpacing: 11,
        })
        .setOrigin(0, 0)
        .setVisible(false),
      statsRightText: this.add
        .text(cx + 16, panelY + 118, '', {
          fontFamily: FONT_MONO,
          fontSize: '13px',
          color: TEXT_COLORS.bodyBright,
          lineSpacing: 11,
        })
        .setOrigin(0, 0)
        .setVisible(false),
      codexTitleText: this.add
        .text(cx - 296, panelY + 250, '', {
          fontFamily: FONT_SERIF,
          fontSize: '15px',
          fontStyle: 'bold',
          color: TEXT_COLORS.logJade,
        })
        .setOrigin(0, 0)
        .setVisible(false),
      codexBodyText: this.add
        .text(cx - 296, panelY + 276, '', {
          fontFamily: FONT_MONO,
          fontSize: '12px',
          color: TEXT_COLORS.body,
          lineSpacing: 8,
        })
        .setOrigin(0, 0)
        .setVisible(false),
      ctaText: this.add
        .text(cx, panelY + 372, '', {
          fontFamily: FONT_MONO,
          fontSize: '14px',
          fontStyle: 'bold',
          color: TEXT_COLORS.logJadeBright,
        })
        .setOrigin(0.5, 0.5)
        .setVisible(false),
    };
  }

  private createFooterBar(): void {
    const midY = FOOTER_TOP + (CANVAS_HEIGHT - FOOTER_TOP) / 2;
    this.footerText = this.add
      .text(CANVAS_WIDTH / 2, midY, '', {
        fontFamily: FONT_MONO,
        fontSize: '13px',
        color: TEXT_COLORS.footer,
      })
      .setOrigin(0.5);
  }

  private resolveSelectedEnemyIndex(battle: BattleState): number {
    const selected = battle.enemies[this.selectedEnemyIndex];
    if (selected !== undefined && selected.hp > 0) {
      return this.selectedEnemyIndex;
    }
    const firstLiving = battle.enemies.findIndex((enemy) => enemy.hp > 0);
    return firstLiving >= 0 ? firstLiving : 0;
  }

  private cycleSelectedEnemyTarget(): void {
    const battle = this.runState.battle;
    if (this.runState.phase !== 'battle' || battle === null) {
      return;
    }
    const livingIndices: number[] = [];
    for (let i = 0; i < battle.enemies.length; i += 1) {
      if ((battle.enemies[i]?.hp ?? 0) > 0) {
        livingIndices.push(i);
      }
    }
    if (livingIndices.length <= 1) {
      return;
    }
    const currentIdx = this.resolveSelectedEnemyIndex(battle);
    const pos = livingIndices.indexOf(currentIdx);
    const nextIdx = livingIndices[(pos + 1) % livingIndices.length] ?? livingIndices[0] ?? 0;
    this.selectedEnemyIndex = nextIdx;
    this.renderState();
  }

  private bindKeyboard(): void {
    this.input.keyboard?.on('keydown', (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) {
        return;
      }

      if (PREVENT_DEFAULT_CODES.has(event.code)) {
        event.preventDefault();
      }

      if (
        !event.repeat &&
        this.runState.phase === 'battle' &&
        (event.code === 'Tab' || event.code === 'KeyQ')
      ) {
        this.cycleSelectedEnemyTarget();
        return;
      }

      const input = this.mapKeyToInput(event.code, event.repeat);
      if (input !== null) {
        this.dispatch(input);
      }
    });
  }

  private mapKeyToInput(code: string, isRepeat: boolean): Input | null {
    const inBattle = this.runState.phase === 'battle' && this.runState.battle !== null;

    if (inBattle && this.runState.battle !== null) {
      if (isRepeat) {
        return null;
      }
      const targetIndex = this.resolveSelectedEnemyIndex(this.runState.battle);
      if (code === 'Space' || code === 'Enter' || code === 'KeyJ') {
        return { type: 'use_skill', skillIndex: 0, targetIndex };
      }
      if (code === 'KeyK') {
        return { type: 'use_skill', skillIndex: 1, targetIndex };
      }
      if (code === 'KeyL') {
        return { type: 'use_skill', skillIndex: 2, targetIndex };
      }
      if (code === 'KeyP') {
        return { type: 'attempt_pact', targetIndex };
      }
      if (code === 'Digit1') {
        return { type: 'switch_active', memberIndex: 0 };
      }
      if (code === 'Digit2') {
        return { type: 'switch_active', memberIndex: 1 };
      }
      if (code === 'Digit3') {
        return { type: 'switch_active', memberIndex: 2 };
      }
      if (code === 'KeyF') {
        return { type: 'flee' };
      }
      if (code === 'KeyR') {
        return { type: 'restart' };
      }
      const dir = KEY_TO_DIR[code];
      if (dir !== undefined) {
        return { type: 'move', dir };
      }
      return null;
    }

    const dir = KEY_TO_DIR[code];
    if (dir !== undefined) {
      return { type: 'move', dir };
    }
    if (code === 'Space') {
      return { type: 'wait' };
    }
    if (isRepeat) {
      return null;
    }
    if (code === 'KeyE' || code === 'Enter') {
      return { type: 'interact' };
    }
    if (code === 'Digit1') {
      return { type: 'switch_active', memberIndex: 0 };
    }
    if (code === 'Digit2') {
      return { type: 'switch_active', memberIndex: 1 };
    }
    if (code === 'Digit3') {
      return { type: 'switch_active', memberIndex: 2 };
    }
    if (code === 'KeyF') {
      return { type: 'flee' };
    }
    if (code === 'KeyR') {
      return { type: 'restart' };
    }
    return null;
  }

  private dispatch(input: Input): void {
    const prevState = this.runState;
    const prevFrontIndex = prevState.party.activeIndex;
    const prevBattleEncounterId = prevState.battle?.encounterId ?? null;
    const prevStairsUnlocked = prevState.dungeon.stairsUnlocked;
    const prevFloor = prevState.floor;
    const nextState = step(prevState, input, CONTENT_PACK);
    this.runState = nextState;
    if (input.type === 'restart') {
      this.eventLog = [];
    }
    const initialFront =
      input.type === 'restart' ? nextState.party.activeIndex : prevFrontIndex;
    const isBattleSkillUse = prevState.phase === 'battle' && input.type === 'use_skill';
    const castSkillId = isBattleSkillUse
      ? (prevState.party.members[prevFrontIndex]?.skillIds[input.skillIndex] ?? null)
      : null;
    this.lastStepCombat = analyzeLastStepCombat(
      nextState,
      initialFront,
      isBattleSkillUse ? prevState.party.members : undefined,
      castSkillId,
    );
    this.bossJustUnlockedStairs =
      input.type !== 'restart' &&
      nextState.floor === prevFloor &&
      nextState.dungeon.isBossFloor &&
      !prevStairsUnlocked &&
      nextState.dungeon.stairsUnlocked;
    if (
      prevBattleEncounterId !== null &&
      this.lastStepCombat.pactOutcome?.succeeded === true &&
      nextState.phase === 'explore'
    ) {
      this.pactedEncounterIds.add(prevBattleEncounterId);
    }
    if (nextState.phase === 'battle' && nextState.battle !== null) {
      this.selectedEnemyIndex = this.resolveSelectedEnemyIndex(nextState.battle);
    } else {
      this.selectedEnemyIndex = 0;
    }
    this.updatePresentationState(input, nextState);
    this.appendEventsFromState(nextState, this.lastStepCombat);
    this.bootSaveBadge = null;
    this.persistAfterDispatch(input, prevState, nextState);
    this.renderState();
  }

  private persistAfterDispatch(input: Input, prevState: RunState, nextState: RunState): void {
    if (!this.persistRun && !this.persistMeta) {
      return;
    }

    if (input.type === 'restart') {
      if (this.persistRun) {
        clearRunSave();
      }
      if (this.persistMeta) {
        const mergedPrev = mergeMetaFromRun(this.metaProgress, prevState, {
          incrementAttempted: false,
          incrementCompleted: false,
        });
        this.metaProgress = mergeMetaFromRun(mergedPrev, nextState, {
          incrementAttempted: false,
          incrementCompleted: false,
        });
        saveMetaProgress(this.metaProgress);
      }
      this.attemptRecorded = false;
      return;
    }

    if (nextState.phase === 'victory' || nextState.phase === 'gameover') {
      if (this.persistRun) {
        clearRunSave();
      }
      const enteredVictory = prevState.phase !== 'victory' && nextState.phase === 'victory';
      const enteredGameover = prevState.phase !== 'gameover' && nextState.phase === 'gameover';
      if (this.persistMeta && (enteredVictory || enteredGameover)) {
        this.metaProgress = mergeMetaFromRun(this.metaProgress, nextState, {
          incrementCompleted: enteredVictory,
          incrementAttempted: !this.attemptRecorded,
        });
        this.attemptRecorded = true;
        saveMetaProgress(this.metaProgress);
      }
      return;
    }

    if (this.persistRun) {
      saveRunState(nextState);
    }
    if (!this.persistMeta) {
      return;
    }
    const firstStep = !this.attemptRecorded && nextState.tick > 0;
    const reachedFloor = Math.max(nextState.stats.maxFloorReached, nextState.floor);
    if (
      firstStep ||
      hasCodexChanged(prevState.codex, nextState.codex) ||
      hasNewRelics(this.metaProgress, nextState) ||
      reachedFloor > (this.metaProgress?.bestFloor ?? 0)
    ) {
      this.metaProgress = mergeMetaFromRun(this.metaProgress, nextState, {
        incrementAttempted: firstStep,
      });
      if (firstStep) {
        this.attemptRecorded = true;
      }
      saveMetaProgress(this.metaProgress);
    }
  }

  private updatePresentationState(input: Input, nextState: RunState): void {
    const descended = nextState.lastEvents.some((event) => event.type === 'floor_descended');
    if (input.type === 'restart' || descended) {
      this.chasingTrails.clear();
      this.pactedEncounterIds.clear();
      this.lastEncounterInitiatedBy = null;
    }

    for (const event of nextState.lastEvents) {
      if (event.type === 'encounter_moved') {
        if (event.aiState === 'chasing') {
          const existing = this.chasingTrails.get(event.encounterId) ?? [];
          const trail = [...existing];
          const lastPoint = trail[trail.length - 1];
          if (lastPoint === undefined || !samePoint(lastPoint, event.from)) {
            trail.push(event.from);
          }
          trail.push(event.to);
          const trimmed =
            trail.length > MAX_TRAIL_POINTS
              ? trail.slice(trail.length - MAX_TRAIL_POINTS)
              : trail;
          this.chasingTrails.set(event.encounterId, trimmed);
        } else {
          this.chasingTrails.delete(event.encounterId);
        }
      } else if (event.type === 'encounter_triggered') {
        this.lastEncounterInitiatedBy = event.initiatedBy;
      }
    }

    if (nextState.phase !== 'battle') {
      this.lastEncounterInitiatedBy = null;
    }

    // Prune trails belonging to resolved, idle, or absent encounters.
    const activeIds = new Set<string>();
    for (const encounter of nextState.dungeon.encounters) {
      if (!encounter.resolved && encounter.aiState === 'chasing') {
        activeIds.add(encounter.id);
      }
    }
    for (const trailId of this.chasingTrails.keys()) {
      if (!activeIds.has(trailId)) {
        this.chasingTrails.delete(trailId);
      }
    }
  }

  private appendEventsFromState(state: RunState, combat: StepCombatAnalysis): void {
    const hasEncounterTriggered = state.lastEvents.some(
      (event) => event.type === 'encounter_triggered',
    );
    const hasFled = state.lastEvents.some((event) => event.type === 'fled');

    if (
      combat.playerHits.length === 0 &&
      combat.manualSwitch === null &&
      combat.pactOutcome === null &&
      combat.ignoredReason === null &&
      !combat.fleeBlocked
    ) {
      const prefix = state.tick > 0 ? `#${String(state.tick)} ` : '';
      if (combat.shieldGained > 0) {
        const skillLabel =
          combat.castSkillId !== null ? truncateText(getSkillName(combat.castSkillId), 6) : '稳固阵势';
        this.eventLog.push({
          text: `${prefix}${skillLabel} 护盾 +${String(combat.shieldGained)}`,
          color: TEXT_COLORS.logJade,
        });
      } else if (combat.healTotal === 0 && combat.weaknessApplied === 0 && combat.castSkillId !== null) {
        const castDef = SKILL_DEF_BY_ID.get(combat.castSkillId);
        if (castDef?.effect === 'heal') {
          this.eventLog.push({
            text: `${prefix}${truncateText(castDef.name, 6)}（全员气血已满）`,
            color: TEXT_COLORS.logJade,
          });
        } else if (castDef?.effect === 'apply_weakness') {
          this.eventLog.push({
            text: `${prefix}${truncateText(castDef.name, 6)}（敌虚弱已满层）`,
            color: TEXT_COLORS.logAmber,
          });
        }
      }
    }

    for (let i = 0; i < state.lastEvents.length; i += 1) {
      const event = state.lastEvents[i];
      if (event === undefined) {
        continue;
      }
      const isBackRowHit = combat.backRowEventIndices.has(i);
      const formatted = this.formatEvent(
        state,
        event,
        hasEncounterTriggered,
        hasFled,
        isBackRowHit,
      );
      if (formatted !== null) {
        this.eventLog.push(formatted);
      }
    }

    if (this.eventLog.length > MAX_LOG_LINES) {
      this.eventLog = this.eventLog.slice(this.eventLog.length - MAX_LOG_LINES);
    }
  }

  private formatEvent(
    state: RunState,
    event: SimEvent,
    hasEncounterTriggered: boolean,
    hasFled: boolean,
    isBackRowHit: boolean,
  ): LogEntry | null {
    const prefix = state.tick > 0 ? `#${String(state.tick)} ` : '';

    switch (event.type) {
      case 'run_started':
        return {
          text: `踏入夜墟 · 种子 ${String(event.seed)}`,
          color: TEXT_COLORS.logJade,
        };

      case 'run_restarted':
        return {
          text: `重塑夜局 · 种子 ${String(event.seed)}`,
          color: TEXT_COLORS.logJade,
        };

      case 'moved':
        return {
          text: `${prefix}向${DIR_LABELS[event.dir]}行至 (${String(event.to.x)},${String(event.to.y)})`,
          color: TEXT_COLORS.logNormal,
        };

      case 'move_blocked':
        return {
          text: `${prefix}${DIR_LABELS[event.dir]}侧石壁阻路`,
          color: TEXT_COLORS.muted,
        };

      case 'waited':
        return {
          text: `${prefix}原地敛息等待一回合`,
          color: TEXT_COLORS.logNormal,
        };

      case 'encounter_moved': {
        const toVisible = isTileVisible(state.dungeon, event.to);
        const fromVisible = isTileVisible(state.dungeon, event.from);
        if (!toVisible && !fromVisible) {
          return null;
        }
        const node = state.dungeon.encounters.find((e) => e.id === event.encounterId);
        const label = truncateText(
          node !== undefined ? getSpeciesName(node.speciesId) : event.encounterId,
          11,
        );

        if (!toVisible) {
          return {
            text: `${prefix}${label} 隐入迷雾`,
            color: event.aiState === 'chasing' ? TEXT_COLORS.logAlert : TEXT_COLORS.logViolet,
          };
        }

        const dist = manhattan(event.to, state.dungeon.playerPos);
        if (event.aiState === 'chasing') {
          return {
            text: `${prefix}${label} 追→(${String(event.to.x)},${String(event.to.y)}) 距${String(dist)}`,
            color: TEXT_COLORS.logAlert,
          };
        }

        return {
          text: `${prefix}${label} 游荡至 (${String(event.to.x)},${String(event.to.y)})`,
          color: TEXT_COLORS.logViolet,
        };
      }

      case 'encounter_triggered': {
        const verb = event.initiatedBy === 'enemy' ? '遭追袭' : '迎面遭遇';
        return {
          text: `${prefix}${verb} ${truncateText(getSpeciesName(event.speciesId), 13)}`,
          color: TEXT_COLORS.logDanger,
        };
      }

      case 'shrine_claimed':
        return {
          text: `${prefix}启封遗物祭坛 (${String(event.pos.x)},${String(event.pos.y)})`,
          color: TEXT_COLORS.logAmber,
        };

      case 'floor_descended':
        return {
          text: `${prefix}沿石阶下探第 ${String(event.floor)} 层${event.isBossFloor ? '[镇守]' : ''}`,
          color: TEXT_COLORS.logJade,
        };

      case 'boss_appeared':
        return {
          text: `${prefix}镇守异兽现身：${truncateText(getSpeciesName(event.speciesId), 11)}`,
          color: TEXT_COLORS.logDanger,
        };

      case 'fled':
        if (event.succeeded) {
          return {
            text: `${prefix}撤退脱战（敌意 +${String(event.hostilityDelta)}）`,
            color: TEXT_COLORS.logAmber,
          };
        }
        return {
          text: `${prefix}撤退受阻：镇守不可回避`,
          color: TEXT_COLORS.logDanger,
        };

      case 'phase_changed':
        if (
          (event.to === 'battle' && hasEncounterTriggered) ||
          (event.from === 'battle' && event.to === 'explore' && hasFled)
        ) {
          return null;
        }
        if (event.from === 'battle' && event.to === 'explore') {
          return {
            text: `${prefix}胜出！战局告捷返回探索`,
            color: TEXT_COLORS.logJade,
          };
        }
        return {
          text: `${prefix}局势转入：${PHASE_LABELS[event.to]}`,
          color:
            event.to === 'victory'
              ? TEXT_COLORS.logJade
              : event.to === 'gameover'
                ? TEXT_COLORS.logDanger
                : TEXT_COLORS.logAmber,
        };

      case 'interacted':
        return {
          text: `${prefix}查探足下遗迹，暂无机关`,
          color: TEXT_COLORS.muted,
        };

      case 'action_ignored':
        return {
          text: `${prefix}${formatActionIgnored(state, event.reason)}`,
          color: TEXT_COLORS.muted,
        };

      case 'attack_resolved': {
        const dmgText = formatHitAmount(event.damage, event.blockedByShield);
        const targetPartyIdx = state.party.members.findIndex((m) => m.uid === event.targetUid);

        if (targetPartyIdx !== -1) {
          const enemyRel = formatEnemyHitRelationShort(event.relation);
          const enemyRelTag = enemyRel.length > 0 ? `(${enemyRel})` : '';
          if (isBackRowHit) {
            return {
              text: `${prefix}[后援受击] #${String(targetPartyIdx + 1)} ${dmgText}${enemyRelTag}`,
              color: TEXT_COLORS.battleAmber,
            };
          }
          return {
            text: `${prefix}敌击前锋 #${String(targetPartyIdx + 1)} ${dmgText}${enemyRelTag}`,
            color: TEXT_COLORS.logAlert,
          };
        }

        const relShort = formatRelationShort(event.relation);
        const relTag = relShort.length > 0 ? `(${relShort})` : '';
        const verb = truncateText(getSkillName(event.skillId), 6);
        const color =
          event.relation === 'advantage'
            ? TEXT_COLORS.logJade
            : event.relation === 'disadvantage'
              ? TEXT_COLORS.logAlert
              : TEXT_COLORS.logNormal;
        return {
          text: `${prefix}${verb} ${dmgText}${relTag}`,
          color,
        };
      }

      case 'heal_resolved': {
        const isPartyHeal = state.party.members.some((m) => m.uid === event.targetUid);
        return {
          text: isPartyHeal
            ? `${prefix}我方回复 ${String(event.amount)} 气血`
            : `${prefix}敌兽回复 ${String(event.amount)} 气血`,
          color: isPartyHeal ? TEXT_COLORS.logJade : TEXT_COLORS.logAmber,
        };
      }

      case 'attack_missed':
        return {
          text: `${prefix}出招落空`,
          color: TEXT_COLORS.muted,
        };

      case 'shield_broken':
        return {
          text: `${prefix}护盾碎裂`,
          color: TEXT_COLORS.logAmber,
        };

      case 'weakness_applied': {
        const isPartyTarget = state.party.members.some((m) => m.uid === event.targetUid);
        return {
          text: isPartyTarget
            ? `${prefix}我方受削弱至 ${String(event.totalWeakness)} 层`
            : `${prefix}敌破绽叠加至 ${String(event.totalWeakness)} 层`,
          color: isPartyTarget ? TEXT_COLORS.logAlert : TEXT_COLORS.logAmber,
        };
      }

      case 'status_applied':
        return {
          text: `${prefix}施加状态 ${truncateText(event.statusId, 10)}`,
          color: TEXT_COLORS.logViolet,
        };

      case 'active_switched':
        return {
          text: `${prefix}换入前锋 #${String(event.toIndex + 1)}`,
          color: TEXT_COLORS.logJade,
        };

      case 'pact_attempted':
        return {
          text: `${prefix}尝试结契 ${truncateText(getSpeciesName(event.speciesId), 10)}（${formatBpPct(event.chanceBp)}）`,
          color: TEXT_COLORS.logAmber,
        };

      case 'pact_resolved':
        return {
          text: `${prefix}结契 ${truncateText(getSpeciesName(event.speciesId), 10)} ${event.succeeded ? '成功入谱!' : event.enraged ? '未果(敌激怒!)' : '未果'}`,
          color: event.succeeded ? TEXT_COLORS.logJade : TEXT_COLORS.battleEnrage,
        };

      case 'unit_fainted':
        return {
          text: `${prefix}${event.side === 'player' ? '我方异兽力竭' : '野生异兽倒下'}`,
          color: event.side === 'player' ? TEXT_COLORS.logDanger : TEXT_COLORS.logJade,
        };

      case 'reward_chosen':
        return {
          text: `${prefix}择取战利 #${String(event.optionIndex + 1)}`,
          color: TEXT_COLORS.logAmber,
        };

      default: {
        const _exhaustive: never = event;
        return _exhaustive;
      }
    }
  }

  private renderState(): void {
    const hash = stateHash(this.runState);
    this.renderHeader(hash);
    this.renderDungeonMap();
    this.renderSidePanel();
    this.renderOverlays();
    this.renderBattleInterface();
    this.renderSettlementOverlay();
    this.renderFooterBar();
  }

  private renderHeader(hash: string): void {
    const { dungeon } = this.runState;
    const bossTag = dungeon.isBossFloor ? '[镇守]' : '';
    const phaseLabel = PHASE_LABELS[this.runState.phase];

    if (this.headerStatusText !== null) {
      const statusColor =
        this.runState.phase === 'battle'
          ? TEXT_COLORS.logAmber
          : this.runState.phase === 'victory'
            ? TEXT_COLORS.logJade
            : TEXT_COLORS.body;
      this.headerStatusText.setColor(statusColor);
      fitTextToWidth(
        this.headerStatusText,
        `第 ${String(this.runState.floor)}/${String(this.runState.maxFloors)} 层${bossTag}  ·  ${phaseLabel}  ·  敌意 ${String(this.runState.floorHostility)}  ·  步数 ${String(this.runState.stats.stepsTaken)}`,
        445,
      );
    }

    if (this.headerSaveBadgeText !== null) {
      if (this.bootSaveBadge !== null) {
        this.headerSaveBadgeText.setColor(this.bootSaveBadge.color);
        fitTextToWidth(this.headerSaveBadgeText, this.bootSaveBadge.text, 135);
        this.headerSaveBadgeText.setVisible(true);
      } else {
        this.headerSaveBadgeText.setVisible(false);
      }
    }

    const chasingCount = dungeon.encounters.filter(
      (e) => !e.resolved && e.aiState === 'chasing',
    ).length;

    if (this.headerChasingText !== null) {
      if (chasingCount > 0) {
        this.headerChasingText.setText(`▲ 追击兽: ${String(chasingCount)} 只`);
        this.headerChasingText.setColor(TEXT_COLORS.alertActive);
        this.headerChasingText.setFontStyle('bold');
      } else {
        this.headerChasingText.setText('追击兽: 0 只');
        this.headerChasingText.setColor(TEXT_COLORS.alertCalm);
        this.headerChasingText.setFontStyle('normal');
      }
    }

    if (this.headerMetaText !== null) {
      this.headerMetaText.setText(
        `seed ${String(this.runState.seed)}  ·  #${hash.slice(0, 12)}`,
      );
    }
  }

  private renderDungeonMap(): void {
    const gfx = this.mapGraphics;
    if (gfx === null) {
      return;
    }
    gfx.clear();

    const { dungeon } = this.runState;
    if (dungeon.width <= 0 || dungeon.height <= 0) {
      return;
    }
    const tileSize = Math.max(
      4,
      Math.floor(Math.min(MAP_BOX_W / dungeon.width, MAP_BOX_H / dungeon.height)),
    );
    const mapPixelW = tileSize * dungeon.width;
    const mapPixelH = tileSize * dungeon.height;
    const originX = MAP_BOX_X + Math.floor((MAP_BOX_W - mapPixelW) / 2);
    const originY = MAP_BOX_Y + Math.floor((MAP_BOX_H - mapPixelH) / 2);

    // Unexplored darkness backdrop + crisp frame border
    gfx.fillStyle(COLORS.unexplored, 1);
    gfx.fillRect(originX, originY, mapPixelW, mapPixelH);
    gfx.lineStyle(1, COLORS.mapFrame, 1);
    gfx.strokeRect(originX - 0.5, originY - 0.5, mapPixelW + 1, mapPixelH + 1);

    // Subtle corner architectural marks
    const cornerLen = 10;
    gfx.lineStyle(1.5, COLORS.mapCorner, 0.9);
    gfx.lineBetween(originX - 1, originY - 1, originX + cornerLen, originY - 1);
    gfx.lineBetween(originX - 1, originY - 1, originX - 1, originY + cornerLen);
    gfx.lineBetween(
      originX + mapPixelW + 1,
      originY - 1,
      originX + mapPixelW - cornerLen,
      originY - 1,
    );
    gfx.lineBetween(
      originX + mapPixelW + 1,
      originY - 1,
      originX + mapPixelW + 1,
      originY + cornerLen,
    );
    gfx.lineBetween(
      originX - 1,
      originY + mapPixelH + 1,
      originX + cornerLen,
      originY + mapPixelH + 1,
    );
    gfx.lineBetween(
      originX - 1,
      originY + mapPixelH + 1,
      originX - 1,
      originY + mapPixelH - cornerLen,
    );
    gfx.lineBetween(
      originX + mapPixelW + 1,
      originY + mapPixelH + 1,
      originX + mapPixelW - cornerLen,
      originY + mapPixelH + 1,
    );
    gfx.lineBetween(
      originX + mapPixelW + 1,
      originY + mapPixelH + 1,
      originX + mapPixelW + 1,
      originY + mapPixelH - cornerLen,
    );

    // Pass 1: Terrain tiles (unexplored skipped since backdrop is already #06080d)
    for (let gy = 0; gy < dungeon.height; gy += 1) {
      const rowOffset = gy * dungeon.width;
      const py = originY + gy * tileSize;
      for (let gx = 0; gx < dungeon.width; gx += 1) {
        const idx = rowOffset + gx;
        const vis = dungeon.visible[idx] === true;
        const exp = dungeon.explored[idx] === true;
        if (!vis && !exp) {
          continue;
        }
        const tile: TileKind = dungeon.tiles[idx] ?? 'wall';
        const px = originX + gx * tileSize;

        if (vis) {
          this.drawVisibleTile(gfx, tile, px, py, tileSize, dungeon.stairsUnlocked);
        } else {
          this.drawFogTile(gfx, tile, px, py, tileSize, dungeon.stairsUnlocked);
        }
      }
    }

    // Pass 1b: Subtle pale-moon outer visibility edge tint along the exact FOV perimeter
    this.drawFovBoundaryEdges(gfx, dungeon, originX, originY, tileSize);

    // Pass 2: Relic shrines (visible bright, explored-in-fog dimmed static landmark)
    for (const shrine of dungeon.shrines) {
      const vis = isTileVisible(dungeon, shrine.pos);
      const exp = isTileExplored(dungeon, shrine.pos);
      if (!vis && !exp) {
        continue;
      }
      const cx = originX + shrine.pos.x * tileSize + tileSize / 2;
      const cy = originY + shrine.pos.y * tileSize + tileSize / 2;

      if (shrine.claimed) {
        if (vis) {
          gfx.fillStyle(COLORS.shrineClaimed, 0.9);
          fillDiamond(gfx, cx, cy, tileSize * 0.2);
        }
        continue;
      }

      if (vis) {
        gfx.fillStyle(COLORS.shrineAmber, 0.2);
        gfx.fillCircle(cx, cy, tileSize * 0.48);
        gfx.fillStyle(COLORS.shrineAmber, 1);
        fillDiamond(gfx, cx, cy, tileSize * 0.34);
        gfx.fillStyle(COLORS.shrineCore, 0.95);
        gfx.fillCircle(cx, cy, Math.max(2, tileSize * 0.11));
      } else {
        gfx.fillStyle(COLORS.fogShrine, 1);
        fillDiamond(gfx, cx, cy, tileSize * 0.3);
        gfx.lineStyle(1, COLORS.fogShrineStroke, 0.75);
        strokeDiamond(gfx, cx, cy, tileSize * 0.3);
      }
    }

    // Pass 2b: Chasing beast movement trails (strictly clipped to currently visible tiles)
    this.drawChasingTrails(gfx, dungeon, originX, originY, tileSize);

    // Pass 2c: Resolved encounter remnants (subtle ash cross for defeated, jade seal ring for pacted)
    for (const encounter of dungeon.encounters) {
      if (!encounter.resolved) {
        continue;
      }
      const vis = isTileVisible(dungeon, encounter.pos);
      const exp = isTileExplored(dungeon, encounter.pos);
      if (!vis && !exp) {
        continue;
      }
      const cx = originX + encounter.pos.x * tileSize + tileSize / 2;
      const cy = originY + encounter.pos.y * tileSize + tileSize / 2;
      const alpha = vis ? 0.78 : 0.42;
      if (this.pactedEncounterIds.has(encounter.id)) {
        gfx.lineStyle(1.3, COLORS.resolvedPactSeal, alpha);
        gfx.strokeCircle(cx, cy, tileSize * 0.24);
        gfx.fillStyle(COLORS.stairsUnlocked, alpha * 0.85);
        gfx.fillCircle(cx, cy, Math.max(1.5, tileSize * 0.08));
      } else {
        const r = Math.max(2.5, tileSize * 0.19);
        gfx.lineStyle(1.3, COLORS.resolvedAsh, alpha);
        gfx.lineBetween(cx - r, cy - r, cx + r, cy + r);
        gfx.lineBetween(cx + r, cy - r, cx - r, cy + r);
      }
    }

    // Pass 3: Wild beasts (STRICTLY hidden in unexplored and fog; only drawn when visible!)
    for (const encounter of dungeon.encounters) {
      if (encounter.resolved || !isTileVisible(dungeon, encounter.pos)) {
        continue;
      }
      const cx = originX + encounter.pos.x * tileSize + tileSize / 2;
      const cy = originY + encounter.pos.y * tileSize + tileSize / 2;
      this.drawEncounterMarker(gfx, encounter, cx, cy, tileSize);
    }

    // Pass 4: Player (@) — luminous moon-ivory circle + pale-moon glow + dark inner iris
    const playerCx = originX + dungeon.playerPos.x * tileSize + tileSize / 2;
    const playerCy = originY + dungeon.playerPos.y * tileSize + tileSize / 2;
    this.drawPlayerMarker(gfx, playerCx, playerCy, tileSize);
  }

  private drawFovBoundaryEdges(
    gfx: Phaser.GameObjects.Graphics,
    dungeon: DungeonFloor,
    originX: number,
    originY: number,
    tileSize: number,
  ): void {
    const rimDepth = Math.max(2, Math.round(tileSize * 0.14));

    for (let gy = 0; gy < dungeon.height; gy += 1) {
      const rowOffset = gy * dungeon.width;
      const py = originY + gy * tileSize;
      for (let gx = 0; gx < dungeon.width; gx += 1) {
        if (dungeon.visible[rowOffset + gx] !== true) {
          continue;
        }
        const px = originX + gx * tileSize;

        if (isInBoundsNonVisible(dungeon, gx, gy - 1)) {
          gfx.fillStyle(COLORS.fovEdge, 0.12);
          gfx.fillRect(px, py, tileSize, rimDepth);
          gfx.lineStyle(1.5, COLORS.fovEdge, 0.56);
          gfx.lineBetween(px, py + 0.75, px + tileSize, py + 0.75);
        }
        if (isInBoundsNonVisible(dungeon, gx, gy + 1)) {
          gfx.fillStyle(COLORS.fovEdge, 0.12);
          gfx.fillRect(px, py + tileSize - rimDepth, tileSize, rimDepth);
          gfx.lineStyle(1.5, COLORS.fovEdge, 0.56);
          gfx.lineBetween(px, py + tileSize - 0.75, px + tileSize, py + tileSize - 0.75);
        }
        if (isInBoundsNonVisible(dungeon, gx - 1, gy)) {
          gfx.fillStyle(COLORS.fovEdge, 0.12);
          gfx.fillRect(px, py, rimDepth, tileSize);
          gfx.lineStyle(1.5, COLORS.fovEdge, 0.56);
          gfx.lineBetween(px + 0.75, py, px + 0.75, py + tileSize);
        }
        if (isInBoundsNonVisible(dungeon, gx + 1, gy)) {
          gfx.fillStyle(COLORS.fovEdge, 0.12);
          gfx.fillRect(px + tileSize - rimDepth, py, rimDepth, tileSize);
          gfx.lineStyle(1.5, COLORS.fovEdge, 0.56);
          gfx.lineBetween(px + tileSize - 0.75, py, px + tileSize - 0.75, py + tileSize);
        }
      }
    }
  }

  private drawChasingTrails(
    gfx: Phaser.GameObjects.Graphics,
    dungeon: DungeonFloor,
    originX: number,
    originY: number,
    tileSize: number,
  ): void {
    for (const encounter of dungeon.encounters) {
      if (encounter.resolved || encounter.aiState !== 'chasing') {
        continue;
      }
      const trail = this.chasingTrails.get(encounter.id);
      if (trail === undefined || trail.length < 2) {
        continue;
      }

      const segmentCount = trail.length - 1;

      // Connecting trajectory lines + dotted midpoint pips
      for (let i = 0; i < segmentCount; i += 1) {
        const ptA = trail[i];
        const ptB = trail[i + 1];
        if (
          ptA === undefined ||
          ptB === undefined ||
          !isTileVisible(dungeon, ptA) ||
          !isTileVisible(dungeon, ptB)
        ) {
          continue;
        }
        const ax = originX + ptA.x * tileSize + tileSize / 2;
        const ay = originY + ptA.y * tileSize + tileSize / 2;
        const bx = originX + ptB.x * tileSize + tileSize / 2;
        const by = originY + ptB.y * tileSize + tileSize / 2;
        const t = (i + 1) / segmentCount;

        gfx.lineStyle(1.6, COLORS.chasingRing, 0.28 + 0.54 * t);
        gfx.lineBetween(ax, ay, bx, by);

        // Dotted trajectory pip at segment midpoint
        gfx.fillStyle(COLORS.chasingCore, 0.28 + 0.55 * t);
        gfx.fillCircle((ax + bx) / 2, (ay + by) / 2, 1.4 + 0.7 * t);
      }

      // Fading historical step markers along recent positions
      for (let i = 0; i < segmentCount; i += 1) {
        const pt = trail[i];
        if (pt === undefined || !isTileVisible(dungeon, pt)) {
          continue;
        }
        const cx = originX + pt.x * tileSize + tileSize / 2;
        const cy = originY + pt.y * tileSize + tileSize / 2;
        const t = (i + 1) / segmentCount;

        gfx.lineStyle(1.1, COLORS.chasingRing, 0.25 + 0.5 * t);
        gfx.strokeCircle(cx, cy, 2.8 + 1.8 * t);
        gfx.fillStyle(COLORS.chasingFill, 0.35 + 0.55 * t);
        gfx.fillCircle(cx, cy, 1.8 + 1.3 * t);
      }
    }
  }

  private drawFogTile(
    gfx: Phaser.GameObjects.Graphics,
    tile: TileKind,
    px: number,
    py: number,
    size: number,
    stairsUnlocked: boolean,
  ): void {
    if (tile === 'wall') {
      gfx.fillStyle(COLORS.fogWall, 1);
      gfx.fillRect(px, py, size, size);
      gfx.fillStyle(COLORS.fogWallEdge, 0.7);
      gfx.fillRect(px, py, size, 2);
      return;
    }

    if (tile === 'corridor') {
      gfx.fillStyle(COLORS.fogCorridor, 1);
      gfx.fillRect(px, py, size, size);
      gfx.lineStyle(1, COLORS.fogFloorStroke, 0.45);
      gfx.strokeRect(px + 0.5, py + 0.5, size - 1, size - 1);
      return;
    }

    gfx.fillStyle(COLORS.fogFloor, 1);
    gfx.fillRect(px, py, size, size);
    gfx.lineStyle(1, COLORS.fogFloorStroke, 0.55);
    gfx.strokeRect(px + 0.5, py + 0.5, size - 1, size - 1);

    if (tile === 'stairs_down') {
      const cx = px + size / 2;
      const cy = py + size / 2;
      const color = stairsUnlocked ? COLORS.fogStairsUnlocked : COLORS.fogStairsLocked;
      gfx.lineStyle(1.2, color, 0.95);
      strokeDiamond(gfx, cx, cy, size * 0.38);
      gfx.fillStyle(color, 0.9);
      fillDiamond(gfx, cx, cy, size * 0.21);
    }
  }

  private drawVisibleTile(
    gfx: Phaser.GameObjects.Graphics,
    tile: TileKind,
    px: number,
    py: number,
    size: number,
    stairsUnlocked: boolean,
  ): void {
    if (tile === 'wall') {
      gfx.fillStyle(COLORS.visWall, 1);
      gfx.fillRect(px, py, size, size);
      gfx.fillStyle(COLORS.visWallBevel, 1);
      gfx.fillRect(px, py, size, 3);
      gfx.fillStyle(COLORS.visWallShadow, 0.9);
      gfx.fillRect(px, py + size - 1, size, 1);
      return;
    }

    if (tile === 'corridor') {
      gfx.fillStyle(COLORS.visCorridor, 1);
      gfx.fillRect(px, py, size, size);
      gfx.lineStyle(1, COLORS.visCorridorStroke, 0.7);
      gfx.strokeRect(px + 0.5, py + 0.5, size - 1, size - 1);
      return;
    }

    gfx.fillStyle(COLORS.visFloor, 1);
    gfx.fillRect(px, py, size, size);
    gfx.lineStyle(1, COLORS.visFloorStroke, 0.85);
    gfx.strokeRect(px + 0.5, py + 0.5, size - 1, size - 1);

    if (tile === 'stairs_down') {
      const cx = px + size / 2;
      const cy = py + size / 2;
      const mainColor = stairsUnlocked ? COLORS.stairsUnlocked : COLORS.stairsLocked;
      const coreColor = stairsUnlocked ? COLORS.stairsUnlockedCore : COLORS.stairsLockedCore;

      gfx.fillStyle(mainColor, 0.18);
      gfx.fillCircle(cx, cy, size * 0.48);
      gfx.lineStyle(1.4, mainColor, 1);
      strokeDiamond(gfx, cx, cy, size * 0.4);
      gfx.fillStyle(mainColor, 0.95);
      fillDiamond(gfx, cx, cy, size * 0.24);
      gfx.fillStyle(coreColor, 1);
      gfx.fillCircle(cx, cy, Math.max(1.8, size * 0.09));
    }
  }

  private drawEncounterMarker(
    gfx: Phaser.GameObjects.Graphics,
    encounter: EncounterNode,
    cx: number,
    cy: number,
    size: number,
  ): void {
    if (encounter.aiState === 'chasing') {
      const diamondR = encounter.tier === 'common' ? size * 0.34 : size * 0.38;
      // Soft crimson-amber danger aura
      gfx.fillStyle(COLORS.chasingFill, 0.22);
      gfx.fillCircle(cx, cy, size * 0.54);
      // Crisp double alert ring
      gfx.lineStyle(1.6, COLORS.chasingRing, 0.98);
      gfx.strokeCircle(cx, cy, size * 0.49);
      gfx.lineStyle(1, COLORS.chasingRing, 0.58);
      gfx.strokeCircle(cx, cy, size * 0.38);
      // Vivid cinnabar-amber diamond + bright center core
      gfx.fillStyle(COLORS.chasingFill, 1);
      fillDiamond(gfx, cx, cy, diamondR);
      gfx.lineStyle(1.2, COLORS.chasingRing, 0.95);
      strokeDiamond(gfx, cx, cy, diamondR);
      gfx.fillStyle(COLORS.chasingCore, 1);
      gfx.fillCircle(cx, cy, Math.max(2.2, size * 0.12));
      return;
    }

    if (encounter.tier === 'boss') {
      gfx.fillStyle(COLORS.beastBoss, 0.18);
      gfx.fillCircle(cx, cy, size * 0.46);
      gfx.fillStyle(COLORS.beastBoss, 1);
      fillDiamond(gfx, cx, cy, size * 0.38);
      gfx.lineStyle(1.4, COLORS.beastBossStroke, 0.95);
      strokeDiamond(gfx, cx, cy, size * 0.42);
      gfx.fillStyle(COLORS.chasingCore, 0.9);
      gfx.fillCircle(cx, cy, Math.max(2, size * 0.1));
      return;
    }

    if (encounter.tier === 'elite') {
      gfx.fillStyle(COLORS.beastElite, 1);
      fillDiamond(gfx, cx, cy, size * 0.34);
      gfx.lineStyle(1.2, COLORS.beastEliteStroke, 0.9);
      strokeDiamond(gfx, cx, cy, size * 0.38);
      gfx.fillStyle(COLORS.chasingCore, 0.85);
      gfx.fillCircle(cx, cy, Math.max(1.8, size * 0.09));
      return;
    }

    gfx.fillStyle(COLORS.beastCommon, 1);
    fillDiamond(gfx, cx, cy, size * 0.3);
    gfx.lineStyle(1, COLORS.playerIris, 0.85);
    strokeDiamond(gfx, cx, cy, size * 0.3);
    gfx.fillStyle(COLORS.beastCommonCore, 0.9);
    gfx.fillCircle(cx, cy, Math.max(1.6, size * 0.08));
  }

  private drawPlayerMarker(
    gfx: Phaser.GameObjects.Graphics,
    cx: number,
    cy: number,
    size: number,
  ): void {
    gfx.fillStyle(COLORS.playerGlow, 0.24);
    gfx.fillCircle(cx, cy, size * 0.48);
    gfx.lineStyle(1, COLORS.playerGlow, 0.45);
    gfx.strokeCircle(cx, cy, size * 0.46);
    gfx.fillStyle(COLORS.playerBody, 1);
    gfx.fillCircle(cx, cy, size * 0.31);
    gfx.fillStyle(COLORS.playerIris, 1);
    gfx.fillCircle(cx, cy, size * 0.12);
  }

  private renderSidePanel(): void {
    this.renderOverviewSection();
    this.renderVisibleBeastsSection();
    this.renderBattleOrLegendSection();
    this.renderEventLogSection();
  }

  private renderOverviewSection(): void {
    if (this.overviewText === null) {
      return;
    }
    const { dungeon, party } = this.runState;

    let exploredCount = 0;
    const totalTiles = dungeon.explored.length;
    for (let i = 0; i < totalTiles; i += 1) {
      if (dungeon.explored[i] === true) {
        exploredCount += 1;
      }
    }
    const exploredPct = totalTiles > 0 ? Math.round((exploredCount * 100) / totalTiles) : 0;

    const stairsExplored = isTileExplored(dungeon, dungeon.stairsPos);
    const onStairs =
      dungeon.playerPos.x === dungeon.stairsPos.x &&
      dungeon.playerPos.y === dungeon.stairsPos.y;

    let stairsLine: string;
    const isFinalFloor = this.runState.floor >= this.runState.maxFloors;
    if (onStairs) {
      stairsLine = dungeon.stairsUnlocked
        ? isFinalFloor
          ? '★ 终层石阶 [E]踏破夜墟'
          : '★ 脚下石阶 [E]下探'
        : '石阶封印（镇守阻路）';
    } else if (!stairsExplored) {
      stairsLine = dungeon.stairsUnlocked ? '已开启（迷雾未探明）' : '封印中（迷雾未探明）';
    } else {
      const coord = `(${String(dungeon.stairsPos.x)},${String(dungeon.stairsPos.y)})`;
      stairsLine = dungeon.stairsUnlocked ? `已开启 ${coord}` : `封印中 ${coord}`;
    }

    const activeBeasts = dungeon.encounters.filter((e) => !e.resolved).length;
    const clearedBeasts = dungeon.encounters.length - activeBeasts;
    const unclaimedShrines = dungeon.shrines.filter((s) => !s.claimed).length;

    const aliveCount = party.members.filter((m) => m.hp > 0).length;
    const totalCount = party.members.length;
    const activeMember = party.members[party.activeIndex];
    const partyLine =
      activeMember !== undefined
        ? `${String(aliveCount)}/${String(totalCount)} 存 · Lv.${String(activeMember.level)} HP ${String(activeMember.hp)}/${String(activeMember.maxHp)}`
        : `${String(aliveCount)}/${String(totalCount)} 存 · 无主战`;

    this.overviewText.setText(
      [
        `状态：${PHASE_LABELS[this.runState.phase]}  ·  兽谱 ${String(this.runState.codex.pactedSpeciesCount)}/${String(this.runState.codex.totalSpeciesCount)}`,
        `坐标：(${String(dungeon.playerPos.x)}, ${String(dungeon.playerPos.y)})  ·  已探 ${String(exploredPct)}%`,
        `石阶：${stairsLine}`,
        `异兽：余${String(activeBeasts)}(清${String(clearedBeasts)}) · 祭坛${String(unclaimedShrines)} · 遗物${String(this.runState.relics.length)}`,
        `编队：${partyLine}`,
      ].join('\n'),
    );
  }

  private renderVisibleBeastsSection(): void {
    const { dungeon } = this.runState;
    const unresolved = dungeon.encounters.filter((e) => !e.resolved);
    const visibleBeasts: VisibleBeastRow[] = [];

    for (const encounter of unresolved) {
      if (isTileVisible(dungeon, encounter.pos)) {
        visibleBeasts.push({
          encounter,
          distance: manhattan(encounter.pos, dungeon.playerPos),
        });
      }
    }

    visibleBeasts.sort((a, b) => {
      if (a.encounter.aiState !== b.encounter.aiState) {
        return a.encounter.aiState === 'chasing' ? -1 : 1;
      }
      if (a.distance !== b.distance) {
        return a.distance - b.distance;
      }
      return a.encounter.id.localeCompare(b.encounter.id);
    });

    const visibleChasing = visibleBeasts.filter((b) => b.encounter.aiState === 'chasing').length;
    const totalChasing = unresolved.filter((e) => e.aiState === 'chasing').length;

    if (this.beastCountText !== null) {
      if (visibleChasing > 0) {
        this.beastCountText.setText(
          `可见 ${String(visibleBeasts.length)} · 追击 ${String(visibleChasing)}`,
        );
        this.beastCountText.setColor(TEXT_COLORS.alertActive);
      } else if (visibleBeasts.length > 0) {
        this.beastCountText.setText(`可见 ${String(visibleBeasts.length)} 只`);
        this.beastCountText.setColor(TEXT_COLORS.logViolet);
      } else {
        this.beastCountText.setText('0 只');
        this.beastCountText.setColor(TEXT_COLORS.muted);
      }
    }

    for (const row of this.beastRowTexts) {
      row.setText('');
    }

    if (visibleBeasts.length === 0) {
      const row0 = this.beastRowTexts[0];
      const row1 = this.beastRowTexts[1];
      const row2 = this.beastRowTexts[2];

      if (row0 !== undefined) {
        row0.setText('视距内暂无异兽');
        row0.setColor(TEXT_COLORS.muted);
      }
      if (row1 !== undefined) {
        if (unresolved.length > 0) {
          row1.setText(`本层尚有 ${String(unresolved.length)} 只异兽潜伏于暗处`);
          row1.setColor(TEXT_COLORS.subtle);
        } else {
          row1.setText('本层异兽已尽数肃清');
          row1.setColor(TEXT_COLORS.logJade);
        }
      }
      if (row2 !== undefined && totalChasing > 0) {
        row2.setText(`▲ 暗处有 ${String(totalChasing)} 只异兽正在逼近`);
        row2.setColor(TEXT_COLORS.logAlert);
      }
      return;
    }

    const showOverflowLine = visibleBeasts.length > MAX_VISIBLE_BEAST_ROWS;
    const directRows = showOverflowLine ? MAX_VISIBLE_BEAST_ROWS - 1 : visibleBeasts.length;

    for (let i = 0; i < directRows; i += 1) {
      const entry = visibleBeasts[i];
      const rowText = this.beastRowTexts[i];
      if (entry === undefined || rowText === undefined) {
        continue;
      }
      const { encounter, distance } = entry;
      const tierTag = TIER_LABELS[encounter.tier];
      const species = truncateText(getSpeciesName(encounter.speciesId), 12);

      if (encounter.aiState === 'chasing') {
        rowText.setText(`◆[追击] ${species}[${tierTag}] 距${String(distance)}`);
        rowText.setColor(TEXT_COLORS.logAlert);
      } else {
        rowText.setText(`◇[游荡] ${species}[${tierTag}] 距${String(distance)}`);
        rowText.setColor(
          encounter.tier === 'common' ? TEXT_COLORS.logViolet : TEXT_COLORS.logAmber,
        );
      }
    }

    if (showOverflowLine) {
      const lastRow = this.beastRowTexts[MAX_VISIBLE_BEAST_ROWS - 1];
      if (lastRow !== undefined) {
        const remaining = visibleBeasts.length - directRows;
        lastRow.setText(`… 另有 ${String(remaining)} 只异兽在视距内`);
        lastRow.setColor(TEXT_COLORS.muted);
      }
    }
  }

  private renderBattleOrLegendSection(): void {
    const inBattle = this.runState.phase === 'battle' && this.runState.battle !== null;

    if (this.section3HeaderText !== null) {
      if (inBattle) {
        this.section3HeaderText.setText('遭遇战况');
        this.section3HeaderText.setColor(TEXT_COLORS.logAmber);
      } else {
        this.section3HeaderText.setText('图例说明');
        this.section3HeaderText.setColor(TEXT_COLORS.section);
      }
    }

    if (inBattle && this.runState.battle !== null) {
      this.legendGraphics?.clear();
      for (const label of this.legendLabelTexts) {
        label.setVisible(false);
      }
      if (this.battleDetailText !== null) {
        this.battleDetailText.setVisible(true);
        this.battleDetailText.setText(this.formatBattlePanelText(this.runState.battle));
      }
      return;
    }

    this.battleDetailText?.setVisible(false);
    for (const label of this.legendLabelTexts) {
      label.setVisible(true);
    }
    this.drawLegendSwatches();
  }

  private formatBattlePanelText(battle: BattleState): string {
    const selectedIdx = this.resolveSelectedEnemyIndex(battle);
    const enemy =
      battle.enemies[selectedIdx] ?? battle.enemies.find((e) => e.hp > 0) ?? battle.enemies[0];
    if (enemy === undefined) {
      return '敌情未知\n[Space/J] 强攻 · [K] 压制 · [P] 结契';
    }

    const factors = this.resolvePactFactorsForTarget(battle, enemy);
    const pactPctStr = formatBpPct(factors.chanceBp);
    const condSuffix = factors.conditionMet ? '' : '（未成）';
    const enrageTag =
      battle.enemyEnrageStacks > 0 ? ` 🔥激怒×${String(battle.enemyEnrageStacks)}` : '';
    const bossTag = battle.isBoss ? ' [镇守]' : '';
    const activeMember = this.runState.party.members[this.runState.party.activeIndex];
    const hasSlot2 = hasActiveSlot2Skill(activeMember);
    const actionLine = battle.isBoss
      ? hasSlot2
        ? '[J/K/L]招 [P]结契 [1-3]换'
        : '[J]攻 [K]压制 [P]结契 [1-3]换'
      : hasSlot2
        ? '[J/K/L]技 [P]契 [1-3]换 [F]撤'
        : '[J]攻 [K]压 [P]契 [1-3]换 [F]撤';

    return [
      `敌兽：${truncateText(getSpeciesName(enemy.speciesId), 14)}${bossTag}`,
      `气血：${String(enemy.hp)}/${String(enemy.maxHp)}  盾:${String(enemy.shield)}  虚:${String(enemy.weakness)}/5`,
      `五行：${ELEMENT_LABELS[enemy.element]}  氏族：${CLAN_LABELS[enemy.clan]}${enrageTag}`,
      `结契：${pactPctStr}${condSuffix} (余${String(Math.max(0, battle.maxPactAttempts - battle.pactAttempts))}/${String(battle.maxPactAttempts)})`,
      actionLine,
    ].join('\n');
  }

  private drawLegendSwatches(): void {
    const gfx = this.legendGraphics;
    if (gfx === null) {
      return;
    }
    gfx.clear();

    const swatchSize = 18;
    for (let i = 0; i < LEGEND_ITEMS.length; i += 1) {
      const item = LEGEND_ITEMS[i];
      if (item === undefined) {
        continue;
      }
      const col = i % 2;
      const row = Math.floor(i / 2);
      const cx = PANEL_CONTENT_X + col * 136 + 10;
      const cy = SEC2_DIVIDER_Y + 40 + row * 30;

      if (item.id === 'player') {
        this.drawPlayerMarker(gfx, cx, cy, swatchSize);
      } else if (item.id === 'idle_beast') {
        gfx.fillStyle(COLORS.beastCommon, 1);
        fillDiamond(gfx, cx, cy, 5.5);
        gfx.fillStyle(COLORS.beastCommonCore, 0.9);
        gfx.fillCircle(cx, cy, 1.5);
      } else if (item.id === 'chasing_beast') {
        gfx.fillStyle(COLORS.chasingFill, 0.22);
        gfx.fillCircle(cx, cy, 9.2);
        gfx.lineStyle(1.4, COLORS.chasingRing, 0.98);
        gfx.strokeCircle(cx, cy, 8.2);
        gfx.fillStyle(COLORS.chasingFill, 1);
        fillDiamond(gfx, cx, cy, 5.8);
        gfx.fillStyle(COLORS.chasingCore, 1);
        gfx.fillCircle(cx, cy, 1.8);
      } else if (item.id === 'shrine') {
        gfx.fillStyle(COLORS.shrineAmber, 0.22);
        gfx.fillCircle(cx, cy, 8);
        gfx.fillStyle(COLORS.shrineAmber, 1);
        fillDiamond(gfx, cx, cy, 5.8);
        gfx.fillStyle(COLORS.shrineCore, 0.95);
        gfx.fillCircle(cx, cy, 1.8);
      } else if (item.id === 'stairs') {
        gfx.lineStyle(1.3, COLORS.stairsUnlocked, 1);
        strokeDiamond(gfx, cx, cy, 7.2);
        gfx.fillStyle(COLORS.stairsUnlocked, 0.95);
        fillDiamond(gfx, cx, cy, 4.2);
        gfx.fillStyle(COLORS.stairsUnlockedCore, 1);
        gfx.fillCircle(cx, cy, 1.4);
      } else if (item.id === 'fog') {
        gfx.fillStyle(COLORS.fogFloor, 1);
        gfx.fillRect(cx - 7, cy - 7, 14, 14);
        gfx.fillStyle(COLORS.fogWall, 1);
        gfx.fillRect(cx - 7, cy - 7, 7, 14);
        gfx.lineStyle(1, COLORS.mapFrame, 1);
        gfx.strokeRect(cx - 7, cy - 7, 14, 14);
      }
    }
  }

  private renderEventLogSection(): void {
    for (let i = 0; i < MAX_LOG_LINES; i += 1) {
      const rowText = this.logRowTexts[i];
      if (rowText === undefined) {
        continue;
      }
      const entry = this.eventLog[i];
      if (entry === undefined) {
        rowText.setText('');
        continue;
      }
      fitTextToWidth(rowText, entry.text, PANEL_W - PANEL_PAD * 2);
      rowText.setColor(entry.color);
    }
  }

  private renderOverlays(): void {
    const gfx = this.overlayGraphics;
    if (gfx === null) {
      return;
    }
    gfx.clear();

    const { dungeon, phase } = this.runState;
    const combat = this.lastStepCombat;

    // Non-blocking explore milestone toast (boss unlock, pact success, shrine claim, floor descend)
    let toastTitle = '';
    let toastDetail = '';
    let toastDetailColor: string = TEXT_COLORS.logJade;
    let toastBorder: number = COLORS.bannerBorderVictory;
    let toastAccent: number = COLORS.stairsUnlocked;

    if (phase === 'explore') {
      if (this.bossJustUnlockedStairs) {
        const isFinal = this.runState.floor >= this.runState.maxFloors;
        const stairsLoc = isTileExplored(dungeon, dungeon.stairsPos)
          ? `(${String(dungeon.stairsPos.x)},${String(dungeon.stairsPos.y)})`
          : '本层石阶处';
        toastTitle = '★ 镇守已除 · 石阶封印解除！';
        toastDetail = `请前往 ${stairsLoc} 按 [E] ${isFinal ? '踏破夜墟、凯旋归庭' : '下探更深层'}${combat.healTotal > 0 ? ` · 战后休整 +${String(combat.healTotal)} HP` : ''}`;
      } else if (combat.pactOutcome?.succeeded === true) {
        toastTitle = `✦ 结契成功 · ${truncateText(getSpeciesName(combat.pactOutcome.speciesId), 14)} 已入兽谱！`;
        toastDetail = `兽谱进度 ${String(this.runState.codex.pactedSpeciesCount)}/${String(this.runState.codex.totalSpeciesCount)} · 胜场 ${String(this.runState.stats.battlesWon)}${combat.healTotal > 0 ? ` · 战后休整 +${String(combat.healTotal)} HP` : ''}`;
      } else if (combat.shrineClaimed) {
        const latestRelic = this.runState.relics[this.runState.relics.length - 1];
        const relicNote =
          latestRelic !== undefined
            ? `获得遗物「${getRelicName(latestRelic.id)}」`
            : '全遗物已齐备';
        toastTitle = '✦ 启封遗物祭坛 · 敌意缓和';
        toastDetail = `${relicNote}${combat.healTotal > 0 ? ` · 全队回复 +${String(combat.healTotal)} HP` : ' · 队内气血已满'}`;
        toastDetailColor = TEXT_COLORS.logAmber;
        toastBorder = COLORS.shrineAmber;
        toastAccent = COLORS.shrineAmber;
      } else if (combat.floorDescended) {
        const lvl = this.runState.party.members[0]?.level ?? this.runState.floor;
        toastTitle = `✦ 踏入第 ${String(this.runState.floor)}/${String(this.runState.maxFloors)} 层${dungeon.isBossFloor ? ' · 镇守之层' : ''}`;
        toastDetail = `全队成长 Lv.${String(lvl)} (HP+4 攻+2 防+1)${combat.healTotal > 0 ? ` · 回复 +${String(combat.healTotal)} HP` : ''}${dungeon.isBossFloor ? ' · 需破镇守以启石阶' : ''}`;
      }
    }

    const onStairs =
      phase === 'explore' &&
      dungeon.playerPos.x === dungeon.stairsPos.x &&
      dungeon.playerPos.y === dungeon.stairsPos.y;

    if (
      toastTitle.length > 0 &&
      this.bannerTitleText !== null &&
      this.bannerDetailText !== null
    ) {
      this.bannerTitleText.setText(toastTitle).setVisible(true);
      this.bannerDetailText.setText(toastDetail).setColor(toastDetailColor).setVisible(true);

      const contentW = Math.max(this.bannerTitleText.width, this.bannerDetailText.width);
      const bannerW = Math.max(360, Math.min(MAP_BOX_W - 24, Math.ceil(contentW) + 32));
      const bannerH = 62;
      const bannerX = MAP_BOX_X + 12;
      const placeTop = onStairs || dungeon.playerPos.y >= dungeon.height / 2;
      const bannerY = placeTop ? MAP_BOX_Y + 12 : MAP_BOX_Y + MAP_BOX_H - bannerH - 12;

      this.bannerTitleText.setPosition(bannerX + 14, bannerY + 10);
      this.bannerDetailText.setPosition(bannerX + 14, bannerY + 36);

      gfx.fillStyle(COLORS.bannerFill, 0.92);
      gfx.fillRect(bannerX, bannerY, bannerW, bannerH);
      gfx.lineStyle(1.5, toastBorder, 0.95);
      gfx.strokeRect(bannerX + 0.75, bannerY + 0.75, bannerW - 1.5, bannerH - 1.5);
      gfx.fillStyle(toastAccent, 0.95);
      gfx.fillRect(bannerX + 2, bannerY + 2, 3, bannerH - 4);
    } else {
      this.bannerTitleText?.setVisible(false);
      this.bannerDetailText?.setVisible(false);
    }

    // Contextual bottom-center pill when standing on stairs during exploration
    if (onStairs && this.stairsHintText !== null) {
      const isFinalFloor = this.runState.floor >= this.runState.maxFloors;
      const hint = dungeon.stairsUnlocked
        ? isFinalFloor
          ? '★ 终层石阶已启 · 按 [E] 或 [Enter] 踏破夜墟、凯旋归庭！'
          : '★ 已立于石阶之上 · 按 [E] 或 [Enter] 下探深层'
        : '石阶被镇守封印 · 请先击败或结契本层镇守异兽';
      const color = dungeon.stairsUnlocked ? TEXT_COLORS.logJade : TEXT_COLORS.logDanger;
      const border = dungeon.stairsUnlocked ? COLORS.stairsUnlocked : COLORS.stairsLocked;

      this.stairsHintText.setText(hint).setColor(color).setVisible(true);
      const pillW = Math.max(260, Math.ceil(this.stairsHintText.width) + 28);
      const pillH = 28;
      const pillX = Math.floor(MAP_BOX_X + (MAP_BOX_W - pillW) / 2);
      const pillY = MAP_BOX_Y + MAP_BOX_H - 36;

      gfx.fillStyle(COLORS.bannerFill, 0.9);
      gfx.fillRect(pillX, pillY, pillW, pillH);
      gfx.lineStyle(1, border, 0.85);
      gfx.strokeRect(pillX + 0.5, pillY + 0.5, pillW - 1, pillH - 1);
    } else {
      this.stairsHintText?.setVisible(false);
    }
  }

  private setBattleVisible(visible: boolean): void {
    this.battleTitleText?.setVisible(visible);
    this.battleSubText?.setVisible(visible);
    this.battleIntentPillText?.setVisible(visible);
    this.battleFeedbackPrimaryText?.setVisible(visible);
    this.battleFeedbackSecondaryText?.setVisible(visible);
    this.battleActionHintText?.setVisible(visible);

    if (this.battlePactCard !== null) {
      this.battlePactCard.titleText.setVisible(visible);
      this.battlePactCard.chanceText.setVisible(visible);
      this.battlePactCard.factorRow1Text.setVisible(visible);
      this.battlePactCard.factorRow2Text.setVisible(visible);
      this.battlePactCard.statusText.setVisible(visible);
      this.battlePactCard.actionText.setVisible(visible);
    }

    for (const card of this.battleEnemyCards) {
      card.titleText.setVisible(visible);
      card.badgeText.setVisible(visible);
      card.statsText.setVisible(visible);
      card.hpText.setVisible(visible);
      card.intentTitleText.setVisible(visible);
      card.intentSubText.setVisible(visible);
    }

    for (const card of this.battlePartyCards) {
      card.roleText.setVisible(visible);
      card.hitPillText.setVisible(visible);
      card.nameText.setVisible(visible);
      card.elementText.setVisible(visible);
      card.matchupText.setVisible(visible);
      card.statusHitText.setVisible(visible);
      card.statsText.setVisible(visible);
      card.actionText.setVisible(visible);
    }
  }

  private renderBattleInterface(): void {
    const gfx = this.battleGraphics;
    if (gfx === null) {
      return;
    }
    gfx.clear();

    const battle = this.runState.battle;
    if (this.runState.phase !== 'battle' || battle === null) {
      this.setBattleVisible(false);
      return;
    }

    const isEnraged = battle.enemyEnrageStacks > 0;

    // Outer arena card covering the 924x588 main viewport cleanly
    gfx.fillStyle(COLORS.battleArenaFill, 0.98);
    gfx.fillRect(MAP_BOX_X, MAP_BOX_Y, MAP_BOX_W, MAP_BOX_H);
    gfx.lineStyle(
      isEnraged ? 2 : 1.5,
      isEnraged ? COLORS.battleCardEnragedBorder : COLORS.battleArenaBorder,
      1,
    );
    gfx.strokeRect(MAP_BOX_X + 0.75, MAP_BOX_Y + 0.75, MAP_BOX_W - 1.5, MAP_BOX_H - 1.5);

    // Subtle Oriental corner accents
    const cornerColor = isEnraged
      ? COLORS.battleCardEnragedBorder
      : battle.isBoss
        ? COLORS.battleCardBossBorder
        : COLORS.mapCorner;
    const cornerLen = 14;
    const rightX = MAP_BOX_X + MAP_BOX_W;
    const bottomY = MAP_BOX_Y + MAP_BOX_H;
    gfx.lineStyle(2, cornerColor, 0.95);
    gfx.lineBetween(MAP_BOX_X, MAP_BOX_Y, MAP_BOX_X + cornerLen, MAP_BOX_Y);
    gfx.lineBetween(MAP_BOX_X, MAP_BOX_Y, MAP_BOX_X, MAP_BOX_Y + cornerLen);
    gfx.lineBetween(rightX, MAP_BOX_Y, rightX - cornerLen, MAP_BOX_Y);
    gfx.lineBetween(rightX, MAP_BOX_Y, rightX, MAP_BOX_Y + cornerLen);
    gfx.lineBetween(MAP_BOX_X, bottomY, MAP_BOX_X + cornerLen, bottomY);
    gfx.lineBetween(MAP_BOX_X, bottomY, MAP_BOX_X, bottomY - cornerLen);
    gfx.lineBetween(rightX, bottomY, rightX - cornerLen, bottomY);
    gfx.lineBetween(rightX, bottomY, rightX, bottomY - cornerLen);

    // Zone 1: Arena Header Bar (Y = 58..102)
    gfx.fillStyle(COLORS.battleArenaHeader, 1);
    gfx.fillRect(MAP_BOX_X + 2, MAP_BOX_Y + 2, MAP_BOX_W - 4, 42);
    gfx.lineStyle(1, COLORS.battleArenaDivider, 1);
    gfx.lineBetween(MAP_BOX_X + 2, MAP_BOX_Y + 44, rightX - 2, MAP_BOX_Y + 44);

    // Header accent tick
    gfx.fillStyle(
      isEnraged || battle.isBoss ? COLORS.chasingFill : COLORS.chasingRing,
      0.95,
    );
    gfx.fillRect(MAP_BOX_X + 16, MAP_BOX_Y + 15, 3, 16);

    const battleLabel = battle.isBoss ? '镇守战' : '遭遇战';
    if (this.battleTitleText !== null) {
      this.battleTitleText
        .setText(`${battleLabel} · 第 ${String(battle.turn)} 回合`)
        .setColor(battle.isBoss || isEnraged ? TEXT_COLORS.logAlert : TEXT_COLORS.title)
        .setVisible(true);
    }

    if (this.battleSubText !== null) {
      const entryPrefix =
        battle.turn === 1 && this.lastEncounterInitiatedBy === 'enemy' ? '遭敌追袭 · ' : '';
      const enrageTag = isEnraged ? ` · 🔥激怒×${String(battle.enemyEnrageStacks)}` : '';
      const subX =
        this.battleTitleText !== null
          ? this.battleTitleText.x + Math.ceil(this.battleTitleText.width) + 16
          : MAP_BOX_X + 216;
      this.battleSubText
        .setPosition(subX, MAP_BOX_Y + 23)
        .setColor(isEnraged ? TEXT_COLORS.battleEnrage : TEXT_COLORS.footer)
        .setText(
          `${entryPrefix}第 ${String(this.runState.floor)}/${String(this.runState.maxFloors)} 层 · 兽谱 ${String(this.runState.codex.pactedSpeciesCount)}/${String(this.runState.codex.totalSpeciesCount)}${enrageTag}`,
        )
        .setVisible(true);
    }

    const hasSweepIntent = battle.enemyIntents.some(
      (intent) => intent.targetSide === 'player' && intent.targetRow === 'all' && intent.estimatedDamage > 0,
    );
    const hasSupportIntent = battle.enemyIntents.every(
      (intent) => intent.targetSide === 'enemy' || intent.estimatedDamage <= 0,
    );
    if (this.battleIntentPillText !== null) {
      const pillLabel = hasSweepIntent
        ? '⚠ 敌方意图：横扫前后排（后援波及 60%）'
        : hasSupportIntent
          ? '敌方意图：蓄势/辅助（本回合无直伤）'
          : '敌方意图：猛击前锋（按速度先后结算）';
      this.battleIntentPillText
        .setText(pillLabel)
        .setColor(
          isEnraged
            ? TEXT_COLORS.battleEnrage
            : hasSweepIntent
              ? TEXT_COLORS.battleAmber
              : TEXT_COLORS.body,
        )
        .setVisible(true);

      const pillW = Math.ceil(this.battleIntentPillText.width) + 22;
      const pillH = 26;
      const pillX = MAP_BOX_X + MAP_BOX_W - 15 - pillW;
      const pillY = MAP_BOX_Y + 10;
      gfx.fillStyle(
        isEnraged
          ? COLORS.battleEnrageBannerFill
          : hasSweepIntent
            ? COLORS.battleIntentSweepFill
            : COLORS.battleIntentFrontFill,
        1,
      );
      gfx.fillRect(pillX, pillY, pillW, pillH);
      gfx.lineStyle(
        isEnraged || hasSweepIntent ? 1.5 : 1,
        isEnraged
          ? COLORS.battleCardEnragedBorder
          : hasSweepIntent
            ? COLORS.battleIntentSweepBorder
            : COLORS.battleIntentFrontBorder,
        0.95,
      );
      gfx.strokeRect(pillX + 0.5, pillY + 0.5, pillW - 1, pillH - 1);
    }

    const selectedEnemyIdx = this.resolveSelectedEnemyIndex(battle);
    const leadEnemy =
      battle.enemies[selectedEnemyIdx] ??
      battle.enemies.find((e) => e.uid === battle.pactTargetUid && e.hp > 0) ??
      battle.enemies.find((e) => e.hp > 0) ??
      battle.enemies[0];

    // Zone 2: Side-by-Side Enemy Card(s) (Left) + Dedicated Pact Meter & 3-Factor Breakdown (Right)
    this.renderBattleEnemies(gfx, battle);
    this.renderBattlePactCard(gfx, battle, leadEnemy);

    // Zone 3: Middle Combat & Enrage Feedback Strip
    this.renderBattleFeedback(gfx, battle, leadEnemy);

    // Zone 4: Bottom 3-Beast Formation Row
    this.renderBattlePartyCards(gfx, leadEnemy);

    // Zone 5: Bottom Arena Action Hint Bar (Y = 588..622, clean margin inside 646)
    const hintX = MAP_BOX_X + 18;
    const hintY = MAP_BOX_Y + MAP_BOX_H - 58;
    const hintW = MAP_BOX_W - 36;
    const hintH = 34;
    gfx.fillStyle(COLORS.battleArenaHeader, 0.96);
    gfx.fillRect(hintX, hintY, hintW, hintH);
    gfx.lineStyle(1, COLORS.battleArenaDivider, 1);
    gfx.strokeRect(hintX + 0.5, hintY + 0.5, hintW - 1, hintH - 1);

    if (this.battleActionHintText !== null) {
      const activeMember = this.runState.party.members[this.runState.party.activeIndex];
      const slot2Hint = hasActiveSlot2Skill(activeMember) ? ' · [L]秘技' : '';
      const livingEnemiesCount = battle.enemies.filter((e) => e.hp > 0).length;
      const targetHint = livingEnemiesCount >= 2 ? ' · [Tab]切目标' : '';
      const hintLine = battle.isBoss
        ? `[J]强攻 · [K]压制${slot2Hint}${targetHint} · [P]结契 · [1/2/3]换人 · 镇守禁撤 · [R]重开`
        : `[J]强攻 · [K]压制${slot2Hint}${targetHint} · [P]结契 · [1/2/3]换人 · [F]撤退(+10敌意) · [R]重开`;
      this.battleActionHintText.setPosition(MAP_BOX_X + MAP_BOX_W / 2, hintY + hintH / 2).setVisible(true);
      fitTextToWidth(this.battleActionHintText, hintLine, hintW - 20);
    }
  }

  private renderBattleEnemies(
    gfx: Phaser.GameObjects.Graphics,
    battle: BattleState,
  ): void {
    const count = Math.min(battle.enemies.length, MAX_BATTLE_ENEMIES);
    const encounterNode = this.runState.dungeon.encounters.find(
      (e) => e.id === battle.encounterId,
    );
    const baseTier: EncounterTier = encounterNode?.tier ?? (battle.isBoss ? 'boss' : 'common');
    const isEnraged = battle.enemyEnrageStacks > 0;
    const activePlayer = this.runState.party.members[this.runState.party.activeIndex];
    const selectedIdx = this.resolveSelectedEnemyIndex(battle);
    const livingEnemyCount = battle.enemies.filter((e) => e.hp > 0).length;

    // Left Zone of Top Row: X = 38..532 (W = 494), Y = 110..286 (H = 176)
    const zoneX = MAP_BOX_X + 18;
    const zoneW = 494;
    const cardY = MAP_BOX_Y + 52;
    const cardH = 176;
    const gap = count >= 3 ? 8 : 12;
    const cardW = count <= 1 ? zoneW : Math.floor((zoneW - gap * (count - 1)) / count);

    for (let i = 0; i < MAX_BATTLE_ENEMIES; i += 1) {
      const widgets = this.battleEnemyCards[i];
      const enemy = i < count ? battle.enemies[i] : undefined;
      if (widgets === undefined) {
        continue;
      }
      if (enemy === undefined) {
        widgets.titleText.setVisible(false);
        widgets.badgeText.setVisible(false);
        widgets.statsText.setVisible(false);
        widgets.hpText.setVisible(false);
        widgets.intentTitleText.setVisible(false);
        widgets.intentSubText.setVisible(false);
        continue;
      }

      const cardX = zoneX + i * (cardW + gap);
      const isFainted = enemy.hp <= 0;
      const tier: EncounterTier = i === 0 ? baseTier : 'common';
      const isBossCard = tier === 'boss';
      const enragedCard = !isFainted && isEnraged;
      const isTargeted = !isFainted && livingEnemyCount >= 2 && i === selectedIdx;

      const cardFill = isFainted
        ? COLORS.battleCardFaintedFill
        : enragedCard
          ? COLORS.battleCardEnragedFill
          : isBossCard
            ? COLORS.battleCardBossFill
            : COLORS.battleCardFill;
      const cardBorder = isFainted
        ? COLORS.battleCardFaintedBorder
        : enragedCard
          ? COLORS.battleCardEnragedBorder
          : isTargeted
            ? COLORS.battleCardActiveBorder
            : isBossCard
              ? COLORS.battleCardBossBorder
              : COLORS.battleCardBorder;

      gfx.fillStyle(cardFill, 1);
      gfx.fillRect(cardX, cardY, cardW, cardH);
      gfx.lineStyle(enragedCard || isTargeted ? 2 : isBossCard ? 1.6 : 1.2, cardBorder, 0.98);
      gfx.strokeRect(cardX + 0.5, cardY + 0.5, cardW - 1, cardH - 1);

      if (enragedCard) {
        gfx.fillStyle(COLORS.battleCardEnragedBorder, 0.9);
        gfx.fillRect(cardX + 2, cardY + 2, cardW - 4, 3);
      } else if (isTargeted) {
        gfx.fillStyle(COLORS.battleCardActiveBorder, 0.9);
        gfx.fillRect(cardX + 2, cardY + 2, cardW - 4, 3);
      }

      const rowShort = enemy.row === 'back' ? '后60%' : '前锋';
      const badgeLabel = enragedCard
        ? count >= 2
          ? `🔥×${String(battle.enemyEnrageStacks)}·${rowShort}`
          : `🔥 激怒×${String(battle.enemyEnrageStacks)} · ${ELEMENT_LABELS[enemy.element]}/${CLAN_LABELS[enemy.clan]}`
        : count >= 2
          ? `${ELEMENT_LABELS[enemy.element]}·${rowShort}`
          : `五行·${ELEMENT_LABELS[enemy.element]}  |  氏族·${CLAN_LABELS[enemy.clan]}`;
      widgets.badgeText
        .setPosition(cardX + cardW - 14, cardY + 14)
        .setText(badgeLabel)
        .setColor(
          isFainted
            ? TEXT_COLORS.subtle
            : enragedCard
              ? TEXT_COLORS.battleEnrage
              : ELEMENT_TEXT_COLORS[enemy.element],
        )
        .setVisible(true);

      const titleColor = isFainted
        ? TEXT_COLORS.subtle
        : enragedCard
          ? TEXT_COLORS.battleEnrage
          : isBossCard
            ? TEXT_COLORS.logAlert
            : TEXT_COLORS.title;
      const titleMaxW = Math.max(40, cardW - 28 - Math.ceil(widgets.badgeText.width) - 8);
      const targetPrefix = isTargeted ? '◎' : '';
      widgets.titleText
        .setFontSize(count >= 2 ? '13px' : '16px')
        .setPosition(cardX + 14, cardY + 12)
        .setColor(titleColor)
        .setVisible(true);
      fitTextToWidth(
        widgets.titleText,
        count >= 2
          ? `${targetPrefix}${getSpeciesName(enemy.speciesId)}${isBossCard ? '[镇]' : ''}`
          : `${getSpeciesName(enemy.speciesId)} [${TIER_LABELS[tier]}]`,
        titleMaxW,
      );

      const hpLine =
        count >= 2
          ? `${String(enemy.hp)}/${String(enemy.maxHp)}${enemy.shield > 0 ? `+${String(enemy.shield)}` : ''}`
          : `HP ${String(enemy.hp)} / ${String(enemy.maxHp)}${enemy.shield > 0 ? `  + 盾 ${String(enemy.shield)}` : ''}`;
      widgets.hpText
        .setPosition(cardX + cardW - 14, cardY + 38)
        .setText(hpLine)
        .setColor(
          isFainted
            ? TEXT_COLORS.subtle
            : enemy.shield > 0
              ? TEXT_COLORS.battleShield
              : TEXT_COLORS.title,
        )
        .setVisible(true);

      const atkTag = enragedCard ? `${String(enemy.atk)}↑` : String(enemy.atk);
      const defTag = enragedCard ? `${String(enemy.def)}↑` : String(enemy.def);
      const fastTag =
        !isFainted && activePlayer !== undefined && enemy.spd > activePlayer.spd ? '⚡' : '';
      const weakTag = enemy.weakness > 0 ? ` · 虚弱 ${String(enemy.weakness)}/5` : '';
      const statsLine =
        count >= 2
          ? `攻${atkTag} 速${String(enemy.spd)}${fastTag} 充${String(enemy.charge)}${enemy.weakness > 0 ? ` 虚${String(enemy.weakness)}` : ''}`
          : `攻 ${atkTag} · 防 ${defTag} · 速 ${String(enemy.spd)}${fastTag} · 充${String(enemy.charge)}/${String(enemy.maxCharge)}${weakTag}`;
      const statsMaxW = Math.max(40, cardW - 28 - Math.ceil(widgets.hpText.width) - 8);
      widgets.statsText
        .setPosition(cardX + 14, cardY + 38)
        .setColor(
          isFainted
            ? TEXT_COLORS.subtle
            : enragedCard
              ? TEXT_COLORS.battleEnrageSoft
              : TEXT_COLORS.logNormal,
        )
        .setVisible(true);
      fitTextToWidth(widgets.statsText, statsLine, statsMaxW);

      // HP Bar
      const barX = cardX + 14;
      const barY = cardY + 60;
      const barW = cardW - 28;
      const barH = 14;
      gfx.fillStyle(COLORS.battleHpTrack, 1);
      gfx.fillRect(barX, barY, barW, barH);
      gfx.lineStyle(1, COLORS.battleHpTrackBorder, 0.9);
      gfx.strokeRect(barX + 0.5, barY + 0.5, barW - 1, barH - 1);
      const hpRatio = enemy.maxHp > 0 ? Math.max(0, Math.min(1, enemy.hp / enemy.maxHp)) : 0;
      const hpFillW = Math.floor((barW - 2) * hpRatio);
      if (hpFillW > 0) {
        gfx.fillStyle(COLORS.battleEnemyHpFill, 1);
        gfx.fillRect(barX + 1, barY + 1, hpFillW, barH - 2);
      }

      // Shield Bar when shield > 0
      if (enemy.shield > 0) {
        const shY = cardY + 78;
        const shH = 6;
        gfx.fillStyle(COLORS.battleShieldTrack, 1);
        gfx.fillRect(barX, shY, barW, shH);
        const shRatio = Math.max(0, Math.min(1, enemy.shield / Math.max(20, enemy.maxHp)));
        const shFillW = Math.max(4, Math.floor(barW * shRatio));
        gfx.fillStyle(COLORS.battleShieldFill, 1);
        gfx.fillRect(barX, shY, shFillW, shH);
      }

      // Telegraphed Current-Turn Intent Box (read strictly from battle.enemyIntents)
      const boxX = cardX + 12;
      const boxY = cardY + 94;
      const boxW = cardW - 24;
      const boxH = 70;
      const intent: EnemyIntent | undefined = battle.enemyIntents.find(
        (item) => item.actorUid === enemy.uid,
      );

      if (isFainted || intent === undefined) {
        gfx.fillStyle(COLORS.battleFeedbackHintFill, 1);
        gfx.fillRect(boxX, boxY, boxW, boxH);
        gfx.lineStyle(1, COLORS.battleCardFaintedBorder, 1);
        gfx.strokeRect(boxX + 0.5, boxY + 0.5, boxW - 1, boxH - 1);
        widgets.intentTitleText
          .setPosition(boxX + 12, boxY + 14)
          .setColor(TEXT_COLORS.subtle)
          .setVisible(true);
        fitTextToWidth(
          widgets.intentTitleText,
          isFainted ? '敌兽已退出战阵' : '本回合意图：蓄势待发',
          boxW - 20,
        );
        widgets.intentSubText.setVisible(false);
        continue;
      }

      const isSupportIntent = intent.targetSide === 'enemy' || intent.estimatedDamage <= 0;
      const isSweep = !isSupportIntent && intent.targetRow === 'all';
      gfx.fillStyle(
        enragedCard
          ? COLORS.battleEnrageBannerFill
          : isSweep
            ? COLORS.battleIntentSweepFill
            : COLORS.battleIntentFrontFill,
        1,
      );
      gfx.fillRect(boxX, boxY, boxW, boxH);
      gfx.lineStyle(
        enragedCard || isSweep ? 1.6 : 1,
        enragedCard
          ? COLORS.battleCardEnragedBorder
          : isSweep
            ? COLORS.battleIntentSweepBorder
            : COLORS.battleIntentFrontBorder,
        0.95,
      );
      gfx.strokeRect(boxX + 0.5, boxY + 0.5, boxW - 1, boxH - 1);
      gfx.fillStyle(
        enragedCard
          ? COLORS.battleCardEnragedBorder
          : isSweep
            ? COLORS.battleIntentSweepBorder
            : COLORS.battleIntentFrontAccent,
        0.95,
      );
      gfx.fillRect(boxX + 2, boxY + 2, enragedCard || isSweep ? 4 : 3, boxH - 4);

      const est = String(intent.estimatedDamage);
      const intentSkillDef = SKILL_DEF_BY_ID.get(intent.skillId);
      const intentSkillName = truncateText(getSkillName(intent.skillId), count >= 2 ? 5 : 8);
      const speedCue =
        activePlayer !== undefined && enemy.spd > activePlayer.spd ? '⚡先手 · ' : '';
      let intentTitle: string;
      let intentSub: string;
      if (intent.targetSide === 'enemy') {
        const isHealIntent = intentSkillDef?.effect === 'heal';
        intentTitle = isHealIntent
          ? `✦ ${intentSkillName}（回血）`
          : `🛡 ${intentSkillName}（叠盾）`;
        intentSub = isHealIntent
          ? `${speedCue}回复敌方气血 · 无直伤`
          : `${speedCue}构筑护盾 · 本回合无直伤`;
      } else if (intent.estimatedDamage <= 0) {
        intentTitle = `◈ ${intentSkillName}（削弱）`;
        intentSub = `${speedCue}施加减益效果 · 无直伤`;
      } else if (isSweep) {
        intentTitle =
          count <= 1
            ? `⚠ ${intentSkillName}：横扫前后排（前锋 ${est} · 后援 60%）`
            : `⚠ ${intentSkillName}（前${est}·后60%）`;
        intentSub = enragedCard
          ? `🔥 激怒 ×${String(battle.enemyEnrageStacks)} 加成中！全员承伤跃升！`
          : `${speedCue}全员受击 · 可 [1/2/3] 换人`;
      } else {
        intentTitle =
          count >= 2
            ? `${intentSkillName}（前锋 ${est}伤）`
            : `${intentSkillName}：猛击前锋（预计 ${est} 伤）`;
        intentSub = enragedCard
          ? `🔥 激怒 ×${String(battle.enemyEnrageStacks)} 加成中！反击伤害跃升！`
          : `${speedCue}仅命中前锋（100%）`;
      }

      widgets.intentTitleText
        .setPosition(boxX + 12, boxY + 12)
        .setColor(
          enragedCard
            ? TEXT_COLORS.battleEnrage
            : isSweep
              ? TEXT_COLORS.battleAmber
              : TEXT_COLORS.bodyBright,
        )
        .setVisible(true);
      fitTextToWidth(widgets.intentTitleText, intentTitle, boxW - 20);

      widgets.intentSubText
        .setPosition(boxX + 12, boxY + 40)
        .setColor(
          enragedCard
            ? TEXT_COLORS.battleEnrageSoft
            : isSweep
              ? TEXT_COLORS.battleAmberSoft
              : TEXT_COLORS.muted,
        )
        .setVisible(true);
      fitTextToWidth(widgets.intentSubText, intentSub, boxW - 20);
    }
  }

  private resolvePactFactorsForTarget(
    battle: BattleState,
    leadEnemy: CreatureInstance | undefined,
  ): BattleState['pactFactors'] {
    if (leadEnemy === undefined || leadEnemy.hp <= 0 || leadEnemy.uid === battle.pactTargetUid) {
      return battle.pactFactors;
    }
    const spDef = CONTENT_PACK.species.find((s) => s.id === leadEnemy.speciesId);
    let sameClanCount = 0;
    for (const m of this.runState.party.members) {
      if (m.hp > 0 && m.clan === leadEnemy.clan) {
        sameClanCount += 1;
      }
    }
    const baseBp =
      spDef?.basePactBp !== undefined && Number.isFinite(spDef.basePactBp)
        ? Math.max(0, Math.floor(spDef.basePactBp))
        : 2500;
    const weakness = Number.isFinite(leadEnemy.weakness)
      ? Math.max(0, Math.floor(leadEnemy.weakness))
      : 0;
    const rawHostility =
      (Number.isFinite(this.runState.floorHostility) ? Math.floor(this.runState.floorHostility) : 0) +
      (Number.isFinite(leadEnemy.hostility) ? Math.floor(leadEnemy.hostility) : 0);
    const hostility = Math.max(0, rawHostility);
    const weaknessBp = weakness * 800;
    const sameClanBp = sameClanCount * 800;
    const hostilityPenaltyBp = hostility * 50;
    const rawChance = baseBp + weaknessBp + sameClanBp - hostilityPenaltyBp;
    const chanceBp = Number.isFinite(rawChance)
      ? Math.max(500, Math.min(9500, Math.floor(rawChance)))
      : 500;
    const livingEnemyCount = battle.enemies.filter((e) => e.hp > 0).length;
    const bondCondition =
      spDef?.bondCondition ?? (battle.isBoss ? { kind: 'shield_broken' as const } : null);
    let conditionMet = true;
    if (bondCondition !== null && bondCondition.kind !== 'none') {
      if (bondCondition.kind === 'shield_broken') {
        conditionMet = battle.enemyShieldBroken;
      } else if (bondCondition.kind === 'min_weakness') {
        const req =
          bondCondition.value !== undefined && Number.isFinite(bondCondition.value)
            ? Math.max(1, Math.floor(bondCondition.value))
            : 1;
        conditionMet = weakness >= req;
      } else if (bondCondition.kind === 'clear_adds') {
        conditionMet = livingEnemyCount <= 1;
      } else if (bondCondition.kind === 'advantage_hits') {
        const req =
          bondCondition.value !== undefined && Number.isFinite(bondCondition.value)
            ? Math.max(1, Math.floor(bondCondition.value))
            : 1;
        const safeAdv = Number.isFinite(battle.enemyAdvantageHits)
          ? Math.max(0, Math.floor(battle.enemyAdvantageHits))
          : 0;
        conditionMet = safeAdv >= req;
      } else if (bondCondition.kind === 'hp_below_pct') {
        const pct =
          bondCondition.value !== undefined && Number.isFinite(bondCondition.value)
            ? Math.floor(bondCondition.value)
            : 50;
        conditionMet =
          Number.isFinite(leadEnemy.maxHp) &&
          leadEnemy.maxHp > 0 &&
          leadEnemy.hp * 100 < leadEnemy.maxHp * pct;
      } else {
        conditionMet = false;
      }
    }
    return {
      weakness,
      sameClanCount,
      hostility,
      chanceBp,
      breakdown: { baseBp, weaknessBp, sameClanBp, hostilityPenaltyBp },
      bondCondition,
      conditionMet,
    };
  }

  private renderBattlePactCard(
    gfx: Phaser.GameObjects.Graphics,
    battle: BattleState,
    leadEnemy: CreatureInstance | undefined,
  ): void {
    const widgets = this.battlePactCard;
    if (widgets === null) {
      return;
    }

    // Right Zone of Top Row: X = 544..926 (W = 382), Y = 110..286 (H = 176)
    const cardX = MAP_BOX_X + 524;
    const cardY = MAP_BOX_Y + 52;
    const cardW = 382;
    const cardH = 176;

    const factors = this.resolvePactFactorsForTarget(battle, leadEnemy);
    const { breakdown } = factors;
    const chanceStr = formatBpPct(factors.chanceBp);
    const baseStr = formatBpPct(breakdown.baseBp);
    const weakStr = formatBpPct(breakdown.weaknessBp);
    const clanStr = formatBpPct(breakdown.sameClanBp);
    const penStr = formatBpPct(breakdown.hostilityPenaltyBp);
    const remainingAttempts = Math.max(0, battle.maxPactAttempts - battle.pactAttempts);
    const hasBondCond = factors.bondCondition !== null && factors.bondCondition.kind !== 'none';
    const canAttempt =
      leadEnemy !== undefined &&
      leadEnemy.hp > 0 &&
      factors.conditionMet &&
      remainingAttempts > 0;
    const isEnraged = battle.enemyEnrageStacks > 0;
    const chancePalette = pactChanceColor(factors.chanceBp);

    const cardBorder = isEnraged
      ? COLORS.battleCardEnragedBorder
      : canAttempt && factors.chanceBp >= 5500
        ? COLORS.battlePactReadyBorder
        : COLORS.battlePactBorder;

    gfx.fillStyle(COLORS.battlePactFill, 1);
    gfx.fillRect(cardX, cardY, cardW, cardH);
    gfx.lineStyle(isEnraged || (canAttempt && factors.chanceBp >= 5500) ? 1.6 : 1.2, cardBorder, 0.95);
    gfx.strokeRect(cardX + 0.5, cardY + 0.5, cardW - 1, cardH - 1);

    const targetLabel =
      leadEnemy !== undefined && battle.enemies.length >= 2
        ? `结契·${truncateText(getSpeciesName(leadEnemy.speciesId), 6)} · 余 ${String(remainingAttempts)}/${String(battle.maxPactAttempts)}`
        : `结契成功率 · 余 ${String(remainingAttempts)}/${String(battle.maxPactAttempts)} 次`;
    widgets.titleText
      .setPosition(cardX + 14, cardY + 13)
      .setText(targetLabel)
      .setColor(TEXT_COLORS.section)
      .setVisible(true);

    widgets.chanceText
      .setPosition(cardX + cardW - 14, cardY + 9)
      .setText(chanceStr)
      .setColor(chancePalette.text)
      .setVisible(true);

    // Visual Pact Probability Bar (0..100%) with 50% midpoint guide tick
    const barX = cardX + 14;
    const barY = cardY + 38;
    const barW = cardW - 28;
    const barH = 12;
    gfx.fillStyle(COLORS.battlePactTrack, 1);
    gfx.fillRect(barX, barY, barW, barH);
    gfx.lineStyle(1, COLORS.battleHpTrackBorder, 0.9);
    gfx.strokeRect(barX + 0.5, barY + 0.5, barW - 1, barH - 1);
    const fillRatio = Math.max(0, Math.min(1, factors.chanceBp / 10000));
    const fillW = Math.floor((barW - 2) * fillRatio);
    if (fillW > 0) {
      gfx.fillStyle(chancePalette.hex, 1);
      gfx.fillRect(barX + 1, barY + 1, fillW, barH - 2);
    }
    const midTickX = Math.floor(barX + barW / 2);
    gfx.lineStyle(1, COLORS.mapCorner, 0.85);
    gfx.lineBetween(midTickX, barY - 2, midTickX, barY + barH + 2);

    // Transparent 3-Factor Breakdown Lines
    widgets.factorRow1Text
      .setPosition(cardX + 14, cardY + 58)
      .setColor(factors.weakness > 0 ? TEXT_COLORS.logJadeBright : TEXT_COLORS.body)
      .setVisible(true);
    fitTextToWidth(
      widgets.factorRow1Text,
      `基础 ${baseStr}   ·   虚弱 ${String(factors.weakness)}/5层 (+${weakStr})`,
      barW,
    );

    widgets.factorRow2Text
      .setPosition(cardX + 14, cardY + 79)
      .setColor(isEnraged ? TEXT_COLORS.battleEnrageSoft : TEXT_COLORS.body)
      .setVisible(true);
    fitTextToWidth(
      widgets.factorRow2Text,
      `同族 ${String(factors.sameClanCount)}只 (+${clanStr})   ·   敌意 ${String(factors.hostility)} (-${penStr})`,
      barW,
    );

    // Condition / Enrage / Decision Advice Line
    let statusLine: string;
    let statusColor: string;
    if (remainingAttempts <= 0) {
      statusLine = isEnraged
        ? `🔥 激怒×${String(battle.enemyEnrageStacks)} · 本场结契次数已耗尽，请直接击破`
        : '本场结契次数已耗尽，请直接击破敌兽';
      statusColor = isEnraged ? TEXT_COLORS.battleEnrage : TEXT_COLORS.muted;
    } else if (hasBondCond && !factors.conditionMet) {
      statusLine = `✗ 前置条件：${formatBondCondition(factors.bondCondition)}`;
      statusColor = TEXT_COLORS.battleAmber;
    } else if (isEnraged) {
      statusLine = `🔥 失败激怒×${String(battle.enemyEnrageStacks)}！攻防↑ 敌意暴涨，再抓需谨慎`;
      statusColor = TEXT_COLORS.battleEnrage;
    } else if (hasBondCond && factors.conditionMet) {
      statusLine = `✓ 条件达成：${formatBondCondition(factors.bondCondition)}`;
      statusColor = TEXT_COLORS.logJade;
    } else if (factors.chanceBp >= 5500) {
      statusLine = '✦ 概率充裕，此刻按 [P] 结契划算！';
      statusColor = TEXT_COLORS.logJade;
    } else {
      statusLine = '可先按 [K] 压制破绽或克制技叠虚弱';
      statusColor = TEXT_COLORS.battleAmberSoft;
    }

    widgets.statusText
      .setPosition(cardX + 14, cardY + 104)
      .setColor(statusColor)
      .setVisible(true);
    fitTextToWidth(widgets.statusText, statusLine, barW);

    // Bottom Action Cue Pill
    const actX = cardX + 14;
    const actY = cardY + 132;
    const actW = cardW - 28;
    const actH = 32;
    if (canAttempt) {
      const highChance = factors.chanceBp >= 5500;
      gfx.fillStyle(highChance ? COLORS.battleActionFrontFill : COLORS.battleActionBenchFill, 1);
      gfx.fillRect(actX, actY, actW, actH);
      gfx.lineStyle(1.3, highChance ? COLORS.battlePactReadyBorder : COLORS.battleCardHitBorder, 0.95);
      gfx.strokeRect(actX + 0.5, actY + 0.5, actW - 1, actH - 1);
      widgets.actionText
        .setPosition(actX + actW / 2, actY + actH / 2)
        .setText(`[P] 尝试结契 · 成功率 ${chanceStr}`)
        .setColor(highChance ? TEXT_COLORS.logJadeBright : TEXT_COLORS.battleAmber)
        .setVisible(true);
    } else {
      gfx.fillStyle(COLORS.battleActionDisabledFill, 1);
      gfx.fillRect(actX, actY, actW, actH);
      gfx.lineStyle(1, COLORS.battleCardFaintedBorder, 0.9);
      gfx.strokeRect(actX + 0.5, actY + 0.5, actW - 1, actH - 1);
      const disabledLabel =
        remainingAttempts <= 0 ? '本场结契次数已耗尽' : '[P] 需先满足前置条件方可结契';
      widgets.actionText
        .setPosition(actX + actW / 2, actY + actH / 2)
        .setText(disabledLabel)
        .setColor(TEXT_COLORS.subtle)
        .setVisible(true);
    }
  }

  private renderBattleFeedback(
    gfx: Phaser.GameObjects.Graphics,
    battle: BattleState,
    leadEnemy: CreatureInstance | undefined,
  ): void {
    const stripX = MAP_BOX_X + 18;
    const stripW = MAP_BOX_W - 36;
    const combat = this.lastStepCombat;
    const pactFailed = combat.pactOutcome !== null && !combat.pactOutcome.succeeded;

    // Line 1 (Y = 294..330, H = 36): Player action / Pact failure enrage alert + enemy front counter-attack
    const row1Y = MAP_BOX_Y + 236;
    const row1H = 36;
    gfx.fillStyle(pactFailed ? COLORS.battleEnrageBannerFill : COLORS.battleFeedbackFill, 1);
    gfx.fillRect(stripX, row1Y, stripW, row1H);
    gfx.lineStyle(
      pactFailed ? 1.8 : 1,
      pactFailed ? COLORS.battleCardEnragedBorder : COLORS.battleFeedbackBorder,
      1,
    );
    gfx.strokeRect(stripX + 0.5, row1Y + 0.5, stripW - 1, row1H - 1);
    gfx.fillStyle(
      pactFailed ? COLORS.battleCardEnragedBorder : COLORS.playerGlow,
      pactFailed ? 1 : 0.85,
    );
    gfx.fillRect(stripX + 2, row1Y + 2, pactFailed ? 5 : 3, row1H - 4);

    let line1Text = '';
    let line1Color: string = TEXT_COLORS.bodyBright;

    if (combat.fleeBlocked) {
      line1Text = '撤退受阻：镇守异兽封锁退路，必须正面迎战！';
      line1Color = TEXT_COLORS.logAlert;
    } else if (combat.ignoredReason !== null) {
      line1Text = `操作提示：${formatActionIgnored(this.runState, combat.ignoredReason)}（未消耗回合）`;
      line1Color = TEXT_COLORS.logAmber;
    } else if (pactFailed && combat.pactOutcome !== null) {
      const pctStr = formatBpPct(combat.pactOutcome.chanceBp);
      const enrageDetail = combat.pactOutcome.enraged
        ? `陷入激怒×${String(battle.enemyEnrageStacks)}（攻↑ 防↑ 敌意+20）`
        : '挣脱了结契';
      const segments: string[] = [
        `🔥 结契未果(${pctStr})！${truncateText(getSpeciesName(combat.pactOutcome.speciesId), 10)}${enrageDetail}`,
      ];
      if (combat.frontHits.length > 0) {
        const frontParts = combat.frontHits.map((hit) => {
          const dmgPart = formatHitAmount(hit.hpDamage, hit.blockedByShield);
          const relShort = formatEnemyHitRelationShort(hit.relation);
          return `#${String(hit.memberIndex + 1)} ${dmgPart}${relShort.length > 0 ? `(${relShort})` : ''}`;
        });
        segments.push(`当场反扑前锋 ${frontParts.join('、')}`);
      }
      if (combat.autoSwitches.length > 0) {
        segments.push(
          combat.autoSwitches
            .map((sw) => `#${String(sw.fromIndex + 1)}力竭→#${String(sw.toIndex + 1)}顶替`)
            .join('，'),
        );
      }
      line1Text = segments.join('  |  ');
      line1Color = TEXT_COLORS.battleEnrage;
    } else if (
      combat.playerHits.length > 0 ||
      combat.manualSwitch !== null ||
      combat.healTotal > 0 ||
      combat.weaknessApplied > 0 ||
      combat.shieldGained > 0 ||
      combat.frontHits.length > 0 ||
      combat.backRowHits.length > 0
    ) {
      const segments: string[] = [];

      const firstHit = combat.playerHits[0];
      const hasAutoSwitches = combat.autoSwitches.length > 0;
      const compactLine1 = hasAutoSwitches || combat.frontHits.length > 1;
      if (firstHit !== undefined) {
        const targetEnemy = battle.enemies.find((e) => e.uid === firstHit.targetUid);
        const targetName = truncateText(
          targetEnemy !== undefined ? getSpeciesName(targetEnemy.speciesId) : '敌兽',
          compactLine1 ? 10 : 12,
        );
        const actorTag = firstHit.actorIndex >= 0 ? `#${String(firstHit.actorIndex + 1)}` : '';
        const verb = truncateText(getSkillName(firstHit.skillId), 6);
        const dmgPart = formatHitAmount(firstHit.hpDamage, firstHit.blockedByShield);
        const relText = compactLine1
          ? formatRelationShort(firstHit.relation)
          : formatRelationDetail(firstHit.relation);
        const relParen = relText.length > 0 ? `(${relText})` : '';
        const breakSuffix = firstHit.shieldBroken ? '·破盾!' : '';
        const weakSuffix =
          combat.weaknessApplied > 0 ? `·虚弱+${String(combat.weaknessApplied)}` : '';
        segments.push(
          `我方${actorTag}${verb}→${targetName} ${dmgPart}${relParen}${breakSuffix}${weakSuffix}`,
        );
      } else if (combat.manualSwitch !== null) {
        const switchedTo = this.runState.party.members[combat.manualSwitch.toIndex];
        const toName = truncateText(
          switchedTo !== undefined ? getSpeciesName(switchedTo.speciesId) : '异兽',
          10,
        );
        segments.push(
          `换人：#${String(combat.manualSwitch.toIndex + 1)} ${toName} 任前锋(耗回合)`,
        );
      } else if (combat.pactOutcome === null) {
        if (combat.healTotal > 0) {
          const weakSuffix =
            combat.weaknessApplied > 0
              ? `·敌虚弱+${String(combat.weaknessApplied)}→${String(combat.weaknessTotal)}层`
              : '';
          segments.push(`我方施展回血技(+${String(combat.healTotal)}HP)${weakSuffix}`);
        } else if (combat.weaknessApplied > 0) {
          const shieldPrefix =
            combat.shieldGained > 0 ? `护盾+${String(combat.shieldGained)}·` : '';
          segments.push(
            `我方${shieldPrefix}压制破绽(敌虚弱+${String(combat.weaknessApplied)}→${String(combat.weaknessTotal)}层)`,
          );
        } else if (combat.shieldGained > 0) {
          segments.push(`我方稳固阵势(护盾+${String(combat.shieldGained)})`);
        } else if (combat.frontHits.length > 0 || combat.backRowHits.length > 0) {
          if (hasAutoSwitches) {
            segments.push('我方前锋先手遭击倒，未及出手');
          } else {
            const castDef =
              combat.castSkillId !== null ? SKILL_DEF_BY_ID.get(combat.castSkillId) : undefined;
            if (castDef?.effect === 'heal') {
              segments.push(`我方施展${truncateText(castDef.name, 6)}(气血已满)`);
            } else if (castDef?.effect === 'apply_weakness') {
              segments.push(`我方施展${truncateText(castDef.name, 6)}(敌虚弱已满层)`);
            } else if (castDef?.effect === 'shield') {
              segments.push('我方稳固阵势(护盾生效)');
            }
          }
        }
      }

      if (combat.frontHits.length > 0) {
        const frontParts = combat.frontHits.map((hit) => {
          const dmgPart = formatHitAmount(hit.hpDamage, hit.blockedByShield);
          const relShort = formatEnemyHitRelationShort(hit.relation);
          const relSuffix = relShort.length > 0 ? `(${relShort})` : '';
          return `#${String(hit.memberIndex + 1)} ${dmgPart}${relSuffix}`;
        });
        segments.push(`敌反击前锋 ${frontParts.join('、')}`);
      }

      if (hasAutoSwitches) {
        const switchParts = combat.autoSwitches.map(
          (sw) => `#${String(sw.fromIndex + 1)}力竭→#${String(sw.toIndex + 1)}顶替`,
        );
        segments.push(switchParts.join('，'));
      }

      line1Text = segments.join('  |  ');
      if (hasAutoSwitches) {
        line1Color = TEXT_COLORS.logAlert;
      } else if (
        firstHit?.relation === 'advantage' ||
        (firstHit === undefined &&
          combat.manualSwitch === null &&
          (combat.healTotal > 0 || combat.shieldGained > 0 || combat.weaknessApplied > 0))
      ) {
        line1Color = TEXT_COLORS.logJadeBright;
      }
    } else {
      const activeIdx = this.runState.party.activeIndex;
      const activeMember = this.runState.party.members[activeIdx];
      const entryVerb =
        battle.isBoss
          ? '镇守现身'
          : this.lastEncounterInitiatedBy === 'enemy'
            ? '遭敌追袭'
            : '迎面遭遇';
      const enemyLabel =
        leadEnemy !== undefined
          ? `${truncateText(getSpeciesName(leadEnemy.speciesId), 12)}（${ELEMENT_LABELS[leadEnemy.element]}/${CLAN_LABELS[leadEnemy.clan]}）`
          : '野生异兽';
      const activeLabel =
        activeMember !== undefined
          ? `#${String(activeIdx + 1)} ${truncateText(getSpeciesName(activeMember.speciesId), 10)}`
          : '前锋';
      const slot2Prompt = hasActiveSlot2Skill(activeMember) ? ' / [L]秘技' : '';
      line1Text = `${entryVerb}：${enemyLabel}  ·  ${activeLabel} 迎战，可 [J]强攻 / [K]压制${slot2Prompt} / [P]结契`;
    }

    if (this.battleFeedbackPrimaryText !== null) {
      this.battleFeedbackPrimaryText
        .setPosition(MAP_BOX_X + 32, row1Y + row1H / 2)
        .setFontStyle(pactFailed ? 'bold' : 'normal')
        .setColor(line1Color)
        .setVisible(true);
      fitTextToWidth(this.battleFeedbackPrimaryText, line1Text, stripW - 28);
    }

    // Line 2 (Y = 336..372, H = 36): Priority 1 Back-Row Splash -> 2 Enrage Consequence -> 3 Weakness Gain -> 4 Tip
    const row2Y = MAP_BOX_Y + 278;
    const row2H = 36;
    const hasBackHits = combat.backRowHits.length > 0;

    if (hasBackHits) {
      gfx.fillStyle(COLORS.battleBackAlertFill, 1);
      gfx.fillRect(stripX, row2Y, stripW, row2H);
      gfx.lineStyle(1.8, COLORS.battleCardHitBorder, 1);
      gfx.strokeRect(stripX + 0.9, row2Y + 0.9, stripW - 1.8, row2H - 1.8);
      gfx.fillStyle(COLORS.battleCardHitBorder, 1);
      gfx.fillRect(stripX + 2, row2Y + 2, 5, row2H - 4);

      const parts = combat.backRowHits.map((hit) => {
        const dmg = formatHitAmount(hit.hpDamage, hit.blockedByShield);
        const relShort = formatEnemyHitRelationShort(hit.relation);
        const relTag = relShort.length > 0 ? `(${relShort})` : '';
        const faintTag = hit.fainted ? '[力竭]' : '';
        return `#${String(hit.memberIndex + 1)} ${truncateText(getSpeciesName(hit.member.speciesId), 10)} ${dmg}${relTag}${faintTag}`;
      });
      if (this.battleFeedbackSecondaryText !== null) {
        this.battleFeedbackSecondaryText
          .setPosition(MAP_BOX_X + 34, row2Y + row2H / 2)
          .setFontSize('13px')
          .setFontStyle('bold')
          .setColor(TEXT_COLORS.battleAmber)
          .setVisible(true);
        fitTextToWidth(
          this.battleFeedbackSecondaryText,
          `⚠ 后援波及(60%)：${parts.join('   ')}`,
          stripW - 30,
        );
      }
    } else if (pactFailed && combat.pactOutcome?.enraged === true) {
      gfx.fillStyle(COLORS.battleEnrageBannerFill, 0.92);
      gfx.fillRect(stripX, row2Y, stripW, row2H);
      gfx.lineStyle(1.4, COLORS.battleCardEnragedBorder, 0.95);
      gfx.strokeRect(stripX + 0.7, row2Y + 0.7, stripW - 1.4, row2H - 1.4);
      gfx.fillStyle(COLORS.battleCardEnragedBorder, 0.95);
      gfx.fillRect(stripX + 2, row2Y + 2, 4, row2H - 4);

      const rem = Math.max(0, battle.maxPactAttempts - battle.pactAttempts);
      const targetFactors = this.resolvePactFactorsForTarget(battle, leadEnemy);
      const nextPctStr = formatBpPct(targetFactors.chanceBp);
      const advice =
        rem > 0
          ? `余 ${String(rem)} 次，可先 [K] 叠虚弱或直接击破`
          : '本场结契次数已耗尽，请直接击破';
      if (this.battleFeedbackSecondaryText !== null) {
        this.battleFeedbackSecondaryText
          .setPosition(MAP_BOX_X + 34, row2Y + row2H / 2)
          .setFontSize('12px')
          .setFontStyle('bold')
          .setColor(TEXT_COLORS.battleEnrageSoft)
          .setVisible(true);
        fitTextToWidth(
          this.battleFeedbackSecondaryText,
          `🔥 激怒后果：敌兽攻+25%/防+15%、敌意+20 至 ${String(targetFactors.hostility)}（当前结契率 ${nextPctStr} · ${advice}）`,
          stripW - 30,
        );
      }
    } else if (combat.weaknessApplied > 0) {
      gfx.fillStyle(COLORS.battleWeakBannerFill, 1);
      gfx.fillRect(stripX, row2Y, stripW, row2H);
      gfx.lineStyle(1.3, COLORS.battlePactReadyBorder, 0.95);
      gfx.strokeRect(stripX + 0.65, row2Y + 0.65, stripW - 1.3, row2H - 1.3);
      gfx.fillStyle(COLORS.battlePactReadyBorder, 0.95);
      gfx.fillRect(stripX + 2, row2Y + 2, 4, row2H - 4);

      const targetFactors = this.resolvePactFactorsForTarget(battle, leadEnemy);
      const nextPctStr = formatBpPct(targetFactors.chanceBp);
      const canPactNow =
        targetFactors.conditionMet && battle.pactAttempts < battle.maxPactAttempts;
      const pactTail = canPactNow
        ? '可按 [P] 尝试结契'
        : battle.pactAttempts >= battle.maxPactAttempts
          ? '本场结契次数已耗尽'
          : '需先满足前置条件方可结契';
      if (this.battleFeedbackSecondaryText !== null) {
        this.battleFeedbackSecondaryText
          .setPosition(MAP_BOX_X + 34, row2Y + row2H / 2)
          .setFontSize('12px')
          .setFontStyle('bold')
          .setColor(TEXT_COLORS.logJadeBright)
          .setVisible(true);
        fitTextToWidth(
          this.battleFeedbackSecondaryText,
          `✦ 虚弱叠加 +${String(combat.weaknessApplied)}（共 ${String(combat.weaknessTotal)}/5 层）→ 结契成功率已升至 ${nextPctStr}（${pactTail}）`,
          stripW - 30,
        );
      }
    } else {
      gfx.fillStyle(COLORS.battleFeedbackHintFill, 1);
      gfx.fillRect(stripX, row2Y, stripW, row2H);
      gfx.lineStyle(1, COLORS.battleFeedbackHintBorder, 1);
      gfx.strokeRect(stripX + 0.5, row2Y + 0.5, stripW - 1, row2H - 1);
      gfx.fillStyle(COLORS.mapCorner, 0.7);
      gfx.fillRect(stripX + 2, row2Y + 2, 3, row2H - 4);

      if (this.battleFeedbackSecondaryText !== null) {
        this.battleFeedbackSecondaryText
          .setPosition(MAP_BOX_X + 34, row2Y + row2H / 2)
          .setFontSize('12px')
          .setFontStyle('normal')
          .setColor(TEXT_COLORS.footer)
          .setVisible(true);
        fitTextToWidth(
          this.battleFeedbackSecondaryText,
          '五行：金>木>土>水>火>金 (1.35×/0.75×)  ·  [K] 压制叠虚弱  ·  [P] 结契  ·  前锋 100% / 后援 60%',
          stripW - 30,
        );
      }
    }
  }

  private renderBattlePartyCards(
    gfx: Phaser.GameObjects.Graphics,
    leadEnemy: CreatureInstance | undefined,
  ): void {
    const { party } = this.runState;
    const combat = this.lastStepCombat;

    const cardW = 286;
    const cardH = 194;
    const gap = 15;
    const startX = MAP_BOX_X + 18;
    const cardY = MAP_BOX_Y + 324;

    for (let i = 0; i < MAX_PARTY_SLOTS; i += 1) {
      const widgets = this.battlePartyCards[i];
      const member = party.members[i];
      if (widgets === undefined) {
        continue;
      }
      if (member === undefined) {
        widgets.roleText.setVisible(false);
        widgets.hitPillText.setVisible(false);
        widgets.nameText.setVisible(false);
        widgets.elementText.setVisible(false);
        widgets.matchupText.setVisible(false);
        widgets.statusHitText.setVisible(false);
        widgets.statsText.setVisible(false);
        widgets.actionText.setVisible(false);
        continue;
      }

      const cardX = startX + i * (cardW + gap);
      const isFainted = member.hp <= 0;
      const isActiveFront = i === party.activeIndex && !isFainted;
      const backHit = combat.backRowHitByUid.get(member.uid);
      const frontHit = combat.frontHitByUid.get(member.uid);
      const highlightBackHit = !isActiveFront && backHit !== undefined;

      const cardFill = isActiveFront
        ? COLORS.battleCardActiveFill
        : highlightBackHit
          ? COLORS.battleCardHitFill
          : isFainted
            ? COLORS.battleCardFaintedFill
            : COLORS.battleCardFill;
      const headerFill = isActiveFront
        ? COLORS.battleCardActiveHeader
        : highlightBackHit
          ? COLORS.battleCardHitHeader
          : isFainted
            ? COLORS.battleFeedbackHintFill
            : COLORS.battleCardBenchHeader;
      const borderColor = isActiveFront
        ? COLORS.battleCardActiveBorder
        : highlightBackHit
          ? COLORS.battleCardHitBorder
          : isFainted
            ? COLORS.battleCardFaintedBorder
            : COLORS.battleCardBorder;
      const borderW = isActiveFront || highlightBackHit ? 2 : 1;

      gfx.fillStyle(cardFill, 1);
      gfx.fillRect(cardX, cardY, cardW, cardH);
      gfx.fillStyle(headerFill, 1);
      gfx.fillRect(cardX + 1, cardY + 1, cardW - 2, 30);
      gfx.lineStyle(borderW, borderColor, 0.98);
      gfx.strokeRect(
        cardX + borderW / 2,
        cardY + borderW / 2,
        cardW - borderW,
        cardH - borderW,
      );

      // Top Role Bar
      const slotNum = String(i + 1);
      let roleLabel: string;
      let roleColor: string;
      if (isActiveFront) {
        roleLabel = `★ [${slotNum}] 前锋 · 主战（承伤 100%）`;
        roleColor = TEXT_COLORS.logJade;
      } else if (isFainted) {
        roleLabel = `[${slotNum}] 已力竭`;
        roleColor = TEXT_COLORS.subtle;
      } else {
        roleLabel = `[${slotNum}] 后援 · 承伤 60%`;
        roleColor = highlightBackHit ? TEXT_COLORS.battleAmber : TEXT_COLORS.logNormal;
      }
      widgets.roleText
        .setPosition(cardX + 12, cardY + 16)
        .setText(roleLabel)
        .setColor(roleColor)
        .setVisible(true);

      if (highlightBackHit && backHit !== undefined) {
        widgets.hitPillText
          .setPosition(cardX + cardW - 10, cardY + 16)
          .setText(`⚠ ${formatHitAmount(backHit.hpDamage, backHit.blockedByShield)}`)
          .setColor(TEXT_COLORS.battleAmber)
          .setVisible(true);
      } else {
        widgets.hitPillText.setVisible(false);
      }

      // Species + Element/Clan (+ 同族 indicator when boosting Pact odds!)
      widgets.nameText
        .setPosition(cardX + 12, cardY + 42)
        .setText(truncateText(getSpeciesName(member.speciesId), 10))
        .setColor(isFainted ? TEXT_COLORS.subtle : TEXT_COLORS.title)
        .setVisible(true);

      const sameClanBonus =
        !isFainted && leadEnemy !== undefined && member.clan === leadEnemy.clan;
      const clanLabel = sameClanBonus
        ? `${ELEMENT_LABELS[member.element]}·${CLAN_LABELS[member.clan]} 同族+8%`
        : `${ELEMENT_LABELS[member.element]} · ${CLAN_LABELS[member.clan]}`;
      widgets.elementText
        .setPosition(cardX + cardW - 12, cardY + 44)
        .setText(clanLabel)
        .setColor(
          isFainted
            ? TEXT_COLORS.subtle
            : sameClanBonus
              ? TEXT_COLORS.logJade
              : ELEMENT_TEXT_COLORS[member.element],
        )
        .setVisible(true);

      // Live WuXing Matchup Tag vs Lead Living Enemy + Per-Card Hit Callout
      if (leadEnemy !== undefined && !isFainted) {
        const relation = resolveWuXingMatchup(member.element, leadEnemy.element);
        const matchupLabel =
          relation === 'advantage'
            ? '克制 1.35× ▲'
            : relation === 'disadvantage'
              ? '被克 0.75× ▼'
              : '均势 1.0×';
        const matchupColor =
          relation === 'advantage'
            ? TEXT_COLORS.logJade
            : relation === 'disadvantage'
              ? TEXT_COLORS.logDanger
              : TEXT_COLORS.muted;
        widgets.matchupText
          .setPosition(cardX + 12, cardY + 69)
          .setText(matchupLabel)
          .setColor(matchupColor)
          .setVisible(true);
      } else {
        widgets.matchupText
          .setPosition(cardX + 12, cardY + 69)
          .setText(isFainted ? '已退出战阵' : '五行待定')
          .setColor(TEXT_COLORS.subtle)
          .setVisible(true);
      }

      if (backHit !== undefined) {
        const hitStr =
          frontHit !== undefined
            ? `⚠ 后${formatHitAmount(backHit.hpDamage, backHit.blockedByShield)} 前${formatHitAmount(frontHit.hpDamage, frontHit.blockedByShield)}`
            : `⚠ 后援受击 ${formatHitAmount(backHit.hpDamage, backHit.blockedByShield)}`;
        widgets.statusHitText
          .setPosition(cardX + cardW - 12, cardY + 70)
          .setText(hitStr)
          .setColor(TEXT_COLORS.battleAmber)
          .setVisible(true);
        const tagW = Math.ceil(widgets.statusHitText.width) + 10;
        const tagX = cardX + cardW - 7 - tagW;
        const tagY = cardY + 66;
        gfx.fillStyle(COLORS.battleBackAlertFill, 0.95);
        gfx.fillRect(tagX, tagY, tagW, 19);
        gfx.lineStyle(1, COLORS.battleCardHitBorder, 0.9);
        gfx.strokeRect(tagX + 0.5, tagY + 0.5, tagW - 1, 18);
      } else if (frontHit !== undefined) {
        widgets.statusHitText
          .setPosition(cardX + cardW - 12, cardY + 70)
          .setText(`前锋受击 ${formatHitAmount(frontHit.hpDamage, frontHit.blockedByShield)}`)
          .setColor(TEXT_COLORS.logDanger)
          .setVisible(true);
      } else {
        widgets.statusHitText.setVisible(false);
      }

      // HP Bar
      const barX = cardX + 12;
      const barY = cardY + 96;
      const barW = cardW - 24;
      const barH = 12;
      gfx.fillStyle(COLORS.battleHpTrack, 1);
      gfx.fillRect(barX, barY, barW, barH);
      gfx.lineStyle(1, COLORS.battleHpTrackBorder, 0.9);
      gfx.strokeRect(barX + 0.5, barY + 0.5, barW - 1, barH - 1);
      const hpRatio = member.maxHp > 0 ? Math.max(0, Math.min(1, member.hp / member.maxHp)) : 0;
      const hpFillW = Math.floor((barW - 2) * hpRatio);
      if (hpFillW > 0) {
        gfx.fillStyle(partyHpBarColor(member.hp, member.maxHp), 1);
        gfx.fillRect(barX + 1, barY + 1, hpFillW, barH - 2);
      }

      if (member.shield > 0) {
        const shY = cardY + 111;
        gfx.fillStyle(COLORS.battleShieldTrack, 1);
        gfx.fillRect(barX, shY, barW, 4);
        const shRatio = Math.max(0, Math.min(1, member.shield / Math.max(20, member.maxHp)));
        gfx.fillStyle(COLORS.battleShieldFill, 1);
        gfx.fillRect(barX, shY, Math.max(3, Math.floor(barW * shRatio)), 4);
      }

      // Exact HP + Charge + ATK/DEF + Level readout
      const shieldSuffix = member.shield > 0 ? ` 盾${String(member.shield)}` : '';
      widgets.statsText
        .setPosition(cardX + 12, cardY + 120)
        .setColor(isFainted ? TEXT_COLORS.subtle : TEXT_COLORS.body)
        .setVisible(true);
      fitTextToWidth(
        widgets.statsText,
        `HP ${String(member.hp)}/${String(member.maxHp)} · 充${String(member.charge)}/${String(member.maxCharge)} · 攻${String(member.atk)} 防${String(member.def)} 速${String(member.spd)}${shieldSuffix}`,
        cardW - 24,
      );

      // Bottom Action Cue Pill
      const actX = cardX + 12;
      const actW = cardW - 24;
      if (isActiveFront) {
        const activePrompts: string[] = [];
        const keyLabels = ['J', 'K', 'L'] as const;
        if (member.skillIds.length === 0) {
          activePrompts.push('[J]强攻', '[K]压制(虚+1)');
        } else {
          for (
            let slot = 0;
            slot < Math.min(member.skillIds.length, keyLabels.length);
            slot += 1
          ) {
            const skillId = member.skillIds[slot];
            const keyLabel = keyLabels[slot];
            if (skillId === undefined || keyLabel === undefined) {
              continue;
            }
            const def = SKILL_DEF_BY_ID.get(skillId);
            if (def !== undefined && def.trigger !== 'active') {
              continue;
            }
            activePrompts.push(
              `[${keyLabel}]${formatSkillCompactTag(skillId, member, this.runState.battle?.skillCooldowns ?? {})}`,
            );
          }
          if (activePrompts.length === 0) {
            activePrompts.push('[J]基础击');
          }
        }

        const useTwoLines = activePrompts.length >= 3;
        const actY = useTwoLines ? cardY + 146 : cardY + 150;
        const actH = useTwoLines ? 38 : 30;
        gfx.fillStyle(COLORS.battleActionFrontFill, 1);
        gfx.fillRect(actX, actY, actW, actH);
        gfx.lineStyle(1.2, COLORS.battleCardActiveBorder, 0.95);
        gfx.strokeRect(actX + 0.5, actY + 0.5, actW - 1, actH - 1);

        widgets.actionText
          .setPosition(cardX + cardW / 2, actY + actH / 2)
          .setFontSize('11px')
          .setAlign('center')
          .setColor(TEXT_COLORS.logJadeBright)
          .setFontStyle('bold')
          .setVisible(true);

        if (useTwoLines) {
          const line1Raw = `${activePrompts[0] ?? ''} · ${activePrompts[1] ?? ''}`;
          const line2Raw = activePrompts[2] ?? '';
          fitTextToWidth(widgets.actionText, line1Raw, actW - 12);
          const fittedLine1 = widgets.actionText.text;
          fitTextToWidth(widgets.actionText, line2Raw, actW - 12);
          const fittedLine2 = widgets.actionText.text;
          widgets.actionText.setText(`${fittedLine1}\n${fittedLine2}`);
        } else {
          const frontCue =
            activePrompts.length === 1
              ? `[Space / ${activePrompts[0]?.slice(1) ?? 'J]基础击'}`
              : activePrompts.join(' · ');
          fitTextToWidth(widgets.actionText, frontCue, actW - 12);
        }
      } else if (!isFainted) {
        const actY = cardY + 150;
        const actH = 30;
        gfx.fillStyle(COLORS.battleActionBenchFill, 1);
        gfx.fillRect(actX, actY, actW, actH);
        gfx.lineStyle(
          1,
          highlightBackHit ? COLORS.battleCardHitBorder : COLORS.battleIntentFrontBorder,
          0.9,
        );
        gfx.strokeRect(actX + 0.5, actY + 0.5, actW - 1, actH - 1);
        widgets.actionText
          .setPosition(cardX + cardW / 2, actY + actH / 2)
          .setFontSize('12px')
          .setAlign('center')
          .setText(`[${slotNum}] 换入前锋（消耗回合）`)
          .setColor(highlightBackHit ? TEXT_COLORS.battleAmber : TEXT_COLORS.body)
          .setFontStyle('normal')
          .setVisible(true);
      } else {
        const actY = cardY + 150;
        const actH = 30;
        gfx.fillStyle(COLORS.battleActionDisabledFill, 1);
        gfx.fillRect(actX, actY, actW, actH);
        gfx.lineStyle(1, COLORS.battleCardFaintedBorder, 0.9);
        gfx.strokeRect(actX + 0.5, actY + 0.5, actW - 1, actH - 1);
        widgets.actionText
          .setPosition(cardX + cardW / 2, actY + actH / 2)
          .setFontSize('12px')
          .setAlign('center')
          .setText('不可出战')
          .setColor(TEXT_COLORS.subtle)
          .setFontStyle('normal')
          .setVisible(true);
      }
    }
  }

  private setSettlementVisible(visible: boolean): void {
    const w = this.settlementWidgets;
    if (w === null) {
      return;
    }
    w.titleText.setVisible(visible);
    w.subtitleText.setVisible(visible);
    w.statsLeftText.setVisible(visible);
    w.statsRightText.setVisible(visible);
    w.codexTitleText.setVisible(visible);
    w.codexBodyText.setVisible(visible);
    w.ctaText.setVisible(visible);
  }

  private renderSettlementOverlay(): void {
    const gfx = this.settlementGraphics;
    const w = this.settlementWidgets;
    if (gfx === null || w === null) {
      return;
    }
    gfx.clear();

    const { phase, stats, codex, relics } = this.runState;
    if (phase !== 'victory' && phase !== 'gameover') {
      this.setSettlementVisible(false);
      return;
    }

    const isVictory = phase === 'victory';
    const borderColor = isVictory ? COLORS.bannerBorderVictory : COLORS.bannerBorderGameover;
    const accentTextColor = isVictory ? TEXT_COLORS.logJade : TEXT_COLORS.logAlert;

    // Dimmed full-viewport veil
    gfx.fillStyle(COLORS.unexplored, 0.8);
    gfx.fillRect(MAP_BOX_X, MAP_BOX_Y, MAP_BOX_W, MAP_BOX_H);

    // Ceremonial centered Settlement Card (680 x 416)
    const panelW = 680;
    const panelH = 416;
    const panelX = Math.floor(MAP_BOX_X + (MAP_BOX_W - panelW) / 2);
    const panelY = MAP_BOX_Y + 86;

    gfx.fillStyle(COLORS.settlementFill, 0.98);
    gfx.fillRect(panelX, panelY, panelW, panelH);
    gfx.lineStyle(2, borderColor, 0.98);
    gfx.strokeRect(panelX + 1, panelY + 1, panelW - 2, panelH - 2);
    gfx.fillStyle(borderColor, 0.95);
    gfx.fillRect(panelX + 2, panelY + 2, panelW - 4, 4);

    // Stats Box
    gfx.fillStyle(COLORS.settlementSubFill, 1);
    gfx.fillRect(panelX + 28, panelY + 102, panelW - 56, 126);
    gfx.lineStyle(1, COLORS.battleArenaDivider, 1);
    gfx.strokeRect(panelX + 28.5, panelY + 102.5, panelW - 57, 125);

    // Codex Persistence Box
    gfx.fillStyle(COLORS.settlementSubFill, 1);
    gfx.fillRect(panelX + 28, panelY + 238, panelW - 56, 102);
    gfx.lineStyle(1, COLORS.battlePactReadyBorder, 0.65);
    gfx.strokeRect(panelX + 28.5, panelY + 238.5, panelW - 57, 101);

    // CTA Pill
    const ctaW = 360;
    const ctaH = 38;
    const ctaX = Math.floor(panelX + (panelW - ctaW) / 2);
    const ctaY = panelY + 353;
    gfx.fillStyle(isVictory ? COLORS.battleActionFrontFill : COLORS.battleEnrageBannerFill, 1);
    gfx.fillRect(ctaX, ctaY, ctaW, ctaH);
    gfx.lineStyle(1.4, borderColor, 0.95);
    gfx.strokeRect(ctaX + 0.7, ctaY + 0.7, ctaW - 1.4, ctaH - 1.4);

    w.titleText
      .setText(isVictory ? '【夜墟踏破 · 凯旋归庭】' : '【夜行陨落 · 归返地面】')
      .setColor(accentTextColor)
      .setVisible(true);

    const subLine = isVictory
      ? `已踏破全部 ${String(this.runState.maxFloors)} 层夜墟遗迹，满载兽谱荣归地面。`
      : `止步第 ${String(stats.deathFloor ?? this.runState.floor)} 层 · 陨落于 ${truncateText(getSpeciesName(stats.deathCause ?? '未知异兽'), 12)} 之手（兽谱已妥善留存）`;
    w.subtitleText.setText(subLine).setColor(TEXT_COLORS.body).setVisible(true);

    w.statsLeftText
      .setText(
        [
          `深入层数：${String(stats.maxFloorReached)} / ${String(this.runState.maxFloors)} 层`,
          `胜场解围：${String(stats.battlesWon)} 场`,
          `结契战绩：${String(stats.pactsSucceeded)} / ${String(stats.pactsAttempted)} 次`,
          `总输出伤：${String(stats.damageDealt)} 点`,
        ].join('\n'),
      )
      .setVisible(true);

    w.statsRightText
      .setText(
        [
          `行走步数：${String(stats.stepsTaken)} 步`,
          `撤退避战：${String(stats.encountersAvoided)} 次`,
          `持有遗物：${String(relics.length)} 件`,
          `承伤折损：${String(stats.damageTaken)} 点（力竭 ${String(stats.creaturesLost)} 次）`,
        ].join('\n'),
      )
      .setVisible(true);

    const bonusPctStr = (codex.globalBonusBp / 100).toFixed(1);
    w.codexTitleText
      .setText(
        `兽谱留存 · 已收录 ${String(codex.pactedSpeciesCount)} / ${String(codex.totalSpeciesCount)} 种（全局加成 +${bonusPctStr}%）`,
      )
      .setVisible(true);

    const newPactList =
      stats.newlyPactedSpeciesIds.length > 0
        ? stats.newlyPactedSpeciesIds.map((id) => getSpeciesName(id)).join('、')
        : '本局暂无新种入谱（可在战斗中用 [K] 叠虚弱后按 [P] 结契）';
    const relicList =
      relics.length > 0 ? relics.map((r) => getRelicName(r.id)).join('、') : '本局未启封遗物';
    const codexMaxW = panelW - 88;
    w.codexBodyText.setVisible(true);
    fitTextToWidth(w.codexBodyText, `本局新入谱：${newPactList}`, codexMaxW);
    const fittedLine1 = w.codexBodyText.text;
    fitTextToWidth(w.codexBodyText, `本局遗物录：${relicList}`, codexMaxW);
    const fittedLine2 = w.codexBodyText.text;
    w.codexBodyText.setText(`${fittedLine1}\n${fittedLine2}`);

    w.ctaText
      .setText('[R] 携带兽谱开启下一夜下潜')
      .setColor(isVictory ? TEXT_COLORS.logJadeBright : TEXT_COLORS.battleAmber)
      .setVisible(true);
  }

  private renderFooterBar(): void {
    if (this.footerText === null) {
      return;
    }
    const { phase, battle } = this.runState;
    if (phase === 'battle' && battle !== null) {
      const activeMember = this.runState.party.members[this.runState.party.activeIndex];
      const slot2Hint = hasActiveSlot2Skill(activeMember) ? '  ·  [L] 秘技' : '';
      const battleFooter = battle.isBoss
        ? `镇守战 · Space/J：强攻  ·  K：压制${slot2Hint}  ·  P：尝试结契  ·  1/2/3：换人(耗回合)  ·  R：重开`
        : `遭遇战 · Space/J：强攻  ·  K：压制${slot2Hint}  ·  P：尝试结契  ·  1/2/3：换人(耗回合)  ·  F：撤退  ·  R：重开`;
      this.footerText.setColor(TEXT_COLORS.battleAmberSoft);
      fitTextToWidth(this.footerText, battleFooter, CANVAS_WIDTH - 40);
      return;
    }

    if (phase === 'victory' || phase === 'gameover') {
      this.footerText.setText('本局已结 · 兽谱已留存 · 按 [R] 开启下一夜下潜');
      this.footerText.setColor(
        phase === 'victory' ? TEXT_COLORS.logJade : TEXT_COLORS.logAlert,
      );
      return;
    }

    this.footerText.setText(
      'WASD / 方向键：移动   ·   Space：等待一回合   ·   E / Enter：互动/下楼   ·   1/2/3：切换主战   ·   R：重开',
    );
    this.footerText.setColor(TEXT_COLORS.footer);
  }
}

const config: Phaser.Types.Core.GameConfig = {
  type: Phaser.AUTO,
  parent: 'app',
  width: CANVAS_WIDTH,
  height: CANVAS_HEIGHT,
  backgroundColor: COLORS.bgCanvas,
  scale: {
    mode: Phaser.Scale.FIT,
    autoCenter: Phaser.Scale.CENTER_BOTH,
  },
  scene: [ExploreScene],
};

new Phaser.Game(config);
