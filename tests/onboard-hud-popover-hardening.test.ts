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
 *   - Sparse 1e7 `relics` (`MAX_HUD_RELIC_SCAN = 256`) & `synergyTags` (`MAX_HUD_SYNERGY_TAG_SCAN = 16`),
 *     full real `CONTENT_PACK.relics` (>= 108 relics) non-truncation regression,
 *     object-typed `Array.prototype[0]` injection immunity, `Object.create(proto)` isolation,
 *     `Object.create(null)` support, `Symbol` full-field immunity, `category` CSS class whitelist,
 *     `1e25`/`NaN`/`Infinity`/`Symbol` `charges` clamping to `0..999`, empty `upside`/`downside`
 *     fallbacks without `.trim()` crashes, `:` / `|` / `,` / `\u001f` signature collision immunity,
 *     and 0 steady-frame / redundant-close DOM writes.
 * [W12-3] `renderRelicSynergies` & `syncRelicPopover` (synergy popover):
 *   - Sparse 1e7 `synergies` (`MAX_HUD_SYNERGY_SCAN = 32`), object-typed `Array.prototype[0]`
 *     injection immunity, `Object.create(proto)` isolation, `Object.create(null)` support,
 *     `Symbol` immunity, `1e25`/`NaN`/`Infinity`/`-3` `count` clamping to `tierMin..99`,
 *     tier-1 empty `nextBonusSummary` honest fallback, single-write same-frame popover sync,
 *     `\u001e`/`\u001f` signature collision immunity, and 0 steady-frame writes.
 * [W12-4] Real `createRun + projectRunStateToViewModel -> mountHud` integration acceptance
 *   + full static redline guard on `src/ui/hud.ts` (incl. innerHTML/outerHTML/insertAdjacentHTML).
 * [W12-R2] Audit 48d9069a closure:
 *   - [P1-1] `updatePartySlot` & `formatSwitchBadgeTooltip` shared own-property normalization
 *     for `switchForecast`, `eotWarning`, `statuses`, `clanTelemetry`, `isActive` & sig delimiters.
 *   - [P1-4] `renderBinding` top-half `Symbol` immunity & bounded `foes`/`allies`/`codex.entries` scans.
 */

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { createRun, type RelicInstance, type RunState } from '../src/sim/index';
import { hashMinimapCells, mountHud } from '../src/ui/hud';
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
  readonly dispatchResize: () => void;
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

  let nextRafId = 1;
  const rafQueue = new Map<number, (ts: number) => void>();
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
    requestAnimationFrame: (cb: (ts: number) => void): number => {
      const id = nextRafId;
      nextRafId += 1;
      rafQueue.set(id, cb);
      return id;
    },
    cancelAnimationFrame: (id: number): void => {
      rafQueue.delete(id);
    },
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
    dispatchResize() {
      for (const entry of [...winListeners]) {
        if (entry.type === 'resize') entry.fn({ type: 'resize' });
      }
      const pending = [...rafQueue.entries()];
      rafQueue.clear();
      for (const [, cb] of pending) {
        cb(16);
      }
    },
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
          sparseRelics[256] = {
            id: 'r_oob_256',
            name: '超限遗物二五六',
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
          expect(downsideBadge.title).not.toContain('超限遗物二五六');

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

  it('[P1-2] renders the full real CONTENT_PACK.relics catalog (>= 108 relics) without truncation and accounts for every concrete downside', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {});
    try {
      const allDefs = CONTENT_PACK.relics;
      expect(allDefs.length).toBeGreaterThanOrEqual(108);

      const baseRun = createRun(20261211, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
        maxFloors: 5,
        relicSynergyMode: true,
      });
      const fullCatalogRelics: RelicInstance[] = allDefs.map((def) => ({
        id: def.id,
        charges: 0,
        maxCharges: null,
        active: true,
        triggeredCount: 0,
      }));
      const vm = projectRunStateToViewModel(
        { ...baseRun, relics: fullCatalogRelics },
        { content: CONTENT_PACK },
      );
      expect(vm.relics).toHaveLength(allDefs.length);

      hud.update(vm, { isPreview: false });

      const relicCount = activeDom.host.findByClass('nc-relic-count')!;
      expect(relicCount.textContent).toBe(`${allDefs.length} 件`);

      const relicBtns = activeDom.host.findAllByClass('nc-relic-slot');
      expect(relicBtns).toHaveLength(allDefs.length);

      const noDownsideMarkers = new Set([
        '无',
        '无代价',
        '无额外代价',
        '暂无',
        '暂无代价',
        '无负效',
        '无负面效果',
        '无副作用',
        '—',
        '-',
        'none',
        'n/a',
      ]);
      const expectedDownsides = vm.relics.filter((r) => {
        const d = (r.downside ?? '').trim();
        return r.active && (r.charges === null || r.charges > 0) && d.length > 0 && !noDownsideMarkers.has(d.toLowerCase());
      });
      const downsideBadge = activeDom.host.findByClass('nc-relic-downside-badge')!;
      expect(downsideBadge.hidden).toBe(false);
      expect(downsideBadge.textContent).toBe(`▼ 代价 ×${expectedDownsides.length}`);

      // Clicking the very last relic (index >= 107, well past old 64 cap) opens its popover cleanly
      const lastRelic = vm.relics[vm.relics.length - 1]!;
      relicBtns[relicBtns.length - 1]!.click();
      const popover = activeDom.host.findByClass('nc-relic-popover')!;
      const popName = activeDom.host.findByClass('nc-relic-pop-name')!;
      expect(popover.hidden).toBe(false);
      expect(popName.textContent).toBe(lastRelic.name);

      // Steady frame with full catalog rendered -> 0 DOM mutations
      activeDom.counters.reset();
      hud.update(vm, { isPreview: false });
      expect(activeDom.counters.total, activeDom.counters.ops.join(', ')).toBe(0);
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

          // Click echo pill -> Symbol optional fields never leak in popover & tier-1 empty nextBonusSummary gives honest fallback ([P2-2])
          pills[1]!.click();
          const popDescsInner = activeDom!.host.findAllByClass('nc-relic-pop-desc');
          expect(popName.textContent).toBe('✦ 幽鸣共鸣（2件）');
          expect(popDescsInner[1]!.textContent).toBe('再携 1 件同类词条遗物可升格 3 件极鸣');
          expect(popover.textContent).not.toContain('已达满阶极鸣');
          expect(popover.textContent).not.toContain('Symbol');
        },
      );

      // [P2-1] & [P2-2]: count lower bound clamped to tier minimum (2 for tier 1, 3 for tier 2) & tier-1 null nextBonusSummary honest fallback
      const negCountTier2: RelicSynergyBadgeView = {
        tag: 'ember',
        label: '残薪',
        count: -3,
        tier: 2,
        nextThreshold: null,
        pillLabel: '',
        activeBonusSummary: '燃血极鸣 +20%',
        nextBonusSummary: null,
        tooltip: '',
      };
      const zeroCountTier1EmptyNext: RelicSynergyBadgeView = {
        tag: 'echo',
        label: '幽鸣',
        count: 0,
        tier: 1,
        nextThreshold: 3,
        pillLabel: '',
        activeBonusSummary: '回响增伤 +10%',
        nextBonusSummary: null,
        tooltip: '',
      };
      hud.update(
        makeHudVm({ relicSynergies: [negCountTier2, zeroCountTier1EmptyNext] }),
        { isPreview: false },
      );
      const clampedPills = activeDom.host.findAllByClass('nc-synergy-pill');
      expect(clampedPills).toHaveLength(2);
      expect(clampedPills[0]!.textContent).toBe('❖ 残薪 3件·极鸣');
      expect(clampedPills[0]!.textContent).not.toContain('0件');
      expect(clampedPills[1]!.textContent).toBe('✦ 幽鸣 2件');
      expect(clampedPills[1]!.textContent).not.toContain('0件');
      clampedPills[1]!.click();
      const popDescsClamp = activeDom.host.findAllByClass('nc-relic-pop-desc');
      expect(activeDom.host.findByClass('nc-relic-pop-name')!.textContent).toBe('✦ 幽鸣共鸣（2件）');
      expect(popDescsClamp[1]!.textContent).toBe('再携 1 件同类词条遗物可升格 3 件极鸣');
      expect(activeDom.host.findByClass('nc-relic-popover')!.textContent).not.toContain('已达满阶极鸣');
      clampedPills[0]!.click();
      expect(activeDom.host.findByClass('nc-relic-pop-name')!.textContent).toBe('❖ 残薪共鸣（3件）');
      expect(popDescsClamp[1]!.textContent).toBe('已达满阶极鸣，全部共鸣加成常驻生效');
      activeDom.dispatchKeyDown('Escape');
      expect(activeDom.host.findByClass('nc-relic-popover')!.hidden).toBe(true);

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

  it('[P2-3] performs at most 1 relicPopover content write when relics & synergies both change in the same frame, and 0 popover writes when unrelated list changes', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {});
    try {
      const relicA: RelicView = {
        id: 'r_p23_a',
        name: '青灯甲',
        category: 'combat',
        upside: '攻击 +6%',
        downside: '受击 +3%',
        charges: null,
        active: true,
      };
      const relicB: RelicView = {
        id: 'r_p23_b',
        name: '青灯乙',
        category: 'combat',
        upside: '攻击 +8%',
        downside: '受击 +4%',
        charges: null,
        active: true,
      };
      const synA: RelicSynergyBadgeView = {
        tag: 'ember',
        label: '残薪',
        count: 2,
        tier: 1,
        nextThreshold: 3,
        pillLabel: '✦ 残薪 2件',
        activeBonusSummary: '残薪加成甲',
        nextBonusSummary: '残薪极鸣甲',
        tooltip: '残薪提示甲',
      };
      const synB: RelicSynergyBadgeView = {
        ...synA,
        count: 3,
        tier: 2,
        nextThreshold: null,
        pillLabel: '❖ 残薪 3件·极鸣',
        activeBonusSummary: '残薪加成乙',
        nextBonusSummary: null,
        tooltip: '残薪提示乙',
      };

      // Open synergy popover first
      hud.update(makeHudVm({ relics: [relicA], relicSynergies: [synA] }), { isPreview: false });
      activeDom.host.findByClass('nc-synergy-pill')!.click();
      const popover = activeDom.host.findByClass('nc-relic-popover')!;
      const popName = activeDom.host.findByClass('nc-relic-pop-name')!;
      expect(popover.hidden).toBe(false);
      expect(popName.textContent).toBe('✦ 残薪共鸣（2件）');

      // 1. Both relics AND synergies change in the SAME frame while synergy popover is open -> popName written EXACTLY ONCE (not twice!)
      activeDom.counters.reset();
      hud.update(makeHudVm({ relics: [relicA, relicB], relicSynergies: [synB] }), {
        isPreview: false,
      });
      const dualChangePopNameWrites = activeDom.counters.ops.filter(
        (op) => op === 'nc-relic-pop-name:textContent',
      );
      expect(dualChangePopNameWrites).toHaveLength(1);
      expect(popName.textContent).toBe('❖ 残薪共鸣（3件）');

      // 2. ONLY relics change while synergy popover is open -> 0 redundant popover rewrites!
      activeDom.counters.reset();
      hud.update(makeHudVm({ relics: [relicA], relicSynergies: [synB] }), { isPreview: false });
      const relicOnlyPopNameWrites = activeDom.counters.ops.filter(
        (op) => op === 'nc-relic-pop-name:textContent',
      );
      expect(relicOnlyPopNameWrites).toHaveLength(0);
      expect(popover.hidden).toBe(false);
      expect(popName.textContent).toBe('❖ 残薪共鸣（3件）');

      // 3. Switch to single-relic popover, then ONLY synergies change -> 0 redundant popover rewrites!
      activeDom.host.findByClass('nc-relic-slot')!.click();
      expect(popName.textContent).toBe('青灯甲');
      activeDom.counters.reset();
      hud.update(makeHudVm({ relics: [relicA], relicSynergies: [synA] }), { isPreview: false });
      const synOnlyPopNameWrites = activeDom.counters.ops.filter(
        (op) => op === 'nc-relic-pop-name:textContent',
      );
      expect(synOnlyPopNameWrites).toHaveLength(0);
      expect(popName.textContent).toBe('青灯甲');

      // 4. Both relics AND synergies change while single-relic popover is open -> popName written EXACTLY ONCE!
      const relicAUpdated: RelicView = { ...relicA, name: '青灯甲·改' };
      activeDom.counters.reset();
      hud.update(makeHudVm({ relics: [relicAUpdated], relicSynergies: [synB] }), {
        isPreview: false,
      });
      const dualRelicOpenWrites = activeDom.counters.ops.filter(
        (op) => op === 'nc-relic-pop-name:textContent',
      );
      expect(dualRelicOpenWrites).toHaveLength(1);
      expect(popName.textContent).toBe('青灯甲·改');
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

      // [P1-3] Explicitly pick >= 2 real relics from CONTENT_PACK sharing a synergy tag WITH concrete downsides
      const noDownsideMarkers = new Set([
        '无',
        '无代价',
        '无额外代价',
        '暂无',
        '暂无代价',
        '无负效',
        '无负面效果',
        '无副作用',
        '—',
        '-',
        'none',
        'n/a',
      ]);
      const hasConcreteSummary = (def: typeof CONTENT_PACK.relics[number]): boolean => {
        const s = typeof def.downsideSummary === 'string' ? def.downsideSummary.trim() : '';
        return s.length > 0 && !noDownsideMarkers.has(s.toLowerCase());
      };
      const byTag = new Map<string, typeof CONTENT_PACK.relics[number][]>();
      for (const rel of CONTENT_PACK.relics) {
        if (!hasConcreteSummary(rel)) continue;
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

      // 3. Downside ledger popover on real double-edge relics (unconditional strong assertions — [P1-3])
      const downsideBadge = activeDom.host.findByClass('nc-relic-downside-badge')!;
      expect(downsideBadge.hidden).toBe(false);
      downsideBadge.click();
      expect(relicPopover.hidden).toBe(false);
      assertCleanPlayerCopy(relicPopover.textContent, 'live downside ledger popover');
      activeDom.counters.reset();
      hud.update(vm, { isPreview: false });
      expect(activeDom.counters.total, activeDom.counters.ops.join(', ')).toBe(0);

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
    expect(hudSrc, 'src/ui/hud.ts innerHTML').not.toMatch(/\binnerHTML\b/);
    expect(hudSrc, 'src/ui/hud.ts outerHTML').not.toMatch(/\bouterHTML\b/);
    expect(hudSrc, 'src/ui/hud.ts insertAdjacentHTML').not.toMatch(/\binsertAdjacentHTML\b/);
  });
});

