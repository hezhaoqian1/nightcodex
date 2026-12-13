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
      public readonly game: { canvas: { getBoundingClientRect: () => DOMRect } | null } = {
        canvas: null,
      };
      public readonly scale = { on: () => {}, off: () => {} };
      public readonly time = { addEvent: () => ({ remove: () => {} }) };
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
import { findForbiddenTerm } from '../src/data/index';
import { drawBossHudBar } from '../src/render/bossStage';
import { BATTLE_STAGE_SLOTS, VIEWPORT } from '../src/render/coords';
import { ELEMENT_COLORS, ELEMENT_LABELS, type ElementId } from '../src/render/palette';
import { ExploreScene } from '../src/scenes/ExploreScene';
import {
  createRun,
  step,
  type BattleState,
  type BossChargeState,
  type BossInterruptKind,
  type CreatureInstance,
  type Direction,
  type EnemyIntent,
  type RunState,
  type StarterCreatureSpec,
} from '../src/sim/index';
import { mountHud } from '../src/ui/hud';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { EnemyIntentView, UnitView } from '../src/ui/viewModel';

// =============================================================================
// Shared Headless DOM & Canvas2D Recording Helpers
// =============================================================================

const FORBIDDEN_SLANG_RE =
  /构筑|面板|破防|大招|真伤|吃满|普攻|掉血|遗物池|集火|血线|爆发输出|速攻收割/;

function assertCleanPlayerCopy(text: string, label: string): void {
  expect(findForbiddenTerm(text), `${label} forbidden term in "${text}"`).toBeNull();
  expect(FORBIDDEN_SLANG_RE.test(text), `${label} slang in "${text}"`).toBe(false);
}

function makeDomRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    x: left,
    y: top,
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
    toJSON: () => ({}),
  } as DOMRect;
}

class FakeNode {
  public readonly children: FakeElement[] = [];
  public parentNode: FakeNode | null = null;
  public isConnected = true;

  public contains(other: unknown): boolean {
    if (other === this) return true;
    return this.children.some((c) => c.contains(other));
  }

  public appendChild<T extends FakeElement>(child: T): T {
    child.parentNode = this;
    child.isConnected = true;
    this.children.push(child);
    return child;
  }

  public removeChild(child: FakeElement): void {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
      child.isConnected = false;
    }
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) {
      c.parentNode = null;
      c.isConnected = false;
    }
    this.children.length = 0;
    for (const n of nodes) {
      this.appendChild(n);
    }
  }

  public remove(): void {
    if (this.parentNode !== null && this instanceof FakeElement) {
      this.parentNode.removeChild(this);
    }
    this.isConnected = false;
  }
}

class FakeElement extends FakeNode {
  public readonly tagName: string;
  public className = '';
  public id = '';
  public hidden = false;
  public disabled = false;
  public title = '';
  public type = '';
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public textContent = '';
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly style: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly classList = {
    add: (...tokens: string[]) => {
      for (const t of tokens) this.classList.toggle(t, true);
    },
    remove: (...tokens: string[]) => {
      for (const t of tokens) this.classList.toggle(t, false);
    },
    toggle: (token: string, force?: boolean) => {
      const list = this.className.split(/\s+/).filter(Boolean);
      const has = list.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) list.push(token);
      if (!want && has) list.splice(list.indexOf(token), 1);
      this.className = list.join(' ');
      return want;
    },
    contains: (token: string) => this.className.split(/\s+/).filter(Boolean).includes(token),
  };

  constructor(tag: string) {
    super();
    this.tagName = tag.toUpperCase();
  }

  public setAttribute(k: string, v: string): void {
    this.attributes.set(k, String(v));
  }
  public getAttribute(k: string): string | null {
    return this.attributes.get(k) ?? null;
  }
  public removeAttribute(k: string): void {
    this.attributes.delete(k);
  }
  public addEventListener(): void {}
  public removeEventListener(): void {}
  public focus(): void {}
  public blur(): void {}
  public scrollIntoView(): void {}
  public closest(): FakeElement | null {
    return null;
  }
  public querySelector(sel: string): FakeElement | null {
    const className = sel.startsWith('.') ? sel.slice(1) : '';
    for (const child of this.children) {
      if (className && child.classList.contains(className)) {
        return child;
      }
      const nested = child.querySelector(sel);
      if (nested !== null) {
        return nested;
      }
    }
    return null;
  }
  public findAllByClass(token: string): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      if (node.classList.contains(token)) out.push(node);
      for (const c of node.children) visit(c);
    };
    visit(this);
    return out;
  }
  public findByClass(token: string): FakeElement | null {
    return this.findAllByClass(token)[0] ?? null;
  }
  public getBoundingClientRect(): DOMRect {
    return makeDomRect(0, 0, 120, 36);
  }
  public getContext(): CanvasRenderingContext2D | null {
    return null;
  }
}

const DOM_KEYS = [
  'window',
  'document',
  'localStorage',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
  'HTMLCanvasElement',
] as const;

interface InstalledDom {
  readonly host: FakeElement;
  readonly restore: () => void;
}

let activeDom: InstalledDom | null = null;

afterEach(() => {
  activeDom?.restore();
  activeDom = null;
});

function installFakeDom(search = '?new=1&seed=6802'): InstalledDom {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_KEYS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  const store = new Map<string, string>();
  const storage = {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (k: string) => store.get(k) ?? null,
    key: (idx: number) => [...store.keys()][idx] ?? null,
    removeItem: (k: string) => {
      store.delete(k);
    },
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
  };
  const host = new FakeElement('div');
  const doc = {
    activeElement: null,
    visibilityState: 'visible',
    body: new FakeElement('body'),
    createElement: (tag: string) => new FakeElement(tag),
    getElementById: () => null,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const win = {
    innerWidth: VIEWPORT.width,
    innerHeight: VIEWPORT.height,
    devicePixelRatio: 1,
    location: { search },
    localStorage: storage,
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    addEventListener: () => {},
    removeEventListener: () => {},
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
  };

  Object.defineProperty(globalThis, 'Node', { value: FakeNode, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLCanvasElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });

  return {
    host,
    restore: () => {
      for (const key of DOM_KEYS) {
        const desc = saved.get(key);
        if (desc === undefined) {
          delete (globalThis as Record<string, unknown>)[key];
        } else {
          Object.defineProperty(globalThis, key, desc);
        }
      }
    },
  };
}

function estimateMono12Width(text: string): number {
  let w = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    w += code > 0x7f ? 12 : 7.2;
  }
  return w;
}

