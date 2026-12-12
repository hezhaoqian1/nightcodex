import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { PALETTE } from '../src/render/palette';
import { createRun } from '../src/sim/index';
import { mountHud, type HudUpdateOptions } from '../src/ui/hud';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type {
  BattleView,
  CodexView,
  FloorTelemetryView,
  FloorThemeView,
  RelicSynergyBadgeView,
  RelicView,
  SkillSlotView,
  UiActionHandlers,
  UiViewModel,
  UnitView,
} from '../src/ui/viewModel';

// =============================================================================
// Instrumented Headless DOM Harness (Tracks DOM Reads, Writes & Canvas Calls)
// =============================================================================

interface ListenerRecord {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

interface DocState {
  activeElement: TrackedElement | null;
}

interface DomMetrics {
  reads: number;
  writes: number;
  setAttrWrites: number;
  removeAttrWrites: number;
  classWrites: number;
  styleWrites: number;
  datasetReads: number;
  datasetWrites: number;
  textWrites: number;
  propWrites: number;
}

function createDomMetrics(): DomMetrics {
  return {
    reads: 0,
    writes: 0,
    setAttrWrites: 0,
    removeAttrWrites: 0,
    classWrites: 0,
    styleWrites: 0,
    datasetReads: 0,
    datasetWrites: 0,
    textWrites: 0,
    propWrites: 0,
  };
}

function resetDomMetrics(m: DomMetrics): void {
  m.reads = 0;
  m.writes = 0;
  m.setAttrWrites = 0;
  m.removeAttrWrites = 0;
  m.classWrites = 0;
  m.styleWrites = 0;
  m.datasetReads = 0;
  m.datasetWrites = 0;
  m.textWrites = 0;
  m.propWrites = 0;
}

function createNoopCanvasContext(): CanvasRenderingContext2D {
  const ctx = {
    strokeStyle: PALETTE.inkDeep,
    fillStyle: PALETTE.inkDeep,
    lineWidth: 1,
    globalAlpha: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    font: '12px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    setLineDash() {},
    getLineDash: () => [],
    save() {},
    restore() {},
    setTransform() {},
    translate() {},
    scale() {},
    rotate() {},
    clearRect() {},
    fillRect() {},
    strokeRect() {},
    drawImage() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    arc() {},
    ellipse() {},
    quadraticCurveTo() {},
    bezierCurveTo() {},
    roundRect() {},
    rect() {},
    clip() {},
    fill() {},
    stroke() {},
    fillText() {},
    strokeText() {},
    measureText: () => ({ width: 20 }),
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
  };
  return ctx as unknown as CanvasRenderingContext2D;
}

class TrackedNode {
  public parentNode: TrackedNode | null = null;
  public isConnected = true;
}

class TrackedElement extends TrackedNode {
  public readonly tagName: string;
  public id = '';
  public type = '';
  public isContentEditable = false;
  public width = 0;
  public height = 0;
  public scrollTop = 0;
  public scrollHeight = 120;
  public clientHeight = 120;
  public clientWidth = 240;
  public scrollWidth = 240;
  public scrollLeft = 0;
  public readonly attributes = new Map<string, string>();
  public readonly children: TrackedElement[] = [];
  public readonly listeners: ListenerRecord[] = [];
  public readonly rawStyle: Record<string, string> = {};
  public readonly rawDataset: Record<string, string | undefined> = {};
  public readonly style: Record<string, string>;
  public readonly dataset: Record<string, string | undefined>;

