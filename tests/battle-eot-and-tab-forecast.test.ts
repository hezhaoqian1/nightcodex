import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { PALETTE, contrastRatio } from '../src/render/palette';
import {
  createRun,
  step,
  type CreatureInstance,
  type EnemyIntent,
  type RunState,
} from '../src/sim/index';
import { mountHud } from '../src/ui/hud';
import {
  createLiveViewModelSource,
  projectRunStateToViewModel,
} from '../src/ui/liveAdapter';
import type { UiViewModel, UnitEotWarningView } from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless DOM Stub with Canvas & Property Mutation Tracking
// =============================================================================

class TrackedElement {
  public readonly tagName: string;
  public id = '';
  public hidden = false;
  public disabled = false;
  public title = '';
  public type = '';
  public tabIndex = 0;
  public width = 0;
  public height = 0;
  public parentNode: TrackedElement | null = null;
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
      this.className = tokens.join(' ');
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
    }
    this.children.length = 0;
  }

  public appendChild<T extends TrackedElement>(child: T): T {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public remove(): void {
    if (this.parentNode) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
  }

  public replaceChildren(...nodes: TrackedElement[]): void {
    for (const c of this.children) c.parentNode = null;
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

  public contains(other: unknown): boolean {
    if (other === this) return true;
    for (const c of this.children) {
      if (c.contains(other)) return true;
    }
    return false;
  }

  public closest(): TrackedElement | null {
    return null;
  }

  public focus(): void {}
  public blur(): void {}
  public scrollIntoView(): void {}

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

function installFakeDom(): {
  readonly host: TrackedElement;
  readonly createdCanvases: TrackedElement[];
  readonly restore: () => void;
} {
  const host = new TrackedElement('div');
  const createdCanvases: TrackedElement[] = [];
  const g = globalThis as Record<string, unknown>;
  const saved = {
    document: g.document,
    window: g.window,
    Element: g.Element,
    HTMLElement: g.HTMLElement,
    HTMLButtonElement: g.HTMLButtonElement,
    Node: g.Node,
  };

  g.document = {
    body: host,
    activeElement: null,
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
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  g.Element = TrackedElement;
  g.HTMLElement = TrackedElement;
  g.HTMLButtonElement = TrackedElement;
  g.Node = TrackedElement;

  return {
    host,
    createdCanvases,
    restore: () => {
      for (const [key, val] of Object.entries(saved)) {
        if (val === undefined) delete g[key];
        else g[key] = val;
      }
    },
  };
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

/**
 * Helper to create a passive-free enemy that only casts non-damaging `seal_bulwark`
 * so `step()` isolates pure End-of-Turn `corrode` & `pending_echo` damage without direct attacks.
 */
function makePassiveShieldOnlyEnemy(
  template: CreatureInstance,
  overrides: Partial<CreatureInstance> = {},
): CreatureInstance {
  return {
    ...template,
    uid: 'foe_eot_dummy',
    speciesId: 'seal_stele',
    clan: 'seal',
    element: 'earth',
    row: 'front',
    hp: 120,
    maxHp: 120,
    shield: 0,
    atk: 6,
    def: 8,
    spd: 5,
    charge: 0,
    weakness: 0,
    statuses: [],
    skillIds: ['seal_bulwark'],
    ...overrides,
  };
}

/**
 * Helper to give the active ally a pure non-damaging, non-shielding skill (`uni_lantern_mend` or
 * `uni_moss_dew` at full HP, OR a custom non-attack skill) so `step()` executes cleanly into EOT
 * without modifying shield or killing the enemy.
 * Notice `uni_moss_dew` heals + calms hostility; when we need exact HP preserved before EOT,
 * we give the active ally a non-healing, non-shielding passive-free setup using `basic_strike`
 * against a high-HP enemy (`hp: 200`), which deals damage to the enemy without touching player HP/shield!
 */
function runPureEotStep(state: RunState): RunState {
  // Active ally casts skill 0 (`basic_strike`, no self-shield/heal/recoil/passives);
  // enemy has only `seal_bulwark` (self-shield, 0 player damage, no passives);
  // therefore ALL player HP/shield loss during `step()` comes 100% from EOT execution!
  return step(state, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
}

// =============================================================================
// Part 1: End-of-Turn `corrode` DoT + `pending_echo` Damage & Lethal Warning
// =============================================================================

describe('Track G Part 1: End-of-Turn Corrode DoT + Pending Echo Damage & Lethal Warning', () => {
  it('matches actual step() EOT corrode damage bit-for-bit across stacks (1..10 & 99-stack cap), shield absorption, and exact lethal threshold', () => {
    const base = walkIntoFirstBattle(16780);
    const foeTemplate = base.battle!.enemies[0]!;

    // Verify exact integer formula `max(1, floor((stacks * 9 + 2) / 4))` against live `step()` EOT!
    const cases: ReadonlyArray<{
      readonly stacks: number;
      readonly expectedDot: number;
      readonly hp: number;
      readonly shield: number;
      readonly expectedNetHp: number;
      readonly expectedLethal: boolean;
    }> = [
      { stacks: 1, expectedDot: 2, hp: 50, shield: 0, expectedNetHp: 2, expectedLethal: false },
      { stacks: 2, expectedDot: 5, hp: 50, shield: 0, expectedNetHp: 5, expectedLethal: false },
      { stacks: 3, expectedDot: 7, hp: 50, shield: 0, expectedNetHp: 7, expectedLethal: false },
      // Partial shield absorption: corrode hits shield first, then HP!
      { stacks: 4, expectedDot: 9, hp: 50, shield: 4, expectedNetHp: 5, expectedLethal: false },
      // Full shield absorption: totalDamage=9, netHpDamage=0, NOT lethal even at 1 HP!
      { stacks: 4, expectedDot: 9, hp: 1, shield: 12, expectedNetHp: 0, expectedLethal: false },
      // Exact lethal threshold: hp === netHpDamage (9 === 9) -> lethalRisk: true!
      { stacks: 4, expectedDot: 9, hp: 9, shield: 0, expectedNetHp: 9, expectedLethal: true },
      // Exact survival threshold: hp === netHpDamage + 1 (10 vs 9) -> lethalRisk: false!
      { stacks: 4, expectedDot: 9, hp: 10, shield: 0, expectedNetHp: 9, expectedLethal: false },
      // Partial shield + exact lethal threshold: dot 11 (5 stacks), shield 4 -> netHp 7 === hp 7 -> lethal!
      { stacks: 5, expectedDot: 11, hp: 7, shield: 4, expectedNetHp: 7, expectedLethal: true },
      // Partial shield + survival by 1 HP: dot 11 (5 stacks), shield 4 -> netHp 7 vs hp 8 -> survives at 1 HP!
      { stacks: 5, expectedDot: 11, hp: 8, shield: 4, expectedNetHp: 7, expectedLethal: false },
      // 10 stacks -> floor(92 / 4) = 23
      { stacks: 10, expectedDot: 23, hp: 60, shield: 5, expectedNetHp: 18, expectedLethal: false },
      // Stack cap at 99 (150 stacks clamped to 99 -> floor((99*9+2)/4) = 223)
      { stacks: 150, expectedDot: 223, hp: 300, shield: 20, expectedNetHp: 203, expectedLethal: false },
    ];

    for (const tc of cases) {
      const foe = makePassiveShieldOnlyEnemy(foeTemplate, { hp: 200, maxHp: 200 });
      const state = makeCustomBattleState(base, {
        activeIndex: 0,
        partyOverrides: [
          {
            hp: tc.hp,
            maxHp: Math.max(80, tc.hp),
            shield: tc.shield,
            atk: 4,
            spd: 15,
            skillIds: [], // uses basic_strike (no self shield/heal/passives)
            statuses: [{ id: 'corrode', stacks: tc.stacks, duration: 3 }],
          },
          { hp: 80, maxHp: 80, shield: 0, statuses: [] },
          { hp: 80, maxHp: 80, shield: 0, statuses: [] },
        ],
        enemies: [foe],
        enemyIntents: [
          {
            actorUid: foe.uid,
            skillId: 'seal_bulwark',
            targetSide: 'enemy',
            targetRow: 'front',
            estimatedDamage: 0,
          },
        ],
      });

      const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
      const warn = vm.party[0]?.eotWarning;
      expect(warn).toBeDefined();
      expect(warn?.corrodeDamage).toBe(tc.expectedDot);
      expect(warn?.echoDamage).toBe(0);
      expect(warn?.totalDamage).toBe(tc.expectedDot);
      expect(warn?.netHpDamage).toBe(tc.expectedNetHp);
      expect(warn?.lethalRisk).toBe(tc.expectedLethal);
      expect(warn?.badgeLabel).toBe(
        tc.expectedLethal
          ? '末·致死!'
          : tc.expectedNetHp === 0
            ? `末·盾抵${tc.expectedDot}`
            : `末-${tc.expectedDot}`,
      );
      expect(findForbiddenTerm(warn!.tooltip)).toBeNull();
      expect(findForbiddenTerm(warn!.badgeLabel)).toBeNull();

      // Run actual sim `step()` and verify 100% bit-for-bit integer parity!
      const after = runPureEotStep(state);
      const memberAfter = after.party.members[0]!;
      const actualHpLoss = tc.hp - memberAfter.hp;
      const actualShieldLoss = tc.shield - memberAfter.shield;

      expect(actualShieldLoss).toBe(Math.min(tc.shield, tc.expectedDot));
      expect(actualHpLoss).toBe(Math.min(tc.hp, tc.expectedNetHp));
      expect(memberAfter.hp === 0).toBe(tc.expectedLethal);
    }
  });

  it('matches actual step() EOT combined corrode + enemy pending_echo (shield first for both, active-only echo target, bench corrode-only, and defensive relic scaling)', () => {
    const base = walkIntoFirstBattle(16780);
    const foeTemplate = base.battle!.enemies[0]!;

    // Scenario A: Active ally has corrode (4 stacks -> 9 dmg) + shield 5 + hp 10;
    // Enemy 0 has pending_echo 6 (no corrode) -> hits active ally after corrode!
    // Total = 9 + 6 = 15, shield absorbs 5 -> netHpDamage = 10 === hp 10 -> lethal!
    // Bench ally [1] has corrode (3 stacks -> 7 dmg), hp 8, shield 0 -> bench does NOT take enemy pending_echo -> netHp 7 < 8 (survives at 1 HP)!
    // Active ally ALSO has its OWN pending_echo 14 (hits enemy, must NOT add to player's eotWarning)!
    const foeEchoA = makePassiveShieldOnlyEnemy(foeTemplate, {
      uid: 'foe_echo_a',
      hp: 200,
      maxHp: 200,
      statuses: [{ id: 'pending_echo', stacks: 6, duration: 1 }],
    });

    const combinedLethalState = makeCustomBattleState(base, {
      activeIndex: 0,
      partyOverrides: [
        {
          hp: 10,
          maxHp: 80,
          shield: 5,
          atk: 4,
          spd: 15,
          skillIds: [],
          statuses: [
            { id: 'corrode', stacks: 4, duration: 3 },
            { id: 'pending_echo', stacks: 14, duration: 1 },
          ],
        },
        {
          hp: 8,
          maxHp: 80,
          shield: 0,
          statuses: [{ id: 'corrode', stacks: 3, duration: 2 }],
        },
        {
          hp: 80,
          maxHp: 80,
          shield: 0,
          statuses: [],
        },
      ],
      enemies: [foeEchoA],
      enemyIntents: [
        {
          actorUid: foeEchoA.uid,
          skillId: 'seal_bulwark',
          targetSide: 'enemy',
          targetRow: 'front',
          estimatedDamage: 0,
        },
      ],
    });

    const vmLethal = projectRunStateToViewModel(combinedLethalState, { content: CONTENT_PACK });

    // Active [0]: corrode 9 + enemy echo 6 = 15, shield 5 -> netHp 10 === hp 10 -> lethal!
    const activeWarn = vmLethal.party[0]?.eotWarning;
    expect(activeWarn).toBeDefined();
    expect(activeWarn?.corrodeDamage).toBe(9);
    expect(activeWarn?.echoDamage).toBe(6);
    expect(activeWarn?.totalDamage).toBe(15);
    expect(activeWarn?.netHpDamage).toBe(10);
    expect(activeWarn?.lethalRisk).toBe(true);
    expect(activeWarn?.badgeLabel).toBe('末·致死!');
    expect(activeWarn?.tooltip).toContain('侵蚀 9');
    expect(activeWarn?.tooltip).toContain('敌方余响 6');
    expect(activeWarn?.tooltip).toContain('护盾抵消 5');
    expect(activeWarn?.tooltip).toContain('致死');
    expect(findForbiddenTerm(activeWarn!.tooltip)).toBeNull();

    // Bench [1]: corrode 7 ONLY (enemy pending_echo targets activeIndex, NOT bench!)
    const benchWarn = vmLethal.party[1]?.eotWarning;
    expect(benchWarn).toBeDefined();
    expect(benchWarn?.corrodeDamage).toBe(7);
    expect(benchWarn?.echoDamage).toBe(0);
    expect(benchWarn?.totalDamage).toBe(7);
    expect(benchWarn?.netHpDamage).toBe(7);
    expect(benchWarn?.lethalRisk).toBe(false);
    expect(benchWarn?.badgeLabel).toBe('末-7');

    // Bench [2]: no corrode, not active -> undefined!
    expect(vmLethal.party[2]?.eotWarning).toBeUndefined();

    // Enemies never carry eotWarning
    expect(vmLethal.battle?.foes[0]?.eotWarning).toBeUndefined();

    // Verify exact `step()` execution: active [0] faints (hp -> 0), bench [1] takes exact 7 corrode dmg (8 -> 1)!
    const afterLethal = runPureEotStep(combinedLethalState);
    expect(afterLethal.party.members[0]!.hp).toBe(0);
    expect(afterLethal.party.members[0]!.shield).toBe(0);
    expect(afterLethal.party.members[1]!.hp).toBe(1);

    // Scenario B: Raise active HP by +1 (10 -> 11 = netHpDamage + 1) -> survives EOT with exactly 1 HP!
    const combinedSurviveState = makeCustomBattleState(combinedLethalState, {
      activeIndex: 0,
      partyOverrides: [
        { hp: 11, maxHp: 80, shield: 5 },
        undefined,
        undefined,
      ],
      enemies: combinedLethalState.battle!.enemies,
      enemyIntents: combinedLethalState.battle!.enemyIntents,
    });
    const vmSurvive = projectRunStateToViewModel(combinedSurviveState, { content: CONTENT_PACK });
    expect(vmSurvive.party[0]?.eotWarning?.netHpDamage).toBe(10);
    expect(vmSurvive.party[0]?.eotWarning?.lethalRisk).toBe(false);
    expect(vmSurvive.party[0]?.eotWarning?.badgeLabel).toBe('末-15');

    const afterSurvive = runPureEotStep(combinedSurviveState);
    expect(afterSurvive.party.members[0]!.hp).toBe(1);
    expect(afterSurvive.party.members[0]!.shield).toBe(0);

    // Scenario C: Defensive relic (`on_damaged: reduce_damage_taken_bp`) scales enemy pending_echo
    // while leaving corrode DoT untouched — exact bit-for-bit parity with `step()`!
    const defRelic = CONTENT_PACK.relics.find((r) => {
      const trigs = r.downside ? [...r.effects, r.downside] : r.effects;
      return trigs.some((t) => t.hook === 'on_damaged' && t.op.op === 'reduce_damage_taken_bp' && t.op.value !== 0);
    });
    expect(defRelic).toBeDefined();
    if (defRelic !== undefined) {
      const foeEchoC = makePassiveShieldOnlyEnemy(foeTemplate, {
        uid: 'foe_echo_c',
        hp: 200,
        maxHp: 200,
        statuses: [{ id: 'pending_echo', stacks: 20, duration: 1 }],
      });
      const relicState = makeCustomBattleState(base, {
        activeIndex: 0,
        relics: [{ id: defRelic.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 }],
        partyOverrides: [
          {
            hp: 70,
            maxHp: 80,
            shield: 0,
            atk: 4,
            spd: 15,
            skillIds: [],
            statuses: [{ id: 'corrode', stacks: 4, duration: 3 }],
          },
          { hp: 80, maxHp: 80, shield: 0, statuses: [] },
          { hp: 80, maxHp: 80, shield: 0, statuses: [] },
        ],
        enemies: [foeEchoC],
        enemyIntents: [
          {
            actorUid: foeEchoC.uid,
            skillId: 'seal_bulwark',
            targetSide: 'enemy',
            targetRow: 'front',
            estimatedDamage: 0,
          },
        ],
      });
      const vmRelic = projectRunStateToViewModel(relicState, { content: CONTENT_PACK });
      const afterRelic = runPureEotStep(relicState);
      const actualLoss = 70 - afterRelic.party.members[0]!.hp;
      expect(vmRelic.party[0]?.eotWarning?.corrodeDamage).toBe(9);
      expect(vmRelic.party[0]?.eotWarning?.totalDamage).toBe(actualLoss);
      expect(vmRelic.party[0]?.eotWarning?.netHpDamage).toBe(actualLoss);
    }

    // Scenario D: Enemy that dies to its own EOT corrode tick BEFORE discharging pending_echo
    // must NOT contribute echoDamage to the active ally!
    const dyingEchoFoe = makePassiveShieldOnlyEnemy(foeTemplate, {
      uid: 'foe_dying_echo',
      hp: 6, // enemy corrode 2 stacks -> 2 * 3 = 6 -> enemy faints before dischargePendingEcho!
      maxHp: 120,
      shield: 0,
      statuses: [
        { id: 'corrode', stacks: 2, duration: 2 },
        { id: 'pending_echo', stacks: 25, duration: 1 },
      ],
    });
    const livingDummyFoe = makePassiveShieldOnlyEnemy(foeTemplate, {
      uid: 'foe_survivor',
      row: 'back',
      hp: 150,
      maxHp: 150,
      statuses: [],
    });
    const dyingFoeState = makeCustomBattleState(base, {
      activeIndex: 0,
      partyOverrides: [
        {
          hp: 50,
          maxHp: 80,
          shield: 0,
          atk: 1,
          spd: 15,
          skillIds: ['seal_bulwark'], // non-attack so enemy dies strictly to EOT corrode
          statuses: [],
        },
        { hp: 80, maxHp: 80, shield: 0, statuses: [] },
        { hp: 80, maxHp: 80, shield: 0, statuses: [] },
      ],
      enemies: [dyingEchoFoe, livingDummyFoe],
      enemyIntents: [
        { actorUid: dyingEchoFoe.uid, skillId: 'seal_bulwark', targetSide: 'enemy', targetRow: 'front', estimatedDamage: 0 },
        { actorUid: livingDummyFoe.uid, skillId: 'seal_bulwark', targetSide: 'enemy', targetRow: 'back', estimatedDamage: 0 },
      ],
    });
    const vmDyingFoe = projectRunStateToViewModel(dyingFoeState, { content: CONTENT_PACK });
    expect(vmDyingFoe.party[0]?.eotWarning).toBeUndefined();
  });

  it('returns undefined eotWarning for fainted allies, player-own pending_echo only, malformed stacks, and non-battle phases', () => {
    const exploreRun = createRun(16780, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
    });
    const exploreVm = projectRunStateToViewModel(exploreRun, { content: CONTENT_PACK });
    for (const ally of exploreVm.party) {
      expect(ally.eotWarning).toBeUndefined();
    }

    const battle = walkIntoFirstBattle(16780);
    const foe = makePassiveShieldOnlyEnemy(battle.battle!.enemies[0]!);
    const edgeState = makeCustomBattleState(battle, {
      activeIndex: 0,
      partyOverrides: [
        // Own pending_echo + malformed/zero/fractional corrode -> 0 incoming EOT damage -> undefined
        {
          hp: 50,
          maxHp: 80,
          statuses: [
            { id: 'pending_echo', stacks: 15, duration: 1 },
            { id: 'corrode', stacks: 0, duration: 1 },
            { id: 'corrode', stacks: 0.4, duration: 1 },
            { id: 'corrode', stacks: Number.NaN, duration: 1 },
          ],
        },
        // Fainted bench ally with heavy corrode -> MUST return undefined!
        {
          hp: 0,
          maxHp: 80,
          statuses: [{ id: 'corrode', stacks: 8, duration: 3 }],
        },
        // Living bench ally with duplicate corrode entries (2 + 2 = 4 stacks -> 9 dmg)
        {
          hp: 9,
          maxHp: 80,
          shield: 0,
          statuses: [
            { id: 'corrode', stacks: 2, duration: 2 },
            { id: 'corrode', stacks: 2, duration: 2 },
          ],
        },
      ],
      enemies: [foe],
      enemyIntents: [],
    });

    const edgeVm = projectRunStateToViewModel(edgeState, { content: CONTENT_PACK });
    expect(edgeVm.party[0]?.eotWarning).toBeUndefined();
    expect(edgeVm.party[1]?.eotWarning).toBeUndefined();
    expect(edgeVm.party[2]?.eotWarning?.corrodeDamage).toBe(9);
    expect(edgeVm.party[2]?.eotWarning?.lethalRisk).toBe(true);
    expect(edgeVm.party[2]?.eotWarning?.badgeLabel).toBe('末·致死!');
  });
});

// =============================================================================
// Part 2: [Tab] Target-Synced Switch Forecast Matchup Clarity
// =============================================================================

describe('Track G Part 2: [Tab] Target-Synced Switch Forecast Matchup Clarity', () => {
  it('pressing [Tab] to select back-row Wood enemy 简印兽 syncs bench switchForecast matchup & targetName while preserving multi-enemy incoming risk simulation', () => {
    const base = walkIntoFirstBattle(16780, [
      { speciesId: 'echo_eave' }, // [1] active Metal
      { speciesId: 'corrode_moss' }, // [2] bench Wood
      { speciesId: 'ember_candle' }, // [3] bench Fire
    ]);
    const foeTemplate = base.battle!.enemies[0]!;

    // Mirror real live playtest duo: front Metal 钟鸣兽 + back Wood 简印兽
    const frontMetalFoe: CreatureInstance = {
      ...foeTemplate,
      uid: 'foe_front_metal',
      speciesId: 'echo_knell', // 钟鸣兽 (Metal)
      clan: 'echo',
      element: 'metal',
      row: 'front',
      hp: 64,
      maxHp: 64,
      shield: 6,
      spd: 9,
      weakness: 0,
      statuses: [],
    };
    const backWoodFoe: CreatureInstance = {
      ...foeTemplate,
      uid: 'foe_back_wood',
      speciesId: 'seal_slip', // 简印兽 (Wood)
      clan: 'seal',
      element: 'wood',
      row: 'back',
      hp: 48,
      maxHp: 48,
      shield: 0,
      spd: 11,
      weakness: 0,
      statuses: [],
    };

    const duoState = makeCustomBattleState(base, {
      activeIndex: 0,
      partyOverrides: [
        { hp: 80, maxHp: 80, shield: 0, spd: 16, element: 'metal' },
        { hp: 80, maxHp: 80, shield: 0, spd: 14, element: 'wood' },
        { hp: 84, maxHp: 84, shield: 0, spd: 11, element: 'fire' },
      ],
      enemies: [frontMetalFoe, backWoodFoe],
      enemyIntents: [
        {
          actorUid: frontMetalFoe.uid,
          skillId: 'corrode_rend', // Metal attack: 16 vs metal active -> 22 vs wood bench, 12 vs fire bench
          targetSide: 'player',
          targetRow: 'front',
          estimatedDamage: 16,
        },
        {
          actorUid: backWoodFoe.uid,
          skillId: 'basic_strike', // Wood attack: 12 vs metal active (0.75x) -> 16 vs wood/fire bench (1.0x)
          targetSide: 'player',
          targetRow: 'front',
          estimatedDamage: 12,
        },
      ],
    });

    // 1. Default (no selectedTargetIndex): front-row Metal 钟鸣兽 behavior preserved 100%!
    const defaultVm = projectRunStateToViewModel(duoState, { content: CONTENT_PACK });
    const defaultMoss = defaultVm.party[1]?.switchForecast;
    const defaultCandle = defaultVm.party[2]?.switchForecast;
    expect(defaultMoss?.matchup).toBe('disadvantage');
    expect(defaultMoss?.counteredByEnemyElement).toBe('metal');
    expect(defaultMoss?.targetName).toBe('钟鸣兽');
    expect(defaultMoss?.badgeLabel).toBe('遭克 ▼');
    // R13 P1-2B real step() parity: 22 + 16 direct + 2 same-turn EOT corrode from corrode_rend (+1 corrode)
    expect(defaultMoss?.estimatedIncomingDamage).toBe(40);
    expect(defaultCandle?.matchup).toBe('advantage');
    expect(defaultCandle?.countersEnemyElement).toBe('metal');
    expect(defaultCandle?.targetName).toBe('钟鸣兽');
    expect(defaultCandle?.badgeLabel).toBe('克敌 ▲');
    // R13 P1-2B real step() parity: 12 + 16 direct + 2 same-turn EOT corrode from corrode_rend (+1 corrode)
    expect(defaultCandle?.estimatedIncomingDamage).toBe(30);

    // 2. [Tab] selects back-row Enemy 1 (`selectedTargetIndex: 1` -> 简印兽 Wood)!
    const tabBackVm = projectRunStateToViewModel(duoState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });
    const tabMoss = tabBackVm.party[1]?.switchForecast;
    const tabCandle = tabBackVm.party[2]?.switchForecast;

    // Bench [2] 苔蚀兽 (Wood) vs selected target 简印兽 (Wood) -> neutral offensive matchup,
    // BUT living front Metal 钟鸣兽 still counters Wood (and incoming damage totals 40 >= 36) -> 侧克 ▼ (disadvantage, highRisk: true)!
    expect(tabMoss?.matchup).toBe('neutral');
    expect(tabMoss?.counteredByEnemyElement).toBeNull();
    expect(tabMoss?.countersEnemyElement).toBeNull();
    expect(tabMoss?.targetName).toBe('简印兽');
    // R13 P1-2B real step() parity: 22 + 16 direct + 2 EOT corrode
    expect(tabMoss?.estimatedIncomingDamage).toBe(40);
    expect(tabMoss?.estimatedNetDamage).toBe(40);
    expect(tabMoss?.highRisk).toBe(true);
    expect(tabMoss?.lethalRisk).toBe(false);
    expect(tabMoss?.badgeLabel).toBe('侧克 ▼');
    expect(tabMoss?.badgeTone).toBe('disadvantage');
    expect(tabMoss?.tooltip).toContain('目标「简印兽」(木行)');
    expect(tabMoss?.tooltip).toContain('另受场上金行克制');
    expect(findForbiddenTerm(tabMoss!.tooltip)).toBeNull();

    // Bench [3] 烛烬兽 (Fire) vs selected target 简印兽 (Wood) -> neutral (no longer misleadingly shows 克敌 ▲!)
    expect(tabCandle?.matchup).toBe('neutral');
    expect(tabCandle?.countersEnemyElement).toBeNull();
    expect(tabCandle?.targetName).toBe('简印兽');
    // R13 P1-2B real step() parity: 12 + 16 direct + 2 EOT corrode
    expect(tabCandle?.estimatedIncomingDamage).toBe(30);
    expect(tabCandle?.highRisk).toBe(false);
    expect(tabCandle?.badgeLabel).toBeNull();
    expect(tabCandle?.tooltip).toContain('目标「简印兽」(木行)');
    expect(findForbiddenTerm(tabCandle!.tooltip)).toBeNull();

    // 3. Test advantage & disadvantage & lethal risk against [Tab]-selected 简印兽 (Wood)!
    // Put active = fire, bench [1] = metal (counters Wood 简印兽!), bench [2] = earth (countered by Wood 简印兽!)
    const advDisState = makeCustomBattleState(duoState, {
      activeIndex: 0,
      partyOverrides: [
        { speciesId: 'ember_candle', element: 'fire', hp: 80, maxHp: 80, shield: 0, spd: 16 },
        // Metal bench counters Wood 简印兽 (1.35x!), low HP 25 faces lethal combined damage from Enemy 0 + Enemy 1!
        { speciesId: 'echo_eave', element: 'metal', hp: 25, maxHp: 80, shield: 0, spd: 14 },
        // Earth bench countered by Wood 简印兽!
        { speciesId: 'seal_stele', element: 'earth', hp: 80, maxHp: 80, shield: 0, spd: 10 },
      ],
      enemies: [frontMetalFoe, backWoodFoe],
      enemyIntents: [
        {
          actorUid: frontMetalFoe.uid,
          skillId: 'corrode_rend', // Metal vs fire active (0.75x = 12) -> 15 vs def-10 metal bench / 16 vs def-9 earth bench (+2 EOT corrode)
          targetSide: 'player',
          targetRow: 'front',
          estimatedDamage: 12,
        },
        {
          actorUid: backWoodFoe.uid,
          skillId: 'basic_strike', // Wood vs fire active (1.0x = 14) -> 11 vs metal (0.75x), 19 vs earth (1.35x)
          targetSide: 'player',
          targetRow: 'front',
          estimatedDamage: 14,
        },
      ],
    });

    const advLethalVm = projectRunStateToViewModel(advDisState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });

    // Metal bench vs Wood 简印兽: advantage matchup, BUT combined 11 + 15 = 26 >= 25 HP -> faints before EOT corrode -> 危·致死!
    const metalFc = advLethalVm.party[1]?.switchForecast;
    expect(metalFc?.matchup).toBe('advantage');
    expect(metalFc?.countersEnemyElement).toBe('wood');
    expect(metalFc?.targetName).toBe('简印兽');
    // R14 real step() parity: 11 (basic_strike) + 15 (DEF-adjusted corrode_rend) = 26 KOs 25-HP bench before EOT (0 phantom EOT corrode)
    expect(metalFc?.estimatedIncomingDamage).toBe(26);
    expect(metalFc?.lethalRisk).toBe(true);
    expect(metalFc?.highRisk).toBe(true);
    expect(metalFc?.badgeLabel).toBe('危·致死');
    expect(metalFc?.badgeTone).toBe('lethal');
    expect(metalFc?.tooltip).toContain('对目标「简印兽」(木行)克制 1.35×');

    // Earth bench vs Wood 简印兽: disadvantage matchup!
    const earthFc = advLethalVm.party[2]?.switchForecast;
    expect(earthFc?.matchup).toBe('disadvantage');
    expect(earthFc?.counteredByEnemyElement).toBe('wood');
    expect(earthFc?.targetName).toBe('简印兽');
    // R13 P1-2B real step() parity: 16 + 19 direct + 2 EOT corrode
    expect(earthFc?.estimatedIncomingDamage).toBe(37);
    expect(earthFc?.badgeLabel).toBe('遭克 ▼');
    expect(earthFc?.badgeTone).toBe('disadvantage');
    expect(earthFc?.tooltip).toContain('遭目标「简印兽」(木行)克制');

    // 4. Raise Metal bench HP to 50 -> combined 27 >= ceil(50*0.45)=23 (highRisk non-lethal) with advantage ->
    //    preserves R17 `highRisk: true` so HUD renders `克·承压!` seamlessly!
    const advHeavyState = makeCustomBattleState(advDisState, {
      activeIndex: 0,
      partyOverrides: [
        undefined,
        { hp: 50, maxHp: 80, shield: 0 },
        undefined,
      ],
      enemies: [frontMetalFoe, backWoodFoe],
      enemyIntents: advDisState.battle!.enemyIntents,
    });
    const advHeavyVm = projectRunStateToViewModel(advHeavyState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });
    expect(advHeavyVm.party[1]?.switchForecast?.matchup).toBe('advantage');
    expect(advHeavyVm.party[1]?.switchForecast?.highRisk).toBe(true);
    expect(advHeavyVm.party[1]?.switchForecast?.lethalRisk).toBe(false);
    expect(advHeavyVm.party[1]?.switchForecast?.badgeLabel).toBe('克敌 ▲');
    expect(advHeavyVm.party[1]?.switchForecast?.badgeTone).toBe('advantage');

    // 5. Dynamic `createLiveViewModelSource` reacts immediately when `getSelectedTargetIndex` cycles!
    let selectedIdx: number | undefined = undefined;
    const liveSource = createLiveViewModelSource(() => duoState, {
      content: CONTENT_PACK,
      getSelectedTargetIndex: () => selectedIdx,
    });
    expect(liveSource.getSnapshot().party[2]?.switchForecast?.badgeLabel).toBe('克敌 ▲');
    selectedIdx = 1;
    expect(liveSource.getSnapshot().party[2]?.switchForecast?.badgeLabel).toBeNull();
    expect(liveSource.getSnapshot().party[2]?.switchForecast?.targetName).toBe('简印兽');
    selectedIdx = 0;
    expect(liveSource.getSnapshot().party[2]?.switchForecast?.badgeLabel).toBe('克敌 ▲');
    expect(liveSource.getSnapshot().party[2]?.switchForecast?.targetName).toBe('钟鸣兽');
    // Out-of-bounds / invalid target index gracefully falls back to default front enemy
    selectedIdx = 99;
    expect(liveSource.getSnapshot().party[2]?.switchForecast?.badgeLabel).toBe('克敌 ▲');
    expect(liveSource.getSnapshot().party[2]?.switchForecast?.targetName).toBe('钟鸣兽');
  });
});

// =============================================================================
// Part 3: HUD .nc-eot-badge Rendering, Memoization, R17 Coexistence, Cleanup & WCAG AA
// =============================================================================

describe('Track G Part 3: HUD .nc-eot-badge, R17 Switch Badge Coexistence, Cleanup & WCAG AA', () => {
  let dom: ReturnType<typeof installFakeDom> | null = null;

  afterEach(() => {
    dom?.restore();
    dom = null;
  });

  it('renders memoized .nc-eot-badge & .nc-eot-badge--lethal with zero extra canvases, coexists with R17 克·承压!, and cleans up on battle exit & destroy()', () => {
    dom = installFakeDom();
    const hud = mountHud(dom.host as unknown as HTMLElement);
    const canvasCountAfterMount = dom.createdCanvases.length;

    const base = walkIntoFirstBattle(16780);
    const foeTemplate = base.battle!.enemies[0]!;
    const frontFoe = makePassiveShieldOnlyEnemy(foeTemplate, {
      uid: 'foe_hud_front',
      speciesId: 'corrode_rust',
      element: 'metal',
      row: 'front',
      hp: 80,
      maxHp: 80,
      spd: 9,
      statuses: [{ id: 'pending_echo', stacks: 5, duration: 1 }],
    });
    const backFoe = makePassiveShieldOnlyEnemy(foeTemplate, {
      uid: 'foe_hud_back',
      speciesId: 'seal_slip',
      element: 'wood',
      row: 'back',
      hp: 80,
      maxHp: 80,
      spd: 11,
      statuses: [],
    });

    const hudState = makeCustomBattleState(base, {
      activeIndex: 0,
      partyOverrides: [
        // Active [0]: corrode 4 (9) + enemy echo 5 = 14 total, hp 14 -> lethal (`末·致死!`)
        {
          hp: 14,
          maxHp: 80,
          shield: 0,
          spd: 16,
          element: 'fire',
          statuses: [{ id: 'corrode', stacks: 4, duration: 2 }],
        },
        // Bench [1] Metal vs [Tab] Wood 简印兽: advantage + highRisk (R17 `克·承压!`) + corrode 3 (7 dmg, hp 50 -> `末-7`)
        {
          hp: 50,
          maxHp: 80,
          shield: 0,
          spd: 14,
          element: 'metal',
          statuses: [{ id: 'corrode', stacks: 3, duration: 2 }],
        },
        // Bench [2]: no corrode -> eotBadge hidden!
        {
          hp: 80,
          maxHp: 80,
          shield: 0,
          spd: 10,
          element: 'earth',
          statuses: [],
        },
      ],
      enemies: [frontFoe, backFoe],
      enemyIntents: [
        {
          actorUid: frontFoe.uid,
          skillId: 'corrode_rend',
          targetSide: 'player',
          targetRow: 'front',
          estimatedDamage: 20, // vs fire active (0.75x) -> 27 vs metal bench (1.0x) >= ceil(50*0.45)=23 -> highRisk!
        },
        {
          actorUid: backFoe.uid,
          skillId: 'seal_bulwark',
          targetSide: 'enemy',
          targetRow: 'back',
          estimatedDamage: 0,
        },
      ],
    });

    const battleVm = projectRunStateToViewModel(hudState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });
    hud.update(battleVm, { isPreview: false });

    // ZERO extra <canvas> allocations
    expect(dom.createdCanvases.length).toBe(canvasCountAfterMount);

    const slots = dom.host.findAll((el) => el.classList.contains('nc-party-slot'));
    expect(slots).toHaveLength(3);

    const eot0 = slots[0]!.findByClass('nc-eot-badge');
    const eot1 = slots[1]!.findByClass('nc-eot-badge');
    const eot2 = slots[2]!.findByClass('nc-eot-badge');
    const sw1 = slots[1]!.findByClass('nc-switch-badge');
    expect(eot0).not.toBeNull();
    expect(eot1).not.toBeNull();
    expect(eot2).not.toBeNull();
    expect(sw1).not.toBeNull();

    // Active [0]: lethal EOT badge `末·致死!` with `--lethal` modifier + tooltip in title & aria-label
    expect(eot0!.hidden).toBe(false);
    expect(eot0!.textContent).toBe('末·致死!');
    expect(eot0!.classList.contains('nc-eot-badge--lethal')).toBe(true);
    expect(eot0!.title).toBe(battleVm.party[0]!.eotWarning!.tooltip);
    expect(slots[0]!.title).toContain(battleVm.party[0]!.eotWarning!.tooltip);
    expect(slots[0]!.getAttribute('aria-label')).toContain(battleVm.party[0]!.eotWarning!.tooltip);

    // Bench [1]: BOTH R17 `克·承压!` switch badge AND non-lethal `末-7` EOT badge coexist cleanly!
    expect(sw1!.hidden).toBe(false);
    expect(sw1!.textContent).toBe('克·承压!');
    expect(sw1!.classList.contains('nc-switch-badge--advantage')).toBe(true);
    expect(sw1!.classList.contains('nc-switch-badge--high-risk')).toBe(true);
    expect(sw1!.title).toContain('目标「简印兽」(木行)');

    expect(eot1!.hidden).toBe(false);
    expect(eot1!.textContent).toBe('末-7');
    expect(eot1!.classList.contains('nc-eot-badge--lethal')).toBe(false);
    expect(slots[1]!.title).toContain(battleVm.party[1]!.switchForecast!.tooltip);
    expect(slots[1]!.title).toContain(battleVm.party[1]!.eotWarning!.tooltip);

    // Bench [2]: no EOT warning -> hidden
    expect(eot2!.hidden).toBe(true);

    // Memoization: identical update triggers ZERO DOM writes on eotBadge & switchBadge!
    const eot0WritesBefore = eot0!.textContentWrites + eot0!.classNameWrites;
    const eot1WritesBefore = eot1!.textContentWrites + eot1!.classNameWrites;
    const sw1WritesBefore = sw1!.textContentWrites + sw1!.classNameWrites;
    hud.update(battleVm, { isPreview: false });
    expect(eot0!.textContentWrites + eot0!.classNameWrites).toBe(eot0WritesBefore);
    expect(eot1!.textContentWrites + eot1!.classNameWrites).toBe(eot1WritesBefore);
    expect(sw1!.textContentWrites + sw1!.classNameWrites).toBe(sw1WritesBefore);

    // Battle exit (explore phase), fainted unit with synthetic warning, and empty slot clear & hide cleanly!
    const syntheticLethalEot: UnitEotWarningView = {
      corrodeDamage: 12,
      echoDamage: 0,
      totalDamage: 12,
      netHpDamage: 12,
      lethalRisk: true,
      badgeLabel: '末·致死!',
      tooltip: '回合末侵蚀余毒预计受创 12',
    };
    const exploreVm: UiViewModel = {
      ...battleVm,
      phase: 'explore',
      battle: null,
      party: [
        { ...battleVm.party[0]!, eotWarning: undefined },
        { ...battleVm.party[1]!, hp: 0, eotWarning: syntheticLethalEot }, // fainted must hide!
      ],
    };
    hud.update(exploreVm, { isPreview: false });
    expect(eot0!.hidden).toBe(true);
    expect(eot0!.textContent).toBe('');
    expect(eot1!.hidden).toBe(true);
    expect(eot1!.textContent).toBe('');
    expect(eot2!.hidden).toBe(true);
    expect(eot2!.textContent).toBe('');

    // Re-show before destroy and verify destroy() cleans up badges & all canvases cleanly
    hud.update(battleVm, { isPreview: false });
    expect(eot0!.hidden).toBe(false);
    hud.destroy();
    expect(eot0!.hidden).toBe(true);
    expect(eot1!.hidden).toBe(true);
    const leakedCanvases = dom.createdCanvases.filter((c) => c.width > 0 || c.height > 0);
    expect(leakedCanvases).toHaveLength(0);
  });

  it('RedTeam R1 P2: caps visible status pills to 1 + overflow when both switchBadge and eotBadge are visible on a bench card, and restores 2 + overflow when only 1 badge is visible', () => {
    dom = installFakeDom();
    const hud = mountHud(dom.host as unknown as HTMLElement);

    const base = walkIntoFirstBattle(16780, [
      { speciesId: 'echo_eave' },
      { speciesId: 'ember_candle' },
      { speciesId: 'corrode_moss' },
    ]);
    const foeTemplate = base.battle!.enemies[0]!;
    const frontMetalFoe = makePassiveShieldOnlyEnemy(foeTemplate, {
      uid: 'foe_p2_metal',
      speciesId: 'echo_knell',
      element: 'metal',
      row: 'front',
      hp: 80,
      maxHp: 80,
      spd: 9,
      statuses: [],
    });

    const threeStatuses = [
      { id: 'ember', stacks: 2, duration: 2 },
      { id: 'corrode', stacks: 4, duration: 2 },
      { id: 'seal', stacks: 3, duration: 2 },
    ] as const;

    const p2State = makeCustomBattleState(base, {
      activeIndex: 0,
      partyOverrides: [
        // Active [0]: ONLY eotBadge visible (no switchBadge) + 3 statuses -> 2 visible pills + `+1`
        { hp: 40, maxHp: 80, shield: 0, spd: 16, statuses: [...threeStatuses] },
        // Bench [1] ember_candle (Fire vs Metal -> `克敌 ▲` switchBadge) + corrode 4 (`末·致死!` eotBadge at hp 9) + 3 statuses -> 1 visible pill + `+2`
        { hp: 9, maxHp: 84, shield: 0, spd: 14, statuses: [...threeStatuses] },
        // Bench [2] corrode_moss (Wood vs Metal -> `遭克 ▼` switchBadge ONLY, no corrode/eotBadge) + 3 non-corrode statuses -> 2 visible pills + `+1`
        {
          hp: 80,
          maxHp: 80,
          shield: 0,
          spd: 12,
          statuses: [
            { id: 'seal', stacks: 3, duration: 2 },
            { id: 'echo', stacks: 2, duration: 2 },
            { id: 'vulnerable', stacks: 1, duration: 2 },
          ],
        },
      ],
      enemies: [frontMetalFoe],
      enemyIntents: [
        {
          actorUid: frontMetalFoe.uid,
          skillId: 'seal_bulwark',
          targetSide: 'enemy',
          targetRow: 'front',
          estimatedDamage: 0,
        },
      ],
    });

    const vmBothBadges = projectRunStateToViewModel(p2State, { content: CONTENT_PACK });
    hud.update(vmBothBadges, { isPreview: false });

    const slots = dom.host.findAll((el) => el.classList.contains('nc-party-slot'));
    expect(slots).toHaveLength(3);

    const pills0 = slots[0]!.findByClass('nc-status-pills')!;
    const pills1 = slots[1]!.findByClass('nc-status-pills')!;
    const pills2 = slots[2]!.findByClass('nc-status-pills')!;
    const sw1 = slots[1]!.findByClass('nc-switch-badge')!;
    const eot1 = slots[1]!.findByClass('nc-eot-badge')!;

    // Active [0] (eotBadge ONLY): 2 visible status pills + `+1` overflow = 3 children
    expect(pills0.hidden).toBe(false);
    expect(pills0.children.length).toBe(3);
    expect(pills0.children[2]!.textContent).toBe('+1');
    expect(pills0.children[2]!.title).toContain('刻印 3 层');

    // Bench [1] (BOTH switchBadge `克敌 ▲` AND eotBadge `末·致死!` visible):
    // capped to 1 visible status pill (prioritizing active corrode `蚀4`) + `+2` overflow = 2 children
    // (prevents Row-3 clipping under max-height: 44px while preserving EOT cause tooltip!)
    expect(sw1.hidden).toBe(false);
    expect(eot1.hidden).toBe(false);
    expect(pills1.hidden).toBe(false);
    expect(pills1.children.length).toBe(2);
    expect(pills1.children[0]!.textContent).toBe('蚀4');
    expect(pills1.children[0]!.title).toContain('回合末');
    expect(pills1.children[1]!.textContent).toBe('+2');
    expect(pills1.children[1]!.title).toContain('残薪');
    expect(pills1.children[1]!.title).toContain('刻印 3 层');

    // Bench [2] (switchBadge ONLY): 2 visible status pills + `+1` overflow = 3 children
    expect(pills2.hidden).toBe(false);
    expect(pills2.children.length).toBe(3);
    expect(pills2.children[2]!.textContent).toBe('+1');
    expect(pills2.children[2]!.title).toContain('易伤×1');

    // Memoization invalidation: clearing eotWarning on Bench [1] while keeping the exact same 3 statuses
    // must immediately expand Bench [1] back to 2 visible status pills + `+1`!
    const vmSwitchOnly: UiViewModel = {
      ...vmBothBadges,
      party: [
        vmBothBadges.party[0]!,
        { ...vmBothBadges.party[1]!, eotWarning: undefined },
        vmBothBadges.party[2]!,
      ],
    };
    hud.update(vmSwitchOnly, { isPreview: false });
    expect(eot1.hidden).toBe(true);
    expect(sw1.hidden).toBe(false);
    expect(pills1.children.length).toBe(3);
    expect(pills1.children[2]!.textContent).toBe('+1');

    // Re-enabling eotWarning collapses Bench [1] back to 1 visible pill + `+2`
    hud.update(vmBothBadges, { isPreview: false });
    expect(eot1.hidden).toBe(false);
    expect(pills1.children.length).toBe(2);
    expect(pills1.children[1]!.textContent).toBe('+2');

    hud.destroy();
  });

  it('CSS stylesheet enforces >=12px font floor, line-height 1.25, colorblind-safe solid vs dashed borders, WCAG AA contrast, and zero forbidden terminology across owned files', () => {
    const css = fs.readFileSync(path.resolve('src/ui/styles.css'), 'utf8');
    expect(css).toMatch(/\.nc-eot-badge\s*\{[^}]*font-size:\s*var\(--nc-fs-xs\)/);
    expect(css).toMatch(/\.nc-eot-badge\s*\{[^}]*line-height:\s*1\.25/);
    expect(css).toMatch(/\.nc-eot-badge\s*\{[^}]*border:\s*1px\s+solid/);
    expect(css).toMatch(/\.nc-eot-badge--lethal\s*\{[^}]*border-style:\s*dashed/);
    expect(css).toMatch(/\.nc-eot-badge--lethal\s*\{[^}]*border-color:\s*var\(--nc-danger-coral\)/);

    // WCAG AA >= 4.5:1 text contrast & >= 3.0:1 border contrast verification
    // Non-lethal badge: #F2C57C (amberBright) on #241A14 (rgba(36,26,20,0.96)); border #E2A44F on #222E4A (bgElevated)
    expect(contrastRatio(PALETTE.amberBright, '#241A14')).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(PALETTE.amberPrimary, PALETTE.bgElevated)).toBeGreaterThanOrEqual(3.0);
    expect(contrastRatio(PALETTE.amberPrimary, PALETTE.bgPanel)).toBeGreaterThanOrEqual(3.0);

    // Lethal badge: #E68D80 (dangerCoral) on #2E121A (rgba(46,18,26,0.98)); border #E68D80 on #222E4A (bgElevated)
    expect(contrastRatio(PALETTE.dangerCoral, '#2E121A')).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(PALETTE.dangerCoral, PALETTE.bgElevated)).toBeGreaterThanOrEqual(3.0);
    expect(contrastRatio(PALETTE.dangerCoral, PALETTE.bgPanel)).toBeGreaterThanOrEqual(3.0);

    // Zero forbidden terminology across all Track G owned source files
    const ownedFiles = [
      'src/ui/viewModel.ts',
      'src/ui/liveAdapter.ts',
      'src/ui/hud.ts',
      'src/ui/styles.css',
    ];
    for (const rel of ownedFiles) {
      const content = fs.readFileSync(path.resolve(rel), 'utf8');
      expect(
        findForbiddenTerm(content),
        `${rel} must contain zero forbidden terminology`,
      ).toBeNull();
    }
  });
});
