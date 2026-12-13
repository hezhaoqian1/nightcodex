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
import { findForbiddenTerm } from '../src/data/index';
import { VIEWPORT } from '../src/render/coords';
import { ExploreScene } from '../src/scenes/ExploreScene';
import {
  createRun,
  stateHash,
  step,
  type CreatureInstance,
  type EnemyIntent,
  type RunState,
} from '../src/sim/index';
import { mountHud } from '../src/ui/hud';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type { UiViewModel } from '../src/ui/viewModel';

// =============================================================================
// Headless DOM & Storage Harness
// =============================================================================

class TrackedElement {
  public readonly tagName: string;
  public id = '';
  public hidden = false;
  public disabled = false;
  public title = '';
  public type = '';
  public value = '';
  public placeholder = '';
  public tabIndex = 0;
  public width = 0;
  public height = 0;
  public isContentEditable = false;
  public parentNode: TrackedElement | null = null;
  public parentElement: TrackedElement | null = null;
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly style: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: TrackedElement[] = [];
  public readonly listeners: Array<{ type: string; listener: (event: unknown) => void }> = [];

  private _className = '';
  private _textContent = '';
  public classNameWrites = 0;
  public textContentWrites = 0;

  public readonly classList = {
    add: (...tokens: string[]): void => {
      for (const t of tokens) this.classList.toggle(t, true);
    },
    remove: (...tokens: string[]): void => {
      for (const t of tokens) this.classList.toggle(t, false);
    },
    toggle: (token: string, force?: boolean): boolean => {
      const tokens = this._className.split(/\s+/).filter(Boolean);
      const has = tokens.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) tokens.push(token);
      if (!want && has) tokens.splice(tokens.indexOf(token), 1);
      const next = tokens.join(' ');
      if (next !== this._className) {
        this.className = next;
      }
      return want;
    },
    contains: (token: string): boolean => this._className.split(/\s+/).filter(Boolean).includes(token),
  };

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
    if (this.tagName === 'CANVAS') {
      this.width = 300;
      this.height = 150;
    }
  }

  public get isConnected(): boolean {
    return this.parentNode !== null;
  }

  public get className(): string {
    return this._className;
  }

  public set className(val: string) {
    this.classNameWrites += 1;
    this._className = val;
  }

  public get textContent(): string {
    if (this.children.length === 0) {
      return this._textContent;
    }
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(val: string) {
    this.textContentWrites += 1;
    this._textContent = val;
    for (const c of this.children) {
      c.parentNode = null;
      c.parentElement = null;
    }
    this.children.length = 0;
  }

  public appendChild<T extends TrackedElement>(child: T): T {
    child.parentNode = this;
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  public remove(): void {
    if (this.parentNode) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
      this.parentElement = null;
    }
  }

  public replaceChildren(...nodes: TrackedElement[]): void {
    for (const c of this.children) {
      c.parentNode = null;
      c.parentElement = null;
    }
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  public addEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.push({ type, listener });
  }

  public removeEventListener(type: string, listener: (event: unknown) => void): void {
    const idx = this.listeners.findIndex((l) => l.type === type && l.listener === listener);
    if (idx >= 0) this.listeners.splice(idx, 1);
  }

  public dispatch(type: string, event: Record<string, unknown> = {}): void {
    for (const entry of [...this.listeners]) {
      if (entry.type === type) {
        entry.listener(event);
      }
    }
  }

  public contains(other: unknown): boolean {
    if (other === this) return true;
    for (const c of this.children) {
      if (c.contains(other)) return true;
    }
    return false;
  }

  public closest(selector: string): TrackedElement | null {
    let cur: TrackedElement | null = this;
    while (cur !== null) {
      if (selector === '[data-skill-slot]' && cur.dataset.skillSlot !== undefined) {
        return cur;
      }
      if (
        selector === 'button[data-relic-id]' &&
        cur.tagName === 'BUTTON' &&
        cur.dataset.relicId !== undefined
      ) {
        return cur;
      }
      cur = cur.parentNode;
    }
    return null;
  }

  public focus(): void {}
  public blur(): void {}
  public select(): void {}
  public scrollIntoView(): void {}

  public getBoundingClientRect() {
    return { left: 0, top: 0, width: 120, height: 32, right: 120, bottom: 32 };
  }

  public getContext(): CanvasRenderingContext2D {
    const noop = () => {};
    return {
      setTransform: noop,
      resetTransform: noop,
      clearRect: noop,
      save: noop,
      restore: noop,
      translate: noop,
      scale: noop,
      rotate: noop,
      beginPath: noop,
      closePath: noop,
      moveTo: noop,
      lineTo: noop,
      arc: noop,
      ellipse: noop,
      quadraticCurveTo: noop,
      bezierCurveTo: noop,
      rect: noop,
      roundRect: noop,
      fill: noop,
      stroke: noop,
      fillRect: noop,
      strokeRect: noop,
      fillText: noop,
      strokeText: noop,
      clip: noop,
      setLineDash: noop,
      drawImage: noop,
      measureText: (t: string) => ({ width: t.length * 8 }) as TextMetrics,
      createLinearGradient: () => ({ addColorStop: noop }) as unknown as CanvasGradient,
      createRadialGradient: () => ({ addColorStop: noop }) as unknown as CanvasGradient,
    } as unknown as CanvasRenderingContext2D;
  }

  public findAll(predicate: (el: TrackedElement) => boolean): TrackedElement[] {
    const out: TrackedElement[] = [];
    const visit = (node: TrackedElement): void => {
      if (predicate(node)) out.push(node);
      for (const c of node.children) visit(c);
    };
    visit(this);
    return out;
  }

  public findByClass(token: string): TrackedElement | null {
    return this.findAll((el) => el.classList.contains(token))[0] ?? null;
  }
}

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => (map.has(k) ? (map.get(k) ?? null) : null),
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
  };
}

interface FakeDomEnv {
  readonly host: TrackedElement;
  readonly createdCanvases: TrackedElement[];
  readonly windowListeners: Array<{ type: string; listener: (ev: unknown) => void }>;
  readonly restore: () => void;
}

