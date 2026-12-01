import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { mountHud } from '../src/ui/hud';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { BindingTelemetryView, UiViewModel, UnitView } from '../src/ui/viewModel';

// =============================================================================
// Lightweight Headless DOM Harness with Style / Text / Class Write Spies
// =============================================================================

function createStubCanvas2dContext(): CanvasRenderingContext2D {
  return {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    globalAlpha: 1,
    shadowBlur: 0,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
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
    fill() {},
    stroke() {},
    fillText() {},
    strokeText() {},
    measureText: () => ({ width: 20 }),
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
  } as unknown as CanvasRenderingContext2D;
}

class FakeNode {
  public parentNode: FakeNode | null = null;
}

class FakeElement extends FakeNode {
  public readonly tagName: string;
  public id = '';
  public hidden = false;
  public disabled = false;
  public type = '';
  public title = '';
  public tabIndex = 0;
  public isContentEditable = false;
  public width = 0;
  public height = 0;
  public readonly styleWriteCounts: Record<string, number> = {};
  public readonly style: Record<string, string>;
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners = new Map<string, Set<(ev: unknown) => void>>();
  public textWriteCount = 0;
  public classWriteCount = 0;
  public replaceChildrenCount = 0;

  private _className = '';
  private _text = '';
  private readonly _ctx: CanvasRenderingContext2D | null;