  private _className = '';
  private _hidden = false;
  private _disabled = false;
  private _title = '';
  private _textContent = '';
  private _tabIndex: number;
  private readonly defaultTabIndex: number;
  private readonly docState: DocState;
  private readonly metrics: DomMetrics;
  private readonly canvasCtx: CanvasRenderingContext2D | null;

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
      if (want && !has) {
        tokens.push(token);
        this.className = tokens.join(' ');
      } else if (!want && has) {
        tokens.splice(tokens.indexOf(token), 1);
        this.className = tokens.join(' ');
      }
      return want;
    },
    contains: (token: string): boolean => {
      this.metrics.reads += 1;
      return this._className.split(/\s+/).filter(Boolean).includes(token);
    },
  };

  constructor(tagName: string, docState: DocState, metrics: DomMetrics) {
    super();
    this.tagName = tagName.toUpperCase();
    this.defaultTabIndex =
      this.tagName === 'BUTTON' ||
      this.tagName === 'A' ||
      this.tagName === 'INPUT' ||
      this.tagName === 'SELECT' ||
      this.tagName === 'TEXTAREA'
        ? 0
        : -1;
    this._tabIndex = this.defaultTabIndex;
    this.docState = docState;
    this.metrics = metrics;
    this.canvasCtx = this.tagName === 'CANVAS' ? createNoopCanvasContext() : null;

    this.style = new Proxy(this.rawStyle, {
      get: (target, prop) => {
        if (typeof prop === 'string') {
          this.metrics.reads += 1;
          return target[prop] ?? '';
        }
        return Reflect.get(target, prop);
      },
      set: (target, prop, val) => {
        this.metrics.writes += 1;
        this.metrics.styleWrites += 1;
        target[String(prop)] = String(val);
        return true;
      },
    });

    this.dataset = new Proxy(this.rawDataset, {
      get: (target, prop) => {
        if (typeof prop === 'string') {
          this.metrics.reads += 1;
          this.metrics.datasetReads += 1;
          return target[prop];
        }
        return Reflect.get(target, prop);
      },
      set: (target, prop, val) => {
        this.metrics.writes += 1;
        this.metrics.datasetWrites += 1;
        target[String(prop)] = val === undefined ? undefined : String(val);
        return true;
      },
      deleteProperty: (target, prop) => {
        this.metrics.writes += 1;
        this.metrics.datasetWrites += 1;
        delete target[String(prop)];
        return true;
      },
    });
  }

  public get parentElement(): TrackedElement | null {
    return this.parentNode instanceof TrackedElement ? this.parentNode : null;
  }

  public get lastElementChild(): TrackedElement | null {
    return this.children.length > 0 ? this.children[this.children.length - 1]! : null;
  }

  public get className(): string {
    this.metrics.reads += 1;
    return this._className;
  }

  public set className(val: string) {
    this.metrics.writes += 1;
    this.metrics.classWrites += 1;
    this._className = val;
  }

  public get hidden(): boolean {
    this.metrics.reads += 1;
    return this._hidden;
  }

  public set hidden(val: boolean) {
    this.metrics.writes += 1;
    this.metrics.propWrites += 1;
    this._hidden = Boolean(val);
  }

  public get disabled(): boolean {
    this.metrics.reads += 1;
    return this._disabled;
  }

  public set disabled(val: boolean) {
    this.metrics.writes += 1;
    this.metrics.propWrites += 1;
    this._disabled = Boolean(val);
  }

  public get title(): string {
    this.metrics.reads += 1;
    return this._title;
  }

  public set title(val: string) {
    this.metrics.writes += 1;
    this.metrics.propWrites += 1;
    this._title = val;
  }

  public get tabIndex(): number {
    this.metrics.reads += 1;
    return this._tabIndex;
  }

  public set tabIndex(val: number) {
    this.metrics.writes += 1;
    this.metrics.propWrites += 1;
    const normalized = Math.trunc(val);
    this._tabIndex = normalized;
    this.attributes.set('tabindex', String(normalized));
  }

  public get textContent(): string {
    this.metrics.reads += 1;
    if (this.children.length === 0) return this._textContent;
    return this._textContent + this.children.map((c) => c.peekTextContent()).join('');
  }

  public set textContent(val: string) {
    this.metrics.writes += 1;
    this.metrics.textWrites += 1;
    this._textContent = val;
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
  }

  // Metric-free inspection accessors for DOM snapshot serialization
  public peekClassName(): string {
    return this._className;
  }

  public peekHidden(): boolean {
    return this._hidden;
  }

  public peekDisabled(): boolean {
    return this._disabled;
  }

  public peekTitle(): string {
    return this._title;
  }

  public peekTabIndex(): number {
    return this._tabIndex;
  }

  public peekOwnText(): string {
    return this._textContent;
  }

  public peekTextContent(): string {
    if (this.children.length === 0) return this._textContent;
    return this._textContent + this.children.map((c) => c.peekTextContent()).join('');
  }

  public appendChild(child: TrackedElement): TrackedElement {
    this.metrics.writes += 1;
    child.parentNode = this;
    child.isConnected = this.isConnected;
    this.children.push(child);
    return child;
  }

  public remove(): void {
    if (this.parentNode instanceof TrackedElement) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
    this.isConnected = false;
  }

  public replaceChildren(...nodes: TrackedElement[]): void {
    this.metrics.writes += 1;
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }

  public setAttribute(name: string, value: string): void {
    this.metrics.writes += 1;
    this.metrics.setAttrWrites += 1;
    this.attributes.set(name, value);
    if (name === 'id') this.id = value;
    if (name === 'tabindex') {
      const parsed = Number.parseInt(value, 10);
      this._tabIndex = Number.isNaN(parsed) ? this.defaultTabIndex : parsed;
    }
  }

  public getAttribute(name: string): string | null {
    this.metrics.reads += 1;
    return this.attributes.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.metrics.writes += 1;
    this.metrics.removeAttrWrites += 1;
    this.attributes.delete(name);
    if (name === 'tabindex') {
      this._tabIndex = this.defaultTabIndex;
    }
  }

  public contains(target: unknown): boolean {
    if (target === this) return true;
    for (const c of this.children) {
      if (c.contains(target)) return true;
    }
    return false;
  }

  public focus(): void {
    this.docState.activeElement = this;
  }

  public blur(): void {
    if (this.docState.activeElement === this) {
      this.docState.activeElement = null;
    }
  }

  public addEventListener(type: string, listener: (event: unknown) => void, capture = false): void {
    this.listeners.push({ type, listener, capture: Boolean(capture) });
  }

  public removeEventListener(type: string, listener: (event: unknown) => void, capture = false): void {
    const idx = this.listeners.findIndex(
      (e) => e.type === type && e.listener === listener && e.capture === Boolean(capture),
    );
    if (idx >= 0) this.listeners.splice(idx, 1);
  }

  public closest(selector: string): TrackedElement | null {
    let cur: TrackedElement | null = this;
    while (cur !== null) {
      if (matchesSimpleSelector(cur, selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  public getContext(kind: string): CanvasRenderingContext2D | null {
    if (kind !== '2d') return null;
    return this.canvasCtx;
  }

  public findByClass(cls: string): TrackedElement | null {
    const tokens = this._className.split(/\s+/).filter(Boolean);
    if (tokens.includes(cls)) return this;
    for (const c of this.children) {
      const hit = c.findByClass(cls);
      if (hit) return hit;
    }
    return null;
  }
}

function matchesSimpleSelector(el: TrackedElement, selector: string): boolean {
  const s = selector.trim();
  if (s === '[data-skill-slot]') return el.rawDataset.skillSlot !== undefined;
  if (s === '[data-slot-index]') return el.rawDataset.slotIndex !== undefined;
  if (s === 'button[data-relic-id]') {
    return el.tagName === 'BUTTON' && el.rawDataset.relicId !== undefined;
  }
  if (s === 'button[data-synergy-tag]') {
    return el.tagName === 'BUTTON' && el.rawDataset.synergyTag !== undefined;
  }
  return false;
}

interface SerializedDomNode {
  readonly tag: string;
  readonly cls: string;
  readonly hidden: boolean;
  readonly disabled: boolean;
  readonly title: string;
  readonly tabIndex: number;
  readonly text: string;
  readonly attrs: Readonly<Record<string, string>>;
  readonly dataset: Readonly<Record<string, string>>;
  readonly style: Readonly<Record<string, string>>;
  readonly children: readonly SerializedDomNode[];
}

function serializeDomNode(el: TrackedElement): SerializedDomNode {
  const clsTokens = el.peekClassName().split(/\s+/).filter(Boolean).sort();
  const isHiddenSubtree = el.peekHidden() || el.rawStyle.display === 'none';

  const attrs: Record<string, string> = {};
  const attrKeys = Array.from(el.attributes.keys()).sort();
  for (const k of attrKeys) {
    if (isHiddenSubtree && k === 'aria-label') continue;
    attrs[k] = el.attributes.get(k)!;
  }
  const dataset: Record<string, string> = {};
  const dsKeys = Object.keys(el.rawDataset).sort();
  for (const k of dsKeys) {
    const v = el.rawDataset[k];
    if (v !== undefined) dataset[k] = v;
  }
  const style: Record<string, string> = {};
  const stKeys = Object.keys(el.rawStyle).sort();
  for (const k of stKeys) {
    const v = el.rawStyle[k];
    if (v !== undefined && v !== '') style[k] = v;
  }

  return {
    tag: el.tagName,
    cls: isHiddenSubtree ? clsTokens[0] ?? '' : clsTokens.join(' '),
    hidden: el.peekHidden(),
    disabled: el.peekDisabled(),
    title: isHiddenSubtree ? '' : el.peekTitle(),
    tabIndex: el.peekTabIndex(),
    text: isHiddenSubtree ? '' : el.peekOwnText(),
    attrs,
    dataset,
    style,
    children: isHiddenSubtree ? [] : el.children.map((c) => serializeDomNode(c)),
  };
}

interface InstalledDom {
  readonly metrics: DomMetrics;
  readonly createHost: () => TrackedElement;
  readonly setOsReducedMotion: (reduced: boolean) => void;
  readonly restore: () => void;
}

function installTrackedDom(): InstalledDom {
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevHTMLElement = globalThis.HTMLElement;
  const prevElement = globalThis.Element;
  const prevNode = globalThis.Node;

  const docState: DocState = { activeElement: null };
  const metrics = createDomMetrics();
  let osReduced = false;
  const windowListeners: ListenerRecord[] = [];
  const docListeners: ListenerRecord[] = [];

  const fakeDoc = {
    createElement: (tag: string): TrackedElement => new TrackedElement(tag, docState, metrics),
    get activeElement(): TrackedElement | null {
      return docState.activeElement;
    },
    addEventListener: (type: string, listener: (e: unknown) => void, capture = false): void => {
      docListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener: (type: string, listener: (e: unknown) => void, capture = false): void => {
      const idx = docListeners.findIndex(
        (e) => e.type === type && e.listener === listener && e.capture === Boolean(capture),
      );
      if (idx >= 0) docListeners.splice(idx, 1);
    },
  };

  const fakeWin = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    matchMedia: (query: string) => ({
      matches: query.includes('prefers-reduced-motion') ? osReduced : false,
    }),
    addEventListener: (type: string, listener: (e: unknown) => void, capture = false): void => {
      windowListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener: (type: string, listener: (e: unknown) => void, capture = false): void => {
      const idx = windowListeners.findIndex(
        (e) => e.type === type && e.listener === listener && e.capture === Boolean(capture),
      );
      if (idx >= 0) windowListeners.splice(idx, 1);
    },
  };

  Object.defineProperty(globalThis, 'window', { value: fakeWin, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: fakeDoc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: TrackedElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: TrackedElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Node', { value: TrackedNode, configurable: true, writable: true });

  return {
    metrics,
    createHost: () => new TrackedElement('div', docState, metrics),
    setOsReducedMotion: (reduced: boolean) => {
      osReduced = reduced;
    },
    restore: () => {
      Object.defineProperty(globalThis, 'window', { value: prevWindow, configurable: true, writable: true });
      Object.defineProperty(globalThis, 'document', { value: prevDocument, configurable: true, writable: true });
      Object.defineProperty(globalThis, 'HTMLElement', { value: prevHTMLElement, configurable: true, writable: true });
      Object.defineProperty(globalThis, 'Element', { value: prevElement, configurable: true, writable: true });
      Object.defineProperty(globalThis, 'Node', { value: prevNode, configurable: true, writable: true });
    },
  };
}

// =============================================================================
// Rich Realistic Fixture Builders (Explore, Battle, Boss, Sanctuary, Endings)
// =============================================================================

function buildRichParty(): readonly UnitView[] {
  return [
    {
      instanceId: 'ally-1',
      speciesId: 'echo_eave',
      name: '檐回声',
      clan: 'echo',
      element: 'wood',
      side: 'ally',
      row: 'front',
      hp: 46,
      maxHp: 56,
      shield: 8,
      weakness: 0,
      hostility: 0,
      charge: 2,
      maxCharge: 3,
      isActive: true,
      isBoss: false,
      affixes: [
        { id: 'keen_fang', name: '利牙', polarity: 'positive', summary: '攻击 +2' },
        { id: 'glass_vein', name: '脆脉', polarity: 'cursed', summary: '受击伤害 +15%' },
      ],
      statuses: [
        { id: 'corrode', tone: 'corrode', shortLabel: '蚀', stacks: 2, duration: 2 },
        { id: 'seal', tone: 'seal', shortLabel: '印', stacks: 3, duration: 2 },
      ],
      clanTelemetry: {
        corrodeStacks: 2,
        corrodeDefShred: 2,
        corrodeEotDamage: 6,
        sealStacks: 3,
        sealSlow: 2,
        echoStacks: 0,
        pendingEcho: 0,
        emberStacks: 0,
        emberBonusPct: 0,
      },
      eotWarning: {
        corrodeDamage: 6,
        echoDamage: 0,
        totalDamage: 6,
        netHpDamage: 0,
        lethalRisk: false,
        badgeLabel: '末-6',
        tooltip: '回合末侵蚀预计受创 6，护盾全额吸收',
      },
    },
    {
      instanceId: 'ally-2',
      speciesId: 'ember_candle',
      name: '残烛灵',
      clan: 'ember',
      element: 'fire',
      side: 'ally',
      row: 'back',
      hp: 32,
      maxHp: 48,
      shield: 0,
      weakness: 0,
      hostility: 0,
      charge: 1,
      maxCharge: 3,
      isActive: false,
      isBoss: false,
      affixes: [{ id: 'steady_shell', name: '稳壳', polarity: 'tradeoff', summary: '防 +2 速 -1' }],
      statuses: [{ id: 'ember', tone: 'ember', shortLabel: '烬', stacks: 2, duration: 3 }],
      clanTelemetry: {
        corrodeStacks: 0,
        corrodeDefShred: 0,
        corrodeEotDamage: 0,
        sealStacks: 0,
        sealSlow: 0,
        echoStacks: 0,
        pendingEcho: 0,
        emberStacks: 2,
        emberBonusPct: 18,
      },
      switchForecast: {
        matchup: 'advantage',
        counteredByEnemyElement: null,
        countersEnemyElement: 'metal',
        estimatedIncomingDamage: 16,
        estimatedNetDamage: 16,
        isForcedSwitch: false,
        badgeTone: 'advantage',
        lethalRisk: false,
        highRisk: true,
        badgeLabel: '克制',
        tooltip: '五行克制当前敌方，但本回合敌方蓄力重击需留意承伤',
      },
      eotWarning: {
        corrodeDamage: 0,
        echoDamage: 12,
        totalDamage: 12,
        netHpDamage: 12,
        lethalRisk: false,
        badgeLabel: '末-12',
        tooltip: '回合末余响预计损血 12',
      },
    },
    {
      instanceId: 'ally-3',
      speciesId: 'corrode_moss',
      name: '蚀苔兽',
      clan: 'corrode',
      element: 'earth',
      side: 'ally',
      row: 'front',
      hp: 50,
      maxHp: 50,
      shield: 4,
      weakness: 0,
      hostility: 0,
      charge: 3,
      maxCharge: 3,
      isActive: false,
      isBoss: false,
      affixes: [],
      statuses: [],
      switchForecast: {
        matchup: 'disadvantage',
        counteredByEnemyElement: 'wood',
        countersEnemyElement: null,
        estimatedIncomingDamage: 22,
        estimatedNetDamage: 18,
        isForcedSwitch: false,
        badgeTone: 'disadvantage',
        lethalRisk: false,
        highRisk: false,
        badgeLabel: '遭克',
        tooltip: '遭敌方五行克制，换入承受额外伤害',
      },
    },
  ];
}

function buildRichRelics(): readonly RelicView[] {
  return [
    {
      id: 'lantern_wick',
      name: '长明灯芯',
      category: 'dungeon',
      upside: '探索视野 +1 格',
      downside: '首回合受到伤害 +10%',
      charges: null,
      active: true,
      synergyTags: [{ tag: 'sustain', label: '续命' }],
    },
    {
      id: 'bond_bell',
      name: '镇魂铜铃',
      category: 'pact',
      upside: '结契成功率 +8%',
      downside: '撤退时本层敌意额外 +4',
      charges: 2,
      active: true,
      synergyTags: [{ tag: 'bond', label: '灵契' }],
    },
    {
      id: 'ember_ash',
      name: '余烬残灰',
      category: 'combat',
      upside: '残薪技伤害 +15%',
      downside: '无',
      charges: 1,
      active: true,
      synergyTags: [{ tag: 'ember', label: '残薪' }],
    },
  ];
}

function buildRichSynergies(): readonly RelicSynergyBadgeView[] {
  return [
    {
      tag: 'bond',
      label: '灵契',
      count: 2,
      tier: 1,
      nextThreshold: 3,
      pillLabel: '✦ 灵契 2件',
      tooltip: '灵契共鸣（2件）：结契成功率 +7%',
      activeBonusSummary: '结契成功率 +7%',
      nextBonusSummary: '结契成功率 +14% 且每战首次结契不涨敌意',
    },
    {
      tag: 'sustain',
      label: '续命',
      count: 3,
      tier: 2,
      nextThreshold: null,
      pillLabel: '❖ 续命 3件·极鸣',
      tooltip: '续命极鸣（3件）：每战回血 +8 且护盾增益',
      activeBonusSummary: '每战回血 +8 且护盾增益',
      nextBonusSummary: null,
    },
  ];
}

function buildRichSkills(): readonly SkillSlotView[] {
  const s0 = CONTENT_PACK.skills[0]!;
  const s1 = CONTENT_PACK.skills[1]!;
  const s2 = CONTENT_PACK.skills[2]!;
  return [
    {
      skillIndex: 0,
      id: s0.id,
      keyHint: 'J',
      name: s0.name,
      rowTarget: 'front',
      costTag: null,
      castable: true,
      description: '对前排目标造成基础打击并积攒 1 点充能',
      impactPreview: {
        targetSummary: '目标：霜羽枭（前排）',
        matchupTag: '克制 ×1.25',
        matchupTone: 'advantage',
        effectSummary: '预计 14-16 伤 · 充能 +1',
      },
    },
    {
      skillIndex: 1,
      id: s1.id,
      keyHint: 'K',
      name: s1.name,
      rowTarget: 'back',
      costTag: '耗1能',
      castable: true,
      description: '越排压制后排目标并削减护盾',
      impactPreview: {
        targetSummary: '目标：暗影蛾（后排）',
        matchupTag: '均势',
        matchupTone: 'neutral',
        effectSummary: '预计 18 伤 · 破盾 6',
      },
    },
    {
      skillIndex: 2,
      id: s2.id,
      keyHint: 'L',
      name: s2.name,
      rowTarget: 'front',
      costTag: '耗3能',
      castable: false,
      blockedReason: '充能不足（需 3 点）',
      description: '消耗全部充能释放高阶秘技',
      impactPreview: {
        targetSummary: '目标：霜羽枭（前排）',
        matchupTag: '受克 ×0.8',
        matchupTone: 'disadvantage',
        effectSummary: '预计 24 伤 · 附加虚弱',
      },
    },
  ];
}

function buildRichBattle(party: readonly UnitView[], overrides?: Partial<BattleView>): BattleView {
  const foes: readonly UnitView[] = [
    {
      instanceId: 'foe-1',
      speciesId: 'frost_owl',
      name: '霜羽枭',
      clan: 'seal',
      element: 'metal',
      side: 'foe',
      row: 'front',
      hp: 42,
      maxHp: 60,
      shield: 6,
      weakness: 25,
      hostility: 6,
      charge: 1,
      maxCharge: 3,
      isActive: true,
      isBoss: false,
      affixes: [],
    },
    {
      instanceId: 'foe-2',
      speciesId: 'mire_moth',
      name: '暗影蛾',
      clan: 'corrode',
      element: 'water',
      side: 'foe',
      row: 'back',
      hp: 34,
      maxHp: 38,
      shield: 0,
      weakness: 10,
      hostility: 4,
      charge: 0,
      maxCharge: 2,
      isActive: false,
      isBoss: false,
      affixes: [],
    },
  ];

  const base: BattleView = {
    turn: 3,
    isBoss: false,
    isEliteTrial: false,
    canFlee: true,
    fleeHostilityDelta: 10,
    enemyEnrageStacks: 1,
    livingFoeCount: 2,
    selectedTargetName: '霜羽枭',
    selectedTargetRow: 'front',
    allies: party,
    foes,
    activeSkills: buildRichSkills(),
    binding: {
      targetInstanceId: 'foe-1',
      targetSpeciesId: 'frost_owl',
      targetName: '霜羽枭',
      targetElement: 'metal',
      targetRow: 'front',
      targetHp: 42,
      targetMaxHp: 60,
      targetShield: 6,
      chancePct: 58,
      attemptsRemaining: 2,
      maxAttempts: 3,
      conditionMet: true,
      bondConditionLabel: '目标生命低于 75%',
      bondConditionProgress: '42/45',
      effectiveHostility: 16,
      enrageStacks: 1,
      pactSetupHint: '可压低敌方气血后按 [P] 结契',
      breakdown: {
        basePct: 35,
        weaknessBonusPct: 20,
        sameClanCount: 1,
        sameClanBonusPct: 8,
        hostilityPenaltyPct: 8,
        floorHostility: 10,
        targetHostility: 6,
        relicAffixBonusPct: 3,
        relicAffixBonusDetails: ['镇魂铜铃 +8%', '词条减益 -5%'],
      },
    },
    recentEvents: [],
  };
  return { ...base, ...overrides };
}

function buildExploreBaseVm(): UiViewModel {
  const run = createRun(202604, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'ember_candle' },
      { speciesId: 'corrode_moss' },
    ],
    content: CONTENT_PACK,
    rollStarterAffixes: true,
    shrineChoiceMode: true,
  });
  const base = projectRunStateToViewModel(run, { content: CONTENT_PACK });
  const party = buildRichParty();
  const floorTelemetry: FloorTelemetryView = {
    exploredPct: 42,
    remainingRoamers: 3,
    discoveredUnclaimedRelics: 1,
    discoveredUnclaimedSanctuaries: 1,
    discoveredUnopenedVaults: 1,
    discoveredActiveTraps: 1,
    altarUnspent: 1,
    eliteTrialUnresolved: 0,
    stairsStatus: 'locked_boss',
    stairsLabel: '石阶·镇守锁',
  };
  const floorTheme: FloorThemeView = {
    ruleId: 'stele_mist',
    turn: 12,
    chipLabel: '迷雾·微澜',
    tone: 'mist',
    title: '夜雾回廊',
    detail: '视野缩减 1 格，灯火格照亮更远',
    tidePhase: 'calm',
  };
  const codex: CodexView = {
    ...base.codex,
    boundSpeciesCount: 4,
    totalSpecies: 24,
    completionPct: 17,
    entries: [
      ...base.codex.entries,
      {
        speciesId: 'frost_owl',
        name: '霜羽枭',
        clan: 'seal',
        element: 'metal',
        discovered: true,
        boundCount: 0,
        rarity: 'uncommon',
        lore: '栖于寒石廊的霜羽夜兽',
        signatureAffixes: [],
        bondHint: '压低气血即可结契',
      },
      {
        speciesId: 'mire_moth',
        name: '暗影蛾',
        clan: 'corrode',
        element: 'water',
        discovered: true,
        boundCount: 2,
        rarity: 'common',
        lore: '潜行后排的蚀雾飞蛾',
        signatureAffixes: [],
        bondHint: '带有刻印状态可结契',
      },
    ],
  };

  return {
    ...base,
    phase: 'explore',
    seedLabel: 'SEED #202604',
    audioMuted: false,
    saveStatusLabel: '✓ 进度已保存',
    latestEventLine: '踏入夜墟深廊，灯火微微摇曳',
    dungeon: {
      ...base.dungeon,
      floor: 2,
      maxFloor: 5,
      floorTitle: '寒石长廊',
      turn: 12,
      floorHostility: 10,
      chasingCount: 1,
      floorTelemetry,
      floorTheme,
    },
    party,
    relics: buildRichRelics(),
    relicSynergies: buildRichSynergies(),
    codex,
    battle: null,
    onboarding: {
      mode: 'explore',
      stepTag: '指引 1/2',
      text: '按方向键探索夜墟，靠近游荡夜兽进入战斗',
      highlightAction: null,
    },
    relicToast: {
      id: 'bond_bell',
      name: '镇魂铜铃',
      category: 'pact',
      totalRelics: 3,
      upside: '结契成功率 +8%',
      downside: '撤退时本层敌意额外 +4',
    },
  };
}

function cloneExploreVm(vm: UiViewModel): UiViewModel {
  return {
    ...vm,
    dungeon: {
      ...vm.dungeon,
      floorTelemetry: vm.dungeon.floorTelemetry ? { ...vm.dungeon.floorTelemetry } : undefined,
      floorTheme: vm.dungeon.floorTheme ? { ...vm.dungeon.floorTheme } : undefined,
    },
    party: vm.party.map((u) => ({
      ...u,
      affixes: u.affixes.map((a) => ({ ...a })),
      statuses: u.statuses ? u.statuses.map((s) => ({ ...s })) : undefined,
      clanTelemetry: u.clanTelemetry ? { ...u.clanTelemetry } : undefined,
      switchForecast: u.switchForecast ? { ...u.switchForecast } : undefined,
      eotWarning: u.eotWarning ? { ...u.eotWarning } : undefined,
    })),
    relics: vm.relics.map((r) => ({
      ...r,
      synergyTags: r.synergyTags ? r.synergyTags.map((t) => ({ ...t })) : undefined,
    })),
    relicSynergies: vm.relicSynergies ? vm.relicSynergies.map((s) => ({ ...s })) : undefined,
    codex: { ...vm.codex, entries: vm.codex.entries.map((e) => ({ ...e })) },
    onboarding: vm.onboarding ? { ...vm.onboarding } : null,
    relicToast: vm.relicToast ? { ...vm.relicToast } : null,
  };
}

function cloneBattleVm(vm: UiViewModel): UiViewModel {
  const cloned = cloneExploreVm(vm);
  const b = vm.battle!;
  const binding = b.binding!;
  const rawDetails = binding.breakdown.relicAffixBonusDetails;
  return {
    ...cloned,
    battle: {
      ...b,
      allies: cloned.party,
      foes: b.foes.map((f) => ({ ...f, affixes: f.affixes.map((a) => ({ ...a })) })),
      activeSkills: b.activeSkills?.map((s) => ({
        ...s,
        impactPreview: s.impactPreview ? { ...s.impactPreview } : undefined,
      })),
      binding: {
        ...binding,
        breakdown: {
          ...binding.breakdown,
          ...(rawDetails !== undefined ? { relicAffixBonusDetails: [...rawDetails] } : {}),
        },
      },
    },
  };
}

function createInteractiveHandlers(): UiActionHandlers {
  return {
    onSelectPartySlot: vi.fn(),
    onUseSkill: vi.fn(),
    onAttemptPact: vi.fn(),
    onCycleTarget: vi.fn(),
    onFlee: vi.fn(),
    onOpenCodex: vi.fn(),
    onToggleMute: vi.fn(),
    onToggleMotionMode: vi.fn(),
    onManualSave: vi.fn(),
    onDismissOnboarding: vi.fn(),
    onDismissRelicToast: vi.fn(),
  };
}

interface HelperCallCounts {
  trim: number;
  map: number;
  filter: number;
  join: number;
  some: number;
  find: number;
  total: () => number;
}

function measureHelperCalls(fn: () => void): HelperCallCounts {
  const counts = {
    trim: 0,
    map: 0,
    filter: 0,
    join: 0,
    some: 0,
    find: 0,
    total(): number {
      return this.trim + this.map + this.filter + this.join + this.some + this.find;
    },
  };

  const origTrim = String.prototype.trim;
  const origMap = Array.prototype.map;
  const origFilter = Array.prototype.filter;
  const origJoin = Array.prototype.join;
  const origSome = Array.prototype.some;
  const origFind = Array.prototype.find;

  String.prototype.trim = function patchedTrim(this: string): string {
    counts.trim += 1;
    return origTrim.call(this);
  };
  Array.prototype.map = function patchedMap(this: unknown[], cb: Parameters<typeof origMap>[0], thisArg?: unknown) {
    counts.map += 1;
    return origMap.call(this, cb, thisArg);
  } as typeof Array.prototype.map;
  Array.prototype.filter = function patchedFilter(
    this: unknown[],
    cb: Parameters<typeof origFilter>[0],
    thisArg?: unknown,
  ) {
    counts.filter += 1;
    return origFilter.call(this, cb, thisArg);
  } as typeof Array.prototype.filter;
  Array.prototype.join = function patchedJoin(this: unknown[], sep?: string): string {
    counts.join += 1;
    return origJoin.call(this, sep);
  };
  Array.prototype.some = function patchedSome(
    this: unknown[],
    cb: Parameters<typeof origSome>[0],
    thisArg?: unknown,
  ): boolean {
    counts.some += 1;
    return origSome.call(this, cb, thisArg);
  };
  Array.prototype.find = function patchedFind(
    this: unknown[],
    cb: Parameters<typeof origFind>[0],
    thisArg?: unknown,
  ) {
    counts.find += 1;
    return origFind.call(this, cb, thisArg);
  } as typeof Array.prototype.find;

  try {
    fn();
  } finally {
    String.prototype.trim = origTrim;
    Array.prototype.map = origMap;
    Array.prototype.filter = origFilter;
    Array.prototype.join = origJoin;
    Array.prototype.some = origSome;
    Array.prototype.find = origFind;
  }

  return counts;
}

// =============================================================================
// Test Suite
// =============================================================================

let activeDom: InstalledDom | null = null;

afterEach(() => {
  if (activeDom !== null) {
    activeDom.restore();
    activeDom = null;
  }
});

describe('HUD update() hot-path performance & exact DOM parity', () => {
  it('maintains 100% exact DOM snapshot parity across explore, sanctuary, battle, boss, victory/defeat, and motion/stimulus toggles', () => {
    activeDom = installTrackedDom();
    const handlers = createInteractiveHandlers();
    const incHost = activeDom.createHost();
    const hudInc = mountHud(incHost as unknown as HTMLElement, handlers);

    const exploreVm = buildExploreBaseVm();
    const battleVm: UiViewModel = {
      ...exploreVm,
      phase: 'battle',
      battle: buildRichBattle(exploreVm.party),
      onboarding: {
        mode: 'battle_attack',
        stepTag: '战中指引',
        text: '先削弱目标气血与护盾，再按 [P] 尝试结契',
        highlightAction: 'skill0',
      },
      relicToast: null,
    };

    // Mutated battle turn: HP drops to low, shield changes, charge fills, slot 2 active, back target selected, front cleared, enrage +2, codex bound
    const battleTurnParty: readonly UnitView[] = [
      {
        ...exploreVm.party[0]!,
        hp: 12,
        shield: 0,
        charge: 3,
        isActive: false,
        statuses: [{ id: 'corrode', tone: 'corrode', shortLabel: '蚀', stacks: 3, duration: 1 }],
        switchForecast: {
          matchup: 'neutral',
          counteredByEnemyElement: null,
          countersEnemyElement: null,
          estimatedIncomingDamage: 18,
          estimatedNetDamage: 18,
          isForcedSwitch: false,
          badgeTone: 'lethal',
          lethalRisk: true,
          highRisk: true,
          badgeLabel: '危·致死',
          tooltip: '换入预计遭到敌方击倒',
        },
        eotWarning: {
          corrodeDamage: 14,
          echoDamage: 0,
          totalDamage: 14,
          netHpDamage: 14,
          lethalRisk: true,
          badgeLabel: '末-14!',
          tooltip: '回合末侵蚀将致死',
        },
      },
      {
        ...exploreVm.party[1]!,
        hp: 0,
        shield: 0,
        isActive: false,
        affixes: [
          { id: 'steady_shell', name: '稳壳', polarity: 'tradeoff', summary: '防 +2 速 -1' },
          { id: 'cursed_ash', name: '枯灰', polarity: 'cursed', summary: '充能减缓' },
        ],
      },
      {
        ...exploreVm.party[2]!,
        hp: 40,
        shield: 10,
        charge: 2,
        isActive: true,
      },
    ];

    const baseBinding = battleVm.battle!.binding!;
    const battleTurnVm: UiViewModel = {
      ...battleVm,
      dungeon: { ...battleVm.dungeon, floorHostility: 18, turn: 15 },
      latestEventLine: '残烛灵退场，蚀苔兽接替主战',
      party: battleTurnParty,
      battle: buildRichBattle(battleTurnParty, {
        turn: 6,
        enemyEnrageStacks: 2,
        livingFoeCount: 2,
        selectedTargetName: '暗影蛾',
        selectedTargetRow: 'back',
        foes: [
          { ...battleVm.battle!.foes[0]!, hp: 0 },
          { ...battleVm.battle!.foes[1]!, hp: 20, shield: 4 },
        ],
        binding: {
          ...baseBinding,
          targetInstanceId: 'foe-2',
          targetSpeciesId: 'mire_moth',
          targetName: '暗影蛾',
          targetElement: 'water',
          targetRow: 'back',
          targetHp: 20,
          targetMaxHp: 38,
          targetShield: 4,
          chancePct: 76,
          attemptsRemaining: 0,
          maxAttempts: 3,
          conditionMet: false,
          bondConditionLabel: '目标带有刻印状态',
          bondConditionProgress: '0/1',
          pactSetupHint: '遭克慎入 · 建议换阵',
          breakdown: {
            basePct: 40,
            weaknessBonusPct: 12,
            sameClanCount: 0,
            sameClanBonusPct: 0,
            hostilityPenaltyPct: 14,
            floorHostility: 18,
            targetHostility: 10,
            relicAffixBonusPct: -4,
            relicAffixBonusDetails: ['异变词条 -4%'],
          },
        },
        activeSkills: [
          { ...battleVm.battle!.activeSkills![0]!, castable: true },
          { ...battleVm.battle!.activeSkills![1]!, castable: false, blockedReason: '冷却中' },
        ],
      }),
      onboarding: {
        mode: 'battle_pact',
        stepTag: '战中指引 2/2',
        text: '条件达成后按 [P] 结契',
        highlightAction: 'pact',
      },
    };

    // Back-row guarded target (front foe still alive -> exercises back-snipe skill scanning)
    const battleBackGuardedVm: UiViewModel = {
      ...battleVm,
      battle: buildRichBattle(exploreVm.party, {
        selectedTargetName: '暗影蛾',
        selectedTargetRow: 'back',
        binding: {
          ...baseBinding,
          targetInstanceId: 'foe-2',
          targetSpeciesId: 'mire_moth',
          targetName: '暗影蛾',
          targetElement: 'water',
          targetRow: 'back',
          targetHp: 34,
          targetMaxHp: 38,
          targetShield: 0,
        },
      }),
    };

    // Boss battle with 1 empty party slot & depleted relic
    const bossParty: readonly UnitView[] = [exploreVm.party[0]!, exploreVm.party[2]!];
    const bossVm: UiViewModel = {
      ...battleVm,
      party: bossParty,
      relics: [
        { ...exploreVm.relics[0]!, active: false },
        { ...exploreVm.relics[1]!, charges: 0, active: false },
      ],
      relicSynergies: [],
      battle: buildRichBattle(bossParty, {
        isBoss: true,
        canFlee: false,
        livingFoeCount: 1,
        foes: [{ ...battleVm.battle!.foes[0]!, isBoss: true, name: '寒渊镇守' }],
        binding: {
          ...baseBinding,
          targetName: '寒渊镇守',
          chancePct: 22,
          attemptsRemaining: 1,
          maxAttempts: 1,
          conditionMet: true,
          bondConditionLabel: '破除首领护盾',
          bondConditionProgress: '',
          pactSetupHint: '',
          breakdown: {
            basePct: 20,
            weaknessBonusPct: 10,
            sameClanCount: 1,
            sameClanBonusPct: 5,
            hostilityPenaltyPct: 13,
            relicAffixBonusPct: 0,
          },
        },
      }),
    };

    // Sanctuary modal blocking whisper & relicToast
    const sanctuaryVm: UiViewModel = {
      ...exploreVm,
      saveNotice: { text: '本地存档已同步', tone: 'saved' },
      sanctuaryPrompt: {
        sanctuaryId: 'sanc-1',
        floor: 2,
        floorHostility: 10,
        livingCount: 3,
        faintedCount: 0,
        partyCount: 3,
        kindleLivingHealPct: 50,
        kindleRevivePct: 30,
        kindleHostilityDelta: 6,
        kindleTotalHeal: 36,
        meditateHostilityRelief: 8,
        meditateActualHostilityDelta: -8,
        meditateLivingHealPct: 20,
        meditateTotalHeal: 12,
        meditateChargeGain: 1,
      },
    };

    // Victory & Defeat phases
    const victoryVm: UiViewModel = {
      ...exploreVm,
      phase: 'victory',
      battle: null,
      audioMuted: true,
      saveStatusLabel: '⚠ 存档配额紧张',
      saveNotice: { text: '本地存储接近上限', tone: 'warn' },
      onboarding: null,
    };

    const defeatVm: UiViewModel = {
      ...exploreVm,
      phase: 'gameover',
      battle: null,
      relics: [],
      relicSynergies: [],
      relicToast: null,
      latestEventLine: '',
      saveStatusLabel: '',
      dungeon: {
        ...exploreVm.dungeon,
        floorHostility: undefined,
        chasingCount: 0,
        floorTelemetry: undefined,
        floorTheme: undefined,
      },
      seedLabel: '',
    };

    const scenarios: ReadonlyArray<{
      readonly label: string;
      readonly vm: UiViewModel;
      readonly options: HudUpdateOptions;
      readonly osReduced?: boolean;
    }> = [
      { label: 'explore-initial', vm: exploreVm, options: { isPreview: false, motionMode: 'full' } },
      { label: 'explore-reduced-motion', vm: exploreVm, options: { isPreview: false, motionMode: 'reduced' } },
      { label: 'explore-sanctuary-modal', vm: sanctuaryVm, options: { isPreview: false, motionMode: 'full' } },
      { label: 'battle-entrance-fade', vm: battleVm, options: { isPreview: false, motionMode: 'full', battleHudAlpha: 0.45 } },
      { label: 'battle-live-full', vm: battleVm, options: { isPreview: false, motionMode: 'full', battleHudAlpha: 1 } },
      { label: 'battle-back-guarded', vm: battleBackGuardedVm, options: { isPreview: false, motionMode: 'full', battleHudAlpha: 1 } },
      { label: 'battle-turn-mutated', vm: battleTurnVm, options: { isPreview: false, motionMode: 'full', battleHudAlpha: 1 } },
      { label: 'battle-boss-2slots', vm: bossVm, options: { isPreview: false, motionMode: 'reduced', battleHudAlpha: 1 } },
      { label: 'battle-outro', vm: battleVm, options: { isPreview: false, inBattleOutro: true, motionMode: 'full' } },
      { label: 'explore-return', vm: exploreVm, options: { isPreview: false, motionMode: 'full' } },
      { label: 'victory-warn-muted', vm: victoryVm, options: { isPreview: false, reducedStimulus: true } },
      { label: 'defeat-empty-relics', vm: defeatVm, options: { isPreview: false, reducedStimulus: false } },
      { label: 'preview-os-reduced', vm: exploreVm, options: { isPreview: true, osReducedMotion: true }, osReduced: true },
    ];

    for (const sc of scenarios) {
      activeDom.setOsReducedMotion(sc.osReduced === true);
      hudInc.update(sc.vm, sc.options);

      const freshHost = activeDom.createHost();
      const hudFresh = mountHud(freshHost as unknown as HTMLElement, handlers);
      // Mirror container.dataset.ncMotion when options have no explicit motion override
      if (sc.options.motionMode === undefined && sc.options.reducedStimulus === undefined) {
        if (incHost.rawDataset.ncMotion !== undefined) {
          freshHost.rawDataset.ncMotion = incHost.rawDataset.ncMotion;
        }
      }
      hudFresh.update(sc.vm, sc.options);

      const incSnap = serializeDomNode(incHost);
      const freshSnap = serializeDomNode(freshHost);
      expect(incSnap, `DOM parity mismatch at scenario "${sc.label}"`).toEqual(freshSnap);

      hudFresh.destroy();
    }

    // Also verify interactive skill inspect cycle updates cleanly and clears
    hudInc.update(battleVm, { isPreview: false, motionMode: 'full', battleHudAlpha: 1 });
    expect(hudInc.cycleSkillInspect?.()).toBe(0);
    expect(hudInc.cycleSkillInspect?.()).toBe(1);
    expect(hudInc.cycleSkillInspect?.()).toBe(2);
    expect(hudInc.cycleSkillInspect?.()).toBeNull();
    hudInc.clearSkillInspect?.();

    hudInc.destroy();
  });

  it('enforces zero steady-state DOM reads/writes and zero array/trim churn across 50 explore + 50 battle frames', () => {
    activeDom = installTrackedDom();
    const handlers = createInteractiveHandlers();
    const host = activeDom.createHost();
    const hud = mountHud(host as unknown as HTMLElement, handlers);

    const exploreVm = buildExploreBaseVm();
    const exploreOpts: HudUpdateOptions = {
      isPreview: false,
      inBattleOutro: false,
      motionMode: 'full',
      reducedStimulus: false,
      osReducedMotion: false,
      battleHudAlpha: 1,
    };

    // Warm up explore
    hud.update(exploreVm, exploreOpts);

    // Pre-build 50 cloned explore snapshots (simulating fresh projectRunStateToViewModel objects)
    const exploreClones: UiViewModel[] = [];
    for (let i = 0; i < 50; i += 1) {
      exploreClones.push(cloneExploreVm(exploreVm));
    }

    resetDomMetrics(activeDom.metrics);
    const exploreHelpers = measureHelperCalls(() => {
      for (let i = 0; i < 50; i += 1) {
        hud.update(exploreClones[i]!, exploreOpts);
      }
    });
    const exploreReads = activeDom.metrics.reads;
    const exploreWrites = activeDom.metrics.writes;

    // Warm up battle
    const battleVm: UiViewModel = {
      ...exploreVm,
      phase: 'battle',
      battle: buildRichBattle(exploreVm.party),
      onboarding: {
        mode: 'battle_attack',
        stepTag: '战中指引',
        text: '先压低目标气血再结契',
        highlightAction: 'skill0',
      },
      relicToast: null,
    };
    hud.update(battleVm, exploreOpts);

    const battleClones: UiViewModel[] = [];
    for (let i = 0; i < 50; i += 1) {
      battleClones.push(cloneBattleVm(battleVm));
    }

    resetDomMetrics(activeDom.metrics);
    const battleHelpers = measureHelperCalls(() => {
      for (let i = 0; i < 50; i += 1) {
        hud.update(battleClones[i]!, exploreOpts);
      }
    });
    const battleReads = activeDom.metrics.reads;
    const battleWrites = activeDom.metrics.writes;

    hud.destroy();

    const summary = `explore(w=${exploreWrites},r=${exploreReads},h=${exploreHelpers.total()}) battle(w=${battleWrites},r=${battleReads},h=${battleHelpers.total()})`;
    expect(exploreWrites, `50 steady explore writes [${summary}]`).toBe(0);
    expect(exploreReads, `50 steady explore reads [${summary}]`).toBe(0);
    expect(exploreHelpers.total(), `50 steady explore helpers [${summary}]`).toBe(0);

    expect(battleWrites, `50 steady battle writes [${summary}]`).toBe(0);
    expect(battleReads, `50 steady battle reads [${summary}]`).toBe(0);
    expect(battleHelpers.total(), `50 steady battle helpers [${summary}]`).toBe(0);
  });

  it('slashes redundant DOM writes/reads and allocations across 50 battle turns, 50 explore ticks, and 30 battle entrance alpha frames', () => {
    activeDom = installTrackedDom();
    const handlers = createInteractiveHandlers();
    const host = activeDom.createHost();
    const hud = mountHud(host as unknown as HTMLElement, handlers);

    const baseExplore = buildExploreBaseVm();
    const opts: HudUpdateOptions = {
      isPreview: false,
      inBattleOutro: false,
      motionMode: 'full',
      reducedStimulus: false,
      osReducedMotion: false,
      battleHudAlpha: 1,
    };

    // 1. 50 incremental explore ticks (turn + chasingCount / saveStatusLabel / floorHostility / latestEventLine rotate)
    hud.update(baseExplore, opts);
    const exploreTickVms: UiViewModel[] = [];
    for (let i = 1; i <= 50; i += 1) {
      const cloned = cloneExploreVm(baseExplore);
      exploreTickVms.push({
        ...cloned,
        saveStatusLabel: i % 2 === 0 ? '✓ 进度已保存' : '保存中…',
        latestEventLine: `第 ${i} 步：廊道深处传来低鸣`,
        dungeon: {
          ...cloned.dungeon,
          turn: 12 + i,
          chasingCount: i % 3,
          floorHostility: 10 + (i % 5),
        },
      });
    }

    resetDomMetrics(activeDom.metrics);
    for (let i = 0; i < 50; i += 1) {
      hud.update(exploreTickVms[i]!, opts);
    }
    const exploreTickWrites = activeDom.metrics.writes;
    const exploreTickReads = activeDom.metrics.reads;

    // 2. 50 battle turn ticks (active ally HP, battle turn, chancePct, target HP, latestEventLine mutate each turn)
    const baseBattle: UiViewModel = {
      ...baseExplore,
      phase: 'battle',
      battle: buildRichBattle(baseExplore.party),
      onboarding: null,
      relicToast: null,
    };
    hud.update(baseBattle, opts);

    const battleTurnVms: UiViewModel[] = [];
    for (let i = 1; i <= 50; i += 1) {
      const cloned = cloneBattleVm(baseBattle);
      const nextHp = 24 + (i % 30);
      const nextChance = 35 + (i % 55);
      const nextTargetHp = 15 + (i % 40);
      const nextParty: readonly UnitView[] = [
        { ...cloned.party[0]!, hp: nextHp },
        cloned.party[1]!,
        cloned.party[2]!,
      ];
      battleTurnVms.push({
        ...cloned,
        latestEventLine: `第 ${i} 回合：檐回声受创，剩余生命 ${nextHp}`,
        party: nextParty,
        battle: {
          ...cloned.battle!,
          turn: 3 + i,
          allies: nextParty,
          binding: {
            ...cloned.battle!.binding!,
            chancePct: nextChance,
            targetHp: nextTargetHp,
          },
        },
      });
    }

    resetDomMetrics(activeDom.metrics);
    const battleTurnHelpers = measureHelperCalls(() => {
      for (let i = 0; i < 50; i += 1) {
        hud.update(battleTurnVms[i]!, opts);
      }
    });
    const battleTurnWrites = activeDom.metrics.writes;
    const battleTurnReads = activeDom.metrics.reads;

    // 3. 30 battle entrance alpha fade frames via setBattleHudAlpha
    resetDomMetrics(activeDom.metrics);
    for (let i = 0; i <= 29; i += 1) {
      hud.setBattleHudAlpha?.(i / 29);
    }
    const alphaReads = activeDom.metrics.reads;

    hud.destroy();

    const turnSummary =
      `exploreTicks(w=${exploreTickWrites},r=${exploreTickReads}) ` +
      `battleTurns(w=${battleTurnWrites},r=${battleTurnReads},arr=${battleTurnHelpers.map + battleTurnHelpers.filter + battleTurnHelpers.some + battleTurnHelpers.find},trim=${battleTurnHelpers.trim}) ` +
      `alpha(r=${alphaReads})`;

    expect(
      exploreTickWrites,
      `50 explore ticks must stay <= 500 DOM writes [${turnSummary}]`,
    ).toBeLessThanOrEqual(500);
    expect(
      exploreTickReads,
      `50 explore ticks must perform 0 DOM reads [${turnSummary}]`,
    ).toBe(0);

    expect(
      battleTurnWrites,
      `50 battle turn ticks must stay <= 900 DOM writes [${turnSummary}]`,
    ).toBeLessThanOrEqual(900);
    expect(
      battleTurnReads,
      `50 battle turn ticks must perform 0 DOM reads [${turnSummary}]`,
    ).toBe(0);
    expect(
      battleTurnHelpers.map + battleTurnHelpers.filter + battleTurnHelpers.some + battleTurnHelpers.find,
      `50 battle turn ticks must perform 0 array map/filter/some/find calls [${turnSummary}]`,
    ).toBe(0);

    expect(
      alphaReads,
      `30 setBattleHudAlpha fade frames must perform 0 DOM reads [${turnSummary}]`,
    ).toBe(0);
  });

  it('[Audit-C55-Fixes] closes battle->defeat stale telemetry, real-browser tabindex reflection, factorBonusDetails whitespace/in-place mutation, and status whitespace/NaN cache traps', () => {
    activeDom = installTrackedDom();
    const handlers = createInteractiveHandlers();
    const host = activeDom.createHost();
    const hud = mountHud(host as unknown as HTMLElement, handlers);
    const opts: HudUpdateOptions = {
      isPreview: false,
      inBattleOutro: false,
      motionMode: 'full',
      reducedStimulus: false,
      osReducedMotion: false,
      battleHudAlpha: 1,
    };

    const findAllByClass = (root: TrackedElement, cls: string): TrackedElement[] => {
      const out: TrackedElement[] = [];
      const walk = (el: TrackedElement): void => {
        if (el.peekClassName().split(/\s+/).includes(cls)) out.push(el);
        for (const c of el.children) walk(c);
      };
      walk(root);
      return out;
    };

    try {
      const exploreBase = buildExploreBaseVm();
      const battleBase: UiViewModel = {
        ...exploreBase,
        phase: 'battle',
        battle: buildRichBattle(exploreBase.party),
      };

      // 1. Explore (populated floorTelemetry + floorTheme) -> Battle -> Defeat (both undefined):
      //    floorTelemetryEl MUST be hidden and cleared, NOT left showing stale pre-battle chips!
      hud.update(exploreBase, opts);
      const telemetryEl = host.findByClass('nc-floor-telemetry')!;
      expect(telemetryEl).toBeDefined();
      expect(telemetryEl.peekHidden()).toBe(false);
      expect(telemetryEl.children.length).toBeGreaterThan(0);

      hud.update(battleBase, opts);
      const defeatNoTelemetry: UiViewModel = {
        ...exploreBase,
        phase: 'gameover',
        battle: null,
        dungeon: {
          ...exploreBase.dungeon,
          floorTelemetry: undefined,
          floorTheme: undefined,
        },
      };
      hud.update(defeatNoTelemetry, opts);
      expect(telemetryEl.peekHidden(), 'battle->defeat with empty telemetry must hide floorTelemetryEl').toBe(true);
      expect(telemetryEl.children.length, 'battle->defeat with empty telemetry must clear stale chips').toBe(0);

      // 2. Real-browser tabindex reflection on party slot wraps:
      //    Living & empty slots MUST NOT receive tabindex="-1"; fainted-with-affix on FIRST render MUST get tabindex="0"
      const livingWraps = findAllByClass(host, 'nc-party-slot-wrap');
      expect(livingWraps.length).toBe(3);
      for (let i = 0; i < livingWraps.length; i += 1) {
        expect(
          livingWraps[i]!.attributes.get('tabindex') ?? null,
          `living/empty slot ${i} must not have reflected tabindex="-1"`,
        ).toBeNull();
      }

      const freshHost = activeDom.createHost();
      const faintedHud = mountHud(freshHost as unknown as HTMLElement, handlers);
      const firstRenderFaintedVm: UiViewModel = {
        ...battleBase,
        party: [
          {
            ...battleBase.party[0]!,
            hp: 0,
            affixes: [
              { id: 'aff_1', name: '夜鸣', polarity: 'positive', summary: '速度提升' },
            ],
          },
          ...battleBase.party.slice(1),
        ],
      };
      faintedHud.update(firstRenderFaintedVm, opts);
      const faintedWraps = findAllByClass(freshHost, 'nc-party-slot-wrap');
      expect(faintedWraps[0]!.peekTabIndex(), 'first-render fainted slot with affixes must set tabIndex=0').toBe(0);
      expect(faintedWraps[0]!.attributes.get('tabindex')).toBe('0');
      expect(faintedWraps[1]!.attributes.get('tabindex') ?? null).toBeNull();
      expect(faintedWraps[2]!.attributes.get('tabindex') ?? null).toBeNull();
      // Transition fainted -> living removes tabindex cleanly without leaving tabindex="-1"
      faintedHud.update(battleBase, opts);
      expect(faintedWraps[0]!.peekTabIndex()).toBe(-1);
      expect(faintedWraps[0]!.attributes.get('tabindex') ?? null).toBeNull();
      faintedHud.destroy();

      // 3. factorBonusDetails: whitespace-only entry must NOT thrash DOM writes on steady cloned frames,
      //    AND in-place array mutation MUST update the rendered tooltip!
      const mutableDetails = ['   ', '遗物：灯芯 +10%'];
      const makeBonusBattle = (details: string[]): UiViewModel => ({
        ...battleBase,
        battle: {
          ...battleBase.battle!,
          binding: {
            ...battleBase.battle!.binding!,
            breakdown: {
              ...battleBase.battle!.binding!.breakdown,
              relicAffixBonusPct: 10,
              relicAffixBonusDetails: details,
            } as NonNullable<NonNullable<UiViewModel['battle']>['binding']>['breakdown'],
          },
        },
      });
      hud.update(makeBonusBattle(mutableDetails), opts);
      const bonusChip = findAllByClass(host, 'nc-factor-chip--pos').find((el) =>
        el.peekTitle().includes('净结契修正'),
      )!;
      expect(bonusChip).toBeDefined();
      expect(bonusChip.peekTitle()).toContain('遗物：灯芯 +10%');

      resetDomMetrics(activeDom.metrics);
      hud.update(makeBonusBattle([...mutableDetails]), opts);
      expect(
        activeDom.metrics.writes,
        'whitespace-only factorBonusDetails entry must not cause steady-frame DOM write thrash',
      ).toBe(0);

      // In-place mutation on the SAME array reference must still propagate to DOM
      const sameRefVm = makeBonusBattle(mutableDetails);
      hud.update(sameRefVm, opts);
      mutableDetails[1] = '遗物：古钟 +10%';
      hud.update(sameRefVm, opts);
      expect(bonusChip.peekTitle()).toContain('遗物：古钟 +10%');

      // 4. Party status whitespace-only shortLabel & NaN numeric fields in eotWarning / clanTelemetry
      //    must NOT trigger perpetual cache-miss DOM write thrashing on steady cloned frames!
      const makeEdgePartyBattle = (): UiViewModel => ({
        ...battleBase,
        party: [
          {
            ...battleBase.party[0]!,
            statuses: [
              { id: 'burn', tone: 'debuff', shortLabel: '   ', stacks: 2, duration: 2 },
              { id: 'ember', tone: 'ember', shortLabel: '焰', stacks: 2, duration: 2 },
            ],
            eotWarning: {
              corrodeDamage: 0,
              echoDamage: 0,
              totalDamage: Number.NaN,
              netHpDamage: Number.NaN,
              lethalRisk: false,
              badgeLabel: '余灼',
              tooltip: '持续伤害测试',
            },
            clanTelemetry: {
              corrodeStacks: 0,
              corrodeDefShred: Number.NaN,
              corrodeEotDamage: Number.NaN,
              sealStacks: 0,
              sealSlow: Number.NaN,
              echoStacks: 0,
              pendingEcho: 0,
              emberStacks: 2,
              emberBonusPct: 15,
            },
          },
          ...battleBase.party.slice(1),
        ],
      });
      hud.update(makeEdgePartyBattle(), opts);
      resetDomMetrics(activeDom.metrics);
      hud.update(makeEdgePartyBattle(), opts);
      expect(
        activeDom.metrics.writes,
        'whitespace-only status label & NaN eotWarning/clanTelemetry fields must cause 0 steady-frame DOM writes',
      ).toBe(0);
    } finally {
      hud.destroy();
    }
  });

  it('[Audit-G1-G3] prevents NaN relic.charges / skillIndex cache thrash and aligns isWhitespaceCode() with String.prototype.trim() for ASCII control chars', () => {
    activeDom = installTrackedDom();
    const handlers = createInteractiveHandlers();
    const host = activeDom.createHost();
    const hud = mountHud(host as unknown as HTMLElement, handlers);
    const opts: HudUpdateOptions = {
      isPreview: false,
      inBattleOutro: false,
      motionMode: 'full',
      reducedStimulus: false,
      osReducedMotion: false,
      battleHudAlpha: 1,
    };

    try {
      const exploreBase = buildExploreBaseVm();
      const battleBase: UiViewModel = {
        ...exploreBase,
        phase: 'battle',
        battle: buildRichBattle(exploreBase.party),
      };

      // G1: relic.charges === Number.NaN must NOT thrash clearRelicList() / canvas redraw on steady cloned frames
      const makeNaNRelicVm = (): UiViewModel => ({
        ...exploreBase,
        relics: [
          {
            id: 'r_nan',
            name: '残灯芯',
            category: 'dungeon',
            charges: Number.NaN,
            active: true,
            upside: '+1',
            downside: '无',
            synergyTags: [],
          },
        ],
      });
      hud.update(makeNaNRelicVm(), opts);
      resetDomMetrics(activeDom.metrics);
      hud.update(makeNaNRelicVm(), opts);
      expect(
        activeDom.metrics.writes,
        '[G1] relic with charges=NaN must incur 0 DOM writes on steady cloned frame',
      ).toBe(0);

      // G2: skill.skillIndex === Number.NaN must NOT thrash skill button DOM writes on steady cloned frames
      const makeNaNSkillVm = (): UiViewModel => ({
        ...battleBase,
        battle: {
          ...battleBase.battle!,
          activeSkills: (battleBase.battle!.activeSkills ?? []).map((sk, idx) =>
            idx === 0 ? { ...sk, skillIndex: Number.NaN } : { ...sk },
          ),
        },
      });
      hud.update(makeNaNSkillVm(), opts);
      resetDomMetrics(activeDom.metrics);
      hud.update(makeNaNSkillVm(), opts);
      expect(
        activeDom.metrics.writes,
        '[G2] skill with skillIndex=NaN must incur 0 DOM writes on steady cloned frame',
      ).toBe(0);

      // G3: ASCII control char '\u0001' is NOT whitespace per String.prototype.trim() —
      //     must neither thrash factorBonusChip nor silently drop status pills!
      const makeControlCharVm = (): UiViewModel => ({
        ...battleBase,
        party: [
          {
            ...battleBase.party[0]!,
            statuses: [
              { id: 'ctrl_st', tone: 'debuff', shortLabel: '\u0001', stacks: 1, duration: 2 },
            ],
          },
          ...battleBase.party.slice(1),
        ],
        battle: {
          ...battleBase.battle!,
          binding: {
            ...battleBase.battle!.binding!,
            breakdown: {
              ...battleBase.battle!.binding!.breakdown,
              relicAffixBonusPct: 10,
              relicAffixBonusDetails: ['\u0001'],
            } as NonNullable<NonNullable<UiViewModel['battle']>['binding']>['breakdown'],
          },
        },
      });
      hud.update(makeControlCharVm(), opts);
      const statusPillWrap = host.findByClass('nc-status-pills')!;
      expect(statusPillWrap).not.toBeNull();
      expect(
        statusPillWrap.peekHidden(),
        '[G3] status with non-whitespace control char label must remain visible (trim parity)',
      ).toBe(false);

      resetDomMetrics(activeDom.metrics);
      hud.update(makeControlCharVm(), opts);
      expect(
        activeDom.metrics.writes,
        '[G3] factorBonusDetails=["\\u0001"] must incur 0 DOM writes on steady cloned frame',
      ).toBe(0);
    } finally {
      hud.destroy();
    }
  });

  it('[Audit-H1] trims non-ASCII ECMAScript whitespace in binding.targetSpeciesId & foe.speciesId via isWhitespaceCode', () => {
    activeDom = installTrackedDom();
    const handlers = createInteractiveHandlers();
    const host = activeDom.createHost();
    const hud = mountHud(host as unknown as HTMLElement, handlers);
    const opts: HudUpdateOptions = {
      isPreview: false,
      inBattleOutro: false,
      motionMode: 'full',
      reducedStimulus: false,
      osReducedMotion: false,
      battleHudAlpha: 1,
    };
    try {
      const exploreBase = buildExploreBaseVm();
      const battleBase: UiViewModel = {
        ...exploreBase,
        phase: 'battle',
        battle: buildRichBattle(exploreBase.party),
      };
      const codexEntry = battleBase.codex.entries[0]!;
      const firstFoe = battleBase.battle!.foes[0]!;
      hud.update(battleBase, opts);
      const codexPill = host.findByClass('nc-binding-codex-pill')!;
      expect(codexPill).not.toBeNull();

      // H1a: whitespace-only '\u3000' targetSpeciesId must fall back to trimmed foe.speciesId ('...\u00A0')
      hud.update(
        {
          ...battleBase,
          battle: {
            ...battleBase.battle!,
            foes: [
              { ...firstFoe, speciesId: `${codexEntry.speciesId}\u00A0` },
              ...battleBase.battle!.foes.slice(1),
            ],
            binding: {
              ...battleBase.battle!.binding!,
              targetInstanceId: firstFoe.instanceId,
              targetSpeciesId: '\u3000',
            },
          },
        },
        opts,
      );
      expect(
        codexPill.peekHidden(),
        '[H1a] whitespace-only \\u3000 targetSpeciesId must fall back to trimmed foe.speciesId and show Codex pill',
      ).toBe(false);

      // H1b: leading \u3000 / trailing \uFEFF on binding.targetSpeciesId must trim cleanly before Codex lookup
      hud.update(
        {
          ...battleBase,
          battle: {
            ...battleBase.battle!,
            binding: {
              ...battleBase.battle!.binding!,
              targetSpeciesId: `\u3000${codexEntry.speciesId}\uFEFF`,
            },
          },
        },
        opts,
      );
      expect(
        codexPill.peekHidden(),
        '[H1b] \\u3000-padded binding.targetSpeciesId must trim cleanly and keep Codex pill visible',
      ).toBe(false);
    } finally {
      hud.destroy();
    }
  });

  it('[Audit-H2] matches tier-2 synergy count fallback (3) in renderRelicSynergies cache check and snapshot', () => {
    activeDom = installTrackedDom();
    const handlers = createInteractiveHandlers();
    const host = activeDom.createHost();
    const hud = mountHud(host as unknown as HTMLElement, handlers);
    const opts: HudUpdateOptions = {
      isPreview: false,
      inBattleOutro: false,
      motionMode: 'full',
      reducedStimulus: false,
      osReducedMotion: false,
      battleHudAlpha: 1,
    };
    try {
      const exploreBase = buildExploreBaseVm();
      const battleBase: UiViewModel = {
        ...exploreBase,
        phase: 'battle',
        battle: buildRichBattle(exploreBase.party),
      };
      const makeTier2SynergyVm = (count: number): UiViewModel => ({
        ...battleBase,
        relicSynergies: [
          {
            tag: 'ember',
            label: '残薪',
            count,
            tier: 2,
            nextThreshold: null,
            pillLabel: '',
            activeBonusSummary: '燃血增伤 +24%',
            nextBonusSummary: null,
            tooltip: '残薪极鸣',
          },
        ],
      });
      hud.update(makeTier2SynergyVm(3), opts);
      const tier2PillInitial = host.findByClass('nc-synergy-pill')!;
      expect(tier2PillInitial).not.toBeNull();
      expect(tier2PillInitial.textContent).toContain('3件');

      // Because safeInt(count, isTier2 ? 3 : 2) clamps tier-2 count to min=3,
      // 3 -> NaN -> 2 produce identical rendered output ('3件') and MUST incur 0 spurious DOM rebuilds.
      resetDomMetrics(activeDom.metrics);
      hud.update(makeTier2SynergyVm(Number.NaN), opts);
      hud.update(makeTier2SynergyVm(2), opts);
      expect(
        activeDom.metrics.writes,
        '[H2] tier-2 synergy 3 -> NaN -> 2 must match render min=3 fallback with 0 spurious DOM rebuilds',
      ).toBe(0);

      hud.update(makeTier2SynergyVm(4), opts);
      const tier2PillFour = host.findByClass('nc-synergy-pill')!;
      expect(
        tier2PillFour.textContent,
        '[H2] tier-2 synergy transitioning to 4 must re-render 4件',
      ).toContain('4件');

      hud.update(makeTier2SynergyVm(Number.NaN), opts);
      const tier2PillBackToNaN = host.findByClass('nc-synergy-pill')!;
      expect(
        tier2PillBackToNaN.textContent,
        '[H2] tier-2 synergy transitioning 4 -> NaN must re-render fallback 3件',
      ).toContain('3件');
    } finally {
      hud.destroy();
    }
  });

  it('[Audit-H3] aligns updatePartySlot EOT badge guard with finite-normalized cache snapshot for Infinity -> 0', () => {
    activeDom = installTrackedDom();
    const handlers = createInteractiveHandlers();
    const host = activeDom.createHost();
    const hud = mountHud(host as unknown as HTMLElement, handlers);
    const opts: HudUpdateOptions = {
      isPreview: false,
      inBattleOutro: false,
      motionMode: 'full',
      reducedStimulus: false,
      osReducedMotion: false,
      battleHudAlpha: 1,
    };
    try {
      const exploreBase = buildExploreBaseVm();
      const battleBase: UiViewModel = {
        ...exploreBase,
        phase: 'battle',
        battle: buildRichBattle(exploreBase.party),
      };
      const makeEotVm = (totalDamage: number): UiViewModel => ({
        ...battleBase,
        party: [
          {
            ...battleBase.party[0]!,
            eotWarning: {
              badgeLabel: '蚀-9',
              tooltip: '蚀伤预警',
              totalDamage,
              netHpDamage: 9,
              corrodeDamage: 9,
              echoDamage: 0,
              lethalRisk: false,
            },
          },
          ...battleBase.party.slice(1),
        ],
      });
      hud.update(makeEotVm(Number.POSITIVE_INFINITY), opts);
      hud.update(makeEotVm(0), opts);
      const eotBadge = host.findByClass('nc-eot-badge')!;
      expect(eotBadge).not.toBeNull();
      expect(
        eotBadge.peekHidden(),
        '[H3] eotWarning.totalDamage Infinity -> 0 must never leave a stale visible EOT badge',
      ).toBe(true);
    } finally {
      hud.destroy();
    }
  });

  it('[Audit-I1] compares raw minimap playerX/playerY via Object.is so (-1,0)<->(0,0) and fractional moves never skip redraw', () => {
    activeDom = installTrackedDom();
    const handlers = createInteractiveHandlers();
    const host = activeDom.createHost();
    const hud = mountHud(host as unknown as HTMLElement, handlers);
    const opts: HudUpdateOptions = {
      isPreview: false,
      inBattleOutro: false,
      motionMode: 'full',
      reducedStimulus: false,
      osReducedMotion: false,
      battleHudAlpha: 1,
    };
    try {
      const exploreBase = buildExploreBaseVm();
      const minimapCanvas = host.findByClass('nc-minimap-canvas')!;
      expect(minimapCanvas).not.toBeNull();
      const minimapCtx = minimapCanvas.getContext('2d')!;
      const fillRectSpy = vi.spyOn(minimapCtx, 'fillRect');
      const countDraws = (): number => fillRectSpy.mock.calls.length;

      // 1) Frame 1: invalid negative playerX = -1 -> renderMinimap omits player diamond
      hud.update(
        {
          ...exploreBase,
          dungeon: { ...exploreBase.dungeon, playerX: -1, playerY: 0 },
        },
        opts,
      );
      const drawsAfterNeg = countDraws();

      // 2) Frame 2: valid playerX = 0, playerY = 0 (fresh dungeon object) -> MUST redraw!
      hud.update(
        {
          ...exploreBase,
          dungeon: { ...exploreBase.dungeon, playerX: 0, playerY: 0 },
        },
        opts,
      );
      const drawsAfterZero = countDraws();
      expect(
        drawsAfterZero,
        '[I1] playerX transitioning -1 -> 0 must NOT hit safeInt(0) cache and must redraw minimap',
      ).toBeGreaterThan(drawsAfterNeg);

      // 3) Frame 3: fractional move 0 -> 0.4 -> MUST redraw (renderMinimap uses raw dungeon.playerX)
      hud.update(
        {
          ...exploreBase,
          dungeon: { ...exploreBase.dungeon, playerX: 0.4, playerY: 0 },
        },
        opts,
      );
      const drawsAfterFrac = countDraws();
      expect(
        drawsAfterFrac,
        '[I1] fractional playerX move 0 -> 0.4 must redraw minimap',
      ).toBeGreaterThan(drawsAfterZero);

      // 4) Frame 4: identical cloned dungeon with playerX: 0.4 -> MUST hit cache (0 redraws)
      hud.update(
        {
          ...exploreBase,
          dungeon: { ...exploreBase.dungeon, playerX: 0.4, playerY: 0 },
        },
        opts,
      );
      expect(
        countDraws(),
        '[I1] identical cloned dungeon at playerX=0.4 must hit minimap cache',
      ).toBe(drawsAfterFrac);
    } finally {
      hud.destroy();
    }
  });

  it('[Audit-I2] never lets uninitialized lastFtMode=-1 (-1 & 1 !== 0) poison cold-start stairs chip when stairsLabel is undefined', () => {
    activeDom = installTrackedDom();
    const handlers = createInteractiveHandlers();
    const host = activeDom.createHost();
    const hud = mountHud(host as unknown as HTMLElement, handlers);
    const opts: HudUpdateOptions = {
      isPreview: false,
      inBattleOutro: false,
      motionMode: 'full',
      reducedStimulus: false,
      osReducedMotion: false,
      battleHudAlpha: 1,
    };
    try {
      const exploreBase = buildExploreBaseVm();
      const coldStartVm: UiViewModel = {
        ...exploreBase,
        dungeon: {
          ...exploreBase.dungeon,
          floorTelemetry: {
            exploredPct: 25,
            remainingRoamers: 2,
            discoveredUnclaimedRelics: 1,
            discoveredUnclaimedSanctuaries: 1,
            discoveredUnopenedVaults: 0,
            discoveredActiveTraps: 0,
            altarUnspent: 0,
            eliteTrialUnresolved: 0,
            stairsStatus: 'undiscovered',
            stairsLabel: undefined as unknown as string,
          },
        },
      };
      hud.update(coldStartVm, opts);
      const stairsChip = host.findByClass('nc-floor-chip--stairs')!;
      expect(stairsChip).not.toBeNull();
      expect(
        stairsChip.textContent,
        '[I2] cold-start stairsStatus=undiscovered with undefined stairsLabel must render fallback 石阶·未寻 (not empty string)',
      ).toBe('石阶·未寻');
    } finally {
      hud.destroy();
    }
  });

  it('enforces all static redlines and preserves locked R55 minimap slice anchors', () => {
    const files = ['src/ui/hud.ts', 'tests/perf-hud-update-hotpath.test.ts'] as const;
    const anyWord = ['a', 'ny'].join('');
    const anyTypePattern = new RegExp(`:\\s*${anyWord}\\b|\\bas\\s+${anyWord}\\b|<${anyWord}>`);
    const pureWhitePattern = new RegExp(`['"]#${'f'.repeat(3)}(?:${'f'.repeat(3)})?['"]`, 'i');
    const pureBlackPattern = new RegExp(`['"]#${'0'.repeat(3)}(?:${'0'.repeat(3)})?['"]`, 'i');
    const tsIgnoreToken = ['@ts', 'ignore'].join('-');
    const tsExpectToken = ['@ts', 'expect-error'].join('-');
    const eslintDisableToken = ['eslint', 'disable'].join('-');
    const mathRandomToken = ['Math', 'random'].join('.');

    for (const relPath of files) {
      const src = fs.readFileSync(path.resolve(__dirname, '..', relPath), 'utf8');
      expect(anyTypePattern.test(src), `${relPath} must not contain banned type escape`).toBe(false);
      expect(src.includes(tsIgnoreToken), `${relPath} must not contain ${tsIgnoreToken}`).toBe(false);
      expect(src.includes(tsExpectToken), `${relPath} must not contain ${tsExpectToken}`).toBe(false);
      expect(src.includes(eslintDisableToken), `${relPath} must not contain ${eslintDisableToken}`).toBe(false);
      expect(pureWhitePattern.test(src), `${relPath} must not contain pure white hex`).toBe(false);
      expect(pureBlackPattern.test(src), `${relPath} must not contain pure black hex`).toBe(false);
      expect(src.includes(mathRandomToken), `${relPath} must not contain ${mathRandomToken}`).toBe(false);
      expect(findForbiddenTerm(src), `${relPath} must not contain forbidden terms`).toBeNull();
    }

    const hudSrc = fs.readFileSync(path.resolve(__dirname, '../src/ui/hud.ts'), 'utf8');
    expect(hudSrc.includes('shadowBlur'), 'src/ui/hud.ts must not use shadowBlur').toBe(false);

    // Locked R55 contract anchor check
    const fnStart = hudSrc.indexOf('export function hashMinimapCells(');
    const fnEnd = hudSrc.indexOf('\nfunction dungeonHasVault(', fnStart);
    expect(fnStart).toBeGreaterThan(-1);
    expect(fnEnd).toBeGreaterThan(fnStart);
  });
});