// =============================================================================
// [W12-R2 P1-1] updatePartySlot & formatSwitchBadgeTooltip Full Normalization Closure
// =============================================================================

describe('[W12-R2 P1-1] updatePartySlot & formatSwitchBadgeTooltip shared own-property normalization, Symbol/CSS/undefined/collision closure', () => {
  it('survives Symbol injection across switchForecast, eotWarning, statuses & clanTelemetry without crashing', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {});
    try {
      const sym = Symbol('evil_party_slot');

      // 1. switchForecast.badgeTone = Symbol
      const benchSwitchSym = makeUnit({
        instanceId: 'u_sw_sym',
        name: '换阵兽',
        isActive: false,
        switchForecast: {
          matchup: 'neutral',
          counteredByEnemyElement: null,
          countersEnemyElement: null,
          estimatedIncomingDamage: 10,
          estimatedNetDamage: 10,
          highRisk: false,
          lethalRisk: false,
          isForcedSwitch: false,
          badgeLabel: '换入',
          badgeTone: sym as unknown as NonNullable<UnitView['switchForecast']>['badgeTone'],
          tooltip: sym as unknown as string,
        },
      });

      // 2. eotWarning.totalDamage = Symbol
      const eotSym = makeUnit({
        instanceId: 'u_eot_sym',
        name: '侵蚀兽',
        isActive: true,
        eotWarning: {
          corrodeDamage: sym as unknown as number,
          echoDamage: sym as unknown as number,
          totalDamage: sym as unknown as number,
          netHpDamage: sym as unknown as number,
          lethalRisk: false,
          badgeLabel: '末-9',
          tooltip: sym as unknown as string,
        },
      });

      // 3 & 4. statuses (Symbol id/tone) + clanTelemetry (Symbol shred/eot/slow/ember)
      const statusAndTelSym = makeUnit({
        instanceId: 'u_st_tel_sym',
        name: '状态兽',
        clan: 'ember',
        isActive: false,
        statuses: [
          {
            id: sym as unknown as string,
            shortLabel: '蚀',
            stacks: 2,
            duration: 1,
            tone: sym as unknown as NonNullable<UnitView['statuses']>[number]['tone'],
          },
          {
            id: 'seal',
            shortLabel: '印',
            stacks: 3,
            duration: 2,
            tone: 'seal',
          },
          {
            id: 'corrode',
            shortLabel: '腐',
            stacks: 1,
            duration: 1,
            tone: 'corrode',
          },
        ],
        clanTelemetry: {
          corrodeStacks: 1,
          corrodeDefShred: sym as unknown as number,
          corrodeEotDamage: sym as unknown as number,
          sealStacks: 3,
          sealSlow: sym as unknown as number,
          echoStacks: 0,
          pendingEcho: 0,
          emberStacks: 1,
          emberBonusPct: sym as unknown as number,
        },
      });

      expect(() =>
        hud.update(makeHudVm({ party: [eotSym, benchSwitchSym, statusAndTelSym] }), {
          isPreview: false,
        }),
      ).not.toThrow();

      const wraps = activeDom.host.findAllByClass('nc-party-slot-wrap');
      // Slot 0: eotWarning.totalDamage = Symbol -> safely coerced to 0, eot badge hidden
      const eotBadge0 = wraps[0]!.findByClass('nc-eot-badge')!;
      expect(eotBadge0.hidden).toBe(true);

      // Slot 1: switchForecast.badgeTone = Symbol -> falls back safely to 'risk', no Symbol/undefined leak
      const swBadge1 = wraps[1]!.findByClass('nc-switch-badge')!;
      expect(swBadge1.hidden).toBe(false);
      expect(swBadge1.className).toBe('nc-switch-badge nc-switch-badge--risk nc-num');
      expect(swBadge1.title).not.toContain('undefined');
      expect(swBadge1.title).not.toContain('Symbol');
      expect(swBadge1.getAttribute('aria-label')).not.toContain('undefined');
      expect(swBadge1.getAttribute('aria-label')).not.toContain('Symbol');

      // Slot 2: statuses & clanTelemetry survived Symbol with safe tone fallback 'debuff'
      const statusWrap2 = wraps[2]!.findByClass('nc-status-pills')!;
      expect(statusWrap2.hidden).toBe(false);
      expect(statusWrap2.children[0]!.className).toBe('nc-status-badge nc-status-badge--debuff nc-num');
      expect(statusWrap2.textContent).not.toContain('Symbol');
    } finally {
      hud.destroy();
    }
  });

  it('blocks switchForecast & status CSS class injection, eliminates undefined switch tooltips, clamps 1e25 EOT/status/telemetry, isolates prototypes & prevents delimiter collisions', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {});
    try {
      const injectedBench = makeUnit({
        instanceId: 'u_inj',
        name: '防注兽',
        clan: 'ember',
        isActive: false,
        switchForecast: {
          matchup: 'neutral',
          counteredByEnemyElement: null,
          countersEnemyElement: null,
          estimatedIncomingDamage: 15,
          estimatedNetDamage: 15,
          highRisk: false,
          lethalRisk: false,
          isForcedSwitch: false,
          badgeLabel: '换入\u001f测',
          badgeTone: 'advantage evil-sw-cls injected' as unknown as NonNullable<
            UnitView['switchForecast']
          >['badgeTone'],
          tooltip: '',
        },
        eotWarning: {
          corrodeDamage: 1e25,
          echoDamage: 0,
          totalDamage: 1e25,
          netHpDamage: 1e25,
          lethalRisk: true,
          badgeLabel: '末-999',
          tooltip: '',
        },
        statuses: [
          {
            id: 'corrode',
            shortLabel: '蚀\u001f印',
            stacks: 1e25,
            duration: 1e25,
            tone: 'corrode evil-st-cls injected' as unknown as NonNullable<
              UnitView['statuses']
            >[number]['tone'],
          },
        ],
        clanTelemetry: {
          corrodeStacks: 5,
          corrodeDefShred: 1e25,
          corrodeEotDamage: 1e25,
          sealStacks: 0,
          sealSlow: 1e25,
          echoStacks: 0,
          pendingEcho: 0,
          emberStacks: 3,
          emberBonusPct: 1e25,
        },
      });

      hud.update(makeHudVm({ party: [injectedBench] }), { isPreview: false });

      const wrap0 = activeDom.host.findAllByClass('nc-party-slot-wrap')[0]!;
      const swBadge = wrap0.findByClass('nc-switch-badge')!;
      expect(swBadge.hidden).toBe(false);
      expect(swBadge.className).toBe('nc-switch-badge nc-switch-badge--risk nc-num');
      expect(swBadge.className).not.toContain('evil-sw-cls');
      expect(swBadge.textContent).toBe('换入 测');
      expect(swBadge.title.length).toBeGreaterThan(0);
      expect(swBadge.title).not.toContain('undefined');
      expect(swBadge.getAttribute('aria-label')).toBe(swBadge.title);
      expect(swBadge.title).not.toMatch(CONTROL_CHAR_RE);

      const eotBadge = wrap0.findByClass('nc-eot-badge')!;
      expect(eotBadge.hidden).toBe(false);
      expect(eotBadge.title).not.toMatch(/e\+/i);
      expect(eotBadge.title).toContain('999999');

      const statusWrap = wrap0.findByClass('nc-status-pills')!;
      expect(statusWrap.hidden).toBe(false);
      const firstChip = statusWrap.children[0]!;
      expect(firstChip.className).toBe('nc-status-badge nc-status-badge--debuff nc-num');
      expect(firstChip.className).not.toContain('evil-st-cls');
      expect(firstChip.textContent).toBe('蚀 印999');
      expect(firstChip.textContent).not.toMatch(/e\+/i);
      expect(firstChip.title).not.toMatch(/e\+/i);
      expect(firstChip.title).toContain('999');

      // Prototype-only sub-objects + sparse 1e7 statuses + Array.prototype[0] injection MUST NOT leak
      withArrayProto0(
        {
          id: 'corrode',
          shortLabel: '原型蚀',
          stacks: 5,
          duration: 3,
          tone: 'corrode',
        },
        () => {
          const sparseStatuses = new Array<NonNullable<UnitView['statuses']>[number]>(1e7);
          sparseStatuses[16] = {
            id: 'seal',
            shortLabel: '超限印',
            stacks: 4,
            duration: 2,
            tone: 'seal',
          };
          const protoUnit = Object.create({ isActive: true }) as Record<string, unknown>;
          protoUnit.instanceId = 'u_proto_sub';
          protoUnit.speciesId = 'echo_eave';
          protoUnit.name = '隔原兽';
          protoUnit.side = 'ally';
          protoUnit.clan = 'ember';
          protoUnit.element = 'fire';
          protoUnit.row = 'front';
          protoUnit.isBoss = false;
          protoUnit.hp = 50;
          protoUnit.maxHp = 60;
          protoUnit.shield = 0;
          protoUnit.weakness = 0;
          protoUnit.hostility = 0;
          protoUnit.charge = 1;
          protoUnit.maxCharge = 3;
          protoUnit.affixes = [];
          protoUnit.switchForecast = Object.create({
            matchup: 'advantage',
            badgeTone: 'advantage',
            badgeLabel: '原型克',
            tooltip: '原型换阵提示',
            highRisk: false,
            lethalRisk: false,
          });
          protoUnit.eotWarning = Object.create({
            totalDamage: 12,
            netHpDamage: 12,
            lethalRisk: true,
            badgeLabel: '原型末-12',
            tooltip: '原型侵蚀提示',
          });
          protoUnit.statuses = sparseStatuses;
          protoUnit.clanTelemetry = Object.create({
            corrodeDefShred: 8,
            corrodeEotDamage: 12,
            sealSlow: 4,
            emberBonusPct: 40,
          });

          const t0 = performance.now();
          hud.update(makeHudVm({ party: [protoUnit as unknown as UnitView] }), {
            isPreview: false,
          });
          expect(performance.now() - t0).toBeLessThan(200);

          expect(swBadge.hidden).toBe(true);
          expect(eotBadge.hidden).toBe(true);
          expect(statusWrap.hidden).toBe(true);
          expect(wrap0.textContent).not.toContain('原型');
          expect(wrap0.textContent).not.toContain('超限印');
          expect(wrap0.findByClass('nc-party-slot')!.classList.contains('nc-party-slot--active')).toBe(
            false,
          );
        },
      );

      // Delimiter collision immunity for switchForecast (`|`), eotWarning (`|`), statuses (`:` / `|`)
      const colUnitA = makeUnit({
        instanceId: 'u_delim',
        isActive: false,
        switchForecast: {
          matchup: 'advantage',
          counteredByEnemyElement: null,
          countersEnemyElement: null,
          estimatedIncomingDamage: 5,
          estimatedNetDamage: 5,
          highRisk: false,
          lethalRisk: false,
          isForcedSwitch: false,
          badgeLabel: '甲|乙',
          badgeTone: 'advantage',
          tooltip: '丙',
        },
        eotWarning: {
          corrodeDamage: 5,
          echoDamage: 0,
          totalDamage: 5,
          netHpDamage: 5,
          lethalRisk: false,
          badgeLabel: '末|甲',
          tooltip: '乙',
        },
        statuses: [
          { id: 'a:b', shortLabel: '丙', stacks: 2, duration: 1, tone: 'debuff' },
        ],
      });
      const colUnitB = makeUnit({
        instanceId: 'u_delim',
        isActive: false,
        switchForecast: {
          ...colUnitA.switchForecast!,
          badgeLabel: '甲',
          tooltip: '乙|丙',
        },
        eotWarning: {
          ...colUnitA.eotWarning!,
          badgeLabel: '末',
          tooltip: '甲|乙',
        },
        statuses: [
          { id: 'a', shortLabel: 'b:丙', stacks: 2, duration: 1, tone: 'debuff' },
        ],
      });

      hud.update(makeHudVm({ party: [colUnitA] }), { isPreview: false });
      expect(swBadge.textContent).toBe('甲|乙');
      expect(swBadge.title).toBe('丙');
      expect(eotBadge.textContent).toBe('末|甲');
      expect(eotBadge.title).toBe('乙');
      expect(statusWrap.children[0]!.textContent).toBe('丙2');

      const vmColB = makeHudVm({ party: [colUnitB] });
      hud.update(vmColB, { isPreview: false });
      expect(swBadge.textContent).toBe('甲');
      expect(swBadge.title).toBe('乙|丙');
      expect(eotBadge.textContent).toBe('末');
      expect(eotBadge.title).toBe('甲|乙');
      expect(statusWrap.children[0]!.textContent).toBe('b:丙2');

      // Steady identical frame -> strictly 0 DOM writes
      activeDom.counters.reset();
      hud.update(vmColB, { isPreview: false });
      expect(activeDom.counters.total, activeDom.counters.ops.join(', ')).toBe(0);
    } finally {
      hud.destroy();
    }
  });

  it('[48d9069a R2 P2-1] aligns updatePartySlot with computePartySlotSignature !isFainted gate so fainted units hide status/ember pills without freezing stale DOM', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {});
    try {
      const wrap0 = activeDom.host.findAllByClass('nc-party-slot-wrap')[0]!;
      const statusWrap = wrap0.findByClass('nc-status-pills')!;

      // Frame 1: fainted unit (hp=0) carrying statuses & emberBonusPct -> pills MUST be hidden immediately
      hud.update(
        makeHudVm({
          party: [
            makeUnit({
              instanceId: 'u_fainted_sync',
              clan: 'ember',
              hp: 0,
              maxHp: 60,
              statuses: [
                {
                  id: 'corrode',
                  shortLabel: '蚀',
                  stacks: 2,
                  duration: 1,
                  tone: 'corrode',
                },
              ],
              clanTelemetry: {
                corrodeStacks: 2,
                corrodeDefShred: 4,
                corrodeEotDamage: 6,
                sealStacks: 0,
                sealSlow: 0,
                echoStacks: 0,
                pendingEcho: 0,
                emberStacks: 2,
                emberBonusPct: 40,
              },
            }),
          ],
        }),
        { isPreview: false },
      );
      expect(statusWrap.hidden).toBe(true);
      expect(statusWrap.textContent).toBe('');

      // Frame 2: fainted unit clears statuses & emberBonusPct -> stays cleanly hidden with 0 stale DOM & 0 redundant writes
      activeDom.counters.reset();
      hud.update(
        makeHudVm({
          party: [
            makeUnit({
              instanceId: 'u_fainted_sync',
              clan: 'ember',
              hp: 0,
              maxHp: 60,
              statuses: [],
              clanTelemetry: {
                corrodeStacks: 0,
                corrodeDefShred: 0,
                corrodeEotDamage: 0,
                sealStacks: 0,
                sealSlow: 0,
                echoStacks: 0,
                pendingEcho: 0,
                emberStacks: 0,
                emberBonusPct: 0,
              },
            }),
          ],
        }),
        { isPreview: false },
      );
      expect(statusWrap.hidden).toBe(true);
      expect(statusWrap.textContent).toBe('');
      expect(activeDom.counters.total, activeDom.counters.ops.join(', ')).toBe(0);

      // Frame 3: revived unit (hp > 0) with statuses -> pills render immediately again
      hud.update(
        makeHudVm({
          party: [
            makeUnit({
              instanceId: 'u_fainted_sync',
              clan: 'ember',
              hp: 30,
              maxHp: 60,
              statuses: [
                {
                  id: 'corrode',
                  shortLabel: '蚀',
                  stacks: 2,
                  duration: 1,
                  tone: 'corrode',
                },
              ],
            }),
          ],
        }),
        { isPreview: false },
      );
      expect(statusWrap.hidden).toBe(false);
      expect(statusWrap.textContent).toContain('蚀2');
    } finally {
      hud.destroy();
    }
  });
});