  public readonly classList = {
    add: (...tokens: string[]): void => {
      for (const token of tokens) this.classList.toggle(token, true);
    },
    remove: (...tokens: string[]): void => {
      for (const token of tokens) this.classList.toggle(token, false);
    },
    contains: (token: string): boolean =>
      this._className.split(/\s+/).filter(Boolean).includes(token),
    toggle: (token: string, force?: boolean): boolean => {
      const list = this._className.split(/\s+/).filter(Boolean);
      const has = list.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) {
        list.push(token);
      } else if (!want && has) {
        list.splice(list.indexOf(token), 1);
      }
      this.classWriteCount += 1;
      this._className = list.join(' ');
      return want;
    },
  };

  constructor(tagName: string) {
    super();
    this.tagName = tagName.toUpperCase();
    this._ctx = this.tagName === 'CANVAS' ? createStubCanvas2dContext() : null;
    const rawStyle: Record<string, string> = {};
    const counts = this.styleWriteCounts;
    this.style = new Proxy(rawStyle, {
      set(target, prop, value): boolean {
        const key = String(prop);
        counts[key] = (counts[key] ?? 0) + 1;
        target[key] = String(value);
        return true;
      },
    });
  }

  public get className(): string {
    return this._className;
  }

  public set className(val: string) {
    this.classWriteCount += 1;
    this._className = val;
  }

  public get parentElement(): FakeElement | null {
    return this.parentNode instanceof FakeElement ? this.parentNode : null;
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(val: string) {
    this.textWriteCount += 1;
    this._text = val;
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
  }

  public appendChild<T extends FakeElement>(child: T): T {
    if (child.parentNode instanceof FakeElement) {
      const prevIdx = child.parentNode.children.indexOf(child);
      if (prevIdx >= 0) child.parentNode.children.splice(prevIdx, 1);
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    this.replaceChildrenCount += 1;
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
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
    if (name === 'id') this.id = String(value);
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  public addEventListener(type: string, listener: (ev: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  public removeEventListener(type: string, listener: (ev: unknown) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  public blur(): void {}
  public focus(): void {}

  public contains(other: FakeNode | null): boolean {
    let cur = other;
    while (cur !== null) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  public closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (selector === '[data-skill-slot]' && cur.dataset.skillSlot !== undefined) {
        return cur;
      }
      cur = cur.parentElement;
    }
    return null;
  }

  public getContext(type: string): CanvasRenderingContext2D | null {
    if (this.tagName !== 'CANVAS' || type !== '2d') return null;
    return this._ctx;
  }

  public findAll(pred: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    if (pred(this)) out.push(this);
    for (const c of this.children) {
      out.push(...c.findAll(pred));
    }
    return out;
  }

  public findByClass(token: string): FakeElement | null {
    return this.findAll((el) => el.classList.contains(token))[0] ?? null;
  }
}

interface InstalledFakeDom {
  readonly host: FakeElement;
  restore(): void;
}

function installFakeDom(): InstalledFakeDom {
  const prevWindow = (globalThis as Record<string, unknown>).window;
  const prevDocument = (globalThis as Record<string, unknown>).document;
  const prevHTMLElement = (globalThis as Record<string, unknown>).HTMLElement;
  const prevElement = (globalThis as Record<string, unknown>).Element;

  const host = new FakeElement('div');
  const fakeDocument = {
    createElement: (tag: string) => new FakeElement(tag),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const fakeWindow = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener: () => {},
    removeEventListener: () => {},
    matchMedia: () => ({ matches: false }),
  };

  (globalThis as Record<string, unknown>).document = fakeDocument;
  (globalThis as Record<string, unknown>).window = fakeWindow;
  (globalThis as Record<string, unknown>).HTMLElement = FakeElement;
  (globalThis as Record<string, unknown>).Element = FakeElement;

  return {
    host,
    restore() {
      (globalThis as Record<string, unknown>).window = prevWindow;
      (globalThis as Record<string, unknown>).document = prevDocument;
      (globalThis as Record<string, unknown>).HTMLElement = prevHTMLElement;
      (globalThis as Record<string, unknown>).Element = prevElement;
    },
  };
}

let activeDom: InstalledFakeDom | null = null;
afterEach(() => {
  if (activeDom) {
    activeDom.restore();
    activeDom = null;
  }
});

// =============================================================================
// Fixture Builders
// =============================================================================

function makeBattleVm(overrides?: {
  readonly binding?: Partial<BindingTelemetryView>;
  readonly breakdown?: Partial<BindingTelemetryView['breakdown']>;
  readonly party?: readonly UnitView[];
  readonly allies?: readonly UnitView[];
}): UiViewModel {
  const base = createPreviewViewModelSource('battle').getSnapshot();
  const baseBinding = base.battle!.binding!;
  const nextBreakdown: BindingTelemetryView['breakdown'] = {
    ...baseBinding.breakdown,
    ...(overrides?.breakdown ?? {}),
  };
  const nextBinding: BindingTelemetryView = {
    ...baseBinding,
    ...(overrides?.binding ?? {}),
    breakdown: nextBreakdown,
  };
  const nextParty = overrides?.party ?? base.party;
  const nextAllies = overrides?.allies ?? overrides?.party ?? base.battle!.allies;
  return {
    ...base,
    phase: 'battle',
    party: nextParty,
    battle: {
      ...base.battle!,
      allies: nextAllies,
      binding: nextBinding,
    },
  };
}

function estimateTextPx(text: string, fontSizePx: number): number {
  let width = 0;
  for (const ch of text) {
    if (ch === ' ') {
      width += fontSizePx * 0.28;
    } else if (/[\u4e00-\u9fff（）—：]/.test(ch)) {
      width += fontSizePx * 1.0;
    } else if (/[▲▼✕✓×]/.test(ch)) {
      width += fontSizePx * 0.85;
    } else {
      width += fontSizePx * 0.62;
    }
  }
  return width;
}

// =============================================================================
// Suite 1: Audit Finding 2 [P1] — Binding Bar 5th Factor Chip Overflow Guard
// =============================================================================

describe('R51-Fix-B Finding 2 [P1]: Binding factor compact mode, length threshold, memoization & width budget', () => {
  it('keeps full chip labels and omits .nc-binding-factors--compact when bondConditionLabel is absent OR relicAffixBonusPct is 0/undefined', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);

    const bindingFactors = activeDom.host.findByClass('nc-binding-factors')!;
    const [baseChip, weakChip, clanChip, hostChip, bonusChip] = bindingFactors.children;
    const weakText = weakChip!.children[1]!;
    const clanText = clanChip!.children[0]!;
    const hostText = hostChip!.children[1]!;

    // Case A: bonus visible (+5%), bondConditionLabel absent -> full labels, NO --compact class
    hud.update(
      makeBattleVm({
        binding: {
          bondConditionLabel: null,
          bondConditionProgress: null,
        },
        breakdown: {
          basePct: 44,
          weaknessBonusPct: 0,
          sameClanCount: 0,
          sameClanBonusPct: 0,
          hostilityPenaltyPct: 11,
          relicAffixBonusPct: 5,
        },
      }),
      { isPreview: false },
    );

    expect(bindingFactors.classList.contains('nc-binding-factors--compact')).toBe(false);
    expect(baseChip!.textContent).toBe('基础 44%');
    expect(weakText.textContent).toBe('▲ 虚弱 +0%');
    expect(clanText.textContent).toBe('▲ 同族×0 +0%');
    expect(hostText.textContent).toBe('▼ 敌意 -11%');
    expect(bonusChip!.hidden).toBe(false);
    expect(bonusChip!.textContent).toBe('▲ 契修 +5%');

    // Case B: long Boss condition active, bonus absent (0) -> full labels, NO --compact class
    hud.update(
      makeBattleVm({
        binding: {
          bondConditionLabel: '需将目标生命压至 50% 以下',
          bondConditionProgress: '当前 64%',
          conditionMet: false,
        },
        breakdown: {
          basePct: 30,
          weaknessBonusPct: 16,
          sameClanCount: 1,
          sameClanBonusPct: 10,
          hostilityPenaltyPct: 18,
          relicAffixBonusPct: 0,
        },
      }),
      { isPreview: false },
    );

    expect(bindingFactors.classList.contains('nc-binding-factors--compact')).toBe(false);
    expect(baseChip!.textContent).toBe('基础 30%');
    expect(weakText.textContent).toBe('▲ 虚弱 +16%');
    expect(clanText.textContent).toBe('▲ 同族×1 +10%');
    expect(hostText.textContent).toBe('▼ 敌意 -18%');
    expect(bonusChip!.hidden).toBe(true);

    hud.destroy();
  });

  it('applies .nc-binding-factors--compact while keeping full readable chip labels on short (<16-char) condition pills without progress (preserving r50 contract)', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);

    const bindingFactors = activeDom.host.findByClass('nc-binding-factors')!;
    const conditionPill = activeDom.host.findByClass('nc-condition-pill')!;
    const [baseChip, weakChip, clanChip, hostChip, bonusChip] = bindingFactors.children;
    const weakText = weakChip!.children[1]!;
    const clanText = clanChip!.children[0]!;
    const hostText = hostChip!.children[1]!;

    // Preview-style short condition: '✓ 条件达成：需先击破其护盾' (13 chars < 16, no progress) + +18% bonus
    hud.update(
      makeBattleVm({
        binding: {
          bondConditionLabel: '需先击破其护盾',
          bondConditionProgress: null,
          conditionMet: true,
        },
        breakdown: {
          basePct: 50,
          weaknessBonusPct: 24,
          sameClanCount: 0,
          sameClanBonusPct: 0,
          hostilityPenaltyPct: 12,
          relicAffixBonusPct: 18,
        },
      }),
      { isPreview: false },
    );

    expect(conditionPill.textContent).toBe('✓ 条件达成：需先击破其护盾');
    expect(conditionPill.textContent.length).toBeLessThan(16);
    expect(bindingFactors.classList.contains('nc-binding-factors--compact')).toBe(true);
    expect(baseChip!.textContent).toBe('基础 50%');
    expect(weakText.textContent).toBe('▲ 虚弱 +24%');
    expect(clanText.textContent).toBe('▲ 同族×0 +0%');
    expect(hostText.textContent).toBe('▼ 敌意 -12%');
    expect(bonusChip!.textContent).toBe('▲ 契修 +18%');
    expect(bonusChip!.title).toBe('遗物与当前主战词条净结契修正（+18%）');
    expect(bonusChip!.getAttribute('aria-label')).toBe('遗物与当前主战词条净结契修正（+18%）');

    // Negative bonus on same short condition stays full label too
    hud.update(
      makeBattleVm({
        binding: {
          bondConditionLabel: '需先击破其护盾',
          bondConditionProgress: null,
          conditionMet: true,
        },
        breakdown: {
          basePct: 50,
          weaknessBonusPct: 24,
          sameClanCount: 0,
          sameClanBonusPct: 0,
          hostilityPenaltyPct: 12,
          relicAffixBonusPct: -19,
        },
      }),
      { isPreview: false },
    );
    expect(bindingFactors.classList.contains('nc-binding-factors--compact')).toBe(true);
    expect(bonusChip!.textContent).toBe('▼ 契修 -19%');

    hud.destroy();
  });

  it('switches all 5 chips to compact labels + .nc-binding-factors--compact on >=16-char or progress condition pills while preserving full title & aria-label tooltips', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);

    const bindingFactors = activeDom.host.findByClass('nc-binding-factors')!;
    const conditionPill = activeDom.host.findByClass('nc-condition-pill')!;
    const [baseChip, weakChip, clanChip, hostChip, bonusChip] = bindingFactors.children;
    const weakText = weakChip!.children[1]!;
    const clanText = clanChip!.children[0]!;
    const hostText = hostChip!.children[1]!;

    // 1. Worst-case Boss progress pill: '✕ 未满足：需将目标生命压至 50% 以下（当前 64%）' (len >= 16 AND progress present)
    hud.update(
      makeBattleVm({
        binding: {
          bondConditionLabel: '需将目标生命压至 50% 以下',
          bondConditionProgress: '当前 64%',
          conditionMet: false,
        },
        breakdown: {
          basePct: 30,
          weaknessBonusPct: 16,
          sameClanCount: 1,
          sameClanBonusPct: 10,
          hostilityPenaltyPct: 18,
          relicAffixBonusPct: 12,
        },
      }),
      { isPreview: false },
    );

    expect(conditionPill.textContent).toBe('✕ 未满足：需将目标生命压至 50% 以下（当前 64%）');
    expect(bindingFactors.classList.contains('nc-binding-factors--compact')).toBe(true);
    expect(baseChip!.textContent).toBe('基础30%');
    expect(weakText.textContent).toBe('▲弱+16%');
    expect(clanText.textContent).toBe('▲同×1+10%');
    expect(hostText.textContent).toBe('▼敌-18%');
    expect(bonusChip!.textContent).toBe('▲契+12%');

    // Full descriptive title & aria-label tooltips MUST be preserved on all 5 chips
    expect(baseChip!.title).toContain('基础');
    expect(baseChip!.title).toContain('30%');
    expect(baseChip!.getAttribute('aria-label')).toBe(baseChip!.title);

    expect(weakChip!.title).toContain('虚弱');
    expect(weakChip!.title).toContain('+16%');
    expect(weakChip!.getAttribute('aria-label')).toBe(weakChip!.title);

    expect(clanChip!.title).toContain('同族×1');
    expect(clanChip!.title).toContain('+10%');
    expect(clanChip!.getAttribute('aria-label')).toBe(clanChip!.title);

    expect(hostChip!.title).toContain('敌意');
    expect(hostChip!.title).toContain('-18%');
    expect(hostChip!.getAttribute('aria-label')).toBe(hostChip!.title);

    expect(bonusChip!.title).toBe('遗物与当前主战词条净结契修正（+12%）');
    expect(bonusChip!.getAttribute('aria-label')).toBe('遗物与当前主战词条净结契修正（+12%）');

    // 2. Negative bonus with >=16-char condition WITHOUT progress ('✕ 未满足：目标需叠满 3 层虚弱', len 17)
    hud.update(
      makeBattleVm({
        binding: {
          bondConditionLabel: '目标需叠满 3 层虚弱',
          bondConditionProgress: null,
          conditionMet: false,
        },
        breakdown: {
          basePct: 20,
          weaknessBonusPct: 32,
          sameClanCount: 2,
          sameClanBonusPct: 16,
          hostilityPenaltyPct: 12,
          relicAffixBonusPct: -9,
        },
      }),
      { isPreview: false },
    );
    expect(conditionPill.textContent).toBe('✕ 未满足：目标需叠满 3 层虚弱');
    expect(conditionPill.textContent.length).toBeGreaterThanOrEqual(16);
    expect(bindingFactors.classList.contains('nc-binding-factors--compact')).toBe(true);
    expect(baseChip!.textContent).toBe('基础20%');
    expect(weakText.textContent).toBe('▲弱+32%');
    expect(clanText.textContent).toBe('▲同×2+16%');
    expect(hostText.textContent).toBe('▼敌-12%');
    expect(bonusChip!.textContent).toBe('▼契-9%');
    expect(bonusChip!.title).toBe('遗物与当前主战词条净结契修正（-9%）');

    // 3. Short label WITH bondConditionProgress ('0/1') ALSO switches to compact labels
    hud.update(
      makeBattleVm({
        binding: {
          bondConditionLabel: '需先击破其护盾',
          bondConditionProgress: '0/1',
          conditionMet: false,
        },
        breakdown: {
          basePct: 40,
          weaknessBonusPct: 8,
          sameClanCount: 0,
          sameClanBonusPct: 0,
          hostilityPenaltyPct: 6,
          relicAffixBonusPct: 6,
        },
      }),
      { isPreview: false },
    );
    expect(bindingFactors.classList.contains('nc-binding-factors--compact')).toBe(true);
    expect(baseChip!.textContent).toBe('基础40%');
    expect(weakText.textContent).toBe('▲弱+8%');
    expect(clanText.textContent).toBe('▲同×0+0%');
    expect(hostText.textContent).toBe('▼敌-6%');
    expect(bonusChip!.textContent).toBe('▲契+6%');

    // 4. Clearing battle cleanly removes --compact class and hides factorBonusChip
    hud.update({ ...makeBattleVm(), phase: 'explore', battle: null }, { isPreview: false });
    expect(bindingFactors.classList.contains('nc-binding-factors--compact')).toBe(false);
    expect(bonusChip!.hidden).toBe(true);

    // 5. Memoization invalidation when ONLY conditionText crosses the compact threshold while all 5 numeric values stay identical
    const sameNumbersBreakdown: Partial<BindingTelemetryView['breakdown']> = {
      basePct: 35,
      weaknessBonusPct: 16,
      sameClanCount: 1,
      sameClanBonusPct: 10,
      hostilityPenaltyPct: 12,
      relicAffixBonusPct: 8,
    };
    hud.update(
      makeBattleVm({
        binding: {
          bondConditionLabel: '需先击破其护盾',
          bondConditionProgress: null,
          conditionMet: true,
        },
        breakdown: sameNumbersBreakdown,
      }),
      { isPreview: false },
    );
    expect(bindingFactors.classList.contains('nc-binding-factors--compact')).toBe(true);
    expect(baseChip!.textContent).toBe('基础 35%');
    expect(bonusChip!.textContent).toBe('▲ 契修 +8%');

    // Same numbers, now progress appears -> must immediately invalidate memo keys and switch to compact labels!
    hud.update(
      makeBattleVm({
        binding: {
          bondConditionLabel: '需先击破其护盾',
          bondConditionProgress: '0/1',
          conditionMet: false,
        },
        breakdown: sameNumbersBreakdown,
      }),
      { isPreview: false },
    );
    expect(bindingFactors.classList.contains('nc-binding-factors--compact')).toBe(true);
    expect(baseChip!.textContent).toBe('基础35%');
    expect(weakText.textContent).toBe('▲弱+16%');
    expect(clanText.textContent).toBe('▲同×1+10%');
    expect(hostText.textContent).toBe('▼敌-12%');
    expect(bonusChip!.textContent).toBe('▲契+8%');

    // Same numbers, now bondConditionLabel cleared -> must remove --compact class AND revert to full labels!
    hud.update(
      makeBattleVm({
        binding: {
          bondConditionLabel: null,
          bondConditionProgress: null,
          conditionMet: true,
        },
        breakdown: sameNumbersBreakdown,
      }),
      { isPreview: false },
    );
    expect(bindingFactors.classList.contains('nc-binding-factors--compact')).toBe(false);
    expect(baseChip!.textContent).toBe('基础 35%');
    expect(weakText.textContent).toBe('▲ 虚弱 +16%');
    expect(clanText.textContent).toBe('▲ 同族×1 +10%');
    expect(hostText.textContent).toBe('▼ 敌意 -12%');
    expect(bonusChip!.textContent).toBe('▲ 契修 +8%');

    // Absent basePct hides factorBaseChip and clears its tooltip/aria-label
    hud.update(
      makeBattleVm({
        binding: {
          bondConditionLabel: null,
          bondConditionProgress: null,
        },
        breakdown: {
          basePct: undefined,
          weaknessBonusPct: 16,
          sameClanCount: 1,
          sameClanBonusPct: 10,
          hostilityPenaltyPct: 12,
          relicAffixBonusPct: 8,
        },
      }),
      { isPreview: false },
    );
    expect(baseChip!.hidden).toBe(true);
    expect(baseChip!.textContent).toBe('');
    expect(baseChip!.getAttribute('aria-label')).toBeNull();

    hud.destroy();
  });

  it('memoizes all 5 factor chips and .nc-binding-factors--compact with zero redundant DOM writes on unchanged frames', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);

    const bindingFactors = activeDom.host.findByClass('nc-binding-factors')!;
    const [baseChip, weakChip, clanChip, hostChip, bonusChip] = bindingFactors.children;
    const weakText = weakChip!.children[1]!;
    const clanText = clanChip!.children[0]!;
    const hostText = hostChip!.children[1]!;

    const vm = makeBattleVm({
      binding: {
        bondConditionLabel: '需将目标生命压至 50% 以下',
        bondConditionProgress: '当前 64%',
        conditionMet: false,
      },
      breakdown: {
        basePct: 30,
        weaknessBonusPct: 16,
        sameClanCount: 1,
        sameClanBonusPct: 10,
        hostilityPenaltyPct: 18,
        relicAffixBonusPct: 12,
      },
    });

    hud.update(vm, { isPreview: false });

    const before = {
      factorsClass: bindingFactors.classWriteCount,
      baseText: baseChip!.textWriteCount,
      weakText: weakText.textWriteCount,
      clanText: clanText.textWriteCount,
      hostText: hostText.textWriteCount,
      bonusText: bonusChip!.textWriteCount,
      bonusClass: bonusChip!.classWriteCount,
    };

    // Identical subsequent ticks must do ZERO redundant DOM mutations
    hud.update(vm, { isPreview: false });
    hud.update(vm, { isPreview: false });

    expect(bindingFactors.classWriteCount).toBe(before.factorsClass);
    expect(baseChip!.textWriteCount).toBe(before.baseText);
    expect(weakText.textWriteCount).toBe(before.weakText);
    expect(clanText.textWriteCount).toBe(before.clanText);
    expect(hostText.textWriteCount).toBe(before.hostText);
    expect(bonusChip!.textWriteCount).toBe(before.bonusText);
    expect(bonusChip!.classWriteCount).toBe(before.bonusClass);

    hud.destroy();
  });

  it('verifies mathematical width budget at 1280x720 (756px inner binding bar): compact 5 chips + longest Boss condition pill <= 756px (zero truncation)', () => {
    const INNER_BAR_WIDTH_720P = 756; // min(778px, 100%) - 20px horizontal padding - 2px border
    const BOTTOM_ROW_GAP = 6;
    const CHIP_GAP = 3;
    const CHIP_CHROME_PX = 12; // 1px 5px padding (10px) + 2px border
    const ICON_AND_GAP_PX = 17; // 13px canvas icon + 4px gap
    const PILL_CHROME_PX = 20; // 2px 9px padding (18px) + 2px border
    const FONT_XS = 11; // var(--nc-fs-xs) at 720p

    const compactChips = [
      { label: '基础30%', hasIcon: false },
      { label: '▲弱+32%', hasIcon: true },
      { label: '▲同×2+16%', hasIcon: false },
      { label: '▼敌-18%', hasIcon: true },
      { label: '▲契+16%', hasIcon: false },
    ];
    const compactFactorsWidth =
      compactChips.reduce(
        (sum, chip) =>
          sum + estimateTextPx(chip.label, FONT_XS) + CHIP_CHROME_PX + (chip.hasIcon ? ICON_AND_GAP_PX : 0),
        0,
      ) +
      CHIP_GAP * (compactChips.length - 1);

    const longestBossPill = '✕ 未满足：需将目标生命压至 50% 以下（当前 64%）';
    const longestBossPillWidth = estimateTextPx(longestBossPill, FONT_XS) + PILL_CHROME_PX;

    expect(compactFactorsWidth).toBeLessThanOrEqual(365);
    expect(longestBossPillWidth).toBeLessThanOrEqual(345);
    expect(compactFactorsWidth + BOTTOM_ROW_GAP + longestBossPillWidth).toBeLessThanOrEqual(
      INNER_BAR_WIDTH_720P,
    );

    // Also verify short <=15-char condition pill + 5 full chips fits comfortably within 756px
    const fullChips = [
      { label: '基础 50%', hasIcon: false },
      { label: '▲ 虚弱 +24%', hasIcon: true },
      { label: '▲ 同族×2 +16%', hasIcon: false },
      { label: '▼ 敌意 -18%', hasIcon: true },
      { label: '▲ 契修 +18%', hasIcon: false },
    ];
    const fullFactorsWidth =
      fullChips.reduce(
        (sum, chip) =>
          sum + estimateTextPx(chip.label, FONT_XS) + CHIP_CHROME_PX + (chip.hasIcon ? ICON_AND_GAP_PX : 0),
        0,
      ) +
      CHIP_GAP * (fullChips.length - 1);
    const shortPill = '✓ 条件达成：需先击破其护盾';
    const shortPillWidth = estimateTextPx(shortPill, FONT_XS) + PILL_CHROME_PX;

    expect(fullFactorsWidth + BOTTOM_ROW_GAP + shortPillWidth).toBeLessThanOrEqual(
      INNER_BAR_WIDTH_720P,
    );
  });
});