interface RecordedText {
  readonly op: 'fillText' | 'strokeText';
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly maxWidth?: number;
  readonly fillStyle: string;
  readonly textAlign: string;
}

interface RecordedArc {
  readonly x: number;
  readonly y: number;
  readonly r: number;
}

function createCanvasRecorder() {
  const texts: RecordedText[] = [];
  const pathPoints: Array<{ readonly x: number; readonly y: number }> = [];
  const arcs: RecordedArc[] = [];
  const nonFinite: string[] = [];
  let depth = 0;
  let maxBlur = 0;
  let tx = 0;
  let ty = 0;
  const transformStack: Array<{ readonly tx: number; readonly ty: number }> = [];

  const checkFinite = (label: string, ...vals: number[]): void => {
    for (const v of vals) {
      if (!Number.isFinite(v)) nonFinite.push(`${label}:${String(v)}`);
    }
  };

  const ctxObj = {
    font: '12px monospace',
    fillStyle: '#FFFFFF',
    strokeStyle: '#FFFFFF',
    lineWidth: 1,
    lineJoin: 'miter',
    lineCap: 'butt',
    miterLimit: 10,
    globalAlpha: 1,
    shadowBlur: 0,
    shadowColor: 'transparent',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() {
      depth += 1;
      transformStack.push({ tx, ty });
    },
    restore() {
      depth -= 1;
      const prev = transformStack.pop();
      if (prev) {
        tx = prev.tx;
        ty = prev.ty;
      }
    },
    translate(dx: number, dy: number) {
      checkFinite('translate', dx, dy);
      tx += dx;
      ty += dy;
    },
    scale(sx: number, sy: number) {
      checkFinite('scale', sx, sy);
    },
    rotate(rad: number) {
      checkFinite('rotate', rad);
    },
    setTransform() {},
    resetTransform() {
      tx = 0;
      ty = 0;
    },
    clearRect(x: number, y: number, w: number, h: number) {
      checkFinite('clearRect', x, y, w, h);
    },
    beginPath() {},
    closePath() {},
    moveTo(x: number, y: number) {
      checkFinite('moveTo', x, y);
      pathPoints.push({ x: x + tx, y: y + ty });
    },
    lineTo(x: number, y: number) {
      checkFinite('lineTo', x, y);
      pathPoints.push({ x: x + tx, y: y + ty });
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number) {
      checkFinite('quadraticCurveTo', cpx, cpy, x, y);
      pathPoints.push({ x: x + tx, y: y + ty });
    },
    bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number) {
      checkFinite('bezierCurveTo', cp1x, cp1y, cp2x, cp2y, x, y);
      pathPoints.push({ x: x + tx, y: y + ty });
    },
    arc(x: number, y: number, r: number, start: number, end: number) {
      checkFinite('arc', x, y, r, start, end);
      arcs.push({ x: x + tx, y: y + ty, r });
    },
    ellipse(x: number, y: number, rx: number, ry: number) {
      checkFinite('ellipse', x, y, rx, ry);
    },
    rect(x: number, y: number, w: number, h: number) {
      checkFinite('rect', x, y, w, h);
      pathPoints.push({ x: x + tx, y: y + ty });
      pathPoints.push({ x: x + tx + w, y: y + ty + h });
    },
    roundRect(x: number, y: number, w: number, h: number) {
      checkFinite('roundRect', x, y, w, h);
      pathPoints.push({ x: x + tx, y: y + ty });
      pathPoints.push({ x: x + tx + w, y: y + ty + h });
    },
    fill() {
      if (ctxObj.shadowBlur > maxBlur) maxBlur = ctxObj.shadowBlur;
    },
    stroke() {
      if (ctxObj.shadowBlur > maxBlur) maxBlur = ctxObj.shadowBlur;
    },
    fillRect(x: number, y: number, w: number, h: number) {
      checkFinite('fillRect', x, y, w, h);
      if (ctxObj.shadowBlur > maxBlur) maxBlur = ctxObj.shadowBlur;
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      checkFinite('strokeRect', x, y, w, h);
    },
    clip() {},
    setLineDash() {},
    drawImage() {},
    measureText: (t: string) => ({ width: estimateMono12Width(t) }) as TextMetrics,
    createLinearGradient: () => ({ addColorStop: () => {} }) as unknown as CanvasGradient,
    createRadialGradient: () => ({ addColorStop: () => {} }) as unknown as CanvasGradient,
    fillText(text: string, x: number, y: number, maxWidth?: number) {
      checkFinite('fillText', x, y);
      if (maxWidth !== undefined) checkFinite('fillText.maxWidth', maxWidth);
      if (ctxObj.shadowBlur > maxBlur) maxBlur = ctxObj.shadowBlur;
      texts.push({
        op: 'fillText',
        text,
        x: x + tx,
        y: y + ty,
        maxWidth,
        fillStyle: String(ctxObj.fillStyle),
        textAlign: String(ctxObj.textAlign),
      });
    },
    strokeText(text: string, x: number, y: number, maxWidth?: number) {
      checkFinite('strokeText', x, y);
      if (maxWidth !== undefined) checkFinite('strokeText.maxWidth', maxWidth);
      texts.push({
        op: 'strokeText',
        text,
        x: x + tx,
        y: y + ty,
        maxWidth,
        fillStyle: String(ctxObj.strokeStyle),
        textAlign: String(ctxObj.textAlign),
      });
    },
  };

  return {
    ctx: ctxObj as unknown as CanvasRenderingContext2D,
    texts,
    pathPoints,
    arcs,
    nonFinite,
    saveDepth: () => depth,
    maxShadowBlur: () => maxBlur,
    reset() {
      texts.length = 0;
      pathPoints.length = 0;
      arcs.length = 0;
      nonFinite.length = 0;
      depth = 0;
      maxBlur = 0;
      tx = 0;
      ty = 0;
      transformStack.length = 0;
    },
  };
}

