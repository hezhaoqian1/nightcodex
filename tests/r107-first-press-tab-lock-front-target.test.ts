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
import type { BattleEntranceDirector } from '../src/render/battleEntrance';
import { ExploreScene } from '../src/scenes/ExploreScene';
import {
  resolveBackRowSnipeTargetIndex,
  resolveBossBattleTacticalHint,
} from '../src/scenes/sceneHelpers';
import {
  createRun,
  step,
  type CreatureInstance,
  type Direction,
  type Input,
  type RunState,
  type StarterCreatureSpec,
} from '../src/sim/index';
import type { UiViewModel } from '../src/ui/viewModel';

interface ExploreSceneR107Access {
  runState: RunState | null;
  currentVm: UiViewModel;
  audio: { playCue?: (id: string, opts?: unknown) => void } | null;
  battleEntrance: BattleEntranceDirector;
  selectedTargetIndex: number;
  hasManualTargetSelection: boolean;
  isPreview: boolean;
  battleTurnCadenceRemainingSec: number;
  deferredBattleTurnAction: unknown;
  lastDispatchedBattleTurnAction: unknown;
  lastDispatchedBattleActorUid: string | null;
  lastDispatchedPactAttemptConsumed: boolean;
  onKeyDown(ev: KeyboardEvent): void;
  onKeyUp(ev: KeyboardEvent): void;
  update(time: number, delta: number): void;
  dispatch(input: Input, isRepeat?: boolean, glideCarryoverSec?: number): void;
  cycleBattleTarget(preserveSameFrameGuard?: boolean): void;
  selectBattleTarget(targetIndex: number): void;
  refreshViewModel(): void;
  create(): void;
  dispose(): void;
}

const DIR_TO_KEY: Readonly<Record<Direction, string>> = {
  right: 'ArrowRight',
  left: 'ArrowLeft',
  down: 'ArrowDown',
  up: 'ArrowUp',
};

function makeKey(
  code: string,
  opts?: { readonly key?: string; readonly repeat?: boolean; readonly shiftKey?: boolean },
): KeyboardEvent {
  return {
    code,
    key: opts?.key ?? code,
    repeat: opts?.repeat === true,
    shiftKey: opts?.shiftKey === true,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    defaultPrevented: false,
    target: null,
    preventDefault() {},
    stopPropagation() {},
    stopImmediatePropagation() {},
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
    rollStarterAffixes: false,
    shrineChoiceMode: true,
  });
  const d = st.dungeon;
  const enc = d.encounters.find((e) => !e.resolved);
  if (!enc) throw new Error('No unresolved encounter');
  const q: Array<{ x: number; y: number; path: Direction[] }> = [
    { x: d.playerPos.x, y: d.playerPos.y, path: [] },
  ];
  const seen = new Set<string>([`${d.playerPos.x},${d.playerPos.y}`]);
  let pathDirs: Direction[] = [];
  while (q.length > 0) {
    const cur = q.shift()!;
    if (Math.abs(cur.x - enc.pos.x) + Math.abs(cur.y - enc.pos.y) <= 1) {
      pathDirs = cur.path;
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
  for (const dir of pathDirs) {
    const next = step(st, { type: 'move', dir }, CONTENT_PACK);
    if (next.phase === 'battle') return { preState: st, triggerDir: dir };
    st = next;
  }
  throw new Error('Failed to reach battle trigger step');
}

function makeEnemy(
  template: CreatureInstance,
  overrides: {
    readonly uid: string;
    readonly speciesId: string;
    readonly row: 'front' | 'back';
    readonly hp?: number;
    readonly shield?: number;
  },
): CreatureInstance {
  const sp = CONTENT_PACK.species.find((s) => s.id === overrides.speciesId);
  if (!sp) throw new Error(`Unknown species ${overrides.speciesId}`);
  const maxHp = Math.max(overrides.hp ?? 60, sp.baseStats.maxHp);
  return {
    ...template,
    uid: overrides.uid,
    speciesId: sp.id,
    clan: sp.clan,
    element: sp.element,
    row: overrides.row,
    hp: overrides.hp ?? maxHp,
    maxHp,
    shield: overrides.shield ?? 0,
    weakness: 0,
    statuses: [],
    skillIds: sp.skillIds,
  };
}

class FakeEl {
  public readonly tagName: string;
  public readonly children: FakeEl[] = [];
  public parentNode: FakeEl | null = null;
  public readonly style: Record<string, string> = {};
  public textContent = '';
  public title = '';
  public disabled = false;
  public type = '';
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public hidden = false;
  private _className = '';
  public readonly dataset: Record<string, string | undefined> = {};
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, Array<(ev?: unknown) => void>>();

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }

  public get className(): string {
    return this._className;
  }

  public set className(val: string) {
    this._className = val;
  }

  public readonly classList = {
    contains: (cls: string) => this._className.split(/\s+/).includes(cls),
    add: (...classes: string[]) => {
      const set = new Set(this._className.split(/\s+/).filter(Boolean));
      for (const c of classes) set.add(c);
      this._className = [...set].join(' ');
    },
    remove: (...classes: string[]) => {
      const rem = new Set(classes);
      this._className = this._className
        .split(/\s+/)
        .filter((c) => c && !rem.has(c))
        .join(' ');
    },
    toggle: (cls: string, force?: boolean) => {
      const has = this.classList.contains(cls);
      const next = force ?? !has;
      if (next) this.classList.add(cls);
      else this.classList.remove(cls);
      return next;
    },
  };

  public getContext(): null {
    return null;
  }
  public blur(): void {}
  public focus(): void {}
  public append(...nodes: FakeEl[]): void {
    for (const n of nodes) this.appendChild(n);
  }
  public appendChild<T extends FakeEl>(node: T): T {
    node.parentNode = this;
    this.children.push(node);
    return node;
  }
  public replaceChildren(...nodes: FakeEl[]): void {
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }
  public remove(): void {
    if (this.parentNode) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
  }
  public contains(target: unknown): boolean {
    if (target === this) return true;
    return this.children.some((c) => c.contains(target));
  }
  public setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
    if (name === 'class') this._className = value;
  }
  public getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }
  public removeAttribute(name: string): void {
    this.attrs.delete(name);
  }
  public addEventListener(type: string, fn: (ev?: unknown) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }
  public removeEventListener(type: string, fn: (ev?: unknown) => void): void {
    const arr = this.listeners.get(type);
    if (!arr) return;
    const idx = arr.indexOf(fn);
    if (idx >= 0) arr.splice(idx, 1);
  }
  public dispatch(type: string, ev: unknown = {}): void {
    for (const fn of [...(this.listeners.get(type) ?? [])]) {
      fn(ev);
    }
  }
  public querySelectorAll(): FakeEl[] {
    return [];
  }
  public getBoundingClientRect() {
    return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
  }
  public findAllByClass(cls: string, out: FakeEl[] = []): FakeEl[] {
    if (this.classList.contains(cls)) out.push(this);
    for (const child of this.children) child.findAllByClass(cls, out);
    return out;
  }
  public findByClass(cls: string): FakeEl | null {
    return this.findAllByClass(cls)[0] ?? null;
  }
}