function installFakeDom(search = '?seed=16780&fresh=1'): FakeDomEnv {
  const host = new TrackedElement('div');
  const createdCanvases: TrackedElement[] = [];
  const windowListeners: Array<{ type: string; listener: (ev: unknown) => void }> = [];
  const g = globalThis as Record<string, unknown>;
  const saved = {
    document: g.document,
    window: g.window,
    Element: g.Element,
    HTMLElement: g.HTMLElement,
    HTMLButtonElement: g.HTMLButtonElement,
    HTMLCanvasElement: g.HTMLCanvasElement,
    Node: g.Node,
  };

  const storage = createMemoryStorage();
  g.document = {
    body: host,
    activeElement: null,
    visibilityState: 'visible',
    getElementById: () => null,
    createElement: (tag: string) => {
      const el = new TrackedElement(tag);
      if (tag.toLowerCase() === 'canvas') {
        createdCanvases.push(el);
      }
      return el;
    },
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  g.window = {
    location: { search },
    localStorage: storage,
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
    addEventListener: (type: string, listener: (ev: unknown) => void) => {
      windowListeners.push({ type, listener });
    },
    removeEventListener: (type: string, listener: (ev: unknown) => void) => {
      const idx = windowListeners.findIndex((l) => l.type === type && l.listener === listener);
      if (idx >= 0) windowListeners.splice(idx, 1);
    },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  };
  g.Element = TrackedElement;
  g.HTMLElement = TrackedElement;
  g.HTMLButtonElement = TrackedElement;
  g.HTMLCanvasElement = TrackedElement;
  g.Node = TrackedElement;

  return {
    host,
    createdCanvases,
    windowListeners,
    restore: () => {
      for (const [key, val] of Object.entries(saved)) {
        if (val === undefined) delete g[key];
        else g[key] = val;
      }
    },
  };
}

let activeDom: FakeDomEnv | null = null;
afterEach(() => {
  activeDom?.restore();
  activeDom = null;
});

function makeKeyEvent(
  code: string,
  overrides: Partial<{
    key: string;
    repeat: boolean;
    ctrlKey: boolean;
    metaKey: boolean;
    altKey: boolean;
    isComposing: boolean;
    defaultPrevented: boolean;
    target: unknown;
  }> = {},
): KeyboardEvent & { readonly prevented: () => boolean } {
  let prevented = false;
  return {
    code,
    key:
      overrides.key ??
      (code.startsWith('Key') ? code.slice(3).toLowerCase() : code),
    repeat: overrides.repeat ?? false,
    ctrlKey: overrides.ctrlKey ?? false,
    metaKey: overrides.metaKey ?? false,
    altKey: overrides.altKey ?? false,
    isComposing: overrides.isComposing ?? false,
    defaultPrevented: overrides.defaultPrevented ?? false,
    target: overrides.target ?? null,
    preventDefault() {
      prevented = true;
    },
    prevented: () => prevented,
  } as unknown as KeyboardEvent & { readonly prevented: () => boolean };
}

// =============================================================================
// Battle Fixture Helpers
// =============================================================================

function walkIntoFirstBattle(
  seed: number,
  starterParty: readonly { readonly speciesId: string }[] = [
    { speciesId: 'echo_eave' },
    { speciesId: 'corrode_moss' },
    { speciesId: 'ember_candle' },
  ],
): RunState {
  let state = createRun(seed, { starterParty, content: CONTENT_PACK });
  const dirs = [
    { dir: 'up' as const, dx: 0, dy: -1 },
    { dir: 'down' as const, dx: 0, dy: 1 },
    { dir: 'left' as const, dx: -1, dy: 0 },
    { dir: 'right' as const, dx: 1, dy: 0 },
  ];
  for (let steps = 0; steps < 80 && state.phase !== 'battle'; steps += 1) {
    const { width, height, tiles, playerPos, encounters } = state.dungeon;
    const targets = new Set(
      encounters.filter((e) => !e.resolved).map((e) => `${e.pos.x},${e.pos.y}`),
    );
    const visited = new Set<string>([`${playerPos.x},${playerPos.y}`]);
    const queue: Array<{ x: number; y: number; firstDir: 'up' | 'down' | 'left' | 'right' | null }> = [
      { x: playerPos.x, y: playerPos.y, firstDir: null },
    ];
    let chosenDir: 'up' | 'down' | 'left' | 'right' | null = null;
    while (queue.length > 0 && chosenDir === null) {
      const cur = queue.shift()!;
      for (const d of dirs) {
        const nx = cur.x + d.dx;
        const ny = cur.y + d.dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const key = `${nx},${ny}`;
        if (visited.has(key) || tiles[ny * width + nx] === 'wall') continue;
        visited.add(key);
        const firstDir = cur.firstDir ?? d.dir;
        if (targets.has(key)) {
          chosenDir = firstDir;
          break;
        }
        queue.push({ x: nx, y: ny, firstDir });
      }
    }
    if (chosenDir === null) break;
    state = step(state, { type: 'move', dir: chosenDir }, CONTENT_PACK);
  }
  expect(state.phase).toBe('battle');
  expect(state.battle).not.toBeNull();
  return state;
}

function makeCustomBattleState(
  base: RunState,
  opts: {
    readonly activeIndex?: number;
    readonly partyOverrides?: ReadonlyArray<Partial<CreatureInstance> | undefined>;
    readonly enemies: readonly CreatureInstance[];
    readonly enemyIntents: readonly EnemyIntent[];
    readonly relics?: RunState['relics'];
  },
): RunState {
  const activeIndex = opts.activeIndex ?? base.party.activeIndex;
  const members = base.party.members.map((m, idx) => {
    const ov = opts.partyOverrides?.[idx];
    return ov ? { ...m, ...ov } : m;
  });
  return {
    ...base,
    ...(opts.relics !== undefined ? { relics: opts.relics } : {}),
    party: {
      ...base.party,
      activeIndex,
      members,
    },
    battle: {
      ...base.battle!,
      enemies: opts.enemies,
      enemyIntents: opts.enemyIntents,
      pactTargetUid: opts.enemies.find((e) => e !== undefined && e.hp > 0)?.uid ?? null,
    },
  };
}

function buildDuoKnellSlipBattle(opts?: {
  readonly knellHp?: number;
  readonly knellDmg?: number;
  readonly slipDmg?: number;
  readonly activeHp?: number;
  readonly mossHp?: number;
  readonly mossStatuses?: CreatureInstance['statuses'];
  readonly partyOverrides?: ReadonlyArray<Partial<CreatureInstance> | undefined>;
}): RunState {
  const base = walkIntoFirstBattle(16780, [
    { speciesId: 'echo_eave' }, // [1] Metal
    { speciesId: 'corrode_moss' }, // [2] Wood
    { speciesId: 'ember_candle' }, // [3] Fire
  ]);
  const foeTemplate = base.battle!.enemies[0]!;
  const frontMetalFoe: CreatureInstance = {
    ...foeTemplate,
    uid: 'foe_front_knell',
    speciesId: 'echo_knell', // 钟鸣兽 (Metal)
    clan: 'echo',
    element: 'metal',
    row: 'front',
    hp: opts?.knellHp ?? 64,
    maxHp: 64,
    shield: 6,
    def: 12,
    spd: 9,
    weakness: 0,
    statuses: [],
  };
  const backWoodFoe: CreatureInstance = {
    ...foeTemplate,
    uid: 'foe_back_slip',
    speciesId: 'seal_slip', // 简印兽 (Wood)
    clan: 'seal',
    element: 'wood',
    row: 'back',
    hp: 48,
    maxHp: 48,
    shield: 10,
    def: 10,
    spd: 11,
    weakness: 0,
    statuses: [],
  };
  const knellDmg = opts?.knellDmg ?? 10;
  const slipDmg = opts?.slipDmg ?? 0;

  return makeCustomBattleState(base, {
    activeIndex: 0,
    partyOverrides: opts?.partyOverrides ?? [
      {
        hp: opts?.activeHp ?? 80,
        maxHp: 80,
        shield: 0,
        atk: 18,
        spd: 16,
        charge: 0, // [L] corrode_dissolve needs charge 1 -> blocked!
        element: 'metal',
        skillIds: ['echo_bell', 'corrode_spore', 'corrode_dissolve'],
        statuses: [],
      },
      {
        hp: opts?.mossHp ?? 84,
        maxHp: 84,
        shield: 0,
        spd: 14,
        element: 'wood',
        statuses: opts?.mossStatuses ?? [],
      },
      {
        hp: 84,
        maxHp: 84,
        shield: 0,
        spd: 11,
        element: 'fire',
        statuses: [],
      },
    ],
    enemies: [frontMetalFoe, backWoodFoe],
    enemyIntents: [
      {
        actorUid: frontMetalFoe.uid,
        skillId: knellDmg > 0 ? 'corrode_rend' : 'seal_bulwark',
        targetSide: knellDmg > 0 ? 'player' : 'enemy',
        targetRow: 'front',
        estimatedDamage: knellDmg,
      },
      {
        actorUid: backWoodFoe.uid,
        skillId: slipDmg > 0 ? 'basic_strike' : 'seal_bulwark',
        targetSide: slipDmg > 0 ? 'player' : 'enemy',
        targetRow: 'front',
        estimatedDamage: slipDmg,
      },
    ],
  });
}

// =============================================================================
// Part 1: HUD Keyboard Skill Inspect (`cycleSkillInspect` / `clearSkillInspect`)
// =============================================================================

describe('Track I Part 1 — HudController keyboard skill inspect API', () => {
  it('cycles 0 -> 1 -> 2 -> closed across 3-skill active unit (including blocked skills), refreshes live on [Tab] target change, and auto-closes outside battle', () => {
    activeDom = installFakeDom();
    const state = buildDuoKnellSlipBattle();
    const vmFront = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    const vmBack = projectRunStateToViewModel(state, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });

    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onCycleTarget: () => {},
      onAttemptPact: () => {},
      onFlee: () => {},
    });
    expect(typeof hud.cycleSkillInspect).toBe('function');
    expect(typeof hud.clearSkillInspect).toBe('function');

    const canvasCountAfterMount = activeDom.createdCanvases.length;
    hud.update(vmFront, { isPreview: false });

    const root = activeDom.host.findByClass('nc-hud')!;
    const popover = activeDom.host.findByClass('nc-skill-popover')!;
    const popTitle = popover.findByClass('nc-skill-pop-title')!;
    const popBadges = popover.findByClass('nc-skill-pop-badges')!;
    const popStatus = popover.findByClass('nc-skill-pop-status')!;
    const impactTarget = popover.findByClass('nc-skill-impact-target')!;
    const impactMatchup = popover.findByClass('nc-skill-impact-matchup')!;
    const impactEffect = popover.findByClass('nc-skill-impact-effect')!;
    const skillWraps = activeDom.host.findAll((el) => el.classList.contains('nc-skill-slot'));
    const skillBtns = skillWraps.map((w) => w.findByClass('nc-battle-action-btn')!);

    // Keyboard discoverability in native skill button titles without adding extra bar buttons
    expect(skillBtns).toHaveLength(3);
    for (const btn of skillBtns) {
      expect(btn.title).toContain('按 [I] 切换招式预览');
    }
    expect(popover.hidden).toBe(true);

    // 1st press [I]: opens slot 0 ([J] echo_bell -> auto-snipes back Wood 简印兽, metal advantage 1.35x)
    expect(hud.cycleSkillInspect!()).toBe(0);
    expect(popover.hidden).toBe(false);
    expect(root.classList.contains('nc-hud--skill-open')).toBe(true);
    expect(skillWraps[0]!.classList.contains('nc-skill-slot--inspected')).toBe(true);
    expect(skillWraps[1]!.classList.contains('nc-skill-slot--inspected')).toBe(false);
    expect(popTitle.textContent).toContain('[J]');
    expect(popBadges.textContent).toContain('[I]');
    expect(impactTarget.textContent).toBe('命中 简印兽·后排');
    expect(impactMatchup.hidden).toBe(false);
    expect(impactMatchup.textContent).toBe('▲ 克制 1.35×');
    // Preserves R11 child order: head(0), status(1), desc(2), impact(3)
    expect(popover.children.map((c) => c.className)).toEqual([
      'nc-skill-pop-head',
      'nc-skill-pop-status',
      'nc-skill-pop-desc',
      'nc-skill-popover-impact nc-num',
    ]);

    // 2nd press [I]: advances to slot 1 ([K] corrode_spore -> targets front Metal 钟鸣兽, wood disadvantaged 0.75x!)
    expect(hud.cycleSkillInspect!()).toBe(1);
    expect(popover.hidden).toBe(false);
    expect(skillWraps[0]!.classList.contains('nc-skill-slot--inspected')).toBe(false);
    expect(skillWraps[1]!.classList.contains('nc-skill-slot--inspected')).toBe(true);
    expect(popTitle.textContent).toContain('[K]');
    expect(impactTarget.textContent).toBe('命中 钟鸣兽·前排');
    expect(impactMatchup.hidden).toBe(false);
    expect(impactMatchup.textContent).toBe('▼ 被克 0.75×');
    const frontDamageText = impactEffect.textContent;

    // Live [Tab] target switch while [I]-pinned popover is open: MUST stay open & refresh impactPreview live!
    hud.update(vmBack, { isPreview: false });
    expect(popover.hidden).toBe(false);
    expect(skillWraps[1]!.classList.contains('nc-skill-slot--inspected')).toBe(true);
    expect(impactTarget.textContent).toBe('命中 简印兽·后排');
    expect(impactMatchup.hidden).toBe(true); // wood vs wood = neutral
    expect(impactEffect.textContent).not.toBe(frontDamageText);

    // Steady-frame memoization: unchanged hud.update() performs ZERO extra DOM writes on popover!
    const titleWritesBefore = popTitle.textContentWrites;
    const effectWritesBefore = impactEffect.textContentWrites;
    hud.update(vmBack, { isPreview: false });
    expect(popTitle.textContentWrites).toBe(titleWritesBefore);
    expect(impactEffect.textContentWrites).toBe(effectWritesBefore);

    // 3rd press [I]: advances to slot 2 ([L] blocked skill still inspectable with blocked reason!)
    expect(hud.cycleSkillInspect!()).toBe(2);
    expect(popover.hidden).toBe(false);
    expect(skillWraps[2]!.classList.contains('nc-skill-slot--inspected')).toBe(true);
    expect(popTitle.textContent).toContain('[L]');
    expect(popStatus.hidden).toBe(false);
    expect(popStatus.textContent).toContain('当前不可施放');

    // 4th press [I]: cycles past last skill -> closes cleanly and returns null
    expect(hud.cycleSkillInspect!()).toBeNull();
    expect(popover.hidden).toBe(true);
    expect(root.classList.contains('nc-hud--skill-open')).toBe(false);
    expect(skillWraps.every((w) => !w.classList.contains('nc-skill-slot--inspected'))).toBe(true);

    // 5th press [I]: re-opens cleanly at slot 0, then clearSkillInspect() closes cleanly
    expect(hud.cycleSkillInspect!()).toBe(0);
    expect(popover.hidden).toBe(false);
    hud.clearSkillInspect!();
    expect(popover.hidden).toBe(true);
    expect(root.classList.contains('nc-hud--skill-open')).toBe(false);
    expect(skillWraps[0]!.classList.contains('nc-skill-slot--inspected')).toBe(false);

    // Re-open, then transition out of battle (explore) -> auto-closes & cycleSkillInspect returns null
    expect(hud.cycleSkillInspect!()).toBe(0);
    expect(popover.hidden).toBe(false);
    const exploreVm: UiViewModel = { ...vmBack, phase: 'explore', battle: null };
    hud.update(exploreVm, { isPreview: false });
    expect(popover.hidden).toBe(true);
    expect(hud.cycleSkillInspect!()).toBeNull();

    // Non-interactive battle entrance fade-in (alpha < 0.99) blocks opening popover
    hud.update(vmFront, { isPreview: false, battleHudAlpha: 0.4 });
    expect(hud.cycleSkillInspect!()).toBeNull();
    expect(popover.hidden).toBe(true);

    // Single-skill active unit cycles 0 -> null and omits `[I]` next-skill badge
    const oneSkillVm: UiViewModel = {
      ...vmFront,
      battle: {
        ...vmFront.battle!,
        activeSkills: [vmFront.battle!.activeSkills![0]!],
      },
    };
    hud.update(oneSkillVm, { isPreview: false, battleHudAlpha: 1 });
    expect(hud.cycleSkillInspect!()).toBe(0);
    expect(popBadges.textContent).not.toContain('[I]');
    expect(hud.cycleSkillInspect!()).toBeNull();

    // Zero extra <canvas> allocations
    expect(activeDom.createdCanvases.length).toBe(canvasCountAfterMount);

    hud.destroy();
    // Safe post-destroy no-ops
    expect(hud.cycleSkillInspect!()).toBeNull();
    expect(() => hud.clearSkillInspect!()).not.toThrow();
  });
});