function enterFirstBattle(
  seed: number,
  starterParty: readonly StarterCreatureSpec[] = [
    { speciesId: 'echo_eave' },
    { speciesId: 'corrode_moss' },
    { speciesId: 'ember_candle' },
  ],
): RunState {
  const dirs: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] = [
    { dir: 'right', dx: 1, dy: 0 },
    { dir: 'left', dx: -1, dy: 0 },
    { dir: 'down', dx: 0, dy: 1 },
    { dir: 'up', dx: 0, dy: -1 },
  ];
  let state = createRun(seed, { starterParty, content: CONTENT_PACK });
  const d = state.dungeon;
  const enc = d.encounters.find((e) => !e.resolved);
  if (!enc) throw new Error('Expected at least one unresolved encounter');
  const queue: Array<{ x: number; y: number; path: Direction[] }> = [
    { x: d.playerPos.x, y: d.playerPos.y, path: [] },
  ];
  const seen = new Set<string>([`${d.playerPos.x},${d.playerPos.y}`]);
  let path: Direction[] = [];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (Math.abs(cur.x - enc.pos.x) + Math.abs(cur.y - enc.pos.y) <= 1) {
      path = cur.path;
      break;
    }
    for (const entry of dirs) {
      const nx = cur.x + entry.dx;
      const ny = cur.y + entry.dy;
      const key = `${nx},${ny}`;
      if (
        nx >= 0 &&
        ny >= 0 &&
        nx < d.width &&
        ny < d.height &&
        d.tiles[ny * d.width + nx] !== 'wall' &&
        !seen.has(key)
      ) {
        seen.add(key);
        queue.push({ x: nx, y: ny, path: [...cur.path, entry.dir] });
      }
    }
  }
  for (const dir of path) {
    const next = step(state, { type: 'move', dir }, CONTENT_PACK);
    if (next.phase === 'battle') return next;
    state = next;
  }
  throw new Error('Failed to enter battle');
}

function makeSpeciesUnit(
  template: CreatureInstance,
  speciesId: string,
  overrides: Partial<CreatureInstance> = {},
): CreatureInstance {
  const def = CONTENT_PACK.species.find((s) => s.id === speciesId);
  if (!def) throw new Error(`Unknown species: ${speciesId}`);
  return {
    ...template,
    speciesId: def.id,
    element: def.element,
    clan: def.clan,
    hp: def.baseStats.maxHp,
    maxHp: def.baseStats.maxHp,
    atk: def.baseStats.atk,
    def: def.baseStats.def,
    spd: def.baseStats.spd,
    shield: def.startingShield ?? 0,
    weakness: 0,
    charge: 0,
    statuses: [],
    skillIds: [...def.skillIds],
    ...overrides,
  };
}

// =============================================================================
// 1. @mon-core [R85-Play-2] Part A: Matchup Reference Parity (liveAdapter + HUD)
// =============================================================================

