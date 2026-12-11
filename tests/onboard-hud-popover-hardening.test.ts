/**
 * W12 Strict RED -> GREEN Verification Suite:
 * Battle HUD party affix popover, relic/synergy/downside popovers & relic bar hardening:
 * bounded scans, CSS class whitelists, prototype-chain / Symbol / control-char signature
 * collision immunity, extreme numeric clamping, and zero redundant steady-frame DOM writes.
 *
 * Covers:
 * [W12-1] `syncPartyAffixPopover` & party affix pipeline:
 *   - Sparse 1e7 `affixes` & `party` bounded scan (`MAX_HUD_AFFIX_SCAN = 16`),
 *     object-typed `Array.prototype[0]` injection immunity, `Object.create(proto)` isolation,
 *     `Object.create(null)` support, `Symbol` immunity, `polarity` CSS class whitelist,
 *     `:` / `|` / `\u0000` / `\u001f` signature collision immunity, and 0 steady-frame DOM writes.
 * [W12-2] `renderRelics` & `syncRelicPopover` (single relic + downside ledger):
 *   - Sparse 1e7 `relics` (`MAX_HUD_RELIC_SCAN = 64`) & `synergyTags` (`MAX_HUD_SYNERGY_TAG_SCAN = 16`),
 *     object-typed `Array.prototype[0]` injection immunity, `Object.create(proto)` isolation,
 *     `Object.create(null)` support, `Symbol` full-field immunity, `category` CSS class whitelist,
 *     `1e25`/`NaN`/`Infinity`/`Symbol` `charges` clamping to `0..999`, empty `upside`/`downside`
 *     fallbacks without `.trim()` crashes, `:` / `|` / `,` / `\u001f` signature collision immunity,
 *     and 0 steady-frame / redundant-close DOM writes.
 * [W12-3] `renderRelicSynergies` & `syncRelicPopover` (synergy popover):
 *   - Sparse 1e7 `synergies` (`MAX_HUD_SYNERGY_SCAN = 32`), object-typed `Array.prototype[0]`
 *     injection immunity, `Object.create(proto)` isolation, `Object.create(null)` support,
 *     `Symbol` immunity, `1e25`/`NaN`/`Infinity` `count` clamping to `0..99`, `\u001e`/`\u001f`
 *     signature collision immunity, and 0 steady-frame DOM writes.
 * [W12-4] Real `createRun + projectRunStateToViewModel -> mountHud` integration acceptance
 *   + full static redline guard on `src/ui/hud.ts`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { createRun, type RelicInstance, type RunState } from '../src/sim/index';
import { mountHud } from '../src/ui/hud';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type {
  AffixView,
  RelicSynergyBadgeView,
  RelicView,
  UiViewModel,
  UnitView,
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
  expect(text, `${label} leaked Symbol`).not.toContain('Symbol');
  expect(text, `${label} leaked scientific notation`).not.toMatch(/\d+e\+\d+/i);
}

// =============================================================================
// Instrumented Headless DOM Harness (Tracks Steady-Frame & Redundant DOM Writes)
// =============================================================================

interface MutationCounters {
  total: number;
  ops: string[];
  record(el: FakeElement, op: string): void;
  reset(): void;
}

interface ListenerEntry {
  readonly type: string;
  readonly fn: (ev: unknown) => void;
  readonly capture: boolean;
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
  public scrollTop = 0;
  public scrollHeight = 0;
  public clientHeight = 0;
  public scrollLeft = 0;
  public scrollWidth = 0;
  public clientWidth = 0;
  public isContentEditable = false;
  public parentNode: FakeElement | null = null;
  public readonly style: Record<string, string>;
  public readonly dataset: Record<string, string | undefined>;
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners: ListenerEntry[] = [];

  private _className = '';
  private _text = '';
  private _title = '';
  private _hidden = false;
  private _disabled = false;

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
    activeCounters?.record(this, `hidden=${v}`);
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

  public matches(selector: string): boolean {
    const trimmed = selector.trim();
    const attrOnly = /^\[([a-z0-9-]+)\]$/i.exec(trimmed);
    if (attrOnly) {
      return this.attributes.has(attrOnly[1]!);
    }
    const tagAttr = /^([a-z0-9-]+)\[([a-z0-9-]+)\]$/i.exec(trimmed);
    if (tagAttr) {
      return (
        this.tagName === tagAttr[1]!.toUpperCase() &&
        this.attributes.has(tagAttr[2]!)
      );
    }
    if (trimmed.startsWith('.')) {
      return this.classList.contains(trimmed.slice(1));
    }
    return false;
  }

  public closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  public addEventListener(
    type: string,
    fn: (ev: unknown) => void,
    options?: boolean | { capture?: boolean },
  ): void {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    this.listeners.push({ type, fn, capture });
  }

  public removeEventListener(
    type: string,
    fn: (ev: unknown) => void,
    options?: boolean | { capture?: boolean },
  ): void {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    const idx = this.listeners.findIndex(
      (e) => e.type === type && e.fn === fn && e.capture === capture,
    );
    if (idx >= 0) this.listeners.splice(idx, 1);
  }

  public dispatch(type: string, extra: Record<string, unknown> = {}): void {
    let stopped = false;
    const event = {
      type,
      target: this as FakeElement,
      currentTarget: this as FakeElement,
      relatedTarget: null as unknown,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {
        stopped = true;
      },
      stopImmediatePropagation() {
        stopped = true;
      },
      ...extra,
    };
    const pathNodes: FakeElement[] = [];
    let cur: FakeElement | null = this;
    while (cur !== null) {
      pathNodes.push(cur);
      cur = cur.parentNode;
    }
    for (const node of pathNodes) {
      event.currentTarget = node;
      for (const entry of [...node.listeners]) {
        if (entry.type === type) {
          entry.fn(event);
          if (stopped) return;
        }
      }
      if (stopped) return;
    }
  }

  public click(): void {
    if (this._disabled) return;
    this.dispatch('click');
  }

  public focus(): void {
    if (activeDoc) activeDoc.activeElement = this;
    this.dispatch('focusin');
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

class FakeButtonElement extends FakeElement {
  constructor() {
    super('button');
  }
}

interface InstalledDom {
  readonly host: FakeElement;
  readonly counters: MutationCounters;
  readonly dispatchKeyDown: (key: string) => { readonly prevented: boolean };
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
  const docListeners: ListenerEntry[] = [];
  const winListeners: ListenerEntry[] = [];
  activeHost = host;
  activeCounters = counters;

  const doc = {
    activeElement: null as FakeElement | null,
    createElement(tag: string): FakeElement {
      return tag.toLowerCase() === 'button' ? new FakeButtonElement() : new FakeElement(tag);
    },
    addEventListener(type: string, fn: (ev: unknown) => void, capture = false): void {
      docListeners.push({ type, fn, capture: Boolean(capture) });
    },
    removeEventListener(type: string, fn: (ev: unknown) => void, capture = false): void {
      const cap = Boolean(capture);
      const idx = docListeners.findIndex(
        (e) => e.type === type && e.fn === fn && e.capture === cap,
      );
      if (idx >= 0) docListeners.splice(idx, 1);
    },
  };
  activeDoc = doc;

  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener(type: string, fn: (ev: unknown) => void, capture = false): void {
      winListeners.push({ type, fn, capture: Boolean(capture) });
    },
    removeEventListener(type: string, fn: (ev: unknown) => void, capture = false): void {
      const cap = Boolean(capture);
      const idx = winListeners.findIndex(
        (e) => e.type === type && e.fn === fn && e.capture === cap,
      );
      if (idx >= 0) winListeners.splice(idx, 1);
    },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    matchMedia: () => ({ matches: false }),
  };

  Object.defineProperty(globalThis, 'Node', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', {
    value: FakeButtonElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'HTMLCanvasElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });

  return {
    host,
    counters,
    dispatchKeyDown(key: string) {
      let prevented = false;
      const ev = {
        key,
        code: key,
        repeat: false,
        isComposing: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        target: doc.activeElement ?? host,
        defaultPrevented: false,
        preventDefault() {
          prevented = true;
          this.defaultPrevented = true;
        },
        stopPropagation() {},
        stopImmediatePropagation() {},
      };
      for (const entry of [...winListeners]) {
        if (entry.type === 'keydown') entry.fn(ev);
      }
      return { prevented };
    },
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

function makeUnit(overrides: Partial<UnitView> = {}): UnitView {
  return {
    instanceId: 'u_w12_0',
    speciesId: 'echo_eave',
    name: '檐鸣兽',
    side: 'ally',
    clan: 'echo',
    element: 'metal',
    row: 'front',
    isActive: true,
    isBoss: false,
    hp: 60,
    maxHp: 60,
    shield: 0,
    weakness: 0,
    hostility: 0,
    charge: 1,
    maxCharge: 3,
    affixes: [],
    ...overrides,
  };
}

function makeHudVm(overrides: Partial<UiViewModel> = {}): UiViewModel {
  const base = createPreviewViewModelSource('battle').getSnapshot();
  return {
    ...base,
    ...overrides,
  };
}

function withArrayProto0<T>(value: unknown, fn: () => T): T {
  const arrayProto = Array.prototype as unknown as Record<number, unknown>;
  const prev = Object.getOwnPropertyDescriptor(arrayProto, 0);
  Object.defineProperty(arrayProto, 0, {
    value,
    configurable: true,
    writable: true,
    enumerable: false,
  });
  try {
    return fn();
  } finally {
    if (prev === undefined) {
      delete arrayProto[0];
    } else {
      Object.defineProperty(arrayProto, 0, prev);
    }
  }
}

// =============================================================================
// [W12-1] syncPartyAffixPopover & Party Affix Pipeline Hardening
// =============================================================================

describe('[W12-1] syncPartyAffixPopover bounded scan, prototype/Symbol/CSS-injection/collision hardening & 0 steady-frame writes', () => {
  it('bounds sparse 1e7 affixes, blocks object Array.prototype[0] injection, isolates Object.create(proto), and supports Object.create(null)', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {});
    try {
      withArrayProto0(
        {
          id: 'proto_injected',
          name: '原型偷渡词条',
          polarity: 'cursed',
          summary: '不应从 Array.prototype[0] 读出',
        },
        () => {
          const sparseAffixes = new Array<AffixView>(1e7);
          sparseAffixes[1] = {
            id: 'aff_valid_1',
            name: '轻羽\u001f印',
            polarity: 'positive',
            summary: '先手速度 +3\u0000稳态',
          };
          sparseAffixes[16] = {
            id: 'aff_oob_16',
            name: '超限词条十六',
            polarity: 'cursed',
            summary: '超过上限不应扫描',
          };
          sparseAffixes[9_999_999] = {
            id: 'aff_oob_tail',
            name: '末尾超限词条',
            polarity: 'cursed',
            summary: '末尾超限不应扫描',
          };

          // Prototype-inherited affix (no own fields) MUST be ignored
          const protoAffix = Object.create({
            id: 'inherited_affix',
            name: '原型继承词条',
            polarity: 'cursed',
            summary: '原型继承说明',
          }) as AffixView;
          sparseAffixes[2] = protoAffix;

          // Object.create(null) affix with own fields MUST render cleanly
          const nullProtoAffix = Object.create(null) as Record<string, unknown>;
          nullProtoAffix.id = 'null_proto_aff';
          nullProtoAffix.name = '无原型石印';
          nullProtoAffix.polarity = 'tradeoff';
          nullProtoAffix.summary = '护甲 +3，速度 -1';
          sparseAffixes[3] = nullProtoAffix as unknown as AffixView;

          // Object.create(null) unit with sparse 1e7 affixes
          const nullProtoUnit = Object.create(null) as Record<string, unknown>;
          nullProtoUnit.instanceId = 'u_null_0';
          nullProtoUnit.speciesId = 'echo_eave';
          nullProtoUnit.name = '无原型檐兽';
          nullProtoUnit.side = 'ally';
          nullProtoUnit.clan = 'echo';
          nullProtoUnit.element = 'metal';
          nullProtoUnit.row = 'front';
          nullProtoUnit.isActive = true;
          nullProtoUnit.isBoss = false;
          nullProtoUnit.hp = 48;
          nullProtoUnit.maxHp = 60;
          nullProtoUnit.shield = 0;
          nullProtoUnit.weakness = 0;
          nullProtoUnit.hostility = 0;
          nullProtoUnit.charge = 1;
          nullProtoUnit.maxCharge = 3;
          nullProtoUnit.affixes = sparseAffixes;

          // Prototype-inherited unit on slot 1 (all fields on prototype) MUST NOT open popover
          const inheritedUnit = Object.create({
            instanceId: 'u_proto_1',
            name: '原型继承兽',
            hp: 50,
            maxHp: 50,
            affixes: [
              { id: 'p1', name: '原型词条', polarity: 'positive', summary: '不应读出' },
            ],
          }) as UnitView;

          const t0 = performance.now();
          expect(() =>
            hud.update(
              makeHudVm({
                party: [nullProtoUnit as unknown as UnitView, inheritedUnit],
              }),
              { isPreview: false },
            ),
          ).not.toThrow();
          expect(performance.now() - t0).toBeLessThan(200);

          const wraps = activeDom!.host.findAllByClass('nc-party-slot-wrap');
          const popover = activeDom!.host.findByClass('nc-party-affix-popover')!;
          const popTitle = activeDom!.host.findByClass('nc-party-affix-pop-title')!;
          const popCount = activeDom!.host.findByClass('nc-party-affix-pop-count')!;
          const popList = activeDom!.host.findByClass('nc-party-affix-pop-list')!;

          // Hover slot 0 (null-proto unit with sparse 1e7 affixes)
          const tHover = performance.now();
          wraps[0]!.dispatch('mouseover');
          expect(performance.now() - tHover).toBeLessThan(200);

          expect(popover.hidden).toBe(false);
          expect(popTitle.textContent).toBe('无原型檐兽');
          expect(popCount.textContent).toBe('共 2 条词条');
          expect(popList.textContent).toContain('轻羽 印');
          expect(popList.textContent).toContain('先手速度 +3 稳态');
          expect(popList.textContent).toContain('无原型石印');
          expect(popList.textContent).not.toContain('原型偷渡词条');
          expect(popList.textContent).not.toContain('超限词条十六');
          expect(popList.textContent).not.toContain('末尾超限词条');
          expect(popList.textContent).not.toContain('原型继承词条');
          expect(popList.textContent).not.toMatch(CONTROL_CHAR_RE);

          // Hover slot 1 (prototype-inherited unit) -> popover must stay closed (0 own affixes)
          wraps[1]!.dispatch('mouseover');
          expect(popover.hidden).toBe(true);

          // Sparse vm.party with hole at slot 0 MUST NOT inherit Array.prototype[0] unit
          const sparseParty = new Array<UnitView>(3);
          sparseParty[2] = makeUnit({ instanceId: 'u_slot2', name: '稳态兽', affixes: [] });
          hud.update(makeHudVm({ party: sparseParty }), { isPreview: false });
          wraps[0]!.dispatch('mouseover');
          expect(popover.hidden).toBe(true);
          expect(wraps[0]!.textContent).not.toContain('原型偷渡词条');
        },
      );
    } finally {
      hud.destroy();
    }
  });

  it('survives Symbol injection, blocks polarity CSS class injection, falls back empty unit name & summary, and prevents : / | / \\u001f signature collisions with 0 steady-frame writes', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {});
    try {
      const sym = Symbol('evil_affix');
      const symbolUnit = makeUnit({
        instanceId: sym as unknown as string,
        name: sym as unknown as string,
        hp: sym as unknown as number,
        affixes: [
          {
            id: sym as unknown as string,
            name: sym as unknown as string,
            polarity: sym as unknown as AffixView['polarity'],
            summary: sym as unknown as string,
          },
          {
            id: 'aff_css_inject',
            name: '裂纹印',
            polarity: 'positive evil-affix-cls injected' as unknown as AffixView['polarity'],
            summary: '   ',
          },
          {
            id: 'aff_proto_pol',
            name: '古篆',
            polarity: 'toString' as unknown as AffixView['polarity'],
            summary: sym as unknown as string,
          },
        ],
      });

      expect(() =>
        hud.update(makeHudVm({ party: [symbolUnit] }), { isPreview: false }),
      ).not.toThrow();

      const wraps = activeDom.host.findAllByClass('nc-party-slot-wrap');
      const popover = activeDom.host.findByClass('nc-party-affix-popover')!;
      const popTitle = activeDom.host.findByClass('nc-party-affix-pop-title')!;
      const popCount = activeDom.host.findByClass('nc-party-affix-pop-count')!;
      const popRows = () => activeDom!.host.findAllByClass('nc-party-affix-pop-row');

      expect(() => wraps[0]!.dispatch('mouseover')).not.toThrow();
      expect(popover.hidden).toBe(false);
      // Symbol name falls back to '夜兽', Symbol hp falls back to 0 (fainted)
      expect(popTitle.textContent).toBe('夜兽 · 已退场');
      // All-Symbol affix skipped, leaving 2 valid rows
      expect(popCount.textContent).toBe('共 2 条词条');

      const rows = popRows();
      expect(rows).toHaveLength(2);
      // CSS class injection blocked on both row and tag, downgraded to whitelisted --neutral
      expect(rows[0]!.className).toBe('nc-party-affix-pop-row nc-party-affix-pop-row--neutral');
      expect(rows[0]!.className).not.toContain('evil-affix-cls');
      expect(rows[0]!.className).not.toContain('injected');
      const tag0 = rows[0]!.children[0]!;
      const desc0 = rows[0]!.children[1]!;
      expect(tag0.className).toBe('nc-party-affix-pop-tag nc-party-affix-pop-tag--neutral');
      expect(tag0.textContent).toBe('◆ 裂纹印 · 词条');
      // Empty summary falls back to safeName
      expect(desc0.textContent).toBe('裂纹印');

      expect(rows[1]!.className).toBe('nc-party-affix-pop-row nc-party-affix-pop-row--neutral');
      expect(rows[1]!.className).not.toContain('toString');
      expect(rows[1]!.children[1]!.textContent).toBe('古篆');
      expect(popover.textContent).not.toContain('Symbol');

      // Also verify primary affix chip on party slot blocked CSS injection
      const primaryAffixChip = wraps[0]!.findByClass('nc-affix-chip')!;
      expect(primaryAffixChip.className).toBe('nc-affix-chip nc-affix-chip--neutral');
      expect(primaryAffixChip.className).not.toContain('evil-affix-cls');

      // Colon `:` signature collision check: (name='甲:乙', summary='丙') vs (name='甲', summary='乙:丙')
      const vmColonA = makeHudVm({
        party: [
          makeUnit({
            instanceId: 'u_col',
            name: '檐鸣兽',
            affixes: [{ id: 'a', polarity: 'positive', name: '甲:乙', summary: '丙' }],
          }),
        ],
      });
      const vmColonB = makeHudVm({
        party: [
          makeUnit({
            instanceId: 'u_col',
            name: '檐鸣兽',
            affixes: [{ id: 'a', polarity: 'positive', name: '甲', summary: '乙:丙' }],
          }),
        ],
      });
      hud.update(vmColonA, { isPreview: false });
      expect(popRows()[0]!.children[0]!.textContent).toBe('▲ 甲:乙 · 增益');
      expect(popRows()[0]!.children[1]!.textContent).toBe('丙');

      hud.update(vmColonB, { isPreview: false });
      expect(popRows()[0]!.children[0]!.textContent).toBe('▲ 甲 · 增益');
      expect(popRows()[0]!.children[1]!.textContent).toBe('乙:丙');

      // Pipe `|` & `\u001f` collision check
      const vmCtrlA = makeHudVm({
        party: [
          makeUnit({
            instanceId: 'u\u001fa',
            name: '乙兽',
            affixes: [{ id: 'k', polarity: 'tradeoff', name: '灵\u001f纹', summary: '增伤|甲' }],
          }),
        ],
      });
      const vmCtrlB = makeHudVm({
        party: [
          makeUnit({
            instanceId: 'u',
            name: 'a\u001f乙兽',
            affixes: [{ id: 'k', polarity: 'tradeoff', name: '灵', summary: '纹\u001f增伤|甲' }],
          }),
        ],
      });
      hud.update(vmCtrlA, { isPreview: false });
      expect(popTitle.textContent).toBe('乙兽');
      expect(popRows()[0]!.children[0]!.textContent).toBe('◆ 灵 纹 · 权衡');
      expect(popRows()[0]!.children[1]!.textContent).toBe('增伤|甲');

      hud.update(vmCtrlB, { isPreview: false });
      expect(popTitle.textContent).toBe('a 乙兽');
      expect(popRows()[0]!.children[0]!.textContent).toBe('◆ 灵 · 权衡');
      expect(popRows()[0]!.children[1]!.textContent).toBe('纹 增伤|甲');
      expect(popover.textContent).not.toMatch(CONTROL_CHAR_RE);

      // Steady identical frame with party affix popover OPEN -> strictly 0 DOM mutations
      activeDom.counters.reset();
      hud.update(vmCtrlB, { isPreview: false });
      expect(
        activeDom.counters.total,
        `Unexpected steady-frame HUD mutations: ${activeDom.counters.ops.join(', ')}`,
      ).toBe(0);
    } finally {
      hud.destroy();
    }
  });
});

// =============================================================================
// [W12-2] renderRelics & syncRelicPopover (Single Relic + Downside Ledger) Hardening
// =============================================================================

describe('[W12-2] renderRelics & syncRelicPopover bounded scan, prototype/Symbol/CSS/clamp/collision hardening & 0 steady-frame writes', () => {
  it('bounds sparse 1e7 relics & synergyTags, blocks Array.prototype[0] injection, isolates Object.create(proto), and supports Object.create(null)', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {});
    try {
      withArrayProto0(
        {
          id: 'proto_relic_0',
          name: '原型偷渡遗物',
          category: 'combat',
          upside: '原型增益',
          downside: '原型代价',
          charges: null,
          active: true,
          tag: 'proto_tag',
          label: '原型共鸣',
        },
        () => {
          const sparseTags = new Array<NonNullable<RelicView['synergyTags']>[number]>(1e7);
          sparseTags[1] = { tag: 'ember', label: '残薪\u001f灯' };
          sparseTags[16] = { tag: 'oob_tag' as unknown as 'ember', label: '超限标签' };
          sparseTags[9_999_999] = { tag: 'tail_tag' as unknown as 'ember', label: '末尾标签' };

          const nullProtoRelic = Object.create(null) as Record<string, unknown>;
          nullProtoRelic.id = 'r_null_proto';
          nullProtoRelic.name = '无原型古灯';
          nullProtoRelic.category = 'dungeon';
          nullProtoRelic.upside = '照夜视野 +1';
          nullProtoRelic.downside = '逃跑额外 +3 敌意';
          nullProtoRelic.charges = 3;
          nullProtoRelic.active = true;
          nullProtoRelic.synergyTags = sparseTags;

          const inheritedRelic = Object.create({
            id: 'r_inherited',
            name: '继承遗物',
            category: 'combat',
            upside: '继承增益',
            downside: '继承代价',
            charges: null,
            active: true,
          }) as RelicView;

          const sparseRelics = new Array<RelicView>(1e7);
          sparseRelics[1] = nullProtoRelic as unknown as RelicView;
          sparseRelics[2] = inheritedRelic;
          sparseRelics[64] = {
            id: 'r_oob_64',
            name: '超限遗物六十四',
            category: 'combat',
            upside: '超限增益',
            downside: '超限代价',
            charges: null,
            active: true,
          };
          sparseRelics[9_999_999] = {
            id: 'r_oob_tail',
            name: '末尾超限遗物',
            category: 'pact',
            upside: '末尾增益',
            downside: '末尾代价',
            charges: null,
            active: true,
          };

          const t0 = performance.now();
          expect(() =>
            hud.update(makeHudVm({ relics: sparseRelics }), { isPreview: false }),
          ).not.toThrow();
          expect(performance.now() - t0).toBeLessThan(200);

          const relicBtns = activeDom!.host.findAllByClass('nc-relic-slot');
          expect(relicBtns).toHaveLength(1);
          expect(relicBtns[0]!.dataset.relicId).toBe('r_null_proto');
          expect(relicBtns[0]!.getAttribute('aria-label')).toContain('共鸣：残薪 灯');
          expect(relicBtns[0]!.getAttribute('aria-label')).not.toContain('原型共鸣');
          expect(relicBtns[0]!.getAttribute('aria-label')).not.toContain('超限标签');
          expect(relicBtns[0]!.getAttribute('aria-label')).not.toContain('末尾标签');
          expect(relicBtns[0]!.getAttribute('aria-label')).not.toMatch(CONTROL_CHAR_RE);

          const relicCount = activeDom!.host.findByClass('nc-relic-count')!;
          expect(relicCount.textContent).toBe('1 件');

          const downsideBadge = activeDom!.host.findByClass('nc-relic-downside-badge')!;
          expect(downsideBadge.hidden).toBe(false);
          expect(downsideBadge.textContent).toBe('▼ 代价 ×1');
          expect(downsideBadge.title).not.toContain('原型偷渡遗物');
          expect(downsideBadge.title).not.toContain('继承遗物');
          expect(downsideBadge.title).not.toContain('超限遗物六十四');

          // Click relic button -> opens single-relic popover cleanly
          relicBtns[0]!.click();
          const popover = activeDom!.host.findByClass('nc-relic-popover')!;
          const popName = activeDom!.host.findByClass('nc-relic-pop-name')!;
          expect(popover.hidden).toBe(false);
          expect(popName.textContent).toBe('无原型古灯');
        },
      );
    } finally {
      hud.destroy();
    }
  });

  it('survives Symbol fields, blocks category CSS injection, clamps 1e25/NaN/Infinity charges to 0..999, falls back empty upside/downside, and prevents signature collisions + redundant DOM writes', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {});
    try {
      const sym = Symbol('evil_relic');
      const allSymbolRelic = {
        id: sym,
        name: sym,
        category: sym,
        upside: sym,
        downside: sym,
        charges: sym,
        active: sym,
        synergyTags: [{ tag: sym, label: sym }],
      } as unknown as RelicView;

      const cssAndClampRelic = {
        id: 'r_clamp',
        name: '百炼铜镜',
        category: 'combat evil-relic-cls injected',
        upside: '',
        downside: sym,
        charges: 1e25,
        active: true,
        synergyTags: [{ tag: sym, label: '残薪' }],
      } as unknown as RelicView;

      const nanChargeRelic = {
        id: 'r_nan',
        name: '碎瓷筹',
        category: 'toString',
        upside: '首击 +8%',
        downside: '   ',
        charges: Number.NaN,
        active: true,
      } as unknown as RelicView;

      const infChargeRelic = {
        id: 'r_inf',
        name: '无尽筹',
        category: sym,
        upside: '护盾 +6',
        downside: '每战损血 2',
        charges: Number.POSITIVE_INFINITY,
        active: true,
      } as unknown as RelicView;

      expect(() =>
        hud.update(
          makeHudVm({
            relics: [allSymbolRelic, cssAndClampRelic, nanChargeRelic, infChargeRelic],
          }),
          { isPreview: false },
        ),
      ).not.toThrow();

      // All-Symbol relic skipped -> 3 valid relics
      const relicBtns = activeDom.host.findAllByClass('nc-relic-slot');
      expect(relicBtns).toHaveLength(3);

      // 1. Category CSS injection blocked & 1e25 charges clamped to 999
      const btnClamp = relicBtns[0]!;
      expect(btnClamp.className).toBe('nc-relic-slot');
      expect(btnClamp.className).not.toContain('evil-relic-cls');
      expect(btnClamp.className).not.toContain('injected');
      expect(btnClamp.textContent).toContain('余999次');
      expect(btnClamp.textContent).not.toMatch(/e\+/i);
      expect(btnClamp.getAttribute('aria-label')).not.toContain('Symbol');

      // 2. Prototype-key category 'toString' blocked & NaN charges clamped to 0 (depleted)
      const btnNan = relicBtns[1]!;
      expect(btnNan.className).toBe('nc-relic-slot nc-relic-slot--inactive');
      expect(btnNan.className).not.toContain('toString');
      expect(btnNan.textContent).toContain('已耗尽');
      expect(btnNan.textContent).not.toContain('NaN');

      // 3. Symbol category blocked & Infinity charges clamped to 0 (depleted -> excluded from downside ledger)
      const btnInf = relicBtns[2]!;
      expect(btnInf.className).toBe('nc-relic-slot nc-relic-slot--inactive');
      expect(btnInf.textContent).toContain('已耗尽');
      expect(btnInf.textContent).not.toContain('Infinity');

      const downsideBadge = activeDom.host.findByClass('nc-relic-downside-badge')!;
      expect(downsideBadge.hidden).toBe(true);

      // Click r_clamp -> single-relic popover shows safe fallbacks for empty upside & Symbol downside + clamped 999 charges
      btnClamp.click();
      const popover = activeDom.host.findByClass('nc-relic-popover')!;
      const popCat = activeDom.host.findByClass('nc-relic-pop-cat')!;
      const popDescs = activeDom.host.findAllByClass('nc-relic-pop-desc');
      const popFoot = activeDom.host.findByClass('nc-relic-pop-foot')!;
      expect(popover.hidden).toBe(false);
      expect(popCat.textContent).toBe('遗物');
      expect(popDescs[0]!.textContent).toBe('被动遗物效果生效中');
      expect(popDescs[1]!.textContent).toBe('无额外代价');
      expect(popFoot.textContent).toContain('限次可用 · 余 999 次');
      expect(popover.textContent).not.toContain('Symbol');
      expect(popover.textContent).not.toMatch(/e\+/i);

      // Colon `:` & control-char `\u001f` collision checks in computeRelicSignature & syncRelicPopover
      const relicColonA: RelicView = {
        id: 'r_col',
        name: '墨印',
        category: 'combat',
        upside: '甲:乙',
        downside: '丙',
        charges: null,
        active: true,
        synergyTags: [{ tag: 'a:b' as unknown as 'ember', label: '丙' }],
      };
      const relicColonB: RelicView = {
        id: 'r_col',
        name: '墨印',
        category: 'combat',
        upside: '甲',
        downside: '乙:丙',
        charges: null,
        active: true,
        synergyTags: [{ tag: 'a' as unknown as 'ember', label: 'b:丙' }],
      };
      hud.update(makeHudVm({ relics: [relicColonA] }), { isPreview: false });
      activeDom.host.findByClass('nc-relic-slot')!.click();
      expect(popDescs[0]!.textContent).toBe('甲:乙');
      expect(popDescs[1]!.textContent).toBe('丙');

      hud.update(makeHudVm({ relics: [relicColonB] }), { isPreview: false });
      expect(popDescs[0]!.textContent).toBe('甲');
      expect(popDescs[1]!.textContent).toBe('乙:丙');
      expect(activeDom.host.findByClass('nc-relic-slot')!.getAttribute('aria-label')).toContain('共鸣：b:丙');

      // `\u001f` collision check in both single-relic popover AND downside ledger
      const relicCtrlA: RelicView = {
        id: 'r_ctrl',
        name: '灯\u001f一',
        category: 'pact',
        upside: '增\u001f一',
        downside: '损血',
        charges: null,
        active: true,
      };
      const relicCtrlB: RelicView = {
        id: 'r_ctrl',
        name: '灯',
        category: 'pact',
        upside: '增',
        downside: '一\u001f损血',
        charges: null,
        active: true,
      };
      hud.update(makeHudVm({ relics: [relicCtrlA] }), { isPreview: false });
      downsideBadge.click();
      expect(popover.hidden).toBe(false);
      expect(popDescs[1]!.textContent).toBe('「灯 一」损血');

      const vmCtrlB = makeHudVm({ relics: [relicCtrlB] });
      hud.update(vmCtrlB, { isPreview: false });
      expect(popDescs[1]!.textContent).toBe('「灯」一 损血');
      expect(downsideBadge.title).toContain('「灯」一 损血');
      expect(popover.textContent).not.toMatch(CONTROL_CHAR_RE);

      // Steady identical frame with downside ledger popover OPEN -> strictly 0 DOM mutations
      activeDom.counters.reset();
      hud.update(vmCtrlB, { isPreview: false });
      expect(
        activeDom.counters.total,
        `Unexpected steady-frame mutations (downside open): ${activeDom.counters.ops.join(', ')}`,
      ).toBe(0);

      // Switch to pinned single-relic popover -> identical frame -> strictly 0 DOM mutations
      activeDom.host.findByClass('nc-relic-slot')!.click();
      activeDom.counters.reset();
      hud.update(vmCtrlB, { isPreview: false });
      expect(
        activeDom.counters.total,
        `Unexpected steady-frame mutations (relic open): ${activeDom.counters.ops.join(', ')}`,
      ).toBe(0);

      // Empty id fallback & duplicate id disambiguation + switching relic A->B incurs 0 redundant relicPopover.hidden writes
      const emptyAndDupRelics: readonly RelicView[] = [
        {
          id: '',
          name: '无号残镜',
          category: 'dungeon',
          upside: '视野 +1',
          downside: '无额外代价',
          charges: null,
          active: true,
        },
        {
          id: 'dup_relic',
          name: '双影印·甲',
          category: 'combat',
          upside: '首击 +5%',
          downside: '无额外代价',
          charges: null,
          active: true,
        },
        {
          id: 'dup_relic',
          name: '双影印·乙',
          category: 'pact',
          upside: '结契 +5%',
          downside: '无额外代价',
          charges: null,
          active: true,
        },
      ];
      hud.update(makeHudVm({ relics: emptyAndDupRelics }), { isPreview: false });
      const dedupBtns = activeDom.host.findAllByClass('nc-relic-slot');
      expect(dedupBtns).toHaveLength(3);
      expect(dedupBtns[0]!.dataset.relicId).toBeTruthy();
      expect(dedupBtns[1]!.dataset.relicId).toBe('dup_relic');
      expect(dedupBtns[2]!.dataset.relicId).not.toBe('dup_relic');
      dedupBtns[0]!.click();
      expect(popover.hidden).toBe(false);
      expect(activeDom.host.findByClass('nc-relic-pop-name')!.textContent).toBe('无号残镜');

      // Switching from already-open relic 0 to relic 2 must NOT redundantly write relicPopover.hidden or popUpsideRow.hidden
      activeDom.counters.reset();
      dedupBtns[2]!.click();
      expect(activeDom.host.findByClass('nc-relic-pop-name')!.textContent).toBe('双影印·乙');
      expect(
        activeDom.counters.ops.filter((op) => op.includes('nc-relic-popover:hidden') || op.includes('nc-relic-pop-row--upside:hidden')),
      ).toEqual([]);

      // Close popover via Escape, then verify redundant pointer-out / steady frame incurs 0 DOM mutations
      activeDom.dispatchKeyDown('Escape');
      expect(popover.hidden).toBe(true);
      const relicPanel = activeDom.host.findByClass('nc-relic-panel')!;
      activeDom.counters.reset();
      relicPanel.dispatch('mouseout', { relatedTarget: new FakeElement('div') });
      hud.update(makeHudVm({ relics: emptyAndDupRelics }), { isPreview: false });
      expect(
        activeDom.counters.total,
        `Unexpected redundant close/steady mutations: ${activeDom.counters.ops.join(', ')}`,
      ).toBe(0);
    } finally {
      hud.destroy();
    }
  });
});

// =============================================================================
// [W12-3] renderRelicSynergies & syncRelicPopover (Synergy Popover) Hardening
// =============================================================================

describe('[W12-3] renderRelicSynergies & syncRelicPopover bounded scan, prototype/Symbol/clamp/collision hardening & 0 steady-frame writes', () => {
  it('bounds sparse 1e7 synergies, blocks Array.prototype[0] & Object.create(proto), supports Object.create(null), survives Symbol, clamps count to 99, and prevents \\u001e/\\u001f collisions with 0 steady-frame writes', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {});
    try {
      withArrayProto0(
        {
          tag: 'proto_syn',
          label: '原型偷渡共鸣',
          count: 3,
          tier: 2,
          nextThreshold: null,
          pillLabel: '❖ 原型偷渡',
          activeBonusSummary: '不应从 Array.prototype[0] 读出',
          nextBonusSummary: null,
          tooltip: '原型偷渡提示',
        },
        () => {
          const sparseSyns = new Array<RelicSynergyBadgeView>(1e7);

          // Slot 1: Object.create(null) synergy with extreme count 1e25 -> clamped to 99
          const nullProtoSyn = Object.create(null) as Record<string, unknown>;
          nullProtoSyn.tag = 'ember';
          nullProtoSyn.label = '残薪';
          nullProtoSyn.count = 1e25;
          nullProtoSyn.tier = 2;
          nullProtoSyn.nextThreshold = null;
          nullProtoSyn.pillLabel = '';
          nullProtoSyn.activeBonusSummary = '燃血增伤 +14%';
          nullProtoSyn.nextBonusSummary = null;
          nullProtoSyn.tooltip = '';
          sparseSyns[1] = nullProtoSyn as unknown as RelicSynergyBadgeView;

          // Slot 2: Object.create(proto) synergy (inherited tier/tag/label) -> MUST be skipped
          sparseSyns[2] = Object.create({
            tag: 'inherited_syn',
            label: '继承共鸣',
            count: 2,
            tier: 1,
            pillLabel: '✦ 继承共鸣 2件',
            activeBonusSummary: '继承加成',
            tooltip: '继承提示',
          }) as RelicSynergyBadgeView;

          // Slot 3: Symbol-contaminated synergy (all string fields Symbol -> skipped, no throw)
          const sym = Symbol('evil_syn');
          sparseSyns[3] = {
            tag: sym,
            label: sym,
            count: sym,
            tier: 1,
            nextThreshold: 3,
            pillLabel: sym,
            activeBonusSummary: sym,
            nextBonusSummary: sym,
            tooltip: sym,
          } as unknown as RelicSynergyBadgeView;

          // Slot 4: Valid tag with Symbol optional fields + NaN count -> falls back to tier default 2 without throwing
          sparseSyns[4] = {
            tag: 'echo',
            label: '幽鸣',
            count: Number.NaN,
            tier: 1,
            nextThreshold: 3,
            pillLabel: sym,
            activeBonusSummary: sym,
            nextBonusSummary: sym,
            tooltip: sym,
          } as unknown as RelicSynergyBadgeView;

          // Out-of-bound slots >= 32
          sparseSyns[32] = {
            tag: 'oob_32' as unknown as 'ember',
            label: '超限共鸣',
            count: 2,
            tier: 1,
            nextThreshold: 3,
            pillLabel: '✦ 超限共鸣 2件',
            activeBonusSummary: '超限加成',
            nextBonusSummary: null,
            tooltip: '超限提示',
          };
          sparseSyns[9_999_999] = {
            tag: 'oob_tail' as unknown as 'ember',
            label: '末尾共鸣',
            count: 3,
            tier: 2,
            nextThreshold: null,
            pillLabel: '❖ 末尾共鸣 3件',
            activeBonusSummary: '末尾加成',
            nextBonusSummary: null,
            tooltip: '末尾提示',
          };

          const t0 = performance.now();
          expect(() =>
            hud.update(makeHudVm({ relicSynergies: sparseSyns }), { isPreview: false }),
          ).not.toThrow();
          expect(performance.now() - t0).toBeLessThan(200);

          const pills = activeDom!.host.findAllByClass('nc-synergy-pill');
          expect(pills).toHaveLength(2);
          // Slot 1: count 1e25 clamped to 99
          expect(pills[0]!.dataset.synergyTag).toBe('ember');
          expect(pills[0]!.textContent).toBe('❖ 残薪 99件·极鸣');
          expect(pills[0]!.textContent).not.toMatch(/e\+/i);
          // Slot 4: NaN count falls back to 2, Symbol pillLabel/tooltip never leak
          expect(pills[1]!.dataset.synergyTag).toBe('echo');
          expect(pills[1]!.textContent).toBe('✦ 幽鸣 2件');
          expect(pills[1]!.title).not.toContain('Symbol');

          // Click ember pill -> synergy popover displays clamped 99 count
          pills[0]!.click();
          const popover = activeDom!.host.findByClass('nc-relic-popover')!;
          const popName = activeDom!.host.findByClass('nc-relic-pop-name')!;
          const popFoot = activeDom!.host.findByClass('nc-relic-pop-foot')!;
          expect(popover.hidden).toBe(false);
          expect(popName.textContent).toBe('❖ 残薪共鸣（99件）');
          expect(popFoot.textContent).toContain('同类词条：99 件');
          expect(popover.textContent).not.toMatch(/e\+/i);

          // Click echo pill -> Symbol optional fields never leak in popover
          pills[1]!.click();
          expect(popName.textContent).toBe('✦ 幽鸣共鸣（2件）');
          expect(popover.textContent).not.toContain('Symbol');
        },
      );

      // Control char `\u001e` / `\u001f` collision check in renderRelicSynergies & syncRelicPopover
      const synCtrlA: RelicSynergyBadgeView = {
        tag: 'ember',
        label: '残薪',
        count: 2,
        tier: 1,
        nextThreshold: 3,
        pillLabel: '✦ 残薪\u001f甲',
        activeBonusSummary: '加成甲',
        nextBonusSummary: '极鸣甲',
        tooltip: '乙',
      };
      const synCtrlB: RelicSynergyBadgeView = {
        tag: 'ember',
        label: '残薪',
        count: 2,
        tier: 1,
        nextThreshold: 3,
        pillLabel: '✦ 残薪',
        activeBonusSummary: '加成甲',
        nextBonusSummary: '极鸣甲',
        tooltip: '甲\u001f乙',
      };
      const synBonusChanged: RelicSynergyBadgeView = {
        ...synCtrlB,
        activeBonusSummary: '加成乙',
        nextBonusSummary: '极鸣乙',
      };

      hud.update(makeHudVm({ relicSynergies: [synCtrlA] }), { isPreview: false });
      const pill = () => activeDom!.host.findByClass('nc-synergy-pill')!;
      pill().click();
      const popDescs = activeDom.host.findAllByClass('nc-relic-pop-desc');
      expect(pill().textContent).toBe('✦ 残薪 甲');
      expect(pill().title).toBe('乙');
      expect(pill().textContent).not.toMatch(CONTROL_CHAR_RE);

      hud.update(makeHudVm({ relicSynergies: [synCtrlB] }), { isPreview: false });
      expect(pill().textContent).toBe('✦ 残薪');
      expect(pill().title).toBe('甲 乙');
      expect(pill().title).not.toMatch(CONTROL_CHAR_RE);

      // Changing activeBonusSummary / nextBonusSummary at same pillLabel & tooltip MUST update open popover
      const vmBonusChanged = makeHudVm({ relicSynergies: [synBonusChanged] });
      hud.update(vmBonusChanged, { isPreview: false });
      expect(popDescs[0]!.textContent).toBe('加成乙');
      expect(popDescs[1]!.textContent).toContain('极鸣乙');

      // Steady identical frame with synergy popover OPEN -> strictly 0 DOM mutations
      activeDom.counters.reset();
      hud.update(vmBonusChanged, { isPreview: false });
      expect(
        activeDom.counters.total,
        `Unexpected steady-frame mutations (synergy open): ${activeDom.counters.ops.join(', ')}`,
      ).toBe(0);
    } finally {
      hud.destroy();
    }
  });
});

// =============================================================================
// [W12-4] Real createRun + projectRunStateToViewModel Integration + Redline Guard
// =============================================================================

describe('[W12-4] Real createRun -> projectRunStateToViewModel -> mountHud integration & hud.ts static redline guard', () => {
  it('renders real party affixes, relics, downside ledger, and relic synergies cleanly with 0 steady-frame writes', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {});
    try {
      const baseRun = createRun(20261211, {
        starterParty: [
          { speciesId: 'echo_eave' },
          { speciesId: 'corrode_moss' },
          { speciesId: 'ember_candle' },
        ],
        content: CONTENT_PACK,
        maxFloors: 5,
        relicSynergyMode: true,
        rollStarterAffixes: true,
      });

      // Pick >= 2 real relics from CONTENT_PACK sharing a synergy tag so real tier >= 1 synergy activates
      const byTag = new Map<string, typeof CONTENT_PACK.relics[number][]>();
      for (const rel of CONTENT_PACK.relics) {
        for (const tag of rel.synergyTags ?? []) {
          const arr = byTag.get(tag) ?? [];
          arr.push(rel);
          byTag.set(tag, arr);
        }
      }
      const pair = [...byTag.values()].find((list) => list.length >= 2)!;
      expect(pair).toBeDefined();
      const chosenRelics: RelicInstance[] = pair.slice(0, 2).map((def) => ({
        id: def.id,
        charges: 0,
        maxCharges: null,
        active: true,
        triggeredCount: 0,
      }));

      // Ensure starter slot 0 has at least 1 real rolled affix from CONTENT_PACK
      const realAffix = CONTENT_PACK.affixes[0]!;
      const membersWithAffix = baseRun.party.members.map((m, idx) =>
        idx === 0 && m.affixes.length === 0 ? { ...m, affixes: [realAffix.id] } : m,
      );

      const liveRun: RunState = {
        ...baseRun,
        party: {
          ...baseRun.party,
          members: membersWithAffix,
        },
        relics: chosenRelics,
      };

      const vm = projectRunStateToViewModel(liveRun, { content: CONTENT_PACK });
      expect(vm.party[0]!.affixes.length).toBeGreaterThanOrEqual(1);
      expect(vm.relics.length).toBe(2);
      expect((vm.relicSynergies ?? []).some((s) => s.tier >= 1)).toBe(true);

      hud.update(vm, { isPreview: false });

      // 1. Party affix popover on real unit
      const wraps = activeDom.host.findAllByClass('nc-party-slot-wrap');
      const partyPopover = activeDom.host.findByClass('nc-party-affix-popover')!;
      wraps[0]!.dispatch('mouseover');
      expect(partyPopover.hidden).toBe(false);
      assertCleanPlayerCopy(partyPopover.textContent, 'live party affix popover');

      activeDom.counters.reset();
      hud.update(vm, { isPreview: false });
      expect(activeDom.counters.total, activeDom.counters.ops.join(', ')).toBe(0);

      // 2. Single-relic popover on real relic
      const relicBtn = activeDom.host.findByClass('nc-relic-slot')!;
      const relicPopover = activeDom.host.findByClass('nc-relic-popover')!;
      relicBtn.click();
      expect(relicPopover.hidden).toBe(false);
      expect(partyPopover.hidden).toBe(true);
      assertCleanPlayerCopy(relicPopover.textContent, 'live single relic popover');

      activeDom.counters.reset();
      hud.update(vm, { isPreview: false });
      expect(activeDom.counters.total, activeDom.counters.ops.join(', ')).toBe(0);

      // 3. Downside ledger popover on real double-edge relics (if present)
      const downsideBadge = activeDom.host.findByClass('nc-relic-downside-badge')!;
      if (!downsideBadge.hidden) {
        downsideBadge.click();
        expect(relicPopover.hidden).toBe(false);
        assertCleanPlayerCopy(relicPopover.textContent, 'live downside ledger popover');
        activeDom.counters.reset();
        hud.update(vm, { isPreview: false });
        expect(activeDom.counters.total, activeDom.counters.ops.join(', ')).toBe(0);
      }

      // 4. Synergy popover on real active synergy pill
      const synPill = activeDom.host.findByClass('nc-synergy-pill')!;
      synPill.click();
      expect(relicPopover.hidden).toBe(false);
      assertCleanPlayerCopy(relicPopover.textContent, 'live synergy popover');

      activeDom.counters.reset();
      hud.update(vm, { isPreview: false });
      expect(activeDom.counters.total, activeDom.counters.ops.join(', ')).toBe(0);
    } finally {
      hud.destroy();
    }
  });

  it('enforces full static redlines on src/ui/hud.ts (0 forbidden terms, slang, English stat abbrevs in code/copy, ★, JSON.stringify, Math.random, false Option B HP claims)', () => {
    const hudSrc = fs.readFileSync(path.resolve(WORKTREE_ROOT, 'src/ui/hud.ts'), 'utf8');
    const codeNoComments = hudSrc
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '');

    expect(findForbiddenTerm(hudSrc), 'src/ui/hud.ts forbidden term').toBeNull();
    expect(hudSrc, 'src/ui/hud.ts modern slang').not.toMatch(SLANG_RE);
    expect(codeNoComments, 'src/ui/hud.ts English stat abbrev in code/copy').not.toMatch(ENG_STAT_RE);
    for (const phrase of FALSE_HP_PACT_CLAIMS) {
      expect(hudSrc, `src/ui/hud.ts false Option B HP claim "${phrase}"`).not.toContain(phrase);
    }
    expect(hudSrc, 'src/ui/hud.ts JSON.stringify').not.toContain('JSON.stringify');
    expect(hudSrc, 'src/ui/hud.ts Math.random').not.toMatch(/\bMath\.random\b/);
    expect(hudSrc, 'src/ui/hud.ts Western star ★').not.toContain('★');
  });
});
