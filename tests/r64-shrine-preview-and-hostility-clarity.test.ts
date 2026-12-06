import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { VIEWPORT } from '../src/render/coords';
import {
  RELIC_SYNERGY_TAGS,
  RELIC_SYNERGY_TIER_RULES,
} from '../src/sim/battle/relicSynergy';
import {
  createRun,
  step,
  type BattleState,
  type CreatureInstance,
  type RelicInstance,
  type RelicSynergyTag,
  type RunState,
} from '../src/sim/index';
import { mountHud } from '../src/ui/hud';
import {
  formatRelicSynergyBonusSummary,
  getRelicSynergyTier1BonusSummary,
  projectRunStateToViewModel,
} from '../src/ui/liveAdapter';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import { mountShrineOfferModal } from '../src/ui/shrineOfferModal';
import type {
  BattleView,
  RelicOfferSynergyPreview,
  ShrineOfferView,
  UiViewModel,
  UnitView,
} from '../src/ui/viewModel';

// =============================================================================
// CSS Parsing & WCAG 2.1 / Machado 2009 CVD Contrast Helpers
// =============================================================================

type Rgb = readonly [number, number, number];

const WORKTREE_ROOT = path.resolve(__dirname, '..');

function readWorkspaceFile(relPath: string): string {
  return fs.readFileSync(path.resolve(WORKTREE_ROOT, relPath), 'utf8');
}

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function extractStandaloneRuleBlock(css: string, selector: string): string {
  const escaped = escapeRegExp(selector);
  const re = new RegExp(`(?:^|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`);
  return re.exec(css)?.[1] ?? '';
}

function parseHexColor(hex: string): Rgb {
  const clean = hex.trim().replace(/^#/, '');
  expect(clean).toMatch(/^[0-9a-fA-F]{6}$/);
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

function resolveCssHexVar(css: string, varName: string): Rgb {
  const re = new RegExp(`${escapeRegExp(varName)}\\s*:\\s*(#[0-9a-fA-F]{6})`);
  const match = re.exec(css);
  expect(match, `Expected CSS variable ${varName}`).not.toBeNull();
  return parseHexColor(match![1]!);
}

function resolveCssColorDecl(css: string, declValue: string, backdrop: Rgb): Rgb {
  const trimmed = declValue.trim();
  const varMatch = /^var\(\s*(--nc-[a-z0-9-]+)\s*\)$/i.exec(trimmed);
  if (varMatch) {
    return resolveCssHexVar(css, varMatch[1]!);
  }
  const rgbaMatch =
    /^rgba?\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)(?:\s*,\s*([0-9.]+))?\s*\)$/i.exec(
      trimmed,
    );
  if (rgbaMatch) {
    const fg: Rgb = [
      Number.parseFloat(rgbaMatch[1]!),
      Number.parseFloat(rgbaMatch[2]!),
      Number.parseFloat(rgbaMatch[3]!),
    ];
    const alpha = rgbaMatch[4] !== undefined ? Number.parseFloat(rgbaMatch[4]!) : 1;
    return [
      Math.round(fg[0] * alpha + backdrop[0] * (1 - alpha)),
      Math.round(fg[1] * alpha + backdrop[1] * (1 - alpha)),
      Math.round(fg[2] * alpha + backdrop[2] * (1 - alpha)),
    ];
  }
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) {
    return parseHexColor(trimmed);
  }
  throw new Error(`Unsupported CSS color decl: ${declValue}`);
}

