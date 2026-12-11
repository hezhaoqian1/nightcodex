import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mountHud } from '../src/ui/hud';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type {
  AffixView,
  BattleView,
  UiViewModel,
  UnitEotWarningView,
  UnitSwitchForecastView,
  UnitView,
} from '../src/ui/viewModel';

// =============================================================================
// Instrumented Headless DOM Harness (strict throwing innerHTML + mutation log)
// =============================================================================

interface MutationLog {
  total: number;
  ops: string[];
  reset(): void;
}

interface ListenerEntry {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

function parseCaptureOption(options?: boolean | { readonly capture?: boolean }): boolean {
  if (typeof options === 'boolean') return options;
  return Boolean(options?.capture);
}

class FakeNode {
  public parentNode: FakeNode | null = null;
  public isConnected = true;
}

function matchesSimpleSelector(el: FakeElement, selector: string): boolean {
  const s = selector.trim();
  if (s === '[hidden]') return el.hidden;
  if (s === '[role="dialog"]') return el.getAttribute('role') === 'dialog';
  if (s.startsWith('.')) return el.classList.contains(s.slice(1));
  if (s.startsWith('[data-skill-slot]')) return el.dataset.skillSlot !== undefined;
  if (s.startsWith('[data-slot-index]')) return el.dataset.slotIndex !== undefined;
  if (s === 'button[data-relic-id]') {
    return el.tagName === 'BUTTON' && el.dataset.relicId !== undefined;
  }
  if (s === 'button[data-synergy-tag]') {
    return el.tagName === 'BUTTON' && el.dataset.synergyTag !== undefined;
  }
  if (s.startsWith('[data-section=')) {
    const m = /^\[data-section="([^"]+)"\]$/.exec(s);
    return m !== null && el.dataset.section === m[1];
  }
  return el.tagName.toLowerCase() === s.toLowerCase();
}

