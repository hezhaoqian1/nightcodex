/**
 * W3: Sanctuary (憩息火盆) Situational Decision Clarity & Boundary Hardening
 * Strict RED -> GREEN verification suite:
 * 1. Pure helper `resolveSanctuaryDecisionAdvice` covering all 5 tactical branches & threshold boundaries
 * 2. Live DOM mount of `.nc-sanctuary-advice` inside `.nc-sanctuary-header` right after `.nc-sanctuary-status`
 * 3. Copy redlines (<= 46 chars, zero forbidden terms, zero modern slang, zero English stat abbrevs,
 *    zero false Option B HP/revive claims)
 * 4. Boundary resilience (null/undefined/array/primitive prompts, NaN/Infinity/-5/1e25 floor & counts,
 *    floor strictly clamped to [1, 99], zero scientific-notation leaks)
 * 5. Zero redundant DOM writes on unchanged `update()`, zero `JSON.stringify`, clean reset on
 *    `update(null)` and `destroy()`, focus order & [1]/[2]/[0]/[S]/[Esc] keyboard contracts untouched
 * 6. Full `src/ui/styles.css` redline audit, single `.nc-sanctuary-advice` rule, WCAG AA contrast,
 *    and r13 / r22 cascade & focus-ring invariants preserved
 */

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { contrastRatio, hexToRgb } from '../src/render/palette';
import { createRun, step, type RunState } from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import {
  mountSanctuaryModal,
  resolveSanctuaryDecisionAdvice,
} from '../src/ui/sanctuaryModal';
import type { SanctuaryPromptView } from '../src/ui/viewModel';
import {
  auditStylesCssRedlines,
  stripCssCommentsAndStrings,
} from './helpers/stylesCssRedlines';

const WORKTREE_ROOT = path.resolve(__dirname, '..');

const MODERN_SLANG_RE =
  /(?:普攻|掉血|集火|面板|构筑|破防|大招|真伤|吃满|遗物池|血线|气血压线|爆发输出|速攻收割)/;
const ENGLISH_STAT_RE = /\b(?:HP|ATK|DEF|SPD)\b/;
const FALSE_HP_PACT_RE =
  /(?:压低敌兽血量|血量压低|压低血量|压血增契|血量越低.{0,4}结契|残血.{0,4}结契率|气血越低.{0,4}结契)/;
const SCIENTIFIC_NOTATION_RE = /\b\d+(?:\.\d+)?e[+-]\d+\b/i;

const EXPECTED_ADVICE = {
  fainted: '建议：队内已有倒地夜兽，优先按 [1] 燃灯复苏全队，或按 [0] 暂留稍后折返。',
  fullHpHighHostility:
    '建议：全队满血且敌意偏高，可按 [2] 敛息降敌意并攒充能，或按 [0] 暂留火盆。',
  fullHpLowHostility:
    '建议：当前全队满血，按 [1] 会白涨敌意并熄灭火盆，建议按 [0] 暂留待残血再用。',
  injuredHighHostility:
    '建议：本层敌意较高；急需大复选 [1] 燃灯，欲压敌意并小幅回复选 [2] 敛息。',
  injuredNormalHostility:
    '建议：急需续航选 [1] 燃灯大复（涨敌意），欲稳步压敌意攒充能选 [2] 敛息镇魂。',
  injuredZeroDrop:
    '建议：急需续航选 [1] 燃灯大复（涨敌意），欲小幅回血攒充能且不涨敌意选 [2] 敛息。',
} as const;

function makePrompt(overrides: Partial<SanctuaryPromptView> = {}): SanctuaryPromptView {
  return {
    sanctuaryId: 'sanc_f2_01',
    floor: 2,
    floorHostility: 16,
    livingCount: 3,
    faintedCount: 0,
    partyCount: 3,
    kindleLivingHealPct: 45,
    kindleRevivePct: 35,
    kindleHostilityDelta: 10,
    kindleTotalHeal: 72,
    meditateHostilityRelief: 15,
    meditateActualHostilityDelta: -15,
    meditateLivingHealPct: 15,
    meditateTotalHeal: 24,
    meditateChargeGain: 1,
    ...overrides,
  };
}

function assertCleanSanctuaryCopy(text: string, label: string): void {
  expect(findForbiddenTerm(text), `${label} contains forbidden term`).toBeNull();
  expect(text, `${label} contains modern slang`).not.toMatch(MODERN_SLANG_RE);
  expect(ENGLISH_STAT_RE.test(text), `${label} contains English stat abbrev`).toBe(false);
  expect(text, `${label} contains false HP-pact claim`).not.toMatch(FALSE_HP_PACT_RE);
  expect(text, `${label} contains Western star ★`).not.toContain('★');
  expect(text, `${label} leaked undefined`).not.toContain('undefined');
  expect(text, `${label} leaked NaN`).not.toContain('NaN');
  expect(text, `${label} leaked Infinity`).not.toContain('Infinity');
  expect(text, `${label} leaked scientific notation`).not.toMatch(SCIENTIFIC_NOTATION_RE);
}

// =============================================================================
// Headless DOM Harness with Write Counting, Focus Trapping & Capture KeyDown
// =============================================================================

interface ListenerRecord {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

interface DocState {
  activeElement: FakeElement | null;
}

class FakeElement {
  public readonly tagName: string;
  public id = '';
  public type = '';
  public tabIndex = 0;
  public isContentEditable = false;
  public parentNode: FakeElement | null = null;
  public isConnected = true;
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners: ListenerRecord[] = [];
  public writeCount = 0;
  public focusCount = 0;
  public blurCount = 0;

  private _className = '';
  private _hidden = false;
  private _disabled = false;
  private _textContent = '';
  private _title = '';
  public readonly style: Record<string, string>;
  private readonly docState: DocState;

  public readonly classList = {
    add: (...tokens: string[]): void => {
      for (const token of tokens) this.classList.toggle(token, true);
    },
    remove: (...tokens: string[]): void => {
      for (const token of tokens) this.classList.toggle(token, false);
    },
    toggle: (token: string, force?: boolean): boolean => {
      const list = this._className.split(/\s+/).filter(Boolean);
      const has = list.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) {
        list.push(token);
        this.className = list.join(' ');
      } else if (!want && has) {
        list.splice(list.indexOf(token), 1);
        this.className = list.join(' ');
      }
      return want;
    },
    contains: (token: string): boolean =>
      this._className.split(/\s+/).filter(Boolean).includes(token),
  };

  constructor(tagName: string, docState: DocState) {
    this.tagName = tagName.toUpperCase();
    this.docState = docState;
    const rawStyle: Record<string, string> = {};
    this.style = new Proxy(rawStyle, {
      set: (target, prop, value) => {
        this.writeCount += 1;
        target[String(prop)] = String(value);
        return true;
      },
    });
  }

  public get className(): string {
    return this._className;
  }

  public set className(val: string) {
    this.writeCount += 1;
    this._className = val;
  }

  public get hidden(): boolean {
    return this._hidden;
  }

  public set hidden(val: boolean) {
    this.writeCount += 1;
    this._hidden = Boolean(val);
  }

  public get disabled(): boolean {
    return this._disabled;
  }

  public set disabled(val: boolean) {
    this.writeCount += 1;
    this._disabled = Boolean(val);
  }

  public get title(): string {
    return this._title;
  }

  public set title(val: string) {
    this.writeCount += 1;
    this._title = String(val);
  }