// =============================================================================
// Part 2: ExploreScene `[I]` Keybinding, `[Tab]` Live Refresh, `[Escape]` & Action Clear
// =============================================================================

describe('Track I Part 2 — ExploreScene [I] keyboard skill preview & lifecycle guards', () => {
  interface ExploreSceneAccess {
    runState: RunState | null;
    currentVm: UiViewModel;
    selectedTargetIndex: number;
    hasManualTargetSelection: boolean;
    battleOutroRemainingSec: number;
    battleEntrance: {
      start: (opts: {
        isBoss: boolean;
        reducedMotion: boolean;
        enemyWorldPos: { x: number; y: number };
        playerWorldPos: { x: number; y: number };
      }) => void;
      isActive: () => boolean;
    };
    codexModal: { open: (c: UiViewModel['codex']) => void; close: () => void; isOpen: () => boolean } | null;
    shrineOfferModal: { isOpen: () => boolean } | null;
    sanctuaryModal: { isOpen: () => boolean } | null;
    pactReplaceModal: { isOpen: () => boolean; close: () => void } | null;
    create: () => void;
    refreshViewModel: () => void;
    onKeyDown: (ev: KeyboardEvent) => void;
    dispose: () => void;
  }

  function createMountedBattleScene(): {
    readonly scene: ExploreSceneAccess;
    readonly host: TrackedElement;
    readonly battleState: RunState;
  } {
    activeDom = installFakeDom('?seed=16780&fresh=1');
    const scene = new ExploreScene({
      uiContainer: activeDom.host as unknown as HTMLElement,
    }) as unknown as ExploreSceneAccess;
    scene.create();
    const battleState = buildDuoKnellSlipBattle();
    scene.runState = battleState;
    scene.selectedTargetIndex = 0;
    scene.hasManualTargetSelection = false;
    scene.refreshViewModel();
    return { scene, host: activeDom.host, battleState };
  }

  it('cycles skill popover on [I] with zero turn/RNG advance, live-refreshes on [Tab], closes on [Escape], and clears on battle actions & modals', () => {
    const { scene, host } = createMountedBattleScene();
    try {
      const popover = host.findByClass('nc-skill-popover')!;
      const popTitle = popover.findByClass('nc-skill-pop-title')!;
      const impactTarget = popover.findByClass('nc-skill-impact-target')!;
      const impactMatchup = popover.findByClass('nc-skill-impact-matchup')!;

      const hashBefore = stateHash(scene.runState!);
      const turnBefore = scene.runState!.battle!.turn;
      const rngBefore = scene.runState!.rngState;

      // 1. Press [I] -> opens slot 0 ([J]) with ZERO turn / RNG / stateHash advance
      const evI1 = makeKeyEvent('KeyI');
      scene.onKeyDown(evI1);
      expect(evI1.prevented()).toBe(true);
      expect(popover.hidden).toBe(false);
      expect(popTitle.textContent).toContain('[J]');
      expect(stateHash(scene.runState!)).toBe(hashBefore);
      expect(scene.runState!.battle!.turn).toBe(turnBefore);
      expect(scene.runState!.rngState).toBe(rngBefore);

      // 2. Press [I] again -> advances to slot 1 ([K] corrode_spore -> targets front Metal 钟鸣兽)
      scene.onKeyDown(makeKeyEvent('KeyI'));
      expect(popover.hidden).toBe(false);
      expect(popTitle.textContent).toContain('[K]');
      expect(impactTarget.textContent).toBe('命中 钟鸣兽·前排');
      expect(impactMatchup.textContent).toBe('▼ 被克 0.75×');

      // 3. Press [Tab] while [I] preview is open: for echo_eave (`rowTarget='back'`), 1st [Tab] locks front 0 ([R105-Play-1]),
      //    2nd [Tab] shifts to back Wood 简印兽 while popover stays open and live-updates!
      scene.onKeyDown(makeKeyEvent('Tab', { key: 'Tab' }));
      expect(scene.selectedTargetIndex).toBe(0);
      expect(scene.hasManualTargetSelection).toBe(true);
      expect(popover.hidden).toBe(false);
      scene.onKeyDown(makeKeyEvent('Tab', { key: 'Tab' }));
      expect(scene.selectedTargetIndex).toBe(1);
      expect(popover.hidden).toBe(false);
      expect(popTitle.textContent).toContain('[K]');
      expect(impactTarget.textContent).toBe('命中 简印兽·后排');
      expect(impactMatchup.hidden).toBe(true);
      expect(stateHash(scene.runState!)).toBe(hashBefore);

      // 4. Press [Escape] during battle -> closes open skill popover cleanly with zero turn advance
      scene.onKeyDown(makeKeyEvent('Escape', { key: 'Escape' }));
      expect(popover.hidden).toBe(true);
      expect(stateHash(scene.runState!)).toBe(hashBefore);

      // 5. Re-open with [I], then open Codex [C] -> popover clears cleanly
      scene.onKeyDown(makeKeyEvent('KeyI'));
      expect(popover.hidden).toBe(false);
      scene.onKeyDown(makeKeyEvent('KeyC'));
      expect(scene.codexModal?.isOpen()).toBe(true);
      expect(popover.hidden).toBe(true);
      // While Codex modal is open, [I] MUST NOT reopen skill popover!
      scene.onKeyDown(makeKeyEvent('KeyI'));
      expect(popover.hidden).toBe(true);
      scene.codexModal?.close();

      // 5b. Re-open with [I], then press [P] on full 3-member party with pactable target -> opens PactReplaceModal & clears skill popover!
      const basePactBattle = buildDuoKnellSlipBattle();
      const pactableBattle: RunState = {
        ...basePactBattle,
        battle: {
          ...basePactBattle.battle!,
          enemies: basePactBattle.battle!.enemies.map((e, i) =>
            i === 0 ? { ...e, hp: 20, shield: 0, weakness: 3 } : e,
          ),
          pactFactors: {
            ...basePactBattle.battle!.pactFactors,
            conditionMet: true,
          },
        },
      };
      scene.runState = pactableBattle;
      scene.selectedTargetIndex = 0;
      scene.refreshViewModel();
      scene.onKeyDown(makeKeyEvent('KeyI'));
      expect(popover.hidden).toBe(false);
      scene.onKeyDown(makeKeyEvent('KeyP'));
      expect(scene.pactReplaceModal?.isOpen()).toBe(true);
      expect(popover.hidden).toBe(true);
      // While PactReplaceModal is open, [I] MUST NOT reopen skill popover!
      scene.onKeyDown(makeKeyEvent('KeyI'));
      expect(popover.hidden).toBe(true);
      scene.pactReplaceModal?.close();

      // 6. Re-open with [I], then execute battle action [J] -> popover clears cleanly!
      scene.onKeyDown(makeKeyEvent('KeyI'));
      expect(popover.hidden).toBe(false);
      scene.onKeyDown(makeKeyEvent('KeyJ'));
      expect(popover.hidden).toBe(true);
      expect(scene.runState!.battle!.turn).toBeGreaterThan(turnBefore);

      // 7. Re-open with [I], then switch ally [2] -> popover clears cleanly!
      scene.onKeyDown(makeKeyEvent('KeyI'));
      expect(popover.hidden).toBe(false);
      scene.onKeyDown(makeKeyEvent('Digit2', { key: '2' }));
      expect(popover.hidden).toBe(true);

      // 8. Re-open with [I], then flee [F] (exits battle) -> popover clears cleanly!
      scene.onKeyDown(makeKeyEvent('KeyI'));
      expect(popover.hidden).toBe(false);
      scene.onKeyDown(makeKeyEvent('KeyF'));
      expect(scene.runState!.phase).toBe('explore');
      expect(popover.hidden).toBe(true);
    } finally {
      scene.dispose();
    }
  });

  it('blocks [I] during explore, key-repeat, IME composition, editable inputs, active battle entrance, and battle outro', () => {
    const { scene, host } = createMountedBattleScene();
    try {
      const popover = host.findByClass('nc-skill-popover')!;

      // Repeat event blocked
      scene.onKeyDown(makeKeyEvent('KeyI', { repeat: true }));
      expect(popover.hidden).toBe(true);

      // IME isComposing & Process key blocked
      scene.onKeyDown(makeKeyEvent('KeyI', { isComposing: true }));
      expect(popover.hidden).toBe(true);
      scene.onKeyDown(makeKeyEvent('KeyI', { key: 'Process' }));
      expect(popover.hidden).toBe(true);

      // Modifier shortcuts (Ctrl+I / Alt+I / Meta+I) blocked
      scene.onKeyDown(makeKeyEvent('KeyI', { ctrlKey: true }));
      scene.onKeyDown(makeKeyEvent('KeyI', { altKey: true }));
      scene.onKeyDown(makeKeyEvent('KeyI', { metaKey: true }));
      expect(popover.hidden).toBe(true);

      // Editable input target blocked (must be connected in DOM per [R120-2])
      const inputEl = new TrackedElement('input');
      host.appendChild(inputEl);
      scene.onKeyDown(makeKeyEvent('KeyI', { target: inputEl }));
      expect(popover.hidden).toBe(true);
      inputEl.remove();

      // Active battle entrance ([R102-Play-1]): pressing unrelated [I] neither skips locked entrance nor opens popover;
      // explicit [Space] skips entrance cleanly, and the subsequent [I] opens slot 0 popover!
      scene.battleEntrance.start({
        reducedMotion: false,
        isBoss: false,
        enemyWorldPos: { x: 640, y: 360 },
        playerWorldPos: { x: 580, y: 360 },
      });
      expect(scene.battleEntrance.isActive()).toBe(true);
      scene.onKeyDown(makeKeyEvent('KeyI'));
      expect(scene.battleEntrance.isActive()).toBe(true);
      expect(popover.hidden).toBe(true);
      scene.onKeyDown(makeKeyEvent('Space', { key: ' ' }));
      expect(scene.battleEntrance.isActive()).toBe(false);
      expect(popover.hidden).toBe(true);
      scene.onKeyDown(makeKeyEvent('KeyI'));
      expect(popover.hidden).toBe(false);
      scene.onKeyDown(makeKeyEvent('Escape', { key: 'Escape' }));
      expect(popover.hidden).toBe(true);

      // Active battle outro blocks [I]
      scene.battleOutroRemainingSec = 0.4;
      scene.onKeyDown(makeKeyEvent('KeyI'));
      expect(popover.hidden).toBe(true);
      scene.battleOutroRemainingSec = 0;

      // Explore phase blocks [I]
      const exploreRun = createRun(16780, {
        starterParty: [
          { speciesId: 'echo_eave' },
          { speciesId: 'corrode_moss' },
          { speciesId: 'ember_candle' },
        ],
        content: CONTENT_PACK,
      });
      scene.runState = exploreRun;
      scene.refreshViewModel();
      const exploreHashBefore = stateHash(scene.runState);
      const evExplore = makeKeyEvent('KeyI');
      scene.onKeyDown(evExplore);
      expect(evExplore.prevented()).toBe(false);
      expect(popover.hidden).toBe(true);
      expect(stateHash(scene.runState)).toBe(exploreHashBefore);
    } finally {
      scene.dispose();
    }
  });

  it('[RedTeam 24b4ea97 P2 #5] ExploreScene.onKeyDown survives undefined globalThis.HTMLElement without ReferenceError and still guards editable targets', () => {
    const { scene, host } = createMountedBattleScene();
    const origHtmlElDesc = Object.getOwnPropertyDescriptor(globalThis, 'HTMLElement');
    try {
      const popover = host.findByClass('nc-skill-popover')!;
      Object.defineProperty(globalThis, 'HTMLElement', {
        configurable: true,
        writable: true,
        value: undefined,
      });

      // Editable target without global HTMLElement MUST NOT throw and MUST block [I]
      const fakeInput = { tagName: 'INPUT', isContentEditable: false };
      expect(() =>
        scene.onKeyDown(makeKeyEvent('KeyI', { target: fakeInput })),
      ).not.toThrow();
      expect(popover.hidden).toBe(true);

      // Non-editable target without global HTMLElement MUST NOT throw and MUST open [I]
      expect(() =>
        scene.onKeyDown(makeKeyEvent('KeyI', { target: { tagName: 'DIV', isContentEditable: false } })),
      ).not.toThrow();
      expect(popover.hidden).toBe(false);
    } finally {
      if (origHtmlElDesc !== undefined) {
        Object.defineProperty(globalThis, 'HTMLElement', origHtmlElDesc);
      } else {
        delete (globalThis as { HTMLElement?: unknown }).HTMLElement;
      }
      scene.dispose();
    }
  });
});

