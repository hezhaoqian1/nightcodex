/**
 * W10 Strict RED -> GREEN Verification Suite:
 * Battle HUD first-night high-frequency interaction clarity + boundary / prototype / Symbol / bounded-scan hardening.
 *
 * Covers:
 * 1. Factor tooltips (`factorWeakChip` & `factorClanChip`):
 *    - `weakBonus === 0` vs `weakBonus > 0` actionable guidance (+8% per stack, `[P]`) with compact textContent preserved.
 *    - `sameClanCount === 0` vs `sameClanCount > 0` actionable guidance with compact textContent preserved.
 * 2. `[I] 详解` skill popover empty-description fallback clarity (`rowTarget === 'back'` & uncastable skills).
 * 3. Live simulation integration via `createRun` + `projectRunStateToViewModel` -> `mountHud`.
 * 4. `relicAffixBonusDetails` bounded scan (`MAX_BONUS_DETAIL_SCAN = 16`, 1e7 sparse array immunity),
 *    string `Array.prototype[0]` pollution immunity, prototype-inherited field rejection,
 *    control-char sanitization, and `|` / `\u001f` separator collision immunity.
 * 5. `breakdown` numeric clamping (`0..999`, `-999..999`, `0..9`, `0..9999`), `1e25`/`NaN`/`Infinity`/`Symbol` safety,
 *    and prototype-chain isolation.
 * 6. `syncSkillPopover()` & `skillSlotRefs` hardening: `Symbol` crash immunity, prototype isolation,
 *    `matchupTone` CSS class injection blocking, `|` / `\u001f` / `\u0000` signature collision prevention,
 *    `keyLabel`/`nameLabel` fallback, and finite non-negative integer `skillIndex` validation.
 * 7. Zero redundant DOM writes on repeated identical `hud.update()` frames.
 * 8. `src/ui/hud.ts` redline guard (zero forbidden terms, slang, false Option B HP claims, `JSON.stringify`, `Math.random`, `★`).
 */

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  createRun,
  step,
  type BattleState,
  type CreatureInstance,
  type RunState,
} from '../src/sim/index';
import { mountHud } from '../src/ui/hud';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type {
  BattleView,
  BindingFactorBreakdown,
  BindingTelemetryView,
  SkillMatchupTone,
  SkillSlotView,
  UiViewModel,
} from '../src/ui/viewModel';

// =============================================================================
// Redline Copy Guards
// =============================================================================

const WORKTREE_ROOT = path.resolve(__dirname, '..');
const SLANG_RE =
  /(?:普攻|掉血|集火|面板|构筑|破防|大招|真伤|吃满|遗物池|血线|气血压线|叠盾硬扛|爆发输出|速攻收割)/;
const ENG_STAT_RE = /\b(?:HP|ATK|DEF|SPD)\b/;
const FALSE_HP_PACT_CLAIMS = ['压低敌兽血量', '血量压低', '压低血量'] as const;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

function assertCleanPlayerCopy(text: string, label: string): void {
  expect(findForbiddenTerm(text), `${label} forbidden term`).toBeNull();
  expect(text, `${label} modern slang`).not.toMatch(SLANG_RE);
  expect(text, `${label} English stat abbrev`).not.toMatch(ENG_STAT_RE);
  expect(text, `${label} Western star glyph`).not.toContain('★');
  for (const phrase of FALSE_HP_PACT_CLAIMS) {
    expect(text, `${label} false Option B HP claim "${phrase}"`).not.toContain(phrase);
  }
  expect(text, `${label} control chars`).not.toMatch(CONTROL_CHAR_RE);
  expect(text, `${label} leaked undefined`).not.toContain('undefined');
  expect(text, `${label} leaked NaN`).not.toContain('NaN');
  expect(text, `${label} leaked scientific notation`).not.toMatch(/\d+e\+\d+/i);
}

// =============================================================================
// Instrumented Headless DOM Harness (Tracks Steady-Frame DOM Mutations)
// =============================================================================

interface MutationCounters {
  total: number;
  ops: string[];
  record(el: FakeElement, op: string): void;
  reset(): void;
}

let activeHost: FakeElement | null = null;
let activeDoc: { activeElement: FakeElement | null } | null = null;
let activeCounters: MutationCounters | null = null;

function createMutationCounters(): MutationCounters {
  const ops: string[] = [];
  const counters: MutationCounters = {
    total: 0,
    ops,
    record(el: FakeElement, op: string) {
      counters.total += 1;
      const primaryCls = el.className.split(/\s+/).filter(Boolean)[0] ?? el.tagName;
      ops.push(`${primaryCls}:${op}`);
    },
    reset() {
      counters.total = 0;
      ops.length = 0;
    },
  };
  return counters;
}

function createNoopCtx(): CanvasRenderingContext2D {
  return {
    save() {},
    restore() {},
    setTransform() {},
    translate() {},
    scale() {},
    rotate() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    quadraticCurveTo() {},
    bezierCurveTo() {},
    arc() {},
    ellipse() {},
    rect() {},
    clip() {},
    clearRect() {},
    fillRect() {},
    strokeRect() {},
    fill() {},
    stroke() {},
    setLineDash() {},
    fillText() {},
    strokeText() {},
    measureText: (t: string) => ({ width: t.length * 8 }),
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
    drawImage() {},
  } as unknown as CanvasRenderingContext2D;
}