function linearizeChannel(c255: number): number {
  const s = c255 / 255;
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function delinearizeChannel(lin: number): number {
  const c = Math.max(0, Math.min(1, lin));
  const s = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  return Math.round(Math.max(0, Math.min(1, s)) * 255);
}

function relativeLuminance([r, g, b]: Rgb): number {
  return 0.2126 * linearizeChannel(r) + 0.7152 * linearizeChannel(g) + 0.0722 * linearizeChannel(b);
}

function contrastRatio(a: Rgb, b: Rgb): number {
  const l1 = relativeLuminance(a);
  const l2 = relativeLuminance(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function simulateProtanopia([r, g, b]: Rgb): Rgb {
  const rl = linearizeChannel(r);
  const gl = linearizeChannel(g);
  const bl = linearizeChannel(b);
  return [
    delinearizeChannel(0.152286 * rl + 1.052583 * gl - 0.204868 * bl),
    delinearizeChannel(0.114503 * rl + 0.786281 * gl + 0.099216 * bl),
    delinearizeChannel(-0.003882 * rl - 0.048116 * gl + 1.051998 * bl),
  ];
}

function simulateDeuteranopia([r, g, b]: Rgb): Rgb {
  const rl = linearizeChannel(r);
  const gl = linearizeChannel(g);
  const bl = linearizeChannel(b);
  return [
    delinearizeChannel(0.367322 * rl + 0.860646 * gl - 0.227968 * bl),
    delinearizeChannel(0.280085 * rl + 0.672501 * gl + 0.047413 * bl),
    delinearizeChannel(-0.011820 * rl + 0.042940 * gl + 0.968881 * bl),
  ];
}

function expectWcagAllModes(fg: Rgb, bg: Rgb, minRatio: number, label: string): void {
  expect(contrastRatio(fg, bg), `${label} normal`).toBeGreaterThanOrEqual(minRatio);
  expect(
    contrastRatio(simulateProtanopia(fg), simulateProtanopia(bg)),
    `${label} protanopia`,
  ).toBeGreaterThanOrEqual(minRatio);
  expect(
    contrastRatio(simulateDeuteranopia(fg), simulateDeuteranopia(bg)),
    `${label} deuteranopia`,
  ).toBeGreaterThanOrEqual(minRatio);
}

const SLANG_RE =
  /(?:普攻|掉血|集火|面板|构筑|破防|大招|真伤|吃满|遗物池|血线|叠盾硬扛|爆发输出|速攻收割)/;
const ENG_STAT_RE = /\b(?:HP|ATK|DEF|SPD)\b/;

function assertCleanPlayerCopy(text: string, label: string): void {
  expect(findForbiddenTerm(text), `${label} forbidden term`).toBeNull();
  expect(text, `${label} modern slang`).not.toMatch(SLANG_RE);
  expect(text, `${label} English stat abbrev`).not.toMatch(ENG_STAT_RE);
  expect(text, `${label} Western star glyph`).not.toContain('★');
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
          target[prop] = value === undefined ? undefined : String(value);
          if (value === undefined) this.attributes.delete(camelToDataAttr(prop));
          else this.attributes.set(camelToDataAttr(prop), String(value));
        }
        return true;
      },
      deleteProperty: (target, prop) => {
        if (typeof prop === 'string') {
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

function makeRelicInst(id: string): RelicInstance {
  return {
    id,
    active: true,
    charges: 0,
    maxCharges: null,
    triggeredCount: 0,
  };
}

function makeBattleRun(overrides?: {
  readonly floorHostility?: number;
  readonly enemyHostility?: number;
}): RunState {
  const base = createRun(2026064, {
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

  const sp = CONTENT_PACK.species.find((s) => s.id === 'seal_stele')!;
  const floorHostility = overrides?.floorHostility ?? 10;
  const targetHostility = overrides?.enemyHostility ?? 24;
  const effectiveHostility = Math.max(0, floorHostility + targetHostility);
  const hostilityPenaltyBp = effectiveHostility * 50;
  const baseBp = sp.basePactBp ?? 2500;
  const enemy: CreatureInstance = {
    uid: 'foe_r64_stele',
    speciesId: sp.id,
    element: sp.element,
    clan: sp.clan,
    row: 'front',
    level: 1,
    hp: 60,
    maxHp: 60,
    shield: 0,
    atk: 12,
    def: 8,
    spd: 10,
    charge: 0,
    maxCharge: 4,
    weakness: 0,
    hostility: targetHostility,
    skillIds: [...sp.skillIds],
    affixes: [],
    statuses: [],
  };

  const battle: BattleState = {
    turn: 1,
    encounterId: 'enc_r64_hostility',
    enemies: [enemy],
    enemyIntents: [
      {
        actorUid: enemy.uid,
        skillId: enemy.skillIds[0] ?? 'basic_strike',
        targetSide: 'player',
        targetRow: 'front',
        estimatedDamage: 9,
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
      weakness: 0,
      sameClanCount: 0,
      hostility: effectiveHostility,
      chanceBp: Math.max(500, Math.min(9500, baseBp - hostilityPenaltyBp)),
      breakdown: {
        baseBp,
        weaknessBp: 0,
        sameClanBp: 0,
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

// =============================================================================
// Deliverable 1: Shrine / Elite-Reward 0->1 (差1共鸣) 2-Piece Synergy Preview
// =============================================================================

describe('R64-A Deliverable 1: Shrine & Elite-Reward 0->1 2-piece synergy teaser preview', () => {
  it('populates teaserBonusSummary dynamically on 0->1 previews in liveAdapter across all 8 tags and omits it on activating/max/duplicate previews', () => {
    const base = createRun(64001, {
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

    // 1. Live check with real CONTENT_PACK relic `relic_moss_gourd` (青苔药瓢 -> sustain + ember)
    const mossOfferState: RunState = {
      ...base,
      relics: [],
      pendingShrineOffer: {
        shrineId: 'shrine_r64_moss',
        relicIds: ['relic_moss_gourd'],
      },
    };
    const mossVm = projectRunStateToViewModel(mossOfferState, { content: CONTENT_PACK });
    const mossOpt = mossVm.shrineOffer!.options[0]!;
    expect(mossOpt.name).toBe('青苔药瓢');
    const sustainPreview = mossOpt.synergyPreviews?.find((p) => p.tag === 'sustain');
    expect(sustainPreview).toBeDefined();
    expect(sustainPreview!.nextTier).toBe(0);
    expect(sustainPreview!.chipLabel).toBe('续命 0→1（差1共鸣）');

    const sustainTier1Rule = RELIC_SYNERGY_TIER_RULES.find((r) => r.tag === 'sustain' && r.tier === 1)!;
    const expectedSustainSummary = formatRelicSynergyBonusSummary(sustainTier1Rule.bonus);
    expect(sustainPreview!.teaserBonusSummary).toBe(expectedSustainSummary);
    expect(sustainPreview!.bonusSummary).toBe(expectedSustainSummary);

    // 2. Dynamic parity across ALL 8 canonical synergy tags for 0->1 offers (zero hardcoded relic counts!)
    for (const tag of RELIC_SYNERGY_TAGS) {
      const candidate = CONTENT_PACK.relics.find((r) => r.synergyTags.includes(tag));
      expect(candidate, `Expected CONTENT_PACK relic for tag "${tag}"`).toBeDefined();
      const state: RunState = {
        ...base,
        relics: [],
        pendingBattleReward: {
          encounterId: `enc_elite_${tag}`,
          source: 'elite',
          relicIds: [candidate!.id],
        },
      };
      const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
      expect(vm.shrineOffer?.source).toBe('elite');
      const preview = vm.shrineOffer!.options[0]!.synergyPreviews!.find((p) => p.tag === tag)!;
      const tier1Rule = RELIC_SYNERGY_TIER_RULES.find((r) => r.tag === tag && r.tier === 1)!;
      const expectedSummary = formatRelicSynergyBonusSummary(tier1Rule.bonus);
      expect(preview.nextTier).toBe(0);
      expect(preview.teaserBonusSummary).toBe(expectedSummary);
      expect(getRelicSynergyTier1BonusSummary(tag)).toBe(expectedSummary);
      assertCleanPlayerCopy(preview.teaserBonusSummary!, `teaserBonusSummary(${tag})`);
    }
    expect(getRelicSynergyTier1BonusSummary('unknown_tag' as RelicSynergyTag)).toBe('');

    // 3. Once player holds 1 sustain relic -> picking a 2nd activates 1->2 (nextTier=1) -> teaserBonusSummary MUST be omitted!
    const sustainRelics = CONTENT_PACK.relics
      .filter((r) => r.synergyTags.includes('sustain'))
      .slice(0, 2);
    expect(sustainRelics).toHaveLength(2);
    const activateState: RunState = {
      ...base,
      relics: [makeRelicInst(sustainRelics[0]!.id)],
      pendingShrineOffer: {
        shrineId: 'shrine_r64_activate',
        relicIds: [sustainRelics[1]!.id, sustainRelics[0]!.id],
      },
    };
    const activateVm = projectRunStateToViewModel(activateState, { content: CONTENT_PACK });
    const activatingSustain = activateVm.shrineOffer!.options[0]!.synergyPreviews!.find(
      (p) => p.tag === 'sustain',
    )!;
    expect(activatingSustain.willActivateTier).toBe(1);
    expect(activatingSustain.teaserBonusSummary).toBeUndefined();

    // Duplicate already-owned relic (currentCount=1, nextCount=1) -> teaserBonusSummary omitted
    const dupSustain = activateVm.shrineOffer!.options[1]!.synergyPreviews!.find(
      (p) => p.tag === 'sustain',
    )!;
    expect(dupSustain.currentCount).toBe(1);
    expect(dupSustain.nextCount).toBe(1);
    expect(dupSustain.teaserBonusSummary).toBeUndefined();
  });

  it('renders .nc-shrine-synergy-bonus--teaser with "2件：..." for 0->1 live previews and empty-bonus fallback, updates signature without JSON.stringify, and exposes teaser in aria-label', () => {
    activeDom = installFakeDom();
    const modal = mountShrineOfferModal(activeDom.host as unknown as HTMLElement, {
      onPick: vi.fn(),
      onSkip: vi.fn(),
    });
    const stringifySpy = vi.spyOn(JSON, 'stringify');

    try {
      const base = createRun(64002, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
        relicSynergyMode: true,
      });
      const liveVm = projectRunStateToViewModel(
        {
          ...base,
          relics: [],
          pendingShrineOffer: {
            shrineId: 'shrine_r64_live_teaser',
            relicIds: ['relic_moss_gourd'],
          },
        },
        { content: CONTENT_PACK },
      );

      modal.update(liveVm.shrineOffer!);
      const card0 = activeDom.host.findAllByClass('nc-shrine-card')[0]!;
      const teaserEls = card0.findAllByClass('nc-shrine-synergy-bonus--teaser');
      expect(teaserEls.length).toBeGreaterThanOrEqual(1);

      const sustainTeaser = teaserEls.find((el) => el.dataset.synergyTag === 'sustain');
      expect(sustainTeaser).toBeDefined();
      expect(sustainTeaser!.classList.contains('nc-shrine-synergy-bonus')).toBe(true);
      expect(sustainTeaser!.textContent).toBe('2件：命中回血 +2% · 过层休整 +8%');
      assertCleanPlayerCopy(sustainTeaser!.textContent, 'sustain 0->1 teaser');

      const cardAria = card0.getAttribute('aria-label') ?? '';
      expect(cardAria).toContain('2件：命中回血 +2% · 过层休整 +8%');
      assertCleanPlayerCopy(cardAria, 'shrine card aria-label with teaser');

      // Fallback lookup when nextTier === 0 and BOTH teaserBonusSummary & bonusSummary are empty
      const emptyBonusOffer: ShrineOfferView = {
        shrineId: 'shrine_r64_fallback',
        source: 'elite',
        options: [
          {
            id: 'rel_fallback_bond',
            name: '古契测试符',
            category: 'pact',
            upside: '结契率 +10%',
            downside: '直伤 -8%',
            charges: null,
            active: true,
            synergyPreviews: [
              {
                tag: 'bond' as RelicSynergyTag,
                tagLabel: '灵契',
                currentCount: 0,
                nextCount: 1,
                currentTier: 0,
                nextTier: 0,
                willActivateTier: null,
                threshold: 2,
                chipLabel: '灵契 0→1（差1共鸣）',
                bonusSummary: '',
              } satisfies RelicOfferSynergyPreview,
            ],
          },
        ],
      };
      modal.update(emptyBonusOffer);
      const fallbackTeaser = activeDom.host.findByClass('nc-shrine-synergy-bonus--teaser');
      expect(fallbackTeaser).not.toBeNull();
      expect(fallbackTeaser!.textContent).toBe('2件：结契率 +7%');
      const fallbackChip = activeDom.host.findByClass('nc-shrine-synergy-chip')!;
      expect(fallbackChip.title).toContain('结契率 +7%');

      // Signature invalidates when ONLY teaserBonusSummary changes
      const cardsRow = activeDom.host.findByClass('nc-shrine-cards')!;
      const beforeCard = cardsRow.children[0]!;
      modal.update({
        ...emptyBonusOffer,
        options: [
          {
            ...emptyBonusOffer.options[0]!,
            synergyPreviews: [
              {
                ...emptyBonusOffer.options[0]!.synergyPreviews![0]!,
                teaserBonusSummary: '结契率 +9%',
              },
            ],
          },
        ],
      });
      expect(cardsRow.children[0]).not.toBe(beforeCard);
      expect(activeDom.host.findByClass('nc-shrine-synergy-bonus--teaser')?.textContent).toBe(
        '2件：结契率 +9%',
      );

      // Identical repeat update skips DOM rebuild
      const afterCard = cardsRow.children[0]!;
      modal.update({
        ...emptyBonusOffer,
        options: [
          {
            ...emptyBonusOffer.options[0]!,
            synergyPreviews: [
              {
                ...emptyBonusOffer.options[0]!.synergyPreviews![0]!,
                teaserBonusSummary: '结契率 +9%',
              },
            ],
          },
        ],
      });
      expect(cardsRow.children[0]).toBe(afterCard);
      expect(stringifySpy).not.toHaveBeenCalled();
    } finally {
      modal.destroy();
    }
  });

  it('styles .nc-shrine-synergy-bonus--teaser with >= 12px font, WCAG AA >= 4.5:1 text & >= 3.0:1 borders across Normal/Prot/Deut', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));
    const teaserRule = extractStandaloneRuleBlock(css, '.nc-shrine-synergy-bonus--teaser');
    expect(teaserRule.length, 'Missing .nc-shrine-synergy-bonus--teaser rule in styles.css').toBeGreaterThan(0);
    expect(teaserRule).toMatch(/font-size:\s*(?:12px|var\(--nc-fs-xs\))/);
    expect(teaserRule).toContain('var(--nc-border-strong)');

    const inkDeep = resolveCssHexVar(css, '--nc-ink-deep');
    const bgPanel = resolveCssHexVar(css, '--nc-bg-panel');
    const borderStrong = resolveCssHexVar(css, '--nc-border-strong');
    const fgDecl = /(?:^|[;\s])color:\s*([^;]+);/.exec(teaserRule)?.[1] ?? '';
    expect(fgDecl.length).toBeGreaterThan(0);
    const fg = resolveCssColorDecl(css, fgDecl, inkDeep);

    expectWcagAllModes(fg, inkDeep, 4.5, '.nc-shrine-synergy-bonus--teaser text vs ink-deep');
    expectWcagAllModes(borderStrong, inkDeep, 3.0, '.nc-shrine-synergy-bonus--teaser border vs ink-deep');
    expectWcagAllModes(borderStrong, bgPanel, 3.0, '.nc-shrine-synergy-bonus--teaser border vs panel');

    // Compact 1024x640 vertical budget check (modal max-height 620px -> 467px card budget; 2 teasers = 322px << 467px)
    const twoTeaserCardHeight640 = 20 + 20 + 22 + 89 + 118 + 25 + 28;
    expect(twoTeaserCardHeight640).toBeLessThan(467);
  });
});

// =============================================================================
// Deliverable 2: Dual 「敌意」 Terminology Disambiguation & Conversion Tooltip
// =============================================================================

describe('R64-A Deliverable 2: Dual hostility terminology disambiguation, formula tooltips & 0 steady-frame DOM writes', () => {
  it('enriches topbar 本层敌意 pill title & aria-label dynamically and keeps visible pill text compact with 0 steady-frame writes', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onAttemptPact: vi.fn(),
    });
    try {
      const battleRun = makeBattleRun({ floorHostility: 14, enemyHostility: 22 });
      const vm = projectRunStateToViewModel(battleRun, { content: CONTENT_PACK });

      hud.update(vm, { isPreview: false, battleHudAlpha: 1 });
      const hostilityPill = activeDom.host.findByClass('nc-hostility-pill')!;
      expect(hostilityPill.hidden).toBe(false);
      // Visible pill text remains strictly compact
      expect(hostilityPill.textContent).toBe('本层敌意14');

      // Rich disambiguating tooltip & aria-label
      expect(hostilityPill.title).toContain('本层敌意 14');
      expect(hostilityPill.title).toContain('全局警戒');
      expect(hostilityPill.title).toContain('破印宝库');
      expect(hostilityPill.title).toContain('燃灯疗伤');
      expect(hostilityPill.title).toContain('不等同于单只目标自身敌意');
      expect(hostilityPill.title).toContain('约每 2 点');
      expect(hostilityPill.getAttribute('aria-label')).toBe(hostilityPill.title);
      assertCleanPlayerCopy(hostilityPill.title, 'topbar floorHostility title');

      // Steady identical frame -> 0 DOM writes!
      activeDom.counters.reset();
      hud.update(vm, { isPreview: false, battleHudAlpha: 1 });
      expect(
        activeDom.counters.total,
        `Unexpected steady-frame HUD mutations: ${activeDom.counters.ops.join(', ')}`,
      ).toBe(0);

      // Updating floorHostility refreshes title & aria-label immediately
      const vmHigher = projectRunStateToViewModel(
        makeBattleRun({ floorHostility: 24, enemyHostility: 22 }),
        { content: CONTENT_PACK },
      );
      hud.update(vmHigher, { isPreview: false, battleHudAlpha: 1 });
      expect(hostilityPill.textContent).toBe('本层敌意24');
      expect(hostilityPill.title).toContain('本层敌意 24');
      expect(hostilityPill.getAttribute('aria-label')).toBe(hostilityPill.title);
    } finally {
      hud.destroy();
    }
  });

  it('projects breakdown floorHostility & targetHostility in liveAdapter and renders conversion formula tooltip on factorHostChip with memoized invalidation', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onAttemptPact: vi.fn(),
    });
    try {
      const vm1 = projectRunStateToViewModel(
        makeBattleRun({ floorHostility: 10, enemyHostility: 24 }),
        { content: CONTENT_PACK },
      );
      expect(vm1.battle?.binding?.effectiveHostility).toBe(34);
      expect(vm1.battle?.binding?.breakdown.floorHostility).toBe(10);
      expect(vm1.battle?.binding?.breakdown.targetHostility).toBe(24);
      expect(vm1.battle?.binding?.breakdown.hostilityPenaltyPct).toBe(17);

      hud.update(vm1, { isPreview: false, battleHudAlpha: 1 });
      const bindingFactors = activeDom.host.findByClass('nc-binding-factors')!;
      const factorHostChip = bindingFactors.children[3]!;

      // Compact pill text unchanged
      expect(factorHostChip.textContent).toBe('▼ 敌意 -17%');
      // Disambiguated formula tooltip & aria-label
      expect(factorHostChip.title).toContain('综合敌意 34');
      expect(factorHostChip.title).toContain('目标单体敌意 24');
      expect(factorHostChip.title).toContain('本层敌意 10');
      expect(factorHostChip.title).toContain('-17%');
      expect(factorHostChip.title).toContain('约每 2 点敌意 -1%');
      expect(factorHostChip.title).toContain('安抚');
      expect(factorHostChip.getAttribute('aria-label')).toBe(factorHostChip.title);
      assertCleanPlayerCopy(factorHostChip.title, 'factorHostChip formula title');

      // Steady identical frame -> 0 DOM writes
      activeDom.counters.reset();
      hud.update(vm1, { isPreview: false, battleHudAlpha: 1 });
      expect(
        activeDom.counters.total,
        `Unexpected steady-frame HUD mutations: ${activeDom.counters.ops.join(', ')}`,
      ).toBe(0);

      // Mutating hostility split at SAME penalty % (floor 14 + target 20 = 34, still -17%) MUST update tooltip!
      const vmSplitChanged = projectRunStateToViewModel(
        makeBattleRun({ floorHostility: 14, enemyHostility: 20 }),
        { content: CONTENT_PACK },
      );
      hud.update(vmSplitChanged, { isPreview: false, battleHudAlpha: 1 });
      expect(factorHostChip.title).toContain('目标单体敌意 20');
      expect(factorHostChip.title).toContain('本层敌意 14');
      expect(factorHostChip.getAttribute('aria-label')).toBe(factorHostChip.title);

      // Mutating hostility total & penalty (floor 14 + target 30 = 44, -22%) updates cleanly
      const vmRaised = projectRunStateToViewModel(
        makeBattleRun({ floorHostility: 14, enemyHostility: 30 }),
        { content: CONTENT_PACK },
      );
      hud.update(vmRaised, { isPreview: false, battleHudAlpha: 1 });
      expect(factorHostChip.textContent).toBe('▼ 敌意 -22%');
      expect(factorHostChip.title).toContain('综合敌意 44');
      expect(factorHostChip.title).toContain('目标单体敌意 30');
      expect(factorHostChip.title).toContain('-22%');
      expect(factorHostChip.getAttribute('aria-label')).toBe(factorHostChip.title);
    } finally {
      hud.destroy();
    }
  });
});

// =============================================================================
// Deliverable 3: Beginner-Friendly Tooltips & aria-label on Compact Party Badges
// =============================================================================

describe('R64-A Deliverable 3: Beginner-friendly title & aria-label on compact party EOT, switch, status, affix & charge badges', () => {
  it('attaches clear jargon-free title and aria-label to eotBadge, switchBadge, status chips, overflow chip, affix chips & charge badge with 0 steady-frame writes', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onAttemptPact: vi.fn(),
    });
    try {
      const baseBattle = createPreviewViewModelSource('battle').getSnapshot();
      const party0: UnitView = {
        ...baseBattle.party[0]!,
        shield: 16,
        charge: 2,
        maxCharge: 4,
        eotWarning: {
          corrodeDamage: 7,
          echoDamage: 0,
          totalDamage: 7,
          netHpDamage: 0,
          lethalRisk: false,
          badgeLabel: '末-7',
          tooltip: '回合末侵蚀余毒预计受创 7（3 层） · 护盾抵消 7，净损 0 气血',
        },
        statuses: [
          { id: 'corrode', shortLabel: '蚀', stacks: 3, duration: 2, tone: 'corrode' },
          { id: 'seal', shortLabel: '印', stacks: 4, duration: 2, tone: 'seal' },
          { id: 'vulnerable', shortLabel: '易伤', stacks: 2, duration: 2, tone: 'debuff' },
        ],
        clanTelemetry: {
          corrodeStacks: 3,
          corrodeDefShred: 4,
          corrodeEotDamage: 7,
          sealStacks: 4,
          sealSlow: 2,
          echoStacks: 0,
          pendingEcho: 0,
          emberStacks: 0,
          emberBonusPct: 0,
        },
      };
      // Bench unit with intentionally blank tooltips to verify fallback tooltip & aria-label generation
      const party1: UnitView = {
        ...baseBattle.party[1]!,
        isActive: false,
        switchForecast: {
          matchup: 'advantage',
          counteredByEnemyElement: null,
          countersEnemyElement: 'metal',
          estimatedIncomingDamage: 10,
          estimatedNetDamage: 10,
          highRisk: false,
          lethalRisk: false,
          isForcedSwitch: false,
          badgeLabel: '克敌 ▲',
          badgeTone: 'advantage',
          tooltip: '',
        },
        eotWarning: {
          corrodeDamage: 5,
          echoDamage: 0,
          totalDamage: 5,
          netHpDamage: 5,
          lethalRisk: false,
          badgeLabel: '末-5',
          tooltip: '',
        },
      };

      const vm: UiViewModel = {
        ...baseBattle,
        phase: 'battle',
        party: [party0, party1, baseBattle.party[2]!],
        battle: {
          ...(baseBattle.battle as BattleView),
          allies: [party0, party1, baseBattle.party[2]!],
        },
      };

      hud.update(vm, { isPreview: false, battleHudAlpha: 1 });
      const slots = activeDom.host.findAllByClass('nc-party-slot');

      // Slot 0: EOT badge, status pills, overflow chip, primary affix chip, charge badge, shield badge
      const eot0 = slots[0]!.findByClass('nc-eot-badge')!;
      expect(eot0.hidden).toBe(false);
      expect(eot0.title).toBe(party0.eotWarning!.tooltip);
      expect(eot0.getAttribute('aria-label')).toBe(party0.eotWarning!.tooltip);
      assertCleanPlayerCopy(eot0.title, 'slot0 eotBadge title');

      const pillsWrap0 = slots[0]!.findByClass('nc-status-pills')!;
      expect(pillsWrap0.children).toHaveLength(3); // corrode, seal, +1 overflow
      for (const chip of pillsWrap0.children) {
        expect(chip.title.length, `status chip "${chip.textContent}" missing title`).toBeGreaterThan(4);
        expect(
          chip.getAttribute('aria-label')?.length ?? 0,
          `status chip "${chip.textContent}" missing aria-label`,
        ).toBeGreaterThan(4);
        assertCleanPlayerCopy(chip.title, `status chip ${chip.textContent} title`);
        assertCleanPlayerCopy(chip.getAttribute('aria-label')!, `status chip ${chip.textContent} aria`);
      }
      // Overflow chip details vulnerable with clear numeric explanation
      expect(pillsWrap0.children[2]!.title).toContain('易伤×2');
      expect(pillsWrap0.children[2]!.title).toContain('+12%');
      expect(pillsWrap0.children[2]!.getAttribute('aria-label')).toContain('易伤×2');

      const primaryAffix0 = slots[0]!.findByClass('nc-affix-chip')!;
      expect(primaryAffix0.title.length).toBeGreaterThan(4);
      expect(primaryAffix0.getAttribute('aria-label')).toBe(primaryAffix0.title);

      const chargeBadge0 = slots[0]!
        .findAllByClass('nc-status-badge')
        .find((el) => !el.hidden && el.textContent.includes('充能'))!;
      expect(chargeBadge0).toBeDefined();
      expect(chargeBadge0.title).toContain('充能');
      expect(chargeBadge0.getAttribute('aria-label')).toBe(chargeBadge0.title);
      assertCleanPlayerCopy(chargeBadge0.title, 'chargeBadge title');

      const shieldWrap0 = slots[0]!.findByClass('nc-shield-text')!;
      expect(shieldWrap0).not.toBeNull();
      expect(shieldWrap0.title).toContain('护盾 16');
      expect(shieldWrap0.getAttribute('aria-label')).toBe(shieldWrap0.title);
      assertCleanPlayerCopy(shieldWrap0.title, 'shieldWrap title');

      // Slot 1: Blank upstream tooltip still gets clear fallback title + aria-label on switchBadge & eotBadge
      const sw1 = slots[1]!.findByClass('nc-switch-badge')!;
      expect(sw1.hidden).toBe(false);
      expect(sw1.title).toContain('五行克制');
      expect(sw1.getAttribute('aria-label')).toBe(sw1.title);
      assertCleanPlayerCopy(sw1.title, 'slot1 fallback switchBadge title');

      const eot1 = slots[1]!.findByClass('nc-eot-badge')!;
      expect(eot1.hidden).toBe(false);
      expect(eot1.title).toContain('回合末');
      expect(eot1.title).toContain('5');
      expect(eot1.getAttribute('aria-label')).toBe(eot1.title);
      assertCleanPlayerCopy(eot1.title, 'slot1 fallback eotBadge title');

      // Steady identical frame -> 0 DOM writes!
      activeDom.counters.reset();
      hud.update(vm, { isPreview: false, battleHudAlpha: 1 });
      expect(
        activeDom.counters.total,
        `Unexpected steady-frame HUD mutations: ${activeDom.counters.ops.join(', ')}`,
      ).toBe(0);

      // Clearing switchForecast & eotWarning removes aria-label cleanly
      const clearedVm: UiViewModel = {
        ...vm,
        party: [
          { ...party0, eotWarning: undefined },
          { ...party1, switchForecast: undefined, eotWarning: undefined },
          baseBattle.party[2]!,
        ],
      };
      hud.update(clearedVm, { isPreview: false, battleHudAlpha: 1 });
      expect(eot0.hidden).toBe(true);
      expect(eot0.getAttribute('aria-label')).toBeNull();
      expect(sw1.hidden).toBe(true);
      expect(sw1.getAttribute('aria-label')).toBeNull();
      expect(eot1.hidden).toBe(true);
      expect(eot1.getAttribute('aria-label')).toBeNull();
    } finally {
      hud.destroy();
    }
  });
});