describe('R107 [R105-Play-1][P1] — First-Press [Tab] Target Lock for Back-Row-Biased Units', () => {
  const origWindow = (globalThis as { window?: unknown }).window;
  const origDocument = (globalThis as { document?: unknown }).document;
  const origNode = (globalThis as { Node?: unknown }).Node;
  const origElement = (globalThis as { Element?: unknown }).Element;
  const origHTMLElement = (globalThis as { HTMLElement?: unknown }).HTMLElement;
  const origHTMLButtonElement = (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement;
  const origHTMLCanvasElement = (globalThis as { HTMLCanvasElement?: unknown }).HTMLCanvasElement;

  function installGlobals(): void {
    const store = new Map<string, string>();
    (globalThis as { window?: unknown }).window = {
      innerWidth: 1280,
      innerHeight: 720,
      devicePixelRatio: 1,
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
    const fakeDoc = {
      body: new FakeEl('body'),
      visibilityState: 'visible',
      createElement: (tag: string) => new FakeEl(tag),
      getElementById: () => null,
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    (globalThis as { document?: unknown }).document = fakeDoc;
    (globalThis as { Node?: unknown }).Node = FakeEl;
    (globalThis as { Element?: unknown }).Element = FakeEl;
    (globalThis as { HTMLElement?: unknown }).HTMLElement = FakeEl;
    (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement = FakeEl;
    (globalThis as { HTMLCanvasElement?: unknown }).HTMLCanvasElement = FakeEl;
  }

  afterEach(() => {
    if (origWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = origWindow;
    if (origDocument === undefined) delete (globalThis as { document?: unknown }).document;
    else (globalThis as { document?: unknown }).document = origDocument;
    if (origNode === undefined) delete (globalThis as { Node?: unknown }).Node;
    else (globalThis as { Node?: unknown }).Node = origNode;
    if (origElement === undefined) delete (globalThis as { Element?: unknown }).Element;
    else (globalThis as { Element?: unknown }).Element = origElement;
    if (origHTMLElement === undefined) delete (globalThis as { HTMLElement?: unknown }).HTMLElement;
    else (globalThis as { HTMLElement?: unknown }).HTMLElement = origHTMLElement;
    if (origHTMLButtonElement === undefined) {
      delete (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement;
    } else {
      (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement = origHTMLButtonElement;
    }
    if (origHTMLCanvasElement === undefined) {
      delete (globalThis as { HTMLCanvasElement?: unknown }).HTMLCanvasElement;
    } else {
      (globalThis as { HTMLCanvasElement?: unknown }).HTMLCanvasElement = origHTMLCanvasElement;
    }
  });

  function setupBattleScene(opts?: {
    readonly starterParty?: readonly StarterCreatureSpec[];
    readonly isBoss?: boolean;
    readonly enemiesBuilder?: (template: CreatureInstance) => readonly CreatureInstance[];
    readonly skipEntrance?: boolean;
    readonly withHud?: boolean;
  }): { readonly scene: ExploreSceneR107Access; readonly uiContainer: FakeEl | null } {
    installGlobals();
    const uiContainer = opts?.withHud ? new FakeEl('div') : null;
    const scene = new ExploreScene(
      uiContainer ? { uiContainer: uiContainer as unknown as HTMLElement } : undefined,
    ) as unknown as ExploreSceneR107Access;
    if (uiContainer) {
      scene.create();
    }
    const { preState, triggerDir } = findEncounterApproach(3, opts?.starterParty);
    const preparedPre = opts?.isBoss
      ? {
          ...preState,
          floor: 3,
          dungeon: {
            ...preState.dungeon,
            floorIndex: 3,
            isBossFloor: true,
            encounters: preState.dungeon.encounters.map((e) =>
              !e.resolved ? { ...e, tier: 'boss' as const, speciesId: 'corrode_abyss' } : e,
            ),
          },
        }
      : preState;
    scene.runState = preparedPre;
    scene.onKeyDown(makeKey(DIR_TO_KEY[triggerDir]));
    scene.onKeyUp(makeKey(DIR_TO_KEY[triggerDir]));
    expect(scene.runState?.phase).toBe('battle');

    if (opts?.enemiesBuilder && scene.runState?.battle != null) {
      const template = scene.runState.battle.enemies[0]!;
      scene.runState = {
        ...scene.runState,
        battle: {
          ...scene.runState.battle,
          enemies: opts.enemiesBuilder(template),
        },
      };
      scene.selectedTargetIndex = 0;
      scene.hasManualTargetSelection = false;
      scene.refreshViewModel();
    }

    if (opts?.skipEntrance !== false) {
      scene.onKeyDown(makeKey('Space'));
      scene.update(1016, 16.67);
      expect(scene.battleEntrance.isActive()).toBe(false);
    }

    return { scene, uiContainer };
  }

  it('locks highlighted front-row Boss on 1st [Tab] for echo_eave (rowTarget=back) so [J] hits Boss directly, then cycles 0 -> 1 -> 2 -> 0 on subsequent [Tab] presses', () => {
    const { scene } = setupBattleScene({
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      isBoss: true,
      enemiesBuilder: (tpl) => [
        makeEnemy(tpl, { uid: 'boss_front', speciesId: 'corrode_abyss', row: 'front', hp: 140, shield: 0 }),
        makeEnemy(tpl, { uid: 'add_back_1', speciesId: 'corrode_rust', row: 'back', hp: 60, shield: 0 }),
        makeEnemy(tpl, { uid: 'add_back_2', speciesId: 'seal_slip', row: 'back', hp: 60, shield: 0 }),
      ],
    });
    try {
      const playCueSpy = vi.fn();
      scene.audio = { playCue: playCueSpy };

      // Default battle start: front Boss highlighted implicitly (hasManualTargetSelection=false),
      // auto-snipe diverts [J] echo_bell to back add index 1!
      expect(scene.selectedTargetIndex).toBe(0);
      expect(scene.hasManualTargetSelection).toBe(false);
      expect(scene.currentVm.battle?.hasExplicitTarget).not.toBe(true);
      expect(
        resolveBackRowSnipeTargetIndex({
          enemies: scene.currentVm.battle!.foes,
          primarySkillRowTarget: scene.currentVm.battle!.activeSkills?.[0]?.rowTarget,
          hasManualTargetSelection: scene.hasManualTargetSelection,
          selectedTargetIndex: scene.selectedTargetIndex,
        }),
      ).toBe(1);

      // 1st [Tab] press: locks front Boss index 0 in ONE keypress!
      scene.onKeyDown(makeKey('Tab'));
      expect(scene.selectedTargetIndex).toBe(0);
      expect(scene.hasManualTargetSelection).toBe(true);
      expect(scene.currentVm.battle?.hasExplicitTarget).toBe(true);
      expect(playCueSpy).toHaveBeenCalledWith('ui-click', { variant: 'focus' });
      // Auto-back-snipe badge clears immediately once locked on front Boss
      expect(
        resolveBackRowSnipeTargetIndex({
          enemies: scene.currentVm.battle!.foes,
          primarySkillRowTarget: scene.currentVm.battle!.activeSkills?.[0]?.rowTarget,
          hasManualTargetSelection: scene.hasManualTargetSelection,
          selectedTargetIndex: scene.selectedTargetIndex,
        }),
      ).toBeNull();

      // 2nd [Tab] press: cycles normally 0 -> 1 (first back add)
      scene.onKeyDown(makeKey('Tab'));
      expect(scene.selectedTargetIndex).toBe(1);
      expect(scene.hasManualTargetSelection).toBe(true);

      // 3rd [Tab] press: cycles normally 1 -> 2 (second back add)
      scene.onKeyDown(makeKey('Tab'));
      expect(scene.selectedTargetIndex).toBe(2);
      expect(scene.hasManualTargetSelection).toBe(true);

      // 4th [Tab] press: wraps cleanly 2 -> 0 (front Boss)
      scene.onKeyDown(makeKey('Tab'));
      expect(scene.selectedTargetIndex).toBe(0);
      expect(scene.hasManualTargetSelection).toBe(true);
    } finally {
      scene.dispose();
    }
  });

  it('causes [J] after 1st [Tab] lock to deal damage directly to front-row Boss instead of auto-sniping back-row add', () => {
    // Branch A: press [J] WITHOUT [Tab] -> auto-snipes back-row add
    const { scene: autoScene } = setupBattleScene({
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      isBoss: true,
      enemiesBuilder: (tpl) => [
        makeEnemy(tpl, { uid: 'boss_front', speciesId: 'corrode_abyss', row: 'front', hp: 140, shield: 0 }),
        makeEnemy(tpl, { uid: 'add_back', speciesId: 'corrode_rust', row: 'back', hp: 70, shield: 0 }),
      ],
    });
    // Branch B: press 1st [Tab] (lock front Boss) then [J] -> hits front-row Boss directly!
    const { scene: lockedScene } = setupBattleScene({
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      isBoss: true,
      enemiesBuilder: (tpl) => [
        makeEnemy(tpl, { uid: 'boss_front', speciesId: 'corrode_abyss', row: 'front', hp: 140, shield: 0 }),
        makeEnemy(tpl, { uid: 'add_back', speciesId: 'corrode_rust', row: 'back', hp: 70, shield: 0 }),
      ],
    });
    try {
      autoScene.onKeyDown(makeKey('KeyJ'));
      const autoBellHits = autoScene.runState!.lastEvents.filter(
        (ev): ev is Extract<typeof ev, { readonly type: 'attack_resolved' }> =>
          ev.type === 'attack_resolved' && ev.skillId === 'echo_bell',
      );
      expect(autoBellHits.length).toBeGreaterThan(0);
      expect(autoBellHits.every((ev) => ev.targetUid === 'add_back')).toBe(true);

      const dispatchSpy = vi.spyOn(lockedScene, 'dispatch');
      lockedScene.onKeyDown(makeKey('Tab'));
      expect(lockedScene.selectedTargetIndex).toBe(0);
      expect(lockedScene.hasManualTargetSelection).toBe(true);

      lockedScene.onKeyDown(makeKey('KeyJ'));
      expect(dispatchSpy).toHaveBeenCalledWith({
        type: 'use_skill',
        skillIndex: 0,
        targetIndex: 0,
      });
      const lockedBellHits = lockedScene.runState!.lastEvents.filter(
        (ev): ev is Extract<typeof ev, { readonly type: 'attack_resolved' }> =>
          ev.type === 'attack_resolved' && ev.skillId === 'echo_bell',
      );
      expect(lockedBellHits.length).toBeGreaterThan(0);
      expect(lockedBellHits.every((ev) => ev.targetUid === 'boss_front')).toBe(true);
    } finally {
      autoScene.dispose();
      lockedScene.dispose();
    }
  });

  it('triggers 1st-press lock identically via [Q] and HUD target button, and also for non-[J] active rowTarget=back skills (e.g. echo_bamboo [K] uni_jade_bolt)', () => {
    for (const mode of ['KeyQ', 'hud-click'] as const) {
      const { scene, uiContainer } = setupBattleScene({
        starterParty: [
          { speciesId: 'echo_bamboo' }, // [J] echo_flute (any), [K] uni_jade_bolt (back)
          { speciesId: 'corrode_moss' },
          { speciesId: 'ember_candle' },
        ],
        withHud: mode === 'hud-click',
        enemiesBuilder: (tpl) => [
          makeEnemy(tpl, { uid: 'front_0', speciesId: 'corrode_rust', row: 'front', hp: 80 }),
          makeEnemy(tpl, { uid: 'back_1', speciesId: 'seal_slip', row: 'back', hp: 60 }),
        ],
      });
      try {
        expect(scene.selectedTargetIndex).toBe(0);
        expect(scene.hasManualTargetSelection).toBe(false);

        const trigger = (): void => {
          if (mode === 'hud-click') {
            const targetBtn = uiContainer!.findByClass('nc-battle-action-btn--target');
            expect(targetBtn).not.toBeNull();
            targetBtn!.dispatch('click');
          } else {
            scene.onKeyDown(makeKey(mode));
          }
        };

        // 1st press locks index 0
        trigger();
        expect(scene.selectedTargetIndex).toBe(0);
        expect(scene.hasManualTargetSelection).toBe(true);

        // 2nd press cycles to index 1
        trigger();
        expect(scene.selectedTargetIndex).toBe(1);
        expect(scene.hasManualTargetSelection).toBe(true);
      } finally {
        scene.dispose();
      }
    }
  });

  it('preserves immediate 0 -> 1 cycling on 1st [Tab] when active unit has ONLY front/any skills (zero regression for normal units)', () => {
    const { scene } = setupBattleScene({
      starterParty: [
        { speciesId: 'corrode_moss' }, // no active rowTarget=back skills
        { speciesId: 'ember_candle' },
        { speciesId: 'echo_eave' },
      ],
      enemiesBuilder: (tpl) => [
        makeEnemy(tpl, { uid: 'front_0', speciesId: 'corrode_abyss', row: 'front', hp: 100 }),
        makeEnemy(tpl, { uid: 'back_1', speciesId: 'seal_slip', row: 'back', hp: 60 }),
      ],
    });
    try {
      expect(scene.selectedTargetIndex).toBe(0);
      expect(scene.hasManualTargetSelection).toBe(false);

      // 1st [Tab] immediately cycles 0 -> 1 because no back-row auto-snipe divergence exists
      scene.onKeyDown(makeKey('Tab'));
      expect(scene.selectedTargetIndex).toBe(1);
      expect(scene.hasManualTargetSelection).toBe(true);

      // 2nd [Tab] wraps back to 0
      scene.onKeyDown(makeKey('Tab'));
      expect(scene.selectedTargetIndex).toBe(0);
      expect(scene.hasManualTargetSelection).toBe(true);
    } finally {
      scene.dispose();
    }
  });

  it('preserves immediate 0 -> 1 cycling on 1st [Tab] when active unit only has a PASSIVE rowTarget=back skill (e.g. echo_wind) with front/any active skills', () => {
    const { scene } = setupBattleScene({
      starterParty: [
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
        { speciesId: 'echo_eave' },
      ],
      enemiesBuilder: (tpl) => [
        makeEnemy(tpl, { uid: 'front_0', speciesId: 'corrode_abyss', row: 'front', hp: 100 }),
        makeEnemy(tpl, { uid: 'back_1', speciesId: 'seal_slip', row: 'back', hp: 60 }),
      ],
    });
    try {
      // Give active unit a passive back-row skill (`echo_wind`, trigger: 'on_turn_end') but NO active back-row skill
      scene.runState = {
        ...scene.runState!,
        party: {
          ...scene.runState!.party,
          members: scene.runState!.party.members.map((m, idx) =>
            idx === 0 ? { ...m, skillIds: ['corrode_spore', 'echo_wind'] } : m,
          ),
        },
      };
      scene.refreshViewModel();
      expect(scene.selectedTargetIndex).toBe(0);
      expect(scene.hasManualTargetSelection).toBe(false);

      scene.onKeyDown(makeKey('Tab'));
      expect(scene.selectedTargetIndex).toBe(1);
      expect(scene.hasManualTargetSelection).toBe(true);
    } finally {
      scene.dispose();
    }
  });

  it('preserves immediate 0 -> 1 cycling on 1st [Tab] for echo_eave when ALL living enemies are front-row or when highlighted target is already back-row', () => {
    // Case A: all living enemies are front-row (no living back-row enemy)
    const { scene: allFrontScene } = setupBattleScene({
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      enemiesBuilder: (tpl) => [
        makeEnemy(tpl, { uid: 'front_0', speciesId: 'corrode_abyss', row: 'front', hp: 100 }),
        makeEnemy(tpl, { uid: 'front_1', speciesId: 'corrode_rust', row: 'front', hp: 80 }),
        makeEnemy(tpl, { uid: 'dead_back', speciesId: 'seal_slip', row: 'back', hp: 0 }),
      ],
    });
    // Case B: front enemy dead, highlighted target is already back-row index 1 with back-row index 2 alive
    const { scene: backOnlyScene } = setupBattleScene({
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      enemiesBuilder: (tpl) => [
        makeEnemy(tpl, { uid: 'dead_front', speciesId: 'corrode_abyss', row: 'front', hp: 0 }),
        makeEnemy(tpl, { uid: 'back_1', speciesId: 'corrode_rust', row: 'back', hp: 80 }),
        makeEnemy(tpl, { uid: 'back_2', speciesId: 'seal_slip', row: 'back', hp: 60 }),
      ],
    });
    try {
      expect(allFrontScene.selectedTargetIndex).toBe(0);
      expect(allFrontScene.hasManualTargetSelection).toBe(false);
      allFrontScene.onKeyDown(makeKey('Tab'));
      expect(allFrontScene.selectedTargetIndex).toBe(1);
      expect(allFrontScene.hasManualTargetSelection).toBe(true);

      backOnlyScene.selectedTargetIndex = 1;
      backOnlyScene.hasManualTargetSelection = false;
      backOnlyScene.onKeyDown(makeKey('Tab'));
      expect(backOnlyScene.selectedTargetIndex).toBe(2);
      expect(backOnlyScene.hasManualTargetSelection).toBe(true);
    } finally {
      allFrontScene.dispose();
      backOnlyScene.dispose();
    }
  });

  it('respects 1st-press [Tab] lock and same-frame Boss guard cleanly during battle entrance arrive & buffered alert/wipe', () => {
    // 1. Boss `arrive`: 1st [Tab] skips entrance AND locks front Boss (index 0) while preserving same-frame KeyJ guard
    {
      const { scene } = setupBattleScene({
        starterParty: [
          { speciesId: 'echo_eave' },
          { speciesId: 'corrode_moss' },
          { speciesId: 'ember_candle' },
        ],
        isBoss: true,
        skipEntrance: false,
        enemiesBuilder: (tpl) => [
          makeEnemy(tpl, { uid: 'boss_front', speciesId: 'corrode_abyss', row: 'front', hp: 140 }),
          makeEnemy(tpl, { uid: 'add_back', speciesId: 'corrode_rust', row: 'back', hp: 60 }),
        ],
      });
      try {
        let t = 1000;
        let guard = 0;
        while (scene.battleEntrance.getSnapshot().phase !== 'arrive' && guard < 80) {
          scene.update(t, 16.67);
          t += 16.67;
          guard += 1;
        }
        expect(scene.battleEntrance.getSnapshot().phase).toBe('arrive');
        expect(scene.battleEntrance.isInputLocked()).toBe(true);
        expect(scene.selectedTargetIndex).toBe(0);
        expect(scene.hasManualTargetSelection).toBe(false);

        const dispatchSpy = vi.spyOn(scene, 'dispatch');
        // 1st [Tab] during Boss `arrive`: skips entrance AND locks front Boss 0
        scene.onKeyDown(makeKey('Tab'));
        expect(scene.battleEntrance.isActive()).toBe(false);
        expect(scene.selectedTargetIndex).toBe(0);
        expect(scene.hasManualTargetSelection).toBe(true);

        // Same-frame [J] after Boss arrive skip MUST still be guarded synchronously!
        scene.onKeyDown(makeKey('KeyJ'));
        expect(dispatchSpy).toHaveBeenCalledTimes(0);

        // Next update() flushes buffered [J] targeting locked front Boss index 0!
        scene.update(t, 16.67);
        expect(dispatchSpy).toHaveBeenCalledTimes(1);
        expect(dispatchSpy.mock.calls[0]?.[0]).toEqual({
          type: 'use_skill',
          skillIndex: 0,
          targetIndex: 0,
        });
      } finally {
        scene.dispose();
      }
    }

    // 2. Buffered [Tab] during `alert` / `wipe`: skips entrance, flushes ONCE on update() to lock front Boss (0, manual=true)
    for (const phase of ['alert', 'wipe'] as const) {
      const { scene } = setupBattleScene({
        starterParty: [
          { speciesId: 'echo_eave' },
          { speciesId: 'corrode_moss' },
          { speciesId: 'ember_candle' },
        ],
        isBoss: true,
        skipEntrance: false,
        enemiesBuilder: (tpl) => [
          makeEnemy(tpl, { uid: 'boss_front', speciesId: 'corrode_abyss', row: 'front', hp: 140 }),
          makeEnemy(tpl, { uid: 'add_back', speciesId: 'corrode_rust', row: 'back', hp: 60 }),
        ],
      });
      try {
        let t = 1000;
        let guard = 0;
        while (scene.battleEntrance.getSnapshot().phase !== phase && guard < 80) {
          scene.update(t, 16.67);
          t += 16.67;
          guard += 1;
        }
        expect(scene.battleEntrance.getSnapshot().phase).toBe(phase);
        const cycleSpy = vi.spyOn(scene, 'cycleBattleTarget');

        // Press 1: skips entrance and buffers `{ kind: 'tab' }`
        scene.onKeyDown(makeKey('Tab'));
        expect(scene.battleEntrance.isActive()).toBe(false);
        expect(cycleSpy).toHaveBeenCalledTimes(0);
        expect(scene.hasManualTargetSelection).toBe(false);

        // Same-frame Press 2 on Boss: guarded synchronously
        scene.onKeyDown(makeKey('Tab'));
        expect(cycleSpy).toHaveBeenCalledTimes(0);

        // update() flushes buffered Tab ONCE -> locks front Boss (index 0, manual=true), never double-cycles!
        scene.update(t, 16.67);
        expect(cycleSpy).toHaveBeenCalledTimes(1);
        expect(scene.selectedTargetIndex).toBe(0);
        expect(scene.hasManualTargetSelection).toBe(true);
      } finally {
        scene.dispose();
      }
    }
  });

  it('safely handles hostile/missing battle, empty party, dead active unit, corrupted skillIds, and bare-prototype stubs without throwing', () => {
    installGlobals();

    // 1. Bare prototype stub with minimal methods/fields
    const bareStub = Object.create(ExploreScene.prototype) as ExploreSceneR107Access & {
      clearBufferedBattleEntranceAction: () => void;
      dismissActiveBattleEntranceOnAction: () => void;
      requestStageRedraw: () => void;
    };
    bareStub.isPreview = false;
    bareStub.selectedTargetIndex = 0;
    bareStub.hasManualTargetSelection = false;
    bareStub.clearBufferedBattleEntranceAction = () => {};
    bareStub.dismissActiveBattleEntranceOnAction = () => {};
    bareStub.refreshViewModel = () => {};
    bareStub.requestStageRedraw = () => {};

    // Missing runState / battle
    bareStub.runState = null;
    expect(() => bareStub.cycleBattleTarget()).not.toThrow();

    bareStub.runState = { phase: 'battle', battle: null } as unknown as RunState;
    expect(() => bareStub.cycleBattleTarget()).not.toThrow();

    // Non-array enemies
    bareStub.runState = {
      phase: 'battle',
      battle: { enemies: null },
      party: null,
    } as unknown as RunState;
    expect(() => bareStub.cycleBattleTarget()).not.toThrow();
    expect(bareStub.selectedTargetIndex).toBe(0);
    expect(bareStub.hasManualTargetSelection).toBe(false);

    // Empty party -> safely falls back to normal cycle 0 -> 1
    bareStub.runState = {
      phase: 'battle',
      battle: {
        enemies: [
          { hp: 50, row: 'front' },
          { hp: 40, row: 'back' },
        ],
      },
      party: { activeIndex: 0, members: [] },
    } as unknown as RunState;
    bareStub.selectedTargetIndex = 0;
    bareStub.hasManualTargetSelection = false;
    expect(() => bareStub.cycleBattleTarget()).not.toThrow();
    expect(bareStub.selectedTargetIndex).toBe(1);
    expect(bareStub.hasManualTargetSelection).toBe(true);

    // Dead active unit (even with echo_bell) -> does NOT trigger back-snipe lock, cycles 0 -> 1 cleanly
    bareStub.runState = {
      phase: 'battle',
      battle: {
        enemies: [
          { hp: 50, row: 'front' },
          { hp: 40, row: 'back' },
        ],
      },
      party: { activeIndex: 0, members: [{ hp: 0, skillIds: ['echo_bell'] }] },
    } as unknown as RunState;
    bareStub.selectedTargetIndex = 0;
    bareStub.hasManualTargetSelection = false;
    expect(() => bareStub.cycleBattleTarget()).not.toThrow();
    expect(bareStub.selectedTargetIndex).toBe(1);
    expect(bareStub.hasManualTargetSelection).toBe(true);

    // Corrupted non-array skillIds & sparse enemies [front, null, back] -> never throws
    bareStub.runState = {
      phase: 'battle',
      battle: {
        enemies: [{ hp: 50, row: 'front' }, null, { hp: 40, row: 'back' }],
      },
      party: { activeIndex: 0, members: [{ hp: 40, skillIds: null }] },
    } as unknown as RunState;
    bareStub.selectedTargetIndex = 0;
    bareStub.hasManualTargetSelection = false;
    expect(() => bareStub.cycleBattleTarget()).not.toThrow();
    expect(bareStub.selectedTargetIndex).toBe(2);
    expect(bareStub.hasManualTargetSelection).toBe(true);

    // Valid living echo_eave on bare stub with sparse enemies [front, null, back] -> locks 0 on 1st Tab, then cycles 0 -> 2!
    bareStub.runState = {
      phase: 'battle',
      battle: {
        enemies: [{ hp: 50, row: 'front' }, null, { hp: 40, row: 'back' }],
      },
      party: { activeIndex: 0, members: [{ hp: 40, skillIds: ['echo_bell'] }] },
    } as unknown as RunState;
    bareStub.selectedTargetIndex = 0;
    bareStub.hasManualTargetSelection = false;
    expect(() => bareStub.cycleBattleTarget()).not.toThrow();
    expect(bareStub.selectedTargetIndex).toBe(0);
    expect(bareStub.hasManualTargetSelection).toBe(true);
    bareStub.cycleBattleTarget();
    expect(bareStub.selectedTargetIndex).toBe(2);
    expect(bareStub.hasManualTargetSelection).toBe(true);
  });

  it('[P2-1] clears cadence bounce dedup when 1st [Tab] locks front target 0 after unlocked back-snipe [J] so [J] at +80ms buffers and hits front(0), while preserving same-target dedup for non-back-snipe skills and [P]', () => {
    const stepFrames = (scene: ExploreSceneR107Access, totalMs: number, stepMs = 20): void => {
      let t = 2000;
      for (let elapsed = 0; elapsed < totalMs; elapsed += stepMs) {
        t += stepMs;
        scene.update(t, stepMs);
      }
    };

    // 1. echo_eave: unlocked [J] (echo_bell, rowTarget='back') auto-snipes back(1) -> +40ms 1st [Tab] locks front(0)
    //    -> +80ms [J] MUST buffer (NOT be dropped!) -> cadence expiry flushes [J] hitting front(0)!
    {
      const { scene } = setupBattleScene({
        starterParty: [
          { speciesId: 'echo_eave' },
          { speciesId: 'corrode_moss' },
          { speciesId: 'ember_candle' },
        ],
        isBoss: true,
        enemiesBuilder: (tpl) => [
          makeEnemy(tpl, { uid: 'boss_front', speciesId: 'corrode_abyss', row: 'front', hp: 200, shield: 0 }),
          makeEnemy(tpl, { uid: 'add_back', speciesId: 'corrode_rust', row: 'back', hp: 160, shield: 0 }),
        ],
      });
      try {
        // Ensure active unit survives enemy retaliation
        scene.runState = {
          ...scene.runState!,
          party: {
            ...scene.runState!.party,
            members: scene.runState!.party.members.map((m) => ({ ...m, hp: 200, maxHp: 200 })),
          },
        };
        scene.refreshViewModel();

        expect(scene.selectedTargetIndex).toBe(0);
        expect(scene.hasManualTargetSelection).toBe(false);

        // t=0ms: unlocked [J] auto-snipes back add (`add_back`), arms cadence with skillIndex=0
        scene.onKeyDown(makeKey('KeyJ'));
        expect(scene.runState!.battle!.turn).toBe(2);
        expect(scene.lastDispatchedBattleTurnAction).toEqual({ kind: 'skill', skillIndex: 0 });
        const turn1Hits = scene.runState!.lastEvents.filter(
          (ev): ev is Extract<typeof ev, { readonly type: 'attack_resolved' }> =>
            ev.type === 'attack_resolved' && ev.skillId === 'echo_bell',
        );
        expect(turn1Hits.length).toBeGreaterThan(0);
        expect(turn1Hits.every((ev) => ev.targetUid === 'add_back')).toBe(true);

        // t=+40ms: 1st [Tab] locks front(0) -> MUST clear lastDispatchedBattleTurnAction because [J]'s effective target changed back(1) -> front(0)!
        stepFrames(scene, 40, 20);
        scene.onKeyDown(makeKey('Tab'));
        expect(scene.selectedTargetIndex).toBe(0);
        expect(scene.hasManualTargetSelection).toBe(true);
        expect(scene.lastDispatchedBattleTurnAction).toBeNull();
        expect(scene.lastDispatchedBattleActorUid).toBeNull();
        expect(scene.lastDispatchedPactAttemptConsumed).toBe(false);

        // t=+80ms: [J] targeting newly locked front(0) MUST buffer cleanly, NOT be silently dropped!
        stepFrames(scene, 40, 20);
        scene.onKeyDown(makeKey('KeyJ'));
        expect(scene.runState!.battle!.turn).toBe(2);
        expect(scene.deferredBattleTurnAction).toEqual({ kind: 'skill', skillIndex: 0 });

        // t=200ms: cadence completes -> buffered [J] dispatches against front(0) (`boss_front`)!
        const dispatchSpy = vi.spyOn(scene, 'dispatch');
        stepFrames(scene, 120, 20);
        expect(scene.runState!.battle!.turn).toBe(3);
        expect(scene.deferredBattleTurnAction).toBeNull();
        expect(dispatchSpy).toHaveBeenCalledWith({
          type: 'use_skill',
          skillIndex: 0,
          targetIndex: 0,
        });
        const turn2Hits = scene.runState!.lastEvents.filter(
          (ev): ev is Extract<typeof ev, { readonly type: 'attack_resolved' }> =>
            ev.type === 'attack_resolved' && ev.skillId === 'echo_bell',
        );
        expect(turn2Hits.length).toBeGreaterThan(0);
        expect(turn2Hits.every((ev) => ev.targetUid === 'boss_front')).toBe(true);
      } finally {
        scene.dispose();
      }
    }

    // 2. Control A: echo_bamboo (`[J]` echo_flute is non-back-snipe, `[K]` uni_jade_bolt IS back-snipe):
    //    unlocked [J] ALREADY hit front(0) -> +20ms 1st [Tab] locks front(0) -> duplicate [J] bounce at +40ms (<=45ms guard) MUST still be dropped!
    {
      const { scene } = setupBattleScene({
        starterParty: [
          { speciesId: 'echo_bamboo' },
          { speciesId: 'corrode_moss' },
          { speciesId: 'ember_candle' },
        ],
        enemiesBuilder: (tpl) => [
          makeEnemy(tpl, { uid: 'front_0', speciesId: 'corrode_abyss', row: 'front', hp: 200, shield: 0 }),
          makeEnemy(tpl, { uid: 'back_1', speciesId: 'corrode_rust', row: 'back', hp: 160, shield: 0 }),
        ],
      });
      try {
        scene.runState = {
          ...scene.runState!,
          party: {
            ...scene.runState!.party,
            members: scene.runState!.party.members.map((m) => ({ ...m, hp: 200, maxHp: 200 })),
          },
        };
        scene.refreshViewModel();

        scene.onKeyDown(makeKey('KeyJ'));
        expect(scene.runState!.battle!.turn).toBe(2);
        expect(scene.lastDispatchedBattleTurnAction).toEqual({ kind: 'skill', skillIndex: 0 });

        stepFrames(scene, 20, 20);
        scene.onKeyDown(makeKey('Tab'));
        expect(scene.selectedTargetIndex).toBe(0);
        expect(scene.hasManualTargetSelection).toBe(true);
        // Non-back-snipe [J] already hit front(0), so same-target dedup MUST stay armed!
        expect(scene.lastDispatchedBattleTurnAction).toEqual({ kind: 'skill', skillIndex: 0 });

        stepFrames(scene, 20, 20); // t=+40ms (<=45ms bounce guard)
        scene.onKeyDown(makeKey('KeyJ'));
        expect(scene.deferredBattleTurnAction).toBeNull();
        stepFrames(scene, 160, 20);
        expect(scene.runState!.battle!.turn).toBe(2);
      } finally {
        scene.dispose();
      }
    }

    // 3. Control B: echo_eave `[P]` at t=0 (targets front 0) -> +40ms 1st [Tab] locks front 0 ->
    //    duplicate `[P]` at +80ms MUST STILL be dropped (never burns 2nd pact attempt on same target)!
    {
      const { scene } = setupBattleScene({
        starterParty: [
          { speciesId: 'echo_eave' },
          { speciesId: 'corrode_moss' },
        ],
        enemiesBuilder: (tpl) => [
          makeEnemy(tpl, { uid: 'front_0', speciesId: 'corrode_abyss', row: 'front', hp: 250, shield: 0 }),
          makeEnemy(tpl, { uid: 'back_1', speciesId: 'corrode_rust', row: 'back', hp: 250, shield: 0 }),
        ],
      });
      try {
        const b = scene.runState!.battle!;
        scene.runState = {
          ...scene.runState!,
          floorHostility: 200,
          party: {
            ...scene.runState!.party,
            members: scene.runState!.party.members.map((m) => ({ ...m, hp: 200, maxHp: 200 })),
          },
          battle: {
            ...b,
            maxPactAttempts: 3,
            pactAttempts: 0,
            enemyShieldBroken: true,
            brokenEnemyUids: ['front_0', 'back_1'],
            enemies: b.enemies.map((e) => ({ ...e, weakness: 5 })),
          },
        };
        scene.selectedTargetIndex = 0;
        scene.hasManualTargetSelection = false;
        scene.refreshViewModel();

        scene.onKeyDown(makeKey('KeyP'));
        expect(scene.runState!.battle!.turn).toBe(2);
        expect(scene.lastDispatchedBattleTurnAction).toEqual({ kind: 'pact' });

        stepFrames(scene, 40, 20);
        scene.onKeyDown(makeKey('Tab'));
        expect(scene.selectedTargetIndex).toBe(0);
        expect(scene.hasManualTargetSelection).toBe(true);
        expect(scene.lastDispatchedBattleTurnAction).toEqual({ kind: 'pact' });

        stepFrames(scene, 40, 20);
        scene.onKeyDown(makeKey('KeyP'));
        expect(scene.deferredBattleTurnAction).toBeNull();
        stepFrames(scene, 120, 20);
        expect(scene.runState!.battle!.turn).toBe(2);
      } finally {
        scene.dispose();
      }
    }
  });

  it('[P2-2] Boss Tactical Coach instructs single-press 按 [Tab] 锁定镇守 (not 连按 [Tab]) for unlocked front Boss with rowTarget=back counter skill', () => {
    const { scene } = setupBattleScene({
      starterParty: [
        { speciesId: 'corrode_silt' }, // Water: [J] corrode_spout (rowTarget='back') counters Fire Boss
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      isBoss: true,
      enemiesBuilder: (tpl) => [
        {
          ...makeEnemy(tpl, { uid: 'boss_front', speciesId: 'ember_kiln', row: 'front', hp: 160, shield: 0 }),
          element: 'fire' as const,
        },
        makeEnemy(tpl, { uid: 'add_back', speciesId: 'corrode_rust', row: 'back', hp: 60, shield: 0 }),
      ],
    });
    try {
      const b = scene.runState!.battle!;
      scene.runState = {
        ...scene.runState!,
        party: {
          ...scene.runState!.party,
          members: scene.runState!.party.members.map((m, idx) =>
            idx === 0 ? { ...m, skillIds: ['corrode_spout'] } : m,
          ),
        },
        battle: {
          ...b,
          isBoss: true,
          bossState: {
            archetypeId: 'f3_kiln',
            bossUid: 'boss_front',
            phase: 2,
            maxPhases: 2,
            phaseThresholdsBp: [5000],
            turnsSinceCharge: 0,
            summonCount: 0,
            charge: {
              ultimateId: 'ember_furnace_burst',
              element: 'fire',
              targetRow: 'all',
              basePower: 34,
              pierceShield: true,
              remainingTurns: 1,
              totalTurns: 2,
              interruptKinds: ['counter_element'],
              backlashDamageBp: 1200,
              backlashWeakness: 2,
              backlashVulnerable: 2,
            },
          },
        },
      };
      scene.selectedTargetIndex = 0;
      scene.hasManualTargetSelection = false;
      scene.refreshViewModel();

      const hint = resolveBossBattleTacticalHint(
        scene.runState!,
        scene.currentVm,
        CONTENT_PACK,
        false,
      );
      expect(hint).not.toBeNull();
      expect(hint!.text).toContain('先按 [Tab] 锁定镇守');
      expect(hint!.text).not.toContain('连按 [Tab]');
    } finally {
      scene.dispose();
    }
  });
});