// =============================================================================
// Suite 2: Audit Finding 4 [P2] — Compositor-Only transform: scaleX(...) Meters
// =============================================================================

describe('R51-Fix-B Finding 4 [P2]: Compositor-only transform: scaleX(...) for live battle meters', () => {
  it('drives .nc-binding-meter-fill via clamped 4-decimal scaleX(...) with memoization, never writes .style.width, and preserves aria-valuenow', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);

    const bindingTrack = activeDom.host.findByClass('nc-binding-meter-track')!;
    const bindingFill = activeDom.host.findByClass('nc-binding-meter-fill')!;

    // 1. 62% -> scaleX(0.62), zero .style.width writes
    const vm62 = makeBattleVm({ binding: { chancePct: 62 } });
    hud.update(vm62, { isPreview: false });

    expect(bindingTrack.getAttribute('aria-valuenow')).toBe('62');
    expect(bindingFill.style.transform).toBe('scaleX(0.62)');
    expect(bindingFill.style.width).toBeUndefined();
    expect(bindingFill.styleWriteCounts.width ?? 0).toBe(0);

    // 2. Memoization: unchanged frame performs ZERO extra style.transform writes
    const transformWritesAfter62 = bindingFill.styleWriteCounts.transform ?? 0;
    hud.update(vm62, { isPreview: false });
    hud.update(vm62, { isPreview: false });
    expect(bindingFill.styleWriteCounts.transform ?? 0).toBe(transformWritesAfter62);

    // 3. Out-of-range clamp: 135% -> scaleX(1), -10% -> scaleX(0)
    hud.update(makeBattleVm({ binding: { chancePct: 135 } }), { isPreview: false });
    expect(bindingTrack.getAttribute('aria-valuenow')).toBe('100');
    expect(bindingFill.style.transform).toBe('scaleX(1)');

    hud.update(makeBattleVm({ binding: { chancePct: -10 } }), { isPreview: false });
    expect(bindingTrack.getAttribute('aria-valuenow')).toBe('0');
    expect(bindingFill.style.transform).toBe('scaleX(0)');

    // 4. Battle exit resets meter cleanly without touching .style.width
    hud.update({ ...vm62, phase: 'explore', battle: null }, { isPreview: false });
    expect(bindingFill.style.transform).toBe('scaleX(0)');
    expect(bindingFill.styleWriteCounts.width ?? 0).toBe(0);

    hud.destroy();
  });

  it('drives .nc-bar-hp via scaleX(...) and .nc-bar-shield via translateX(hpPct%) scaleX(shieldRatio), clamps overshield, memoizes writes, and never writes .style.width', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);

    const base = createPreviewViewModelSource('battle').getSnapshot();
    const templateUnit = base.party[0]!;

    const makeParty = (
      u0: Partial<UnitView>,
      u1?: Partial<UnitView>,
      u2?: Partial<UnitView>,
    ): readonly UnitView[] => {
      const list: UnitView[] = [{ ...templateUnit, instanceId: 'a0', isActive: true, ...u0 }];
      if (u1) list.push({ ...templateUnit, instanceId: 'a1', isActive: false, ...u1 });
      if (u2) list.push({ ...templateUnit, instanceId: 'a2', isActive: false, ...u2 });
      return list;
    };

    // Slot 0: 60/100 HP + 25 shield -> hpRatio=0.6, shield=translateX(60%) scaleX(0.25)
    // Slot 1: 100/100 HP + 50 overshield -> denom=150 -> hpRatio=0.6667, shield=translateX(66.67%) scaleX(0.3333)
    // Slot 2: 20/100 low HP + 0 shield -> hpRatio=0.2, --low class, shield hidden
    const party1 = makeParty(
      { hp: 60, maxHp: 100, shield: 25, charge: 1, maxCharge: 4 },
      { hp: 100, maxHp: 100, shield: 50, charge: 0, maxCharge: 4 },
      { hp: 20, maxHp: 100, shield: 0, charge: 2, maxCharge: 4 },
    );
    hud.update(makeBattleVm({ party: party1 }), { isPreview: false });

    const slots = activeDom.host.findAll((el) => el.classList.contains('nc-party-slot'));
    expect(slots).toHaveLength(3);

    const hp0 = slots[0]!.findByClass('nc-bar-hp')!;
    const sh0 = slots[0]!.findByClass('nc-bar-shield')!;
    const hp1 = slots[1]!.findByClass('nc-bar-hp')!;
    const sh1 = slots[1]!.findByClass('nc-bar-shield')!;
    const hp2 = slots[2]!.findByClass('nc-bar-hp')!;
    const sh2 = slots[2]!.findByClass('nc-bar-shield')!;

    // Slot 0 exact compositor transforms
    expect(hp0.style.transform).toBe('scaleX(0.6)');
    expect(sh0.style.transform).toBe('translateX(60%) scaleX(0.25)');
    expect(sh0.hidden).toBe(false);
    expect(hp0.classList.contains('nc-bar-hp--low')).toBe(false);

    // Slot 1 overshield math: hpRatio + shieldRatio <= 1
    expect(hp1.style.transform).toBe('scaleX(0.6667)');
    expect(sh1.style.transform).toBe('translateX(66.67%) scaleX(0.3333)');
    expect(sh1.hidden).toBe(false);

    // Slot 2 low HP + zero shield
    expect(hp2.style.transform).toBe('scaleX(0.2)');
    expect(hp2.classList.contains('nc-bar-hp--low')).toBe(true);
    expect(sh2.hidden).toBe(true);

    // ZERO .style.width writes across all HP & Shield meters
    for (const bar of [hp0, sh0, hp1, sh1, hp2, sh2]) {
      expect(bar.style.width).toBeUndefined();
      expect(bar.styleWriteCounts.width ?? 0).toBe(0);
    }

    // Memoization even when non-vital fields (charge) change on the same unit: 0 extra transform writes!
    const hp0WritesBefore = hp0.styleWriteCounts.transform ?? 0;
    const sh0WritesBefore = sh0.styleWriteCounts.transform ?? 0;
    const party1ChargeTick = makeParty(
      { hp: 60, maxHp: 100, shield: 25, charge: 2, maxCharge: 4 },
      { hp: 100, maxHp: 100, shield: 50, charge: 0, maxCharge: 4 },
      { hp: 20, maxHp: 100, shield: 0, charge: 2, maxCharge: 4 },
    );
    hud.update(makeBattleVm({ party: party1ChargeTick }), { isPreview: false });
    expect(hp0.styleWriteCounts.transform ?? 0).toBe(hp0WritesBefore);
    expect(sh0.styleWriteCounts.transform ?? 0).toBe(sh0WritesBefore);

    // Fainted unit resets HP & shield bars cleanly to 0 scale and hides shield
    const partyFainted = makeParty(
      { hp: 0, maxHp: 100, shield: 15, charge: 0, maxCharge: 4 },
      undefined,
      undefined,
    );
    hud.update(makeBattleVm({ party: partyFainted }), { isPreview: false });
    expect(hp0.style.transform).toBe('scaleX(0)');
    expect(sh0.style.transform).toBe('translateX(0%) scaleX(0)');
    expect(sh0.hidden).toBe(true);
    // Empty slot 1 resets cleanly too
    expect(hp1.style.transform).toBe('scaleX(0)');
    expect(sh1.style.transform).toBe('translateX(0%) scaleX(0)');
    expect(sh1.hidden).toBe(true);
    expect(hp0.styleWriteCounts.width ?? 0).toBe(0);
    expect(sh0.styleWriteCounts.width ?? 0).toBe(0);

    hud.destroy();
  });

  it('static guard: src/ui/hud.ts contains zero .style.width writes on bindingFill, hpBar, or shieldBar', () => {
    const hudSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/ui/hud.ts'), 'utf8');
    expect(hudSrc).not.toMatch(/bindingFill\.style\.width/);
    expect(hudSrc).not.toMatch(/hpBar\.style\.width/);
    expect(hudSrc).not.toMatch(/shieldBar\.style\.width/);
  });
});