function camelToDataAttr(key: string): string {
  return `data-${key.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`)}`;
}

class FakeElement {
  public readonly tagName: string;
  public id = '';
  public type = '';
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public isContentEditable = false;
  public parentNode: FakeElement | null = null;
  public readonly style: Record<string, string>;
  public readonly dataset: Record<string, string | undefined>;
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];

  private _className = '';
  private _text = '';
  private _title = '';
  private _hidden = false;
  private _disabled = false;

  public readonly classList = {
    add: (...tokens: string[]): void => {
      for (const token of tokens) if (token) this.classList.toggle(token, true);
    },
    remove: (...tokens: string[]): void => {
      for (const token of tokens) if (token) this.classList.toggle(token, false);
    },
    contains: (token: string): boolean =>
      this._className.split(/\s+/).filter(Boolean).includes(token),
    toggle: (token: string, force?: boolean): boolean => {
      activeCounters?.record(this, `classList.toggle:${token}`);
      const list = this._className.split(/\s+/).filter(Boolean);
      const has = list.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) list.push(token);
      if (!want && has) list.splice(list.indexOf(token), 1);
      this._className = list.join(' ');
      return want;
    },
  };

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
    const rawStyle: Record<string, string> = {};
    this.style = new Proxy(rawStyle, {
      set: (target, prop, value) => {
        if (typeof prop === 'string') {
          activeCounters?.record(this, `style.${prop}`);
          target[prop] = String(value);
        }
        return true;
      },
    });
    const rawDataset: Record<string, string | undefined> = {};
    this.dataset = new Proxy(rawDataset, {
      set: (target, prop, value) => {
        if (typeof prop === 'string') {
          activeCounters?.record(this, `dataset.${prop}`);
          target[prop] = value === undefined ? undefined : String(value);
          if (value === undefined) this.attributes.delete(camelToDataAttr(prop));
          else this.attributes.set(camelToDataAttr(prop), String(value));
        }
        return true;
      },
      deleteProperty: (target, prop) => {
        if (typeof prop === 'string') {
          if (prop in target) {
            activeCounters?.record(this, `delete dataset.${prop}`);
          }
          delete target[prop];
          this.attributes.delete(camelToDataAttr(prop));
        }
        return true;
      },
    });
  }

  public get className(): string {
    return this._className;
  }
  public set className(v: string) {
    activeCounters?.record(this, 'className');
    this._className = v;
  }

  public get title(): string {
    return this._title;
  }
  public set title(v: string) {
    activeCounters?.record(this, 'title');
    this._title = v;
  }

  public get hidden(): boolean {
    return this._hidden;
  }
  public set hidden(v: boolean) {
    activeCounters?.record(this, 'hidden');
    this._hidden = v;
  }

  public get disabled(): boolean {
    return this._disabled;
  }
  public set disabled(v: boolean) {
    activeCounters?.record(this, 'disabled');
    this._disabled = v;
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }
  public set textContent(v: string) {
    activeCounters?.record(this, 'textContent');
    this._text = v;
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
  }

  public get parentElement(): FakeElement | null {
    return this.parentNode;
  }

  public get isConnected(): boolean {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (cur === activeHost) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  public getContext(_kind: string): CanvasRenderingContext2D {
    return createNoopCtx();
  }

  public appendChild<T extends FakeElement>(child: T): T {
    activeCounters?.record(this, 'appendChild');
    if (child.parentNode !== null) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public removeChild(child: FakeElement): void {
    activeCounters?.record(this, 'removeChild');
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    activeCounters?.record(this, 'replaceChildren');
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    this._text = '';
    for (const n of nodes) this.appendChild(n);
  }

  public remove(): void {
    this.parentNode?.removeChild(this);
  }

  public setAttribute(name: string, value: string): void {
    activeCounters?.record(this, `setAttribute:${name}`);
    this.attributes.set(name, String(value));
    if (name === 'id') this.id = String(value);
    if (name === 'tabindex') this.tabIndex = Number.parseInt(value, 10);
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    activeCounters?.record(this, `removeAttribute:${name}`);
    this.attributes.delete(name);
    if (name === 'tabindex') this.tabIndex = -1;
  }

  public contains(other: unknown): boolean {
    let cur = other instanceof FakeElement ? other : null;
    while (cur !== null) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  public addEventListener(): void {}
  public removeEventListener(): void {}
  public focus(): void {
    if (activeDoc) activeDoc.activeElement = this;
  }
  public blur(): void {
    if (activeDoc && activeDoc.activeElement === this) activeDoc.activeElement = null;
  }

  public findAll(pred: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      if (pred(node)) out.push(node);
      for (const child of node.children) visit(child);
    };
    visit(this);
    return out;
  }

  public findByClass(token: string): FakeElement | null {
    return this.findAll((el) => el.classList.contains(token))[0] ?? null;
  }

  public findAllByClass(token: string): FakeElement[] {
    return this.findAll((el) => el.classList.contains(token));
  }
}

interface InstalledDom {
  readonly host: FakeElement;
  readonly counters: MutationCounters;
  readonly restore: () => void;
}

const DOM_KEYS = [
  'document',
  'window',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
  'HTMLCanvasElement',
] as const;

let activeDom: InstalledDom | null = null;

function installFakeDom(): InstalledDom {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_KEYS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  const host = new FakeElement('div');
  const counters = createMutationCounters();
  activeHost = host;
  activeCounters = counters;

  const doc = {
    activeElement: null as FakeElement | null,
    createElement(tag: string): FakeElement {
      return new FakeElement(tag);
    },
    addEventListener(): void {},
    removeEventListener(): void {},
  };
  activeDoc = doc;

  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener(): void {},
    removeEventListener(): void {},
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    matchMedia: () => ({ matches: false }),
  };

  Object.defineProperty(globalThis, 'Node', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLCanvasElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });

  return {
    host,
    counters,
    restore() {
      activeHost = null;
      activeDoc = null;
      activeCounters = null;
      for (const key of DOM_KEYS) {
        const desc = saved.get(key);
        if (desc === undefined) Reflect.deleteProperty(globalThis, key);
        else Object.defineProperty(globalThis, key, desc);
      }
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  activeDom?.restore();
  activeDom = null;
});

// =============================================================================
// Fixture Helpers
// =============================================================================

function makeBattleVm(overrides?: {
  readonly battle?: Partial<BattleView>;
  readonly binding?: Partial<BindingTelemetryView>;
  readonly breakdown?: Partial<BindingFactorBreakdown>;
  readonly rawBreakdown?: unknown;
  readonly activeSkills?: readonly (SkillSlotView | null | undefined)[];
}): UiViewModel {
  const base = createPreviewViewModelSource('battle').getSnapshot();
  const baseBattle = base.battle!;
  const baseBinding = baseBattle.binding!;
  const nextBreakdown =
    overrides && 'rawBreakdown' in overrides
      ? (overrides.rawBreakdown as BindingFactorBreakdown)
      : {
          ...baseBinding.breakdown,
          ...(overrides?.breakdown ?? {}),
        };
  const nextBinding: BindingTelemetryView = {
    ...baseBinding,
    ...(overrides?.binding ?? {}),
    breakdown: nextBreakdown,
  };
  return {
    ...base,
    phase: 'battle',
    battle: {
      ...baseBattle,
      ...(overrides?.battle ?? {}),
      ...(overrides?.activeSkills !== undefined ? { activeSkills: overrides.activeSkills as readonly SkillSlotView[] } : {}),
      binding: nextBinding,
    },
  };
}

function makeLiveBattleRun(overrides?: {
  readonly weakness?: number;
  readonly sameClanEnemy?: boolean;
  readonly floorHostility?: number;
  readonly enemyHostility?: number;
}): RunState {
  const base = createRun(20261010, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    content: CONTENT_PACK,
    maxFloors: 5,
    relicSynergyMode: true,
    battleRewardMode: true,
  });

  // `seal_stele` (clan='seal') -> 0 same-clan with echo/corrode/ember party;
  // `echo_eave` (clan='echo') -> 1 same-clan with starter party.
  const targetSpeciesId = overrides?.sameClanEnemy ? 'echo_eave' : 'seal_stele';
  const sp = CONTENT_PACK.species.find((s) => s.id === targetSpeciesId)!;
  const weakness = overrides?.weakness ?? 0;
  const sameClanCount = overrides?.sameClanEnemy ? 1 : 0;
  const floorHostility = overrides?.floorHostility ?? 8;
  const targetHostility = overrides?.enemyHostility ?? 14;
  const effectiveHostility = Math.max(0, floorHostility + targetHostility);
  const baseBp = sp.basePactBp ?? 2500;
  const weaknessBp = weakness * 800; // matches combat.ts WEAKNESS_PACT_BP = 800 (+8%/stack)
  const sameClanBp = sameClanCount * 800;
  const hostilityPenaltyBp = effectiveHostility * 50;

  const enemy: CreatureInstance = {
    uid: `foe_w10_${sp.id}`,
    speciesId: sp.id,
    element: sp.element,
    clan: sp.clan,
    row: 'front',
    level: 1,
    hp: 58,
    maxHp: 58,
    shield: 6,
    atk: 11,
    def: 8,
    spd: 10,
    charge: 0,
    maxCharge: 4,
    weakness,
    hostility: targetHostility,
    skillIds: [...sp.skillIds],
    affixes: [],
    statuses: [],
  };

  const battle: BattleState = {
    turn: 1,
    encounterId: 'enc_w10_clarity',
    enemies: [enemy],
    enemyIntents: [
      {
        actorUid: enemy.uid,
        skillId: enemy.skillIds[0] ?? 'basic_strike',
        targetSide: 'player',
        targetRow: 'front',
        estimatedDamage: 8,
      },
    ],
    enemyEnrageStacks: 0,
    enemyShieldBroken: false,
    enemyAdvantageHits: 0,
    skillCooldowns: {},
    pactAttempts: 0,
    maxPactAttempts: 3,
    pactTargetUid: enemy.uid,
    pactFactors: {
      weakness,
      sameClanCount,
      hostility: effectiveHostility,
      chanceBp: Math.max(500, Math.min(9500, baseBp + weaknessBp + sameClanBp - hostilityPenaltyBp)),
      breakdown: {
        baseBp,
        weaknessBp,
        sameClanBp,
        hostilityPenaltyBp,
      },
      bondCondition: sp.bondCondition ?? null,
      conditionMet: true,
    },
    awaitingAction: 'player',
    isBoss: false,
  };

  return {
    ...base,
    phase: 'battle',
    floorHostility,
    battle,
  };
}

function walkIntoRealFirstBattle(
  starterParty: readonly { readonly speciesId: string }[] = [
    { speciesId: 'corrode_moss' },
    { speciesId: 'echo_eave' },
    { speciesId: 'ember_candle' },
  ],
): RunState {
  let state = createRun(20261128, {
    starterParty,
    content: CONTENT_PACK,
    maxFloors: 5,
    relicSynergyMode: true,
    battleRewardMode: true,
  });
  const dirs = [
    { dir: 'up' as const, dx: 0, dy: -1 },
    { dir: 'down' as const, dx: 0, dy: 1 },
    { dir: 'left' as const, dx: -1, dy: 0 },
    { dir: 'right' as const, dx: 1, dy: 0 },
  ];
  for (let steps = 0; steps < 60 && state.phase !== 'battle'; steps += 1) {
    const { width, height, tiles, playerPos, encounters } = state.dungeon;
    const targets = new Set(
      encounters.filter((e) => !e.resolved).map((e) => `${e.pos.x},${e.pos.y}`),
    );
    const startKey = `${playerPos.x},${playerPos.y}`;
    const visited = new Set<string>([startKey]);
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
        if (visited.has(key)) continue;
        if (tiles[ny * width + nx] === 'wall') continue;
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

// =============================================================================
// 1. Pact Factor Tooltip Clarity (Weakness 0% vs >0%, Same-Clan 0 vs >0)
// =============================================================================

describe('W10-A1/A2: Pact factor tooltip & aria-label clarity for weakness and same-clan chips', () => {
  it('shows actionable weakness (+0% vs >0%) and same-clan (0 vs >0) tooltips & aria-labels while keeping compact pill text unchanged', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onAttemptPact: vi.fn(),
    });
    try {
      const bindingFactors = activeDom.host.findByClass('nc-binding-factors')!;
      const factorWeakChip = bindingFactors.children[1]!;
      const factorWeakText = factorWeakChip.children[1]!;
      const factorClanChip = bindingFactors.children[2]!;
      const factorClanText = factorClanChip.children[0]!;

      // Case 1: weakness = 0%, sameClanCount = 0 (non-compact)
      hud.update(
        makeBattleVm({
          binding: { bondConditionLabel: null, bondConditionProgress: null },
          breakdown: {
            basePct: 25,
            weaknessBonusPct: 0,
            sameClanCount: 0,
            sameClanBonusPct: 0,
            hostilityPenaltyPct: 6,
            relicAffixBonusPct: 0,
          },
        }),
        { isPreview: false, battleHudAlpha: 1 },
      );

      expect(factorWeakText.textContent).toBe('▲ 虚弱 +0%');
      expect(factorWeakChip.title).toBe(
        '目标虚弱结契加成（+0%）：当前未挂虚弱，战中切出挂弱夜兽或借破盾遗物叠层（每层 +8%）可显著提高 [P] 结契成功率',
      );
      expect(factorWeakChip.title).not.toContain('破盾技');
      expect(factorWeakChip.getAttribute('aria-label')).toBe(factorWeakChip.title);
      assertCleanPlayerCopy(factorWeakChip.title, 'factorWeakChip 0% title');

      expect(factorClanText.textContent).toBe('▲ 同族×0 +0%');
      expect(factorClanChip.title).toBe(
        '队伍同族结契加成（+0%，每名存活同族 +8%）：携与目标同族夜兽入阵可获得额外结契加成',
      );
      expect(factorClanChip.getAttribute('aria-label')).toBe(factorClanChip.title);
      assertCleanPlayerCopy(factorClanChip.title, 'factorClanChip 0 title');

      // Case 2: weakness > 0 (+16%), sameClanCount > 0 (2, +16%)
      hud.update(
        makeBattleVm({
          binding: { bondConditionLabel: null, bondConditionProgress: null },
          breakdown: {
            basePct: 25,
            weaknessBonusPct: 16,
            sameClanCount: 2,
            sameClanBonusPct: 16,
            hostilityPenaltyPct: 6,
            relicAffixBonusPct: 0,
          },
        }),
        { isPreview: false, battleHudAlpha: 1 },
      );

      expect(factorWeakText.textContent).toBe('▲ 虚弱 +16%');
      expect(factorWeakChip.title).toBe(
        '目标虚弱结契加成（+16%，每层 +8%）；继续施放挂弱技或借破盾遗物叠层可进一步提高 [P] 结契成功率',
      );
      expect(factorWeakChip.title).not.toContain('继续挂弱或破盾');
      expect(factorWeakChip.getAttribute('aria-label')).toBe(factorWeakChip.title);
      assertCleanPlayerCopy(factorWeakChip.title, 'factorWeakChip >0% title');

      expect(factorClanText.textContent).toBe('▲ 同族×2 +16%');
      expect(factorClanChip.title).toBe(
        '队伍同族结契加成（同族×2，+16%，每名存活同族 +8%；携同族夜兽出征可共鸣提契）',
      );
      expect(factorClanChip.getAttribute('aria-label')).toBe(factorClanChip.title);
      assertCleanPlayerCopy(factorClanChip.title, 'factorClanChip >0 title');

      // Case 3: compact layout preserves short textContent while keeping full clarity tooltips
      hud.update(
        makeBattleVm({
          binding: {
            bondConditionLabel: '需破除目标护盾或使其处于虚弱状态',
            bondConditionProgress: '进度 1/2',
          },
          breakdown: {
            basePct: 25,
            weaknessBonusPct: 8,
            sameClanCount: 1,
            sameClanBonusPct: 8,
            hostilityPenaltyPct: 4,
            relicAffixBonusPct: 10,
          },
        }),
        { isPreview: false, battleHudAlpha: 1 },
      );

      expect(factorWeakText.textContent).toBe('▲弱+8%');
      expect(factorWeakChip.title).toBe(
        '目标虚弱结契加成（+8%，每层 +8%）；继续施放挂弱技或借破盾遗物叠层可进一步提高 [P] 结契成功率',
      );
      expect(factorClanText.textContent).toBe('▲同×1+8%');
      expect(factorClanChip.title).toBe(
        '队伍同族结契加成（同族×1，+8%，每名存活同族 +8%；携同族夜兽出征可共鸣提契）',
      );

      // Case 4 [5cb33364 P2-1]: malformed negative weaknessBonusPct does not falsely claim "当前未挂虚弱"
      hud.update(
        makeBattleVm({
          binding: { bondConditionLabel: null, bondConditionProgress: null },
          breakdown: {
            basePct: 25,
            weaknessBonusPct: -8,
            sameClanCount: 0,
            sameClanBonusPct: 0,
            hostilityPenaltyPct: 0,
            relicAffixBonusPct: 0,
          },
        }),
        { isPreview: false, battleHudAlpha: 1 },
      );
      expect(factorWeakText.textContent).toBe('▲ 虚弱 -8%');
      expect(factorWeakChip.title).toBe(
        '目标虚弱结契修正（-8%，每层虚弱 +8%）：战中切出挂弱夜兽或借破盾遗物叠层可提高 [P] 结契成功率',
      );
      expect(factorWeakChip.title).not.toContain('当前未挂虚弱');
      assertCleanPlayerCopy(factorWeakChip.title, 'factorWeakChip negative title');

      // Case 5 [14c9c972 P2-2]: at 5-stack hard cap (+40%), stop advising more weakness stacks
      hud.update(
        makeBattleVm({
          binding: { bondConditionLabel: null, bondConditionProgress: null },
          breakdown: {
            basePct: 25,
            weaknessBonusPct: 40,
            sameClanCount: 0,
            sameClanBonusPct: 0,
            hostilityPenaltyPct: 0,
            relicAffixBonusPct: 0,
          },
        }),
        { isPreview: false, battleHudAlpha: 1 },
      );
      expect(factorWeakText.textContent).toBe('▲ 虚弱 +40%');
      expect(factorWeakChip.title).toBe(
        '目标虚弱结契加成已达上限（+40%，满 5 层，每层 +8%）；可直接按 [P] 尝试结契，或借同族与降敌意进一步提契',
      );
      expect(factorWeakChip.title).not.toContain('继续施放挂弱技');
      expect(factorWeakChip.getAttribute('aria-label')).toBe(factorWeakChip.title);
      assertCleanPlayerCopy(factorWeakChip.title, 'factorWeakChip 5-stack cap title');
    } finally {
      hud.destroy();
    }
  });

  it('integrates end-to-end with real createRun + projectRunStateToViewModel battle state and keeps 0 steady-frame DOM writes', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onAttemptPact: vi.fn(),
      onCycleTarget: vi.fn(),
    });
    try {
      const vmZero = projectRunStateToViewModel(
        makeLiveBattleRun({ weakness: 0, sameClanEnemy: false }),
        { content: CONTENT_PACK },
      );
      hud.update(vmZero, { isPreview: false, battleHudAlpha: 1 });

      const bindingFactors = activeDom.host.findByClass('nc-binding-factors')!;
      const factorWeakChip = bindingFactors.children[1]!;
      const factorClanChip = bindingFactors.children[2]!;

      expect(factorWeakChip.title).toContain('当前未挂虚弱');
      expect(factorWeakChip.title).toContain('每层 +8%');
      expect(factorWeakChip.title).toContain('[P]');
      expect(factorClanChip.title).toContain('携与目标同族夜兽入阵可获得额外结契加成');

      // Now 2 stacks of weakness (+16%) and 1 same-clan ally (+8%)
      const vmStacked = projectRunStateToViewModel(
        makeLiveBattleRun({ weakness: 2, sameClanEnemy: true }),
        { content: CONTENT_PACK },
      );
      hud.update(vmStacked, { isPreview: false, battleHudAlpha: 1 });
      expect(factorWeakChip.title).toBe(
        '目标虚弱结契加成（+16%，每层 +8%）；继续施放挂弱技或借破盾遗物叠层可进一步提高 [P] 结契成功率',
      );
      expect(factorClanChip.title).toBe(
        '队伍同族结契加成（同族×1，+8%，每名存活同族 +8%；携同族夜兽出征可共鸣提契）',
      );

      // Open [I] skill popover on real projected activeSkills
      const openedSlot = hud.cycleSkillInspect?.();
      expect(openedSlot).toBe(0);
      const popover = activeDom.host.findByClass('nc-skill-popover')!;
      expect(popover.hidden).toBe(false);

      // Identical steady frame with popover open -> strictly 0 DOM mutations!
      activeDom.counters.reset();
      hud.update(vmStacked, { isPreview: false, battleHudAlpha: 1 });
      expect(
        activeDom.counters.total,
        `Unexpected steady-frame HUD mutations: ${activeDom.counters.ops.join(', ')}`,
      ).toBe(0);
    } finally {
      hud.destroy();
    }
  });

  it('[5cb33364 P2-3] drives real step() battle entry and weakness skill execution into HUD factor tooltips', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onAttemptPact: vi.fn(),
      onCycleTarget: vi.fn(),
    });
    try {
      const battleRun = walkIntoRealFirstBattle();
      const vmBefore = projectRunStateToViewModel(battleRun, { content: CONTENT_PACK });
      expect(vmBefore.battle).not.toBeNull();
      expect(vmBefore.battle!.binding).not.toBeNull();
      expect(vmBefore.battle!.binding!.breakdown.weaknessBonusPct).toBe(0);

      hud.update(vmBefore, { isPreview: false, battleHudAlpha: 1 });
      const bindingFactors = activeDom.host.findByClass('nc-binding-factors')!;
      const factorWeakChip = bindingFactors.children[1]!;
      const factorClanChip = bindingFactors.children[2]!;
      expect(factorWeakChip.title).toBe(
        '目标虚弱结契加成（+0%）：当前未挂虚弱，战中切出挂弱夜兽或借破盾遗物叠层（每层 +8%）可显著提高 [P] 结契成功率',
      );
      expect(factorClanChip.title).toContain('每名存活同族 +8%');

      // Find corrode_moss's real turn-1 castable weakness-applying skill (`uni_moss_dew`) and cast it via real step()
      const activeUnit = battleRun.party.members[battleRun.party.activeIndex]!;
      const weakSkillIdx = activeUnit.skillIds.findIndex((skillId) => {
        const sk = CONTENT_PACK.skills.find((s) => s.id === skillId);
        const turn1Castable = sk?.cost?.type === 'none' || sk?.cost?.type === 'cooldown';
        return (
          turn1Castable &&
          (sk?.effects?.some((ef) => ef.kind === 'apply_status' && ef.statusId === 'weakness') ?? false)
        );
      });
      expect(weakSkillIdx).toBeGreaterThanOrEqual(0);

      const afterWeakSkill = step(
        battleRun,
        { type: 'use_skill', skillIndex: weakSkillIdx, targetIndex: 0 },
        CONTENT_PACK,
      );
      expect(afterWeakSkill.phase).toBe('battle');
      expect(afterWeakSkill.battle!.pactFactors.weakness).toBeGreaterThanOrEqual(1);
      const expectedWeakPct = afterWeakSkill.battle!.pactFactors.weakness * 8;

      const vmAfter = projectRunStateToViewModel(afterWeakSkill, { content: CONTENT_PACK });
      expect(vmAfter.battle).not.toBeNull();
      expect(vmAfter.battle!.binding).not.toBeNull();
      expect(vmAfter.battle!.binding!.breakdown.weaknessBonusPct).toBe(expectedWeakPct);

      hud.update(vmAfter, { isPreview: false, battleHudAlpha: 1 });
      expect(factorWeakChip.title).toBe(
        `目标虚弱结契加成（+${expectedWeakPct}%，每层 +8%）；继续施放挂弱技或借破盾遗物叠层可进一步提高 [P] 结契成功率`,
      );
      assertCleanPlayerCopy(factorWeakChip.title, 'real step() post-weakness factorWeakChip.title');
    } finally {
      hud.destroy();
    }
  });
});

// =============================================================================
// 2. [I] Skill Popover Empty Description Fallback Clarity
// =============================================================================

describe('W10-A3: [I] skill popover empty-description fallback clarity', () => {
  it('provides unambiguous clean fallback guidance for back-row and uncastable skills lacking description', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onAttemptPact: vi.fn(),
    });
    try {
      const skills: SkillSlotView[] = [
        {
          id: 'custom_back_ready',
          name: '穿影针',
          keyHint: 'J',
          skillIndex: 0,
          rowTarget: 'back',
          castable: true,
          description: '',
        },
        {
          id: 'custom_blocked_plain',
          name: '蓄雷引',
          keyHint: 'K',
          skillIndex: 1,
          castable: false,
          blockedReason: '冷却剩余 2 回合',
          description: '   ',
        },
        {
          id: 'custom_back_blocked',
          name: '越阵狙',
          keyHint: 'L',
          skillIndex: 2,
          rowTarget: 'back',
          castable: false,
          blockedReason: '需充能 2 点',
          description: null,
        },
      ];
      hud.update(makeBattleVm({ activeSkills: skills }), { isPreview: false, battleHudAlpha: 1 });

      const descEl = activeDom.host.findByClass('nc-skill-pop-desc')!;

      // Slot 0: back-row castable without description
      expect(hud.cycleSkillInspect?.()).toBe(0);
      expect(descEl.textContent).toBe('默认越过前锋直击后排敌兽；按 [Tab] 或点击敌兽可手动指定目标。');
      assertCleanPlayerCopy(descEl.textContent, 'back-row castable empty desc');

      // Slot 1: non-back-row uncastable without description -> must explain uncastable action guidance
      expect(hud.cycleSkillInspect?.()).toBe(1);
      expect(descEl.textContent).toContain('暂不可施放');
      expect(descEl.textContent).not.toBe('施放当前主战夜兽的主动技。');
      assertCleanPlayerCopy(descEl.textContent, 'blocked plain empty desc');

      // Slot 2: back-row uncastable without description -> mentions both back-row and uncastable guidance
      expect(hud.cycleSkillInspect?.()).toBe(2);
      expect(descEl.textContent).toContain('后排');
      expect(descEl.textContent).toContain('暂不可施放');
      assertCleanPlayerCopy(descEl.textContent, 'blocked back-row empty desc');
    } finally {
      hud.destroy();
    }
  });
});

// =============================================================================
// 3. relicAffixBonusDetails Bounded Scan, Prototype Pollution & Separator Hardening
// =============================================================================

describe('W10-B2: relicAffixBonusDetails bounded scan, prototype isolation, and signature collision immunity', () => {
  it('bounds scanning on 1e7 sparse arrays, blocks string Array.prototype[0] & object prototype inheritance, sanitizes control chars, and avoids | / \\u001f collisions', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onAttemptPact: vi.fn(),
    });
    const arrayProto = Array.prototype as unknown as Record<number, unknown>;
    const prevProto0 = Object.getOwnPropertyDescriptor(arrayProto, 0);
    try {
      // Pollute Array.prototype[0] with a string to verify own-property index guard
      Object.defineProperty(arrayProto, 0, {
        value: '「原型污染」+99%',
        configurable: true,
        writable: true,
      });

      // Sparse 1e7 array with valid own entry at [1], out-of-bound entries at [16] and [9_999_999]
      const sparseDetails = new Array<string>(1e7);
      sparseDetails[1] = '「明灯\u001f\u0000印」+6%';
      sparseDetails[16] = '「超限词条」+12%';
      sparseDetails[9_999_999] = '「末尾词条」+1%';

      const t0 = performance.now();
      hud.update(
        makeBattleVm({
          breakdown: {
            basePct: 30,
            weaknessBonusPct: 0,
            sameClanCount: 0,
            sameClanBonusPct: 0,
            hostilityPenaltyPct: 0,
            relicAffixBonusPct: 6,
            relicAffixBonusDetails: sparseDetails,
          },
        }),
        { isPreview: false, battleHudAlpha: 1 },
      );
      const elapsedMs = performance.now() - t0;
      expect(elapsedMs).toBeLessThan(200);

      const bindingFactors = activeDom.host.findByClass('nc-binding-factors')!;
      const factorBonusChip = bindingFactors.children[4]!;
      expect(factorBonusChip.hidden).toBe(false);
      expect(factorBonusChip.title).toBe('遗物与当前主战词条净结契修正（+6%）：「明灯 印」+6%');
      expect(factorBonusChip.title).not.toContain('原型污染');
      expect(factorBonusChip.title).not.toContain('超限词条');
      expect(factorBonusChip.title).not.toContain('末尾词条');
      expect(factorBonusChip.title).not.toMatch(CONTROL_CHAR_RE);

      // Prototype-inherited relicAffixBonusDetails on breakdown MUST be ignored
      const inheritedBreakdown = Object.assign(
        Object.create({
          relicAffixBonusDetails: ['「继承污染」+44%'],
        }),
        {
          basePct: 30,
          weaknessBonusPct: 0,
          sameClanCount: 0,
          sameClanBonusPct: 0,
          hostilityPenaltyPct: 0,
          relicAffixBonusPct: 7,
        },
      );
      hud.update(makeBattleVm({ rawBreakdown: inheritedBreakdown }), {
        isPreview: false,
        battleHudAlpha: 1,
      });
      expect(factorBonusChip.title).toBe('遗物与当前主战词条净结契修正（+7%）');
      expect(factorBonusChip.title).not.toContain('继承污染');

      // Pipe `|` collision check: ['甲|乙', '丙'] vs ['甲', '乙|丙'] at identical net bonusPct
      hud.update(
        makeBattleVm({
          breakdown: {
            basePct: 30,
            weaknessBonusPct: 0,
            sameClanCount: 0,
            sameClanBonusPct: 0,
            hostilityPenaltyPct: 0,
            relicAffixBonusPct: 5,
            relicAffixBonusDetails: ['甲|乙', '丙'],
          },
        }),
        { isPreview: false, battleHudAlpha: 1 },
      );
      expect(factorBonusChip.title).toBe('遗物与当前主战词条净结契修正（+5%）：甲|乙、丙');

      hud.update(
        makeBattleVm({
          breakdown: {
            basePct: 30,
            weaknessBonusPct: 0,
            sameClanCount: 0,
            sameClanBonusPct: 0,
            hostilityPenaltyPct: 0,
            relicAffixBonusPct: 5,
            relicAffixBonusDetails: ['甲', '乙|丙'],
          },
        }),
        { isPreview: false, battleHudAlpha: 1 },
      );
      expect(factorBonusChip.title).toBe('遗物与当前主战词条净结契修正（+5%）：甲、乙|丙');

      // Control char `\u001f` collision check: ['甲\u001f乙', '丙'] vs ['甲', '乙\u001f丙']
      hud.update(
        makeBattleVm({
          breakdown: {
            basePct: 30,
            weaknessBonusPct: 0,
            sameClanCount: 0,
            sameClanBonusPct: 0,
            hostilityPenaltyPct: 0,
            relicAffixBonusPct: 5,
            relicAffixBonusDetails: ['甲\u001f乙', '丙'],
          },
        }),
        { isPreview: false, battleHudAlpha: 1 },
      );
      expect(factorBonusChip.title).toBe('遗物与当前主战词条净结契修正（+5%）：甲 乙、丙');

      hud.update(
        makeBattleVm({
          breakdown: {
            basePct: 30,
            weaknessBonusPct: 0,
            sameClanCount: 0,
            sameClanBonusPct: 0,
            hostilityPenaltyPct: 0,
            relicAffixBonusPct: 5,
            relicAffixBonusDetails: ['甲', '乙\u001f丙'],
          },
        }),
        { isPreview: false, battleHudAlpha: 1 },
      );
      expect(factorBonusChip.title).toBe('遗物与当前主战词条净结契修正（+5%）：甲、乙 丙');

      // [5cb33364 P2-2] When relicAffixBonusPct === 0 (!hasBonus), HUD must skip reading/scanning relicAffixBonusDetails completely
      let detailsGetterReads = 0;
      const zeroBonusBreakdown: Record<string, unknown> = {
        basePct: 30,
        weaknessBonusPct: 0,
        sameClanCount: 0,
        sameClanBonusPct: 0,
        hostilityPenaltyPct: 0,
        relicAffixBonusPct: 0,
      };
      Object.defineProperty(zeroBonusBreakdown, 'relicAffixBonusDetails', {
        enumerable: true,
        configurable: true,
        get() {
          detailsGetterReads += 1;
          return ['不应在零修正时被扫描'];
        },
      });
      hud.update(
        makeBattleVm({ rawBreakdown: zeroBonusBreakdown }),
        { isPreview: false, battleHudAlpha: 1 },
      );
      expect(factorBonusChip.hidden).toBe(true);
      expect(detailsGetterReads).toBe(0);
    } finally {
      if (prevProto0 === undefined) {
        delete arrayProto[0];
      } else {
        Object.defineProperty(arrayProto, 0, prevProto0);
      }
      hud.destroy();
    }
  });
});

// =============================================================================
// 4. Breakdown Numeric Clamping, NaN/Symbol Immunity & Prototype Isolation
// =============================================================================

describe('W10-B3: breakdown bounded integers, Symbol/NaN safety & own-property reads', () => {
  it('clamps 1e25/-1e25 values, survives NaN/Symbol inputs without throwing, and ignores inherited prototype fields', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onAttemptPact: vi.fn(),
    });
    try {
      const bindingFactors = activeDom.host.findByClass('nc-binding-factors')!;
      const [baseChip, weakChip, clanChip, hostChip, bonusChip] = bindingFactors.children;
      const weakText = weakChip!.children[1]!;
      const clanText = clanChip!.children[0]!;
      const hostText = hostChip!.children[1]!;

      // 1. Extreme 1e25 / -1e25 values must be clamped cleanly (zero scientific notation)
      hud.update(
        makeBattleVm({
          binding: {
            bondConditionLabel: null,
            bondConditionProgress: null,
            effectiveHostility: 1e25,
          },
          breakdown: {
            basePct: 1e25,
            weaknessBonusPct: 1e25,
            sameClanCount: 1e25,
            sameClanBonusPct: -1e25,
            hostilityPenaltyPct: 1e25,
            floorHostility: 1e25,
            targetHostility: 1e25,
            relicAffixBonusPct: 1e25,
          },
        }),
        { isPreview: false, battleHudAlpha: 1 },
      );

      expect(baseChip!.hidden).toBe(false);
      expect(baseChip!.textContent).toBe('基础 999%');
      expect(weakText.textContent).toBe('▲ 虚弱 +999%');
      expect(clanText.textContent).toBe('▲ 同族×9 -999%');
      expect(hostText.textContent).toBe('▼ 敌意 -999%');
      expect(hostChip!.title).toContain('综合敌意 9999');
      expect(hostChip!.title).toContain('目标单体敌意 9999');
      expect(hostChip!.title).toContain('本层敌意 9999');
      expect(bonusChip!.textContent).toBe('▲ 契修 +999%');
      for (const chip of [baseChip!, weakChip!, clanChip!, hostChip!, bonusChip!]) {
        expect(chip.textContent).not.toMatch(/e\+/i);
        expect(chip.title).not.toMatch(/e\+/i);
      }

      // 2. Symbol & NaN values must never throw or leak NaN/Symbol strings
      const sym = Symbol('evil_num');
      expect(() =>
        hud.update(
          makeBattleVm({
            binding: {
              bondConditionLabel: null,
              bondConditionProgress: null,
              effectiveHostility: sym as unknown as number,
            },
            rawBreakdown: {
              basePct: sym,
              weaknessBonusPct: sym,
              sameClanCount: Number.NaN,
              sameClanBonusPct: Number.POSITIVE_INFINITY,
              hostilityPenaltyPct: sym,
              floorHostility: sym,
              targetHostility: Number.NaN,
              relicAffixBonusPct: sym,
            },
          }),
          { isPreview: false, battleHudAlpha: 1 },
        ),
      ).not.toThrow();

      expect(baseChip!.hidden).toBe(true);
      expect(weakText.textContent).toBe('▲ 虚弱 +0%');
      expect(clanText.textContent).toBe('▲ 同族×0 +0%');
      expect(hostText.textContent).toBe('▼ 敌意 -0%');
      expect(bonusChip!.hidden).toBe(true);
      for (const chip of [baseChip!, weakChip!, clanChip!, hostChip!, bonusChip!]) {
        expect(chip.textContent).not.toContain('NaN');
        expect(chip.title).not.toContain('NaN');
        expect(chip.title).not.toContain('Symbol');
      }

      // 3. Prototype-inherited breakdown fields must all be ignored
      const protoBreakdown = Object.create({
        basePct: 77,
        weaknessBonusPct: 32,
        sameClanCount: 3,
        sameClanBonusPct: 24,
        hostilityPenaltyPct: 45,
        floorHostility: 30,
        targetHostility: 40,
        relicAffixBonusPct: 22,
        relicAffixBonusDetails: ['「原型漏出」+22%'],
      });
      hud.update(
        makeBattleVm({
          binding: {
            bondConditionLabel: null,
            bondConditionProgress: null,
            effectiveHostility: undefined,
          },
          rawBreakdown: protoBreakdown,
        }),
        { isPreview: false, battleHudAlpha: 1 },
      );

      expect(baseChip!.hidden).toBe(true);
      expect(weakText.textContent).toBe('▲ 虚弱 +0%');
      expect(clanText.textContent).toBe('▲ 同族×0 +0%');
      expect(hostText.textContent).toBe('▼ 敌意 -0%');
      expect(hostChip!.title).not.toContain('目标单体敌意 40');
      expect(hostChip!.title).not.toContain('本层敌意 30');
      expect(bonusChip!.hidden).toBe(true);

      // 4. [5cb33364 P2-3] Object.create(null) breakdown works identically to a plain object without throwing
      const nullProtoBreakdown = Object.create(null) as Record<string, unknown>;
      nullProtoBreakdown.basePct = 28;
      nullProtoBreakdown.weaknessBonusPct = 8;
      nullProtoBreakdown.sameClanCount = 1;
      nullProtoBreakdown.sameClanBonusPct = 8;
      nullProtoBreakdown.hostilityPenaltyPct = 4;
      nullProtoBreakdown.floorHostility = 3;
      nullProtoBreakdown.targetHostility = 5;
      nullProtoBreakdown.relicAffixBonusPct = 6;
      nullProtoBreakdown.relicAffixBonusDetails = ['「无原型遗物」+6%'];

      expect(() =>
        hud.update(
          makeBattleVm({
            binding: {
              bondConditionLabel: null,
              bondConditionProgress: null,
              effectiveHostility: 8,
            },
            rawBreakdown: nullProtoBreakdown,
          }),
          { isPreview: false, battleHudAlpha: 1 },
        ),
      ).not.toThrow();
      expect(baseChip!.hidden).toBe(false);
      expect(baseChip!.textContent).toBe('基础 28%');
      expect(weakText.textContent).toBe('▲ 虚弱 +8%');
      expect(clanText.textContent).toBe('▲ 同族×1 +8%');
      expect(hostText.textContent).toBe('▼ 敌意 -4%');
      expect(bonusChip!.hidden).toBe(false);
      expect(bonusChip!.textContent).toBe('▲ 契修 +6%');
      expect(bonusChip!.title).toBe('遗物与当前主战词条净结契修正（+6%）：「无原型遗物」+6%');
    } finally {
      hud.destroy();
    }
  });
});

// =============================================================================
// 5. syncSkillPopover & skillSlotRefs Hardening (Symbol, Prototype, CSS Injection, Signature Collisions)
// =============================================================================

describe('W10-B4: syncSkillPopover and skillSlotRefs Symbol, prototype, CSS-injection & signature-collision hardening', () => {
  it('survives Symbol fields, isolates prototype properties, validates skillIndex, and blocks matchupTone CSS class injection', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onAttemptPact: vi.fn(),
    });
    try {
      const sym = Symbol('bad_skill_field');
      const symbolSkill = {
        id: sym,
        name: sym,
        keyHint: sym,
        skillIndex: sym,
        costTag: sym,
        castable: true,
        blockedReason: sym,
        description: sym,
        rowTarget: 'back',
        impactPreview: {
          targetSummary: sym,
          matchupTag: sym,
          matchupTone: sym,
          effectSummary: sym,
        },
      } as unknown as SkillSlotView;

      const protoSkill = Object.assign(
        Object.create({
          id: 'basic_strike',
          name: '原型技名',
          keyHint: 'Z',
          skillIndex: 9,
          costTag: '充能9',
          castable: false,
          blockedReason: '原型封锁',
          description: '原型描述',
          rowTarget: 'back',
          impactPreview: {
            targetSummary: '原型目标',
            matchupTag: '原型克制',
            matchupTone: 'advantage',
            effectSummary: '原型伤害',
          },
        }),
        {
          skillIndex: -3, // invalid negative skillIndex -> must fall back to slot index 1
        },
      ) as unknown as SkillSlotView;

      const cssInjectionSkill: SkillSlotView = {
        id: 'basic_strike',
        name: '探影击',
        keyHint: 'L',
        skillIndex: 1.5, // non-integer -> must fall back to slot index 2
        castable: true,
        description: '验证克制样式白名单。',
        impactPreview: {
          targetSummary: '前排·镇碑兽',
          matchupTag: '五行顺克',
          matchupTone: 'advantage evil-cls injected' as unknown as SkillMatchupTone,
          effectSummary: '预计造成 18 伤害',
        },
      };

      expect(() =>
        hud.update(
          makeBattleVm({
            activeSkills: [symbolSkill, protoSkill, cssInjectionSkill],
          }),
          { isPreview: false, battleHudAlpha: 1 },
        ),
      ).not.toThrow();

      const skillSlots = activeDom.host.findAllByClass('nc-skill-slot');
      const btn0 = skillSlots[0]!.children[0]!;
      const btn1 = skillSlots[1]!.children[0]!;
      const btn2 = skillSlots[2]!.children[0]!;

      // [14c9c972 P2-1] Slot 0: Symbol keyHint/name/skillIndex fall back to real skill key [J] (NOT party-switch [1])
      expect(btn0.textContent).toBe('[J] 秘技·后');
      expect(btn0.dataset.skillIndex).toBe('0');
      expect(btn0.title).not.toContain('Symbol');

      // [14c9c972 P2-1] Slot 1: Inherited prototype fields never leak; key falls back to [K] & negative skillIndex to '1'
      expect(btn1.textContent).toBe('[K] 秘技');
      expect(btn1.disabled).toBe(false);
      expect(btn1.dataset.skillIndex).toBe('1');
      expect(btn1.title).not.toContain('原型');

      // Slot 2: Float skillIndex falls back to '2'
      expect(btn2.textContent).toBe('[L] 探影击');
      expect(btn2.dataset.skillIndex).toBe('2');

      // Cycle [I] popover across all 3 slots without throwing
      const popTitle = activeDom.host.findByClass('nc-skill-pop-title')!;
      const popStatus = activeDom.host.findByClass('nc-skill-pop-status')!;
      const popDesc = activeDom.host.findByClass('nc-skill-pop-desc')!;
      const popImpact = activeDom.host.findByClass('nc-skill-popover-impact')!;
      const popMatchup = activeDom.host.findByClass('nc-skill-impact-matchup')!;
      const skillPopover = activeDom.host.findByClass('nc-skill-popover')!;

      expect(() => hud.cycleSkillInspect?.()).not.toThrow();
      expect(popTitle.textContent).toBe('[J] 秘技');
      expect(popTitle.textContent).not.toContain('Symbol');
      // [14c9c972 P2-3] All-Symbol impactPreview yields zero content -> impact strip MUST stay hidden
      expect(popImpact.hidden).toBe(true);
      expect(skillPopover.classList.contains('nc-skill-popover--has-impact')).toBe(false);

      expect(() => hud.cycleSkillInspect?.()).not.toThrow();
      expect(popTitle.textContent).toBe('[K] 秘技');
      expect(popStatus.hidden).toBe(true);
      expect(popImpact.hidden).toBe(true);
      expect(skillPopover.classList.contains('nc-skill-popover--has-impact')).toBe(false);
      expect(popDesc.textContent).not.toContain('原型');

      // Slot 2: matchupTone CSS class injection blocked and downgraded to neutral
      expect(() => hud.cycleSkillInspect?.()).not.toThrow();
      expect(popMatchup.hidden).toBe(false);
      expect(popMatchup.className).toBe('nc-skill-impact-matchup nc-skill-impact-matchup--neutral');
      expect(popMatchup.className).not.toContain('evil-cls');
      expect(popMatchup.className).not.toContain('injected');
      expect(popMatchup.textContent).toBe('◆ 五行顺克');

      // Also verify Symbol in rowTarget itself & 1e25 skillIndex both sanitize cleanly
      expect(() =>
        hud.update(
          makeBattleVm({
            activeSkills: [
              {
                ...symbolSkill,
                rowTarget: sym as unknown as 'front',
                skillIndex: 1e25,
              },
            ],
          }),
          { isPreview: false, battleHudAlpha: 1 },
        ),
      ).not.toThrow();
      expect(btn0.textContent).toBe('[J] 秘技');
      expect(btn0.dataset.skillIndex).toBe('0');
    } finally {
      hud.destroy();
    }
  });

  it('prevents | and \\u001f / \\u0000 signature collisions in both syncSkillPopover and skillSlotRefs, and keeps 0 steady-frame DOM writes', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onAttemptPact: vi.fn(),
    });
    try {
      // 1. Pipe `|` collision in popover (id + keyHint & impactPreview fields)
      const skillPipeA: SkillSlotView = {
        id: 'sk|a',
        keyHint: 'b',
        name: '回声刺',
        skillIndex: 0,
        castable: true,
        description: '测试签名边界。',
        impactPreview: {
          targetSummary: '前排|甲',
          matchupTag: '克制',
          matchupTone: 'advantage',
          effectSummary: '伤 12',
        },
      };
      const skillPipeB: SkillSlotView = {
        id: 'sk',
        keyHint: 'a|b',
        name: '回声刺',
        skillIndex: 0,
        castable: true,
        description: '测试签名边界。',
        impactPreview: {
          targetSummary: '前排',
          matchupTag: '甲|克制',
          matchupTone: 'advantage',
          effectSummary: '伤 12',
        },
      };

      hud.update(makeBattleVm({ activeSkills: [skillPipeA] }), { isPreview: false, battleHudAlpha: 1 });
      expect(hud.cycleSkillInspect?.()).toBe(0);

      const popTitle = activeDom.host.findByClass('nc-skill-pop-title')!;
      const popTarget = activeDom.host.findByClass('nc-skill-impact-target')!;
      const popMatchup = activeDom.host.findByClass('nc-skill-impact-matchup')!;
      const btn0 = activeDom.host.findAllByClass('nc-skill-slot')[0]!.children[0]!;

      expect(popTitle.textContent).toBe('[b] 回声刺');
      expect(popTarget.textContent).toBe('前排|甲');
      expect(popMatchup.textContent).toBe('▲ 克制');
      expect(popMatchup.className).toBe('nc-skill-impact-matchup nc-skill-impact-matchup--advantage');

      // Switching from skillPipeA -> skillPipeB MUST invalidate nextPopKey & update DOM!
      hud.update(makeBattleVm({ activeSkills: [skillPipeB] }), { isPreview: false, battleHudAlpha: 1 });
      expect(popTitle.textContent).toBe('[a|b] 回声刺');
      expect(popTarget.textContent).toBe('前排');
      expect(popMatchup.textContent).toBe('▲ 甲|克制');

      // 2. Control char `\u001f` and `\u0000` collision in skillSlotRefs & popover
      const skillCtrlA: SkillSlotView = {
        id: 'basic_strike',
        keyHint: 'J\u001f1',
        name: '斩',
        skillIndex: 0,
        castable: true,
        description: '描述\u0000甲',
        impactPreview: {
          targetSummary: '目标\u001f一',
          matchupTag: '顺克',
          matchupTone: 'disadvantage',
          effectSummary: '伤 9',
        },
      };
      const skillCtrlB: SkillSlotView = {
        id: 'basic_strike',
        keyHint: 'J',
        name: '1\u001f斩',
        skillIndex: 0,
        castable: true,
        description: '描述\u0000甲',
        impactPreview: {
          targetSummary: '目标',
          matchupTag: '一\u001f顺克',
          matchupTone: 'disadvantage',
          effectSummary: '伤 9',
        },
      };

      hud.update(makeBattleVm({ activeSkills: [skillCtrlA] }), { isPreview: false, battleHudAlpha: 1 });
      expect(btn0.textContent).toBe('[J 1] 斩');
      expect(popTitle.textContent).toBe('[J 1] 斩');
      expect(popTarget.textContent).toBe('目标 一');
      expect(popMatchup.className).toBe('nc-skill-impact-matchup nc-skill-impact-matchup--disadvantage');
      expect(btn0.textContent).not.toMatch(CONTROL_CHAR_RE);
      expect(btn0.title).not.toMatch(CONTROL_CHAR_RE);

      const vmCtrlB = makeBattleVm({ activeSkills: [skillCtrlB] });
      hud.update(vmCtrlB, { isPreview: false, battleHudAlpha: 1 });
      expect(btn0.textContent).toBe('[J] 1 斩');
      expect(popTitle.textContent).toBe('[J] 1 斩');
      expect(popTarget.textContent).toBe('目标');
      expect(popMatchup.textContent).toBe('▼ 一 顺克');

      // 3. Repeated identical update -> strictly 0 DOM mutations!
      activeDom.counters.reset();
      hud.update(vmCtrlB, { isPreview: false, battleHudAlpha: 1 });
      expect(
        activeDom.counters.total,
        `Unexpected steady-frame HUD mutations: ${activeDom.counters.ops.join(', ')}`,
      ).toBe(0);
    } finally {
      hud.destroy();
    }
  });

  it('[5cb33364 P2-3] supports Object.create(null) skills, bounds sparse 1e7 activeSkills, and ignores object Array.prototype[0] pollution', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onAttemptPact: vi.fn(),
    });
    const arrayProto = Array.prototype as unknown as Record<number, unknown>;
    const prevProto0 = Object.getOwnPropertyDescriptor(arrayProto, 0);
    try {
      // Pollute Array.prototype[0] with an object-typed fake back-row skill
      Object.defineProperty(arrayProto, 0, {
        value: {
          id: 'proto_skill',
          name: '原型偷渡技',
          keyHint: 'Z',
          skillIndex: 0,
          castable: true,
          rowTarget: 'back',
          description: '不应从 Array.prototype[0] 读出',
        },
        configurable: true,
        writable: true,
        enumerable: false,
      });

      // Sparse 1e7 activeSkills with slot 0 as a hole and slot 1 as an Object.create(null) skill
      const sparseSkills = new Array<SkillSlotView>(1e7);
      const nullProtoSkill = Object.create(null) as Record<string, unknown>;
      nullProtoSkill.id = 'null_proto_skill';
      nullProtoSkill.name = '空原型震击';
      nullProtoSkill.keyHint = 'K';
      nullProtoSkill.skillIndex = 1;
      nullProtoSkill.castable = true;
      nullProtoSkill.rowTarget = 'front';
      nullProtoSkill.description = '无原型链技能正常渲染。';
      sparseSkills[1] = nullProtoSkill as unknown as SkillSlotView;

      const t0 = performance.now();
      expect(() =>
        hud.update(
          makeBattleVm({ activeSkills: sparseSkills }),
          { isPreview: false, battleHudAlpha: 1 },
        ),
      ).not.toThrow();
      const elapsedMs = performance.now() - t0;
      expect(elapsedMs).toBeLessThan(200);

      const skillSlots = activeDom.host.findAllByClass('nc-skill-slot');
      const btn0 = skillSlots[0]!.children[0]!;
      const btn1 = skillSlots[1]!.children[0]!;

      // Slot 0 hole must NOT inherit Array.prototype[0] ('原型偷渡技' or '·后')
      expect(btn0.textContent).not.toContain('原型偷渡技');
      expect(btn0.textContent).not.toContain('·后');
      // Slot 1 null-prototype skill renders cleanly
      expect(btn1.textContent).toBe('[K] 空原型震击');
      expect(btn1.dataset.skillIndex).toBe('1');
      expect(hud.cycleSkillInspect?.()).toBe(1);
      const popTitle = activeDom.host.findByClass('nc-skill-pop-title')!;
      const popDesc = activeDom.host.findByClass('nc-skill-pop-desc')!;
      expect(popTitle.textContent).toBe('[K] 空原型震击');
      expect(popDesc.textContent).toBe('无原型链技能正常渲染。');
    } finally {
      if (prevProto0 === undefined) {
        delete arrayProto[0];
      } else {
        Object.defineProperty(arrayProto, 0, prevProto0);
      }
      hud.destroy();
    }
  });
});

// =============================================================================
// 6. Source Redline Guard (src/ui/hud.ts)
// =============================================================================

describe('W10 Redline Guard: src/ui/hud.ts', () => {
  it('enforces zero forbidden terms, zero modern slang, zero false Option B HP claims, zero JSON.stringify, zero Math.random, and zero Western star ★', () => {
    const hudSrc = fs.readFileSync(path.resolve(WORKTREE_ROOT, 'src/ui/hud.ts'), 'utf8');
    expect(findForbiddenTerm(hudSrc), 'src/ui/hud.ts forbidden term').toBeNull();
    expect(hudSrc, 'src/ui/hud.ts modern slang').not.toMatch(SLANG_RE);
    for (const phrase of FALSE_HP_PACT_CLAIMS) {
      expect(hudSrc, `src/ui/hud.ts false Option B HP claim "${phrase}"`).not.toContain(phrase);
    }
    expect(hudSrc, 'src/ui/hud.ts JSON.stringify').not.toContain('JSON.stringify');
    expect(hudSrc, 'src/ui/hud.ts Math.random').not.toMatch(/\bMath\.random\b/);
    expect(hudSrc, 'src/ui/hud.ts Western star ★').not.toContain('★');
  });
});

// =============================================================================
// 7. W16: Battle Binding Header Beginner Tooltips (Enrage, Pact Attempts, Turn)
// =============================================================================

describe('W16: Battle binding header beginner tooltips (enrage, pact attempts, battle turn)', () => {
  it('updates bindingEnragePill, bindingChanceWrap, and bindingTurnTag tooltips accurately across enrage/attempts/turn transitions with 0 steady-frame writes', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    try {
      const enragePill = activeDom.host.findByClass('nc-enrage-pill')!;
      const chanceWrap = activeDom.host.findByClass('nc-binding-chance')!;
      const bindingTargetWrap = activeDom.host.findByClass('nc-binding-target')!;
      const turnTag = bindingTargetWrap.findByClass('nc-meta-pill')!;
      expect(enragePill).not.toBeNull();
      expect(chanceWrap).not.toBeNull();
      expect(turnTag).not.toBeNull();

      // 1. Turn 1, enrageStacks=0, attemptsRemaining=2/2
      const vm1 = makeBattleVm({
        battle: { turn: 1 },
        binding: {
          chancePct: 45,
          enrageStacks: 0,
          attemptsRemaining: 2,
          maxAttempts: 2,
        },
      });
      hud.update(vm1, { isPreview: false, battleHudAlpha: 1 });

      expect(enragePill.hidden).toBe(true);
      expect(enragePill.title).toBe('');
      expect(enragePill.getAttribute('aria-label')).toBeNull();

      expect(chanceWrap.title).toContain('45%');
      expect(chanceWrap.title).toContain('2/2');
      expect(chanceWrap.title).toContain('激怒');
      expect(chanceWrap.title).toContain('[P]');
      expect(chanceWrap.getAttribute('aria-label')).toBe(chanceWrap.title);
      assertCleanPlayerCopy(chanceWrap.title, 'W16 chanceWrap 2/2');

      expect(turnTag.title).toContain('第 1 回合');
      expect(turnTag.title).toContain('同速我方先动');
      expect(turnTag.title).toContain('[J/K/L]');
      expect(turnTag.getAttribute('aria-label')).toBe(turnTag.title);
      assertCleanPlayerCopy(turnTag.title, 'W16 turnTag turn 1');

      // 2. Enrage rises 0 -> 1 -> 2, turn advances 1 -> 3, attempts drops 2 -> 0
      const vmEnraged1 = makeBattleVm({
        battle: { turn: 2 },
        binding: {
          chancePct: 35,
          enrageStacks: 1,
          attemptsRemaining: 1,
          maxAttempts: 2,
        },
      });
      hud.update(vmEnraged1, { isPreview: false, battleHudAlpha: 1 });
      expect(enragePill.hidden).toBe(false);
      expect(enragePill.textContent).toBe('▲ 激怒×1');
      expect(enragePill.title).toContain('×1');
      expect(enragePill.title).toContain('+25%');
      expect(enragePill.title).toContain('+15%');
      expect(enragePill.title).toContain('自身敌意 +15');
      expect(enragePill.title).toContain('本层敌意 +5');
      expect(enragePill.getAttribute('aria-label')).toBe(enragePill.title);
      assertCleanPlayerCopy(enragePill.title, 'W16 enragePill x1');

      const vmExhausted = makeBattleVm({
        battle: { turn: 3 },
        binding: {
          chancePct: 25,
          enrageStacks: 2,
          attemptsRemaining: 0,
          maxAttempts: 2,
        },
      });
      hud.update(vmExhausted, { isPreview: false, battleHudAlpha: 1 });
      expect(enragePill.textContent).toBe('▲ 激怒×2');
      expect(enragePill.title).toContain('×2');
      expect(chanceWrap.title).toContain('已耗尽');
      expect(chanceWrap.title).toContain('0/2');
      expect(chanceWrap.title).not.toContain('撤退');
      expect(chanceWrap.getAttribute('aria-label')).toBe(chanceWrap.title);
      assertCleanPlayerCopy(chanceWrap.title, 'W16 chanceWrap exhausted');
      expect(turnTag.title).toContain('第 3 回合');

      // 3. Steady battle frame -> strictly 0 DOM mutations
      activeDom.counters.reset();
      hud.update(vmExhausted, { isPreview: false, battleHudAlpha: 1 });
      expect(
        activeDom.counters.total,
        `W16 steady battle writes: ${activeDom.counters.ops.join(', ')}`,
      ).toBe(0);

      // 4. Omitted attemptsRemaining/maxAttempts -> general chance tooltip, enrage -> 0 clears tooltip
      const vmOmitted = makeBattleVm({
        battle: { turn: 4 },
        binding: {
          chancePct: 60,
          enrageStacks: 0,
          attemptsRemaining: undefined,
          maxAttempts: undefined,
        },
      });
      hud.update(vmOmitted, { isPreview: false, battleHudAlpha: 1 });
      expect(enragePill.hidden).toBe(true);
      expect(enragePill.title).toBe('');
      expect(enragePill.getAttribute('aria-label')).toBeNull();
      expect(chanceWrap.title).toContain('60%');
      expect(chanceWrap.title).toContain('+8%');
      assertCleanPlayerCopy(chanceWrap.title, 'W16 chanceWrap omitted attempts');

      // 5. Re-enrage then exit battle -> enragePill tooltip clears cleanly and steady explore does 0 writes
      hud.update(vmEnraged1, { isPreview: false, battleHudAlpha: 1 });
      expect(enragePill.title).toContain('×1');
      const exploreVm: UiViewModel = { ...vmEnraged1, phase: 'explore', battle: null };
      hud.update(exploreVm, { isPreview: false, battleHudAlpha: 0 });
      expect(enragePill.hidden).toBe(true);
      expect(enragePill.title).toBe('');
      expect(enragePill.getAttribute('aria-label')).toBeNull();

      activeDom.counters.reset();
      hud.update(exploreVm, { isPreview: false, battleHudAlpha: 0 });
      expect(
        activeDom.counters.total,
        `W16 steady post-battle explore writes: ${activeDom.counters.ops.join(', ')}`,
      ).toBe(0);
    } finally {
      hud.destroy();
    }
  });

  it('hardens W16 binding header tooltips against prototype inheritance, Object.create(null), Symbol, NaN, -0, and 1e25 extremes', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    try {
      const baseVm = makeBattleVm({});
      const enragePill = activeDom.host.findByClass('nc-enrage-pill')!;
      const chanceWrap = activeDom.host.findByClass('nc-binding-chance')!;
      const bindingTargetWrap = activeDom.host.findByClass('nc-binding-target')!;
      const turnTag = bindingTargetWrap.findByClass('nc-meta-pill')!;

      // 1. Prototype-inherited enrageStacks/attempts/turn must NOT leak
      const protoBinding = Object.assign(
        Object.create({
          enrageStacks: 9,
          attemptsRemaining: 1,
          maxAttempts: 5,
          chancePct: 88,
        }),
        {
          ...baseVm.battle!.binding!,
        },
      ) as Record<string, unknown>;
      delete protoBinding.enrageStacks;
      delete protoBinding.attemptsRemaining;
      delete protoBinding.maxAttempts;
      delete protoBinding.chancePct;

      const protoBattle = Object.assign(Object.create({ turn: 99, enemyEnrageStacks: 7 }), {
        ...baseVm.battle!,
        binding: protoBinding,
      }) as Record<string, unknown>;
      delete protoBattle.turn;
      delete protoBattle.enemyEnrageStacks;

      hud.update(
        { ...baseVm, battle: protoBattle as unknown as BattleView },
        { isPreview: false, battleHudAlpha: 1 },
      );
      expect(enragePill.hidden).toBe(true);
      expect(enragePill.title).toBe('');
      expect(turnTag.title).toContain('第 1 回合');
      expect(turnTag.title).not.toContain('99');
      expect(chanceWrap.title).toContain('0%');
      expect(chanceWrap.title).not.toContain('88%');
      expect(chanceWrap.title).not.toContain('1/5');

      // 2. Object.create(null) + actual -0 + Symbol + NaN + 1e25 extremes must not throw, leak, or fabricate 0/1 exhaustion
      const sym = Symbol('hostile');
      const chanceLabel = chanceWrap.children[0]!;
      const extremeBinding = Object.create(null) as Record<string, unknown>;
      Object.assign(extremeBinding, baseVm.battle!.binding!, {
        chancePct: 1e25,
        enrageStacks: 1e25,
        attemptsRemaining: -0,
        maxAttempts: sym,
      });
      const extremeBattle = Object.create(null) as Record<string, unknown>;
      Object.assign(extremeBattle, baseVm.battle!, {
        turn: Number.NaN,
        binding: extremeBinding,
      });

      expect(() =>
        hud.update(
          { ...baseVm, battle: extremeBattle as unknown as BattleView },
          { isPreview: false, battleHudAlpha: 1 },
        ),
      ).not.toThrow();

      expect(enragePill.hidden).toBe(false);
      expect(enragePill.title).not.toContain('-0');
      expect(enragePill.title).toContain('已耗尽');
      assertCleanPlayerCopy(enragePill.title, 'W16 extreme enragePill');
      expect(chanceLabel.textContent).toBe('结契成功率');
      expect(chanceWrap.title).not.toContain('-0');
      expect(chanceWrap.title).not.toContain('0/1');
      // [a052f519 P2-1] attemptsRemaining: -0 (valid 0) with malformed maxAttempts: Symbol aligns with
      // attemptsExhausted / enragePill / pactBtn (exhausted) without fabricating a 0/1 denominator
      expect(chanceWrap.title).toContain('已耗尽');
      assertCleanPlayerCopy(chanceWrap.title, 'W16 extreme chanceWrap');
      expect(turnTag.title).toContain('第 1 回合');
      assertCleanPlayerCopy(turnTag.title, 'W16 extreme turnTag');
    } finally {
      hud.destroy();
    }
  });

  it('[a63ecdd9 Part 2 #3 P1, #4b P2 & Part 1 P2-1] rejects NaN/Symbol attempts without disabling [P], aligns exhausted enrage tooltip, and survives minimal mock DOM with undefined title', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onAttemptPact: vi.fn(),
    });
    try {
      const enragePill = activeDom.host.findByClass('nc-enrage-pill')!;
      const chanceWrap = activeDom.host.findByClass('nc-binding-chance')!;
      const chanceLabel = chanceWrap.children[0]!;
      const pactBtn = activeDom.host.findByClass('nc-battle-action-btn--pact')!;
      expect(pactBtn).not.toBeNull();

      // 1. [Part 1 P2-1] Simulate minimal mock DOM where el.title starts as `undefined` (no own/proto string)
      Object.defineProperty(enragePill, 'title', {
        value: undefined,
        writable: true,
        configurable: true,
      });
      const exploreVm = { ...makeBattleVm({}), phase: 'explore' as const, battle: null };
      expect(() => hud.update(exploreVm, { isPreview: false, battleHudAlpha: 0 })).not.toThrow();
      expect(() =>
        hud.update(
          makeBattleVm({ binding: { enrageStacks: 0, attemptsRemaining: 2, maxAttempts: 2 } }),
          { isPreview: false, battleHudAlpha: 1 },
        ),
      ).not.toThrow();
      // Rising enrage sets tooltip; dropping to 0 & leaving battle clears it cleanly
      hud.update(
        makeBattleVm({ binding: { enrageStacks: 2, attemptsRemaining: 1, maxAttempts: 3 } }),
        { isPreview: false, battleHudAlpha: 1 },
      );
      expect(enragePill.hidden).toBe(false);
      expect(enragePill.title).toContain('×2');
      expect(enragePill.title).toContain('按 [P]');
      hud.update(
        makeBattleVm({ binding: { enrageStacks: 0, attemptsRemaining: 1, maxAttempts: 3 } }),
        { isPreview: false, battleHudAlpha: 1 },
      );
      expect(enragePill.hidden).toBe(true);
      expect(enragePill.title).toBe('');
      expect(enragePill.getAttribute('aria-label')).toBeNull();

      // 2. [Part 2 #3 P1] NaN / Infinity / Symbol attemptsRemaining or maxAttempts must NOT fabricate 0/3 or disable [P]
      for (const badRem of [Number.NaN, Number.POSITIVE_INFINITY, Symbol('bad') as unknown as number]) {
        const vmBadRem = makeBattleVm({
          binding: {
            chancePct: 50,
            enrageStacks: 1,
            attemptsRemaining: badRem,
            maxAttempts: 3,
          },
        });
        expect(() => hud.update(vmBadRem, { isPreview: false, battleHudAlpha: 1 })).not.toThrow();
        expect(chanceLabel.textContent).toBe('结契成功率');
        expect(chanceWrap.title).not.toContain('已耗尽');
        expect(chanceWrap.title).not.toContain('0/3');
        expect(pactBtn.disabled).toBe(false);
      }

      // 3. [Part 2 #4b P2] When attempts are genuinely exhausted (0/3) and enrageStacks > 0,
      //    bindingEnragePill.title must NOT instruct player to press disabled [P]
      hud.update(
        makeBattleVm({
          binding: {
            chancePct: 30,
            enrageStacks: 2,
            attemptsRemaining: 1,
            maxAttempts: 3,
          },
        }),
        { isPreview: false, battleHudAlpha: 1 },
      );
      expect(enragePill.title).toContain('按 [P]');
      expect(pactBtn.disabled).toBe(false);

      hud.update(
        makeBattleVm({
          binding: {
            chancePct: 25,
            enrageStacks: 2,
            attemptsRemaining: 0,
            maxAttempts: 3,
          },
        }),
        { isPreview: false, battleHudAlpha: 1 },
      );
      expect(pactBtn.disabled).toBe(true);
      expect(enragePill.title).toContain('×2');
      expect(enragePill.title).toContain('已耗尽');
      expect(enragePill.title).not.toContain('[P]');
      assertCleanPlayerCopy(enragePill.title, 'W16 exhausted enragePill');

      // 4. [d47222b2 P2-1] When pact attempts are exhausted (0/3), factorWeakChip.title MUST NOT instruct pressing disabled [P]
      //    and must honestly explain weakness combat damage debuff (-7%/stack, cap -35% per damage.ts:18-19)
      const weakChip = activeDom.host.findByClass('nc-binding-factors')!.children[1]!;
      for (const weakPct of [40, 16, 0]) {
        hud.update(
          makeBattleVm({
            binding: {
              chancePct: 25,
              enrageStacks: 2,
              attemptsRemaining: 1,
              maxAttempts: 3,
            },
            breakdown: {
              basePct: 30,
              weaknessBonusPct: weakPct,
              sameClanCount: 0,
              sameClanBonusPct: 0,
              hostilityPenaltyPct: 0,
            },
          }),
          { isPreview: false, battleHudAlpha: 1 },
        );
        expect(weakChip.title).toContain('[P]');

        hud.update(
          makeBattleVm({
            binding: {
              chancePct: 25,
              enrageStacks: 2,
              attemptsRemaining: 0,
              maxAttempts: 3,
            },
            breakdown: {
              basePct: 30,
              weaknessBonusPct: weakPct,
              sameClanCount: 0,
              sameClanBonusPct: 0,
              hostilityPenaltyPct: 0,
            },
          }),
          { isPreview: false, battleHudAlpha: 1 },
        );
        expect(weakChip.title).toContain('已耗尽');
        expect(weakChip.title).toContain('-7%');
        expect(weakChip.title).toContain('-35%');
        expect(weakChip.title).not.toContain('[P]');
        expect(weakChip.getAttribute('aria-label')).toBe(weakChip.title);
        assertCleanPlayerCopy(weakChip.title, `d47222b2 P2-1 exhausted weakChip (${weakPct}%)`);
      }
    } finally {
      hud.destroy();
    }
  });
});