function createNoopCanvasCtx(): CanvasRenderingContext2D {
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

class FakeElement extends FakeNode {
  public readonly tagName: string;
  public id = '';
  public type = '';
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public scrollHeight = 0;
  public clientHeight = 0;
  public scrollTop = 0;
  public isContentEditable = false;
  public readonly children: FakeElement[] = [];
  public readonly attributes = new Map<string, string>();
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly listeners: ListenerEntry[] = [];
  public readonly style: Record<string, string>;
  private readonly rawStyle: Record<string, string> = {};
  private readonly counters: MutationLog;
  private _className = '';
  private _hidden = false;
  private _disabled = false;
  private _title = '';
  private _text = '';

  public readonly classList = {
    add: (...tokens: string[]): void => {
      for (const token of tokens) {
        if (token) this.classList.toggle(token, true);
      }
    },
    remove: (...tokens: string[]): void => {
      for (const token of tokens) {
        if (token) this.classList.toggle(token, false);
      }
    },
    contains: (token: string): boolean =>
      this._className.split(/\s+/).filter(Boolean).includes(token),
    toggle: (token: string, force?: boolean): boolean => {
      const list = this._className.split(/\s+/).filter(Boolean);
      const has = list.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) list.push(token);
      if (!want && has) list.splice(list.indexOf(token), 1);
      const next = list.join(' ');
      if (next !== this._className) {
        this.className = next;
      }
      return want;
    },
  };

  constructor(tagName: string, counters: MutationLog) {
    super();
    this.tagName = tagName.toUpperCase();
    this.counters = counters;
    this.style = new Proxy(this.rawStyle, {
      set: (target, prop, val) => {
        const key = String(prop);
        this.counters.total += 1;
        this.counters.ops.push(`${this.tagName}.${this._className}.style.${key}`);
        target[key] = String(val);
        return true;
      },
      get: (target, prop) => target[String(prop)] ?? '',
    });
  }

  public get parentElement(): FakeElement | null {
    return this.parentNode instanceof FakeElement ? this.parentNode : null;
  }

  public get className(): string {
    return this._className;
  }
  public set className(v: string) {
    this.counters.total += 1;
    this.counters.ops.push(`${this.tagName}.className=${v}`);
    this._className = v;
  }

  public get hidden(): boolean {
    return this._hidden;
  }
  public set hidden(v: boolean) {
    this.counters.total += 1;
    this.counters.ops.push(`${this.tagName}.${this._className}.hidden=${v}`);
    this._hidden = Boolean(v);
  }

  public get disabled(): boolean {
    return this._disabled;
  }
  public set disabled(v: boolean) {
    this.counters.total += 1;
    this.counters.ops.push(`${this.tagName}.${this._className}.disabled=${v}`);
    this._disabled = Boolean(v);
  }

  public get title(): string {
    return this._title;
  }
  public set title(v: string) {
    this.counters.total += 1;
    this.counters.ops.push(`${this.tagName}.${this._className}.title`);
    this._title = v;
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }
  public set textContent(v: string) {
    this.counters.total += 1;
    this.counters.ops.push(`${this.tagName}.${this._className}.textContent`);
    this._text = v;
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
  }

  public get innerHTML(): string {
    throw new Error('innerHTML must never be accessed in party popover');
  }
  public set innerHTML(_v: string) {
    throw new Error('innerHTML must never be assigned in party popover');
  }

  public appendChild<T extends FakeElement>(child: T): T {
    this.counters.total += 1;
    this.counters.ops.push(`${this.tagName}.${this._className}.appendChild(${child.tagName})`);
    if (child.parentNode instanceof FakeElement) {
      const idx = child.parentNode.children.indexOf(child);
      if (idx >= 0) child.parentNode.children.splice(idx, 1);
    }
    child.parentNode = this;
    child.isConnected = this.isConnected;
    this.children.push(child);
    return child;
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    this.counters.total += 1;
    this.counters.ops.push(`${this.tagName}.${this._className}.replaceChildren(${nodes.length})`);
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    this._text = '';
    for (const n of nodes) this.appendChild(n);
  }

  public remove(): void {
    if (this.parentNode instanceof FakeElement) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
    this.isConnected = false;
  }

  public setAttribute(name: string, value: string): void {
    this.counters.total += 1;
    this.counters.ops.push(`${this.tagName}.${this._className}.setAttribute(${name})`);
    this.attributes.set(name, String(value));
    if (name === 'id') this.id = String(value);
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.counters.total += 1;
    this.counters.ops.push(`${this.tagName}.${this._className}.removeAttribute(${name})`);
    this.attributes.delete(name);
  }

  public contains(target: unknown): boolean {
    if (target === this) return true;
    for (const c of this.children) {
      if (c.contains(target)) return true;
    }
    return false;
  }

  public closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (matchesSimpleSelector(cur, selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  public addEventListener(
    type: string,
    listener: (event: unknown) => void,
    options?: boolean | { readonly capture?: boolean },
  ): void {
    this.listeners.push({ type, listener, capture: parseCaptureOption(options) });
  }

  public removeEventListener(
    type: string,
    listener: (event: unknown) => void,
    options?: boolean | { readonly capture?: boolean },
  ): void {
    const cap = parseCaptureOption(options);
    const idx = this.listeners.findIndex(
      (entry) => entry.type === type && entry.listener === listener && entry.capture === cap,
    );
    if (idx >= 0) this.listeners.splice(idx, 1);
  }

  public dispatch(type: string, extra: Record<string, unknown> = {}): void {
    const ev = { target: this, relatedTarget: null, ...extra };
    let cur: FakeElement | null = this;
    while (cur !== null) {
      for (const entry of [...cur.listeners]) {
        if (entry.type === type) {
          entry.listener(ev);
        }
      }
      cur = cur.parentElement;
    }
  }

  public click(): void {
    if (this.disabled) return;
    this.dispatch('click');
  }

  public focus(): void {
    this.dispatch('focusin');
  }

  public blur(): void {}
  public scrollIntoView(): void {}
  public getContext(): CanvasRenderingContext2D | null {
    return this.tagName === 'CANVAS' ? createNoopCanvasCtx() : null;
  }

  public findAll(predicate: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      if (predicate(node)) out.push(node);
      for (const child of node.children) visit(child);
    };
    visit(this);
    return out;
  }

  public findAllByClass(token: string): FakeElement[] {
    return this.findAll((el) => el.classList.contains(token));
  }

  public findByClass(token: string): FakeElement | null {
    return this.findAllByClass(token)[0] ?? null;
  }

  public findBySection(section: string): FakeElement | null {
    return this.findAll((el) => el.dataset.section === section)[0] ?? null;
  }
}

class FakeButtonElement extends FakeElement {
  constructor(counters: MutationLog) {
    super('button', counters);
  }
}

const GLOBAL_KEYS = [
  'document',
  'window',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
] as const;

function installFakeDom() {
  const prev = new Map<string, PropertyDescriptor | undefined>();
  for (const k of GLOBAL_KEYS) {
    prev.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
  }

  const counters: MutationLog = {
    total: 0,
    ops: [],
    reset() {
      counters.total = 0;
      counters.ops.length = 0;
    },
  };

  const body = new FakeElement('body', counters);
  const host = new FakeElement('div', counters);
  body.appendChild(host);

  const docListeners: ListenerEntry[] = [];
  const winListeners: ListenerEntry[] = [];

  const fakeDocument = {
    activeElement: null as FakeElement | null,
    listeners: docListeners,
    createElement(tag: string): FakeElement {
      return tag.toLowerCase() === 'button'
        ? new FakeButtonElement(counters)
        : new FakeElement(tag, counters);
    },
    addEventListener(
      type: string,
      listener: (event: unknown) => void,
      options?: boolean | { readonly capture?: boolean },
    ) {
      docListeners.push({ type, listener, capture: parseCaptureOption(options) });
    },
    removeEventListener(
      type: string,
      listener: (event: unknown) => void,
      options?: boolean | { readonly capture?: boolean },
    ) {
      const cap = parseCaptureOption(options);
      const idx = docListeners.findIndex(
        (entry) => entry.type === type && entry.listener === listener && entry.capture === cap,
      );
      if (idx >= 0) docListeners.splice(idx, 1);
    },
    querySelectorAll(selector: string): FakeElement[] {
      return body.findAll((el) => matchesSimpleSelector(el, selector));
    },
  };

  const fakeWindow = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    listeners: winListeners,
    addEventListener(
      type: string,
      listener: (event: unknown) => void,
      options?: boolean | { readonly capture?: boolean },
    ) {
      winListeners.push({ type, listener, capture: parseCaptureOption(options) });
    },
    removeEventListener(
      type: string,
      listener: (event: unknown) => void,
      options?: boolean | { readonly capture?: boolean },
    ) {
      const cap = parseCaptureOption(options);
      const idx = winListeners.findIndex(
        (entry) => entry.type === type && entry.listener === listener && entry.capture === cap,
      );
      if (idx >= 0) winListeners.splice(idx, 1);
    },
  };

  Object.defineProperty(globalThis, 'Node', { value: FakeNode, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', {
    value: FakeButtonElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'document', { value: fakeDocument, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: fakeWindow, configurable: true, writable: true });

  return {
    body,
    host,
    counters,
    fakeDocument,
    fakeWindow,
    dispatchWindowKeyDown(key: string, extra: Record<string, unknown> = {}) {
      let defaultPrevented = false;
      const ev = {
        key,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        repeat: false,
        target: body,
        preventDefault() {
          defaultPrevented = true;
        },
        ...extra,
      };
      for (const entry of [...winListeners]) {
        if (entry.type === 'keydown') {
          entry.listener(ev);
        }
      }
      return { defaultPrevented };
    },
    restore() {
      for (const k of GLOBAL_KEYS) {
        const desc = prev.get(k);
        if (desc) Object.defineProperty(globalThis, k, desc);
        else Reflect.deleteProperty(globalThis, k);
      }
    },
  };
}

function makeUnit(overrides: Partial<UnitView> = {}): UnitView {
  return {
    instanceId: 'u_default',
    speciesId: 'echo_eave',
    name: '檐鸣兽',
    clan: 'echo',
    element: 'metal',
    side: 'ally',
    row: 'front',
    isActive: false,
    isBoss: false,
    hp: 48,
    maxHp: 60,
    shield: 6,
    weakness: 0,
    hostility: 0,
    charge: 1,
    maxCharge: 3,
    affixes: [],
    ...overrides,
  };
}

function makeBattleVm(
  party: readonly UnitView[],
  battleOverrides: Partial<BattleView> = {},
): UiViewModel {
  const base = createPreviewViewModelSource('battle').getSnapshot();
  return {
    ...base,
    phase: 'battle',
    party,
    battle: {
      ...base.battle!,
      allies: party,
      ...battleOverrides,
    },
  };
}

function makeExploreVm(party: readonly UnitView[]): UiViewModel {
  const base = createPreviewViewModelSource('dungeon').getSnapshot();
  return {
    ...base,
    phase: 'explore',
    party,
    battle: null,
  };
}

// =============================================================================
// M5-C Slice C4: Battle Switch-Forecast & EOT Warning Card in Party Popover
// =============================================================================

describe('M5-C Slice C4 — Battle Switch-Forecast & EOT Warning Card inside .nc-party-affix-popover', () => {
  let dom: ReturnType<typeof installFakeDom> | null = null;

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    dom?.restore();
    dom = null;
  });

  it('opens .nc-party-affix-popover on hover & keyboard focus for a zero-affix bench ally with switchForecast, renders interrupt/lethal/positive/forced tones & exact numbers without duplication', () => {
    dom = installFakeDom();
    const hud = mountHud(dom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onSelectPartySlot: vi.fn(),
    });

    try {
      const activeUnit = makeUnit({
        instanceId: 'u_active',
        name: '檐鸣兽',
        isActive: true,
        affixes: [],
      });
      const lethalInterruptForecast: UnitSwitchForecastView = {
        matchup: 'advantage',
        counteredByEnemyElement: null,
        countersEnemyElement: 'earth',
        estimatedIncomingDamage: 24,
        estimatedNetDamage: 18,
        highRisk: true,
        lethalRisk: true,
        isForcedSwitch: false,
        badgeLabel: '危·致死',
        badgeTone: 'lethal',
        tooltip: '木行克制敌方土行，入场可破盾',
        interruptsBossCharge: true,
        interruptReason: '入场打断',
      };
      const nonLethalInterruptForecast: UnitSwitchForecastView = {
        matchup: 'advantage',
        counteredByEnemyElement: null,
        countersEnemyElement: 'earth',
        estimatedIncomingDamage: 10,
        estimatedNetDamage: 4,
        highRisk: false,
        lethalRisk: false,
        isForcedSwitch: false,
        badgeLabel: '克敌 ▲',
        badgeTone: 'advantage',
        tooltip: '切入「残烛灵」：换入耗1回合，预计承伤 10（护盾抵消 6，净伤 4）',
        interruptsBossCharge: true,
      };
      const benchLethalInterrupt = makeUnit({
        instanceId: 'u_bench_1',
        name: '苔蚀兽',
        element: 'wood',
        clan: 'corrode',
        isActive: false,
        hp: 16,
        maxHp: 60,
        shield: 6,
        affixes: [],
        switchForecast: lethalInterruptForecast,
      });
      const benchFallbackInterrupt = makeUnit({
        instanceId: 'u_bench_2',
        name: '残烛灵',
        element: 'fire',
        clan: 'ember',
        isActive: false,
        hp: 40,
        maxHp: 56,
        shield: 6,
        affixes: [],
        switchForecast: nonLethalInterruptForecast,
      });

      hud.update(makeBattleVm([activeUnit, benchLethalInterrupt, benchFallbackInterrupt]), {
        isPreview: false,
      });

      const root = dom.host.findByClass('nc-hud')!;
      const popover = dom.host.findByClass('nc-party-affix-popover')!;
      const titleEl = popover.findByClass('nc-party-affix-pop-title')!;
      const countEl = popover.findByClass('nc-party-affix-pop-count')!;
      const partyStrip = dom.host.findByClass('nc-party-strip')!;
      const buttons = dom.host.findAllByClass('nc-party-slot');

      expect(popover.hidden).toBe(true);

      // 1. Hover zero-affix bench slot 1 -> opens popover with lethal + interrupt switch forecast
      buttons[1]!.dispatch('mouseover');
      expect(popover.hidden).toBe(false);
      expect(root.classList.contains('nc-hud--party-affix-open')).toBe(true);
      expect(titleEl.textContent).toBe('苔蚀兽');
      expect(countEl.textContent).toBe('换阵预判');

      const swRow1 = popover.findBySection('switch-forecast');
      expect(swRow1, 'Expected switch-forecast row').not.toBeNull();
      expect(swRow1!.classList.contains('nc-party-affix-pop-row')).toBe(true);
      expect(swRow1!.classList.contains('nc-party-affix-pop-row--cursed')).toBe(true);
      const swTag1 = swRow1!.findByClass('nc-party-affix-pop-tag')!;
      const swDesc1 = swRow1!.findByClass('nc-party-affix-pop-desc')!;
      expect(swTag1.classList.contains('nc-party-affix-pop-tag--cursed')).toBe(true);
      expect(swTag1.textContent).toBe('✦ 可打断：入场打断 · 致死风险');
      expect(swTag1.textContent).not.toContain('★');
      expect(swTag1.textContent).not.toContain('⚠');
      expect(swDesc1.textContent).toContain('预估承伤 24（净损血 18）');
      expect(swDesc1.textContent).toContain('木行克制敌方土行，入场可破盾');
      expect(swDesc1.textContent).not.toContain('掉血');
      expect(swDesc1.textContent).not.toContain('NaN');

      // 2. Pointer leaves -> closes; keyboard focus on slot 2 -> opens fallback interrupt (tradeoff) & deduplicates tooltip numbers
      partyStrip.dispatch('mouseout', { relatedTarget: dom.body });
      expect(popover.hidden).toBe(true);

      buttons[2]!.focus();
      expect(popover.hidden).toBe(false);
      expect(titleEl.textContent).toBe('残烛灵');
      expect(countEl.textContent).toBe('换阵预判');
      const swRow2 = popover.findBySection('switch-forecast')!;
      expect(swRow2.classList.contains('nc-party-affix-pop-row--tradeoff')).toBe(true);
      const swTag2 = swRow2.findByClass('nc-party-affix-pop-tag')!;
      const swDesc2 = swRow2.findByClass('nc-party-affix-pop-desc')!;
      expect(swTag2.classList.contains('nc-party-affix-pop-tag--tradeoff')).toBe(true);
      expect(swTag2.textContent).toBe('✦ 可打断首领蓄力');
      // Tooltip already includes exact 预计承伤 10 & 净伤 4 -> must NOT duplicate 预估承伤 10
      expect(swDesc2.textContent).toBe('切入「残烛灵」：换入耗1回合，预计承伤 10（护盾抵消 6，净伤 4）');
      expect(swDesc2.textContent).not.toContain('预估承伤 10');

      // 3. Positive advantage forced switch + highRisk advantage tradeoff
      const positiveForced: UnitSwitchForecastView = {
        matchup: 'advantage',
        counteredByEnemyElement: null,
        countersEnemyElement: 'metal',
        estimatedIncomingDamage: 0,
        estimatedNetDamage: 0,
        highRisk: false,
        lethalRisk: false,
        isForcedSwitch: true,
        badgeLabel: '克敌 ▲',
        badgeTone: 'advantage',
        tooltip: '主战已退场：切入「苔蚀兽」不耗回合',
      };
      const highRiskAdvantage: UnitSwitchForecastView = {
        matchup: 'advantage',
        counteredByEnemyElement: null,
        countersEnemyElement: 'metal',
        estimatedIncomingDamage: 22,
        estimatedNetDamage: 22,
        highRisk: true,
        lethalRisk: false,
        isForcedSwitch: false,
        badgeLabel: null,
        badgeTone: 'advantage',
        tooltip: '',
      };

      hud.update(
        makeBattleVm([
          activeUnit,
          { ...benchLethalInterrupt, switchForecast: positiveForced },
          { ...benchFallbackInterrupt, switchForecast: highRiskAdvantage },
        ]),
        { isPreview: false },
      );

      buttons[1]!.dispatch('mouseover');
      const posRow = popover.findBySection('switch-forecast')!;
      expect(posRow.classList.contains('nc-party-affix-pop-row--positive')).toBe(true);
      expect(posRow.findByClass('nc-party-affix-pop-tag')!.classList.contains('nc-party-affix-pop-tag--positive')).toBe(true);
      expect(posRow.findByClass('nc-party-affix-pop-tag')!.textContent).toBe('◆ 换阵预判 · 克敌 ▲ · 自由换人');
      expect(posRow.findByClass('nc-party-affix-pop-desc')!.textContent).toBe('主战已退场：切入「苔蚀兽」不耗回合');

      buttons[2]!.dispatch('mouseover');
      const hrRow = popover.findBySection('switch-forecast')!;
      expect(hrRow.classList.contains('nc-party-affix-pop-row--tradeoff')).toBe(true);
      expect(hrRow.findByClass('nc-party-affix-pop-tag')!.textContent).toBe('◆ 换阵预判 · 克敌');
      expect(hrRow.findByClass('nc-party-affix-pop-desc')!.textContent).toBe('预估承伤 22（净损血 22）');
    } finally {
      hud.destroy();
    }
  });

  it('renders EOT warning row on living active & bench allies (both zero-affix and alongside affixes) and omits when totalDamage <= 0', () => {
    dom = installFakeDom();
    const hud = mountHud(dom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onSelectPartySlot: vi.fn(),
    });

    try {
      const posAffix: AffixView = {
        id: 'swift',
        name: '疾影',
        polarity: 'positive',
        summary: '先手速度 +3',
      };
      const cursedAffix: AffixView = {
        id: 'brittle_pact',
        name: '薄契',
        polarity: 'cursed',
        summary: '主战在场时结契率 -8%',
      };

      const activeZeroAffixEot = makeUnit({
        instanceId: 'u_active_eot',
        name: '檐鸣兽',
        isActive: true,
        hp: 40,
        maxHp: 60,
        affixes: [],
        eotWarning: {
          corrodeDamage: 6,
          echoDamage: 9,
          totalDamage: 15,
          netHpDamage: 11,
          lethalRisk: false,
          badgeLabel: '末-15',
          tooltip: '',
        },
        // Even if switchForecast is accidentally attached on active unit, switch row MUST NOT render
        switchForecast: {
          matchup: 'advantage',
          counteredByEnemyElement: null,
          countersEnemyElement: 'earth',
          estimatedIncomingDamage: 12,
          estimatedNetDamage: 12,
          highRisk: false,
          lethalRisk: false,
          isForcedSwitch: false,
          badgeLabel: '克敌 ▲',
          badgeTone: 'advantage',
          tooltip: '不应在主战显示',
        },
      });

      const benchAffixAndBothTactical = makeUnit({
        instanceId: 'u_bench_both',
        name: '苔蚀兽',
        isActive: false,
        hp: 10,
        maxHp: 60,
        affixes: [posAffix, cursedAffix],
        switchForecast: {
          matchup: 'disadvantage',
          counteredByEnemyElement: 'fire',
          countersEnemyElement: null,
          estimatedIncomingDamage: 18,
          estimatedNetDamage: 18,
          highRisk: true,
          lethalRisk: false,
          isForcedSwitch: false,
          badgeLabel: '遭克 ▼',
          badgeTone: 'disadvantage',
          tooltip: '遭敌方火行克制',
        },
        eotWarning: {
          corrodeDamage: 12,
          echoDamage: 0,
          totalDamage: 12,
          netHpDamage: 12,
          lethalRisk: true,
          badgeLabel: '末-12',
          tooltip: '侵蚀将触发击倒',
        },
      });

      const benchZeroDamageEot = makeUnit({
        instanceId: 'u_bench_zero',
        name: '残烛灵',
        isActive: false,
        hp: 50,
        maxHp: 56,
        affixes: [],
        eotWarning: {
          corrodeDamage: 0,
          echoDamage: 0,
          totalDamage: 0,
          netHpDamage: 0,
          lethalRisk: false,
          badgeLabel: '',
          tooltip: '',
        },
      });

      hud.update(makeBattleVm([activeZeroAffixEot, benchAffixAndBothTactical, benchZeroDamageEot]), {
        isPreview: false,
      });

      const popover = dom.host.findByClass('nc-party-affix-popover')!;
      const countEl = popover.findByClass('nc-party-affix-pop-count')!;
      const buttons = dom.host.findAllByClass('nc-party-slot');

      // 1. Active unit with 0 affixes + non-lethal EOT
      buttons[0]!.dispatch('mouseover');
      expect(popover.hidden).toBe(false);
      expect(countEl.textContent).toBe('回合末预警');
      expect(popover.findBySection('switch-forecast')).toBeNull();
      const eotRow0 = popover.findBySection('eot-warning');
      expect(eotRow0).not.toBeNull();
      expect(eotRow0!.classList.contains('nc-party-affix-pop-row--tradeoff')).toBe(true);
      expect(eotRow0!.findByClass('nc-party-affix-pop-tag')!.textContent).toBe('◆ 回合末预警 · 末-15');
      expect(eotRow0!.findByClass('nc-party-affix-pop-desc')!.textContent).toContain('预计受创 15（侵蚀 6 + 余响 9），净损血 11');
      expect(eotRow0!.textContent).not.toContain('掉血');

      // 2. Bench unit with 2 affixes + switchForecast + lethal EOT
      buttons[1]!.dispatch('mouseover');
      expect(popover.hidden).toBe(false);
      expect(countEl.textContent).toBe('战况 · 共 2 条词条');
      expect(popover.findBySection('switch-forecast')).not.toBeNull();
      const eotRow1 = popover.findBySection('eot-warning')!;
      expect(eotRow1.classList.contains('nc-party-affix-pop-row--cursed')).toBe(true);
      expect(eotRow1.findByClass('nc-party-affix-pop-tag')!.classList.contains('nc-party-affix-pop-tag--cursed')).toBe(true);
      expect(eotRow1.findByClass('nc-party-affix-pop-tag')!.textContent).toBe('◆ 回合末预警 · 末-12 · 致死');
      expect(eotRow1.findByClass('nc-party-affix-pop-desc')!.textContent).toContain('预计受创 12（侵蚀 12），净损血 12');
      expect(eotRow1.findByClass('nc-party-affix-pop-desc')!.textContent).toContain('侵蚀将触发击倒');
      // Both affixes still render
      expect(popover.textContent).toContain('疾影');
      expect(popover.textContent).toContain('薄契');
      expect(popover.findAllByClass('nc-party-affix-pop-row')).toHaveLength(4);

      // 3. Bench unit with 0 affixes and totalDamage === 0 stays closed
      buttons[2]!.dispatch('mouseover');
      expect(popover.hidden).toBe(true);

      // 4. Lethal EOT whose badgeLabel already includes 致死 must not repeat 致死, and empty badgeLabel falls back
      const lethalAlreadyLabeled: UnitEotWarningView = {
        corrodeDamage: 6,
        echoDamage: 0,
        totalDamage: 6,
        netHpDamage: 6,
        lethalRisk: true,
        badgeLabel: '末·致死!',
        tooltip: '回合末侵蚀余毒预计受创 6（3 层） · 净损 6 气血',
      };
      const emptyLabelEot: UnitEotWarningView = {
        corrodeDamage: 4,
        echoDamage: 0,
        totalDamage: 4,
        netHpDamage: 4,
        lethalRisk: false,
        badgeLabel: '',
        tooltip: '',
      };
      hud.update(
        makeBattleVm([
          { ...activeZeroAffixEot, eotWarning: lethalAlreadyLabeled },
          { ...benchZeroDamageEot, eotWarning: emptyLabelEot },
        ]),
        { isPreview: false },
      );

      buttons[0]!.dispatch('mouseover');
      const eotDedup = popover.findBySection('eot-warning')!;
      expect(eotDedup.findByClass('nc-party-affix-pop-tag')!.textContent).toBe('◆ 回合末预警 · 末·致死!');
      expect(eotDedup.findByClass('nc-party-affix-pop-desc')!.textContent).toBe(
        '回合末侵蚀余毒预计受创 6（3 层） · 净损 6 气血',
      );

      buttons[1]!.dispatch('mouseover');
      const eotFallback = popover.findBySection('eot-warning')!;
      expect(eotFallback.findByClass('nc-party-affix-pop-tag')!.textContent).toBe('◆ 回合末预警 · 蚀/鸣损血');
    } finally {
      hud.destroy();
    }
  });

  it('hides tactical rows in explore phase, for fainted units, and while battleHudAlpha < 1, preserving exact R62 affix-only contracts', () => {
    dom = installFakeDom();
    const hud = mountHud(dom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onSelectPartySlot: vi.fn(),
    });

    try {
      const affixA: AffixView = {
        id: 'iron_bark',
        name: '铁皮',
        polarity: 'positive',
        summary: '防御 +3',
      };
      const affixB: AffixView = {
        id: 'heavy_shell',
        name: '沉铁',
        polarity: 'tradeoff',
        summary: '防御 +4，速度 -2',
      };
      const forecast: UnitSwitchForecastView = {
        matchup: 'advantage',
        counteredByEnemyElement: null,
        countersEnemyElement: 'earth',
        estimatedIncomingDamage: 14,
        estimatedNetDamage: 14,
        highRisk: false,
        lethalRisk: false,
        isForcedSwitch: false,
        badgeLabel: '克敌 ▲',
        badgeTone: 'advantage',
        tooltip: '克制敌方土行',
      };
      const eot: UnitEotWarningView = {
        corrodeDamage: 8,
        echoDamage: 0,
        totalDamage: 8,
        netHpDamage: 8,
        lethalRisk: false,
        badgeLabel: '末-8',
        tooltip: '',
      };

      const livingBenchWithAffixes = makeUnit({
        instanceId: 'u0',
        name: '檐鸣兽',
        isActive: false,
        hp: 44,
        maxHp: 60,
        affixes: [affixA, affixB],
        switchForecast: forecast,
        eotWarning: eot,
      });
      const livingBenchZeroAffix = makeUnit({
        instanceId: 'u1',
        name: '苔蚀兽',
        isActive: false,
        hp: 40,
        maxHp: 60,
        affixes: [],
        switchForecast: forecast,
        eotWarning: eot,
      });
      const faintedWithAffixes = makeUnit({
        instanceId: 'u2',
        name: '残烛灵',
        isActive: false,
        hp: 0,
        maxHp: 56,
        affixes: [affixA, affixB],
        switchForecast: forecast,
        eotWarning: eot,
      });

      const battleVm = makeBattleVm([
        livingBenchWithAffixes,
        livingBenchZeroAffix,
        faintedWithAffixes,
      ]);

      // 1. During battleHudAlpha < 1 intro fade: 0-affix tactical card MUST NOT open
      hud.update(battleVm, { isPreview: false, battleHudAlpha: 0.4 });
      const popover = dom.host.findByClass('nc-party-affix-popover')!;
      const titleEl = popover.findByClass('nc-party-affix-pop-title')!;
      const countEl = popover.findByClass('nc-party-affix-pop-count')!;
      const wraps = dom.host.findAllByClass('nc-party-slot-wrap');
      const buttons = dom.host.findAllByClass('nc-party-slot');

      buttons[1]!.dispatch('mouseover');
      expect(popover.hidden).toBe(true);

      // Affix unit hovered during fade shows affixes only (no premature battle tactical rows)
      buttons[0]!.dispatch('mouseover');
      expect(popover.hidden).toBe(false);
      expect(countEl.textContent).toBe('共 2 条词条');
      expect(popover.findBySection('switch-forecast')).toBeNull();
      expect(popover.findBySection('eot-warning')).toBeNull();

      // 2. Completing entrance fade via setBattleHudAlpha(1) reveals tactical rows immediately
      hud.setBattleHudAlpha!(1);
      expect(popover.hidden).toBe(false);
      expect(countEl.textContent).toBe('战况 · 共 2 条词条');
      expect(popover.findBySection('switch-forecast')).not.toBeNull();
      expect(popover.findBySection('eot-warning')).not.toBeNull();

      // Now 0-affix bench ally opens cleanly (shows BOTH switch & EOT header), and dropping alpha back < 1 closes it immediately
      buttons[1]!.dispatch('mouseover');
      expect(popover.hidden).toBe(false);
      expect(countEl.textContent).toBe('换阵 · 回合末预警');
      hud.setBattleHudAlpha!(0.5);
      expect(popover.hidden).toBe(true);
      hud.setBattleHudAlpha!(1);

      // 3. Fainted unit with affixes preserves exact R62 contract (no tactical rows)
      wraps[2]!.dispatch('mouseover');
      expect(popover.hidden).toBe(false);
      expect(titleEl.textContent).toBe('残烛灵 · 已退场');
      expect(countEl.textContent).toBe('共 2 条词条');
      expect(popover.findBySection('switch-forecast')).toBeNull();
      expect(popover.findBySection('eot-warning')).toBeNull();
      expect(popover.textContent).toContain('铁皮');
      expect(popover.textContent).toContain('沉铁');

      // 4. Transitioning from battle -> explore strips tactical rows on affix unit & closes 0-affix unit
      buttons[0]!.dispatch('mouseover');
      expect(countEl.textContent).toBe('战况 · 共 2 条词条');
      hud.update(makeExploreVm([livingBenchWithAffixes, livingBenchZeroAffix, faintedWithAffixes]), {
        isPreview: false,
      });
      expect(popover.hidden).toBe(false);
      expect(countEl.textContent).toBe('共 2 条词条');
      expect(popover.findBySection('switch-forecast')).toBeNull();
      expect(popover.findBySection('eot-warning')).toBeNull();

      // Explore 0-affix unit with stale forecast stays closed
      buttons[1]!.dispatch('mouseover');
      expect(popover.hidden).toBe(true);
    } finally {
      hud.destroy();
    }
  });

  it('live-refreshes switchForecast and eotWarning updates while open and performs strictly 0 DOM writes on steady frames', () => {
    dom = installFakeDom();
    const hud = mountHud(dom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onSelectPartySlot: vi.fn(),
    });

    try {
      const activeUnit = makeUnit({ instanceId: 'u0', name: '檐鸣兽', isActive: true, affixes: [] });
      const benchBase = makeUnit({
        instanceId: 'u1',
        name: '苔蚀兽',
        isActive: false,
        hp: 32,
        maxHp: 60,
        affixes: [],
        switchForecast: {
          matchup: 'neutral',
          counteredByEnemyElement: null,
          countersEnemyElement: null,
          estimatedIncomingDamage: 12,
          estimatedNetDamage: 12,
          highRisk: false,
          lethalRisk: false,
          isForcedSwitch: false,
          badgeLabel: null,
          badgeTone: null,
          tooltip: '首轮试探',
        },
        eotWarning: {
          corrodeDamage: 4,
          echoDamage: 0,
          totalDamage: 4,
          netHpDamage: 4,
          lethalRisk: false,
          badgeLabel: '末-4',
          tooltip: '',
        },
      });

      const vm1 = makeBattleVm([activeUnit, benchBase]);
      hud.update(vm1, { isPreview: false });

      const popover = dom.host.findByClass('nc-party-affix-popover')!;
      const buttons = dom.host.findAllByClass('nc-party-slot');
      buttons[1]!.dispatch('mouseover');
      expect(popover.hidden).toBe(false);
      expect(popover.findBySection('switch-forecast')!.textContent).toContain('预估承伤 12');
      expect(popover.findBySection('eot-warning')!.textContent).toContain('末-4');

      // Steady frame while popover is open -> strictly 0 DOM mutations
      dom.counters.reset();
      hud.update(vm1, { isPreview: false });
      expect(dom.counters.total, dom.counters.ops.join(', ')).toBe(0);

      // Live target/turn change updates switchForecast & eotWarning immediately
      const vm2 = makeBattleVm([
        activeUnit,
        {
          ...benchBase,
          switchForecast: {
            ...benchBase.switchForecast!,
            estimatedIncomingDamage: 34,
            estimatedNetDamage: 34,
            highRisk: true,
            lethalRisk: true,
            interruptsBossCharge: true,
            interruptReason: '破盾打断',
            tooltip: '目标蓄力重击',
          },
          eotWarning: {
            corrodeDamage: 6,
            echoDamage: 10,
            totalDamage: 16,
            netHpDamage: 16,
            lethalRisk: true,
            badgeLabel: '末-16',
            tooltip: '',
          },
        },
      ]);
      hud.update(vm2, { isPreview: false });
      expect(popover.hidden).toBe(false);
      const swRow = popover.findBySection('switch-forecast')!;
      const eotRow = popover.findBySection('eot-warning')!;
      expect(swRow.classList.contains('nc-party-affix-pop-row--cursed')).toBe(true);
      expect(swRow.findByClass('nc-party-affix-pop-tag')!.textContent).toBe('✦ 可打断：破盾打断 · 致死风险');
      expect(swRow.findByClass('nc-party-affix-pop-desc')!.textContent).toContain('预估承伤 34（净损血 34）');
      expect(eotRow.classList.contains('nc-party-affix-pop-row--cursed')).toBe(true);
      expect(eotRow.findByClass('nc-party-affix-pop-tag')!.textContent).toBe('◆ 回合末预警 · 末-16 · 致死');
      expect(eotRow.findByClass('nc-party-affix-pop-desc')!.textContent).toContain('预计受创 16（侵蚀 6 + 余响 10），净损血 16');

      // Second steady frame after live update -> strictly 0 DOM mutations
      dom.counters.reset();
      hud.update(vm2, { isPreview: false });
      expect(dom.counters.total, dom.counters.ops.join(', ')).toBe(0);
    } finally {
      hud.destroy();
    }
  });

  it('is XSS-safe under throwing innerHTML, resilient to NaN/Infinity/malformed fields, enforces bidirectional mutual exclusion with all 4 popovers/drawers, and cleans up all listeners on destroy', () => {
    dom = installFakeDom();
    const hud = mountHud(dom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
      onSelectPartySlot: vi.fn(),
    });

    try {
      const activeUnit = makeUnit({
        instanceId: 'u0',
        name: '檐鸣兽',
        isActive: true,
        affixes: [],
      });
      const xssPayloadReason = '<img src=x onerror=alert(1)>';
      const xssPayloadTooltip = '<script>window.__pwn=1</script>';
      const xssPayloadBadge = '"><svg onload=1>';

      const xssBenchUnit = makeUnit({
        instanceId: 'u1',
        name: '苔蚀兽',
        isActive: false,
        hp: 40,
        maxHp: 60,
        affixes: [],
        switchForecast: {
          matchup: 'neutral',
          counteredByEnemyElement: null,
          countersEnemyElement: null,
          estimatedIncomingDamage: 15,
          estimatedNetDamage: 10,
          highRisk: false,
          lethalRisk: false,
          isForcedSwitch: false,
          badgeLabel: xssPayloadBadge,
          badgeTone: null,
          tooltip: xssPayloadTooltip,
          interruptsBossCharge: true,
          interruptReason: xssPayloadReason,
        },
        eotWarning: {
          corrodeDamage: 5,
          echoDamage: 3,
          totalDamage: 8,
          netHpDamage: 8,
          lethalRisk: false,
          badgeLabel: xssPayloadBadge,
          tooltip: xssPayloadTooltip,
        },
      });

      const malformedBenchUnit = makeUnit({
        instanceId: 'u2',
        name: '残烛灵',
        isActive: false,
        hp: 30,
        maxHp: 56,
        affixes: [
          null,
          {
            id: 'afx_bad',
            name: '残缺词条',
            summary: undefined,
            polarity: 'bogus_tone',
          },
        ] as unknown as UnitView['affixes'],
        switchForecast: {
          matchup: 'unknown_matchup' as unknown as UnitSwitchForecastView['matchup'],
          counteredByEnemyElement: null,
          countersEnemyElement: null,
          estimatedIncomingDamage: Number.NaN,
          estimatedNetDamage: Number.POSITIVE_INFINITY,
          highRisk: false,
          lethalRisk: false,
          isForcedSwitch: false,
          badgeLabel: 123 as unknown as string,
          badgeTone: null,
          tooltip: undefined as unknown as string,
        },
        eotWarning: {
          corrodeDamage: Number.NaN,
          echoDamage: Number.POSITIVE_INFINITY,
          totalDamage: Number.NaN,
          netHpDamage: Number.NEGATIVE_INFINITY,
          lethalRisk: false,
          badgeLabel: undefined as unknown as string,
          tooltip: null as unknown as string,
        },
      });

      const baseBattle = createPreviewViewModelSource('battle').getSnapshot();
      const vm: UiViewModel = {
        ...makeBattleVm([activeUnit, xssBenchUnit, malformedBenchUnit]),
        relics: baseBattle.relics,
      };
      expect(() => hud.update(vm, { isPreview: false })).not.toThrow();

      const popover = dom.host.findByClass('nc-party-affix-popover')!;
      const skillPopover = dom.host.findByClass('nc-skill-popover')!;
      const targetPopover = dom.host.findByClass('nc-target-popover')!;
      const battleLogDrawer = dom.host.findByClass('nc-battle-log-drawer')!;
      const relicPopover = dom.host.findByClass('nc-relic-popover')!;
      const partyStrip = dom.host.findByClass('nc-party-strip')!;
      const buttons = dom.host.findAllByClass('nc-party-slot');

      // 1. XSS safety under throwing innerHTML trap
      expect(() => buttons[1]!.dispatch('mouseover')).not.toThrow();
      expect(popover.hidden).toBe(false);
      expect(popover.textContent).toContain(xssPayloadReason);
      expect(popover.textContent).toContain(xssPayloadTooltip);
      expect(popover.textContent).toContain(xssPayloadBadge);

      // 2. Malformed / NaN / Infinity resilience (no throw, no NaN/Infinity, whitelisted tone)
      expect(() => buttons[2]!.dispatch('mouseover')).not.toThrow();
      expect(popover.hidden).toBe(false);
      expect(popover.textContent).not.toContain('NaN');
      expect(popover.textContent).not.toContain('Infinity');
      expect(popover.findBySection('eot-warning')).toBeNull();
      expect(popover.findBySection('switch-forecast')).not.toBeNull();
      expect(popover.textContent).toContain('残缺词条');
      const allRows = popover.findAllByClass('nc-party-affix-pop-row');
      for (const row of allRows) {
        expect(row.className).not.toContain('bogus_tone');
      }

      // 3. Non-array affixes guard
      const nonArrayVm: UiViewModel = {
        ...vm,
        party: [
          activeUnit,
          { ...xssBenchUnit, affixes: 'not-an-array' as unknown as UnitView['affixes'] },
          malformedBenchUnit,
        ],
      };
      expect(() => hud.update(nonArrayVm, { isPreview: false })).not.toThrow();
      buttons[1]!.dispatch('mouseover');
      expect(popover.hidden).toBe(false);

      // 4. Bidirectional mutual exclusion with skillPopover, targetPopover, battleLogDrawer, relicPopover
      const skillInspectBtn = dom.host.findByClass('nc-skill-inspect-btn')!;
      skillInspectBtn.click();
      expect(skillPopover.hidden).toBe(false);
      expect(popover.hidden).toBe(true);
      buttons[1]!.dispatch('mouseover');
      expect(popover.hidden).toBe(false);
      expect(skillPopover.hidden).toBe(true);

      const targetInspectBtn = dom.host.findByClass('nc-target-inspect-btn')!;
      targetInspectBtn.click();
      expect(targetPopover.hidden).toBe(false);
      expect(popover.hidden).toBe(true);
      buttons[1]!.dispatch('mouseover');
      expect(popover.hidden).toBe(false);
      expect(targetPopover.hidden).toBe(true);

      const battleLogBtn = dom.host.findByClass('nc-battle-log-btn')!;
      battleLogBtn.click();
      expect(battleLogDrawer.hidden).toBe(false);
      expect(popover.hidden).toBe(true);
      buttons[1]!.dispatch('mouseover');
      expect(popover.hidden).toBe(false);
      expect(battleLogDrawer.hidden).toBe(true);

      const relicSlot = dom.host.findByClass('nc-relic-slot')!;
      relicSlot.click();
      expect(relicPopover.hidden).toBe(false);
      expect(popover.hidden).toBe(true);
      buttons[1]!.dispatch('mouseover');
      expect(popover.hidden).toBe(false);
      expect(relicPopover.hidden).toBe(true);

      // 5. Escape dismisses popover cleanly
      const esc = dom.dispatchWindowKeyDown('Escape');
      expect(esc.defaultPrevented).toBe(true);
      expect(popover.hidden).toBe(true);

      // 6. destroy() leaves 0 leaked listeners
      hud.destroy();
      expect(partyStrip.listeners).toHaveLength(0);
      expect(dom.fakeDocument.listeners).toHaveLength(0);
      expect(dom.fakeWindow.listeners).toHaveLength(0);
    } finally {
      hud.destroy();
    }
  });

  it('[C4-P2] shows 换阵 · 回合末预警 when zero-affix ally has both tactical rows, avoids redundant 可打断：上场可打断, enforces non-digit boundary on numeric dedup, and scans affixes inline in computePartySlotSignature', () => {
    dom = installFakeDom();
    const hud = mountHud(dom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onSelectPartySlot: vi.fn(),
    });

    try {
      const activeUnit = makeUnit({ instanceId: 'u0', name: '檐鸣兽', isActive: true, affixes: [] });

      // 1. Zero-affix bench unit with BOTH switchForecast (reason includes '可打断' + boundary dedup test inDmg=1 vs '预计承伤 12') AND eotWarning (totalDamage=1 vs '受创 12')
      const benchDualBoundary = makeUnit({
        instanceId: 'u1',
        name: '苔蚀兽',
        isActive: false,
        hp: 40,
        maxHp: 60,
        shield: 0,
        affixes: [],
        switchForecast: {
          matchup: 'advantage',
          counteredByEnemyElement: null,
          countersEnemyElement: 'earth',
          estimatedIncomingDamage: 1,
          estimatedNetDamage: 1,
          highRisk: false,
          lethalRisk: false,
          isForcedSwitch: true,
          badgeLabel: '克敌 ▲',
          badgeTone: 'advantage',
          tooltip: '切入「苔蚀兽」：若不抵消预计承伤 12，当前降伤至 1',
          interruptsBossCharge: true,
          interruptReason: '上场可打断',
        },
        eotWarning: {
          corrodeDamage: 1,
          echoDamage: 0,
          totalDamage: 1,
          netHpDamage: 1,
          lethalRisk: false,
          badgeLabel: '末-1',
          tooltip: '参考基线受创 12 · 净损 12 气血',
        },
      });

      // 2. Lethal '✦ 上场可打断' + EOT split boundary (corrode=1 vs '侵蚀 10') + netDmg=1 vs '净伤 12'
      const benchSplitBoundary = makeUnit({
        instanceId: 'u2',
        name: '残烛灵',
        isActive: false,
        hp: 12,
        maxHp: 56,
        shield: 9,
        affixes: [],
        switchForecast: {
          matchup: 'neutral',
          counteredByEnemyElement: null,
          countersEnemyElement: null,
          estimatedIncomingDamage: 10,
          estimatedNetDamage: 1,
          highRisk: true,
          lethalRisk: true,
          isForcedSwitch: false,
          badgeLabel: '危·致死',
          badgeTone: 'lethal',
          tooltip: '预计承伤 10（历史参考净伤 12）',
          interruptsBossCharge: true,
          interruptReason: '✦ 上场可打断',
        },
        eotWarning: {
          corrodeDamage: 1,
          echoDamage: 2,
          totalDamage: 3,
          netHpDamage: 3,
          lethalRisk: false,
          badgeLabel: '末-3',
          tooltip: '预计受创 3（侵蚀 10 + 余响 2），净损血 3',
        },
      });

      hud.update(makeBattleVm([activeUnit, benchDualBoundary, benchSplitBoundary]), {
        isPreview: false,
      });

      const popover = dom.host.findByClass('nc-party-affix-popover')!;
      const countEl = popover.findByClass('nc-party-affix-pop-count')!;
      const buttons = dom.host.findAllByClass('nc-party-slot');

      // Slot 1: zero-affix with BOTH switchForecast + eotWarning -> '换阵 · 回合末预警'
      buttons[1]!.dispatch('mouseover');
      expect(popover.hidden).toBe(false);
      expect(countEl.textContent).toBe('换阵 · 回合末预警');

      const swRow1 = popover.findBySection('switch-forecast')!;
      expect(swRow1.findByClass('nc-party-affix-pop-tag')!.textContent).toBe('✦ 上场可打断');
      expect(swRow1.findByClass('nc-party-affix-pop-tag')!.textContent).not.toContain('可打断：上场可打断');
      // inDmg=1 must NOT falsely match '预计承伤 12' -> must prepend '预估承伤 1（净损血 1）'
      expect(swRow1.findByClass('nc-party-affix-pop-desc')!.textContent).toBe(
        '预估承伤 1（净损血 1） · 切入「苔蚀兽」：若不抵消预计承伤 12，当前降伤至 1',
      );

      const eotRow1 = popover.findBySection('eot-warning')!;
      // totalDmg=1 must NOT falsely match '受创 12' / '净损 12' -> must prepend exact breakdown
      expect(eotRow1.findByClass('nc-party-affix-pop-desc')!.textContent).toBe(
        '预计受创 1（侵蚀 1），净损血 1 · 参考基线受创 12 · 净损 12 气血',
      );

      // Slot 2: lethal '✦ 上场可打断' + netDmg=1 vs '净伤 12' + corrode=1 vs '侵蚀 10'
      buttons[2]!.dispatch('mouseover');
      expect(countEl.textContent).toBe('换阵 · 回合末预警');
      const swRow2 = popover.findBySection('switch-forecast')!;
      expect(swRow2.findByClass('nc-party-affix-pop-tag')!.textContent).toBe('✦ 上场可打断 · 致死风险');
      expect(swRow2.findByClass('nc-party-affix-pop-desc')!.textContent).toBe(
        '净损血 1 · 预计承伤 10（历史参考净伤 12）',
      );
      const eotRow2 = popover.findBySection('eot-warning')!;
      expect(eotRow2.findByClass('nc-party-affix-pop-desc')!.textContent).toBe(
        '预计受创 3（侵蚀 1 + 余响 2），净损血 3 · 预计受创 3（侵蚀 10 + 余响 2），净损血 3',
      );

      // Exact matching numbers (non-digit boundary satisfied) STILL deduplicate cleanly
      hud.update(
        makeBattleVm([
          activeUnit,
          {
            ...benchDualBoundary,
            switchForecast: {
              ...benchDualBoundary.switchForecast!,
              estimatedIncomingDamage: 12,
              estimatedNetDamage: 6,
              tooltip: '切入「苔蚀兽」：预计承伤 12（护盾抵消 6，净伤 6）',
            },
            eotWarning: {
              corrodeDamage: 10,
              echoDamage: 2,
              totalDamage: 12,
              netHpDamage: 12,
              lethalRisk: false,
              badgeLabel: '末-12',
              tooltip: '预计受创 12（侵蚀 10 + 余响 2），净损血 12',
            },
          },
        ]),
        { isPreview: false },
      );
      buttons[1]!.dispatch('mouseover');
      expect(popover.findBySection('switch-forecast')!.findByClass('nc-party-affix-pop-desc')!.textContent).toBe(
        '切入「苔蚀兽」：预计承伤 12（护盾抵消 6，净伤 6）',
      );
      expect(popover.findBySection('eot-warning')!.findByClass('nc-party-affix-pop-desc')!.textContent).toBe(
        '预计受创 12（侵蚀 10 + 余响 2），净损血 12',
      );

      // Audit 5640f7dd P2: hasLabeledIntToken('损血', totalDmg) must NOT falsely match inside '净损血 20'
      hud.update(
        makeBattleVm([
          activeUnit,
          makeUnit({
            instanceId: 'u_eot_net_prefix',
            name: '苔蚀兽',
            isActive: false,
            affixes: [],
            eotWarning: {
              corrodeDamage: 20,
              echoDamage: 0,
              totalDamage: 20,
              netHpDamage: 10,
              lethalRisk: false,
              badgeLabel: '末-20',
              tooltip: '参考净损血 20，本回合护盾后净损血 10',
            },
          }),
          makeUnit({
            instanceId: 'u_eot_gross_ok',
            name: '霜纹兽',
            isActive: false,
            affixes: [],
            eotWarning: {
              corrodeDamage: 20,
              echoDamage: 0,
              totalDamage: 20,
              netHpDamage: 10,
              lethalRisk: false,
              badgeLabel: '末-20',
              tooltip: '回合末损血 20，护盾后净损血 10',
            },
          }),
        ]),
        { isPreview: false },
      );
      buttons[1]!.dispatch('mouseover');
      expect(popover.findBySection('eot-warning')!.findByClass('nc-party-affix-pop-desc')!.textContent).toBe(
        '预计受创 20（侵蚀 20），净损血 10 · 参考净损血 20，本回合护盾后净损血 10',
      );
      buttons[2]!.dispatch('mouseover');
      expect(popover.findBySection('eot-warning')!.findByClass('nc-party-affix-pop-desc')!.textContent).toBe(
        '回合末损血 20，护盾后净损血 10',
      );

      // 3. Inline affix scan in computePartySlotSignature: malformed parity + zero per-frame getSafeUnitAffixes() heap allocation
      const malformedAffixUnit = makeUnit({
        instanceId: 'u_sig',
        name: '简印兽',
        isActive: true,
        affixes: [
          null,
          { id: '  ', name: '  ', summary: '  ', polarity: 'positive' },
          { id: '', name: '疾影', summary: undefined, polarity: 'bogus' },
        ] as unknown as UnitView['affixes'],
      });
      const normalizedAffixUnit = makeUnit({
        instanceId: 'u_sig',
        name: '简印兽',
        isActive: true,
        affixes: [{ id: 'affix_2', name: '疾影', summary: '疾影', polarity: 'tradeoff' }],
      });
      hud.update(makeBattleVm([malformedAffixUnit]), { isPreview: false });
      dom.counters.reset();
      // Equivalent normalized affix produces identical signature -> 0 DOM mutations
      hud.update(makeBattleVm([normalizedAffixUnit]), { isPreview: false });
      expect(dom.counters.total, dom.counters.ops.join(', ')).toBe(0);

      // Static allocation guard: computePartySlotSignature must scan unit.affixes inline instead of calling getSafeUnitAffixes()
      const hudSrc = fs.readFileSync(path.resolve(__dirname, '../src/ui/hud.ts'), 'utf8');
      const sigStart = hudSrc.indexOf('function computePartySlotSignature(');
      expect(sigStart).toBeGreaterThan(-1);
      const sigEnd = hudSrc.indexOf('\nfunction ', sigStart + 1);
      const sigBody = hudSrc.slice(sigStart, sigEnd > sigStart ? sigEnd : sigStart + 3000);
      expect(sigBody).not.toContain('getSafeUnitAffixes(');

      // Audit 4f88159d [P2 #5]: syncTargetPopover & syncPartyAffixPopover must ref-memoize unchanged open steady frames
      const targetPopStart = hudSrc.indexOf('function syncTargetPopover(');
      expect(targetPopStart).toBeGreaterThan(-1);
      const targetPopHead = hudSrc.slice(targetPopStart, targetPopStart + 900);
      expect(targetPopHead).toContain('lastTargetMemoBattleRef === battle');

      const partyPopStart = hudSrc.indexOf('function syncPartyAffixPopover(');
      expect(partyPopStart).toBeGreaterThan(-1);
      const partyPopHead = hudSrc.slice(partyPopStart, partyPopStart + 1000);
      expect(partyPopHead).toContain('lastPartyAffixMemoUnitRef === unit');
    } finally {
      hud.destroy();
    }
  });
});