  public get textContent(): string {
    if (this.children.length === 0) {
      return this._textContent;
    }
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(val: string) {
    this.writeCount += 1;
    this._textContent = val;
    for (const c of this.children) {
      c.parentNode = null;
      c.isConnected = false;
    }
    this.children.length = 0;
  }

  public appendChild<T extends FakeElement>(child: T): T {
    this.writeCount += 1;
    if (child.parentNode !== null) {
      const idx = child.parentNode.children.indexOf(child);
      if (idx >= 0) child.parentNode.children.splice(idx, 1);
    }
    child.parentNode = this;
    child.isConnected = true;
    this.children.push(child);
    return child;
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    this.writeCount += 1;
    for (const c of this.children) {
      c.parentNode = null;
      c.isConnected = false;
    }
    this.children.length = 0;
    this._textContent = '';
    for (const node of nodes) {
      this.appendChild(node);
    }
  }

  public remove(): void {
    this.writeCount += 1;
    if (this.parentNode !== null) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
    this.isConnected = false;
  }

  public setAttribute(name: string, value: string): void {
    this.writeCount += 1;
    this.attributes.set(name, value);
    if (name === 'id') this.id = value;
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public focus(): void {
    this.focusCount += 1;
    this.docState.activeElement = this;
  }

  public blur(): void {
    this.blurCount += 1;
    if (this.docState.activeElement === this) {
      this.docState.activeElement = null;
    }
  }

  public addEventListener(
    type: string,
    listener: (event: unknown) => void,
    capture = false,
  ): void {
    this.listeners.push({ type, listener, capture: Boolean(capture) });
  }

  public removeEventListener(
    type: string,
    listener: (event: unknown) => void,
    capture = false,
  ): void {
    const idx = this.listeners.findIndex(
      (entry) =>
        entry.type === type &&
        entry.listener === listener &&
        entry.capture === Boolean(capture),
    );
    if (idx >= 0) {
      this.listeners.splice(idx, 1);
    }
  }

  public click(): void {
    for (const entry of [...this.listeners]) {
      if (entry.type === 'click') {
        entry.listener({ target: this });
      }
    }
  }

  public closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (selector === '[role="dialog"]' && cur.attributes.get('role') === 'dialog') {
        return cur;
      }
      if (selector === '[hidden]' && cur.hidden) {
        return cur;
      }
      cur = cur.parentNode;
    }
    return null;
  }

  public querySelectorAll(selector: string): FakeElement[] {
    if (selector === '[role="dialog"]') {
      return this.findAll((el) => el.attributes.get('role') === 'dialog');
    }
    return [];
  }

  public findAll(predicate: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    const walk = (node: FakeElement): void => {
      if (predicate(node)) out.push(node);
      for (const child of node.children) walk(child);
    };
    walk(this);
    return out;
  }

  public findByClass(token: string): FakeElement | null {
    return this.findAll((el) => el.classList.contains(token))[0] ?? null;
  }

  public totalSubtreeWrites(): number {
    let total = this.writeCount;
    for (const child of this.children) {
      total += child.totalSubtreeWrites();
    }
    return total;
  }

  public resetSubtreeWrites(): void {
    this.writeCount = 0;
    for (const child of this.children) {
      child.resetSubtreeWrites();
    }
  }
}

interface InstalledDom {
  readonly host: FakeElement;
  readonly docState: DocState;
  readonly windowListeners: ListenerRecord[];
  dispatchKeyDown(opts: {
    key: string;
    code?: string;
    shiftKey?: boolean;
    repeat?: boolean;
    ctrlKey?: boolean;
    metaKey?: boolean;
    altKey?: boolean;
    target?: unknown;
  }): {
    readonly defaultPrevented: boolean;
    readonly stopped: boolean;
    readonly immediateStopped: boolean;
  };
  restore(): void;
}

