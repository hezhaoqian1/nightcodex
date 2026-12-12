import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mountHud } from '../src/ui/hud';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { BattleView, SkillSlotView, UiViewModel } from '../src/ui/viewModel';

// =============================================================================
// Instrumented Headless DOM Harness (strict zero-innerHTML + mutation counter)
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
    throw new Error('innerHTML must never be accessed in skill popover');
  }
  public set innerHTML(_v: string) {
    throw new Error('innerHTML must never be assigned in skill popover');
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

  public addEventListener(type: string, listener: (event: unknown) => void, capture = false): void {
    this.listeners.push({ type, listener, capture: Boolean(capture) });
  }

  public removeEventListener(type: string, listener: (event: unknown) => void, capture = false): void {
    const cap = Boolean(capture);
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

  const fakeDocument = {
    activeElement: null as FakeElement | null,
    createElement(tag: string): FakeElement {
      return tag.toLowerCase() === 'button'
        ? new FakeButtonElement(counters)
        : new FakeElement(tag, counters);
    },
    addEventListener() {},
    removeEventListener() {},
    querySelectorAll(selector: string): FakeElement[] {
      return body.findAll((el) => matchesSimpleSelector(el, selector));
    },
  };

  const fakeWindow = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener() {},
    removeEventListener() {},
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
    restore() {
      for (const k of GLOBAL_KEYS) {
        const desc = prev.get(k);
        if (desc) Object.defineProperty(globalThis, k, desc);
        else Reflect.deleteProperty(globalThis, k);
      }
    },
  };
}

function makeBattleVm(
  activeSkills: readonly SkillSlotView[],
  battleOverrides: Partial<BattleView> = {},
): UiViewModel {
  const base = createPreviewViewModelSource('battle').getSnapshot();
  return {
    ...base,
    phase: 'battle',
    battle: {
      ...base.battle!,
      activeSkills,
      ...battleOverrides,
    },
  };
}

function hexToRelativeLuminance(hex: string): number {
  const clean = hex.replace('#', '');
  const r = Number.parseInt(clean.slice(0, 2), 16) / 255;
  const g = Number.parseInt(clean.slice(2, 4), 16) / 255;
  const b = Number.parseInt(clean.slice(4, 6), 16) / 255;
  const toLin = (c: number): number =>
    c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  return 0.2126 * toLin(r) + 0.7152 * toLin(g) + 0.0722 * toLin(b);
}

function contrastRatio(hexA: string, hexB: string): number {
  const lA = hexToRelativeLuminance(hexA);
  const lB = hexToRelativeLuminance(hexB);
  const hi = Math.max(lA, lB);
  const lo = Math.min(lA, lB);
  return (hi + 0.05) / (lo + 0.05);
}

function extractMediaBody(css: string, headerRe: RegExp, last = false): string {
  const flags = headerRe.flags.includes('g') ? headerRe.flags : `${headerRe.flags}g`;
  const re = new RegExp(headerRe.source, flags);
  let result = '';
  let match: RegExpExecArray | null;
  while ((match = re.exec(css)) !== null) {
    const open = css.indexOf('{', match.index);
    if (open < 0) continue;
    let depth = 0;
    for (let i = open; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') {
        depth -= 1;
        if (depth === 0) {
          result = css.slice(open + 1, i);
          break;
        }
      }
    }
    if (!last && result.length > 0) return result;
  }
  return result;
}

// =============================================================================
// M5-C Slice C1-B: Skill Popover Specific Interrupt Reason Badge Tests
// =============================================================================