describe('R68-B2 Fix 1A (@mon-core R85-Play-2): switchForecast & activeMatchupBadge parity on front Fire + back Metal encounter', () => {
  function buildLacquerBronzeBattle(opts?: {
    readonly activeIndex?: number;
    readonly starterParty?: readonly StarterCreatureSpec[];
    readonly frontHp?: number;
    readonly woodBenchHp?: number;
    readonly bronzeDmg?: number;
  }): RunState {
    const starterParty = opts?.starterParty ?? [
      { speciesId: 'echo_eave' }, // Metal
      { speciesId: 'corrode_moss' }, // Wood
      { speciesId: 'ember_candle' }, // Fire
    ];
    const base = enterFirstBattle(6820, starterParty);
    const foeTemplate = base.battle!.enemies[0]!;
    const frontFireLacquer = makeSpeciesUnit(foeTemplate, 'seal_lacquer', {
      uid: 'foe_front_lacquer',
      row: 'front',
      hp: opts?.frontHp ?? 56,
      maxHp: 56,
      shield: 4,
      spd: 9,
    });
    const backMetalBronze = makeSpeciesUnit(foeTemplate, 'corrode_bronze', {
      uid: 'foe_back_bronze',
      row: 'back',
      hp: 48,
      maxHp: 48,
      shield: 0,
      spd: 10,
    });
    const enemyIntents: EnemyIntent[] = [
      ...(frontFireLacquer.hp > 0
        ? [
            {
              actorUid: frontFireLacquer.uid,
              skillId: 'basic_strike',
              targetSide: 'player' as const,
              targetRow: 'front' as const,
              estimatedDamage: 12,
            },
          ]
        : []),
      {
        actorUid: backMetalBronze.uid,
        skillId: 'basic_strike',
        targetSide: 'player',
        targetRow: 'front',
        estimatedDamage: opts?.bronzeDmg ?? 10,
      },
    ];
    const members = base.party.members.map((m, idx) =>
      idx === 1 && opts?.woodBenchHp !== undefined ? { ...m, hp: opts.woodBenchHp } : m,
    );
    return {
      ...base,
      party: {
        ...base.party,
        activeIndex: opts?.activeIndex ?? 0,
        members,
      },
      battle: {
        ...base.battle!,
        enemies: [frontFireLacquer, backMetalBronze],
        enemyIntents,
        pactTargetUid: frontFireLacquer.hp > 0 ? frontFireLacquer.uid : backMetalBronze.uid,
      },
    };
  }

  it('does NOT show misleading 克敌 ▲ on Fire bench ally while front Fire 漆印兽 is alive (both default and explicit front target), and accurately cites back-row Metal 铜蚀兽 in tooltips', () => {
    const state = buildLacquerBronzeBattle();

    // 1. Default battle start (selectedTargetIndex: undefined): front Fire 漆印兽 + back Metal 铜蚀兽
    const defaultVm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    const fireBenchDefault = defaultVm.party[2]?.switchForecast;
    const woodBenchDefault = defaultVm.party[1]?.switchForecast;

    // Fire bench MUST NOT claim 克敌 ▲ against front Fire 漆印兽 just because back-row 铜蚀兽 is Metal
    expect(fireBenchDefault).toBeDefined();
    expect(fireBenchDefault?.matchup).toBe('neutral');
    expect(fireBenchDefault?.countersEnemyElement).toBeNull();
    expect(fireBenchDefault?.badgeLabel).toBeNull();
    expect(fireBenchDefault?.tooltip).toContain('漆印兽');
    expect(fireBenchDefault?.tooltip).toContain('后排');
    expect(fireBenchDefault?.tooltip).toContain('铜蚀兽');
    assertCleanPlayerCopy(fireBenchDefault!.tooltip, 'default fire bench tooltip');

    // Wood bench still warns of incoming Metal counter, and cites back-row 铜蚀兽 instead of mislabeling it as 目标
    expect(woodBenchDefault).toBeDefined();
    expect(woodBenchDefault?.matchup).toBe('disadvantage');
    expect(woodBenchDefault?.counteredByEnemyElement).toBe('metal');
    expect(woodBenchDefault?.badgeLabel).toBe('遭克 ▼');
    expect(woodBenchDefault?.tooltip).toContain('受后排金行克制');
    expect(woodBenchDefault?.tooltip).toContain('铜蚀兽');
    expect(woodBenchDefault?.tooltip).not.toContain('遭目标「铜蚀兽」');
    assertCleanPlayerCopy(woodBenchDefault!.tooltip, 'default wood bench tooltip');

    // 1b. Unlocked mode with persisted back-row pactTargetUid (`foe_back_bronze`) while front Fire 漆印兽 is still alive:
    //     MUST NOT promote back-row Metal to 克敌 ▲ or mislabel back-row counter as 目标
    const backPactTargetState: RunState = {
      ...state,
      battle: {
        ...state.battle!,
        pactTargetUid: state.battle!.enemies[1]!.uid,
      },
    };
    const backPactDefaultVm = projectRunStateToViewModel(backPactTargetState, {
      content: CONTENT_PACK,
    });
    expect(backPactDefaultVm.party[2]?.switchForecast?.matchup).toBe('neutral');
    expect(backPactDefaultVm.party[2]?.switchForecast?.countersEnemyElement).toBeNull();
    expect(backPactDefaultVm.party[2]?.switchForecast?.badgeLabel).toBeNull();
    expect(backPactDefaultVm.party[1]?.switchForecast?.tooltip).toContain('受后排金行克制');
    expect(backPactDefaultVm.party[1]?.switchForecast?.tooltip).not.toContain('遭目标「铜蚀兽」');

    // 2. Explicit target lock onto front Fire 漆印兽 (selectedTargetIndex: 0)
    const explicitFrontVm = projectRunStateToViewModel(state, {
      content: CONTENT_PACK,
      selectedTargetIndex: 0,
    });
    expect(explicitFrontVm.battle?.hasExplicitTarget).toBe(true);
    const fireBenchFront = explicitFrontVm.party[2]?.switchForecast;
    const woodBenchFront = explicitFrontVm.party[1]?.switchForecast;

    expect(fireBenchFront?.matchup).toBe('neutral');
    expect(fireBenchFront?.countersEnemyElement).toBeNull();
    expect(fireBenchFront?.badgeLabel).toBeNull();

    // Wood bench shows side-counter 侧克 ▼ (NOT target 遭克 ▼) and explicitly names 受后排金行克制
    expect(woodBenchFront?.matchup).toBe('neutral');
    expect(woodBenchFront?.counteredByEnemyElement).toBeNull();
    expect(woodBenchFront?.badgeLabel).toBe('侧克 ▼');
    expect(woodBenchFront?.highRisk).toBe(true);
    expect(woodBenchFront?.tooltip).toContain('目标「漆印兽」(火行)');
    expect(woodBenchFront?.tooltip).toContain('受后排金行克制');
    assertCleanPlayerCopy(woodBenchFront!.tooltip, 'explicit front wood bench tooltip');

    // 3. Explicit target lock onto back Metal 铜蚀兽 (selectedTargetIndex: 1) -> Fire flips to 克敌 ▲, Wood flips to 遭克 ▼
    const explicitBackVm = projectRunStateToViewModel(state, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });
    expect(explicitBackVm.party[2]?.switchForecast?.matchup).toBe('advantage');
    expect(explicitBackVm.party[2]?.switchForecast?.countersEnemyElement).toBe('metal');
    expect(explicitBackVm.party[2]?.switchForecast?.badgeLabel).toBe('克敌 ▲');
    expect(explicitBackVm.party[1]?.switchForecast?.matchup).toBe('disadvantage');
    expect(explicitBackVm.party[1]?.switchForecast?.counteredByEnemyElement).toBe('metal');
    expect(explicitBackVm.party[1]?.switchForecast?.badgeLabel).toBe('遭克 ▼');

    // 4. Once front Fire 漆印兽 faints (hp: 0), default mode promotes back Metal 铜蚀兽 -> Fire bench cleanly shows 克敌 ▲
    const frontDeadState = buildLacquerBronzeBattle({ frontHp: 0 });
    const frontDeadVm = projectRunStateToViewModel(frontDeadState, { content: CONTENT_PACK });
    expect(frontDeadVm.party[2]?.switchForecast?.matchup).toBe('advantage');
    expect(frontDeadVm.party[2]?.switchForecast?.countersEnemyElement).toBe('metal');
    expect(frontDeadVm.party[2]?.switchForecast?.badgeLabel).toBe('克敌 ▲');
  });

  it('preserves lethal-risk override on explicit front target and guarantees activeMatchupBadge & switchBadge never contradict on identical Fire allies', () => {
    // Low-HP Wood bench facing combined front Fire + back Metal incoming damage -> 危·致死 still overrides 侧克 ▼
    const lethalState = buildLacquerBronzeBattle({ woodBenchHp: 12, bronzeDmg: 14 });
    const lethalVm = projectRunStateToViewModel(lethalState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 0,
    });
    expect(lethalVm.party[1]?.switchForecast?.lethalRisk).toBe(true);
    expect(lethalVm.party[1]?.switchForecast?.badgeLabel).toBe('危·致死');
    expect(lethalVm.party[1]?.switchForecast?.badgeTone).toBe('lethal');

    // Active Fire + Bench Fire facing [漆印兽(Fire, front), 铜蚀兽(Metal, back)]:
    // HUD activeMatchupBadge and bench switchBadge MUST agree in both default & explicit modes!
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    try {
      const twinFireState = buildLacquerBronzeBattle({
        activeIndex: 0,
        starterParty: [
          { speciesId: 'ember_candle' }, // Active Fire
          { speciesId: 'corrode_moss' }, // Bench Wood
          { speciesId: 'ember_candle' }, // Bench Fire
        ],
      });

      // Default unlocked mode -> BOTH active Fire and bench Fire show neutral (hidden badges)
      const vmDefault = projectRunStateToViewModel(twinFireState, { content: CONTENT_PACK });
      hud.update(vmDefault, { isPreview: false, battleHudAlpha: 1 });
      const slots = activeDom.host.findAllByClass('nc-party-slot');
      const activeBadge0 = slots[0]!.findByClass('nc-active-matchup-badge')!;
      const switchBadge2 = slots[2]!.findByClass('nc-switch-badge')!;
      expect(activeBadge0.hidden).toBe(true);
      expect(switchBadge2.hidden).toBe(true);

      // Explicit target lock onto back Metal 铜蚀兽 -> BOTH active Fire and bench Fire flip to 克敌 ▲
      const vmBack = projectRunStateToViewModel(twinFireState, {
        content: CONTENT_PACK,
        selectedTargetIndex: 1,
      });
      hud.update(vmBack, { isPreview: false, battleHudAlpha: 1 });
      expect(activeBadge0.hidden).toBe(false);
      expect(activeBadge0.textContent).toBe('克敌 ▲');
      expect(switchBadge2.hidden).toBe(false);
      expect(switchBadge2.textContent).toBe('克敌 ▲');
    } finally {
      hud.destroy();
    }
  });
});

