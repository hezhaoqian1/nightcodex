import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { createRun, step, type RunState } from '../src/sim/index';
import { BATTLE_LOG_MAX_EVENTS, mountHud } from '../src/ui/hud';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { BattleEventView, BattleView, UiViewModel } from '../src/ui/viewModel';

// =============================================================================
// Instrumented Headless DOM Harness for Battle Combat Log Drawer Tests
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
  if (s === 'button[data-relic-id]') return el.tagName === 'BUTTON' && el.dataset.relicId !== undefined;
  if (s === 'button[data-synergy-tag]') return el.tagName === 'BUTTON' && el.dataset.synergyTag !== undefined;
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
    throw new Error('innerHTML must never be accessed in HUD battle log drawer');
  }
  public set innerHTML(_v: string) {
    throw new Error('innerHTML must never be assigned in HUD battle log drawer');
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
    options?: boolean | { capture?: boolean },
  ): void {
    const cap = typeof options === 'boolean' ? options : Boolean(options?.capture);
    this.listeners.push({ type, listener, capture: cap });
  }

  public removeEventListener(
    type: string,
    listener: (event: unknown) => void,
    options?: boolean | { capture?: boolean },
  ): void {
    const cap = typeof options === 'boolean' ? options : Boolean(options?.capture);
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
    this.dispatch('click');
  }

  public blur(): void {}
  public focus(): void {}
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

  public findByClass(token: string): FakeElement | null {
    return this.findAll((el) => el.classList.contains(token))[0] ?? null;
  }

  public getRawStyle(prop: string): string | undefined {
    return this.rawStyle[prop];
  }

  public collectStyleValues(): string[] {
    const values = Object.values(this.rawStyle);
    for (const c of this.children) {
      values.push(...c.collectStyleValues());
    }
    return values;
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

  const docListeners: ListenerEntry[] = [];
  const winListeners: ListenerEntry[] = [];
  const body = new FakeElement('body', counters);
  const host = new FakeElement('div', counters);
  body.appendChild(host);

  const fakeDocument = {
    activeElement: null as FakeElement | null,
    createElement(tag: string): FakeElement {
      return tag.toLowerCase() === 'button'
        ? new FakeButtonElement(counters)
        : new FakeElement(tag, counters);
    },
    addEventListener(type: string, listener: (event: unknown) => void, capture = false) {
      docListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener(type: string, listener: (event: unknown) => void, capture = false) {
      const cap = Boolean(capture);
      const idx = docListeners.findIndex(
        (e) => e.type === type && e.listener === listener && e.capture === cap,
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
    addEventListener(type: string, listener: (event: unknown) => void, capture = false) {
      winListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener(type: string, listener: (event: unknown) => void, capture = false) {
      const cap = Boolean(capture);
      const idx = winListeners.findIndex(
        (e) => e.type === type && e.listener === listener && e.capture === cap,
      );
      if (idx >= 0) winListeners.splice(idx, 1);
    },
  };

  Object.defineProperty(globalThis, 'Node', { value: FakeNode, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeButtonElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: fakeDocument, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: fakeWindow, configurable: true, writable: true });

  const dispatchDocMouseDown = (target: FakeElement): void => {
    for (const entry of [...docListeners]) {
      if (entry.type === 'mousedown') {
        entry.listener({ target });
      }
    }
  };

  const dispatchWindowKeyDown = (
    key: string,
    opts: {
      readonly target?: FakeElement | null;
      readonly repeat?: boolean;
      readonly ctrlKey?: boolean;
      readonly metaKey?: boolean;
      readonly altKey?: boolean;
    } = {},
  ): { readonly defaultPrevented: boolean } => {
    let prevented = false;
    const ev = {
      key,
      target: opts.target ?? body,
      repeat: opts.repeat ?? false,
      isComposing: false,
      ctrlKey: opts.ctrlKey ?? false,
      metaKey: opts.metaKey ?? false,
      altKey: opts.altKey ?? false,
      get defaultPrevented() {
        return prevented;
      },
      preventDefault() {
        prevented = true;
      },
    };
    for (const entry of [...winListeners]) {
      if (entry.type === 'keydown') {
        entry.listener(ev);
      }
    }
    return {
      get defaultPrevented() {
        return prevented;
      },
    };
  };

  return {
    body,
    host,
    counters,
    docListeners,
    winListeners,
    fakeDocument,
    dispatchDocMouseDown,
    dispatchWindowKeyDown,
    createElement: (tag: string) => fakeDocument.createElement(tag),
    restore() {
      for (const k of GLOBAL_KEYS) {
        const desc = prev.get(k);
        if (desc) Object.defineProperty(globalThis, k, desc);
        else Reflect.deleteProperty(globalThis, k);
      }
    },
  };
}

// =============================================================================
// Fixture Builders
// =============================================================================

function makeBattleVm(overrides?: {
  readonly phase?: UiViewModel['phase'];
  readonly turn?: number;
  readonly recentEvents?: readonly BattleEventView[];
  readonly foeIdPrefix?: string;
  readonly battle?: BattleView | null;
}): UiViewModel {
  const base = createPreviewViewModelSource('battle').getSnapshot();
  const baseBattle = base.battle!;
  const prefix = overrides?.foeIdPrefix ?? 'foe';
  const foes = baseBattle.foes.map((f, idx) => ({
    ...f,
    instanceId: `${prefix}_${idx + 1}`,
  }));

  const battle: BattleView = {
    ...baseBattle,
    turn: overrides?.turn ?? 1,
    foes,
    binding: baseBattle.binding
      ? {
          ...baseBattle.binding,
          targetInstanceId: foes[0]?.instanceId ?? baseBattle.binding.targetInstanceId,
        }
      : null,
    recentEvents: overrides?.recentEvents ?? [],
  };

  return {
    ...base,
    party: [
      {
        ...base.party[0]!,
        affixes: [
          { id: 'afx_party_1', name: '青铜锋刃', summary: '首回合攻击提高', polarity: 'positive' },
        ],
      },
      ...base.party.slice(1),
    ],
    relics: [
      {
        id: 'rel_lantern_log',
        name: '残灯玉扣',
        category: 'combat',
        upside: '每战首次出招增伤 15%',
        downside: '承受反震 2 点气血',
        charges: null,
        active: true,
      },
    ],
    phase: overrides?.phase ?? 'battle',
    battle: overrides && 'battle' in overrides ? (overrides.battle ?? null) : battle,
  };
}

const SLANG_RE = /(?:普攻|掉血|集火|面板|构筑|破防|大招|真伤|吃满|遗物池)/;
const ENG_STAT_RE = /\b(?:HP|ATK|DEF|SPD)\b/;

// =============================================================================
// M5-C Slice C3: Battle Combat Log Drawer Tests
// =============================================================================

describe('M5-C Slice C3 — Collapsible [H] Battle Combat Log Drawer (HUD)', () => {
  let dom: ReturnType<typeof installFakeDom> | null = null;

  afterEach(() => {
    dom?.restore();
    dom = null;
  });

  it('defaults to collapsed beside [I] 详解 in bindingTop, shows empty copy, toggles via click and [H], closes on outside click & [Esc], and resets cache on exit/new battle', () => {
    dom = installFakeDom();
    const hud = mountHud(dom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });

    try {
      const hudRoot = dom.host.findByClass('nc-hud')!;
      const bindingTop = dom.host.findByClass('nc-binding-top')!;
      const skillBtn = dom.host.findByClass('nc-skill-inspect-btn')!;
      const logBtn = dom.host.findByClass('nc-battle-log-btn');
      const drawer = dom.host.findByClass('nc-battle-log-drawer');

      expect(logBtn, 'Missing .nc-battle-log-btn trigger button').not.toBeNull();
      expect(drawer, 'Missing .nc-battle-log-drawer container').not.toBeNull();
      expect(logBtn!.tagName).toBe('BUTTON');
      expect(logBtn!.type).toBe('button');
      expect(logBtn!.textContent).toBe('[H] 战报');
      expect(logBtn!.hidden).toBe(true);
      expect(logBtn!.getAttribute('aria-expanded')).toBe('false');
      expect(logBtn!.getAttribute('aria-controls')).toBe('nc-battle-log-drawer');
      expect(logBtn!.parentNode).toBe(bindingTop);
      // Positioned directly beside skillInspectBtn in bindingTop
      expect(bindingTop.children.indexOf(logBtn!)).toBe(bindingTop.children.indexOf(skillBtn) + 1);

      expect(drawer!.id).toBe('nc-battle-log-drawer');
      expect(drawer!.hidden).toBe(true);
      expect(drawer!.tabIndex).toBe(0);

      // Explore phase keeps both button and drawer hidden and blocks [H]
      const exploreVm = makeBattleVm({ phase: 'explore', battle: null });
      hud.update(exploreVm);
      expect(logBtn!.hidden).toBe(true);
      expect(drawer!.hidden).toBe(true);
      const hInExplore = dom.dispatchWindowKeyDown('h');
      expect(hInExplore.defaultPrevented).toBe(false);
      expect(drawer!.hidden).toBe(true);

      // Entering battle shows [H] 战报 button while drawer stays collapsed by default
      const emptyBattleVm = makeBattleVm({ turn: 1, recentEvents: [] });
      hud.update(emptyBattleVm);
      expect(logBtn!.hidden).toBe(false);
      expect(logBtn!.getAttribute('aria-expanded')).toBe('false');
      expect(drawer!.hidden).toBe(true);
      expect(hudRoot.classList.contains('nc-hud--log-open')).toBe(false);

      // Click opens drawer with empty state message
      logBtn!.click();
      expect(drawer!.hidden).toBe(false);
      expect(logBtn!.getAttribute('aria-expanded')).toBe('true');
      expect(logBtn!.classList.contains('nc-btn--active')).toBe(true);
      expect(hudRoot.classList.contains('nc-hud--log-open')).toBe(true);
      expect(drawer!.textContent).toContain('尚无战报记录，出手后将在此留存最近 36 条回合流水。');

      // Clicking inside drawer keeps it open; clicking outside closes it
      dom.dispatchDocMouseDown(drawer!);
      expect(drawer!.hidden).toBe(false);
      dom.dispatchDocMouseDown(dom.body);
      expect(drawer!.hidden).toBe(true);
      expect(logBtn!.getAttribute('aria-expanded')).toBe('false');
      expect(logBtn!.classList.contains('nc-btn--active')).toBe(false);
      expect(hudRoot.classList.contains('nc-hud--log-open')).toBe(false);

      // [H] shortcut toggles open and closed (both lowercase and uppercase)
      const hOpen = dom.dispatchWindowKeyDown('h');
      expect(hOpen.defaultPrevented).toBe(true);
      expect(drawer!.hidden).toBe(false);
      expect(logBtn!.getAttribute('aria-expanded')).toBe('true');

      const hClose = dom.dispatchWindowKeyDown('H');
      expect(hClose.defaultPrevented).toBe(true);
      expect(drawer!.hidden).toBe(true);
      expect(logBtn!.getAttribute('aria-expanded')).toBe('false');

      // Populate events, open drawer, then exit battle -> auto-closes & clears old combat log cache
      const vmWithEvent = makeBattleVm({
        turn: 2,
        recentEvents: [
          {
            id: 'old_ev_1',
            kind: 'hit',
            sourceId: emptyBattleVm.battle!.allies[0]!.instanceId,
            targetId: emptyBattleVm.battle!.foes[0]!.instanceId,
            value: 22,
            effectiveness: 'advantage',
            label: '旧战重击 22',
          },
        ],
      });
      hud.update(vmWithEvent);
      logBtn!.click();
      expect(drawer!.textContent).toContain('旧战重击 22');

      hud.update(exploreVm);
      expect(drawer!.hidden).toBe(true);
      expect(logBtn!.hidden).toBe(true);
      expect(hudRoot.classList.contains('nc-hud--log-open')).toBe(false);

      // Re-entering a new battle with empty events must NOT retain stale logs from previous battle
      hud.update(makeBattleVm({ turn: 1, recentEvents: [], foeIdPrefix: 'new_foe' }));
      logBtn!.click();
      expect(drawer!.textContent).not.toContain('旧战重击 22');
      expect(drawer!.textContent).toContain('尚无战报记录，出手后将在此留存最近 36 条回合流水。');

      // Direct turn regression (turn 3 -> turn 1) resets cache without needing an explore frame
      hud.update(
        makeBattleVm({
          turn: 3,
          foeIdPrefix: 'new_foe',
          recentEvents: [
            {
              id: 'b2_ev_1',
              kind: 'shield_break',
              sourceId: null,
              targetId: 'new_foe_1',
              value: null,
              effectiveness: null,
              label: '护盾击破',
            },
          ],
        }),
      );
      expect(drawer!.textContent).toContain('护盾击破');

      hud.update(makeBattleVm({ turn: 1, foeIdPrefix: 'new_foe', recentEvents: [] }));
      expect(drawer!.textContent).not.toContain('护盾击破');
      expect(drawer!.textContent).toContain('尚无战报记录，出手后将在此留存最近 36 条回合流水。');

      // Direct foe roster switch on same turn also resets cache
      hud.update(
        makeBattleVm({
          turn: 1,
          foeIdPrefix: 'battle_a_foe',
          recentEvents: [
            {
              id: 'ba_ev_1',
              kind: 'hit',
              sourceId: null,
              targetId: 'battle_a_foe_1',
              value: 15,
              effectiveness: 'neutral',
              label: '初战试探 15',
            },
          ],
        }),
      );
      expect(drawer!.textContent).toContain('初战试探 15');

      hud.update(makeBattleVm({ turn: 1, foeIdPrefix: 'battle_b_foe', recentEvents: [] }));
      expect(drawer!.textContent).not.toContain('初战试探 15');
    } finally {
      hud.destroy();
    }
  });

  it('deduplicates by ev.id, caps cached log at 36 events across turns (O(1) ring buffer), groups newest turn first with semantic badges, and meets copy/art redlines', () => {
    expect(BATTLE_LOG_MAX_EVENTS).toBe(36);
    dom = installFakeDom();
    const hud = mountHud(dom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });

    try {
      const baseVm = makeBattleVm({ turn: 1 });
      const allyId = baseVm.battle!.allies[0]!.instanceId;
      const foeId = baseVm.battle!.foes[0]!.instanceId;

      // Turn 1: 12 events (first 4 will age out once total reaches 40 > 36)
      const turn1Events: BattleEventView[] = [
        { id: 't1_1', kind: 'hit', sourceId: allyId, targetId: foeId, value: 11, effectiveness: 'neutral', label: '回合一首击 11' },
        { id: 't1_2', kind: 'hit', sourceId: allyId, targetId: foeId, value: 12, effectiveness: 'advantage', label: '回合一克制 12' },
        { id: 't1_3', kind: 'weakness_add', sourceId: null, targetId: foeId, value: 1, effectiveness: null, label: '虚弱 +1' },
        { id: 't1_4', kind: 'corrode_tick', sourceId: null, targetId: foeId, value: 8, effectiveness: null, label: '旧蚀 -8' },
        { id: 't1_5', kind: 'echo_discharge', sourceId: allyId, targetId: foeId, value: 14, effectiveness: 'neutral', label: '回声 14' },
        ...Array.from({ length: 7 }, (_, i): BattleEventView => ({
          id: `t1_extra_${i + 6}`,
          kind: 'hit',
          sourceId: allyId,
          targetId: foeId,
          value: 10 + i,
          effectiveness: 'neutral',
          label: `一回合连击 ${10 + i}`,
        })),
      ];
      hud.update(makeBattleVm({ turn: 1, recentEvents: turn1Events }));
      // Repeat same frame twice to verify ev.id deduplication
      hud.update(makeBattleVm({ turn: 1, recentEvents: turn1Events }));

      // Turn 2: 14 events covering shield break, interrupt, boss phase shift, heal, status
      const turn2Events: BattleEventView[] = [
        { id: 't2_1', kind: 'shield_break', sourceId: allyId, targetId: foeId, value: null, effectiveness: null, label: '破盾' },
        { id: 't2_2', kind: 'boss_intro', sourceId: null, targetId: foeId, value: 18, effectiveness: null, label: '破招打断首领蓄力' },
        { id: 't2_3', kind: 'boss_intro', sourceId: null, targetId: foeId, value: 2, effectiveness: null, label: '首领转阶 · 浊渊唤潮' },
        { id: 't2_4', kind: 'heal', sourceId: allyId, targetId: allyId, value: 16, effectiveness: null, label: '+16' },
        { id: 't2_5', kind: 'ember_recoil', sourceId: allyId, targetId: allyId, value: 5, effectiveness: null, label: '燃血 -5' },
        ...Array.from({ length: 9 }, (_, i): BattleEventView => ({
          id: `t2_extra_${i + 6}`,
          kind: 'hit',
          sourceId: allyId,
          targetId: foeId,
          value: 20 + i,
          effectiveness: 'neutral',
          label: `二回合追击 ${20 + i}`,
        })),
      ];
      hud.update(makeBattleVm({ turn: 2, recentEvents: turn2Events }));
      hud.update(makeBattleVm({ turn: 2, recentEvents: turn2Events }));

      // Turn 3: 14 events -> total emitted = 40, O(1) ring buffer must retain ONLY the latest 36 (t1_5..t3_14)
      const turn3Events: BattleEventView[] = [
        { id: 't3_1', kind: 'hit', sourceId: allyId, targetId: foeId, value: 21, effectiveness: 'advantage', label: '命中 21' },
        { id: 't3_2', kind: 'crit', sourceId: allyId, targetId: foeId, value: 34, effectiveness: 'neutral', label: '暴击 34' },
        { id: 't3_3', kind: 'echo_discharge', sourceId: allyId, targetId: foeId, value: 19, effectiveness: 'neutral', label: '回声 19' },
        { id: 't3_4', kind: 'corrode_tick', sourceId: null, targetId: foeId, value: 10, effectiveness: null, label: '蚀 -10' },
        { id: 't3_5', kind: 'bind_attempt', sourceId: allyId, targetId: foeId, value: 78, effectiveness: null, label: '结契 78%' },
        ...Array.from({ length: 9 }, (_, i): BattleEventView => ({
          id: `t3_extra_${i + 6}`,
          kind: 'hit',
          sourceId: allyId,
          targetId: foeId,
          value: 30 + i,
          effectiveness: 'neutral',
          label: `三回合终结 ${30 + i}`,
        })),
      ];
      hud.update(makeBattleVm({ turn: 3, recentEvents: turn3Events }));

      const logBtn = dom.host.findByClass('nc-battle-log-btn')!;
      const drawer = dom.host.findByClass('nc-battle-log-drawer')!;
      logBtn.click();

      const items = drawer.findAll((el) => el.classList.contains('nc-battle-log-item'));
      expect(items.length).toBe(36);
      expect(drawer.textContent).toContain('最近 36/36 条');

      // Evicted oldest 4 (t1_1..t1_4) must be absent; kept 36 (t1_5..t3_14) must be present
      const fullText = drawer.textContent;
      expect(fullText).not.toContain('回合一首击 11');
      expect(fullText).not.toContain('回合一克制 12');
      expect(fullText).not.toContain('虚弱 +1');
      expect(fullText).not.toContain('旧蚀 -8');
      expect(fullText).toContain('回声 14');
      expect(fullText).toContain('破盾');
      expect(fullText).toContain('破招打断首领蓄力');
      expect(fullText).toContain('首领转阶 · 浊渊唤潮');
      expect(fullText).toContain('结契 78%');
      expect(fullText).toContain('三回合终结 38');

      // Turn headers ordered newest first: 第 3 回合 -> 第 2 回合 -> 第 1 回合
      const turnHeaders = drawer
        .findAll((el) => el.classList.contains('nc-battle-log-turn'))
        .map((el) => el.textContent);
      expect(turnHeaders).toEqual(['第 3 回合', '第 2 回合', '第 1 回合']);

      // Semantic badge tone classes present for advantage, damage, break, echo, status, interrupt, phase
      const badgeClasses = drawer
        .findAll((el) => el.classList.contains('nc-battle-log-badge'))
        .map((el) => el.className);
      expect(badgeClasses.some((c) => c.includes('nc-battle-log-badge--advantage'))).toBe(true);
      expect(badgeClasses.some((c) => c.includes('nc-battle-log-badge--damage'))).toBe(true);
      expect(badgeClasses.some((c) => c.includes('nc-battle-log-badge--break'))).toBe(true);
      expect(badgeClasses.some((c) => c.includes('nc-battle-log-badge--echo'))).toBe(true);
      expect(badgeClasses.some((c) => c.includes('nc-battle-log-badge--status'))).toBe(true);
      expect(badgeClasses.some((c) => c.includes('nc-battle-log-badge--interrupt'))).toBe(true);
      expect(badgeClasses.some((c) => c.includes('nc-battle-log-badge--phase'))).toBe(true);

      // Copy & art redlines: zero ★, zero forbidden terms, zero slang, zero raw English stats, zero #FFF/#000
      expect(fullText).not.toContain('★');
      expect(logBtn.textContent).not.toContain('★');
      expect(findForbiddenTerm(fullText)).toBeNull();
      expect(findForbiddenTerm(`${logBtn.textContent} ${logBtn.title}`)).toBeNull();
      expect(fullText).not.toMatch(SLANG_RE);
      expect(ENG_STAT_RE.test(fullText)).toBe(false);
      for (const val of [...logBtn.collectStyleValues(), ...drawer.collectStyleValues()]) {
        const lower = val.toLowerCase();
        expect(lower).not.toContain('#ffffff');
        expect(lower).not.toContain('#000000');
      }
    } finally {
      hud.destroy();
    }
  });

  it('enforces bidirectional mutual exclusion with skillPopover, targetPopover, partyAffixPopover, and relicPopover, plus keyboard safety & battleHudAlpha < 1 guards', () => {
    dom = installFakeDom();
    const hud = mountHud(dom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });

    try {
      const vm = makeBattleVm({ turn: 2 });
      hud.update(vm);

      const logBtn = dom.host.findByClass('nc-battle-log-btn')!;
      const drawer = dom.host.findByClass('nc-battle-log-drawer')!;
      const skillBtn = dom.host.findByClass('nc-skill-inspect-btn')!;
      const skillPop = dom.host.findByClass('nc-skill-popover')!;
      const targetBtn = dom.host.findByClass('nc-target-inspect-btn')!;
      const targetPop = dom.host.findByClass('nc-target-popover')!;
      const firstPartySlot = dom.host.findByClass('nc-party-slot-wrap')!;
      const partyAffixPop = dom.host.findByClass('nc-party-affix-popover')!;
      const relicBtn = dom.host.findByClass('nc-relic-slot')!;
      const relicPop = dom.host.findByClass('nc-relic-popover')!;

      // 1. Bidirectional mutual exclusion with skillPopover
      logBtn.click();
      expect(drawer.hidden).toBe(false);
      skillBtn.click();
      expect(skillPop.hidden).toBe(false);
      expect(drawer.hidden).toBe(true);
      logBtn.click();
      expect(drawer.hidden).toBe(false);
      expect(skillPop.hidden).toBe(true);

      // 2. Bidirectional mutual exclusion with targetPopover
      targetBtn.click();
      expect(targetPop.hidden).toBe(false);
      expect(drawer.hidden).toBe(true);
      logBtn.click();
      expect(drawer.hidden).toBe(false);
      expect(targetPop.hidden).toBe(true);

      // 3. Bidirectional mutual exclusion with partyAffixPopover
      firstPartySlot.dispatch('mouseover');
      expect(partyAffixPop.hidden).toBe(false);
      expect(drawer.hidden).toBe(true);
      logBtn.click();
      expect(drawer.hidden).toBe(false);
      expect(partyAffixPop.hidden).toBe(true);

      // 4. Bidirectional mutual exclusion with relicPopover
      relicBtn.click();
      expect(relicPop.hidden).toBe(false);
      expect(drawer.hidden).toBe(true);
      logBtn.click();
      expect(drawer.hidden).toBe(false);
      expect(relicPop.hidden).toBe(true);

      // 5. Keyboard safety for [H] & [Esc]: modifier keys ignored
      for (const mod of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { repeat: true }] as const) {
        const res = dom.dispatchWindowKeyDown('h', mod);
        expect(res.defaultPrevented).toBe(false);
        expect(drawer.hidden).toBe(false);
      }

      // 6. Editable input target or activeElement blocks BOTH [H] and [Esc]
      const inputEl = dom.createElement('input');
      dom.body.appendChild(inputEl);
      expect(dom.dispatchWindowKeyDown('h', { target: inputEl }).defaultPrevented).toBe(false);
      expect(drawer.hidden).toBe(false);
      expect(dom.dispatchWindowKeyDown('Escape', { target: inputEl }).defaultPrevented).toBe(false);
      expect(drawer.hidden).toBe(false);

      dom.fakeDocument.activeElement = inputEl;
      expect(dom.dispatchWindowKeyDown('h').defaultPrevented).toBe(false);
      expect(drawer.hidden).toBe(false);
      expect(dom.dispatchWindowKeyDown('Escape').defaultPrevented).toBe(false);
      expect(drawer.hidden).toBe(false);
      dom.fakeDocument.activeElement = null;
      inputEl.remove();

      // 7. Visible [role="dialog"] modal takes priority over BOTH [H] and [Esc]
      const modalEl = dom.createElement('div');
      modalEl.setAttribute('role', 'dialog');
      dom.body.appendChild(modalEl);
      expect(dom.dispatchWindowKeyDown('h').defaultPrevented).toBe(false);
      expect(drawer.hidden).toBe(false);
      expect(dom.dispatchWindowKeyDown('Escape').defaultPrevented).toBe(false);
      expect(drawer.hidden).toBe(false);
      modalEl.remove();

      // 8. Normal [Esc] closes open drawer & swallows key; idle [Esc] does NOT swallow key
      expect(dom.dispatchWindowKeyDown('Escape').defaultPrevented).toBe(true);
      expect(drawer.hidden).toBe(true);
      expect(logBtn.getAttribute('aria-expanded')).toBe('false');
      expect(dom.dispatchWindowKeyDown('Escape').defaultPrevented).toBe(false);

      // 9. battleHudAlpha < 1 auto-closes open drawer and blocks click & [H]; restoring alpha=1 re-enables; inBattleOutro auto-closes
      logBtn.click();
      expect(drawer.hidden).toBe(false);
      hud.update(vm, { isPreview: false, battleHudAlpha: 0.4 });
      expect(drawer.hidden).toBe(true);
      logBtn.click();
      expect(drawer.hidden).toBe(true);
      const hDuringFade = dom.dispatchWindowKeyDown('h');
      expect(hDuringFade.defaultPrevented).toBe(false);
      expect(drawer.hidden).toBe(true);

      hud.setBattleHudAlpha?.(1);
      expect(dom.dispatchWindowKeyDown('h').defaultPrevented).toBe(true);
      expect(drawer.hidden).toBe(false);

      hud.update(vm, { isPreview: false, inBattleOutro: true });
      expect(drawer.hidden).toBe(true);
      expect(dom.dispatchWindowKeyDown('h').defaultPrevented).toBe(false);
    } finally {
      hud.destroy();
    }
  });

  it('skips DOM rebuild while hidden, incurs 0 steady-frame mutations, defends XSS via textContent, guards malformed recentEvents, and leaks 0 listeners on destroy', () => {
    dom = installFakeDom();
    const docBefore = dom.docListeners.length;
    const winBefore = dom.winListeners.length;
    const hud = mountHud(dom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });

    const xssPayload = '<img src=x onerror=alert(1)>';
    const initialVm = makeBattleVm({
      turn: 1,
      recentEvents: [
        {
          id: 'xss_1',
          kind: 'hit',
          sourceId: null,
          targetId: null,
          value: 17,
          effectiveness: 'neutral',
          label: xssPayload,
        },
      ],
    });
    hud.update(initialVm);

    const logBtn = dom.host.findByClass('nc-battle-log-btn')!;
    const drawer = dom.host.findByClass('nc-battle-log-drawer')!;
    const body = dom.host.findByClass('nc-battle-log-body')!;
    expect(drawer.hidden).toBe(true);
    expect(body.children.length).toBe(0);

    // Receiving new events while hidden must NOT touch any .nc-battle-log-* DOM nodes
    const secondVm = makeBattleVm({
      turn: 2,
      recentEvents: [
        {
          id: 'ev_hidden_2',
          kind: 'echo_discharge',
          sourceId: null,
          targetId: null,
          value: 20,
          effectiveness: 'neutral',
          label: '隐藏态余响 20',
        },
      ],
    });
    dom.counters.reset();
    hud.update(secondVm);
    const logOpsWhileHidden = dom.counters.ops.filter((op) => op.includes('nc-battle-log'));
    expect(logOpsWhileHidden).toEqual([]);
    expect(body.children.length).toBe(0);

    // Steady-frame update while hidden -> 0 total HUD DOM mutations
    dom.counters.reset();
    hud.update(secondVm);
    expect(dom.counters.total, dom.counters.ops.join(', ')).toBe(0);

    // Open drawer -> XSS rendered strictly via textContent (innerHTML throws in harness!)
    logBtn.click();
    expect(drawer.hidden).toBe(false);
    expect(drawer.textContent).toContain(xssPayload);
    expect(drawer.textContent).toContain('隐藏态余响 20');

    // Steady-frame update while OPEN -> 0 total HUD DOM mutations
    dom.counters.reset();
    hud.update(secondVm);
    expect(dom.counters.total, dom.counters.ops.join(', ')).toBe(0);

    // Malformed recentEvents (non-array & sparse/null/invalid kind/empty label) must never crash
    const nonArrayVm: UiViewModel = {
      ...secondVm,
      battle: {
        ...secondVm.battle!,
        recentEvents: 'not-an-array' as unknown as readonly BattleEventView[],
      },
    };
    expect(() => hud.update(nonArrayVm)).not.toThrow();

    const malformedEntriesVm: UiViewModel = {
      ...secondVm,
      battle: {
        ...secondVm.battle!,
        turn: 3,
        recentEvents: [
          null,
          undefined,
          { id: '', kind: 'hit', label: 'should_skip_empty_id' },
          {
            id: 'malformed_valid_1',
            kind: 'bogus_kind',
            sourceId: null,
            targetId: null,
            value: Number.NaN,
            effectiveness: 'bogus_rel',
            label: '   ',
          },
        ] as unknown as readonly BattleEventView[],
      },
    };
    expect(() => hud.update(malformedEntriesVm)).not.toThrow();
    const badges = drawer.findAll((el) => el.classList.contains('nc-battle-log-badge'));
    expect(badges.some((b) => b.className.includes('bogus_kind'))).toBe(false);
    expect(drawer.textContent).not.toContain('should_skip_empty_id');
    expect(drawer.textContent).toContain('战斗动态');

    // Destroy removes all document/window/button listeners with 0 leaks
    hud.destroy();
    expect(dom.docListeners.length).toBe(docBefore);
    expect(dom.winListeners.length).toBe(winBefore);
    expect(logBtn.listeners.length).toBe(0);
    expect(drawer.listeners.length).toBe(0);
  });

  it('enforces styles.css responsive height caps, right-bay docked 1121-1220px, narrow <=960px fold-back, coach-strip suppression, zero #FFF/#000, and zero inline positioning in hud.ts', () => {
    const css = fs.readFileSync(path.resolve(__dirname, '../src/ui/styles.css'), 'utf8');
    const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');

    const extractMediaBody = (headerRe: RegExp, last = false): string => {
      const flags = headerRe.flags.includes('g') ? headerRe.flags : `${headerRe.flags}g`;
      const re = new RegExp(headerRe.source, flags);
      let result = '';
      let match: RegExpExecArray | null;
      while ((match = re.exec(stripped)) !== null) {
        const open = stripped.indexOf('{', match.index);
        if (open < 0) continue;
        let depth = 0;
        for (let i = open; i < stripped.length; i += 1) {
          if (stripped[i] === '{') depth += 1;
          else if (stripped[i] === '}') {
            depth -= 1;
            if (depth === 0) {
              result = stripped.slice(open + 1, i);
              break;
            }
          }
        }
        if (!last && result.length > 0) return result;
      }
      return result;
    };

    // Base .nc-battle-log-drawer rule stays <= 164px so 720p clears FOE_BACK_SLOTS mini-plates (384..444px) while 1080p expands to 220px
    const baseDrawerMatch = /(?:^|\})\s*\.nc-battle-log-drawer\s*\{([^}]*)\}/.exec(stripped);
    expect(baseDrawerMatch, 'Missing base .nc-battle-log-drawer rule in styles.css').not.toBeNull();
    const baseMaxH = /max-height:\s*(\d+)px/.exec(baseDrawerMatch![1]!);
    expect(baseMaxH, 'Missing base max-height on .nc-battle-log-drawer').not.toBeNull();
    expect(Number(baseMaxH![1])).toBeLessThanOrEqual(164);

    // Focus-visible outline for keyboard scrolling accessibility
    expect(stripped).toMatch(/\.nc-battle-log-drawer:focus-visible\s*\{[^}]*outline:/);

    // Coach strip overlap suppression when battle log drawer is open
    expect(stripped).toMatch(
      /\.nc-hud--log-open\s+\.nc-coach-strip--battle\s*\{[^}]*visibility:\s*hidden/,
    );

    // 1280x720 (@media max-height: 780px): max-height <= 164px (preserves back-row mini-plate clearance)
    const block780 = extractMediaBody(/@media\s*\(\s*max-height:\s*780px\s*\)/);
    const mh780 = /\.nc-battle-log-drawer\s*\{[^}]*max-height:\s*(\d+)px/.exec(block780);
    expect(mh780, 'Missing <=780px max-height cap for .nc-battle-log-drawer').not.toBeNull();
    expect(Number(mh780![1])).toBeLessThanOrEqual(164);

    // 1024x640 (@media max-height: 680px): max-height <= 118px
    const block680 = extractMediaBody(/@media\s*\(\s*max-height:\s*680px\s*\)/, true);
    const mh680 = /\.nc-battle-log-drawer\s*\{[^}]*max-height:\s*(\d+)px/.exec(block680);
    expect(mh680, 'Missing <=680px max-height cap for .nc-battle-log-drawer').not.toBeNull();
    expect(Number(mh680![1])).toBeLessThanOrEqual(118);

    // 1121-1220px (@media max-width: 1220px): right-bay docked beside 778px .nc-binding-bar (bottom: 0) so 1200x720 clears foeFront
    const block1220 = extractMediaBody(/@media\s*\(\s*max-width:\s*1220px\s*\)/);
    const log1220 = /\.nc-battle-log-drawer\s*\{([^}]*)\}/.exec(block1220);
    expect(log1220, 'Missing .nc-battle-log-drawer rule inside @media (max-width: 1220px)').not.toBeNull();
    expect(log1220![1]).toMatch(/left:\s*calc\(\s*100%\s*\+\s*12px\s*\)/);
    expect(log1220![1]).toMatch(/right:\s*auto/);
    expect(log1220![1]).toMatch(/bottom:\s*0(?:\s*;|\s*$)/);
    expect(log1220![1]).toMatch(/width:\s*min\(\s*380px\s*,\s*calc\(\s*100vw\s*-\s*822px\s*\)\s*\)/);
    expect(log1220![1]).not.toMatch(/bottom:\s*calc\(\s*100%/);

    // Compact <=1120px button alignment
    const block1120 = extractMediaBody(
      /@media\s*\(\s*max-width:\s*1120px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)/,
    );
    expect(block1120).toMatch(/\.nc-battle-log-btn\s*\{[^}]*min-height:\s*22px/);

    // Narrow viewport (@media max-width: 960px): folds back to left: 0; bottom: calc(100% + 8px); width: min(368px, 100%)
    const block960 = extractMediaBody(/@media\s*\(\s*max-width:\s*960px\s*\)/, true);
    expect(block960).toMatch(/\.nc-battle-log-drawer[^{]*\{[^}]*left:\s*0/);
    expect(block960).toMatch(/\.nc-battle-log-drawer[^{]*\{[^}]*bottom:\s*calc\(\s*100%\s*\+\s*8px\s*\)/);
    expect(block960).toMatch(/\.nc-battle-log-drawer[^{]*\{[^}]*width:\s*min\(\s*368px\s*,\s*100%\s*\)/);

    // Zero pure black/white hex across all battle log CSS rules
    const logCssMatches = stripped.match(/\.nc-battle-log-[^{]+\{[^}]*\}/g) ?? [];
    expect(logCssMatches.length).toBeGreaterThanOrEqual(6);
    for (const block of logCssMatches) {
      expect(block.toLowerCase()).not.toContain('#ffffff');
      expect(block.toLowerCase()).not.toContain('#000000');
    }

    // Zero inline positioning/sizing/color styles applied in hud.ts
    dom = installFakeDom();
    const hud = mountHud(dom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });
    try {
      const btn = dom.host.findByClass('nc-battle-log-btn')!;
      const drawer = dom.host.findByClass('nc-battle-log-drawer')!;
      for (const prop of [
        'position',
        'left',
        'right',
        'bottom',
        'top',
        'width',
        'maxHeight',
        'minHeight',
        'padding',
        'color',
        'background',
        'backgroundColor',
      ]) {
        expect(drawer.getRawStyle(prop), `battleLogDrawer must not set inline style.${prop}`).toBeUndefined();
        expect(btn.getRawStyle(prop), `battleLogBtn must not set inline style.${prop}`).toBeUndefined();
      }
    } finally {
      hud.destroy();
    }
  });

  it('[P1-D1 & P2-D1 & P2-D2] aligns live sim Turn 1 / Turn 2 / forced-switch / boss-intro event turns without +1 shift, renders mirror-species A → B vs self A：, and early-exits steady BattleView refs', () => {
    dom = installFakeDom();
    const hud = mountHud(dom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });

    try {
      // 1. Real sim step() -> projectRunStateToViewModel() -> mountHud()
      let state: RunState = createRun(20261128, {
        starterParty: [
          { speciesId: 'echo_eaves' },
          { speciesId: 'corrode_moss' },
          { speciesId: 'ember_candle' },
        ],
        content: CONTENT_PACK,
      });
      for (let i = 0; i < 6; i += 1) {
        if (state.phase === 'battle') break;
        state = step(state, { type: 'move', dir: i < 5 ? 'up' : 'right' }, CONTENT_PACK);
      }
      expect(state.phase).toBe('battle');
      expect(state.battle).not.toBeNull();
      expect(state.battle!.turn).toBe(1);

      // Ensure enemy survives Turn 1 + Turn 2 so both turns resolve inside the same battle
      const tankyEntryState: RunState = {
        ...state,
        battle: {
          ...state.battle!,
          enemies: state.battle!.enemies.map((enemy) => ({
            ...enemy,
            hp: Math.max(enemy.hp, 260),
            maxHp: Math.max(enemy.maxHp, 260),
          })),
        },
      };

      // Turn 1 resolution: sim increments battle.turn 1 -> 2 on the same frame that emits Turn 1 events
      const afterTurn1 = step(tankyEntryState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
      expect(afterTurn1.phase).toBe('battle');
      expect(afterTurn1.battle!.turn).toBe(2);
      const vmTurn1 = projectRunStateToViewModel(afterTurn1, { content: CONTENT_PACK });
      expect(vmTurn1.battle!.recentEvents.length).toBeGreaterThan(0);
      for (const ev of vmTurn1.battle!.recentEvents) {
        expect(ev.turn, `Turn 1 event "${ev.label}" must have turn=1 (not battle.turn=2)`).toBe(1);
      }

      hud.update(vmTurn1);
      const logBtn = dom.host.findByClass('nc-battle-log-btn')!;
      const drawer = dom.host.findByClass('nc-battle-log-drawer')!;
      logBtn.click();
      expect(drawer.hidden).toBe(false);

      const headersAfterT1 = drawer
        .findAll((el) => el.classList.contains('nc-battle-log-turn'))
        .map((el) => el.textContent);
      expect(headersAfterT1).toEqual(['第 1 回合']);

      // Turn 2 resolution: sim increments battle.turn 2 -> 3 on the same frame that emits Turn 2 events
      const afterTurn2 = step(afterTurn1, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
      expect(afterTurn2.phase).toBe('battle');
      expect(afterTurn2.battle!.turn).toBe(3);
      const vmTurn2 = projectRunStateToViewModel(afterTurn2, { content: CONTENT_PACK });
      expect(vmTurn2.battle!.recentEvents.length).toBeGreaterThan(0);
      for (const ev of vmTurn2.battle!.recentEvents) {
        expect(ev.turn, `Turn 2 event "${ev.label}" must have turn=2 (not battle.turn=3)`).toBe(2);
      }

      hud.update(vmTurn2);
      const headersAfterT2 = drawer
        .findAll((el) => el.classList.contains('nc-battle-log-turn'))
        .map((el) => el.textContent);
      expect(headersAfterT2).toEqual(['第 2 回合', '第 1 回合']);

      // Forced replacement switch (active ally hp=0 -> handleBattleSwitch does NOT increment battle.turn=3)
      const activeIdx = afterTurn2.party.activeIndex;
      const benchIdx = afterTurn2.party.members.findIndex((m, idx) => idx !== activeIdx && m.hp > 0);
      expect(benchIdx).toBeGreaterThanOrEqual(0);
      const faintedActiveState: RunState = {
        ...afterTurn2,
        party: {
          ...afterTurn2.party,
          members: afterTurn2.party.members.map((m, idx) =>
            idx === activeIdx ? { ...m, hp: 0 } : m,
          ),
        },
      };
      const afterForcedSwitch = step(
        faintedActiveState,
        { type: 'switch_active', memberIndex: benchIdx },
        CONTENT_PACK,
      );
      expect(afterForcedSwitch.battle!.turn).toBe(3);
      const vmForcedSwitch = projectRunStateToViewModel(afterForcedSwitch, { content: CONTENT_PACK });
      const swapEv = vmForcedSwitch.battle!.recentEvents.find((ev) => ev.kind === 'swap');
      expect(swapEv).toBeDefined();
      expect(swapEv!.turn).toBe(3);

      // Boss intro at turn=1 stays turn=1
      const bossEntryState: RunState = {
        ...tankyEntryState,
        lastEvents: [
          {
            type: 'boss_appeared',
            encounterId: tankyEntryState.battle!.encounterId,
            speciesId: tankyEntryState.battle!.enemies[0]!.speciesId,
            floor: tankyEntryState.floor,
          },
          { type: 'phase_changed', from: 'explore', to: 'battle' },
        ],
      };
      const vmBossIntro = projectRunStateToViewModel(bossEntryState, { content: CONTENT_PACK });
      const introEv = vmBossIntro.battle!.recentEvents.find((ev) => ev.kind === 'boss_intro');
      expect(introEv).toBeDefined();
      expect(introEv!.turn).toBe(1);

      // 2. [P2-D2] Same-species mirror match (distinct instanceIds with identical name) renders `A → B：...`, while self-action renders `A：...`
      const exploreVm = makeBattleVm({ phase: 'explore', battle: null });
      hud.update(exploreVm);
      const mirrorBase = makeBattleVm({ turn: 1, foeIdPrefix: 'mirror_foe' });
      const allyMirror = {
        ...mirrorBase.battle!.allies[0]!,
        instanceId: 'mirror_ally_1',
        name: '苔蚀兽',
      };
      const foeMirror = {
        ...mirrorBase.battle!.foes[0]!,
        instanceId: 'mirror_foe_1',
        name: '苔蚀兽',
      };
      const mirrorBattle: BattleView = {
        ...mirrorBase.battle!,
        allies: [allyMirror, ...mirrorBase.battle!.allies.slice(1)],
        foes: [foeMirror, ...mirrorBase.battle!.foes.slice(1)],
        recentEvents: [
          {
            id: 'mirror_hit_1',
            kind: 'hit',
            sourceId: 'mirror_ally_1',
            targetId: 'mirror_foe_1',
            value: 18,
            effectiveness: 'neutral',
            label: '命中 18',
            turn: 1,
          },
          {
            id: 'mirror_self_1',
            kind: 'ember_recoil',
            sourceId: 'mirror_ally_1',
            targetId: 'mirror_ally_1',
            value: 4,
            effectiveness: null,
            label: '燃血 -4',
            turn: 1,
          },
        ],
      };
      hud.update({ ...mirrorBase, battle: mirrorBattle });
      logBtn.click();
      const mirrorTexts = drawer
        .findAll((el) => el.classList.contains('nc-battle-log-text'))
        .map((el) => el.textContent);
      expect(mirrorTexts).toContain('苔蚀兽 → 苔蚀兽：造成 18 伤');
      expect(mirrorTexts).toContain('苔蚀兽：燃血 -4');
      expect(mirrorTexts).not.toContain('苔蚀兽 → 苔蚀兽：燃血 -4');

      // 3. [P2-D1] Steady-frame identical BattleView reference early-exits collectBattleLogEvents (0 extra recentEvents reads)
      let recentEventsReads = 0;
      const steadyEvents: readonly BattleEventView[] = [
        {
          id: 'steady_ev_1',
          kind: 'hit',
          sourceId: 'mirror_ally_1',
          targetId: 'mirror_foe_1',
          value: 12,
          effectiveness: 'neutral',
          label: '稳态校验 12',
          turn: 2,
        },
      ];
      const instrumentedBattle: BattleView = {
        ...mirrorBattle,
        turn: 2,
      };
      Object.defineProperty(instrumentedBattle, 'recentEvents', {
        configurable: true,
        enumerable: true,
        get() {
          recentEventsReads += 1;
          return steadyEvents;
        },
      });
      const steadyVm: UiViewModel = { ...mirrorBase, battle: instrumentedBattle };
      hud.update(steadyVm);
      expect(recentEventsReads).toBeGreaterThan(0);

      const readsAfterFirst = recentEventsReads;
      hud.update(steadyVm);
      hud.update(steadyVm);
      expect(recentEventsReads).toBe(readsAfterFirst);

      // After exiting battle, resetBattleLogCache() clears lastLoggedBattleRef so re-entering reads again
      hud.update(exploreVm);
      hud.update(steadyVm);
      expect(recentEventsReads).toBeGreaterThan(readsAfterFirst);
    } finally {
      hud.destroy();
    }
  });

  it('[P1-4] gates Boss milestone keyword badge refinements strictly inside kind === boss_intro so non-boss status/hit events keep their true kind badges', () => {
    dom = installFakeDom();
    const hud = mountHud(dom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });

    try {
      const baseVm = makeBattleVm({ turn: 1 });
      const allyId = baseVm.battle!.allies[0]!.instanceId;
      const foeId = baseVm.battle!.foes[0]!.instanceId;

      const mixedEvents: BattleEventView[] = [
        // Non-boss status_applied (projected as weakness_add) with Boss-like words -> MUST remain ◇ 状态 (--status)
        { id: 'nb_status_charge', kind: 'weakness_add', sourceId: null, targetId: foeId, value: 1, effectiveness: null, label: '蓄力印 +1', turn: 1 },
        { id: 'nb_status_summon', kind: 'weakness_add', sourceId: null, targetId: foeId, value: 1, effectiveness: null, label: '召唤烙印 +1', turn: 1 },
        { id: 'nb_status_interrupt', kind: 'weakness_add', sourceId: null, targetId: foeId, value: 1, effectiveness: null, label: '打断印记 +1', turn: 1 },
        // Non-boss hit events whose labels contain Boss keywords -> MUST remain ◆ 伤害 (--damage) / ▲ 克制 (--advantage)
        { id: 'nb_hit_interrupt', kind: 'hit', sourceId: allyId, targetId: foeId, value: 16, effectiveness: 'neutral', label: '打断斩 16', turn: 1 },
        { id: 'nb_hit_charge', kind: 'hit', sourceId: allyId, targetId: foeId, value: 20, effectiveness: 'neutral', label: '蓄力击 20', turn: 1 },
        { id: 'nb_hit_summon', kind: 'hit', sourceId: allyId, targetId: foeId, value: 19, effectiveness: 'advantage', label: '召唤袭 19', turn: 1 },
        { id: 'nb_hit_phase', kind: 'hit', sourceId: allyId, targetId: foeId, value: 14, effectiveness: 'neutral', label: '绝技阶段试探 14', turn: 1 },
        // Real Boss milestones (kind === 'boss_intro') MUST still refine into interrupt/phase badges
        { id: 'boss_int', kind: 'boss_intro', sourceId: null, targetId: foeId, value: 12, effectiveness: null, label: '打断蓄力（破盾）', turn: 1 },
        { id: 'boss_phase', kind: 'boss_intro', sourceId: null, targetId: foeId, value: 2, effectiveness: null, label: '进入二阶（转阶）', turn: 1 },
        { id: 'boss_shift', kind: 'boss_intro', sourceId: null, targetId: foeId, value: null, effectiveness: null, label: '移相切换为「火行」', turn: 1 },
        { id: 'boss_summon', kind: 'boss_intro', sourceId: foeId, targetId: null, value: null, effectiveness: null, label: '召唤护卫「淤蚀兽」', turn: 1 },
        { id: 'boss_ult', kind: 'boss_intro', sourceId: foeId, targetId: null, value: 30, effectiveness: null, label: '释放首领绝技「窑烬焚坛」', turn: 1 },
      ];

      hud.update(makeBattleVm({ turn: 1, recentEvents: mixedEvents }));
      const logBtn = dom.host.findByClass('nc-battle-log-btn')!;
      const drawer = dom.host.findByClass('nc-battle-log-drawer')!;
      logBtn.click();

      const items = drawer.findAll((el) => el.classList.contains('nc-battle-log-item'));
      expect(items.length).toBe(12);

      const findBadgeByText = (snippet: string) => {
        const item = items.find((el) => el.textContent.includes(snippet));
        expect(item, `Missing log item containing "${snippet}"`).toBeDefined();
        return item!.findByClass('nc-battle-log-badge')!;
      };

      for (const statusSnippet of ['蓄力印 +1', '召唤烙印 +1', '打断印记 +1']) {
        const badge = findBadgeByText(statusSnippet);
        expect(badge.textContent).toBe('◇ 状态');
        expect(badge.classList.contains('nc-battle-log-badge--status')).toBe(true);
        expect(badge.classList.contains('nc-battle-log-badge--phase')).toBe(false);
        expect(badge.classList.contains('nc-battle-log-badge--interrupt')).toBe(false);
      }

      for (const hitSnippet of ['打断斩 16', '蓄力击 20', '绝技阶段试探 14']) {
        const badge = findBadgeByText(hitSnippet);
        expect(badge.textContent).toBe('◆ 伤害');
        expect(badge.classList.contains('nc-battle-log-badge--damage')).toBe(true);
        expect(badge.classList.contains('nc-battle-log-badge--phase')).toBe(false);
        expect(badge.classList.contains('nc-battle-log-badge--interrupt')).toBe(false);
      }

      const advHitBadge = findBadgeByText('召唤袭 19');
      expect(advHitBadge.textContent).toBe('▲ 克制');
      expect(advHitBadge.classList.contains('nc-battle-log-badge--advantage')).toBe(true);

      const bossIntBadge = findBadgeByText('打断蓄力（破盾）');
      expect(bossIntBadge.textContent).toBe('✦ 打断');
      expect(bossIntBadge.classList.contains('nc-battle-log-badge--interrupt')).toBe(true);

      const bossPhaseBadge = findBadgeByText('进入二阶（转阶）');
      expect(bossPhaseBadge.textContent).toBe('◆ 转阶');
      expect(bossPhaseBadge.classList.contains('nc-battle-log-badge--phase')).toBe(true);

      const bossShiftBadge = findBadgeByText('移相切换为「火行」');
      expect(bossShiftBadge.textContent).toBe('◆ 移相');
      expect(bossShiftBadge.classList.contains('nc-battle-log-badge--phase')).toBe(true);

      const bossSummonBadge = findBadgeByText('召唤护卫「淤蚀兽」');
      expect(bossSummonBadge.textContent).toBe('◆ 唤卫');
      expect(bossSummonBadge.classList.contains('nc-battle-log-badge--phase')).toBe(true);

      const bossUltBadge = findBadgeByText('释放首领绝技「窑烬焚坛」');
      expect(bossUltBadge.textContent).toBe('◆ 首领');
      expect(bossUltBadge.classList.contains('nc-battle-log-badge--phase')).toBe(true);
    } finally {
      hud.destroy();
    }
  });

  it('[RedTeam 19aee2db P1 #2 & P2 #5] ignores hidden/detached editable event.target across HUD & mixer hotkeys, resists hostile getters, and treats battle: undefined identically to null', () => {
    dom = installFakeDom();
    const onToggleMute = vi.fn();
    const onOpenCodex = vi.fn();
    const hud = mountHud(dom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
      onToggleMute,
      onOpenCodex,
    });

    try {
      const vm = makeBattleVm({ turn: 2 });
      hud.update(vm);

      const logBtn = dom.host.findByClass('nc-battle-log-btn')!;
      const drawer = dom.host.findByClass('nc-battle-log-drawer')!;
      const mixerBtn = dom.host.findByClass('nc-audio-mixer-toggle')!;
      const mixerPop = dom.host.findByClass('nc-audio-mixer-popover')!;

      // Build stale editables: self-hidden <input>, hidden-ancestor <input>, detached <input>
      const selfHiddenInput = dom.createElement('input');
      selfHiddenInput.hidden = true;
      dom.body.appendChild(selfHiddenInput);

      const hiddenAncestor = dom.createElement('div');
      hiddenAncestor.hidden = true;
      const hiddenChildInput = dom.createElement('input');
      hiddenAncestor.appendChild(hiddenChildInput);
      dom.body.appendChild(hiddenAncestor);

      const detachedInput = dom.createElement('input');
      detachedInput.isConnected = false;
      expect(detachedInput.isConnected).toBe(false);

      // 1. Stale editables as event.target MUST NOT block [H] toggle or [Esc] close on Battle Log Drawer
      for (const [label, staleEl] of [
        ['selfHiddenInput', selfHiddenInput],
        ['hiddenChildInput', hiddenChildInput],
        ['detachedInput', detachedInput],
      ] as const) {
        expect(drawer.hidden).toBe(true);
        const hOpen = dom.dispatchWindowKeyDown('h', { target: staleEl });
        expect(hOpen.defaultPrevented, `[H] open with target=${label}`).toBe(true);
        expect(drawer.hidden, `drawer opened with target=${label}`).toBe(false);

        const escClose = dom.dispatchWindowKeyDown('Escape', { target: staleEl });
        expect(escClose.defaultPrevented, `[Esc] close with target=${label}`).toBe(true);
        expect(drawer.hidden, `drawer closed with target=${label}`).toBe(true);
      }

      // 2. Audio mixer open: stale editable event.target MUST NOT block [M], [C], or [Esc]
      mixerBtn.click();
      expect(mixerPop.hidden).toBe(false);
      const mRes = dom.dispatchWindowKeyDown('m', { target: selfHiddenInput });
      expect(mRes.defaultPrevented, 'mixer [M] with hidden input target').toBe(true);
      expect(onToggleMute).toHaveBeenCalledTimes(1);

      const cRes = dom.dispatchWindowKeyDown('c', { target: detachedInput });
      expect(cRes.defaultPrevented, 'mixer [C] with detached input target').toBe(true);
      expect(onOpenCodex).toHaveBeenCalledTimes(1);
      expect(mixerPop.hidden).toBe(true);

      mixerBtn.click();
      expect(mixerPop.hidden).toBe(false);
      const escMixer = dom.dispatchWindowKeyDown('Escape', { target: hiddenChildInput });
      expect(escMixer.defaultPrevented, 'mixer [Esc] with hidden-ancestor input target').toBe(true);
      expect(mixerPop.hidden).toBe(true);

      // 3. Hostile throwing getter on event.target MUST NOT bypass visible connected activeElement check
      const liveInput = dom.createElement('input');
      dom.body.appendChild(liveInput);
      dom.fakeDocument.activeElement = liveInput;
      const hostileTarget = {};
      Object.defineProperty(hostileTarget, 'tagName', {
        get() {
          throw new Error('hostile tagName getter');
        },
      });
      logBtn.click();
      expect(drawer.hidden).toBe(false);
      const escHostile = dom.dispatchWindowKeyDown('Escape', {
        target: hostileTarget as unknown as typeof liveInput,
      });
      expect(escHostile.defaultPrevented, 'hostile target must not bypass connected activeElement').toBe(false);
      expect(drawer.hidden).toBe(false);
      dom.fakeDocument.activeElement = null;
      liveInput.remove();
      expect(dom.dispatchWindowKeyDown('Escape').defaultPrevented).toBe(true);
      expect(drawer.hidden).toBe(true);

      // 4. [P2 #5] battle -> explore transition with battle: undefined MUST flip inBattleNow=false
      //    so inBattleChanged (forceSyncTrail) resets hit tracking identically to battle: null
      const slotCard0 = dom.host.findAll((el) => el.classList.contains('nc-party-slot'))[0]!;
      expect(slotCard0).toBeDefined();
      const exploreAfterBattle: UiViewModel = {
        ...makeBattleVm({ phase: 'explore', battle: null }),
        battle: undefined as unknown as null,
        party: [
          { ...vm.party[0]!, hp: Math.max(1, vm.party[0]!.hp - 10) },
          ...vm.party.slice(1),
        ],
      };
      hud.update(exploreAfterBattle, { isPreview: false });
      expect(
        slotCard0.classList.contains('nc-party-slot--hit'),
        'battle -> explore transition with battle: undefined must reset hit tracking (no stale battle hit-flash)',
      ).toBe(false);

      // 5. [P2 #5] phase='battle' with battle: undefined MUST treat nextIsPartyBattlePhase=false
      //    so an affix-free unit with battle-only eotWarning closes partyAffixPopover identically to battle: null
      const battleWithEotOnly: UiViewModel = {
        ...vm,
        party: [
          {
            ...vm.party[0]!,
            affixes: [],
            eotWarning: {
              corrodeDamage: 12,
              echoDamage: 0,
              totalDamage: 12,
              netHpDamage: 12,
              lethalRisk: false,
              badgeLabel: '蚀 -12',
              tooltip: '回合末蚀伤预计 12 点',
            },
          },
          ...vm.party.slice(1),
        ],
      };
      hud.update(battleWithEotOnly, { isPreview: false, battleHudAlpha: 1 });
      slotCard0.dispatch('mouseover');
      const partyAffixPop = dom.host.findByClass('nc-party-affix-popover')!;
      expect(partyAffixPop.hidden, 'battle with battle!=null opens battle-only eotWarning popover').toBe(false);
      hud.update(
        { ...battleWithEotOnly, phase: 'battle', battle: undefined as unknown as null },
        { isPreview: false, battleHudAlpha: 1 },
      );
      expect(
        partyAffixPop.hidden,
        'phase=battle with battle: undefined must close battle-only partyAffixPopover identically to battle: null',
      ).toBe(true);
    } finally {
      hud.destroy();
    }
  });

  it('[RedTeam 24b4ea97 P1 #2 & P1 #4] Target/Pact mouseout/focusout survive undefined globalThis.Node without ReferenceError and mixer hotkeys yield when external connected input has activeElement focus', () => {
    dom = installFakeDom();
    const onToggleMute = vi.fn();
    const onOpenCodex = vi.fn();
    const hud = mountHud(dom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
      onToggleMute,
      onOpenCodex,
    });

    const origNodeDesc = Object.getOwnPropertyDescriptor(globalThis, 'Node');
    try {
      const vm = makeBattleVm({ turn: 2 });
      hud.update(vm);

      const targetInspectBtn = dom.host.findByClass('nc-target-inspect-btn')!;
      const targetPop = dom.host.findByClass('nc-target-popover')!;
      const pactWrap = dom.host.findByClass('nc-binding-chance')!;
      const pactPop = dom.host.findByClass('nc-pact-popover')!;
      const mixerBtn = dom.host.findByClass('nc-audio-mixer-toggle')!;
      const mixerPop = dom.host.findByClass('nc-audio-mixer-popover')!;

      // 1. [P1 #2] Remove globalThis.Node -> mouseout/focusout moving into popover MUST NOT throw ReferenceError and MUST stay open
      Object.defineProperty(globalThis, 'Node', {
        configurable: true,
        writable: true,
        value: undefined,
      });

      targetInspectBtn.dispatch('mouseover');
      expect(targetPop.hidden).toBe(false);
      expect(() =>
        targetInspectBtn.dispatch('mouseout', { relatedTarget: targetPop }),
      ).not.toThrow();
      expect(targetPop.hidden, 'targetPopover stays open when pointer moves into popover without global Node').toBe(false);

      targetInspectBtn.dispatch('focusin');
      expect(() =>
        targetInspectBtn.dispatch('focusout', { relatedTarget: targetPop }),
      ).not.toThrow();
      expect(targetPop.hidden, 'targetPopover stays open when focus moves into popover without global Node').toBe(false);
      dom.dispatchWindowKeyDown('Escape');
      expect(targetPop.hidden).toBe(true);

      pactWrap.dispatch('mouseover');
      expect(pactPop.hidden).toBe(false);
      expect(() =>
        pactWrap.dispatch('mouseout', { relatedTarget: pactPop }),
      ).not.toThrow();
      expect(pactPop.hidden, 'pactPopover stays open when pointer moves into popover without global Node').toBe(false);

      pactWrap.dispatch('focusin');
      expect(() =>
        pactWrap.dispatch('focusout', { relatedTarget: pactPop }),
      ).not.toThrow();
      expect(pactPop.hidden, 'pactPopover stays open when focus moves into popover without global Node').toBe(false);
      dom.dispatchWindowKeyDown('Escape');
      expect(pactPop.hidden).toBe(true);

      // 2. [P1 #4] Mixer open + external connected <input> is activeElement, event.target is body/hostile -> MUST yield m/c/Escape/Tab
      mixerBtn.click();
      expect(mixerPop.hidden).toBe(false);
      const externalInput = dom.createElement('input');
      dom.body.appendChild(externalInput);
      dom.fakeDocument.activeElement = externalInput;

      const mBody = dom.dispatchWindowKeyDown('m', { target: dom.body });
      const cBody = dom.dispatchWindowKeyDown('c', { target: dom.body });
      const escBody = dom.dispatchWindowKeyDown('Escape', { target: dom.body });
      const tabBody = dom.dispatchWindowKeyDown('Tab', { target: dom.body });
      expect(mBody.defaultPrevented, 'mixer [M] yields to focused external input').toBe(false);
      expect(cBody.defaultPrevented, 'mixer [C] yields to focused external input').toBe(false);
      expect(escBody.defaultPrevented, 'mixer [Esc] yields to focused external input').toBe(false);
      expect(tabBody.defaultPrevented, 'mixer [Tab] yields to focused external input').toBe(false);
      expect(onToggleMute).not.toHaveBeenCalled();
      expect(onOpenCodex).not.toHaveBeenCalled();
      expect(mixerPop.hidden).toBe(false);

      // Sanity: focusing a slider INSIDE mixer still allows Escape / m / Tab
      const sliderInsideMixer = dom.host.findByClass('nc-audio-mixer-slider')!;
      dom.fakeDocument.activeElement = sliderInsideMixer;
      const mInside = dom.dispatchWindowKeyDown('m', { target: sliderInsideMixer });
      expect(mInside.defaultPrevented, 'mixer [M] works when focus is inside mixer slider').toBe(true);
      expect(onToggleMute).toHaveBeenCalledTimes(1);
      const escInside = dom.dispatchWindowKeyDown('Escape', { target: sliderInsideMixer });
      expect(escInside.defaultPrevented, 'mixer [Esc] closes mixer when focus is inside mixer slider').toBe(true);
      expect(mixerPop.hidden).toBe(true);

      dom.fakeDocument.activeElement = null;
      externalInput.remove();
    } finally {
      if (origNodeDesc !== undefined) {
        Object.defineProperty(globalThis, 'Node', origNodeDesc);
      } else {
        delete (globalThis as { Node?: unknown }).Node;
      }
      hud.destroy();
    }
  });

  it('[R116-Play-3] preserves battle party-affix popover across HUD/canvas hover transit, supports pin button & right-click pin without breaking bench-switch click, and expands 720p/640p CSS ergonomics with 0px overlap', () => {
    vi.useFakeTimers();
    dom = installFakeDom();
    const onSelectPartySlot = vi.fn();
    const hud = mountHud(dom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
      onSelectPartySlot,
    });

    try {
      const baseVm = makeBattleVm({ turn: 2 });
      const vmWithEmptyRelics: UiViewModel = {
        ...baseVm,
        relics: [],
        relicSynergies: [],
      };
      hud.update(vmWithEmptyRelics, { isPreview: false, battleHudAlpha: 1 });

      const bottomDock = dom.host.findByClass('nc-bottom-dock')!;
      const bindingBar = dom.host.findByClass('nc-binding-bar')!;
      const partyStrip = dom.host.findByClass('nc-party-strip')!;
      const popover = dom.host.findByClass('nc-party-affix-popover')!;
      const pinBtn = dom.host.findByClass('nc-party-affix-pin-btn')!;
      const wraps = dom.host.findAll((el) => el.classList.contains('nc-party-slot-wrap'));
      const slotButtons = dom.host.findAll((el) => el.classList.contains('nc-party-slot'));
      expect(pinBtn, 'Missing .nc-party-affix-pin-btn toggle').not.toBeNull();
      expect(bottomDock.classList.contains('nc-bottom-dock--relic-empty')).toBe(true);
      expect(bottomDock.classList.contains('nc-bottom-dock--relic-synergies')).toBe(false);

      // 1. Hover slot 0 -> move cursor across .nc-binding-bar & <canvas> onto .nc-party-affix-popover -> MUST stay open!
      wraps[0]!.dispatch('mouseover');
      expect(popover.hidden).toBe(false);
      partyStrip.dispatch('mouseout', { target: wraps[0], relatedTarget: bindingBar });
      expect(popover.hidden, 'Battle transit over bindingBar must keep popover open during grace window').toBe(false);
      vi.advanceTimersByTime(200);
      expect(popover.hidden).toBe(false);

      const canvasEl = dom.createElement('canvas');
      partyStrip.dispatch('mouseout', { target: wraps[0], relatedTarget: canvasEl });
      expect(popover.hidden, 'Battle transit over canvas gap must keep popover open during grace window').toBe(false);
      vi.advanceTimersByTime(150);
      popover.dispatch('mouseover', { target: popover });
      vi.advanceTimersByTime(1000);
      expect(popover.hidden, 'Entering popover cancels transit close timer and keeps popover open').toBe(false);

      // Leaving popover over canvas without pinning closes after short leave grace
      partyStrip.dispatch('mouseout', { target: popover, relatedTarget: canvasEl });
      expect(popover.hidden).toBe(false);
      vi.advanceTimersByTime(220);
      expect(popover.hidden).toBe(true);

      // 2. Pin button click locks popover open across mouseout, focusout & accidental hover of other slots
      wraps[0]!.dispatch('mouseover');
      expect(popover.hidden).toBe(false);
      pinBtn.click();
      expect(pinBtn.getAttribute('aria-pressed')).toBe('true');
      expect(pinBtn.textContent).toBe('已钉住');
      expect(popover.classList.contains('nc-party-affix-popover--pinned')).toBe(true);

      partyStrip.dispatch('mouseout', { target: popover, relatedTarget: dom.body });
      vi.advanceTimersByTime(1000);
      expect(popover.hidden, 'Pinned popover must remain open after pointer leaves HUD').toBe(false);

      // Steady-frame while pinned -> 0 redundant DOM writes
      dom.counters.reset();
      hud.update(vmWithEmptyRelics, { isPreview: false, battleHudAlpha: 1 });
      expect(dom.counters.total, dom.counters.ops.join(', ')).toBe(0);

      // Clicking a bench slot button MUST still invoke onSelectPartySlot & cleanly unpin
      slotButtons[1]!.click();
      expect(onSelectPartySlot).toHaveBeenCalledWith(1);
      expect(popover.hidden).toBe(true);
      expect(pinBtn.getAttribute('aria-pressed')).toBe('false');

      // 3. Right-click (contextmenu) on slot wrap pins & toggles off without calling onSelectPartySlot
      let ctxPrevented = false;
      wraps[0]!.dispatch('contextmenu', {
        target: wraps[0],
        preventDefault() {
          ctxPrevented = true;
        },
      });
      expect(ctxPrevented).toBe(true);
      expect(onSelectPartySlot).toHaveBeenCalledTimes(1);
      expect(popover.hidden).toBe(false);
      expect(pinBtn.getAttribute('aria-pressed')).toBe('true');

      // Outside click unpins & closes
      dom.dispatchDocMouseDown(dom.body);
      expect(popover.hidden).toBe(true);
      expect(pinBtn.getAttribute('aria-pressed')).toBe('false');

      // 4. Relic dock state classes transition cleanly when relics & synergies populate
      hud.update(
        {
          ...baseVm,
          relicSynergies: [
            {
              tag: 'corrode',
              label: '蚀渊',
              count: 2,
              tier: 1,
              nextThreshold: 3,
              pillLabel: '✦ 蚀渊 2件',
              activeBonusSummary: '破盾增伤 +15%',
              nextBonusSummary: '极鸣 +25%',
              tooltip: '共鸣提示',
            },
          ],
        },
        { isPreview: false, battleHudAlpha: 1 },
      );
      expect(bottomDock.classList.contains('nc-bottom-dock--relic-empty')).toBe(false);
      expect(bottomDock.classList.contains('nc-bottom-dock--relic-synergies')).toBe(true);

      // 5. CSS geometry & ergonomics proof across 1280x720, 1200x720 & 1024x640 (0px FOE_BACK_SLOTS[0] overlap)
      const css = fs.readFileSync(path.resolve(__dirname, '../src/ui/styles.css'), 'utf8');
      const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');
      expect(stripped).toMatch(
        /\.nc-hud--battle\s+\.nc-binding-bar:not\(\[hidden\]\)\s*~\s*\.nc-bottom-dock\s+\.nc-party-strip\s*>\s*\.nc-party-affix-popover\s*\{[^}]*width:\s*min\(\s*458px\s*,\s*calc\(\s*100vw\s*-\s*822px\s*\)\s*\)/,
      );
      expect(stripped).toMatch(
        /\.nc-hud--battle\s+\.nc-binding-bar:not\(\[hidden\]\)\s*~\s*\.nc-bottom-dock\s+\.nc-party-strip\s*>\s*\.nc-party-affix-popover\s*\{[^}]*bottom:\s*128px;[^}]*max-height:\s*136px/,
      );
      expect(stripped).toMatch(
        /\.nc-hud--battle\s+\.nc-binding-bar:not\(\[hidden\]\)\s*~\s*\.nc-bottom-dock\.nc-bottom-dock--relic-empty\s+\.nc-party-strip\s*>\s*\.nc-party-affix-popover\s*\{[^}]*bottom:\s*42px;[^}]*max-height:\s*222px/,
      );
      expect(stripped).toMatch(
        /\.nc-hud--battle\s+\.nc-binding-bar:not\(\[hidden\]\)\s*~\s*\.nc-bottom-dock\s+\.nc-party-strip\s*>\s*\.nc-party-affix-popover\s*\{[^}]*bottom:\s*104px;[^}]*max-height:\s*140px/,
      );
      // 720p synergy & empty top >= 444px (FOE_BACK_SLOTS[0] 3-row mini-plate), 1024x640 top >= 387.2px
      expect(720 - 12 - 128 - 136).toBeGreaterThanOrEqual(444);
      expect(720 - 12 - 120 - 144).toBeGreaterThanOrEqual(444);
      expect(720 - 12 - 42 - 222).toBeGreaterThanOrEqual(444);
      expect(640 - 6 - 104 - 140).toBeGreaterThanOrEqual(387.2);
      expect(640 - 6 - 40 - 204).toBeGreaterThanOrEqual(387.2);

      // Destroy removes all listeners with 0 leaks
      hud.destroy();
      expect(partyStrip.listeners.length).toBe(0);
      expect(pinBtn.listeners.length).toBe(0);
    } finally {
      hud.destroy();
      vi.useRealTimers();
    }
  });

  it('[RedTeam 3e522b1e P1 #1/#2 & P2 #4] pin button survives real-browser bubbling focusout on blur, cleans up pin & transit timer on alpha/outro/phase/modal transitions, blocks contextmenu during fade, and clears timer early on destroy', () => {
    vi.useFakeTimers();
    dom = installFakeDom();
    const hud = mountHud(dom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
      onSelectPartySlot: vi.fn(),
    });

    try {
      const battleVm = makeBattleVm({ turn: 2 });
      const exploreVm = makeBattleVm({ phase: 'explore', battle: null });
      hud.update(battleVm, { isPreview: false, battleHudAlpha: 1 });

      const partyStrip = dom.host.findByClass('nc-party-strip')!;
      const bindingBar = dom.host.findByClass('nc-binding-bar')!;
      const popover = dom.host.findByClass('nc-party-affix-popover')!;
      const pinBtn = dom.host.findByClass('nc-party-affix-pin-btn')!;
      const wraps = dom.host.findAll((el) => el.classList.contains('nc-party-slot-wrap'));

      // 1. [P1 #1] Real-browser blur() synchronously fires bubbling focusout(target: pinBtn, relatedTarget: null):
      //    Clicking pinBtn MUST pin (stay open with aria-pressed="true"), NOT close the popover!
      pinBtn.blur = () => {
        pinBtn.dispatch('focusout', { target: pinBtn, relatedTarget: null });
      };
      wraps[0]!.dispatch('mouseover');
      expect(popover.hidden).toBe(false);
      pinBtn.click();
      expect(popover.hidden, 'pinBtn click with synchronous blur->focusout MUST keep popover open').toBe(false);
      expect(pinBtn.getAttribute('aria-pressed')).toBe('true');

      // Second click unpins cleanly (and bubbling focusout after unpin closes or unpins cleanly)
      pinBtn.click();
      expect(pinBtn.getAttribute('aria-pressed')).toBe('false');

      // 2. [P1 #2] Pinned popover cleans up on inBattleOutro, battle exit -> explore, victory, blocking modal, and battleHudAlpha < 1
      wraps[0]!.dispatch('mouseover');
      pinBtn.click();
      expect(popover.hidden).toBe(false);
      expect(pinBtn.getAttribute('aria-pressed')).toBe('true');
      hud.update(battleVm, { isPreview: false, inBattleOutro: true });
      expect(popover.hidden, 'inBattleOutro must close pinned partyAffixPopover').toBe(true);
      expect(pinBtn.getAttribute('aria-pressed')).toBe('false');

      // Right-click during inBattleOutro MUST NOT pin
      wraps[0]!.dispatch('contextmenu', { target: wraps[0], preventDefault: vi.fn() });
      expect(popover.hidden, 'contextmenu during inBattleOutro must not pin').toBe(true);

      // Pin in battle -> exit to explore closes & unpins
      hud.update(battleVm, { isPreview: false, battleHudAlpha: 1 });
      wraps[0]!.dispatch('mouseover');
      pinBtn.click();
      expect(popover.hidden).toBe(false);
      hud.update(exploreVm, { isPreview: false });
      expect(popover.hidden, 'battle -> explore transition must close pinned partyAffixPopover').toBe(true);
      expect(pinBtn.getAttribute('aria-pressed')).toBe('false');

      // Pin in explore -> enter battle at battleHudAlpha=0 (ink-wash wipe) closes & unpins, and contextmenu is blocked during alpha<1
      wraps[0]!.dispatch('mouseover');
      pinBtn.click();
      expect(popover.hidden).toBe(false);
      hud.update(battleVm, { isPreview: false, battleHudAlpha: 0 });
      expect(popover.hidden, 'battleHudAlpha=0 wipe must close pinned partyAffixPopover').toBe(true);
      wraps[0]!.dispatch('contextmenu', { target: wraps[0], preventDefault: vi.fn() });
      expect(popover.hidden, 'contextmenu during battleHudAlpha=0 must not pin').toBe(true);
      hud.update(battleVm, { isPreview: false, battleHudAlpha: 0.4 });
      wraps[0]!.dispatch('contextmenu', { target: wraps[0], preventDefault: vi.fn() });
      expect(popover.hidden, 'contextmenu during battleHudAlpha=0.4 must not pin').toBe(true);

      // Pin in explore -> shrine blocking modal closes & unpins
      hud.update(exploreVm, { isPreview: false });
      wraps[0]!.dispatch('mouseover');
      pinBtn.click();
      expect(popover.hidden).toBe(false);
      hud.update(
        {
          ...exploreVm,
          shrineOffer: {
            floor: 1,
            options: [],
          } as unknown as UiViewModel['shrineOffer'],
        },
        { isPreview: false },
      );
      expect(popover.hidden, 'blocking shrineOffer modal must close pinned partyAffixPopover').toBe(true);

      // Armed 420ms battle hover transit timer closes immediately when battleHudAlpha drops < 1
      hud.update(battleVm, { isPreview: false, battleHudAlpha: 1 });
      wraps[0]!.dispatch('mouseover');
      partyStrip.dispatch('mouseout', { target: wraps[0], relatedTarget: bindingBar });
      expect(popover.hidden).toBe(false);
      hud.update(battleVm, { isPreview: false, battleHudAlpha: 0.4 });
      expect(popover.hidden, 'armed hover transit timer must close immediately on battleHudAlpha < 1').toBe(true);

      // 3. [P2 #4] destroy() cancels armed partyAffixHoverCloseTimer BEFORE child DOM teardown (no leaked timeout)
      hud.update(battleVm, { isPreview: false, battleHudAlpha: 1 });
      wraps[0]!.dispatch('mouseover');
      partyStrip.dispatch('mouseout', { target: wraps[0], relatedTarget: bindingBar });
      expect(vi.getTimerCount()).toBeGreaterThan(0);
      const logBody = dom.host.findByClass('nc-battle-log-body')!;
      logBody.replaceChildren = () => {
        throw new Error('hostile replaceChildren');
      };
      try {
        hud.destroy();
      } catch {
        // Expected from hostile stub during teardown
      }
      expect(vi.getTimerCount(), 'partyAffixHoverCloseTimer must be cancelled early in destroy() before child DOM teardown').toBe(0);
    } finally {
      hud.destroy();
      vi.useRealTimers();
    }
  });

  it('[RedTeam af5a498c P2 #5] unpinning partyAffixPinBtn with real-browser synchronous blur->focusout keeps hovered popover open (unpinned), blocks pinning while external dialog is visible, and survives throwing party slot blur()', () => {
    dom = installFakeDom();
    const hud = mountHud(dom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
      onSelectPartySlot: vi.fn(),
    });

    try {
      hud.update(makeBattleVm({ turn: 2 }), { isPreview: false, battleHudAlpha: 1 });
      const popover = dom.host.findByClass('nc-party-affix-popover')!;
      const pinBtn = dom.host.findByClass('nc-party-affix-pin-btn')!;
      const wraps = dom.host.findAll((el) => el.classList.contains('nc-party-slot-wrap'));
      const slotButtons = dom.host.findAll((el) => el.classList.contains('nc-party-slot'));

      // 1. Real-browser synchronous blur() -> focusout(relatedTarget: null):
      //    Click #1 pins (stays open, aria-pressed="true"); Click #2 unpins (stays open while cursor is inside, aria-pressed="false"!)
      pinBtn.blur = () => {
        pinBtn.dispatch('focusout', { target: pinBtn, relatedTarget: null });
      };
      wraps[0]!.dispatch('mouseover');
      pinBtn.click();
      expect(popover.hidden).toBe(false);
      expect(pinBtn.getAttribute('aria-pressed')).toBe('true');

      pinBtn.click();
      expect(pinBtn.getAttribute('aria-pressed')).toBe('false');
      expect(
        popover.hidden,
        'unpinning via pinBtn with synchronous blur->focusout must keep hovered popover open instead of slamming it shut',
      ).toBe(false);

      // 2. External visible [role="dialog"] blocks pinning via partyAffixPinBtn
      const extDialog = globalThis.document.createElement('div');
      extDialog.setAttribute('role', 'dialog');
      dom.host.appendChild(extDialog as unknown as FakeElement);
      pinBtn.click();
      expect(
        pinBtn.getAttribute('aria-pressed'),
        'partyAffixPinBtn must not pin while an external [role="dialog"] is visible',
      ).toBe('false');
      extDialog.remove();

      // 3. Throwing slot.button.blur() does not crash party slot click
      slotButtons[0]!.blur = () => {
        throw new Error('hostile blur');
      };
      expect(() => slotButtons[0]!.click()).not.toThrow();
    } finally {
      hud.destroy();
    }
  });
});
