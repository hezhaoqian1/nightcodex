import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mountHud } from '../src/ui/hud';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type {
  BattleView,
  BindingTelemetryView,
  UiViewModel,
  UnitView,
} from '../src/ui/viewModel';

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
    throw new Error('innerHTML must never be accessed in pact popover');
  }
  public set innerHTML(_v: string) {
    throw new Error('innerHTML must never be assigned in pact popover');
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
  Object.defineProperty(globalThis, 'document', {
    value: fakeDocument,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'window', {
    value: fakeWindow,
    configurable: true,
    writable: true,
  });

  return {
    body,
    host,
    counters,
    dispatchDocumentMouseDown(target: FakeElement | null): void {
      const ev = { target };
      for (const entry of [...docListeners]) {
        if (entry.type === 'mousedown') entry.listener(ev);
      }
    },
    dispatchKeyDown(key: string): { prevented: boolean } {
      let prevented = false;
      const ev = {
        key,
        target: null,
        preventDefault() {
          prevented = true;
        },
        stopPropagation() {},
      };
      for (const entry of [...winListeners]) {
        if (entry.type === 'keydown') entry.listener(ev);
      }
      return { prevented };
    },
    restore() {
      for (const k of GLOBAL_KEYS) {
        const desc = prev.get(k);
        if (desc) Object.defineProperty(globalThis, k, desc);
        else delete (globalThis as Record<string, unknown>)[k];
      }
    },
  };
}

let activeDom: ReturnType<typeof installFakeDom> | null = null;

afterEach(() => {
  vi.useRealTimers();
  if (activeDom) {
    activeDom.restore();
    activeDom = null;
  }
});

function makeBaseBattleVm(
  bindingOverride?: Partial<BindingTelemetryView>,
  partyOverride?: readonly UnitView[],
): UiViewModel {
  const base = createPreviewViewModelSource('battle').getSnapshot();
  const baseBattle = base.battle!;
  const allies = partyOverride ?? baseBattle.allies;
  const baseBinding: BindingTelemetryView = {
    targetInstanceId: 'foe_1',
    targetSpeciesId: 'seal_inscribe',
    targetName: '铭印兽',
    targetElement: 'metal',
    targetRow: 'front',
    targetShield: 12,
    targetHp: 58,
    targetMaxHp: 96,
    chancePct: 62,
    breakdown: {
      basePct: 45,
      weaknessBonusPct: 18,
      sameClanCount: 1,
      sameClanBonusPct: 8,
      hostilityPenaltyPct: 15,
      floorHostility: 10,
      targetHostility: 20,
      relicAffixBonusPct: 6,
      relicAffixBonusDetails: ['折契灯 +14%', '薄契 -8%'],
    },
    bondConditionLabel: '击破护盾或气血 <= 60%',
    bondConditionProgress: '气血 60%',
    conditionMet: true,
    attemptsRemaining: 2,
    maxAttempts: 3,
    enrageStacks: 1,
    effectiveHostility: 30,
    pactSetupHint: '可先叠 1 层虚弱再按 [P]，预计提至 71%',
    ...bindingOverride,
  };
  const battle: BattleView = {
    ...baseBattle,
    allies,
    binding: baseBinding,
  };
  return {
    ...base,
    phase: 'battle',
    party: allies,
    battle,
  };
}

function extractMediaBody(css: string, mediaRe: RegExp, last = false): string {
  const globalRe = new RegExp(mediaRe.source, 'g');
  let targetStart = -1;
  let m: RegExpExecArray | null;
  while ((m = globalRe.exec(css)) !== null) {
    targetStart = m.index + m[0].length;
    if (!last) break;
  }
  if (targetStart < 0) return '';
  const openIdx = css.indexOf('{', targetStart);
  if (openIdx < 0) return '';
  let depth = 0;
  for (let i = openIdx; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(openIdx + 1, i);
    }
  }
  return '';
}