// =============================================================================
// 2. @mon-core [R85-Play-2] Part B: Back-Row Enemy Explicit Text WuXing Label
// =============================================================================

describe('R68-B2 Fix 1B (@mon-core R85-Play-2): ExploreScene.drawBackFoeMiniPlate renders explicit text WuXing label', () => {
  it('draws explicit 金/木/水/火/土 text WuXing label beside emblem across 2-row, status-only, and single-row plates within pillW<=178, invalidates cache on element shift, and guards prototype keys', () => {
    activeDom = installFakeDom();
    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    scene.create();

    try {
      const access = scene as unknown as {
        backFoeMiniLayoutCache: Map<string, unknown>;
        drawBackFoeMiniPlate(
          ctx: CanvasRenderingContext2D,
          foe: UnitView,
          pos: { readonly x: number; readonly y: number },
          intent: EnemyIntentView | null,
          isSelectedTarget: boolean,
          isFrontCleared?: boolean,
          backSnipe?: boolean | readonly string[],
          hostility?: number | null,
        ): void;
      };

      const previewBattle = createPreviewViewModelSource('battle').getSnapshot().battle!;
      const baseFoe = previewBattle.foes[1]!;
      const intent: EnemyIntentView = {
        actorUid: baseFoe.instanceId,
        targetRow: 'front',
        estimatedDamage: 12,
        kind: 'attack',
        label: '前锋 · 预计 12 伤',
        shortLabel: '▶ 前锋 12伤',
      };

      // 1. All 5 elements render explicit text WuXing label (`金`/`木`/`水`/`火`/`土`) with zero overlap and pillW <= 178
      const allElements: readonly ElementId[] = ['metal', 'wood', 'water', 'fire', 'earth'];
      for (const el of allElements) {
        const rec = createCanvasRecorder();
        const foe: UnitView = {
          ...baseFoe,
          name: '铜蚀兽',
          element: el,
          hp: 48,
          maxHp: 48,
          shield: 0,
          weakness: 0,
          statuses: [],
        };
        access.drawBackFoeMiniPlate(
          rec.ctx,
          foe,
          BATTLE_STAGE_SLOTS.foeBackSlots[0],
          intent,
          false,
          false,
          [],
          null,
        );
        expect(rec.saveDepth()).toBe(0);
        expect(rec.maxShadowBlur()).toBe(0);
        expect(rec.nonFinite).toEqual([]);

        const minX = Math.min(...rec.pathPoints.map((p) => p.x));
        const maxX = Math.max(...rec.pathPoints.map((p) => p.x));
        expect(maxX - minX).toBeLessThanOrEqual(178);

        const expectedLabel = ELEMENT_LABELS[el];
        const elemTextOp = rec.texts.find((t) => t.op === 'fillText' && t.text === expectedLabel);
        expect(elemTextOp, `Expected explicit WuXing text "${expectedLabel}" on back-row mini-plate`).toBeDefined();
        expect(elemTextOp!.fillStyle.toUpperCase()).toBe(ELEMENT_COLORS[el].toUpperCase());

        const backingArc = rec.arcs.find((a) => a.r === 5);
        expect(backingArc).toBeDefined();
        // Text WuXing tag sits strictly to the right of the 12px emblem and strictly to the left of intent text
        expect(elemTextOp!.x - 6).toBeGreaterThanOrEqual(backingArc!.x + 5.5);
        const intentOp = rec.texts.find((t) => t.op === 'fillText' && t.text.includes('前锋'));
        expect(intentOp).toBeDefined();
        const intentMaxW = intentOp!.maxWidth ?? 139;
        expect(intentOp!.x - intentMaxW * 0.5).toBeGreaterThanOrEqual(elemTextOp!.x + 6);
      }

      // 2. Status-only plate (intent === null, weakness > 0) AND single-row plate (intent === null, no statuses) BOTH render explicit text WuXing
      const statusOnlyRec = createCanvasRecorder();
      const statusOnlyFoe: UnitView = {
        ...baseFoe,
        name: '铜蚀兽',
        element: 'metal',
        hp: 48,
        maxHp: 48,
        shield: 0,
        weakness: 2,
        statuses: [],
      };
      access.drawBackFoeMiniPlate(
        statusOnlyRec.ctx,
        statusOnlyFoe,
        BATTLE_STAGE_SLOTS.foeBackSlots[1],
        null,
        true,
        false,
        [],
        12,
      );
      expect(statusOnlyRec.nonFinite).toEqual([]);
      const statusElemOp = statusOnlyRec.texts.find((t) => t.op === 'fillText' && t.text === '金');
      const weakOp = statusOnlyRec.texts.find((t) => t.op === 'fillText' && t.text === '虚弱 2/5');
      const hostOp = statusOnlyRec.texts.find((t) => t.op === 'fillText' && t.text === '敌意 12');
      expect(statusElemOp).toBeDefined();
      expect(weakOp).toBeDefined();
      expect(hostOp).toBeDefined();
      // Both emblem & text WuXing tag sit on Row 2 alongside status tokens (keeping Row 1 at full 164px)
      expect(Math.abs(statusElemOp!.y - weakOp!.y)).toBeLessThanOrEqual(1);
      expect(weakOp!.x).toBeGreaterThanOrEqual(statusElemOp!.x + 6);
      const statusHeaderOp = statusOnlyRec.texts.find((t) => t.op === 'fillText' && t.text.includes('48/48'));
      expect(statusHeaderOp).toBeDefined();
      expect(Math.abs(statusHeaderOp!.y - statusElemOp!.y)).toBeGreaterThanOrEqual(15);

      // 2b. Unselected short-name status-only plate with 2 tokens expands pillW using statusRowElemPad (no premature +1 drop)
      const shortStatusRec = createCanvasRecorder();
      const shortStatusFoe: UnitView = {
        ...baseFoe,
        name: '炎鼠',
        element: 'metal',
        hp: 40,
        maxHp: 40,
        shield: 0,
        weakness: 2,
        statuses: [{ id: 'corrode', shortLabel: '蚀', stacks: 2, duration: 2, tone: 'debuff' }],
      };
      access.drawBackFoeMiniPlate(
        shortStatusRec.ctx,
        shortStatusFoe,
        BATTLE_STAGE_SLOTS.foeBackSlots[0],
        null,
        false,
        false,
        [],
        null,
      );
      expect(shortStatusRec.nonFinite).toEqual([]);
      const shortElemOp = shortStatusRec.texts.find((t) => t.op === 'fillText' && t.text === '金');
      const shortWeakOp = shortStatusRec.texts.find((t) => t.op === 'fillText' && t.text === '虚弱 2/5');
      const shortCorrOp = shortStatusRec.texts.find((t) => t.op === 'fillText' && t.text === '蚀2');
      expect(shortElemOp).toBeDefined();
      expect(shortWeakOp).toBeDefined();
      expect(shortCorrOp).toBeDefined();
      expect(shortStatusRec.texts.some((t) => t.op === 'fillText' && t.text.startsWith('+'))).toBe(false);
      expect(shortWeakOp!.x).toBeGreaterThanOrEqual(shortElemOp!.x + 6);

      const singleRowRec = createCanvasRecorder();
      const singleRowFoe: UnitView = {
        ...baseFoe,
        name: '铜蚀兽',
        element: 'fire',
        hp: 48,
        maxHp: 48,
        shield: 0,
        weakness: 0,
        statuses: [],
      };
      access.drawBackFoeMiniPlate(
        singleRowRec.ctx,
        singleRowFoe,
        BATTLE_STAGE_SLOTS.foeBackSlots[0],
        null,
        false,
        false,
        [],
        null,
      );
      expect(singleRowRec.nonFinite).toEqual([]);
      expect(singleRowRec.texts.some((t) => t.op === 'fillText' && t.text === '火')).toBe(true);

      // 3. Fast-cache steady frame + in-place element mutation invalidates cache and swaps text WuXing label (`金` -> `水`)
      const cacheRec = createCanvasRecorder();
      const emptySnipe: readonly string[] = [];
      const mutableFoe: UnitView = {
        ...baseFoe,
        name: '铜蚀兽',
        element: 'metal',
        hp: 48,
        maxHp: 48,
        shield: 0,
        weakness: 0,
        statuses: [],
      };
      access.drawBackFoeMiniPlate(
        cacheRec.ctx,
        mutableFoe,
        BATTLE_STAGE_SLOTS.foeBackSlots[0],
        intent,
        false,
        false,
        emptySnipe,
        null,
      );
      expect(cacheRec.texts.some((t) => t.op === 'fillText' && t.text === '金')).toBe(true);

      const layoutGetSpy = vi.spyOn(access.backFoeMiniLayoutCache, 'get');
      cacheRec.reset();
      access.drawBackFoeMiniPlate(
        cacheRec.ctx,
        mutableFoe,
        BATTLE_STAGE_SLOTS.foeBackSlots[0],
        intent,
        false,
        false,
        emptySnipe,
        null,
      );
      expect(layoutGetSpy).not.toHaveBeenCalled();
      expect(cacheRec.texts.some((t) => t.op === 'fillText' && t.text === '金')).toBe(true);

      cacheRec.reset();
      (mutableFoe as { element: ElementId }).element = 'water';
      access.drawBackFoeMiniPlate(
        cacheRec.ctx,
        mutableFoe,
        BATTLE_STAGE_SLOTS.foeBackSlots[0],
        intent,
        false,
        false,
        emptySnipe,
        null,
      );
      expect(layoutGetSpy).toHaveBeenCalledTimes(1);
      expect(cacheRec.texts.some((t) => t.op === 'fillText' && t.text === '水')).toBe(true);
      expect(cacheRec.texts.some((t) => t.op === 'fillText' && t.text === '金')).toBe(false);

      // 4. Prototype-key / malformed foe.element never throws and emits zero spurious element label
      for (const badEl of ['toString', '__proto__', Object.create(null), ['fire']] as const) {
        const badRec = createCanvasRecorder();
        const badFoe: UnitView = {
          ...baseFoe,
          name: '异蚀兽',
          element: badEl as unknown as ElementId,
          hp: 48,
          maxHp: 48,
        };
        expect(() =>
          access.drawBackFoeMiniPlate(
            badRec.ctx,
            badFoe,
            BATTLE_STAGE_SLOTS.foeBackSlots[0],
            intent,
            false,
            false,
            [],
            null,
          ),
        ).not.toThrow();
        const badTexts = badRec.texts.filter((t) => t.op === 'fillText').map((t) => t.text);
        expect(badTexts.some((t) => ['金', '木', '水', '火', '土'].includes(t))).toBe(false);
        expect(badTexts.some((t) => t.includes('function'))).toBe(false);
      }
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 3. [P1] Boss Banner `蓄力期再施弱即破(已有N层)` Clarity (liveAdapter.ts)
// =============================================================================

describe('R68-B2 Fix 2 ([P1]): Boss Banner interruptLabel clarifies 蓄力期再施弱即破(已有N层) when boss weakness already >= required', () => {
  function buildChargingBossState(opts: {
    readonly bossWeakness: number;
    readonly interruptKinds?: readonly BossInterruptKind[];
    readonly interruptMinWeakness?: number;
    readonly hasLivingAdd?: boolean;
  }): RunState {
    const base = enterFirstBattle(6822, [
      { speciesId: 'ember_candle' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'echo_eave' },
    ]);
    const foeTemplate = base.battle!.enemies[0]!;
    const boss = makeSpeciesUnit(foeTemplate, 'corrode_fume', {
      uid: 'foe_boss_fume',
      row: 'front',
      hp: 150,
      maxHp: 300,
      shield: 20,
      weakness: opts.bossWeakness,
    });
    const add = makeSpeciesUnit(foeTemplate, 'corrode_thorn', {
      uid: 'foe_add_1',
      row: 'back',
      hp: opts.hasLivingAdd === false ? 0 : 60,
      maxHp: 60,
      shield: 0,
    });
    const charge: BossChargeState = {
      ultimateId: 'fume_blight',
      element: 'fire',
      targetRow: 'all',
      basePower: 280,
      pierceShield: false,
      remainingTurns: 2,
      totalTurns: 2,
      interruptKinds: [...(opts.interruptKinds ?? ['clear_adds', 'min_weakness', 'charge_lock'])],
      ...(opts.interruptMinWeakness !== undefined
        ? { interruptMinWeakness: opts.interruptMinWeakness }
        : {}),
      backlashDamageBp: 1400,
      backlashWeakness: 2,
      backlashVulnerable: 2,
    };
    const battle: BattleState = {
      ...base.battle!,
      isBoss: true,
      enemies: [boss, add],
      pactTargetUid: boss.uid,
      bossState: {
        archetypeId: 'f3_fume',
        bossUid: boss.uid,
        phase: 2,
        maxPhases: 2,
        phaseThresholdsBp: [5000],
        turnsSinceCharge: 0,
        summonCount: 1,
        charge,
      },
    };
    return { ...base, floor: 3, battle };
  }

  it('rewrites 施弱至≥req to 蓄力期再施弱即破(已有N层) iff min_weakness is active and curWeak >= requiredWeakness, respecting [1,5] clamp & default 2', () => {
    // 1. weakness < required -> preserves 施弱至≥2
    const vmWeak0 = projectRunStateToViewModel(
      buildChargingBossState({ bossWeakness: 0, interruptMinWeakness: 2 }),
      { content: CONTENT_PACK },
    );
    expect(vmWeak0.battle?.bossStage?.charge?.interruptLabel).toBe(
      '任一打断：清除护卫 或 施弱至≥2 或 施加封能',
    );
    const vmWeak1 = projectRunStateToViewModel(
      buildChargingBossState({ bossWeakness: 1, interruptMinWeakness: 2 }),
      { content: CONTENT_PACK },
    );
    expect(vmWeak1.battle?.bossStage?.charge?.interruptLabel).toBe(
      '任一打断：清除护卫 或 施弱至≥2 或 施加封能',
    );

    // 2. weakness == required (2/2) -> rewrites to 蓄力期再施弱即破(已有2层)
    const vmWeak2 = projectRunStateToViewModel(
      buildChargingBossState({ bossWeakness: 2, interruptMinWeakness: 2 }),
      { content: CONTENT_PACK },
    );
    const label2 = vmWeak2.battle?.bossStage?.charge?.interruptLabel ?? '';
    expect(label2).toBe('任一打断：清除护卫 或 蓄力期再施弱即破(已有2层) 或 施加封能');
    expect(label2).not.toContain('施弱至≥2');
    assertCleanPlayerCopy(label2, 'boss banner cur=2 req=2');

    // Renders cleanly on Boss HUD bar without NaN or shadowBlur
    const recHud = createCanvasRecorder();
    drawBossHudBar(recHud.ctx, vmWeak2.battle!.bossStage!, 0.4, false, 1280);
    expect(recHud.saveDepth()).toBe(0);
    expect(recHud.maxShadowBlur()).toBe(0);
    expect(recHud.nonFinite).toEqual([]);
    expect(recHud.texts.some((t) => t.op === 'fillText' && t.text.includes('再施弱即破(已有2层)'))).toBe(
      true,
    );

    // 3. weakness > required (4/2) -> 蓄力期再施弱即破(已有4层)
    const vmWeak4 = projectRunStateToViewModel(
      buildChargingBossState({ bossWeakness: 4, interruptMinWeakness: 2 }),
      { content: CONTENT_PACK },
    );
    expect(vmWeak4.battle?.bossStage?.charge?.interruptLabel).toBe(
      '任一打断：清除护卫 或 蓄力期再施弱即破(已有4层) 或 施加封能',
    );

    // 4. Custom required = 3, single min_weakness route
    const vmReq3Under = projectRunStateToViewModel(
      buildChargingBossState({
        bossWeakness: 2,
        interruptKinds: ['min_weakness'],
        interruptMinWeakness: 3,
      }),
      { content: CONTENT_PACK },
    );
    expect(vmReq3Under.battle?.bossStage?.charge?.interruptLabel).toBe('打断：施弱至≥3');

    const vmReq3Met = projectRunStateToViewModel(
      buildChargingBossState({
        bossWeakness: 3,
        interruptKinds: ['min_weakness'],
        interruptMinWeakness: 3,
      }),
      { content: CONTENT_PACK },
    );
    expect(vmReq3Met.battle?.bossStage?.charge?.interruptLabel).toBe('打断：蓄力期再施弱即破(已有3层)');

    // 5. Undefined / NaN interruptMinWeakness defaults to 2; >5 clamps to 5
    const vmDefaultReq = projectRunStateToViewModel(
      buildChargingBossState({
        bossWeakness: 2,
        interruptKinds: ['min_weakness'],
        interruptMinWeakness: undefined,
      }),
      { content: CONTENT_PACK },
    );
    expect(vmDefaultReq.battle?.bossStage?.charge?.interruptLabel).toBe('打断：蓄力期再施弱即破(已有2层)');

    const vmNanReq = projectRunStateToViewModel(
      buildChargingBossState({
        bossWeakness: 2,
        interruptKinds: ['min_weakness'],
        interruptMinWeakness: Number.NaN,
      }),
      { content: CONTENT_PACK },
    );
    expect(vmNanReq.battle?.bossStage?.charge?.interruptLabel).toBe('打断：蓄力期再施弱即破(已有2层)');

    const vmClampUnder = projectRunStateToViewModel(
      buildChargingBossState({
        bossWeakness: 4,
        interruptKinds: ['min_weakness'],
        interruptMinWeakness: 99,
      }),
      { content: CONTENT_PACK },
    );
    expect(vmClampUnder.battle?.bossStage?.charge?.interruptLabel).toBe('打断：施弱至≥5');

    const vmClampMet = projectRunStateToViewModel(
      buildChargingBossState({
        bossWeakness: 5,
        interruptKinds: ['min_weakness'],
        interruptMinWeakness: 99,
      }),
      { content: CONTENT_PACK },
    );
    expect(vmClampMet.battle?.bossStage?.charge?.interruptLabel).toBe('打断：蓄力期再施弱即破(已有5层)');

    // 6. When interruptKinds excludes min_weakness, boss weakness >= 2 never alters interruptLabel
    const vmNoWeakRoute = projectRunStateToViewModel(
      buildChargingBossState({
        bossWeakness: 3,
        interruptKinds: ['shield_break', 'charge_lock'],
        interruptMinWeakness: 2,
      }),
      { content: CONTENT_PACK },
    );
    expect(vmNoWeakRoute.battle?.bossStage?.charge?.interruptLabel).toBe(
      '任一打断：击破护盾 或 施加封能',
    );
  });
});

// =============================================================================
// 4. [P2] liveAdapter.ts Guards for Empty/Malformed pactTargetUid & bossUid (c4a3261a)
// =============================================================================

describe('R68-B2 Fix 3 ([P2]): liveAdapter guards empty/non-string pactTargetUid and bossState.bossUid', () => {
  it('ignores empty/non-string battle.pactTargetUid instead of matching an empty-uid back enemy', () => {
    const base = enterFirstBattle(6823);
    const foeTemplate = base.battle!.enemies[0]!;
    const validFrontFoe = makeSpeciesUnit(foeTemplate, 'seal_lacquer', {
      uid: 'foe_valid_front',
      row: 'front',
      hp: 60,
      maxHp: 60,
    });
    const emptyUidBackFoe = makeSpeciesUnit(foeTemplate, 'corrode_bronze', {
      uid: '',
      row: 'back',
      hp: 50,
      maxHp: 50,
    });

    const malformedEmptyState: RunState = {
      ...base,
      battle: {
        ...base.battle!,
        enemies: [validFrontFoe, emptyUidBackFoe],
        pactTargetUid: '',
      },
    };
    const vmEmpty = projectRunStateToViewModel(malformedEmptyState, { content: CONTENT_PACK });
    // Must fall back to first living valid enemy (`foe_valid_front`), NOT match '' === '' onto `emptyUidBackFoe`!
    expect(vmEmpty.battle?.binding?.targetInstanceId).toBe('foe_valid_front');
    expect(vmEmpty.battle?.binding?.targetName).toBe('漆印兽');

    const malformedUndefinedState: RunState = {
      ...base,
      battle: {
        ...base.battle!,
        enemies: [validFrontFoe, { ...emptyUidBackFoe, uid: undefined as unknown as string }],
        pactTargetUid: undefined as unknown as null,
      },
    };
    const vmUndef = projectRunStateToViewModel(malformedUndefinedState, { content: CONTENT_PACK });
    expect(vmUndef.battle?.binding?.targetInstanceId).toBe('foe_valid_front');
    expect(vmUndef.battle?.binding?.targetName).toBe('漆印兽');
  });

  it('does NOT phase-lock a non-boss minion with empty/undefined uid when battle.bossState.bossUid is empty/undefined', () => {
    const base = enterFirstBattle(6824);
    const foeTemplate = base.battle!.enemies[0]!;
    const noCondSpecies = CONTENT_PACK.species.find(
      (s) => s.bondCondition === undefined || s.bondCondition.kind === 'none',
    );
    expect(noCondSpecies).toBeDefined();

    const boss = makeSpeciesUnit(foeTemplate, noCondSpecies!.id, {
      uid: 'foe_real_boss',
      row: 'front',
      hp: 180,
      maxHp: 200,
      shield: 0,
    });
    const emptyUidMinion = makeSpeciesUnit(foeTemplate, noCondSpecies!.id, {
      uid: '',
      row: 'back',
      hp: 65,
      maxHp: 70,
      shield: 0,
    });

    const stateEmptyBossUid: RunState = {
      ...base,
      battle: {
        ...base.battle!,
        isBoss: true,
        enemies: [boss, emptyUidMinion],
        pactTargetUid: boss.uid,
        bossState: {
          archetypeId: 'f3_fume',
          bossUid: '',
          phase: 1,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 0,
          summonCount: 0,
          charge: null,
        },
      },
    };

    // Selecting minion at index 1 (`!usingDefaultPactTarget`): empty bossUid === '' MUST NOT lock the minion!
    const vmMinion = projectRunStateToViewModel(stateEmptyBossUid, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });
    expect(vmMinion.battle?.binding?.conditionMet).toBe(true);
    expect(vmMinion.battle?.binding?.bondConditionLabel ?? '').not.toContain('终阶');

    // Control: with valid bossUid === boss.uid, Phase 1 boss IS still properly phase-locked!
    const stateValidBossUid: RunState = {
      ...stateEmptyBossUid,
      battle: {
        ...stateEmptyBossUid.battle!,
        pactTargetUid: 'other_uid',
        bossState: {
          ...stateEmptyBossUid.battle!.bossState!,
          bossUid: boss.uid,
        },
      },
    };
    const vmBoss = projectRunStateToViewModel(stateValidBossUid, {
      content: CONTENT_PACK,
      selectedTargetIndex: 0,
    });
    expect(vmBoss.battle?.binding?.conditionMet).toBe(false);
    expect(vmBoss.battle?.binding?.bondConditionLabel).toContain('终阶');
  });
});