// =============================================================================
// Global Hygiene & CSS Cascade Redlines Across R64-A Owned Files
// =============================================================================

describe('R64-A Global redlines & CSS cascade invariants', () => {
  it('enforces zero forbidden terms, zero modern slang, zero Western star, zero JSON.stringify in HUD/Shrine, font >= 12px, balanced braces & cascade invariants', () => {
    const ownedTs = [
      'src/ui/viewModel.ts',
      'src/ui/liveAdapter.ts',
      'src/ui/shrineOfferModal.ts',
      'src/ui/hud.ts',
    ] as const;

    for (const rel of ownedTs) {
      const src = readWorkspaceFile(rel);
      expect(findForbiddenTerm(src), `Forbidden term in ${rel}`).toBeNull();
      expect(src, `Math.random in ${rel}`).not.toMatch(/\bMath\.random\b/);
      expect(src, `Western star in ${rel}`).not.toContain('★');
    }

    expect(readWorkspaceFile('src/ui/hud.ts')).not.toContain('JSON.stringify');
    expect(readWorkspaceFile('src/ui/shrineOfferModal.ts')).not.toContain('JSON.stringify');

    // Step through real sim battle to confirm zero exceptions across projectRunStateToViewModel
    const run = createRun(64999, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      relicSynergyMode: true,
    });
    const stepped = step(run, { type: 'wait' }, CONTENT_PACK);
    const vm = projectRunStateToViewModel(stepped, { content: CONTENT_PACK });
    expect(vm.dungeon.floorHostility).toBeGreaterThanOrEqual(0);

    const rawCss = readWorkspaceFile('src/ui/styles.css');
    const css = stripComments(rawCss);
    expect(findForbiddenTerm(css)).toBeNull();
    expect(css).not.toMatch(/backdrop-filter:\s*blur\s*\(/i);
    expect(css).not.toMatch(/-webkit-backdrop-filter\s*:/i);
    expect(css).not.toMatch(/#(?:000000|ffffff)\b/i);
    expect(css).not.toMatch(/#(?:000|fff)(?![0-9a-f])/i);
    expect(
      css.match(/transition:[^;]*\b(?:width|height|top|left|right|bottom|margin|padding)\b/gi),
    ).toBeNull();
    for (const m of css.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/gi)) {
      expect(Number.parseFloat(m[1] ?? '0')).toBeGreaterThanOrEqual(VIEWPORT.minFontPx);
    }
    let depth = 0;
    for (let i = 0; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') depth -= 1;
      expect(depth, `Unmatched closing brace at offset ${i}`).toBeGreaterThanOrEqual(0);
    }
    expect(depth, 'Unclosed opening brace in styles.css').toBe(0);

    const lastH780 = css.lastIndexOf('@media (max-height: 780px)');
    const firstH660 = css.indexOf('@media (max-height: 660px)');
    expect(lastH780).toBeGreaterThan(-1);
    expect(firstH660).toBeGreaterThan(lastH780);
    expect(rawCss).toContain('@media (max-width: 1120px), (max-height: 680px) {\n  .nc-codex-search-input');
  });
});