function installFakeDom(): InstalledDom {
  const prevDocument = (globalThis as Record<string, unknown>).document;
  const prevWindow = (globalThis as Record<string, unknown>).window;
  const docState: DocState = { activeElement: null };
  const host = new FakeElement('div', docState);
  const windowListeners: ListenerRecord[] = [];

  const fakeDocument = {
    createElement: (tag: string) => new FakeElement(tag, docState),
    get activeElement() {
      return docState.activeElement;
    },
  };

  const fakeWindow = {
    addEventListener: (
      type: string,
      listener: (event: unknown) => void,
      capture = false,
    ): void => {
      windowListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener: (
      type: string,
      listener: (event: unknown) => void,
      capture = false,
    ): void => {
      const idx = windowListeners.findIndex(
        (entry) =>
          entry.type === type &&
          entry.listener === listener &&
          entry.capture === Boolean(capture),
      );
      if (idx >= 0) {
        windowListeners.splice(idx, 1);
      }
    },
  };

  (globalThis as Record<string, unknown>).document = fakeDocument;
  (globalThis as Record<string, unknown>).window = fakeWindow;

  return {
    host,
    docState,
    windowListeners,
    dispatchKeyDown(opts) {
      let defaultPrevented = false;
      let stopped = false;
      let immediateStopped = false;
      const event = {
        key: opts.key,
        code: opts.code ?? '',
        shiftKey: opts.shiftKey ?? false,
        repeat: opts.repeat ?? false,
        ctrlKey: opts.ctrlKey ?? false,
        metaKey: opts.metaKey ?? false,
        altKey: opts.altKey ?? false,
        target: opts.target ?? null,
        get defaultPrevented() {
          return defaultPrevented;
        },
        preventDefault() {
          defaultPrevented = true;
        },
        stopPropagation() {
          stopped = true;
        },
        stopImmediatePropagation() {
          immediateStopped = true;
        },
      };
      for (const entry of [...windowListeners]) {
        if (entry.type === 'keydown') {
          entry.listener(event);
          if (immediateStopped) break;
        }
      }
      return { defaultPrevented, stopped, immediateStopped };
    },
    restore() {
      if (prevDocument === undefined) {
        delete (globalThis as Record<string, unknown>).document;
      } else {
        (globalThis as Record<string, unknown>).document = prevDocument;
      }
      if (prevWindow === undefined) {
        delete (globalThis as Record<string, unknown>).window;
      } else {
        (globalThis as Record<string, unknown>).window = prevWindow;
      }
    },
  };
}

let activeDom: InstalledDom | null = null;

afterEach(() => {
  activeDom?.restore();
  activeDom = null;
  vi.restoreAllMocks();
});

// =============================================================================
// 1. Situational Decision Advice Helper & All 5 Branches + Thresholds
// =============================================================================

describe('W3-1: resolveSanctuaryDecisionAdvice pure 5-branch tactical helper', () => {
  it('Branch 1: prioritizes reviving fainted allies via [1] over full-HP or high-hostility states', () => {
    const faintedInjured = resolveSanctuaryDecisionAdvice(
      makePrompt({
        faintedCount: 1,
        livingCount: 2,
        kindleTotalHeal: 85,
        floorHostility: 50,
        meditateActualHostilityDelta: -15,
      }),
    );
    const faintedZeroHeal = resolveSanctuaryDecisionAdvice(
      makePrompt({
        faintedCount: 2,
        livingCount: 1,
        kindleTotalHeal: 0,
        floorHostility: 0,
        meditateActualHostilityDelta: 0,
      }),
    );
    expect(faintedInjured).toBe(EXPECTED_ADVICE.fainted);
    expect(faintedZeroHeal).toBe(EXPECTED_ADVICE.fainted);
  });

  it('Branch 2: recommends [2] or [0] when full HP with hostility >= 20 and actual hostility drop > 0', () => {
    const atThreshold = resolveSanctuaryDecisionAdvice(
      makePrompt({
        faintedCount: 0,
        kindleTotalHeal: 0,
        meditateTotalHeal: 0,
        floorHostility: 20,
        meditateActualHostilityDelta: -15,
      }),
    );
    const highHostility = resolveSanctuaryDecisionAdvice(
      makePrompt({
        faintedCount: 0,
        kindleTotalHeal: 0,
        meditateTotalHeal: 0,
        floorHostility: 55,
        meditateActualHostilityDelta: -15,
      }),
    );
    expect(atThreshold).toBe(EXPECTED_ADVICE.fullHpHighHostility);
    expect(highHostility).toBe(EXPECTED_ADVICE.fullHpHighHostility);
  });

  it('Branch 3: warns against wasting [1] at full HP when hostility < 20 or actual drop is 0', () => {
    const belowThreshold = resolveSanctuaryDecisionAdvice(
      makePrompt({
        faintedCount: 0,
        kindleTotalHeal: 0,
        meditateTotalHeal: 0,
        floorHostility: 19,
        meditateActualHostilityDelta: -15,
      }),
    );
    const zeroHostility = resolveSanctuaryDecisionAdvice(
      makePrompt({
        faintedCount: 0,
        kindleTotalHeal: 0,
        meditateTotalHeal: 0,
        floorHostility: 0,
        meditateActualHostilityDelta: 0,
      }),
    );
    const highHostilityZeroDrop = resolveSanctuaryDecisionAdvice(
      makePrompt({
        faintedCount: 0,
        kindleTotalHeal: 0,
        meditateTotalHeal: 0,
        floorHostility: 30,
        meditateActualHostilityDelta: 0,
      }),
    );
    expect(belowThreshold).toBe(EXPECTED_ADVICE.fullHpLowHostility);
    expect(zeroHostility).toBe(EXPECTED_ADVICE.fullHpLowHostility);
    expect(highHostilityZeroDrop).toBe(EXPECTED_ADVICE.fullHpLowHostility);
  });

  it('Branch 4: contrasts [1] big heal vs [2] hostility relief when injured and hostility >= 40 with actual drop > 0', () => {
    const at40 = resolveSanctuaryDecisionAdvice(
      makePrompt({
        faintedCount: 0,
        kindleTotalHeal: 64,
        meditateTotalHeal: 22,
        floorHostility: 40,
        meditateActualHostilityDelta: -15,
      }),
    );
    const above40 = resolveSanctuaryDecisionAdvice(
      makePrompt({
        faintedCount: 0,
        kindleTotalHeal: 120,
        meditateTotalHeal: 40,
        floorHostility: 75,
        meditateActualHostilityDelta: -15,
      }),
    );
    expect(at40).toBe(EXPECTED_ADVICE.injuredHighHostility);
    expect(above40).toBe(EXPECTED_ADVICE.injuredHighHostility);
  });

  it('Branch 5: gives balanced [1] vs [2] guidance when injured with normal hostility (< 40) and avoids claiming hostility drop when safeActualDrop === 0', () => {
    const at39 = resolveSanctuaryDecisionAdvice(
      makePrompt({
        faintedCount: 0,
        kindleTotalHeal: 64,
        floorHostility: 39,
        meditateActualHostilityDelta: -15,
      }),
    );
    const at0 = resolveSanctuaryDecisionAdvice(
      makePrompt({
        faintedCount: 0,
        kindleTotalHeal: 64,
        floorHostility: 0,
        meditateActualHostilityDelta: 0,
      }),
    );
    const highHostilityNoDrop = resolveSanctuaryDecisionAdvice(
      makePrompt({
        faintedCount: 0,
        kindleTotalHeal: 64,
        floorHostility: 50,
        meditateActualHostilityDelta: 0,
      }),
    );
    expect(at39).toBe(EXPECTED_ADVICE.injuredNormalHostility);
    expect(at0).toBe(EXPECTED_ADVICE.injuredZeroDrop);
    expect(highHostilityNoDrop).toBe(EXPECTED_ADVICE.injuredZeroDrop);
    expect(at0).not.toContain('压敌意');
    expect(at0).not.toContain('降敌意');
    expect(at0.length).toBeLessThanOrEqual(46);
    assertCleanSanctuaryCopy(at0, 'Branch 5 zero-drop');
  });

  it('treats positive malformed meditateActualHostilityDelta (+15 / +1e25) as 0 drop so it never triggers Branch 2/4 or renders -15', () => {
    for (const badPositiveDelta of [15, 1e25]) {
      // Full HP + hostility 30 + positive delta -> must NOT trigger Branch 2
      const fullHpAdvice = resolveSanctuaryDecisionAdvice(
        makePrompt({
          faintedCount: 0,
          kindleTotalHeal: 0,
          meditateTotalHeal: 0,
          floorHostility: 30,
          meditateActualHostilityDelta: badPositiveDelta,
        }),
      );
      expect(fullHpAdvice, `fullHP delta=${badPositiveDelta}`).toBe(
        EXPECTED_ADVICE.fullHpLowHostility,
      );

      // Injured + hostility 50 + positive delta -> must NOT trigger Branch 4
      const injuredAdvice = resolveSanctuaryDecisionAdvice(
        makePrompt({
          faintedCount: 0,
          kindleTotalHeal: 64,
          floorHostility: 50,
          meditateActualHostilityDelta: badPositiveDelta,
        }),
      );
      expect(injuredAdvice, `injured delta=${badPositiveDelta}`).toBe(
        EXPECTED_ADVICE.injuredZeroDrop,
      );
    }

    // Live DOM modal card must NOT flip +15 into "-15"
    activeDom = installFakeDom();
    const modal = mountSanctuaryModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });
    try {
      modal.update(
        makePrompt({
          faintedCount: 0,
          kindleTotalHeal: 64,
          floorHostility: 50,
          meditateHostilityRelief: 15,
          meditateActualHostilityDelta: 15,
        }),
      );
      const adviceEl = activeDom.host.findByClass('nc-sanctuary-advice')!;
      const meditateCard = activeDom.host.findByClass('nc-sanctuary-card--meditate')!;
      expect(adviceEl.textContent).toBe(EXPECTED_ADVICE.injuredZeroDrop);
      expect(meditateCard.textContent).not.toContain('-15');
      expect(meditateCard.textContent).toContain('本层敌意维持 50');
      assertCleanSanctuaryCopy(activeDom.host.textContent, 'positive malformed delta DOM');
    } finally {
      modal.destroy();
    }
  });

  it('caps safeActualDrop at safeHostility so impossible delta never triggers Branch 2 or Branch 4 at hostility 0', () => {
    const fullHpZeroHostilityBadDelta = resolveSanctuaryDecisionAdvice(
      makePrompt({
        faintedCount: 0,
        kindleTotalHeal: 0,
        floorHostility: 0,
        meditateActualHostilityDelta: -15,
      }),
    );
    expect(fullHpZeroHostilityBadDelta).toBe(EXPECTED_ADVICE.fullHpLowHostility);
  });
});

// =============================================================================
// 2. Live DOM Mount of `.nc-sanctuary-advice` & Copy Redlines
// =============================================================================