// =============================================================================
// [W12-R2 P1-4] renderBinding Top-Half Symbol Immunity & Bounded Scans
// =============================================================================

describe('[W12-R2 P1-4] renderBinding top-half Symbol crash immunity & bounded foes/allies/codex scans', () => {
  it('survives Symbol injection across battle & binding fields and non-record binding without crashing', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onAttemptPact: () => {},
      onCycleTarget: () => {},
    });
    try {
      const sym = Symbol('evil_binding');
      const baseVm = makeHudVm();
      const baseBattle = baseVm.battle!;

      // 1. Non-record binding (Symbol) must hide bindingBar cleanly without throwing
      expect(() =>
        hud.update(
          makeHudVm({
            battle: {
              ...baseBattle,
              binding: sym as unknown as NonNullable<UiViewModel['battle']>['binding'],
            },
          }),
          { isPreview: false },
        ),
      ).not.toThrow();
      expect(activeDom.host.findByClass('nc-binding-bar')!.hidden).toBe(true);

      // 2. Symbol-contaminated binding + battle + foe.hp + ally.hp
      const symBattle = {
        ...baseBattle,
        turn: sym,
        livingFoeCount: sym,
        enemyEnrageStacks: sym,
        selectedTargetName: sym,
        selectedTargetRow: sym,
        fleeHostilityDelta: sym,
        foes: [
          {
            ...baseBattle.foes[0]!,
            instanceId: sym,
            speciesId: sym,
            name: sym,
            hp: sym,
            row: sym,
          },
        ],
        allies: [
          {
            ...baseBattle.allies[0]!,
            isActive: true,
            hp: sym,
            element: sym,
          },
        ],
        binding: {
          targetInstanceId: sym,
          targetSpeciesId: sym,
          targetName: sym,
          targetElement: sym,
          targetRow: sym,
          targetShield: sym,
          targetHp: sym,
          targetMaxHp: sym,
          chancePct: sym,
          attemptsRemaining: sym,
          maxAttempts: sym,
          enrageStacks: sym,
          effectiveHostility: sym,
          bondConditionLabel: sym,
          bondConditionProgress: sym,
          conditionMet: true,
          pactSetupHint: sym,
          breakdown: {
            basePct: sym,
            weaknessBonusPct: sym,
            sameClanCount: sym,
            sameClanBonusPct: sym,
            hostilityPenaltyPct: sym,
          },
        },
      } as unknown as UiViewModel['battle'];

      expect(() =>
        hud.update(makeHudVm({ battle: symBattle }), { isPreview: false }),
      ).not.toThrow();

      const bindingBar = activeDom.host.findByClass('nc-binding-bar')!;
      expect(bindingBar.hidden).toBe(false);
      expect(bindingBar.textContent).not.toContain('Symbol');
      expect(bindingBar.textContent).not.toContain('NaN');
      expect(bindingBar.textContent).not.toContain('undefined');
      expect(bindingBar.textContent).not.toMatch(CONTROL_CHAR_RE);
    } finally {
      hud.destroy();
    }
  });

  it('bounds sparse 1e7 foes, allies & codex.entries and blocks Array.prototype[0] injection', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onAttemptPact: () => {},
      onCycleTarget: () => {},
    });
    try {
      const baseVm = makeHudVm();
      const baseBattle = baseVm.battle!;

      withArrayProto0(
        {
          instanceId: 'proto_foe_0',
          speciesId: 'echo_eave',
          name: '原型偷渡敌兽',
          row: 'front',
          isActive: true,
          hp: 99,
          maxHp: 99,
          element: 'fire',
          boundCount: 7,
        },
        () => {
          const sparseFoes = new Array<UnitView>(1e7);
          sparseFoes[1] = makeUnit({
            instanceId: 'foe_real_1',
            speciesId: 'corrode_moss',
            name: '腐苔兽',
            side: 'foe',
            row: 'back',
            hp: 40,
            maxHp: 50,
          });
          sparseFoes[16] = makeUnit({
            instanceId: 'foe_oob_16',
            speciesId: 'ember_candle',
            name: '超限敌兽',
            side: 'foe',
            row: 'front',
            hp: 50,
            maxHp: 50,
          });
          sparseFoes[9_999_999] = makeUnit({
            instanceId: 'foe_oob_tail',
            speciesId: 'ember_candle',
            name: '末尾敌兽',
            side: 'foe',
            row: 'front',
            hp: 50,
            maxHp: 50,
          });

          const sparseAllies = new Array<UnitView>(1e7);
          sparseAllies[1] = makeUnit({
            instanceId: 'ally_real_1',
            speciesId: 'echo_eave',
            name: '檐鸣兽',
            side: 'ally',
            isActive: true,
            hp: 50,
            maxHp: 60,
          });
          sparseAllies[16] = makeUnit({
            instanceId: 'ally_oob_16',
            name: '超限队友',
            side: 'ally',
            isActive: false,
            hp: 50,
            maxHp: 60,
          });

          const sparseCodexEntries = new Array<NonNullable<UiViewModel['codex']>['entries'][number]>(
            1e7,
          );
          sparseCodexEntries[2] = {
            speciesId: 'corrode_moss',
            name: '腐苔兽',
            clan: 'corrode',
            element: 'water',
            rarity: 'common',
            discovered: true,
            boundCount: 3,
            lore: '',
            bondConditionLabel: '',
          } as unknown as NonNullable<UiViewModel['codex']>['entries'][number];
          sparseCodexEntries[256] = {
            speciesId: 'oob_species',
            name: '超限种',
            clan: 'corrode',
            element: 'water',
            rarity: 'common',
            discovered: true,
            boundCount: 9,
            lore: '',
            bondConditionLabel: '',
          } as unknown as NonNullable<UiViewModel['codex']>['entries'][number];

          const vm = makeHudVm({
            battle: {
              ...baseBattle,
              livingFoeCount: undefined,
              selectedTargetName: undefined,
              selectedTargetRow: undefined,
              foes: sparseFoes,
              allies: sparseAllies,
              binding: {
                ...baseBattle.binding!,
                targetInstanceId: 'foe_real_1',
                targetSpeciesId: '',
                targetName: '腐苔兽',
                targetRow: 'back',
                chancePct: 68,
                conditionMet: true,
                attemptsRemaining: 2,
                maxAttempts: 2,
              },
            },
            codex: {
              ...(baseVm.codex ?? {
                totalSpecies: 1,
                discoveredCount: 1,
                boundCount: 1,
                entries: [],
              }),
              entries: sparseCodexEntries,
            },
          });

          const t0 = performance.now();
          expect(() => hud.update(vm, { isPreview: false })).not.toThrow();
          expect(performance.now() - t0).toBeLessThan(200);

          const codexPill = activeDom!.host.findByClass('nc-binding-codex-pill')!;
          expect(codexPill.hidden).toBe(false);
          expect(codexPill.textContent).toBe('✓ 已入谱');
          expect(codexPill.title).toContain('已结契 3 次');
          // Front foe at index 0 (Array.prototype[0]) and index 16 (OOB) MUST NOT block frontCleared!
          const targetMeta = activeDom!.host.findByClass('nc-binding-target-meta')!;
          expect(targetMeta.textContent).toContain('后100%');
          expect(activeDom!.host.findByClass('nc-binding-bar')!.textContent).not.toContain(
            '原型偷渡敌兽',
          );

          // Steady frame -> 0 DOM mutations
          activeDom!.counters.reset();
          hud.update(vm, { isPreview: false });
          expect(activeDom!.counters.total, activeDom!.counters.ops.join(', ')).toBe(0);
        },
      );
    } finally {
      hud.destroy();
    }
  });
});

