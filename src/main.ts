import Phaser from 'phaser';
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
  type Point,
  type RunPhase,
  type RunState,
  type SimEvent,
  type StarterCreatureSpec,
  type TileKind,
  type WuXingRelation,
} from './sim/index';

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

const DEFAULT_STARTER_PARTY: readonly StarterCreatureSpec[] = [
  { speciesId: 'starter_echo' },
  { speciesId: 'starter_corrode' },
  { speciesId: 'starter_ember' },
];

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
  readonly hpDamage: number;
  readonly blockedByShield: number;
  readonly relation: WuXingRelation;
  readonly shieldBroken: boolean;
}

interface SwitchRecord {
  readonly fromIndex: number;
  readonly toIndex: number;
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

function analyzeLastStepCombat(state: RunState, initialFrontIndex: number): StepCombatAnalysis {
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
  let seenEnemyAttack = false;
  let manualSwitch: SwitchRecord | null = null;
  const autoSwitches: SwitchRecord[] = [];
  let ignoredReason: string | null = null;
  let fleeBlocked = false;

  for (let i = 0; i < state.lastEvents.length; i += 1) {
    const event = state.lastEvents[i];
    if (event === undefined) {
      continue;
    }
    if (event.type === 'active_switched') {
      if (!seenEnemyAttack) {
        manualSwitch = { fromIndex: event.fromIndex, toIndex: event.toIndex };
      } else {
        autoSwitches.push({ fromIndex: event.fromIndex, toIndex: event.toIndex });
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
    if (event.type !== 'attack_resolved') {
      continue;
    }

    const targetPartyIdx = state.party.members.findIndex((m) => m.uid === event.targetUid);
    if (targetPartyIdx !== -1) {
      seenEnemyAttack = true;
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
        hpDamage: event.damage,
        blockedByShield: event.blockedByShield,
        relation: event.relation,
        shieldBroken: brokenShieldUids.has(event.targetUid),
      });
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
  };
}

function resolveInitialSeed(): number {
  if (typeof window === 'undefined') {
    return DEFAULT_SEED;
  }
  const params = new URLSearchParams(window.location.search);
  const raw = params.get('seed');
  if (raw === null) {
    return DEFAULT_SEED;
  }
  const trimmed = raw.trim();
  if (!/^-?\d+$/.test(trimmed)) {
    return DEFAULT_SEED;
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed)) {
    return DEFAULT_SEED;
  }
  return parsed;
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
      if (state.phase === 'battle' && state.battle?.isBoss === true) {
        return '激战镇守中：[Space/J] 出招 · [1-3] 换人';
      }
      return '激战中：[Space/J] 出招 · [1-3] 换人 · [F] 撤退';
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
    case 'target_index_out_of_bounds':
      return '目标敌兽栏位不可用';
    case 'no_living_enemy':
    case 'target_fainted':
      return '目标敌兽已倒下';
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
  private eventLog: LogEntry[] = [];
  private chasingTrails = new Map<string, Point[]>();
  private lastEncounterInitiatedBy: 'player' | 'enemy' | null = null;
  private lastStepCombat: StepCombatAnalysis;

  private mapGraphics: Phaser.GameObjects.Graphics | null = null;
  private overlayGraphics: Phaser.GameObjects.Graphics | null = null;
  private legendGraphics: Phaser.GameObjects.Graphics | null = null;
  private battleGraphics: Phaser.GameObjects.Graphics | null = null;

  private headerStatusText: Phaser.GameObjects.Text | null = null;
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
  private battleFeedbackPrimaryText: Phaser.GameObjects.Text | null = null;
  private battleFeedbackSecondaryText: Phaser.GameObjects.Text | null = null;
  private battlePartyCards: PartyCardWidgets[] = [];
  private battleActionHintText: Phaser.GameObjects.Text | null = null;

  private footerText: Phaser.GameObjects.Text | null = null;

  constructor() {
    super({ key: 'ExploreScene' });
    this.runState = createRun(resolveInitialSeed(), {
      starterParty: DEFAULT_STARTER_PARTY,
    });
    this.lastStepCombat = analyzeLastStepCombat(this.runState, this.runState.party.activeIndex);
    this.appendEventsFromState(this.runState, this.lastStepCombat);
  }

  public create(): void {
    this.drawStaticChrome();
    this.createHeaderTexts();
    this.createSidePanelWidgets();
    this.createMapLayers();
    this.createBattleLayer();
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

    this.battleFeedbackPrimaryText = this.add
      .text(MAP_BOX_X + 32, MAP_BOX_Y + 257, '', {
        fontFamily: FONT_MONO,
        fontSize: '13px',
        color: TEXT_COLORS.bodyBright,
      })
      .setOrigin(0, 0.5)
      .setVisible(false);

    this.battleFeedbackSecondaryText = this.add
      .text(MAP_BOX_X + 34, MAP_BOX_Y + 302, '', {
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
      .text(MAP_BOX_X + MAP_BOX_W / 2, MAP_BOX_Y + MAP_BOX_H - 29, '', {
        fontFamily: FONT_MONO,
        fontSize: '12px',
        color: TEXT_COLORS.logNormal,
      })
      .setOrigin(0.5, 0.5)
      .setVisible(false);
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

  private bindKeyboard(): void {
    this.input.keyboard?.on('keydown', (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) {
        return;
      }

      if (PREVENT_DEFAULT_CODES.has(event.code)) {
        event.preventDefault();
      }

      const input = this.mapKeyToInput(event.code, event.repeat);
      if (input !== null) {
        this.dispatch(input);
      }
    });
  }

  private mapKeyToInput(code: string, isRepeat: boolean): Input | null {
    const inBattle = this.runState.phase === 'battle' && this.runState.battle !== null;

    if (inBattle) {
      if (isRepeat) {
        return null;
      }
      if (code === 'Space' || code === 'Enter' || code === 'KeyJ') {
        return { type: 'use_skill', skillIndex: 0 };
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
    const prevFrontIndex = this.runState.party.activeIndex;
    const nextState = step(this.runState, input);
    this.runState = nextState;
    if (input.type === 'restart') {
      this.eventLog = [];
    }
    const initialFront =
      input.type === 'restart' ? nextState.party.activeIndex : prevFrontIndex;
    this.lastStepCombat = analyzeLastStepCombat(nextState, initialFront);
    this.updatePresentationState(input, nextState);
    this.appendEventsFromState(nextState, this.lastStepCombat);
    this.renderState();
  }

  private updatePresentationState(input: Input, nextState: RunState): void {
    const descended = nextState.lastEvents.some((event) => event.type === 'floor_descended');
    if (input.type === 'restart' || descended) {
      this.chasingTrails.clear();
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
        const label = truncateText(node?.speciesId ?? event.encounterId, 11);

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
          text: `${prefix}${verb} ${truncateText(event.speciesId, 13)}`,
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
          text: `${prefix}镇守异兽现身：${truncateText(event.speciesId, 11)}`,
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
        const color =
          event.relation === 'advantage'
            ? TEXT_COLORS.logJade
            : event.relation === 'disadvantage'
              ? TEXT_COLORS.logAlert
              : TEXT_COLORS.logNormal;
        return {
          text: `${prefix}我方出招 ${dmgText}${relTag}`,
          color,
        };
      }

      case 'heal_resolved':
        return {
          text: `${prefix}回复 ${String(event.amount)} 点气血`,
          color: TEXT_COLORS.logJade,
        };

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

      case 'weakness_applied':
        return {
          text: `${prefix}破绽叠加至 ${String(event.totalWeakness)} 层`,
          color: TEXT_COLORS.logAmber,
        };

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
          text: `${prefix}尝试结契 ${truncateText(event.speciesId, 10)}（${String(Math.floor(event.chanceBp / 100))}%）`,
          color: TEXT_COLORS.logAmber,
        };

      case 'pact_resolved':
        return {
          text: `${prefix}结契 ${truncateText(event.speciesId, 10)} ${event.succeeded ? '成功' : '未果'}`,
          color: event.succeeded ? TEXT_COLORS.logJade : TEXT_COLORS.logAlert,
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
    this.renderFooterBar();
  }

  private renderHeader(hash: string): void {
    const { dungeon } = this.runState;
    const bossTag = dungeon.isBossFloor ? '[镇守]' : '';
    const phaseLabel = PHASE_LABELS[this.runState.phase];

    if (this.headerStatusText !== null) {
      this.headerStatusText.setText(
        `第 ${String(this.runState.floor)}/${String(this.runState.maxFloors)} 层${bossTag}  ·  ${phaseLabel}  ·  敌意 ${String(this.runState.floorHostility)}  ·  步数 ${String(this.runState.stats.stepsTaken)}`,
      );
      const statusColor =
        this.runState.phase === 'battle'
          ? TEXT_COLORS.logAmber
          : this.runState.phase === 'victory'
            ? TEXT_COLORS.logJade
            : TEXT_COLORS.body;
      this.headerStatusText.setColor(statusColor);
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
    if (onStairs) {
      stairsLine = dungeon.stairsUnlocked ? '★ 脚下石阶 [E]下探' : '石阶封印（镇守阻路）';
    } else if (!stairsExplored) {
      stairsLine = dungeon.stairsUnlocked ? '已开启（迷雾未探明）' : '封印中（迷雾未探明）';
    } else {
      const coord = `(${String(dungeon.stairsPos.x)},${String(dungeon.stairsPos.y)})`;
      stairsLine = dungeon.stairsUnlocked ? `已开启 ${coord}` : `封印中 ${coord}`;
    }

    const activeBeasts = dungeon.encounters.filter((e) => !e.resolved).length;
    const unclaimedShrines = dungeon.shrines.filter((s) => !s.claimed).length;

    const aliveCount = party.members.filter((m) => m.hp > 0).length;
    const totalCount = party.members.length;
    const activeMember = party.members[party.activeIndex];
    const partyLine =
      activeMember !== undefined
        ? `${String(aliveCount)}/${String(totalCount)} 存活 · 主战 HP ${String(activeMember.hp)}/${String(activeMember.maxHp)}`
        : `${String(aliveCount)}/${String(totalCount)} 存活 · 无主战`;

    this.overviewText.setText(
      [
        `状态：${PHASE_LABELS[this.runState.phase]}   视距：${String(dungeon.visionRadius)} 格`,
        `坐标：(${String(dungeon.playerPos.x)}, ${String(dungeon.playerPos.y)})   已探：${String(exploredPct)}%`,
        `石阶：${stairsLine}`,
        `异兽：${String(activeBeasts)} 只   祭坛：${String(unclaimedShrines)} 座`,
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
      const species = truncateText(encounter.speciesId, 15);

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
    const enemy = battle.enemies.find((e) => e.hp > 0) ?? battle.enemies[0];
    if (enemy === undefined) {
      return '敌情未知\n[Space/J] 出招 · [1-3] 换人';
    }

    const pactPct = Math.round(battle.pactFactors.chanceBp / 100);
    const condSuffix = battle.pactFactors.conditionMet ? '' : '（条件未成）';
    const bossTag = battle.isBoss ? ' [镇守]' : '';
    const actionLine = battle.isBoss
      ? '[Space/J] 出招 · [1-3] 换人'
      : '[Space/J] 出招 · [1-3] 换 · [F] 撤';

    return [
      `敌兽：${truncateText(enemy.speciesId, 18)}${bossTag}`,
      `气血：${String(enemy.hp)}/${String(enemy.maxHp)}   护盾：${String(enemy.shield)}`,
      `五行：${ELEMENT_LABELS[enemy.element]}   氏族：${CLAN_LABELS[enemy.clan]}   回合：${String(battle.turn)}`,
      `结契率：${String(pactPct)}%${condSuffix}`,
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
      rowText.setText(truncateText(entry.text, 30));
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

    const showBanner = phase === 'victory' || phase === 'gameover';
    if (showBanner && this.bannerTitleText !== null && this.bannerDetailText !== null) {
      let title = '';
      let detail = '';
      let detailColor: string = TEXT_COLORS.logJade;
      let borderColor: number = COLORS.bannerBorderVictory;
      let accentColor: number = COLORS.stairsUnlocked;

      if (phase === 'victory') {
        title = '【凯旋】夜墟终层已踏破！';
        detail = `胜场 ${String(this.runState.stats.battlesWon)} · 总步数 ${String(this.runState.stats.stepsTaken)} · 深入第 ${String(this.runState.stats.maxFloorReached)} 层 · 按 [R] 开启新局`;
        detailColor = TEXT_COLORS.logJade;
        borderColor = COLORS.bannerBorderVictory;
        accentColor = COLORS.stairsUnlocked;
      } else {
        title = '【陨落】夜行探查失利';
        detail = `止步第 ${String(this.runState.floor)} 层 · 胜场 ${String(this.runState.stats.battlesWon)} · 总步数 ${String(this.runState.stats.stepsTaken)} · 按 [R] 重开`;
        detailColor = TEXT_COLORS.logDanger;
        borderColor = COLORS.bannerBorderGameover;
        accentColor = COLORS.bannerBorderGameover;
      }

      this.bannerTitleText.setText(title).setVisible(true);
      this.bannerDetailText.setText(detail).setColor(detailColor).setVisible(true);

      const contentW = Math.max(this.bannerTitleText.width, this.bannerDetailText.width);
      const bannerW = Math.max(360, Math.min(MAP_BOX_W - 24, Math.ceil(contentW) + 32));
      const bannerH = 62;
      const bannerX = MAP_BOX_X + 12;
      // Place in top-left if player is in the lower half, bottom-left if player is in the upper half,
      // keeping the player, caught-up beast, and pursuit trail unobstructed underneath.
      const placeTop = dungeon.playerPos.y >= dungeon.height / 2;
      const bannerY = placeTop ? MAP_BOX_Y + 12 : MAP_BOX_Y + MAP_BOX_H - bannerH - 12;

      this.bannerTitleText.setPosition(bannerX + 14, bannerY + 10);
      this.bannerDetailText.setPosition(bannerX + 14, bannerY + 36);

      gfx.fillStyle(COLORS.bannerFill, 0.9);
      gfx.fillRect(bannerX, bannerY, bannerW, bannerH);
      gfx.lineStyle(1.5, borderColor, 0.95);
      gfx.strokeRect(bannerX + 0.75, bannerY + 0.75, bannerW - 1.5, bannerH - 1.5);
      gfx.fillStyle(accentColor, 0.95);
      gfx.fillRect(bannerX + 2, bannerY + 2, 3, bannerH - 4);
    } else {
      this.bannerTitleText?.setVisible(false);
      this.bannerDetailText?.setVisible(false);
    }

    // Contextual bottom-center pill when standing on stairs during exploration
    const onStairs =
      phase === 'explore' &&
      dungeon.playerPos.x === dungeon.stairsPos.x &&
      dungeon.playerPos.y === dungeon.stairsPos.y;

    if (onStairs && this.stairsHintText !== null) {
      const hint = dungeon.stairsUnlocked
        ? '★ 已立于石阶之上 · 按 [E] 或 [Enter] 下探深层'
        : '石阶被镇守封印 · 尚不可下探';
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

    // Outer arena card covering the 924x588 main viewport cleanly
    gfx.fillStyle(COLORS.battleArenaFill, 0.98);
    gfx.fillRect(MAP_BOX_X, MAP_BOX_Y, MAP_BOX_W, MAP_BOX_H);
    gfx.lineStyle(1.5, COLORS.battleArenaBorder, 1);
    gfx.strokeRect(MAP_BOX_X + 0.75, MAP_BOX_Y + 0.75, MAP_BOX_W - 1.5, MAP_BOX_H - 1.5);

    // Subtle Oriental corner accents
    const cornerColor = battle.isBoss ? COLORS.battleCardBossBorder : COLORS.mapCorner;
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
    gfx.fillStyle(battle.isBoss ? COLORS.chasingFill : COLORS.chasingRing, 0.95);
    gfx.fillRect(MAP_BOX_X + 16, MAP_BOX_Y + 15, 3, 16);

    const battleLabel = battle.isBoss ? '镇守战' : '遭遇战';
    if (this.battleTitleText !== null) {
      this.battleTitleText
        .setText(`${battleLabel} · 第 ${String(battle.turn)} 回合`)
        .setColor(battle.isBoss ? TEXT_COLORS.logAlert : TEXT_COLORS.title)
        .setVisible(true);
    }

    if (this.battleSubText !== null) {
      const pactPct = Math.round(battle.pactFactors.chanceBp / 100);
      const entryPrefix =
        battle.turn === 1 && this.lastEncounterInitiatedBy === 'enemy' ? '遭敌追袭 · ' : '';
      const subX =
        this.battleTitleText !== null
          ? this.battleTitleText.x + Math.ceil(this.battleTitleText.width) + 18
          : MAP_BOX_X + 216;
      this.battleSubText
        .setPosition(subX, MAP_BOX_Y + 23)
        .setText(`${entryPrefix}第 ${String(this.runState.floor)} 层 · 结契率 ${String(pactPct)}%`)
        .setVisible(true);
    }

    const hasSweepIntent = battle.enemyIntents.some((intent) => intent.targetRow === 'all');
    if (this.battleIntentPillText !== null) {
      const pillLabel = hasSweepIntent
        ? '⚠ 敌方意图：横扫前后排（后援波及 60%）'
        : '敌方意图：猛击前锋（承伤 100%）';
      this.battleIntentPillText
        .setText(pillLabel)
        .setColor(hasSweepIntent ? TEXT_COLORS.battleAmber : TEXT_COLORS.body)
        .setVisible(true);

      const pillW = Math.ceil(this.battleIntentPillText.width) + 22;
      const pillH = 26;
      const pillX = MAP_BOX_X + MAP_BOX_W - 15 - pillW;
      const pillY = MAP_BOX_Y + 10;
      gfx.fillStyle(
        hasSweepIntent ? COLORS.battleIntentSweepFill : COLORS.battleIntentFrontFill,
        1,
      );
      gfx.fillRect(pillX, pillY, pillW, pillH);
      gfx.lineStyle(
        hasSweepIntent ? 1.4 : 1,
        hasSweepIntent ? COLORS.battleIntentSweepBorder : COLORS.battleIntentFrontBorder,
        0.95,
      );
      gfx.strokeRect(pillX + 0.5, pillY + 0.5, pillW - 1, pillH - 1);
    }

    const leadEnemy = battle.enemies.find((e) => e.hp > 0) ?? battle.enemies[0];

    // Zone 2: Top-Center Enemy Card(s)
    this.renderBattleEnemies(gfx, battle);

    // Zone 3: Middle Combat Feedback Strip
    this.renderBattleFeedback(gfx, battle, leadEnemy);

    // Zone 4: Bottom 3-Beast Formation Row
    this.renderBattlePartyCards(gfx, leadEnemy);

    // Zone 5: Bottom Arena Action Hint Bar
    const hintX = MAP_BOX_X + 18;
    const hintY = MAP_BOX_Y + MAP_BOX_H - 46;
    const hintW = MAP_BOX_W - 36;
    const hintH = 34;
    gfx.fillStyle(COLORS.battleArenaHeader, 0.96);
    gfx.fillRect(hintX, hintY, hintW, hintH);
    gfx.lineStyle(1, COLORS.battleArenaDivider, 1);
    gfx.strokeRect(hintX + 0.5, hintY + 0.5, hintW - 1, hintH - 1);

    if (this.battleActionHintText !== null) {
      const hintLine = battle.isBoss
        ? '[Space / Enter / J] 前锋出招   ·   [1 / 2 / 3] 换入前锋（消耗回合）   ·   镇守战不可撤退   ·   [R] 重开'
        : '[Space / Enter / J] 前锋出招   ·   [1 / 2 / 3] 换入前锋（消耗回合）   ·   [F] 撤退 (+10敌意)   ·   [R] 重开';
      this.battleActionHintText.setText(hintLine).setVisible(true);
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

    const cardH = 166;
    const cardY = MAP_BOX_Y + 60;
    const cardW = count <= 1 ? 640 : count === 2 ? 436 : 286;
    const gap = count === 2 ? 16 : 14;
    const totalW = count > 0 ? count * cardW + (count - 1) * gap : 0;
    const startX = Math.floor(MAP_BOX_X + (MAP_BOX_W - totalW) / 2);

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

      const cardX = startX + i * (cardW + gap);
      const isFainted = enemy.hp <= 0;
      const tier: EncounterTier = i === 0 ? baseTier : 'common';
      const isBossCard = tier === 'boss';

      const cardFill = isFainted
        ? COLORS.battleCardFaintedFill
        : isBossCard
          ? COLORS.battleCardBossFill
          : COLORS.battleCardFill;
      const cardBorder = isFainted
        ? COLORS.battleCardFaintedBorder
        : isBossCard
          ? COLORS.battleCardBossBorder
          : COLORS.battleCardBorder;

      gfx.fillStyle(cardFill, 1);
      gfx.fillRect(cardX, cardY, cardW, cardH);
      gfx.lineStyle(isBossCard ? 1.6 : 1.2, cardBorder, 0.95);
      gfx.strokeRect(cardX + 0.5, cardY + 0.5, cardW - 1, cardH - 1);

      const speciesMax = count >= 3 ? 13 : 22;
      const titleColor = isFainted
        ? TEXT_COLORS.subtle
        : isBossCard
          ? TEXT_COLORS.logAlert
          : TEXT_COLORS.title;
      widgets.titleText
        .setPosition(cardX + 16, cardY + 12)
        .setText(`${truncateText(enemy.speciesId, speciesMax)}  [${TIER_LABELS[tier]}]`)
        .setColor(titleColor)
        .setVisible(true);

      const badgeLabel =
        count >= 3
          ? `${ELEMENT_LABELS[enemy.element]}·${CLAN_LABELS[enemy.clan]}`
          : `五行·${ELEMENT_LABELS[enemy.element]}  |  氏族·${CLAN_LABELS[enemy.clan]}`;
      widgets.badgeText
        .setPosition(cardX + cardW - 16, cardY + 14)
        .setText(badgeLabel)
        .setColor(isFainted ? TEXT_COLORS.subtle : ELEMENT_TEXT_COLORS[enemy.element])
        .setVisible(true);

      const statsLine =
        count >= 3
          ? `攻${String(enemy.atk)} 防${String(enemy.def)} 速${String(enemy.spd)}${enemy.weakness > 0 ? ` 破${String(enemy.weakness)}` : ''}`
          : `攻 ${String(enemy.atk)} · 防 ${String(enemy.def)} · 速 ${String(enemy.spd)}${enemy.weakness > 0 ? ` · 破绽 ${String(enemy.weakness)}` : ''}`;
      widgets.statsText
        .setPosition(cardX + 16, cardY + 38)
        .setText(statsLine)
        .setColor(isFainted ? TEXT_COLORS.subtle : TEXT_COLORS.logNormal)
        .setVisible(true);

      const hpLine =
        count >= 3
          ? `HP ${String(enemy.hp)}/${String(enemy.maxHp)}${enemy.shield > 0 ? `+盾${String(enemy.shield)}` : ''}`
          : `HP ${String(enemy.hp)} / ${String(enemy.maxHp)}${enemy.shield > 0 ? `  + 盾 ${String(enemy.shield)}` : ''}`;
      widgets.hpText
        .setPosition(cardX + cardW - 16, cardY + 38)
        .setText(hpLine)
        .setColor(
          isFainted
            ? TEXT_COLORS.subtle
            : enemy.shield > 0
              ? TEXT_COLORS.battleShield
              : TEXT_COLORS.title,
        )
        .setVisible(true);

      // HP Bar
      const barX = cardX + 16;
      const barY = cardY + 60;
      const barW = cardW - 32;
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
      const boxX = cardX + 14;
      const boxY = cardY + 94;
      const boxW = cardW - 28;
      const boxH = 58;
      const intent: EnemyIntent | undefined = battle.enemyIntents.find(
        (item) => item.actorUid === enemy.uid,
      );

      if (isFainted || intent === undefined) {
        gfx.fillStyle(COLORS.battleFeedbackHintFill, 1);
        gfx.fillRect(boxX, boxY, boxW, boxH);
        gfx.lineStyle(1, COLORS.battleCardFaintedBorder, 1);
        gfx.strokeRect(boxX + 0.5, boxY + 0.5, boxW - 1, boxH - 1);
        widgets.intentTitleText
          .setPosition(boxX + 12, boxY + 12)
          .setText(isFainted ? '敌兽已力竭倒下' : '本回合意图：蓄势待发')
          .setColor(TEXT_COLORS.subtle)
          .setVisible(true);
        widgets.intentSubText.setVisible(false);
        continue;
      }

      const isSweep = intent.targetRow === 'all';
      gfx.fillStyle(isSweep ? COLORS.battleIntentSweepFill : COLORS.battleIntentFrontFill, 1);
      gfx.fillRect(boxX, boxY, boxW, boxH);
      gfx.lineStyle(
        isSweep ? 1.6 : 1,
        isSweep ? COLORS.battleIntentSweepBorder : COLORS.battleIntentFrontBorder,
        0.95,
      );
      gfx.strokeRect(boxX + 0.5, boxY + 0.5, boxW - 1, boxH - 1);
      gfx.fillStyle(
        isSweep ? COLORS.battleIntentSweepBorder : COLORS.battleIntentFrontAccent,
        0.95,
      );
      gfx.fillRect(boxX + 2, boxY + 2, isSweep ? 4 : 3, boxH - 4);

      const est = String(intent.estimatedDamage);
      let intentTitle: string;
      let intentSub: string;
      if (isSweep) {
        intentTitle =
          count <= 1
            ? `⚠ 本回合意图：横扫前后排（前锋预计 ${est} 伤 · 后援波及 60%）`
            : count === 2
              ? `⚠ 横扫前后排（前锋预计 ${est} 伤 · 后援 60%）`
              : `⚠ 横扫前后排（前 ${est} · 后 60%）`;
        intentSub =
          count >= 3
            ? '全员受击 · 可换人抵挡'
            : '全员受击！可按 [1/2/3] 换克制属性或高血量异兽上阵抵挡';
      } else {
        intentTitle =
          count >= 3
            ? `猛击前锋（预计 ${est} 伤）`
            : `本回合意图：猛击前锋（预计 ${est} 伤）`;
        intentSub =
          count >= 3
            ? '仅命中前锋（100%）'
            : '仅命中主战前锋（承伤 100%） · 后援不受波及';
      }

      widgets.intentTitleText
        .setPosition(boxX + 14, boxY + 10)
        .setText(intentTitle)
        .setColor(isSweep ? TEXT_COLORS.battleAmber : TEXT_COLORS.bodyBright)
        .setVisible(true);
      widgets.intentSubText
        .setPosition(boxX + 14, boxY + 34)
        .setText(intentSub)
        .setColor(isSweep ? TEXT_COLORS.battleAmberSoft : TEXT_COLORS.muted)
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

    // Line 1: Player action + enemy front counter-attack summary
    const row1Y = MAP_BOX_Y + 238;
    const row1H = 38;
    gfx.fillStyle(COLORS.battleFeedbackFill, 1);
    gfx.fillRect(stripX, row1Y, stripW, row1H);
    gfx.lineStyle(1, COLORS.battleFeedbackBorder, 1);
    gfx.strokeRect(stripX + 0.5, row1Y + 0.5, stripW - 1, row1H - 1);
    gfx.fillStyle(COLORS.playerGlow, 0.85);
    gfx.fillRect(stripX + 2, row1Y + 2, 3, row1H - 4);

    let line1Text = '';
    let line1Color: string = TEXT_COLORS.bodyBright;

    if (combat.fleeBlocked) {
      line1Text = '撤退受阻：镇守异兽封锁退路，必须正面迎战！';
      line1Color = TEXT_COLORS.logAlert;
    } else if (combat.ignoredReason !== null) {
      line1Text = `操作提示：${formatActionIgnored(this.runState, combat.ignoredReason)}（未消耗回合）`;
      line1Color = TEXT_COLORS.logAmber;
    } else if (
      combat.playerHits.length > 0 ||
      combat.manualSwitch !== null ||
      combat.frontHits.length > 0 ||
      combat.backRowHits.length > 0
    ) {
      const segments: string[] = [];

      const firstHit = combat.playerHits[0];
      const hasAutoSwitches = combat.autoSwitches.length > 0;
      const compactLine1 = hasAutoSwitches || combat.frontHits.length > 1;
      if (firstHit !== undefined) {
        const targetEnemy = battle.enemies.find((e) => e.uid === firstHit.targetUid);
        const targetName = truncateText(targetEnemy?.speciesId ?? '敌兽', compactLine1 ? 12 : 15);
        const actorTag = firstHit.actorIndex >= 0 ? `#${String(firstHit.actorIndex + 1)}` : '';
        const dmgPart = formatHitAmount(firstHit.hpDamage, firstHit.blockedByShield);
        const relText = compactLine1
          ? formatRelationShort(firstHit.relation)
          : formatRelationDetail(firstHit.relation);
        const relParen = relText.length > 0 ? `(${relText})` : '';
        const breakSuffix = firstHit.shieldBroken ? '·破盾!' : '';
        segments.push(
          `我方${actorTag}→${targetName} ${dmgPart}${relParen}${breakSuffix}`,
        );
      } else if (combat.manualSwitch !== null) {
        const switchedTo = this.runState.party.members[combat.manualSwitch.toIndex];
        const toName = truncateText(switchedTo?.speciesId ?? '异兽', 14);
        segments.push(
          `换人：#${String(combat.manualSwitch.toIndex + 1)} ${toName} 任前锋(耗回合)`,
        );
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
      } else if (firstHit?.relation === 'advantage') {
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
          ? `${truncateText(leadEnemy.speciesId, 16)}（${ELEMENT_LABELS[leadEnemy.element]}/${CLAN_LABELS[leadEnemy.clan]}）`
          : '野生异兽';
      const activeLabel =
        activeMember !== undefined
          ? `#${String(activeIdx + 1)} ${truncateText(activeMember.speciesId, 14)}`
          : '前锋';
      line1Text = `${entryVerb}：${enemyLabel}  ·  ${activeLabel} 迎战，请择机出招或换人`;
    }

    if (this.battleFeedbackPrimaryText !== null) {
      this.battleFeedbackPrimaryText.setColor(line1Color).setVisible(true);
      fitTextToWidth(this.battleFeedbackPrimaryText, line1Text, stripW - 28);
    }

    // Line 2: Unmistakable Back-Row Hit Callout OR WuXing Hint Strip
    const row2Y = MAP_BOX_Y + 282;
    const row2H = 40;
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
        return `#${String(hit.memberIndex + 1)} ${truncateText(hit.member.speciesId, 15)} ${dmg}${relTag}${faintTag}`;
      });
      if (this.battleFeedbackSecondaryText !== null) {
        this.battleFeedbackSecondaryText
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
    } else {
      gfx.fillStyle(COLORS.battleFeedbackHintFill, 1);
      gfx.fillRect(stripX, row2Y, stripW, row2H);
      gfx.lineStyle(1, COLORS.battleFeedbackHintBorder, 1);
      gfx.strokeRect(stripX + 0.5, row2Y + 0.5, stripW - 1, row2H - 1);
      gfx.fillStyle(COLORS.mapCorner, 0.7);
      gfx.fillRect(stripX + 2, row2Y + 2, 3, row2H - 4);

      if (this.battleFeedbackSecondaryText !== null) {
        this.battleFeedbackSecondaryText
          .setFontSize('12px')
          .setFontStyle('normal')
          .setColor(TEXT_COLORS.footer)
          .setText(
            '五行克制：金 > 木 > 土 > 水 > 火 > 金  ·  克制 1.35× / 均势 1.0× / 被克 0.75×  ·  阵型：前锋 100% / 后援 60%',
          )
          .setVisible(true);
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
    const cardY = MAP_BOX_Y + 338;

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

      // Species + Element/Clan
      widgets.nameText
        .setPosition(cardX + 12, cardY + 42)
        .setText(truncateText(member.speciesId, 15))
        .setColor(isFainted ? TEXT_COLORS.subtle : TEXT_COLORS.title)
        .setVisible(true);

      widgets.elementText
        .setPosition(cardX + cardW - 12, cardY + 44)
        .setText(`${ELEMENT_LABELS[member.element]} · ${CLAN_LABELS[member.clan]}`)
        .setColor(isFainted ? TEXT_COLORS.subtle : ELEMENT_TEXT_COLORS[member.element])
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

      // Exact HP + ATK/DEF readout
      const shieldSuffix = member.shield > 0 ? ` · 盾${String(member.shield)}` : '';
      widgets.statsText
        .setPosition(cardX + 12, cardY + 120)
        .setText(
          `HP ${String(member.hp)}/${String(member.maxHp)} · 攻${String(member.atk)} 防${String(member.def)}${shieldSuffix}`,
        )
        .setColor(isFainted ? TEXT_COLORS.subtle : TEXT_COLORS.body)
        .setVisible(true);

      // Bottom Action Cue Pill
      const actX = cardX + 12;
      const actY = cardY + 150;
      const actW = cardW - 24;
      const actH = 30;
      if (isActiveFront) {
        gfx.fillStyle(COLORS.battleActionFrontFill, 1);
        gfx.fillRect(actX, actY, actW, actH);
        gfx.lineStyle(1.2, COLORS.battleCardActiveBorder, 0.95);
        gfx.strokeRect(actX + 0.5, actY + 0.5, actW - 1, actH - 1);
        widgets.actionText
          .setPosition(cardX + cardW / 2, actY + actH / 2)
          .setText('[Space / J] 出招攻击')
          .setColor(TEXT_COLORS.logJadeBright)
          .setFontStyle('bold')
          .setVisible(true);
      } else if (!isFainted) {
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
          .setText(`[${slotNum}] 换入前锋（消耗回合）`)
          .setColor(highlightBackHit ? TEXT_COLORS.battleAmber : TEXT_COLORS.body)
          .setFontStyle('normal')
          .setVisible(true);
      } else {
        gfx.fillStyle(COLORS.battleActionDisabledFill, 1);
        gfx.fillRect(actX, actY, actW, actH);
        gfx.lineStyle(1, COLORS.battleCardFaintedBorder, 0.9);
        gfx.strokeRect(actX + 0.5, actY + 0.5, actW - 1, actH - 1);
        widgets.actionText
          .setPosition(cardX + cardW / 2, actY + actH / 2)
          .setText('不可出战')
          .setColor(TEXT_COLORS.subtle)
          .setFontStyle('normal')
          .setVisible(true);
      }
    }
  }

  private renderFooterBar(): void {
    if (this.footerText === null) {
      return;
    }
    const { phase, battle } = this.runState;
    if (phase === 'battle' && battle !== null) {
      this.footerText.setText(
        battle.isBoss
          ? '镇守战 · Space / Enter / J：前锋出招   ·   1 / 2 / 3：换入前锋（消耗回合）   ·   镇守不可撤退   ·   R：重开'
          : '遭遇战 · Space / Enter / J：前锋出招   ·   1 / 2 / 3：换入前锋（消耗回合）   ·   F：撤退 (+10敌意)   ·   R：重开',
      );
      this.footerText.setColor(TEXT_COLORS.battleAmberSoft);
      return;
    }

    if (phase === 'victory' || phase === 'gameover') {
      this.footerText.setText('本局已结 · 按 [R] 重新踏入夜墟');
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