describe('W3-2: Live DOM `.nc-sanctuary-advice` rendering & copy redlines', () => {
  it('mounts <p class="nc-sanctuary-advice" hidden> inside .nc-sanctuary-header right after .nc-sanctuary-status and updates across all 5 branches', () => {
    activeDom = installFakeDom();
    const modal = mountSanctuaryModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });

    const header = activeDom.host.findByClass('nc-sanctuary-header');
    const statusEl = activeDom.host.findByClass('nc-sanctuary-status');
    const adviceEl = activeDom.host.findByClass('nc-sanctuary-advice');

    expect(header).not.toBeNull();
    expect(statusEl).not.toBeNull();
    expect(adviceEl).not.toBeNull();
    expect(adviceEl!.tagName).toBe('P');
    expect(adviceEl!.parentNode).toBe(header);
    expect(header!.children.indexOf(adviceEl!)).toBe(
      header!.children.indexOf(statusEl!) + 1,
    );
    expect(adviceEl!.hidden).toBe(true);
    expect(adviceEl!.textContent).toBe('');

    const scenarios: ReadonlyArray<{
      readonly label: string;
      readonly prompt: SanctuaryPromptView;
      readonly expected: string;
    }> = [
      {
        label: 'Branch 1 (fainted)',
        prompt: makePrompt({ faintedCount: 1, livingCount: 2, kindleTotalHeal: 90 }),
        expected: EXPECTED_ADVICE.fainted,
      },
      {
        label: 'Branch 2 (full HP + high hostility)',
        prompt: makePrompt({
          faintedCount: 0,
          kindleTotalHeal: 0,
          meditateTotalHeal: 0,
          floorHostility: 25,
          meditateActualHostilityDelta: -15,
        }),
        expected: EXPECTED_ADVICE.fullHpHighHostility,
      },
      {
        label: 'Branch 3 (full HP + low hostility)',
        prompt: makePrompt({
          faintedCount: 0,
          kindleTotalHeal: 0,
          meditateTotalHeal: 0,
          floorHostility: 8,
          meditateActualHostilityDelta: -8,
        }),
        expected: EXPECTED_ADVICE.fullHpLowHostility,
      },
      {
        label: 'Branch 4 (injured + high hostility)',
        prompt: makePrompt({
          faintedCount: 0,
          kindleTotalHeal: 66,
          meditateTotalHeal: 22,
          floorHostility: 44,
          meditateActualHostilityDelta: -15,
        }),
        expected: EXPECTED_ADVICE.injuredHighHostility,
      },
      {
        label: 'Branch 5 (injured + normal hostility)',
        prompt: makePrompt({
          faintedCount: 0,
          kindleTotalHeal: 66,
          meditateTotalHeal: 22,
          floorHostility: 14,
          meditateActualHostilityDelta: -14,
        }),
        expected: EXPECTED_ADVICE.injuredNormalHostility,
      },
    ];

    for (const sc of scenarios) {
      modal.update(sc.prompt);
      expect(adviceEl!.hidden, `${sc.label} adviceEl should be visible`).toBe(false);
      expect(adviceEl!.textContent, `${sc.label} advice copy mismatch`).toBe(sc.expected);
      expect(adviceEl!.textContent.length, `${sc.label} advice exceeds 46 chars`).toBeLessThanOrEqual(46);
      assertCleanSanctuaryCopy(adviceEl!.textContent, `${sc.label} advice`);
      assertCleanSanctuaryCopy(activeDom.host.textContent, `${sc.label} full modal`);
    }

    modal.destroy();
  });

  it('enforces copy hygiene and zero false Option B HP/revive claims across all 5 live helper outputs', () => {
    const liveOutputs = {
      fainted: resolveSanctuaryDecisionAdvice(makePrompt({ faintedCount: 1, livingCount: 2 })),
      fullHpHighHostility: resolveSanctuaryDecisionAdvice(
        makePrompt({
          faintedCount: 0,
          kindleTotalHeal: 0,
          meditateTotalHeal: 0,
          floorHostility: 24,
          meditateActualHostilityDelta: -15,
        }),
      ),
      fullHpLowHostility: resolveSanctuaryDecisionAdvice(
        makePrompt({
          faintedCount: 0,
          kindleTotalHeal: 0,
          meditateTotalHeal: 0,
          floorHostility: 8,
          meditateActualHostilityDelta: -8,
        }),
      ),
      injuredHighHostility: resolveSanctuaryDecisionAdvice(
        makePrompt({
          faintedCount: 0,
          kindleTotalHeal: 66,
          floorHostility: 44,
          meditateActualHostilityDelta: -15,
        }),
      ),
      injuredNormalHostility: resolveSanctuaryDecisionAdvice(
        makePrompt({
          faintedCount: 0,
          kindleTotalHeal: 66,
          floorHostility: 14,
          meditateActualHostilityDelta: -14,
        }),
      ),
    };

    for (const [key, line] of Object.entries(liveOutputs)) {
      expect(line.length, `${key} must be non-empty`).toBeGreaterThan(0);
      expect(line.length, `${key} must be <= 46 chars`).toBeLessThanOrEqual(46);
      assertCleanSanctuaryCopy(line, `advice ${key}`);
    }

    // Branch 2 (full HP + high hostility): must NOT claim Option B heals HP or revives fainted allies
    expect(liveOutputs.fullHpHighHostility).not.toMatch(/(?:回血|回复|疗伤|复苏)/);
    // Branch 1 (fainted): must NOT claim Option B revives fainted allies
    expect(liveOutputs.fainted).not.toMatch(/\[2\][^。]*复苏/);
    // Branch 3 (full HP + low hostility): must NOT recommend [1] for healing or falsely claim Option B heals
    expect(liveOutputs.fullHpLowHostility).not.toMatch(/(?:回血|回复|疗伤|复苏)/);
  });
});

// =============================================================================
// 3. Boundary Resilience (Malformed Inputs, NaN / Infinity / -5 / 1e25)
// =============================================================================

describe('W3-3: Boundary resilience & numeric sanitization in sanctuaryModal', () => {
  it('resolveSanctuaryDecisionAdvice returns empty string without throwing on null, undefined, arrays, or primitives', () => {
    const malformedInputs: unknown[] = [
      null,
      undefined,
      [],
      ['sanctuary'],
      0,
      42,
      Number.NaN,
      'kindle',
      true,
      false,
    ];
    for (const input of malformedInputs) {
      expect(() =>
        resolveSanctuaryDecisionAdvice(input as SanctuaryPromptView),
      ).not.toThrow();
      expect(resolveSanctuaryDecisionAdvice(input as SanctuaryPromptView)).toBe('');
    }
  });

  it('update() treats null, undefined, arrays, and primitives as null without throwing and resets cleanly', () => {
    activeDom = installFakeDom();
    const triggerBtn = new FakeElement('button', activeDom.docState);
    activeDom.host.appendChild(triggerBtn);
    triggerBtn.focus();

    const modal = mountSanctuaryModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });
    const adviceEl = activeDom.host.findByClass('nc-sanctuary-advice')!;
    const backdrop = activeDom.host.findByClass('nc-sanctuary-backdrop')!;

    for (const malformed of [undefined, [], ['a'], 'bad', 123, true, null] as unknown[]) {
      modal.update(makePrompt());
      expect(modal.isOpen()).toBe(true);
      expect(adviceEl.hidden).toBe(false);

      expect(() => modal.update(malformed as SanctuaryPromptView | null)).not.toThrow();
      expect(modal.isOpen()).toBe(false);
      expect(backdrop.hidden).toBe(true);
      expect(adviceEl.hidden).toBe(true);
      expect(adviceEl.textContent).toBe('');
      expect(activeDom.host.findByClass('nc-sanctuary-cards')!.children).toHaveLength(0);
    }

    modal.destroy();
  });

  it('sanitizes NaN, Infinity, -5, and 1e25 across every numeric field with zero leaks and caps floor to [1, 99]', () => {
    activeDom = installFakeDom();
    const modal = mountSanctuaryModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });
    const titleEl = activeDom.host.findByClass('nc-sanctuary-title')!;
    const statusEl = activeDom.host.findByClass('nc-sanctuary-status')!;
    const adviceEl = activeDom.host.findByClass('nc-sanctuary-advice')!;

    // Case A: NaN / Infinity / -Infinity / negative fields
    const nanInfPrompt = {
      sanctuaryId: undefined,
      floor: Number.NaN,
      floorHostility: Number.POSITIVE_INFINITY,
      livingCount: -5,
      faintedCount: Number.NEGATIVE_INFINITY,
      partyCount: Number.NaN,
      kindleLivingHealPct: -20,
      kindleRevivePct: Number.NaN,
      kindleHostilityDelta: Number.POSITIVE_INFINITY,
      kindleTotalHeal: -50,
      meditateHostilityRelief: Number.NaN,
      meditateActualHostilityDelta: Number.NEGATIVE_INFINITY,
      meditateLivingHealPct: -15,
      meditateTotalHeal: Number.NaN,
      meditateChargeGain: -3,
    } as unknown as SanctuaryPromptView;

    expect(() => modal.update(nanInfPrompt)).not.toThrow();
    expect(titleEl.textContent).toBe('第 1 层 · 憩息火盆');
    expect(statusEl.textContent).toContain('当前本层敌意 0');
    expect(statusEl.textContent).toContain('队列存活 0/0');
    expect(statusEl.textContent).not.toContain('-5');
    expect(adviceEl.textContent).toBe(EXPECTED_ADVICE.fullHpLowHostility);
    assertCleanSanctuaryCopy(activeDom.host.textContent, 'NaN/Infinity/negative prompt');

    // Case B: floor <= 0 clamped to 1
    modal.update(makePrompt({ floor: -5 }));
    expect(titleEl.textContent).toBe('第 1 层 · 憩息火盆');
    modal.update(makePrompt({ floor: 0 }));
    expect(titleEl.textContent).toBe('第 1 层 · 憩息火盆');

    // Case C: 1e25 scientific-notation overflow on floor & every numeric field
    const hugePrompt = makePrompt({
      floor: 1e25,
      floorHostility: 1e25,
      livingCount: 1e25,
      faintedCount: 1e25,
      partyCount: 1e25,
      kindleLivingHealPct: 1e25,
      kindleRevivePct: 1e25,
      kindleHostilityDelta: 1e25,
      kindleTotalHeal: 1e25,
      meditateHostilityRelief: 1e25,
      meditateActualHostilityDelta: -1e25,
      meditateLivingHealPct: 1e25,
      meditateTotalHeal: 1e25,
      meditateChargeGain: 1e25,
    });
    expect(() => modal.update(hugePrompt)).not.toThrow();
    expect(titleEl.textContent).toBe('第 99 层 · 憩息火盆');
    expect(adviceEl.textContent).toBe(EXPECTED_ADVICE.fainted);
    expect(activeDom.host.textContent).not.toContain('1e+25');
    expect(activeDom.host.textContent).not.toMatch(SCIENTIFIC_NOTATION_RE);
    assertCleanSanctuaryCopy(activeDom.host.textContent, '1e25 overflow prompt');

    modal.destroy();
  });
});