// =============================================================================
// [9f2edc4f P2-1 / P2-2 / P2-3] renderBinding null-fallbacks, DEFAULT_SKILL_FALLBACKS OOB & onSelectRelic rawId
// =============================================================================

describe('[9f2edc4f P2-1 / P2-2 / P2-3] enrage/flee null fallback, DEFAULT_SKILL_FALLBACKS/slot OOB guard & onSelectRelic rawId contract', () => {
  it('[9f2edc4f P2-1] falls back to binding.enrageStacks when battle.enemyEnrageStacks is null/NaN/Symbol and defaults fleeHostilityDelta to +10 on null/NaN/Symbol while preserving 0', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onAttemptPact: () => {},
      onFlee: () => {},
    });
    try {
      const baseVm = makeHudVm();
      const baseBattle = baseVm.battle!;
      const sym = Symbol('bad_enrage_flee');

      for (const badVal of [null, Number.NaN, Number.POSITIVE_INFINITY, sym]) {
        hud.update(
          makeHudVm({
            battle: {
              ...baseBattle,
              enemyEnrageStacks: badVal as unknown as number,
              fleeHostilityDelta: badVal as unknown as number,
              canFlee: true,
              isBoss: false,
              isEliteTrial: false,
              foes: [baseBattle.foes[0]!],
              binding: {
                ...baseBattle.binding!,
                enrageStacks: 2,
              },
            },
          }),
          { isPreview: false, battleHudAlpha: 1 },
        );

        const enragePill = activeDom.host.findByClass('nc-enrage-pill')!;
        expect(enragePill.hidden).toBe(false);
        expect(enragePill.textContent).toBe('▲ 激怒×2');

        const fleeBtn = activeDom.host.findByClass('nc-battle-action-btn--flee')!;
        expect(fleeBtn.textContent).toBe('[F] 撤退 (+10敌意)');
        expect(fleeBtn.title).toContain('本层敌意 +10');
      }

      // Explicit valid 0 for fleeHostilityDelta must still render (+0敌意)
      hud.update(
        makeHudVm({
          battle: {
            ...baseBattle,
            enemyEnrageStacks: 0,
            fleeHostilityDelta: 0,
            canFlee: true,
            isBoss: false,
            isEliteTrial: false,
            foes: [baseBattle.foes[0]!],
            binding: {
              ...baseBattle.binding!,
              enrageStacks: 3,
            },
          },
        }),
        { isPreview: false, battleHudAlpha: 1 },
      );
      const enragePillZero = activeDom.host.findByClass('nc-enrage-pill')!;
      expect(enragePillZero.hidden).toBe(true);
      const fleeBtnZero = activeDom.host.findByClass('nc-battle-action-btn--flee')!;
      expect(fleeBtnZero.textContent).toBe('[F] 撤退 (+0敌意)');
    } finally {
      hud.destroy();
    }
  });

  it('[9f2edc4f P2-2] blocks Array.prototype[2] OOB crash on DEFAULT_SKILL_FALLBACKS and rejects out-of-range data-skill-slot values', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onAttemptPact: () => {},
    });
    const arrayProto = Array.prototype as unknown as Record<number, unknown>;
    const origProto2 = Object.getOwnPropertyDescriptor(arrayProto, 2);
    const origProto3 = Object.getOwnPropertyDescriptor(arrayProto, 3);
    try {
      Object.defineProperty(arrayProto, 2, {
        value: { key: Symbol('evil_key'), name: '污染技' },
        configurable: true,
        writable: true,
        enumerable: false,
      });
      Object.defineProperty(arrayProto, 3, {
        value: Symbol('evil_key_3'),
        configurable: true,
        writable: true,
        enumerable: false,
      });

      const baseVm = makeHudVm();
      const baseBattle = baseVm.battle!;
      expect(() =>
        hud.update(
          makeHudVm({
            battle: {
              ...baseBattle,
              activeSkills: undefined,
            },
          }),
          { isPreview: false, battleHudAlpha: 1 },
        ),
      ).not.toThrow();

      const skillSlots = activeDom.host.findAllByClass('nc-skill-slot');
      expect(skillSlots[2]!.hidden).toBe(true);
      expect(skillSlots[2]!.textContent).not.toContain('污染技');

      // Out-of-bounds data-skill-slot (>= 3) with extra activeSkills must NOT inspect or throw on Array.prototype[3]
      hud.update(
        makeHudVm({
          battle: {
            ...baseBattle,
            activeSkills: [
              { id: 's0', name: '技一', keyHint: 'J', skillIndex: 0, castable: true },
              { id: 's1', name: '技二', keyHint: 'K', skillIndex: 1, castable: true },
              { id: 's2', name: '技三', keyHint: 'L', skillIndex: 2, castable: true },
              { id: 's3', name: '超槽技', keyHint: '', skillIndex: 3, castable: true },
            ],
          },
        }),
        { isPreview: false, battleHudAlpha: 1 },
      );
      const battleActions = activeDom.host.findByClass('nc-battle-actions')!;
      const skillPopover = activeDom.host.findByClass('nc-skill-popover')!;
      // Positive control: real 'mouseover' on valid slot 0 opens popover cleanly
      const validSlotBtn0 = skillSlots[0]!.children[0]!;
      expect(() =>
        battleActions.dispatch('mouseover', { target: validSlotBtn0 }),
      ).not.toThrow();
      expect(skillPopover.hidden).toBe(false);
      battleActions.dispatch('mouseout', { target: validSlotBtn0 });
      expect(skillPopover.hidden).toBe(true);

      // Out-of-bounds data-skill-slot (>= 3) with real 'mouseover' & 'focusin' MUST NOT open popover or throw on Array.prototype[3]
      const oobEl = new FakeElement('button');
      oobEl.dataset.skillSlot = '3';
      battleActions.appendChild(oobEl);
      expect(() =>
        battleActions.dispatch('mouseover', { target: oobEl }),
      ).not.toThrow();
      expect(() =>
        battleActions.dispatch('focusin', { target: oobEl }),
      ).not.toThrow();
      expect(skillPopover.hidden).toBe(true);
    } finally {
      if (origProto2 === undefined) {
        delete arrayProto[2];
      } else {
        Object.defineProperty(arrayProto, 2, origProto2);
      }
      if (origProto3 === undefined) {
        delete arrayProto[3];
      } else {
        Object.defineProperty(arrayProto, 3, origProto3);
      }
      hud.destroy();
    }
  });

  it('[9f2edc4f P2-3] preserves raw RelicView.id in handlers.onSelectRelic for duplicate relics and suppresses callback for synthetic blank-id keys', () => {
    activeDom = installFakeDom();
    const selectedIds: string[] = [];
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onSelectRelic: (id) => selectedIds.push(id),
    });
    try {
      hud.update(
        makeHudVm({
          relics: [
            {
              id: 'ember_fang',
              name: '残薪獠牙·甲',
              category: 'combat',
              upside: '增伤 +10%',
              downside: '受击 +5%',
              charges: null,
              active: true,
            },
            {
              id: 'ember_fang',
              name: '残薪獠牙·乙',
              category: 'combat',
              upside: '增伤 +12%',
              downside: '受击 +6%',
              charges: null,
              active: true,
            },
            {
              id: '',
              name: '无名残器',
              category: 'dungeon',
              upside: '微光照明',
              downside: '',
              charges: null,
              active: true,
            },
          ],
        }),
        { isPreview: false },
      );

      const relicList = activeDom.host.findByClass('nc-relic-list')!;
      const buttons = activeDom.host.findAllByClass('nc-relic-slot');
      expect(buttons.length).toBe(3);

      // Click duplicate relic #2: internal popover renders 残薪獠牙·乙, external callback receives raw 'ember_fang' (NOT 'ember_fang#1')
      relicList.dispatch('click', { target: buttons[1]! });
      expect(activeDom.host.findByClass('nc-relic-pop-name')!.textContent).toBe('残薪獠牙·乙');
      expect(selectedIds).toEqual(['ember_fang']);

      // Click blank-id relic #3: internal popover opens cleanly, external callback is NOT invoked with synthetic 'relic_2'
      relicList.dispatch('click', { target: buttons[2]! });
      expect(activeDom.host.findByClass('nc-relic-pop-name')!.textContent).toBe('无名残器');
      expect(selectedIds).toEqual(['ember_fang']);

      // [9f2edc4f R2 P2-1] DPR change -> resize -> applyMinimapResize re-renders relics WITHOUT clobbering rawId!
      const winObj = globalThis.window as unknown as {
        devicePixelRatio?: number;
      };
      const prevDpr = winObj.devicePixelRatio;
      try {
        winObj.devicePixelRatio = 2;
        activeDom.dispatchResize();
        const buttonsAfterDpr = activeDom.host.findAllByClass('nc-relic-slot');
        expect(buttonsAfterDpr.length).toBe(3);
        relicList.dispatch('click', { target: buttonsAfterDpr[1]! });
        expect(activeDom.host.findByClass('nc-relic-pop-name')!.textContent).toBe('残薪獠牙·乙');
        expect(selectedIds).toEqual(['ember_fang', 'ember_fang']);

        relicList.dispatch('click', { target: buttonsAfterDpr[2]! });
        expect(activeDom.host.findByClass('nc-relic-pop-name')!.textContent).toBe('无名残器');
        expect(selectedIds).toEqual(['ember_fang', 'ember_fang']);
      } finally {
        winObj.devicePixelRatio = prevDpr;
      }
    } finally {
      hud.destroy();
    }
  });

  it('[acf76e8f P0-2] guards top-level update(vm) null/Symbol crashes, clamps 1e25 top-bar/minimap/toast ints, and bounds sparse 1e7 dungeon.cells + Array.prototype[0] across renderMinimap/hashMinimapCells/legend', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {});
    const arrayProto = Array.prototype as unknown as Record<number, unknown>;
    const origProto0 = Object.getOwnPropertyDescriptor(arrayProto, 0);
    try {
      // 1. Null / undefined / primitive / missing dungeon or codex must NOT throw
      expect(() => hud.update(null as unknown as UiViewModel)).not.toThrow();
      expect(() => hud.update(undefined as unknown as UiViewModel)).not.toThrow();
      expect(() => hud.update([] as unknown as UiViewModel)).not.toThrow();
      const baseExplore = createPreviewViewModelSource().getSnapshot();
      expect(() =>
        hud.update({
          ...baseExplore,
          dungeon: null as unknown as UiViewModel['dungeon'],
          codex: null as unknown as UiViewModel['codex'],
        }),
      ).not.toThrow();

      // 2. Symbol injection across floorTitle, saveNotice.tone, dungeon width/height/exploredPct, onboarding.mode/stepTag, floorTelemetry & floorTheme + 1e25 clamping
      expect(() =>
        hud.update(
          {
            ...baseExplore,
            phase: 'explore',
            saveStatusLabel: Symbol('save_lbl') as unknown as string,
            seedLabel: Symbol('seed_lbl') as unknown as string,
            saveNotice: {
              tone: Symbol('notice_tone') as unknown as 'saved',
              text: '已记录残灯进度',
            },
            onboarding: {
              mode: Symbol('coach_mode') as unknown as 'explore',
              stepTag: Symbol('coach_tag') as unknown as string,
              text: '沿石壁探索本层通路',
              highlightAction: Symbol('coach_hl') as unknown as 'pact',
            },
            relicToast: {
              id: 'relic_test_lantern',
              category: 'combat',
              name: '残薪测试灯',
              upside: '增伤',
              downside: '受击加重',
              totalRelics: 1e25,
            },
            dungeon: {
              ...baseExplore.dungeon,
              floor: 1e25,
              maxFloor: 1e25,
              turn: 1e25,
              floorHostility: 1e25,
              chasingCount: 1e25,
              floorTitle: Symbol('floor_title') as unknown as string,
              width: Symbol('w') as unknown as number,
              height: Symbol('h') as unknown as number,
              exploredPct: Symbol('ep') as unknown as number,
              floorTelemetry: {
                exploredPct: 1e25,
                remainingRoamers: 1e25,
                discoveredUnclaimedRelics: 1e25,
                discoveredUnclaimedSanctuaries: 1e25,
                discoveredUnopenedVaults: 1e25,
                discoveredActiveTraps: 1e25,
                altarUnspent: 1e25,
                eliteTrialUnresolved: 1e25,
                stairsStatus: 'unlocked',
                stairsLabel: Symbol('stairs_lbl') as unknown as string,
              },
              floorTheme: {
                ruleId: Symbol('rule_id') as unknown as NonNullable<
                  UiViewModel['dungeon']['floorTheme']
                >['ruleId'],
                turn: 1e25,
                chipLabel: '迷雾主题',
                tone: Symbol('theme_tone') as unknown as 'neutral',
                title: Symbol('theme_title') as unknown as string,
                detail: Symbol('theme_detail') as unknown as string,
                tidePhase: Symbol('tide_phase') as unknown as NonNullable<
                  UiViewModel['dungeon']['floorTheme']
                >['tidePhase'],
              },
            },
            codex: {
              ...baseExplore.codex,
              boundSpeciesCount: 1e25,
              totalSpecies: 1e25,
              completionPct: 1e25,
            },
          },
          { isPreview: false },
        ),
      ).not.toThrow();

      const domText = activeDom.host.textContent;
      expect(domText).not.toMatch(/\d+e\+\d+/i);
      expect(domText).not.toContain('Symbol(');

      // 3. Sparse 1e7 dungeon.cells + Array.prototype[0] vault trap across renderMinimap, hashMinimapCells & legend scanners
      Object.defineProperty(arrayProto, 0, {
        value: {
          x: 0,
          y: 0,
          walkable: true,
          fog: 'visible',
          marker: 'vault',
          hasLantern: true,
        },
        configurable: true,
        writable: true,
        enumerable: false,
      });
      const validCell = {
        x: 1,
        y: 1,
        walkable: true,
        fog: 'visible' as const,
        marker: 'none' as const,
        hasLantern: false,
      };
      const sparseCells = new Array(1e7);
      sparseCells[1] = validCell;

      const tHash0 = performance.now();
      const sparseHash = hashMinimapCells(
        sparseCells as unknown as UiViewModel['dungeon']['cells'],
        8,
        8,
      );
      expect(performance.now() - tHash0).toBeLessThan(200);
      expect(sparseHash).toBe(hashMinimapCells([validCell], 8, 8));

      const tUpdate0 = performance.now();
      expect(() =>
        hud.update(
          {
            ...baseExplore,
            phase: 'explore',
            dungeon: {
              ...baseExplore.dungeon,
              width: 8,
              height: 8,
              playerX: 1,
              playerY: 1,
              cells: sparseCells as unknown as UiViewModel['dungeon']['cells'],
            },
          },
          { isPreview: false },
        ),
      ).not.toThrow();
      expect(performance.now() - tUpdate0).toBeLessThan(200);

      // Array.prototype[0] vault marker MUST NOT unhide vault legend item
      const legendItems = activeDom.host.findAllByClass('nc-legend-item');
      const vaultLegend = legendItems.find((el) => el.textContent.includes('宝库'));
      expect(vaultLegend).toBeDefined();
      expect(vaultLegend!.hidden).toBe(true);
    } finally {
      if (origProto0 === undefined) {
        delete arrayProto[0];
      } else {
        Object.defineProperty(arrayProto, 0, origProto0);
      }
      hud.destroy();
    }
  });
});