describe('M5-C Slice C5 — [P] Pact Binding Breakdown Popover (.nc-pact-popover)', () => {
  it('opens on pactSlot & bindingChance hover/focus (including disabled/locked pact reasons), renders exact factor math, hostility source, relic/affix details, Shift+P full-party note, and setup hint', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onAttemptPact: vi.fn(),
      onUseSkill: vi.fn(),
    });
    try {
      const vm = makeBaseBattleVm();
      hud.update(vm, { isPreview: false });

      const root = activeDom.host.findByClass('nc-hud')!;
      const pactPopover = activeDom.host.findByClass('nc-pact-popover');
      const pactSlot = activeDom.host.findByClass('nc-pact-slot')!;
      const pactBtn = activeDom.host.findByClass('nc-battle-action-btn--pact')!;
      const bindingChance = activeDom.host.findByClass('nc-binding-chance')!;

      expect(pactPopover, 'Missing .nc-pact-popover container inside .nc-binding-bar').not.toBeNull();
      expect(pactPopover!.id).toBe('nc-pact-popover');
      expect(pactPopover!.getAttribute('role')).toBe('tooltip');
      expect(pactPopover!.tabIndex).toBe(0);
      expect(pactPopover!.hidden).toBe(true);
      expect(root.classList.contains('nc-hud--pact-open')).toBe(false);

      // 1. Hover pactSlot -> opens with full factor breakdown & full-party [Shift+P] note
      pactSlot.dispatch('mouseover');
      expect(pactPopover!.hidden).toBe(false);
      expect(root.classList.contains('nc-hud--pact-open')).toBe(true);
      const txt = pactPopover!.textContent;
      expect(txt).toContain('✦ 结契预判 · 铭印兽');
      expect(txt).toContain('62%');
      expect(txt).toContain('余 2/3 次');
      expect(txt).toContain('✓ 结契条件已达成');
      expect(txt).toContain('击破护盾或气血 <= 60%');
      expect(txt).toContain('基础 45%');
      expect(txt).toContain('虚弱 +18%');
      expect(txt).toContain('同族×1 +8%');
      expect(txt).toContain('敌意 -15%');
      expect(txt).toContain('单体 20 + 本层 10');
      expect(txt).toContain('激怒×1');
      expect(txt).toContain('契修 +6%');
      expect(txt).toContain('折契灯 +14%');
      expect(txt).toContain('薄契 -8%');
      expect(txt).toContain('可先叠 1 层虚弱再按 [P]');
      expect(txt).toContain('Shift+P');
      expect(txt).not.toContain('★');
      expect(txt).not.toContain('⚠');
      expect(txt).not.toContain('掉血');

      // 2. Escape dismisses cleanly
      const esc = activeDom.dispatchKeyDown('Escape');
      expect(esc.prevented).toBe(true);
      expect(pactPopover!.hidden).toBe(true);
      expect(root.classList.contains('nc-hud--pact-open')).toBe(false);

      // 3. Locked condition_unmet: pactBtn.disabled === true, pactSlot becomes keyboard-focusable (tabIndex=0) and opens popover showing exact lock reason
      const vmUnmet = makeBaseBattleVm({
        conditionMet: false,
        chancePct: 48,
        bondConditionLabel: '击破护盾',
        bondConditionProgress: '剩余护盾 12',
      });
      hud.update(vmUnmet, { isPreview: false });
      expect(pactBtn.disabled).toBe(true);
      expect(pactSlot.tabIndex).toBe(0);
      pactSlot.focus();
      expect(pactPopover!.hidden).toBe(false);
      expect(pactPopover!.textContent).toContain('✕ 未满足结契条件');
      expect(pactPopover!.textContent).toContain('击破护盾');
      expect(pactPopover!.textContent).toContain('剩余护盾 12');

      // 4. Exhausted attempts lock reason takes precedence
      const vmExhausted = makeBaseBattleVm({
        conditionMet: true,
        attemptsRemaining: 0,
        maxAttempts: 3,
      });
      hud.update(vmExhausted, { isPreview: false });
      expect(pactPopover!.textContent).toContain('本战结契次数已耗尽');
      expect(pactPopover!.textContent).toContain('0/3');

      // 5. Fainted active ally lock reason
      const faintedParty = vm.party.map((u, idx) => (idx === 0 ? { ...u, hp: 0 } : u));
      const vmFainted = makeBaseBattleVm({ conditionMet: true, attemptsRemaining: 2 }, faintedParty);
      hud.update(vmFainted, { isPreview: false });
      expect(pactPopover!.textContent).toContain('主战已倒下');

      // 6. Hovering .nc-binding-chance also opens pactPopover
      activeDom.dispatchKeyDown('Escape');
      expect(pactPopover!.hidden).toBe(true);
      bindingChance.dispatch('mouseover');
      expect(pactPopover!.hidden).toBe(false);

      // 7. Audit 5640f7dd P1-2 & P2: lock-state parity with pactBtn when bondConditionLabel is empty or maxAttempts is undefined, plus battle.enemyEnrageStacks parity
      const vmUnmetNoLabel = makeBaseBattleVm({
        conditionMet: false,
        bondConditionLabel: '',
        bondConditionProgress: '0/1',
        attemptsRemaining: 2,
        maxAttempts: 3,
      });
      hud.update(vmUnmetNoLabel, { isPreview: false });
      expect(pactBtn.disabled).toBe(true);
      expect(pactPopover!.textContent).toContain('✕ 未满足结契条件：请先达成目标结契条件（0/1）');
      expect(pactPopover!.textContent).not.toContain('可立即按 [P]');
      expect(pactPopover!.findByClass('nc-pact-pop-status--locked')).not.toBeNull();

      const vmExhaustedNoMax = makeBaseBattleVm({
        conditionMet: true,
        attemptsRemaining: 0,
        maxAttempts: undefined,
      });
      hud.update(vmExhaustedNoMax, { isPreview: false });
      expect(pactBtn.disabled).toBe(true);
      expect(pactPopover!.textContent).toContain('✕ 本战结契次数已耗尽');
      expect(pactPopover!.textContent).not.toContain('可立即按 [P]');
      expect(pactPopover!.findByClass('nc-pact-pop-status--locked')).not.toBeNull();
      expect(pactPopover!.findByClass('nc-pact-pop-attempts')!.hidden).toBe(true);

      const vmBattleEnrage = makeBaseBattleVm({
        conditionMet: true,
        attemptsRemaining: 2,
        maxAttempts: 3,
        enrageStacks: undefined,
      });
      const vmBattleEnrageOnly: UiViewModel = {
        ...vmBattleEnrage,
        battle: {
          ...vmBattleEnrage.battle!,
          enemyEnrageStacks: 2,
        },
      };
      hud.update(vmBattleEnrageOnly, { isPreview: false });
      expect(pactPopover!.textContent).toContain('激怒×2');
    } finally {
      hud.destroy();
    }
  });

  it('decouples pactPopoverHovered and pactPopoverFocused, preserves 160ms hover bridge, enforces 6-way mutual exclusion, guards battleHudAlpha < 1, and closes on pact click', () => {
    vi.useFakeTimers();
    activeDom = installFakeDom();
    const onAttemptPact = vi.fn();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onAttemptPact,
      onUseSkill: vi.fn(),
    });
    try {
      const vm = makeBaseBattleVm();
      hud.update(vm, { isPreview: false });

      const pactPopover = activeDom.host.findByClass('nc-pact-popover')!;
      const pactSlot = activeDom.host.findByClass('nc-pact-slot')!;
      const pactBtn = activeDom.host.findByClass('nc-battle-action-btn--pact')!;
      const skillSlot0 = activeDom.host.findAllByClass('nc-skill-slot')[0]!;
      const skillPopover = activeDom.host.findByClass('nc-skill-popover')!;
      const targetBtn = activeDom.host.findByClass('nc-target-inspect-btn')!;
      const targetPopover = activeDom.host.findByClass('nc-target-popover')!;
      const logBtn = activeDom.host.findByClass('nc-battle-log-btn')!;
      const logDrawer = activeDom.host.findByClass('nc-battle-log-drawer')!;
      const partyBtn0 = activeDom.host.findAllByClass('nc-party-slot')[0]!;
      const partyPopover = activeDom.host.findByClass('nc-party-affix-popover')!;
      const relicBtn = activeDom.host.findByClass('nc-relic-slot');
      const relicPopover = activeDom.host.findByClass('nc-relic-popover')!;

      // A. Pointer leave MUST NOT close a keyboard-focused pactPopover
      pactBtn.focus();
      expect(pactPopover.hidden).toBe(false);
      pactSlot.dispatch('mouseover');
      pactSlot.dispatch('mouseout', { relatedTarget: null });
      vi.advanceTimersByTime(200);
      expect(pactPopover.hidden).toBe(false);

      // B. Focusout MUST NOT close an actively hovered pactPopover
      pactSlot.dispatch('mouseover');
      pactBtn.dispatch('focusout', { relatedTarget: null });
      expect(pactPopover.hidden).toBe(false);

      // C. 160ms hover bridge into pactPopover keeps it open; leaving outside closes after 160ms
      pactSlot.dispatch('mouseout', { relatedTarget: null });
      vi.advanceTimersByTime(100);
      pactPopover.dispatch('mouseover');
      vi.advanceTimersByTime(200);
      expect(pactPopover.hidden).toBe(false);
      pactPopover.dispatch('mouseout', { relatedTarget: null });
      vi.advanceTimersByTime(200);
      expect(pactPopover.hidden).toBe(true);

      // D. 6-way bidirectional mutual exclusion
      pactSlot.dispatch('mouseover');
      expect(pactPopover.hidden).toBe(false);

      skillSlot0.dispatch('mouseover');
      expect(skillPopover.hidden).toBe(false);
      expect(pactPopover.hidden).toBe(true);

      pactSlot.dispatch('mouseover');
      expect(pactPopover.hidden).toBe(false);
      expect(skillPopover.hidden).toBe(true);

      targetBtn.click();
      expect(targetPopover.hidden).toBe(false);
      expect(pactPopover.hidden).toBe(true);

      pactSlot.dispatch('mouseover');
      expect(pactPopover.hidden).toBe(false);
      expect(targetPopover.hidden).toBe(true);

      logBtn.click();
      expect(logDrawer.hidden).toBe(false);
      expect(pactPopover.hidden).toBe(true);

      pactSlot.dispatch('mouseover');
      expect(pactPopover.hidden).toBe(false);
      expect(logDrawer.hidden).toBe(true);

      partyBtn0.dispatch('mouseover');
      expect(partyPopover.hidden).toBe(false);
      expect(pactPopover.hidden).toBe(true);

      pactSlot.dispatch('mouseover');
      expect(pactPopover.hidden).toBe(false);
      expect(partyPopover.hidden).toBe(true);

      expect(relicBtn, 'Expected relic slot button for 6-way mutual exclusion check').not.toBeNull();
      relicBtn!.click();
      expect(relicPopover.hidden).toBe(false);
      expect(pactPopover.hidden).toBe(true);
      pactSlot.dispatch('mouseover');
      expect(pactPopover.hidden).toBe(false);
      expect(relicPopover.hidden).toBe(true);

      // D2. Outside mousedown closes keyboard-focused / hovered pactPopover; inside mousedown keeps it open
      pactBtn.focus();
      expect(pactPopover.hidden).toBe(false);
      expect(activeDom.host.findByClass('nc-hud')!.classList.contains('nc-hud--pact-open')).toBe(true);
      activeDom.dispatchDocumentMouseDown(pactPopover);
      expect(pactPopover.hidden).toBe(false);
      activeDom.dispatchDocumentMouseDown(activeDom.host.findByClass('nc-binding-chance')!);
      expect(pactPopover.hidden).toBe(false);
      activeDom.dispatchDocumentMouseDown(activeDom.body);
      expect(pactPopover.hidden).toBe(true);
      expect(activeDom.host.findByClass('nc-hud')!.classList.contains('nc-hud--pact-open')).toBe(false);

      // E. Clicking [P] closes pactPopover and fires onAttemptPact
      pactBtn.click();
      expect(onAttemptPact).toHaveBeenCalledTimes(1);
      expect(pactPopover.hidden).toBe(true);

      // F. battleHudAlpha < 1 blocks opening and closes if open
      pactSlot.dispatch('mouseover');
      expect(pactPopover.hidden).toBe(false);
      hud.setBattleHudAlpha?.(0.5);
      expect(pactPopover.hidden).toBe(true);
      pactSlot.dispatch('mouseover');
      expect(pactPopover.hidden).toBe(true);
      hud.setBattleHudAlpha?.(1);
      pactSlot.dispatch('mouseover');
      expect(pactPopover.hidden).toBe(false);

      // G. Exiting battle auto-closes
      hud.update({ ...vm, phase: 'explore', battle: null }, { isPreview: false });
      expect(pactPopover.hidden).toBe(true);
    } finally {
      hud.destroy();
    }
  });

  it('live-refreshes on binding changes, performs strictly 0 DOM writes on steady frames, defends XSS/NaN/malformed inputs, and cleans up all listeners on destroy', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onAttemptPact: vi.fn(),
      onUseSkill: vi.fn(),
    });
    try {
      const vm = makeBaseBattleVm();
      hud.update(vm, { isPreview: false });

      const pactPopover = activeDom.host.findByClass('nc-pact-popover')!;
      const pactSlot = activeDom.host.findByClass('nc-pact-slot')!;
      const bindingChance = activeDom.host.findByClass('nc-binding-chance')!;

      // Steady frame while hidden -> 0 DOM writes
      activeDom.counters.reset();
      hud.update(vm, { isPreview: false });
      expect(activeDom.counters.total, `Unexpected hidden steady-frame DOM writes: ${activeDom.counters.ops.join(', ')}`).toBe(0);

      // Open -> steady frame while open -> 0 DOM writes (and memo fast-path skips recomputation)
      pactSlot.dispatch('mouseover');
      expect(pactPopover.hidden).toBe(false);
      activeDom.counters.reset();
      hud.update(vm, { isPreview: false });
      expect(activeDom.counters.total, `Unexpected open steady-frame DOM writes: ${activeDom.counters.ops.join(', ')}`).toBe(0);

      // Same binding ref with updated battle.enemyEnrageStacks invalidates memo and live-refreshes
      const vmUpdatedBattleEnrage: UiViewModel = {
        ...vm,
        battle: {
          ...vm.battle!,
          enemyEnrageStacks: 4,
        },
      };
      hud.update(vmUpdatedBattleEnrage, { isPreview: false });
      expect(pactPopover.textContent).toContain('激怒×4');

      // Live refresh when chance/target changes
      hud.update(
        makeBaseBattleVm({
          targetName: '漆印兽',
          chancePct: 79,
          breakdown: {
            basePct: 50,
            weaknessBonusPct: 27,
            sameClanCount: 1,
            sameClanBonusPct: 8,
            hostilityPenaltyPct: 6,
          },
        }),
        { isPreview: false },
      );
      expect(pactPopover.textContent).toContain('✦ 结契预判 · 漆印兽');
      expect(pactPopover.textContent).toContain('79%');
      expect(pactPopover.textContent).toContain('虚弱 +27%');

      // XSS + NaN/Infinity/malformed safety (throwing innerHTML enforced by FakeElement)
      const malformedVm = makeBaseBattleVm({
        targetName: '<img src=x onerror=alert(1)>',
        chancePct: Number.NaN,
        attemptsRemaining: Number.POSITIVE_INFINITY,
        maxAttempts: Number.NaN,
        enrageStacks: Number.NaN,
        effectiveHostility: Number.NaN,
        bondConditionLabel: '<script>evil()</script>',
        bondConditionProgress: null,
        pactSetupHint: '<svg onload=boom>',
        breakdown: {
          basePct: Number.NaN,
          weaknessBonusPct: Number.POSITIVE_INFINITY,
          sameClanCount: Number.NaN,
          sameClanBonusPct: Number.NaN,
          hostilityPenaltyPct: Number.NaN,
          floorHostility: Number.NaN,
          targetHostility: Number.NaN,
          relicAffixBonusPct: Number.NaN,
          relicAffixBonusDetails: [null as unknown as string, '<b>遗物</b> +5%'],
        },
      });
      expect(() => hud.update(malformedVm, { isPreview: false })).not.toThrow();
      const malTxt = pactPopover.textContent;
      expect(malTxt).toContain('<img src=x onerror=alert(1)>');
      expect(malTxt).toContain('<script>evil()</script>');
      expect(malTxt).not.toContain('NaN');
      expect(malTxt).not.toContain('Infinity');

      // Audit 4f88159d [P1 #1]: missing/null binding.breakdown must NOT throw in renderBinding,
      // hides main factor chips, and omits .nc-pact-pop-factors instead of fabricating +0%/-0% chips
      const partialNoBreakdownVm = makeBaseBattleVm({
        chancePct: 68,
        enrageStacks: 2,
        breakdown: undefined as unknown as BindingTelemetryView['breakdown'],
      });
      expect(() => hud.update(partialNoBreakdownVm, { isPreview: false })).not.toThrow();
      expect(pactPopover.hidden).toBe(false);
      expect(pactPopover.textContent).toContain('68%');
      expect(pactPopover.findByClass('nc-pact-pop-factors')).toBeNull();
      expect(pactPopover.textContent).not.toContain('虚弱 +0%');
      expect(pactPopover.textContent).not.toContain('同族×0');
      expect(pactPopover.textContent).not.toContain('敌意 -0%');
      expect(pactPopover.textContent).toContain('激怒×2');
      // Restoring a valid breakdown re-shows factor chips cleanly
      hud.update(vm, { isPreview: false });
      expect(pactPopover.findByClass('nc-pact-pop-factors')).not.toBeNull();
      expect(pactPopover.textContent).toContain('基础 45%');

      // destroy() cleans up 100% of listeners
      hud.destroy();
      expect(pactSlot.listeners).toHaveLength(0);
      expect(bindingChance.listeners).toHaveLength(0);
      expect(pactPopover.listeners).toHaveLength(0);
    } finally {
      hud.destroy();
    }
  });

  it('enforces styles.css responsive right-bay docking across 1280x720, 1200x720, 1024x640, <=960px fold-back, coach-strip suppression, and zero #FFF/#000', () => {
    const css = fs.readFileSync(path.resolve(__dirname, '../src/ui/styles.css'), 'utf8');
    const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');

    // Base .nc-pact-popover rule
    const baseMatch = /(?:^|\})\s*\.nc-pact-popover\s*\{([^}]*)\}/.exec(stripped);
    expect(baseMatch, 'Missing base .nc-pact-popover rule in styles.css').not.toBeNull();
    expect(baseMatch![1]).toMatch(/left:\s*calc\(\s*100%\s*\+\s*12px\s*\)/);
    expect(baseMatch![1]).toMatch(/bottom:\s*0/);
    const baseMh = /max-height:\s*(\d+)px/.exec(baseMatch![1]!);
    expect(baseMh).not.toBeNull();
    expect(Number(baseMh![1])).toBeLessThanOrEqual(164);

    // focus-visible outline
    expect(stripped).toMatch(/\.nc-pact-popover:focus-visible\s*\{[^}]*outline:/);

    // Coach-strip suppression when pact popover is open
    expect(stripped).toMatch(
      /\.nc-hud--pact-open\s+\.nc-coach-strip--battle[^{]*\{[^}]*visibility:\s*hidden/,
    );

    // <=780h max-height <= 164px
    const block780 = extractMediaBody(stripped, /@media\s*\(\s*max-height:\s*780px\s*\)/);
    const mh780 = /\.nc-pact-popover\s*\{[^}]*max-height:\s*(\d+)px/.exec(block780);
    expect(mh780, 'Missing <=780px max-height cap for .nc-pact-popover').not.toBeNull();
    expect(Number(mh780![1])).toBeLessThanOrEqual(164);

    // 1121-1220px right-bay dock
    const block1220 = extractMediaBody(stripped, /@media\s*\(\s*max-width:\s*1220px\s*\)/);
    const pact1220 = /\.nc-pact-popover\s*\{([^}]*)\}/.exec(block1220);
    expect(pact1220, 'Missing .nc-pact-popover rule inside @media (max-width: 1220px)').not.toBeNull();
    expect(pact1220![1]).toMatch(/left:\s*calc\(\s*100%\s*\+\s*12px\s*\)/);
    expect(pact1220![1]).toMatch(/right:\s*auto/);
    expect(pact1220![1]).toMatch(/bottom:\s*0(?:\s*;|\s*$)/);
    expect(pact1220![1]).toMatch(/width:\s*min\(\s*380px\s*,\s*calc\(\s*100vw\s*-\s*822px\s*\)\s*\)/);

    // 961-1120px right-bay dock
    const block1024 = extractMediaBody(
      stripped,
      /@media\s*\(\s*min-width:\s*961px\s*\)\s*and\s*\(\s*max-width:\s*1120px\s*\)/,
    );
    const pact1024 = /\.nc-binding-bar\s*>\s*\.nc-pact-popover\s*\{([^}]*)\}/.exec(block1024);
    expect(pact1024, 'Missing 961-1120px rule for .nc-binding-bar > .nc-pact-popover').not.toBeNull();
    expect(pact1024![1]).toMatch(/left:\s*calc\(\s*100%\s*\+\s*8px\s*\)/);
    expect(pact1024![1]).toMatch(/bottom:\s*0/);

    // <=680h max-height <= 118px
    const block680 = extractMediaBody(stripped, /@media\s*\(\s*max-height:\s*680px\s*\)/, true);
    const mh680 = /\.nc-pact-popover\s*\{[^}]*max-height:\s*(\d+)px/.exec(block680);
    expect(mh680, 'Missing <=680px max-height cap for .nc-pact-popover').not.toBeNull();
    expect(Number(mh680![1])).toBeLessThanOrEqual(118);

    // <=960px fold-back
    const block960 = extractMediaBody(stripped, /@media\s*\(\s*max-width:\s*960px\s*\)/, true);
    expect(block960).toMatch(/\.nc-pact-popover[^{]*\{[^}]*left:\s*0/);
    expect(block960).toMatch(/\.nc-pact-popover[^{]*\{[^}]*bottom:\s*calc\(\s*100%\s*\+\s*8px\s*\)/);
    expect(block960).toMatch(/\.nc-pact-popover[^{]*\{[^}]*width:\s*min\(\s*368px\s*,\s*100%\s*\)/);

    // Zero pure black/white hex across all pact popover rules
    const pactCssMatches = stripped.match(/\.nc-pact-pop[^{]*\{[^}]*\}/g) ?? [];
    expect(pactCssMatches.length).toBeGreaterThan(0);
    for (const rule of pactCssMatches) {
      expect(rule.toLowerCase()).not.toContain('#ffffff');
      expect(rule.toLowerCase()).not.toContain('#000000');
    }
  });
});