// =============================================================================
// 4. Zero Redundant DOM Writes, Lifecycle Cleanup, Focus Order & Keyboard Flow
// =============================================================================

describe('W3-4: Performance, lifecycle reset, focus order & keyboard contracts', () => {
  it('performs 0 DOM writes and 0 JSON.stringify calls on repeated unchanged update() calls, and invalidates when advice changes', () => {
    activeDom = installFakeDom();
    const modal = mountSanctuaryModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });
    const stringifySpy = vi.spyOn(JSON, 'stringify');

    const prompt = makePrompt({
      faintedCount: 0,
      kindleTotalHeal: 0,
      meditateTotalHeal: 0,
      floorHostility: 10,
      meditateActualHostilityDelta: -10,
    });

    modal.update(prompt);
    const cardsRow = activeDom.host.findByClass('nc-sanctuary-cards')!;
    const adviceEl = activeDom.host.findByClass('nc-sanctuary-advice')!;
    const initialCards = [...cardsRow.children];
    expect(adviceEl.textContent).toBe(EXPECTED_ADVICE.fullHpLowHostility);

    // Reset write counters across the entire mounted subtree
    activeDom.host.resetSubtreeWrites();
    for (let i = 0; i < 12; i += 1) {
      modal.update({ ...prompt });
    }
    expect(activeDom.host.totalSubtreeWrites()).toBe(0);
    expect(cardsRow.children).toEqual(initialCards);
    expect(stringifySpy).not.toHaveBeenCalled();

    // Crossing hostility threshold from 10 -> 24 updates adviceText from Branch 3 -> Branch 2
    modal.update({ ...prompt, floorHostility: 24, meditateActualHostilityDelta: -15 });
    expect(adviceEl.textContent).toBe(EXPECTED_ADVICE.fullHpHighHostility);
    expect(stringifySpy).not.toHaveBeenCalled();

    // Closing resets cleanly; repeated update(null) performs 0 DOM writes
    modal.update(null);
    expect(adviceEl.hidden).toBe(true);
    expect(adviceEl.textContent).toBe('');

    activeDom.host.resetSubtreeWrites();
    modal.update(null);
    modal.update(null);
    expect(activeDom.host.totalSubtreeWrites()).toBe(0);

    modal.destroy();
  });

  it('clears and hides adviceEl on destroy(), removes listeners, restores focus, and ignores post-destroy updates', () => {
    activeDom = installFakeDom();
    const opener = new FakeElement('button', activeDom.docState);
    activeDom.host.appendChild(opener);
    opener.focus();

    const onChoose = vi.fn();
    const modal = mountSanctuaryModal(activeDom.host as unknown as HTMLElement, { onChoose });
    const adviceEl = activeDom.host.findByClass('nc-sanctuary-advice')!;
    const backdrop = activeDom.host.findByClass('nc-sanctuary-backdrop')!;

    modal.update(makePrompt());
    expect(modal.isOpen()).toBe(true);
    expect(adviceEl.hidden).toBe(false);
    expect(activeDom.windowListeners).toHaveLength(1);

    modal.destroy();
    expect(modal.isOpen()).toBe(false);
    expect(adviceEl.hidden).toBe(true);
    expect(adviceEl.textContent).toBe('');
    expect(backdrop.parentNode).toBeNull();
    expect(activeDom.windowListeners).toHaveLength(0);
    expect(activeDom.docState.activeElement).toBe(opener);

    // Post-destroy update & keys are strictly ignored
    modal.update(makePrompt());
    expect(modal.isOpen()).toBe(false);
    activeDom.dispatchKeyDown({ key: '1', code: 'Digit1' });
    expect(onChoose).not.toHaveBeenCalled();
  });

  it('preserves focus order [kindleCard, meditateCard, leaveBtn] and [1]/[2]/[0]/[S]/[Esc] keyboard contracts', () => {
    activeDom = installFakeDom();
    const onChoose = vi.fn();
    const modal = mountSanctuaryModal(activeDom.host as unknown as HTMLElement, { onChoose });
    modal.update(makePrompt());

    const cards = activeDom.host.findAll((el) => el.classList.contains('nc-sanctuary-card'));
    const leaveBtn = activeDom.host.findByClass('nc-sanctuary-leave-btn')!;
    const adviceEl = activeDom.host.findByClass('nc-sanctuary-advice')!;

    expect(cards).toHaveLength(2);
    // Initial focus lands on first card (never adviceEl)
    expect(activeDom.docState.activeElement).toBe(cards[0]);
    expect(activeDom.docState.activeElement).not.toBe(adviceEl);

    // Shift+Tab from first card wraps cleanly to leaveBtn
    const shiftWrap = activeDom.dispatchKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
    expect(shiftWrap.defaultPrevented).toBe(true);
    expect(activeDom.docState.activeElement).toBe(leaveBtn);

    // Tab from leaveBtn wraps cleanly back to first card
    const fwdWrap = activeDom.dispatchKeyDown({ key: 'Tab', code: 'Tab' });
    expect(fwdWrap.defaultPrevented).toBe(true);
    expect(activeDom.docState.activeElement).toBe(cards[0]);

    // Shortcuts [1], [2], [0], [S], [Esc] invoke expected choices
    activeDom.dispatchKeyDown({ key: '1', code: 'Digit1' });
    activeDom.dispatchKeyDown({ key: '2', code: 'Digit2' });
    activeDom.dispatchKeyDown({ key: '0', code: 'Digit0' });
    activeDom.dispatchKeyDown({ key: 's', code: 'KeyS' });
    activeDom.dispatchKeyDown({ key: 'Escape', code: 'Escape' });
    expect(onChoose.mock.calls.map((c) => c[0])).toEqual([
      'kindle',
      'meditate',
      'leave',
      'leave',
      'leave',
    ]);

    // Repeat events swallowed without invoking onChoose again
    onChoose.mockClear();
    const rep = activeDom.dispatchKeyDown({ key: '1', code: 'Digit1', repeat: true });
    expect(rep).toEqual({ defaultPrevented: true, stopped: true, immediateStopped: true });
    expect(onChoose).not.toHaveBeenCalled();

    // Pointer clicks on cards and leave button remain intact
    cards[0]!.click();
    cards[1]!.click();
    leaveBtn.click();
    expect(onChoose.mock.calls.map((c) => c[0])).toEqual(['kindle', 'meditate', 'leave']);

    modal.destroy();
  });

  it('static guardrails: sanctuaryModal.ts contains zero Math.random, JSON.stringify, or innerHTML', () => {
    const src = fs.readFileSync(
      path.resolve(WORKTREE_ROOT, 'src/ui/sanctuaryModal.ts'),
      'utf8',
    );
    expect(src).not.toContain('Math.random');
    expect(src).not.toContain('JSON.stringify');
    expect(src).not.toContain('innerHTML');
  });
});