describe('M5-C Slice C1-B — Skill Popover Specific Interrupt Reason Badge', () => {
  let dom: ReturnType<typeof installFakeDom> | null = null;

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    dom?.restore();
    dom = null;
  });

  it('renders .nc-skill-pop-badge--interrupt with exact ✦ reason text, falls back to ✦ 可打断 when reason missing, and omits badge when interruptsBossCharge is false', () => {
    dom = installFakeDom();
    const hud = mountHud(dom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });

    try {
      const skills: readonly SkillSlotView[] = [
        {
          id: 'ember_mid',
          skillIndex: 0,
          keyHint: 'J',
          name: '炽焰压制',
          costTag: '充能1',
          castable: true,
          description: '消耗充能施加虚弱并击破护盾。',
          interruptsBossCharge: true,
          interruptReason: '破盾打断',
        },
        {
          id: 'ember_burst',
          skillIndex: 1,
          keyHint: 'K',
          name: '烛烬焚夜',
          costTag: '血20%',
          castable: true,
          description: '高阶燃烧技。',
          interruptsBossCharge: true,
          // Missing interruptReason -> must fall back to ✦ 可打断
        },
        {
          id: 'ember_basic',
          skillIndex: 2,
          keyHint: 'L',
          name: '火爪',
          costTag: null,
          castable: true,
          description: '基础火行攻击。',
          interruptsBossCharge: false,
          interruptReason: '克制打断', // Stale reason while interruptsBossCharge is false -> MUST NOT render
        },
      ];

      hud.update(makeBattleVm(skills), { isPreview: false });

      const popover = dom.host.findByClass('nc-skill-popover')!;
      const popBadges = popover.findByClass('nc-skill-pop-badges')!;

      // Slot 0 via [I]: interruptsBossCharge: true + interruptReason: '破盾打断'
      expect(hud.cycleSkillInspect!()).toBe(0);
      expect(popover.hidden).toBe(false);
      const badge0 = popBadges.findByClass('nc-skill-pop-badge--interrupt');
      expect(badge0, 'Expected .nc-skill-pop-badge--interrupt on slot 0').not.toBeNull();
      expect(badge0!.classList.contains('nc-skill-pop-badge')).toBe(true);
      expect(badge0!.textContent).toBe('✦ 破盾打断');
      expect(badge0!.textContent).not.toContain('★');

      // Slot 1 via [I]: interruptsBossCharge: true + missing interruptReason -> fallback '✦ 可打断'
      expect(hud.cycleSkillInspect!()).toBe(1);
      const badge1 = popBadges.findByClass('nc-skill-pop-badge--interrupt');
      expect(badge1, 'Expected fallback .nc-skill-pop-badge--interrupt on slot 1').not.toBeNull();
      expect(badge1!.textContent).toBe('✦ 可打断');
      expect(badge1!.textContent).not.toContain('★');

      // Slot 2 via [I]: interruptsBossCharge: false -> NO interrupt badge even with stale interruptReason
      expect(hud.cycleSkillInspect!()).toBe(2);
      expect(popBadges.findByClass('nc-skill-pop-badge--interrupt')).toBeNull();
      expect(popBadges.textContent).not.toContain('克制打断');
      expect(popBadges.textContent).not.toContain('可打断');

      // Hovering slot 0 also renders .nc-skill-pop-badge--interrupt
      const slot0Wrap = dom.host.findAllByClass('nc-skill-slot')[0]!;
      slot0Wrap.dispatch('mouseover');
      expect(popover.hidden).toBe(false);
      expect(popBadges.findByClass('nc-skill-pop-badge--interrupt')?.textContent).toBe('✦ 破盾打断');
    } finally {
      hud.destroy();
    }
  });

  it('live-refreshes or removes the interrupt badge on target switch / reason change / boss charge end, and performs 0 DOM writes on steady frames', () => {
    dom = installFakeDom();
    const hud = mountHud(dom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });

    try {
      const slot0Base: SkillSlotView = {
        id: 'echo_snap',
        skillIndex: 0,
        keyHint: 'J',
        name: '断弦绝响',
        rowTarget: 'back',
        costTag: null,
        castable: true,
        description: '越排攻势，触发共鸣封能。',
        interruptsBossCharge: true,
        interruptReason: '封能打断',
      };
      const slot1Base: SkillSlotView = {
        id: 'basic_strike',
        skillIndex: 1,
        keyHint: 'K',
        name: '夜爪',
        castable: true,
        description: '基础攻势。',
      };

      const vmInitial = makeBattleVm([slot0Base, slot1Base], { livingFoeCount: 2 });
      hud.update(vmInitial, { isPreview: false });

      // Pin slot 0 with [I]
      expect(hud.cycleSkillInspect!()).toBe(0);
      const popover = dom.host.findByClass('nc-skill-popover')!;
      const popBadges = popover.findByClass('nc-skill-pop-badges')!;
      expect(popBadges.findByClass('nc-skill-pop-badge--interrupt')?.textContent).toBe('✦ 封能打断');
      // Compact back-row badge shortening when interrupt badge coexists with element badge
      expect(popBadges.findByClass('nc-skill-pop-badge--back')?.textContent).toBe('越排·锁后');

      // Steady identical frame while popover is open -> strictly 0 DOM writes
      dom.counters.reset();
      hud.update(vmInitial, { isPreview: false });
      expect(dom.counters.total, dom.counters.ops.join(', ')).toBe(0);

      // Update ONLY interruptReason (e.g. '封能打断' -> '叠弱打断', then leading '✦ ' dedup)
      const vmReasonChanged = makeBattleVm(
        [{ ...slot0Base, interruptReason: '叠弱打断' }, slot1Base],
        { livingFoeCount: 2 },
      );
      hud.update(vmReasonChanged, { isPreview: false });
      expect(popover.hidden).toBe(false);
      expect(popBadges.findByClass('nc-skill-pop-badge--interrupt')?.textContent).toBe('✦ 叠弱打断');

      const vmPrefixed = makeBattleVm(
        [{ ...slot0Base, interruptReason: '✦ 清卫打断' }, slot1Base],
        { livingFoeCount: 2 },
      );
      hud.update(vmPrefixed, { isPreview: false });
      expect(popBadges.findByClass('nc-skill-pop-badge--interrupt')?.textContent).toBe('✦ 清卫打断');

      // Target switch / boss charge window disappears while pinned -> badge removed immediately
      const vmWindowClosed = makeBattleVm(
        [
          {
            ...slot0Base,
            interruptsBossCharge: false,
            interruptReason: undefined,
          },
          slot1Base,
        ],
        {
          livingFoeCount: 2,
          selectedTargetName: '简印兽',
          selectedTargetRow: 'back',
        },
      );
      hud.update(vmWindowClosed, { isPreview: false });
      expect(popover.hidden).toBe(false);
      expect(popBadges.findByClass('nc-skill-pop-badge--interrupt')).toBeNull();

      // Steady frame after badge removal -> 0 DOM writes
      dom.counters.reset();
      hud.update(vmWindowClosed, { isPreview: false });
      expect(dom.counters.total, dom.counters.ops.join(', ')).toBe(0);

      // Blocked skill with interruptsBossCharge: true still renders badge + blocked status cleanly
      const vmBlockedInterrupt = makeBattleVm(
        [
          {
            ...slot0Base,
            castable: false,
            blockedReason: '需充能 1',
            interruptsBossCharge: true,
            interruptReason: '克制打断',
          },
          slot1Base,
        ],
        { livingFoeCount: 2 },
      );
      hud.update(vmBlockedInterrupt, { isPreview: false });
      expect(popover.classList.contains('nc-skill-popover--blocked')).toBe(true);
      expect(popBadges.findByClass('nc-skill-pop-badge--interrupt')?.textContent).toBe('✦ 克制打断');
      expect(popover.findByClass('nc-skill-pop-status')?.textContent).toContain('需充能 1');
    } finally {
      hud.destroy();
    }
  });

  it('defends against XSS in interruptReason via textContent (never innerHTML)', () => {
    dom = installFakeDom();
    const hud = mountHud(dom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });

    try {
      const payload = '<img src=x onerror=alert(1)>';
      const skills: readonly SkillSlotView[] = [
        {
          id: 'ember_mid',
          skillIndex: 0,
          keyHint: 'J',
          name: '炽焰压制',
          castable: true,
          description: '测试 XSS 防护。',
          interruptsBossCharge: true,
          interruptReason: payload,
        },
      ];

      hud.update(makeBattleVm(skills), { isPreview: false });
      expect(() => hud.cycleSkillInspect!()).not.toThrow();

      const badge = dom.host.findByClass('nc-skill-pop-badge--interrupt');
      expect(badge).not.toBeNull();
      expect(badge!.textContent).toBe(`✦ ${payload}`);
      expect(badge!.children).toHaveLength(0);
    } finally {
      hud.destroy();
    }
  });

  it('defines WCAG AA .nc-skill-pop-badge--interrupt styles using Nightcodex tokens and docks @media (max-width: 1220px) .nc-target-popover in the right bay while preserving <= 960px', () => {
    const css = fs.readFileSync(path.resolve(__dirname, '../src/ui/styles.css'), 'utf8');
    const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');

    // 1. .nc-skill-pop-badge--interrupt rule exists and uses Nightcodex amber tokens (zero #FFF/#000)
    const interruptRuleMatch = /(?:^|\})\s*\.nc-skill-pop-badge--interrupt\s*\{([^}]*)\}/.exec(stripped);
    expect(interruptRuleMatch, 'Missing .nc-skill-pop-badge--interrupt rule in styles.css').not.toBeNull();
    const interruptRule = interruptRuleMatch![1]!;
    expect(interruptRule).toMatch(/background:\s*var\(--nc-amber-primary\)/);
    expect(interruptRule).toMatch(/color:\s*var\(--nc-text-on-amber\)/);
    expect(interruptRule).toMatch(/border-color:\s*var\(--nc-amber-bright\)/);
    expect(interruptRule.toLowerCase()).not.toContain('#ffffff');
    expect(interruptRule.toLowerCase()).not.toContain('#000000');

    // Verify WCAG AA >= 4.5:1 for --nc-text-on-amber on --nc-amber-primary
    const amberPrimary = /--nc-amber-primary:\s*(#[0-9a-fA-F]{6})/.exec(stripped)?.[1];
    const textOnAmber = /--nc-text-on-amber:\s*(#[0-9a-fA-F]{6})/.exec(stripped)?.[1];
    expect(amberPrimary).toBeTruthy();
    expect(textOnAmber).toBeTruthy();
    expect(contrastRatio(textOnAmber!, amberPrimary!)).toBeGreaterThanOrEqual(4.5);

    // 2. 1121-1220px right-bay dock: docks .nc-target-popover beside 778px .nc-binding-bar (bottom: 0)
    // so 1200x720 clears foeFront (386px bottom) instead of stacking above .nc-binding-bar
    const block1220 = extractMediaBody(stripped, /@media\s*\(\s*max-width:\s*1220px\s*\)/);
    expect(block1220.length).toBeGreaterThan(0);
    const target1220 = /\.nc-target-popover\s*\{([^}]*)\}/.exec(block1220);
    expect(target1220, 'Missing .nc-target-popover rule inside @media (max-width: 1220px)').not.toBeNull();
    expect(target1220![1]).toMatch(/left:\s*calc\(\s*100%\s*\+\s*12px\s*\)/);
    expect(target1220![1]).toMatch(/right:\s*auto/);
    expect(target1220![1]).toMatch(/bottom:\s*0(?:\s*;|\s*$)/);
    expect(target1220![1]).toMatch(/width:\s*min\(\s*380px\s*,\s*calc\(\s*100vw\s*-\s*822px\s*\)\s*\)/);
    expect(target1220![1]).not.toMatch(/bottom:\s*calc\(\s*100%/);

    // 3. <= 960px breakpoint MUST still preserve left: 0; right: auto;
    const block960 = extractMediaBody(stripped, /@media\s*\(\s*max-width:\s*960px\s*\)/, true);
    expect(block960).toMatch(/\.nc-target-popover[^{]*\{[^}]*left:\s*0/);
    expect(block960).toMatch(/\.nc-target-popover[^{]*\{[^}]*right:\s*auto/);

    // 4. Live 1200x720 fix: @media (min-width: 1121px) and (max-width: 1220px) docks
    // .nc-binding-bar > .nc-skill-popover in the open right bay (bottom: 0) so [I] 详解
    // clears foeFront and allyFront completely while preserving R26/R49 <=1220px contracts.
    const block1121To1220 = extractMediaBody(
      stripped,
      /@media\s*\(\s*min-width:\s*1121px\s*\)\s*and\s*\(\s*max-width:\s*1220px\s*\)/,
    );
    expect(
      block1121To1220.length,
      'Missing @media (min-width: 1121px) and (max-width: 1220px) right-bay dock for .nc-skill-popover',
    ).toBeGreaterThan(0);
    const skill1121To1220 = /\.nc-binding-bar\s*>\s*\.nc-skill-popover\s*\{([^}]*)\}/.exec(
      block1121To1220,
    );
    expect(
      skill1121To1220,
      'Missing .nc-binding-bar > .nc-skill-popover rule inside 1121-1220px media block',
    ).not.toBeNull();
    expect(skill1121To1220![1]).toMatch(/left:\s*calc\(\s*100%\s*\+\s*12px\s*\)/);
    expect(skill1121To1220![1]).toMatch(/right:\s*auto/);
    expect(skill1121To1220![1]).toMatch(/bottom:\s*0(?:\s*;|\s*$)/);
    expect(skill1121To1220![1]).toMatch(
      /width:\s*min\(\s*380px\s*,\s*calc\(\s*100vw\s*-\s*822px\s*\)\s*\)/,
    );
    expect(skill1121To1220![1]).toMatch(
      /max-width:\s*min\(\s*380px\s*,\s*calc\(\s*100vw\s*-\s*822px\s*\)\s*\)/,
    );
    expect(skill1121To1220![1]).not.toMatch(/bottom:\s*calc\(\s*100%/);

    // 5. RedTeam 56ece27e [P2-5]: 1121-1220x720 right-bay skill popover raises --has-impact max-height to 164px
    //    so C1-A + C1-B never clips .nc-skill-pop-desc, while <=680px short-wide viewports cap <= 118px.
    const impact1121To1220 =
      /\.nc-binding-bar\s*>\s*\.nc-skill-popover\.nc-skill-popover--has-impact\s*\{([^}]*)\}/.exec(
        block1121To1220,
      );
    expect(
      impact1121To1220,
      'Missing 1121-1220px --has-impact max-height rule for .nc-skill-popover',
    ).not.toBeNull();
    expect(impact1121To1220![1]).toMatch(/max-height:\s*164px/);

    const block680 = extractMediaBody(stripped, /@media\s*\(\s*max-height:\s*680px\s*\)/, true);
    const impact680 =
      /\.nc-binding-bar\s*>\s*\.nc-skill-popover\.nc-skill-popover--has-impact\s*\{([^}]*)\}/.exec(
        block680,
      );
    expect(
      impact680,
      'Missing <=680px --has-impact max-height cap for .nc-skill-popover',
    ).not.toBeNull();
    const mh680Skill = /max-height:\s*(\d+)px/.exec(impact680![1]!);
    expect(mh680Skill).not.toBeNull();
    expect(Number(mh680Skill![1])).toBeLessThanOrEqual(118);
  });
});