// =============================================================================
// Suite 3: Task 3 — Active Ally Card Status Row Hygiene (4+ Status Tags)
// =============================================================================

describe('R51-Fix-B Hygiene: Active ally status row handles charge + EOT + 4+ status tags cleanly without overflow or copy drift', () => {
  it('renders [充能 1/4], [末-2], and caps 4+ status pills to 2 visible + +2 overflow chip with aggregated tooltip and memoized writes', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);

    const base = createPreviewViewModelSource('battle').getSnapshot();
    const activeUnit: UnitView = {
      ...base.party[0]!,
      isActive: true,
      hp: 42,
      maxHp: 60,
      shield: 8,
      charge: 1,
      maxCharge: 4,
      eotWarning: {
        badgeLabel: '末-2',
        corrodeDamage: 2,
        echoDamage: 0,
        totalDamage: 2,
        netHpDamage: 2,
        lethalRisk: false,
        tooltip: '回合末侵蚀 -2 气血',
      },
      statuses: [
        { id: 'echo', shortLabel: '鸣', stacks: 2, duration: 2, tone: 'echo' },
        { id: 'vulnerable', shortLabel: '易伤', stacks: 2, duration: 2, tone: 'debuff' },
        { id: 'corrode', shortLabel: '蚀', stacks: 3, duration: 2, tone: 'corrode' },
        { id: 'seal', shortLabel: '印', stacks: 3, duration: 2, tone: 'seal' },
      ],
    };

    const vm = makeBattleVm({ party: [activeUnit] });
    hud.update(vm, { isPreview: false });

    const slot0 = activeDom.host.findAll((el) => el.classList.contains('nc-party-slot'))[0]!;
    const statusRow = slot0.findByClass('nc-slot-status-row')!;
    const eotBadge = statusRow.findByClass('nc-eot-badge')!;
    const pillsWrap = statusRow.findByClass('nc-status-pills')!;

    expect(statusRow.textContent).toContain('充能 1/4');
    expect(eotBadge.hidden).toBe(false);
    expect(eotBadge.textContent).toBe('末-2');

    // Strictly capped to 2 visible status badges (`鸣2`, `易伤2`) + `+2` overflow chip = 3 children
    expect(pillsWrap.hidden).toBe(false);
    expect(pillsWrap.children).toHaveLength(3);
    expect(pillsWrap.children[0]!.textContent).toBe('鸣2');
    expect(pillsWrap.children[1]!.textContent).toBe('易伤2');
    expect(pillsWrap.children[2]!.textContent).toBe('+2');
    expect(pillsWrap.children[2]!.title).toContain('蚀×3');
    expect(pillsWrap.children[2]!.title).toContain('刻印 3 层');

    // Memoization: identical frame does 0 extra replaceChildren calls
    const replaceBefore = pillsWrap.replaceChildrenCount;
    hud.update(vm, { isPreview: false });
    expect(pillsWrap.replaceChildrenCount).toBe(replaceBefore);

    hud.destroy();
  });
});