// =============================================================================
// 5. CSS Redlines, `.nc-sanctuary-advice` Rule & r13/r22 Invariants
// =============================================================================

describe('W3-5: styles.css redline audit, .nc-sanctuary-advice styling & r13/r22 invariants', () => {
  it('passes full auditStylesCssRedlines with 0 violations', () => {
    const css = fs.readFileSync(path.resolve(WORKTREE_ROOT, 'src/ui/styles.css'), 'utf8');
    const audit = auditStylesCssRedlines(css);
    expect(audit.violations).toEqual([]);
    expect(audit.fontScaleTokenCount).toBeGreaterThan(0);
    expect(audit.fontSizeDeclCount).toBeGreaterThan(0);
  });

  it('integrates real createRun + step(interact) + projectRunStateToViewModel sanctuary projection into live SanctuaryModal across 0-hostility and high-hostility injured states', () => {
    let baseRun: RunState | null = null;
    for (let seed = 101; seed <= 140 && baseRun === null; seed += 1) {
      let state = createRun(seed, {
        starterParty: [
          { speciesId: 'echo_eave' },
          { speciesId: 'corrode_moss' },
          { speciesId: 'ember_candle' },
        ],
        maxFloors: 5,
        sanctuaryMode: true,
        content: CONTENT_PACK,
      });
      for (let floorStep = 0; floorStep < 3; floorStep += 1) {
        if (Array.isArray(state.dungeon.sanctuaries) && state.dungeon.sanctuaries.length > 0) {
          baseRun = state;
          break;
        }
        state = step(
          {
            ...state,
            phase: 'explore',
            battle: null,
            dungeon: {
              ...state.dungeon,
              playerPos: state.dungeon.stairsPos,
              stairsUnlocked: true,
              encounters: state.dungeon.encounters.map((enc) =>
                enc.tier === 'boss' ? { ...enc, resolved: true } : enc,
              ),
            },
          },
          { type: 'interact' },
          CONTENT_PACK,
        );
      }
    }
    expect(baseRun, 'Expected a real seed with a floor sanctuary').not.toBeNull();
    const sanctuary = baseRun!.dungeon.sanctuaries![0]!;

    // Stand on sanctuary with injured lead at floorHostility = 0 and press interact
    const injuredZeroHostility: RunState = {
      ...baseRun!,
      floorHostility: 0,
      dungeon: {
        ...baseRun!.dungeon,
        playerPos: sanctuary.pos,
      },
      party: {
        ...baseRun!.party,
        members: baseRun!.party.members.map((m, idx) =>
          idx === 0 ? { ...m, hp: Math.max(1, Math.floor(m.maxHp / 2)) } : m,
        ),
      },
    };
    const openedZero = step(injuredZeroHostility, { type: 'interact' }, CONTENT_PACK);
    expect(openedZero.pendingSanctuaryId).toBe(sanctuary.id);

    const vmZero = projectRunStateToViewModel(openedZero, { content: CONTENT_PACK });
    expect(vmZero.sanctuaryPrompt).toBeDefined();
    expect(vmZero.sanctuaryPrompt!.floorHostility).toBe(0);
    expect(vmZero.sanctuaryPrompt!.meditateActualHostilityDelta).toBe(0);

    activeDom = installFakeDom();
    const modal = mountSanctuaryModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });
    try {
      const adviceEl = activeDom.host.findByClass('nc-sanctuary-advice')!;
      modal.update(vmZero.sanctuaryPrompt!);
      expect(modal.isOpen()).toBe(true);
      expect(adviceEl.hidden).toBe(false);
      expect(adviceEl.textContent).toBe(EXPECTED_ADVICE.injuredZeroDrop);
      assertCleanSanctuaryCopy(activeDom.host.textContent, 'real sim sanctuary 0-hostility');

      // High hostility (45) on same real run -> Branch 4 advice
      const vmHigh = projectRunStateToViewModel(
        { ...openedZero, floorHostility: 45 },
        { content: CONTENT_PACK },
      );
      expect(vmHigh.sanctuaryPrompt!.meditateActualHostilityDelta).toBe(-15);
      modal.update(vmHigh.sanctuaryPrompt!);
      expect(adviceEl.textContent).toBe(EXPECTED_ADVICE.injuredHighHostility);
      assertCleanSanctuaryCopy(activeDom.host.textContent, 'real sim sanctuary high-hostility');
    } finally {
      modal.destroy();
    }
  });

  it('declares top-level .nc-sanctuary-advice right after .nc-sanctuary-status with >= 12px font, WCAG AA contrast, and 640p compaction rules', () => {
    const rawCss = fs.readFileSync(path.resolve(WORKTREE_ROOT, 'src/ui/styles.css'), 'utf8');
    const css = stripCssCommentsAndStrings(rawCss);

    const adviceMatches = Array.from(css.matchAll(/\.nc-sanctuary-advice\s*\{([^}]*)\}/g));
    expect(adviceMatches).toHaveLength(2);

    const statusIdx = css.indexOf('.nc-sanctuary-status {');
    const adviceIdx = css.indexOf('.nc-sanctuary-advice {');
    const cardsIdx = css.indexOf('.nc-sanctuary-cards {');
    expect(statusIdx).toBeGreaterThan(-1);
    expect(adviceIdx).toBeGreaterThan(statusIdx);
    expect(cardsIdx).toBeGreaterThan(adviceIdx);

    const body = adviceMatches[0]![1]!;
    expect(body).toMatch(/margin:\s*4px\s+0\s+0\s*;/);
    expect(body).toMatch(/padding:\s*5px\s+9px\s*;/);
    expect(body).toMatch(/border-radius:\s*5px\s*;/);
    expect(body).toMatch(/font-size:\s*var\(--nc-fs-xs\)\s*;/);
    expect(body).toMatch(/line-height:\s*1\.4\s*;/);
    expect(body).toMatch(/color:\s*var\(--nc-amber-bright\)\s*;/);
    expect(body).toMatch(/background:\s*rgba\(\s*212\s*,\s*168\s*,\s*83\s*,\s*0\.08\s*\)\s*;/);
    expect(body).toMatch(/border:\s*1px\s+solid\s+rgba\(\s*212\s*,\s*168\s*,\s*83\s*,\s*0\.28\s*\)\s*;/);

    // 640p compaction inside trailing @media (max-width: 1120px), (max-height: 680px)
    const media1120Header = '@media (max-width: 1120px), (max-height: 680px)';
    const last1120Idx = css.lastIndexOf(media1120Header);
    expect(last1120Idx).toBeGreaterThan(-1);
    const trailing1120Slice = css.slice(last1120Idx);
    expect(trailing1120Slice).toContain('.nc-sanctuary-backdrop');
    expect(trailing1120Slice).toContain('.nc-sanctuary-modal');
    expect(trailing1120Slice).toContain('.nc-sanctuary-advice');
    expect(trailing1120Slice).toContain('.nc-sanctuary-card');

    // Verify --nc-fs-xs resolves to >= 12px
    const fsXsMatch = /--nc-fs-xs:\s*(\d+)px/.exec(css);
    expect(Number.parseInt(fsXsMatch?.[1] ?? '0', 10)).toBeGreaterThanOrEqual(12);

    // Verify WCAG AA (>= 4.5:1) contrast of --nc-amber-bright over composited advice surface on modal header (#10202E)
    const amberMatch = /--nc-amber-bright:\s*(#[0-9a-fA-F]{6})/.exec(css);
    expect(amberMatch).not.toBeNull();
    const amberBright = amberMatch![1]!;
    const modalTop = hexToRgb('#10202E');
    const alpha = 0.08;
    const blendHex = (fg: number, bg: number): string =>
      Math.round(fg * alpha + bg * (1 - alpha))
        .toString(16)
        .padStart(2, '0');
    const effectiveBg = `#${blendHex(212, modalTop.r)}${blendHex(168, modalTop.g)}${blendHex(83, modalTop.b)}`;
    expect(contrastRatio(amberBright, effectiveBg)).toBeGreaterThanOrEqual(4.5);
  });

  it('preserves r13 focus/scoping invariants and r22/r46 media cascade ordering (780px < 660px, 1680px after .nc-sanctuary-modal)', () => {
    const rawCss = fs.readFileSync(path.resolve(WORKTREE_ROOT, 'src/ui/styles.css'), 'utf8');
    const css = stripCssCommentsAndStrings(rawCss);

    // r46: 780px before 660px
    const lastH780 = css.lastIndexOf('@media (max-height: 780px)');
    const firstH660 = css.indexOf('@media (max-height: 660px)');
    expect(lastH780).toBeGreaterThan(-1);
    expect(firstH660).toBeGreaterThan(lastH780);

    // r22: 1680px widescreen block after base .nc-sanctuary-modal
    const baseModalIdx = css.search(/^\.nc-sanctuary-modal\s*\{[^}]*width:/m);
    const media1680Idx = css.search(/@media\s*\(\s*min-width:\s*1680px\s*\)\s*and\s*\(\s*min-height:\s*940px\s*\)/);
    expect(baseModalIdx).toBeGreaterThan(-1);
    expect(media1680Idx).toBeGreaterThan(baseModalIdx);

    // r13: .nc-sanctuary-card:focus-visible stays in shared amber outline block and does not disable outline
    expect(css).toContain('.nc-sanctuary-card:focus-visible');
    const cardHoverFocus =
      /\.nc-sanctuary-card:hover,\s*\.nc-sanctuary-card:focus-visible\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(cardHoverFocus.length).toBeGreaterThan(0);
    expect(cardHoverFocus).not.toMatch(/outline\s*:\s*none/);
  });
});

