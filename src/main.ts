import Phaser from 'phaser';
import {
  createRun,
  stateHash,
  step,
  type BattleState,
  type Clan,
  type Direction,
  type DungeonFloor,
  type Element,
  type EncounterNode,
  type EncounterTier,
  type Input,
  type Point,
  type RunPhase,
  type RunState,
  type SimEvent,
  type TileKind,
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

const DEFAULT_SEED = 20261128;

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
  bannerBorderBattle: 0xe05a47,
  bannerBorderVictory: 0x6bc4a6,
  bannerBorderGameover: 0xc75858,
  bannerAccentAmber: 0xf2a359,
} as const;

const TEXT_COLORS = {
  title: '#e8e2d5',
  section: '#d9d0be',
  body: '#b4c2d6',
  muted: '#6f7f99',
  subtle: '#58677f',
  logNormal: '#9eb0c9',
  logAlert: '#f08065',
  logDanger: '#e8735a',
  logAmber: '#e0b25c',
  logJade: '#6bc4a6',
  logViolet: '#b2a6db',
  alertActive: '#e8735a',
  alertCalm: '#6f7f99',
  footer: '#8c9cb5',
} as const;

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
        return '镇守不可撤退，按 [R] 重开';
      }
      return '战局未结，按 [F] 可撤退';
    case 'not_in_battle_phase':
      return '当前未处于遭遇战';
    case 'not_on_stairs':
      return '需立于石阶处方可下探';
    case 'boss_locks_stairs':
      return '镇守未除，石阶仍被封印';
    case 'battle_module_pending':
      return '探索切片中请按 [F] 撤退';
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

  private mapGraphics: Phaser.GameObjects.Graphics | null = null;
  private overlayGraphics: Phaser.GameObjects.Graphics | null = null;
  private legendGraphics: Phaser.GameObjects.Graphics | null = null;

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

  constructor() {
    super({ key: 'ExploreScene' });
    this.runState = createRun(resolveInitialSeed(), {
      starterParty: [{ speciesId: 'starter_echo' }],
    });
    this.appendEventsFromState(this.runState);
  }

  public create(): void {
    this.drawStaticChrome();
    this.createHeaderTexts();
    this.createSidePanelWidgets();
    this.createMapLayers();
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

  private createFooterBar(): void {
    const midY = FOOTER_TOP + (CANVAS_HEIGHT - FOOTER_TOP) / 2;
    this.add
      .text(
        CANVAS_WIDTH / 2,
        midY,
        'WASD / 方向键：移动   ·   Space：等待一回合（看兽追击）   ·   E / Enter：互动/下楼   ·   F：战斗撤退   ·   R：重开',
        {
          fontFamily: FONT_MONO,
          fontSize: '13px',
          color: TEXT_COLORS.footer,
        },
      )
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
    if (code === 'KeyF') {
      return { type: 'flee' };
    }
    if (code === 'KeyR') {
      return { type: 'restart' };
    }
    return null;
  }

  private dispatch(input: Input): void {
    const nextState = step(this.runState, input);
    this.runState = nextState;
    if (input.type === 'restart') {
      this.eventLog = [];
    }
    this.updatePresentationState(input, nextState);
    this.appendEventsFromState(nextState);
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

  private appendEventsFromState(state: RunState): void {
    const hasEncounterTriggered = state.lastEvents.some(
      (event) => event.type === 'encounter_triggered',
    );
    const hasFled = state.lastEvents.some((event) => event.type === 'fled');

    for (const event of state.lastEvents) {
      const formatted = this.formatEvent(state, event, hasEncounterTriggered, hasFled);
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
        return {
          text: `${prefix}局势转入：${PHASE_LABELS[event.to]}`,
          color: event.to === 'victory' ? TEXT_COLORS.logJade : TEXT_COLORS.logAmber,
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

      case 'attack_resolved':
        return {
          text: `${prefix}交锋造成 ${String(event.damage)} 点伤害`,
          color: TEXT_COLORS.logNormal,
        };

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
          text: `${prefix}切换出战兽 #${String(event.toIndex + 1)}`,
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

    const activeMember = party.members[party.activeIndex];
    const partyLine =
      activeMember !== undefined
        ? `${truncateText(activeMember.speciesId, 12)} HP ${String(activeMember.hp)}/${String(activeMember.maxHp)}`
        : '无出战兽';

    this.overviewText.setText(
      [
        `状态：${PHASE_LABELS[this.runState.phase]}   视距：${String(dungeon.visionRadius)} 格`,
        `坐标：(${String(dungeon.playerPos.x)}, ${String(dungeon.playerPos.y)})   已探：${String(exploredPct)}%`,
        `石阶：${stairsLine}`,
        `异兽：${String(activeBeasts)} 只   祭坛：${String(unclaimedShrines)} 座`,
        `主战：${partyLine}`,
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
    const enemy = battle.enemies[0];
    if (enemy === undefined) {
      return '敌情未知\n[F] 撤退 (+10 敌意)';
    }

    const pactPct = Math.round(battle.pactFactors.chanceBp / 100);
    const condSuffix = battle.pactFactors.conditionMet ? '' : '（条件未成）';
    const bossTag = battle.isBoss ? ' [镇守]' : '';
    const retreatLine = battle.isBoss
      ? '镇守不可撤退 · [R] 重开'
      : '[F] 撤退返回探索 (+10 敌意)';

    return [
      `敌兽：${truncateText(enemy.speciesId, 18)}${bossTag}`,
      `气血：${String(enemy.hp)}/${String(enemy.maxHp)}   护盾：${String(enemy.shield)}`,
      `五行：${ELEMENT_LABELS[enemy.element]}   氏族：${CLAN_LABELS[enemy.clan]}   弱点：${String(enemy.weakness)}`,
      `结契率：${String(pactPct)}%${condSuffix}`,
      retreatLine,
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

    const { dungeon, phase, battle } = this.runState;

    const showBanner =
      (phase === 'battle' && battle !== null) || phase === 'victory' || phase === 'gameover';
    if (showBanner && this.bannerTitleText !== null && this.bannerDetailText !== null) {
      let title = '';
      let detail = '';
      let detailColor: string = TEXT_COLORS.logAmber;
      let borderColor: number = COLORS.bannerBorderBattle;
      let accentColor: number = COLORS.bannerAccentAmber;

      if (phase === 'battle' && battle !== null) {
        const enemy = battle.enemies[0];
        const enemyName = enemy?.speciesId ?? '未知异兽';
        const pactPct = Math.round(battle.pactFactors.chanceBp / 100);

        if (battle.isBoss) {
          title = `【镇守遭遇】${enemyName} 拦路！`;
        } else if (this.lastEncounterInitiatedBy === 'enemy') {
          title = `【遭遇】被 ${enemyName} 追上！`;
        } else {
          title = `【遭遇】迎面遇上 ${enemyName}！`;
        }

        const hpPart =
          enemy !== undefined ? `HP ${String(enemy.hp)}/${String(enemy.maxHp)}` : 'HP --';
        const shieldPart =
          enemy !== undefined && enemy.shield > 0 ? ` · 护盾 ${String(enemy.shield)}` : '';
        const actionPart = battle.isBoss ? '镇守不可撤退 · [R] 重开' : '[F] 撤退 (+10敌意)';
        detail = `${hpPart}${shieldPart} · 结契率 ${String(pactPct)}% · ${actionPart}`;
        detailColor = battle.isBoss ? TEXT_COLORS.logDanger : TEXT_COLORS.logAmber;
        borderColor = COLORS.bannerBorderBattle;
        accentColor = COLORS.bannerAccentAmber;
      } else if (phase === 'victory') {
        title = '【凯旋】夜墟终层已踏破！';
        detail = `总步数 ${String(this.runState.stats.stepsTaken)} · 深入第 ${String(this.runState.stats.maxFloorReached)} 层 · 按 [R] 开启新局`;
        detailColor = TEXT_COLORS.logJade;
        borderColor = COLORS.bannerBorderVictory;
        accentColor = COLORS.stairsUnlocked;
      } else {
        title = '【陨落】夜行探查失利';
        detail = `止步第 ${String(this.runState.floor)} 层 · 总步数 ${String(this.runState.stats.stepsTaken)} · 按 [R] 重开`;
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
