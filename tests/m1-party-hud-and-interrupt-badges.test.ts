import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mountHud } from '../src/ui/hud';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { BattleView, SkillSlotView, UiViewModel, UnitSwitchForecastView, UnitView } from '../src/ui/viewModel';

// =============================================================================
// Minimal Instrumented Headless DOM Harness
// =============================================================================

interface MutationCounters {
  total: number;
  ops: string[];
  record(el: FakeElement, op: string): void;
  reset(): void;
}

let activeCounters: MutationCounters | null = null;

function createMutationCounters(): MutationCounters {
  const ops: string[] = [];
  const counters: MutationCounters = {
    total: 0,
    ops,
    record(el: FakeElement, op: string) {
      counters.total += 1;
      const cls = el.className.split(/\s+/).filter(Boolean)[0] ?? el.tagName;
      ops.push(`${cls}:${op}`);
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

class FakeNode {
  public parentNode: FakeNode | null = null;
}

class FakeElement extends FakeNode {
  public readonly tagName: string;
  public id = '';
  public type = '';
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public readonly children: FakeElement[] = [];
  public readonly attributes = new Map<string, string>();
  public readonly style: Record<string, string>;
  public readonly dataset: Record<string, string | undefined>;
  private readonly listeners: Array<{ type: string; listener: (ev: unknown) => void }> = [];

  private _className = '';
  private _text = '';
  private _title = '';
  private _hidden = false;
  private _disabled = false;

  public readonly classList = {
    add: (...tokens: string[]): void => {
      for (const t of tokens) {
        if (t) this.classList.toggle(t, true);
      }
    },
    remove: (...tokens: string[]): void => {
      for (const t of tokens) {
        if (t) this.classList.toggle(t, false);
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
    super();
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
        }
        return true;
      },
      deleteProperty: (target, prop) => {
        if (typeof prop === 'string') {
          delete target[prop];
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

  public appendChild(child: FakeElement): FakeElement {
    activeCounters?.record(this, `appendChild:${child.tagName}`);
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    activeCounters?.record(this, 'replaceChildren');
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }

  public remove(): void {
    if (this.parentNode instanceof FakeElement) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
  }

  public setAttribute(name: string, value: string): void {
    activeCounters?.record(this, `setAttribute:${name}`);
    this.attributes.set(name, value);
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public getAttributeNames(): string[] {
    return [...this.attributes.keys()];
  }

  public removeAttribute(name: string): void {
    activeCounters?.record(this, `removeAttribute:${name}`);
    this.attributes.delete(name);
  }

  public contains(target: unknown): boolean {
    if (target === this) return true;
    for (const child of this.children) {
      if (child.contains(target)) return true;
    }
    return false;
  }

  public addEventListener(type: string, listener: (ev: unknown) => void): void {
    this.listeners.push({ type, listener });
  }

  public removeEventListener(type: string, listener: (ev: unknown) => void): void {
    const idx = this.listeners.findIndex((e) => e.type === type && e.listener === listener);
    if (idx >= 0) this.listeners.splice(idx, 1);
  }

  public blur(): void {}
  public focus(): void {}
  public closest(_selector?: string): FakeElement | null {
    return null;
  }

  public getContext(): CanvasRenderingContext2D | null {
    return this.tagName === 'CANVAS' ? createNoopCtx() : null;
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
  constructor() {
    super('button');
  }
}

const GLOBAL_DOM_KEYS = [
  'document',
  'window',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
] as const;

interface InstalledDom {
  readonly host: FakeElement;
  readonly counters: MutationCounters;
  readonly restore: () => void;
}

function installFakeDom(): InstalledDom {
  const prevDescriptors = new Map<string, PropertyDescriptor | undefined>();
  for (const key of GLOBAL_DOM_KEYS) {
    prevDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  const counters = createMutationCounters();
  activeCounters = counters;
  const fakeDocument = {
    createElement(tag: string): FakeElement {
      return tag.toLowerCase() === 'button' ? new FakeButtonElement() : new FakeElement(tag);
    },
    addEventListener() {},
    removeEventListener() {},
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

  const host = new FakeElement('div');
  return {
    host,
    counters,
    restore() {
      activeCounters = null;
      for (const key of GLOBAL_DOM_KEYS) {
        const desc = prevDescriptors.get(key);
        if (desc) Object.defineProperty(globalThis, key, desc);
        else Reflect.deleteProperty(globalThis, key);
      }
    },
  };
}

function makeBattleVm(
  partyOverrides?: readonly UnitView[],
  battleOverrides?: Partial<BattleView>,
  vmOverrides?: Partial<UiViewModel>,
): UiViewModel {
  const base = createPreviewViewModelSource('battle').getSnapshot();
  const baseBattle = base.battle!;
  const party = partyOverrides ?? base.party;
  return {
    ...base,
    ...vmOverrides,
    party,
    battle: {
      ...baseBattle,
      allies: party,
      ...battleOverrides,
    },
  };
}

function makeExploreVm(partyOverrides?: readonly UnitView[]): UiViewModel {
  const base = createPreviewViewModelSource('dungeon').getSnapshot();
  return {
    ...base,
    phase: 'explore',
    party: partyOverrides ?? base.party,
    battle: null,
  };
}

function makeUnit(overrides: Partial<UnitView> = {}): UnitView {
  const base = createPreviewViewModelSource('battle').getSnapshot().party[0]!;
  return {
    ...base,
    hp: 100,
    maxHp: 100,
    shield: 0,
    ...overrides,
  };
}

// =============================================================================
// Slice 2C Tests — Party HP Trail, Hit Flash/Shake, and Interrupt Badges
// =============================================================================

describe('Phase 1 Slice 2C: Party HUD HP Trail & Hit Flash/Shake', () => {
  let dom: InstalledDom | null = null;

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    dom?.restore();
    dom = null;
  });

  it('inserts .nc-bar-hp-trail before .nc-bar-hp, holds prevHp ratio on same-unit damage, eases down after ~180-240ms, and toggles .nc-party-slot--hit for ~280-320ms', () => {
    vi.useFakeTimers();
    dom = installFakeDom();
    const hud = mountHud(dom.host as unknown as HTMLElement);
    try {
      const ally0 = makeUnit({ instanceId: 'ally_1', hp: 100, maxHp: 100, shield: 0, isActive: true });
      const ally1 = makeUnit({ instanceId: 'ally_2', hp: 80, maxHp: 100, shield: 0, isActive: false });
      hud.update(makeBattleVm([ally0, ally1]), { isPreview: false });

      const slotButtons = dom.host.findAllByClass('nc-party-slot');
      const slot0Btn = slotButtons[0]!;
      const barTrack = slot0Btn.findByClass('nc-bar-track')!;
      const trailBar = slot0Btn.findByClass('nc-bar-hp-trail');
      const hpBar = slot0Btn.findByClass('nc-bar-hp');

      // .nc-bar-hp-trail MUST be placed before .nc-bar-hp inside .nc-bar-track
      expect(trailBar).not.toBeNull();
      expect(hpBar).not.toBeNull();
      expect(barTrack.children.indexOf(trailBar!)).toBeGreaterThanOrEqual(0);
      expect(barTrack.children.indexOf(trailBar!)).toBeLessThan(barTrack.children.indexOf(hpBar!));

      // Initial render: synced, zero hit flash
      expect(hpBar!.style.transform).toBe('scaleX(1)');
      expect(trailBar!.style.transform).toBe('scaleX(1)');
      expect(slot0Btn.classList.contains('nc-party-slot--hit')).toBe(false);

      // Same unit takes damage: 100 -> 60
      hud.update(makeBattleVm([{ ...ally0, hp: 60 }, ally1]), { isPreview: false });
      expect(hpBar!.style.transform).toBe('scaleX(0.6)');
      // Trail holds at prevHp ratio (1.0) immediately after damage
      expect(trailBar!.style.transform).toBe('scaleX(1)');
      // Hit flash + micro-shake class applied
      expect(slot0Btn.classList.contains('nc-party-slot--hit')).toBe(true);

      // Still holding before 180ms
      vi.advanceTimersByTime(150);
      expect(trailBar!.style.transform).toBe('scaleX(1)');
      expect(slot0Btn.classList.contains('nc-party-slot--hit')).toBe(true);

      // After ~180-240ms delay, trail collapses to safeHp ratio (0.6)
      vi.advanceTimersByTime(100);
      expect(trailBar!.style.transform).toBe('scaleX(0.6)');
      // Hit flash remains until ~280-320ms
      expect(slot0Btn.classList.contains('nc-party-slot--hit')).toBe(true);

      // After ~280-320ms total, .nc-party-slot--hit is cleanly removed
      vi.advanceTimersByTime(80);
      expect(slot0Btn.classList.contains('nc-party-slot--hit')).toBe(false);
    } finally {
      hud.destroy();
    }
  });

  it('handles consecutive hits, preserves active CSS trail transition across unrelated updates, and restores --instant in the 300ms..520ms tail on battle exit or reducedStimulus', () => {
    vi.useFakeTimers();
    dom = installFakeDom();
    const hud = mountHud(dom.host as unknown as HTMLElement);
    try {
      const ally0 = makeUnit({
        instanceId: 'ally_chain',
        hp: 100,
        maxHp: 100,
        charge: 1,
        maxCharge: 4,
        isActive: true,
      });
      hud.update(makeBattleVm([ally0]), { isPreview: false, motionMode: 'full' });

      const slot0Btn = dom.host.findAllByClass('nc-party-slot')[0]!;
      const trailBar = slot0Btn.findByClass('nc-bar-hp-trail')!;
      const hpBar = slot0Btn.findByClass('nc-bar-hp')!;

      // (a) Consecutive hits: 100 -> 60 at t=0, then 60 -> 40 at t=100ms
      hud.update(makeBattleVm([{ ...ally0, hp: 60 }]), { isPreview: false, motionMode: 'full' });
      expect(hpBar.style.transform).toBe('scaleX(0.6)');
      expect(trailBar.style.transform).toBe('scaleX(1)');
      expect(slot0Btn.classList.contains('nc-party-slot--hit')).toBe(true);

      vi.advanceTimersByTime(100);
      hud.update(makeBattleVm([{ ...ally0, hp: 40 }]), { isPreview: false, motionMode: 'full' });
      expect(hpBar.style.transform).toBe('scaleX(0.4)');
      expect(trailBar.style.transform).toBe('scaleX(1)');
      expect(slot0Btn.classList.contains('nc-party-slot--hit')).toBe(true);

      // At t=250ms (150ms after 2nd hit): trail MUST still hold at scaleX(1)
      vi.advanceTimersByTime(150);
      expect(trailBar.style.transform).toBe('scaleX(1)');
      expect(slot0Btn.classList.contains('nc-party-slot--hit')).toBe(true);

      // At t=300ms (200ms after 2nd hit): trail drops to scaleX(0.4) and removes --instant for smooth CSS glide
      vi.advanceTimersByTime(50);
      expect(trailBar.style.transform).toBe('scaleX(0.4)');
      expect(trailBar.classList.contains('nc-bar-hp-trail--instant')).toBe(false);
      // Hit flash still active until 300ms after 2nd hit (t=400ms)
      expect(slot0Btn.classList.contains('nc-party-slot--hit')).toBe(true);

      vi.advanceTimersByTime(90);
      expect(slot0Btn.classList.contains('nc-party-slot--hit')).toBe(true);
      vi.advanceTimersByTime(10);
      expect(slot0Btn.classList.contains('nc-party-slot--hit')).toBe(false);

      // (b) Mid CSS transition (t=250ms): unrelated field change (charge 1 -> 2) MUST NOT re-add --instant
      hud.update(makeBattleVm([{ ...ally0, hp: 100, charge: 1 }]), {
        isPreview: false,
        motionMode: 'full',
      });
      hud.update(makeBattleVm([{ ...ally0, hp: 60, charge: 1 }]), {
        isPreview: false,
        motionMode: 'full',
      });
      vi.advanceTimersByTime(250);
      expect(trailBar.style.transform).toBe('scaleX(0.6)');
      expect(trailBar.classList.contains('nc-bar-hp-trail--instant')).toBe(false);

      hud.update(makeBattleVm([{ ...ally0, hp: 60, charge: 2 }]), {
        isPreview: false,
        motionMode: 'full',
      });
      expect(trailBar.classList.contains('nc-bar-hp-trail--instant')).toBe(false);

      // (c1) In 300ms..520ms tail (t=310ms), leaving battle MUST restore --instant immediately and keep steady frame 0 writes
      vi.advanceTimersByTime(60);
      expect(slot0Btn.classList.contains('nc-party-slot--hit')).toBe(false);
      expect(trailBar.classList.contains('nc-bar-hp-trail--instant')).toBe(false);

      const exploreTailVm = makeExploreVm([{ ...ally0, hp: 60, charge: 2 }]);
      hud.update(exploreTailVm, { isPreview: false, motionMode: 'full' });
      expect(trailBar.classList.contains('nc-bar-hp-trail--instant')).toBe(true);

      dom.counters.reset();
      hud.update(exploreTailVm, { isPreview: false, motionMode: 'full' });
      expect(dom.counters.total).toBe(0);

      // (c2) In 300ms..520ms tail (t=310ms), toggling { motionMode: 'full', reducedStimulus: true } MUST restore --instant and keep steady frame 0 writes
      hud.update(makeBattleVm([{ ...ally0, hp: 100, charge: 2 }]), {
        isPreview: false,
        motionMode: 'full',
      });
      const damagedVm = makeBattleVm([{ ...ally0, hp: 55, charge: 2 }]);
      hud.update(damagedVm, { isPreview: false, motionMode: 'full' });
      vi.advanceTimersByTime(310);
      expect(slot0Btn.classList.contains('nc-party-slot--hit')).toBe(false);
      expect(trailBar.classList.contains('nc-bar-hp-trail--instant')).toBe(false);

      hud.update(damagedVm, { isPreview: false, motionMode: 'full', reducedStimulus: true });
      expect(trailBar.classList.contains('nc-bar-hp-trail--instant')).toBe(true);

      dom.counters.reset();
      hud.update(damagedVm, { isPreview: false, motionMode: 'full', reducedStimulus: true });
      expect(dom.counters.total).toBe(0);

      // (d) [P2] Shield gain after prior hit (>=350ms later, HP unchanged, hp + shield > maxHp) snaps trail with --instant (zero fake damage trail)
      hud.update(makeBattleVm([{ ...ally0, hp: 100, maxHp: 100, shield: 0 }]), {
        isPreview: false,
        motionMode: 'full',
      });
      hud.update(makeBattleVm([{ ...ally0, hp: 60, maxHp: 100, shield: 0 }]), {
        isPreview: false,
        motionMode: 'full',
      });
      vi.advanceTimersByTime(350);
      expect(trailBar.style.transform).toBe('scaleX(0.6)');
      expect(trailBar.classList.contains('nc-bar-hp-trail--instant')).toBe(false);
      expect(slot0Btn.classList.contains('nc-party-slot--hit')).toBe(false);

      hud.update(makeBattleVm([{ ...ally0, hp: 60, maxHp: 100, shield: 60 }]), {
        isPreview: false,
        motionMode: 'full',
      });
      expect(hpBar.style.transform).toBe('scaleX(0.5)');
      expect(trailBar.style.transform).toBe('scaleX(0.5)');
      expect(trailBar.classList.contains('nc-bar-hp-trail--instant')).toBe(true);
      expect(slot0Btn.classList.contains('nc-party-slot--hit')).toBe(false);
    } finally {
      hud.destroy();
    }
  });

  it('immediately syncs trail and clears .nc-party-slot--hit on heal, full HP, unit switch, and battle phase transitions', () => {
    vi.useFakeTimers();
    dom = installFakeDom();
    const hud = mountHud(dom.host as unknown as HTMLElement);
    try {
      const allyA = makeUnit({ instanceId: 'ally_a', hp: 100, maxHp: 100, isActive: true });
      const allyB = makeUnit({ instanceId: 'ally_b', hp: 40, maxHp: 100, isActive: true });

      // 1. Heal mid-trail immediately syncs & clears hit flash
      hud.update(makeBattleVm([allyA]), { isPreview: false });
      hud.update(makeBattleVm([{ ...allyA, hp: 50 }]), { isPreview: false });

      const slot0Btn = dom.host.findAllByClass('nc-party-slot')[0]!;
      const trailBar = slot0Btn.findByClass('nc-bar-hp-trail')!;
      const hpBar = slot0Btn.findByClass('nc-bar-hp')!;
      expect(trailBar.style.transform).toBe('scaleX(1)');
      expect(slot0Btn.classList.contains('nc-party-slot--hit')).toBe(true);

      hud.update(makeBattleVm([{ ...allyA, hp: 80 }]), { isPreview: false });
      expect(hpBar.style.transform).toBe('scaleX(0.8)');
      expect(trailBar.style.transform).toBe('scaleX(0.8)');
      expect(slot0Btn.classList.contains('nc-party-slot--hit')).toBe(false);

      // Advance timers to verify no stale callback overwrites healed state
      vi.advanceTimersByTime(400);
      expect(trailBar.style.transform).toBe('scaleX(0.8)');

      // 2. Full HP immediately syncs & clears hit flash
      hud.update(makeBattleVm([{ ...allyA, hp: 60 }]), { isPreview: false });
      expect(slot0Btn.classList.contains('nc-party-slot--hit')).toBe(true);
      hud.update(makeBattleVm([{ ...allyA, hp: 100 }]), { isPreview: false });
      expect(trailBar.style.transform).toBe('scaleX(1)');
      expect(slot0Btn.classList.contains('nc-party-slot--hit')).toBe(false);

      // 3. Unit switch (instanceId changes, even with lower HP) immediately syncs with zero hit flash
      hud.update(makeBattleVm([allyB]), { isPreview: false });
      expect(hpBar.style.transform).toBe('scaleX(0.4)');
      expect(trailBar.style.transform).toBe('scaleX(0.4)');
      expect(slot0Btn.classList.contains('nc-party-slot--hit')).toBe(false);

      // 4. Leaving battle mid-trail immediately clears hit flash & syncs trail even when party HP is unchanged
      hud.update(makeBattleVm([{ ...allyA, hp: 90 }]), { isPreview: false });
      hud.update(makeBattleVm([{ ...allyA, hp: 50 }]), { isPreview: false });
      expect(trailBar.style.transform).toBe('scaleX(0.9)');
      expect(slot0Btn.classList.contains('nc-party-slot--hit')).toBe(true);

      hud.update(makeExploreVm([{ ...allyA, hp: 50 }]), { isPreview: false });
      expect(trailBar.style.transform).toBe('scaleX(0.5)');
      expect(slot0Btn.classList.contains('nc-party-slot--hit')).toBe(false);

      // 5. Entering battle even with lower HP syncs immediately without bogus hit flash
      hud.update(makeBattleVm([{ ...allyA, hp: 30 }]), { isPreview: false });
      expect(hpBar.style.transform).toBe('scaleX(0.3)');
      expect(trailBar.style.transform).toBe('scaleX(0.3)');
      expect(slot0Btn.classList.contains('nc-party-slot--hit')).toBe(false);
    } finally {
      hud.destroy();
    }
  });

  it('completely disables delayed HP trail and hit flash under reducedMotion, reducedStimulus, and osReducedMotion without sticky dataset cross-contamination', () => {
    vi.useFakeTimers();
    dom = installFakeDom();
    const ally0 = makeUnit({ instanceId: 'ally_rm', hp: 100, maxHp: 100, isActive: true });

    // 1. Explicit motionMode: 'reduced'
    const hud1 = mountHud(dom.host as unknown as HTMLElement);
    try {
      hud1.update(makeBattleVm([ally0]), { isPreview: false, motionMode: 'reduced' });
      const slot0Btn = dom.host.findAllByClass('nc-party-slot')[0]!;
      const trailBar = slot0Btn.findByClass('nc-bar-hp-trail')!;
      const hpBar = slot0Btn.findByClass('nc-bar-hp')!;

      hud1.update(makeBattleVm([{ ...ally0, hp: 55 }]), { isPreview: false, motionMode: 'reduced' });
      expect(hpBar.style.transform).toBe('scaleX(0.55)');
      expect(trailBar.style.transform).toBe('scaleX(0.55)');
      expect(slot0Btn.classList.contains('nc-party-slot--hit')).toBe(false);

      // Switching mid-hit from full -> reduced flushes pending trail & hit class immediately
      hud1.update(makeBattleVm([{ ...ally0, hp: 90 }]), { isPreview: false, motionMode: 'full' });
      hud1.update(makeBattleVm([{ ...ally0, hp: 40 }]), { isPreview: false, motionMode: 'full' });
      expect(trailBar.style.transform).toBe('scaleX(0.9)');
      expect(slot0Btn.classList.contains('nc-party-slot--hit')).toBe(true);

      hud1.update(makeBattleVm([{ ...ally0, hp: 40 }]), { isPreview: false, motionMode: 'reduced' });
      expect(trailBar.style.transform).toBe('scaleX(0.4)');
      expect(slot0Btn.classList.contains('nc-party-slot--hit')).toBe(false);
    } finally {
      hud1.destroy();
    }

    // 2. Under explicit motionMode: 'full', both reducedStimulus: true and osReducedMotion: true MUST suppress hit feedback
    const fullContainer = new FakeElement('div');
    const hud2 = mountHud(fullContainer as unknown as HTMLElement);
    try {
      hud2.update(makeBattleVm([ally0]), { isPreview: false, motionMode: 'full' });
      const slot0Btn = fullContainer.findAllByClass('nc-party-slot')[0]!;
      const trailBar = slot0Btn.findByClass('nc-bar-hp-trail')!;
      const hpBar = slot0Btn.findByClass('nc-bar-hp')!;

      expect(fullContainer.dataset.ncMotion).toBe('full');

      hud2.update(makeBattleVm([{ ...ally0, hp: 65 }]), {
        isPreview: false,
        motionMode: 'full',
        reducedStimulus: true,
      });
      expect(hpBar.style.transform).toBe('scaleX(0.65)');
      expect(trailBar.style.transform).toBe('scaleX(0.65)');
      expect(slot0Btn.classList.contains('nc-party-slot--hit')).toBe(false);

      hud2.update(makeBattleVm([{ ...ally0, hp: 35 }]), {
        isPreview: false,
        motionMode: 'full',
        osReducedMotion: true,
      });
      expect(hpBar.style.transform).toBe('scaleX(0.35)');
      expect(trailBar.style.transform).toBe('scaleX(0.35)');
      expect(slot0Btn.classList.contains('nc-party-slot--hit')).toBe(false);
    } finally {
      hud2.destroy();
    }

    // 3. Clean container with no prior dataset.ncMotion + osReducedMotion: true alone
    const cleanContainer = new FakeElement('div');
    const hud3 = mountHud(cleanContainer as unknown as HTMLElement);
    try {
      expect(cleanContainer.dataset.ncMotion).toBeUndefined();
      hud3.update(makeBattleVm([ally0]), { isPreview: false, osReducedMotion: true });
      const slot0Btn = cleanContainer.findAllByClass('nc-party-slot')[0]!;
      const trailBar = slot0Btn.findByClass('nc-bar-hp-trail')!;
      const hpBar = slot0Btn.findByClass('nc-bar-hp')!;

      hud3.update(makeBattleVm([{ ...ally0, hp: 20 }]), {
        isPreview: false,
        osReducedMotion: true,
      });
      expect(hpBar.style.transform).toBe('scaleX(0.2)');
      expect(trailBar.style.transform).toBe('scaleX(0.2)');
      expect(slot0Btn.classList.contains('nc-party-slot--hit')).toBe(false);
    } finally {
      hud3.destroy();
    }
  });

  it('clears all pending HP trail and hit flash timers inside hud.destroy()', () => {
    vi.useFakeTimers();
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');
    dom = installFakeDom();
    const hud = mountHud(dom.host as unknown as HTMLElement);
    const ally0 = makeUnit({ instanceId: 'ally_d0', hp: 100, maxHp: 100, isActive: true });
    const ally1 = makeUnit({ instanceId: 'ally_d1', hp: 100, maxHp: 100, isActive: false });

    hud.update(makeBattleVm([ally0, ally1]), { isPreview: false });
    hud.update(makeBattleVm([{ ...ally0, hp: 50 }, { ...ally1, hp: 70 }]), { isPreview: false });

    const slot0Btn = dom.host.findAllByClass('nc-party-slot')[0]!;
    const trailBar0 = slot0Btn.findByClass('nc-bar-hp-trail')!;
    expect(trailBar0.style.transform).toBe('scaleX(1)');
    expect(slot0Btn.classList.contains('nc-party-slot--hit')).toBe(true);

    clearTimeoutSpy.mockClear();
    hud.destroy();

    // 2 slots * 2 timers (trail + hit) = at least 4 clearTimeout calls
    expect(clearTimeoutSpy.mock.calls.length).toBeGreaterThanOrEqual(4);

    // Advancing timers after destroy MUST NOT mutate detached elements
    dom.counters.reset();
    vi.advanceTimersByTime(1000);
    expect(dom.counters.total).toBe(0);
    expect(trailBar0.style.transform).toBe('scaleX(1)');
  });
});

describe('Phase 1 Slice 2C: [J]/[K]/[L] Skill Buttons & Bench Switch Card Interrupt Badges', () => {
  let dom: InstalledDom | null = null;

  afterEach(() => {
    vi.restoreAllMocks();
    dom?.restore();
    dom = null;
  });

  it('renders ✦ 可打断 badge, .nc-skill-slot--interrupt highlight, tooltip/aria-description, and memoizes via nextSlotKey', () => {
    dom = installFakeDom();
    const hud = mountHud(dom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });
    try {
      const interruptSkills: readonly SkillSlotView[] = [
        {
          id: 'ember_basic',
          skillIndex: 0,
          keyHint: 'J',
          name: '火爪',
          costTag: null,
          castable: true,
          description: '基础火行攻击。',
        },
        {
          id: 'ember_mid',
          skillIndex: 1,
          keyHint: 'K',
          name: '炽焰压制',
          costTag: '充能1',
          castable: true,
          description: '消耗充能施加虚弱。',
          interruptsBossCharge: true,
          interruptReason: '破盾打断',
        },
        {
          id: 'ember_burst',
          skillIndex: 2,
          keyHint: 'L',
          name: '烛烬焚夜',
          costTag: '血20%',
          castable: true,
          description: '高阶燃烧技。',
          interruptsBossCharge: true,
          interruptReason: '克制打断',
        },
      ];

      const vm1 = makeBattleVm(undefined, { activeSkills: interruptSkills });
      hud.update(vm1, { isPreview: false });

      const slotWraps = dom.host.findAllByClass('nc-skill-slot');
      const wrap0 = slotWraps[0]!;
      const wrap1 = slotWraps[1]!;
      const wrap2 = slotWraps[2]!;
      const btn0 = wrap0.children[0]!;
      const btn1 = wrap1.children[0]!;
      const btn2 = wrap2.children[0]!;

      // Slot 0: no interrupt badge or highlight
      expect(wrap0.classList.contains('nc-skill-slot--interrupt')).toBe(false);
      expect(btn0.findByClass('nc-skill-interrupt-badge')).toBeNull();

      // Slot 1: interrupt badge + highlight + tooltip & aria-description + .nc-skill-btn-label before badge
      expect(wrap1.classList.contains('nc-skill-slot--interrupt')).toBe(true);
      expect(btn1.classList.contains('nc-battle-action-btn--has-badge')).toBe(true);
      const label1 = btn1.findByClass('nc-skill-btn-label');
      const badge1 = btn1.findByClass('nc-skill-interrupt-badge');
      expect(label1).not.toBeNull();
      expect(badge1).not.toBeNull();
      expect(label1!.textContent).toBe('[K] 炽焰压制·充能1');
      expect(btn1.children.indexOf(label1!)).toBeGreaterThanOrEqual(0);
      expect(btn1.children.indexOf(label1!)).toBeLessThan(btn1.children.indexOf(badge1!));
      expect(badge1!.textContent).toBe('✦ 可打断');
      expect(btn1.textContent).toBe('[K] 炽焰压制·充能1✦ 可打断');
      expect(btn1.title).toContain('✦ 可打断');
      expect(btn1.title).toContain('破盾打断');
      expect(btn1.getAttribute('aria-description')).toContain('破盾打断');

      // Slot 2: interrupt badge + highlight + tooltip
      expect(wrap2.classList.contains('nc-skill-slot--interrupt')).toBe(true);
      expect(btn2.findByClass('nc-skill-interrupt-badge')?.textContent).toBe('✦ 可打断');
      expect(btn2.title).toContain('克制打断');

      // Steady identical frame -> 0 DOM mutations
      dom.counters.reset();
      hud.update(vm1, { isPreview: false });
      expect(dom.counters.total).toBe(0);

      // Updating ONLY interruptReason refreshes tooltip cleanly
      const updatedReasonSkills: readonly SkillSlotView[] = [
        interruptSkills[0]!,
        { ...interruptSkills[1]!, interruptReason: '叠弱打断' },
        { ...interruptSkills[2]!, interruptsBossCharge: false, interruptReason: undefined },
      ];
      hud.update(makeBattleVm(undefined, { activeSkills: updatedReasonSkills }), { isPreview: false });
      expect(btn1.title).toContain('叠弱打断');
      expect(btn1.getAttribute('aria-description')).toContain('叠弱打断');
      expect(wrap2.classList.contains('nc-skill-slot--interrupt')).toBe(false);
      expect(btn2.findByClass('nc-skill-interrupt-badge')).toBeNull();

      // Hiding slot 2 when switching to 2-skill unit clears .nc-skill-slot--interrupt
      hud.update(makeBattleVm(undefined, { activeSkills: interruptSkills }), { isPreview: false });
      expect(wrap2.classList.contains('nc-skill-slot--interrupt')).toBe(true);
      hud.update(makeBattleVm(undefined, { activeSkills: interruptSkills.slice(0, 2) }), {
        isPreview: false,
      });
      expect(wrap2.hidden).toBe(true);
      expect(wrap2.classList.contains('nc-skill-slot--interrupt')).toBe(false);

      // Leaving battle clears hidden skill buttons' .nc-skill-interrupt-badge children, title, and aria-description (0 steady writes after)
      hud.update(makeBattleVm(undefined, { activeSkills: interruptSkills }), { isPreview: false });
      expect(btn1.findByClass('nc-skill-interrupt-badge')).not.toBeNull();
      const exploreVm = makeExploreVm();
      hud.update(exploreVm, { isPreview: false });
      expect(wrap1.classList.contains('nc-skill-slot--interrupt')).toBe(false);
      expect(btn1.findByClass('nc-skill-interrupt-badge')).toBeNull();
      expect(btn1.title).toBe('');
      expect(btn1.getAttribute('aria-description')).toBeNull();

      dom.counters.reset();
      hud.update(exploreVm, { isPreview: false });
      expect(dom.counters.total).toBe(0);
    } finally {
      hud.destroy();
    }
  });

  it('renders ✦ 可打断 and ✦可打断·危 on bench .nc-switch-badge with .nc-switch-badge--interrupt, interruptReason tooltip, and memoized cache invalidation', () => {
    dom = installFakeDom();
    const hud = mountHud(dom.host as unknown as HTMLElement);
    try {
      const safeInterruptForecast: UnitSwitchForecastView = {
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
        tooltip: '切入「影隼」：五行平势 · 换入耗1回合，预计承伤 12',
        interruptsBossCharge: true,
        interruptReason: '入场打断',
      };
      const lethalInterruptForecast: UnitSwitchForecastView = {
        matchup: 'disadvantage',
        counteredByEnemyElement: 'water',
        countersEnemyElement: null,
        estimatedIncomingDamage: 88,
        estimatedNetDamage: 88,
        highRisk: true,
        lethalRisk: true,
        isForcedSwitch: true,
        badgeLabel: '危·致死',
        badgeTone: 'lethal',
        tooltip: '切入「烛烬」：遭敌方克制 · 预计承伤 88（危·致死）',
        interruptsBossCharge: true,
        interruptReason: '上场可打断',
      };

      const activeAlly = makeUnit({ instanceId: 'a0', isActive: true, hp: 90, maxHp: 100 });
      const benchSafe = makeUnit({
        instanceId: 'a1',
        name: '影隼',
        isActive: false,
        hp: 85,
        maxHp: 100,
        switchForecast: safeInterruptForecast,
      });
      const benchLethal = makeUnit({
        instanceId: 'a2',
        name: '烛烬',
        isActive: false,
        hp: 30,
        maxHp: 100,
        switchForecast: lethalInterruptForecast,
      });

      const vm1 = makeBattleVm([activeAlly, benchSafe, benchLethal]);
      hud.update(vm1, { isPreview: false });

      const slotButtons = dom.host.findAllByClass('nc-party-slot');
      const badge1 = slotButtons[1]!.findByClass('nc-switch-badge')!;
      const badge2 = slotButtons[2]!.findByClass('nc-switch-badge')!;

      // Safe bench interrupt: visible even when raw badgeLabel is null
      expect(badge1.hidden).toBe(false);
      expect(badge1.textContent).toBe('✦ 可打断');
      expect(badge1.classList.contains('nc-switch-badge--interrupt')).toBe(true);
      expect(badge1.title).toContain('入场打断');
      expect(badge1.getAttribute('aria-label')).toContain('入场打断');

      // Lethal bench interrupt: shows ✦可打断·危 with both --interrupt and --lethal
      expect(badge2.hidden).toBe(false);
      expect(badge2.textContent).toBe('✦可打断·危');
      expect(badge2.classList.contains('nc-switch-badge--interrupt')).toBe(true);
      expect(badge2.classList.contains('nc-switch-badge--lethal')).toBe(true);
      expect(badge2.title).toContain('上场可打断');
      expect(badge2.getAttribute('aria-label')).toContain('上场可打断');

      // Steady identical frame -> 0 DOM writes
      dom.counters.reset();
      hud.update(vm1, { isPreview: false });
      expect(dom.counters.total).toBe(0);

      // Updating ONLY interruptReason or clearing interruptsBossCharge invalidates party slot & switch badge cache
      hud.update(
        makeBattleVm([
          activeAlly,
          {
            ...benchSafe,
            switchForecast: { ...safeInterruptForecast, interruptReason: '上场可打断' },
          },
          {
            ...benchLethal,
            switchForecast: {
              ...lethalInterruptForecast,
              interruptsBossCharge: false,
              interruptReason: undefined,
            },
          },
        ]),
        { isPreview: false },
      );

      expect(badge1.title).toContain('上场可打断');
      expect(badge2.textContent).toBe('危·致死');
      expect(badge2.classList.contains('nc-switch-badge--interrupt')).toBe(false);
      expect(badge2.classList.contains('nc-switch-badge--lethal')).toBe(true);

      // Empty tooltip fallback preserves rawBadgeLabel (e.g. '克制') without duplicating ✦ 可打断
      hud.update(
        makeBattleVm([
          activeAlly,
          {
            ...benchSafe,
            switchForecast: {
              ...safeInterruptForecast,
              matchup: 'advantage',
              badgeLabel: '克制',
              badgeTone: 'advantage',
              tooltip: '',
              interruptsBossCharge: true,
              interruptReason: '入场打断',
            },
          },
          benchLethal,
        ]),
        { isPreview: false },
      );
      expect(badge1.textContent).toBe('✦ 可打断');
      expect(badge1.title).toContain('✦ 可打断（入场打断）');
      expect(badge1.title).toContain('换阵提示（克制）');
      expect(badge1.title.match(/✦ 可打断/g)?.length).toBe(1);
    } finally {
      hud.destroy();
    }
  });

  it('enforces CSS selectors, warm ivory trail styling, reduced-motion coverage, and zero pure white/black hex codes', () => {
    const css = fs.readFileSync(path.resolve(__dirname, '../src/ui/styles.css'), 'utf8');
    const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');

    expect(stripped).toContain('.nc-bar-hp-trail');
    expect(stripped).toContain('.nc-party-slot--hit');
    expect(stripped).toContain('.nc-skill-slot--interrupt');
    expect(stripped).toContain('.nc-skill-interrupt-badge');
    expect(stripped).toContain('.nc-switch-badge--interrupt');

    // Warm ivory trail bar, zero pure white / pure black
    expect(stripped).not.toMatch(/#(?:000000|ffffff)\b/i);
    expect(stripped).not.toMatch(/#(?:000|fff)(?![0-9a-f])/i);

    // Reduced-motion coverage includes .nc-bar-hp-trail and .nc-party-slot--hit
    const rmMatch = /@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/.exec(stripped);
    expect(rmMatch).not.toBeNull();
    const rmBlock = rmMatch?.[1] ?? '';
    expect(rmBlock).toContain('.nc-bar-hp-trail');
    expect(rmBlock).toContain('.nc-party-slot--hit');

    // Compact 1024x640 (max-width: 1120px, max-height: 680px) active slot zeroes --nc-slot-lift-y to match transform: none
    const compactIdx = stripped.lastIndexOf('@media (max-width: 1120px), (max-height: 680px)');
    expect(compactIdx).toBeGreaterThan(-1);
    const compactSlice = stripped.slice(compactIdx);
    const activeRuleMatch = /\.nc-party-slot--active\s*\{([^}]*)\}/.exec(compactSlice);
    expect(activeRuleMatch).not.toBeNull();
    expect(activeRuleMatch?.[1] ?? '').toMatch(/--nc-slot-lift-y:\s*0px/);

    // [P1] Skill action button flex badge protection: inline-flex button + shrinking ellipsis label + non-shrinking interrupt/blocked badges
    expect(stripped).toMatch(
      /\.nc-battle-action-btn--has-badge\s*\{[^}]*display:\s*inline-flex[^}]*\}/,
    );
    const skillLabelRule = /\.nc-skill-btn-label\s*\{([^}]*)\}/.exec(stripped)?.[1] ?? '';
    expect(skillLabelRule).toMatch(/min-width:\s*0/);
    expect(skillLabelRule).toMatch(/overflow:\s*hidden/);
    expect(skillLabelRule).toMatch(/text-overflow:\s*ellipsis/);
    expect(skillLabelRule).toMatch(/white-space:\s*nowrap/);
    const interruptBadgeRule = /\.nc-skill-interrupt-badge\s*\{([^}]*)\}/.exec(stripped)?.[1] ?? '';
    expect(interruptBadgeRule).toMatch(/flex-shrink:\s*0/);
    const blockedMarkRule = /\.nc-skill-blocked-mark\s*\{([^}]*)\}/.exec(stripped)?.[1] ?? '';
    expect(blockedMarkRule).toMatch(/flex-shrink:\s*0/);
    const denseInterruptRule =
      /\.nc-battle-actions--dense\s+\.nc-skill-interrupt-badge\s*\{([^}]*)\}/.exec(stripped)?.[1] ??
      '';
    expect(denseInterruptRule).toMatch(/margin-left:\s*2px/);
    expect(denseInterruptRule).toMatch(/padding:\s*0\s+3px/);
  });

  it('Audit d6da4b8e [P2-6]: rescales active party HP trail proportionally when shield rises inside the 180ms hold window', () => {
    dom = installFakeDom();
    const hud = mountHud(dom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });
    try {
      const activeWater = makeUnit({
        instanceId: 'a0',
        element: 'water',
        isActive: true,
        hp: 100,
        maxHp: 100,
        shield: 0,
      });
      hud.update(makeBattleVm([activeWater]), { isPreview: false });

      // Damage active unit: HP 100 -> 60 (denom = 100), trail holds at scaleX(1) inside 180ms window
      const damagedWater = { ...activeWater, hp: 60, shield: 0 };
      hud.update(makeBattleVm([damagedWater]), { isPreview: false });
      const slot0 = dom.host.findAllByClass('nc-party-slot')[0]!;
      const trail0 = slot0.findByClass('nc-bar-hp-trail')!;
      expect(trail0.style.transform).toBe('scaleX(1)');

      // Shield rises to 60 inside the 180ms hold window (denom: 100 -> 120; 100/120 = 0.8333)
      const shieldedWater = { ...damagedWater, shield: 60 };
      hud.update(makeBattleVm([shieldedWater]), { isPreview: false });
      expect(trail0.style.transform).toBe('scaleX(0.8333)');

      // Follow-up hit while trail is holding preserves highest hpTrailHp (100) under new denom
      const hitAgainWater = { ...shieldedWater, hp: 40, shield: 60 };
      hud.update(makeBattleVm([hitAgainWater]), { isPreview: false });
      expect(trail0.style.transform).toBe('scaleX(1)');
    } finally {
      hud.destroy();
    }
  });
});