// =============================================================================
// 6. W21: Choice Cards & Leave Button Tooltips, aria-label & Minimal-Mock-DOM Hardening
// =============================================================================

describe('W21: SanctuaryModal card/leave tooltips, aria-labels & minimal-mock-DOM hardening', () => {
  it('equips both kindle [1] & meditate [2] cards and leaveBtn with truthful Chinese title & aria-label, updates dynamically, and keeps 0 steady-frame writes', () => {
    activeDom = installFakeDom();
    const modal = mountSanctuaryModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });

    try {
      const leaveBtn = activeDom.host.findByClass('nc-sanctuary-leave-btn')!;
      expect(leaveBtn.title.length).toBeGreaterThan(0);
      expect(leaveBtn.title).toContain('[0]');
      expect(leaveBtn.title).toContain('[Esc]');
      expect(leaveBtn.title).toContain('暂留');
      expect(leaveBtn.title).not.toMatch(/[\u0000-\u001f\u007f]/);
      assertCleanSanctuaryCopy(leaveBtn.title, 'sanctuary leaveBtn title');

      const leaveAria = leaveBtn.getAttribute('aria-label') ?? '';
      expect(leaveAria.length).toBeGreaterThan(0);
      expect(leaveAria).toContain('暂留');
      expect(leaveAria).not.toMatch(/[\u0000-\u001f\u007f]/);
      assertCleanSanctuaryCopy(leaveAria, 'sanctuary leaveBtn aria-label');

      const basePrompt = makePrompt({
        floorHostility: 16,
        faintedCount: 1,
        livingCount: 2,
        kindleLivingHealPct: 45,
        kindleRevivePct: 35,
        kindleHostilityDelta: 10,
        kindleTotalHeal: 72,
        meditateHostilityRelief: 15,
        meditateActualHostilityDelta: -15,
        meditateLivingHealPct: 15,
        meditateTotalHeal: 24,
        meditateChargeGain: 1,
      });
      modal.update(basePrompt);

      const kindleCard = activeDom.host.findByClass('nc-sanctuary-card--kindle')!;
      const meditateCard = activeDom.host.findByClass('nc-sanctuary-card--meditate')!;
      expect(kindleCard).not.toBeNull();
      expect(meditateCard).not.toBeNull();

      // Kindle card title & aria-label summarize [1], name, upside & downside cleanly
      expect(kindleCard.title).toContain('[1]');
      expect(kindleCard.title).toContain('燃灯疗伤');
      expect(kindleCard.title).toContain('45%');
      expect(kindleCard.title).toContain('35%');
      expect(kindleCard.title).toContain('+72');
      expect(kindleCard.title).toContain('+10');
      expect(kindleCard.title).toContain('16 → 26');
      expect(kindleCard.title).toContain('熄灭');
      expect(kindleCard.title).not.toMatch(/[\u0000-\u001f\u007f]/);
      expect(kindleCard.getAttribute('aria-label')).toBe(kindleCard.title);
      assertCleanSanctuaryCopy(kindleCard.title, 'kindleCard title');

      // Meditate card title & aria-label summarize [2], name, upside & downside cleanly
      expect(meditateCard.title).toContain('[2]');
      expect(meditateCard.title).toContain('敛息镇魂');
      expect(meditateCard.title).toContain('-15');
      expect(meditateCard.title).toContain('16 → 1');
      expect(meditateCard.title).toContain('15%');
      expect(meditateCard.title).toContain('+24');
      expect(meditateCard.title).toContain('充能 +1');
      expect(meditateCard.title).toContain('不复苏倒地夜兽');
      expect(meditateCard.title).not.toMatch(/[\u0000-\u001f\u007f]/);
      expect(meditateCard.getAttribute('aria-label')).toBe(meditateCard.title);
      assertCleanSanctuaryCopy(meditateCard.title, 'meditateCard title');

      // Steady-frame identical update -> 0 DOM writes across entire subtree (including title & aria-label)
      activeDom.host.resetSubtreeWrites();
      for (let i = 0; i < 6; i += 1) {
        modal.update({ ...basePrompt });
      }
      expect(activeDom.host.totalSubtreeWrites()).toBe(0);

      // State transition updates card tooltips truthfully
      modal.update(
        makePrompt({
          floorHostility: 0,
          faintedCount: 0,
          livingCount: 3,
          kindleTotalHeal: 0,
          meditateActualHostilityDelta: 0,
          meditateTotalHeal: 0,
        }),
      );
      const calmKindle = activeDom.host.findByClass('nc-sanctuary-card--kindle')!;
      const calmMeditate = activeDom.host.findByClass('nc-sanctuary-card--meditate')!;
      expect(calmKindle.title).toContain('当前全队已满血');
      expect(calmMeditate.title).toContain('本层敌意已为 0');
      expect(calmMeditate.title).toContain('回血幅度低于燃灯疗伤');
      expect(calmKindle.getAttribute('aria-label')).toBe(calmKindle.title);
      expect(calmMeditate.getAttribute('aria-label')).toBe(calmMeditate.title);
      assertCleanSanctuaryCopy(calmKindle.title, 'calm kindleCard title');
      assertCleanSanctuaryCopy(calmMeditate.title, 'calm meditateCard title');
    } finally {
      modal.destroy();
    }
  });

  it('survives bare minimal mock DOM (missing setAttribute/removeAttribute/classList/replaceChildren/remove/style/blur & undefined global DOM constructors) across mount -> update -> click -> update(null) -> destroy', () => {
    const GLOBAL_KEYS = [
      'document',
      'window',
      'HTMLElement',
      'Element',
      'HTMLButtonElement',
      'Node',
    ] as const;
    const saved = new Map<string, PropertyDescriptor | undefined>();
    for (const key of GLOBAL_KEYS) {
      saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    }

    interface BareMockEl {
      readonly tagName: string;
      id: string;
      type: string;
      tabIndex: number;
      hidden: boolean;
      disabled: boolean;
      className: string;
      textContent: string;
      title?: string;
      parentNode: BareMockEl | null;
      readonly children: BareMockEl[];
      readonly listeners: Array<{ type: string; listener: (event: unknown) => void }>;
      appendChild(child: BareMockEl): BareMockEl;
      removeChild(child: BareMockEl): BareMockEl;
      addEventListener(type: string, listener: (event: unknown) => void): void;
      removeEventListener(type: string, listener: (event: unknown) => void): void;
      click(): void;
    }

    const createBareEl = (tag: string): BareMockEl => {
      const el: BareMockEl = {
        tagName: tag.toUpperCase(),
        id: '',
        type: '',
        tabIndex: -1,
        hidden: false,
        disabled: false,
        className: '',
        textContent: '',
        parentNode: null,
        children: [],
        listeners: [],
        appendChild(child: BareMockEl): BareMockEl {
          if (child.parentNode && child.parentNode !== el) {
            child.parentNode.removeChild(child);
          }
          child.parentNode = el;
          el.children.push(child);
          return child;
        },
        removeChild(child: BareMockEl): BareMockEl {
          const idx = el.children.indexOf(child);
          if (idx >= 0) {
            el.children.splice(idx, 1);
            child.parentNode = null;
          }
          return child;
        },
        addEventListener(type: string, listener: (event: unknown) => void): void {
          el.listeners.push({ type, listener });
        },
        removeEventListener(type: string, listener: (event: unknown) => void): void {
          const idx = el.listeners.findIndex((e) => e.type === type && e.listener === listener);
          if (idx >= 0) el.listeners.splice(idx, 1);
        },
        click(): void {
          for (const entry of [...el.listeners]) {
            if (entry.type === 'click') entry.listener({ target: el });
          }
        },
      };
      return el;
    };

    const findAllBare = (root: BareMockEl, pred: (n: BareMockEl) => boolean): BareMockEl[] => {
      const out: BareMockEl[] = [];
      const walk = (n: BareMockEl): void => {
        if (pred(n)) out.push(n);
        for (const c of n.children) walk(c);
      };
      walk(root);
      return out;
    };

    try {
      const host = createBareEl('div');
      Object.defineProperty(globalThis, 'document', {
        value: {
          activeElement: null,
          createElement: (tag: string) => createBareEl(tag),
        },
        configurable: true,
        writable: true,
      });
      for (const k of ['window', 'HTMLElement', 'Element', 'HTMLButtonElement', 'Node'] as const) {
        Object.defineProperty(globalThis, k, { value: undefined, configurable: true, writable: true });
      }

      const chosen: string[] = [];
      const modal = mountSanctuaryModal(host as unknown as HTMLElement, {
        onChoose: (choice) => chosen.push(choice),
      });

      const prompt = makePrompt();
      expect(() => modal.update(prompt)).not.toThrow();
      expect(() => modal.update({ ...prompt })).not.toThrow();

      const kindleBtn = findAllBare(host, (n) => n.className.includes('nc-sanctuary-card--kindle'))[0]!;
      const meditateBtn = findAllBare(host, (n) =>
        n.className.includes('nc-sanctuary-card--meditate'),
      )[0]!;
      const leaveBtn = findAllBare(host, (n) => n.className.includes('nc-sanctuary-leave-btn'))[0]!;
      expect(kindleBtn.title).toContain('[1]');
      expect(kindleBtn.title).toContain('燃灯疗伤');
      expect(meditateBtn.title).toContain('[2]');
      expect(meditateBtn.title).toContain('敛息镇魂');
      expect(leaveBtn.title).toContain('[Esc]');

      // Click all 3 buttons to exercise .blur?.() on bare mock
      expect(() => kindleBtn.click()).not.toThrow();
      expect(() => meditateBtn.click()).not.toThrow();
      expect(() => leaveBtn.click()).not.toThrow();
      expect(chosen).toEqual(['kindle', 'meditate', 'leave']);

      const cardsRow = findAllBare(host, (n) => n.className.includes('nc-sanctuary-cards'))[0]!;
      expect(cardsRow.children.length).toBe(2);
      expect(() => modal.update(null)).not.toThrow();
      expect(cardsRow.children.length).toBe(0);
      expect(() => modal.destroy()).not.toThrow();
      expect(host.children.length).toBe(0);
    } finally {
      for (const [key, desc] of saved) {
        if (desc === undefined) {
          delete (globalThis as Record<string, unknown>)[key];
        } else {
          Object.defineProperty(globalThis, key, desc);
        }
      }
    }
  });

  it('enforces W21 static guardrails on src/ui/sanctuaryModal.ts (zero .title.length, zero bare setAttribute/removeAttribute/replaceChildren/remove/blur)', () => {
    const src = fs.readFileSync(path.resolve(WORKTREE_ROOT, 'src/ui/sanctuaryModal.ts'), 'utf8');
    expect(src).not.toContain('.title.length');
    expect(findForbiddenTerm(src)).toBeNull();
    expect(src).not.toMatch(MODERN_SLANG_RE);
    expect(src).not.toMatch(FALSE_HP_PACT_RE);
    expect(src).not.toContain('★');
    expect(src.match(/\.setAttribute\s*\(/g) ?? []).toHaveLength(1);
    expect(src).toMatch(/function\s+safeSetAttr\b/);
    expect(src.match(/\.removeAttribute\s*\(/g) ?? []).toHaveLength(0);
    expect(src.match(/\.replaceChildren\s*\(/g) ?? []).toHaveLength(1);
    expect(src).toMatch(/function\s+safeClearChildren\b/);
    expect(src).toMatch(/if\s*\(\s*el\.children\.length\s*>=\s*prevLen\s*\)\s*break\s*;/);
    expect(src.match(/(?<!classList)\.remove\s*\(/g) ?? []).toHaveLength(1);
    expect(src).toMatch(/function\s+safeRemoveNode\b/);
    expect(src).not.toMatch(/\.blur\s*\(/);
  });
});