// =============================================================================
// Part 3: Cross-Enemy Counter Badge Coherence (`侧克 ▼` & `克·承压!`) + HUD
// =============================================================================

describe('Track I Part 3 — Cross-Enemy Counter Badge Coherence (侧克 ▼ & 克·承压!)', () => {
  it('emits 侧克 ▼ (disadvantage, highRisk: true) for Wood 苔蚀兽 when [Tab] targets neutral back Wood 简印兽 while front Metal 钟鸣兽 lives (both low & heavy damage), handles forced switch & lethal override, and clears cleanly once 钟鸣兽 faints', () => {
    // 1. Low-damage case (exact battle1_tab_back_meta.png regression: 10 dmg -> 14 vs wood < 45% of 84!)
    const lowDmgState = buildDuoKnellSlipBattle({ knellDmg: 10, slipDmg: 0, mossHp: 84 });
    const lowVm = projectRunStateToViewModel(lowDmgState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1, // 简印兽 (Wood)
    });
    const mossLow = lowVm.party[1]?.switchForecast;
    expect(mossLow).toBeDefined();
    expect(mossLow?.matchup).toBe('neutral');
    expect(mossLow?.counteredByEnemyElement).toBeNull();
    expect(mossLow?.targetName).toBe('简印兽');
    expect(mossLow?.isForcedSwitch).toBe(false);
    expect(mossLow?.lethalRisk).toBe(false);
    expect(mossLow?.highRisk).toBe(true);
    expect(mossLow?.badgeLabel).toBe('侧克 ▼');
    expect(mossLow?.badgeTone).toBe('disadvantage');
    expect(mossLow?.tooltip).toContain('目标「简印兽」(木行)');
    expect(mossLow?.tooltip).toContain('另受场上金行克制');
    expect(mossLow?.tooltip).toContain('1.35×');
    expect(findForbiddenTerm(mossLow!.tooltip)).toBeNull();
    expect(findForbiddenTerm(mossLow!.badgeLabel!)).toBeNull();

    // 2. Heavy-damage case (>= 45% HP, non-lethal): still emits 侧克 ▼ (disadvantage) with no severity inversion!
    const heavyDmgState = buildDuoKnellSlipBattle({ knellDmg: 20, slipDmg: 12, mossHp: 80 });
    const heavyVm = projectRunStateToViewModel(heavyDmgState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });
    const mossHeavy = heavyVm.party[1]?.switchForecast;
    expect(mossHeavy?.matchup).toBe('neutral');
    expect(mossHeavy?.highRisk).toBe(true);
    expect(mossHeavy?.lethalRisk).toBe(false);
    expect(mossHeavy?.badgeLabel).toBe('侧克 ▼');
    expect(mossHeavy?.badgeTone).toBe('disadvantage');

    // 3. Lethal incoming damage still overrides 侧克 ▼ with 危·致死 (lethal)!
    const lethalState = buildDuoKnellSlipBattle({ knellDmg: 20, slipDmg: 12, mossHp: 20 });
    const lethalVm = projectRunStateToViewModel(lethalState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });
    const mossLethal = lethalVm.party[1]?.switchForecast;
    expect(mossLethal?.lethalRisk).toBe(true);
    expect(mossLethal?.highRisk).toBe(true);
    expect(mossLethal?.badgeLabel).toBe('危·致死');
    expect(mossLethal?.badgeTone).toBe('lethal');

    // 4. Forced switch (active fainted): emits 侧克 ▼ (disadvantage) with highRisk: false & explanatory tooltip!
    const forcedState = buildDuoKnellSlipBattle({ activeHp: 0, knellDmg: 16, slipDmg: 10, mossHp: 20 });
    const forcedVm = projectRunStateToViewModel(forcedState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });
    const mossForced = forcedVm.party[1]?.switchForecast;
    expect(mossForced?.isForcedSwitch).toBe(true);
    expect(mossForced?.highRisk).toBe(false);
    expect(mossForced?.lethalRisk).toBe(false);
    expect(mossForced?.badgeLabel).toBe('侧克 ▼');
    expect(mossForced?.badgeTone).toBe('disadvantage');
    expect(mossForced?.tooltip).toContain('主战已退场');
    expect(mossForced?.tooltip).toContain('目标「简印兽」(木行)');
    expect(mossForced?.tooltip).toContain('另受场上金行克制');

    // 5. Once front countering Metal 钟鸣兽 is defeated (hp: 0), 侧克 ▼ disappears cleanly!
    const deadKnellLowState = buildDuoKnellSlipBattle({ knellHp: 0, knellDmg: 10, slipDmg: 10, mossHp: 84 });
    const deadKnellLowVm = projectRunStateToViewModel(deadKnellLowState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });
    const mossSafe = deadKnellLowVm.party[1]?.switchForecast;
    expect(mossSafe?.matchup).toBe('neutral');
    expect(mossSafe?.highRisk).toBe(false);
    expect(mossSafe?.badgeLabel).toBeNull();
    expect(mossSafe?.badgeTone).toBeNull();
    expect(mossSafe?.tooltip).not.toContain('另受场上金行克制');

    // When countering foe is dead AND remaining neutral foe deals >= 45% heavy damage -> still emits 承压 ! (risk)
    const deadKnellHeavyState = buildDuoKnellSlipBattle({ knellHp: 0, knellDmg: 0, slipDmg: 30, mossHp: 60 });
    const deadKnellHeavyVm = projectRunStateToViewModel(deadKnellHeavyState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });
    const mossRisk = deadKnellHeavyVm.party[1]?.switchForecast;
    expect(mossRisk?.matchup).toBe('neutral');
    expect(mossRisk?.highRisk).toBe(true);
    expect(mossRisk?.badgeLabel).toBe('承压 !');
    expect(mossRisk?.badgeTone).toBe('risk');
  });

  it('sets highRisk: true on advantage bench unit when another living foe counters it (rendering R17 克·承压! in HUD) and keeps Track G status pill capping coherent with 侧克 ▼ + EOT warning', () => {
    activeDom = installFakeDom();
    const base = walkIntoFirstBattle(16780, [
      { speciesId: 'echo_eave' }, // [1] active Metal
      { speciesId: 'corrode_moss' }, // [2] bench Wood (counters back Earth, countered by front Metal!)
      { speciesId: 'ember_candle' }, // [3] bench Fire
    ]);
    const foeTemplate = base.battle!.enemies[0]!;
    const frontMetalFoe: CreatureInstance = {
      ...foeTemplate,
      uid: 'foe_front_metal',
      speciesId: 'echo_knell',
      clan: 'echo',
      element: 'metal',
      row: 'front',
      hp: 64,
      maxHp: 64,
      spd: 9,
      statuses: [],
    };
    const backEarthFoe: CreatureInstance = {
      ...foeTemplate,
      uid: 'foe_back_earth',
      speciesId: 'seal_stele',
      clan: 'seal',
      element: 'earth',
      row: 'back',
      hp: 60,
      maxHp: 60,
      spd: 8,
      statuses: [],
    };

    // Low incoming damage (8 dmg -> 11 vs wood < 45% of 84), Wood bench targets Earth foe (advantage 1.35x!)
    // while front Metal foe is STILL alive -> highRisk: true -> HUD renders `克·承压!`!
    const advSideCounterState = makeCustomBattleState(base, {
      activeIndex: 0,
      partyOverrides: [
        { hp: 80, maxHp: 80, shield: 0, spd: 16, element: 'metal', statuses: [] },
        { hp: 84, maxHp: 84, shield: 0, spd: 14, element: 'wood', statuses: [] },
        { hp: 84, maxHp: 84, shield: 0, spd: 11, element: 'fire', statuses: [] },
      ],
      enemies: [frontMetalFoe, backEarthFoe],
      enemyIntents: [
        {
          actorUid: frontMetalFoe.uid,
          skillId: 'corrode_rend',
          targetSide: 'player',
          targetRow: 'front',
          estimatedDamage: 8,
        },
        {
          actorUid: backEarthFoe.uid,
          skillId: 'seal_bulwark',
          targetSide: 'enemy',
          targetRow: 'front',
          estimatedDamage: 0,
        },
      ],
    });

    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    const advVm = projectRunStateToViewModel(advSideCounterState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1, // Earth foe
    });
    const mossAdv = advVm.party[1]?.switchForecast;
    expect(mossAdv?.matchup).toBe('advantage');
    expect(mossAdv?.countersEnemyElement).toBe('earth');
    expect(mossAdv?.highRisk).toBe(true);
    expect(mossAdv?.lethalRisk).toBe(false);
    expect(mossAdv?.badgeLabel).toBe('克敌 ▲');
    expect(mossAdv?.badgeTone).toBe('advantage');
    expect(mossAdv?.tooltip).toContain('另受场上金行克制');

    hud.update(advVm, { isPreview: false });
    const slots = activeDom.host.findAll((el) => el.classList.contains('nc-party-slot'));
    const sw1 = slots[1]!.findByClass('nc-switch-badge')!;
    expect(sw1.hidden).toBe(false);
    expect(sw1.textContent).toBe('克·承压!');
    expect(sw1.classList.contains('nc-switch-badge--advantage')).toBe(true);
    expect(sw1.classList.contains('nc-switch-badge--high-risk')).toBe(true);

    // Once front Metal foe faints (hp: 0), bench [2] returns to clean green `克敌 ▲` (highRisk: false)!
    const clearedAdvState = makeCustomBattleState(advSideCounterState, {
      enemies: [{ ...frontMetalFoe, hp: 0 }, backEarthFoe],
      enemyIntents: advSideCounterState.battle!.enemyIntents,
    });
    const clearedAdvVm = projectRunStateToViewModel(clearedAdvState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });
    expect(clearedAdvVm.party[1]?.switchForecast?.highRisk).toBe(false);
    hud.update(clearedAdvVm, { isPreview: false });
    expect(sw1.textContent).toBe('克敌 ▲');
    expect(sw1.classList.contains('nc-switch-badge--high-risk')).toBe(false);

    // Track G status pill capping coherence: 侧克 ▼ + EOT warning (corrode 4 -> 末-9) + 3 statuses ->
    // caps to 1 visible status pill (prioritizing `蚀4`) + `+2` overflow, and expands to 2 + `+1` once countering foe faints!
    const sideCounterEotState = buildDuoKnellSlipBattle({
      knellDmg: 10,
      slipDmg: 0,
      mossHp: 60,
      mossStatuses: [
        { id: 'ember', stacks: 2, duration: 2 },
        { id: 'corrode', stacks: 4, duration: 2 },
        { id: 'seal', stacks: 3, duration: 2 },
      ],
    });
    const sideEotVm = projectRunStateToViewModel(sideCounterEotState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });
    hud.update(sideEotVm, { isPreview: false });

    const eot1 = slots[1]!.findByClass('nc-eot-badge')!;
    const pills1 = slots[1]!.findByClass('nc-status-pills')!;
    expect(sw1.hidden).toBe(false);
    expect(sw1.textContent).toBe('侧克 ▼');
    expect(sw1.classList.contains('nc-switch-badge--disadvantage')).toBe(true);
    expect(eot1.hidden).toBe(false);
    expect(eot1.textContent).toBe('末-9');
    expect(pills1.hidden).toBe(false);
    expect(pills1.children).toHaveLength(2);
    expect(pills1.children[0]!.textContent).toBe('蚀4');
    expect(pills1.children[1]!.textContent).toBe('+2');

    // Defeat countering front foe -> 侧克 ▼ hides -> status pills immediately expand back to 2 + `+1`!
    const eotOnlyState = buildDuoKnellSlipBattle({
      knellHp: 0,
      knellDmg: 10,
      slipDmg: 0,
      mossHp: 60,
      mossStatuses: [
        { id: 'ember', stacks: 2, duration: 2 },
        { id: 'corrode', stacks: 4, duration: 2 },
        { id: 'seal', stacks: 3, duration: 2 },
      ],
    });
    const eotOnlyVm = projectRunStateToViewModel(eotOnlyState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });
    hud.update(eotOnlyVm, { isPreview: false });
    expect(sw1.hidden).toBe(true);
    expect(eot1.hidden).toBe(false);
    expect(pills1.children).toHaveLength(3);
    expect(pills1.children[2]!.textContent).toBe('+1');

    hud.destroy();
  });

  it('enforces zero forbidden terms and >=12px CSS typography across all Track I touched files', () => {
    const ownedFiles = [
      'src/ui/liveAdapter.ts',
      'src/ui/hud.ts',
      'src/scenes/ExploreScene.ts',
      'src/ui/styles.css',
      'tests/battle-keyboard-inspect-and-side-counter.test.ts',
    ];
    for (const rel of ownedFiles) {
      const content = fs.readFileSync(path.resolve(rel), 'utf8');
      expect(findForbiddenTerm(content), `${rel} must contain zero forbidden terms`).toBeNull();
    }

    const css = fs.readFileSync(path.resolve('src/ui/styles.css'), 'utf8');
    const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');
    for (const m of stripped.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/gi)) {
      expect(Number.parseFloat(m[1] ?? '0')).toBeGreaterThanOrEqual(VIEWPORT.minFontPx);
    }
  });
});
