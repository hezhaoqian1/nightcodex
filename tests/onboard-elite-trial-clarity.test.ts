/**
 * W6: Elite Trial Altar (精锐试炼坛) Situational Decision Clarity & Numeric Boundary Hardening
 * Strict RED -> GREEN verification suite:
 * 1. Pure helper `resolveEliteTrialDecisionAdvice` across all 3 EliteTrialKind × 2 EliteTrialRewardKind
 *    + unknown/malformed/prototype kind + non-object inputs, verified against real sim rules & copy redlines
 * 2. Live DOM mount of non-focusable `.nc-elite-trial-advice` inside `.nc-elite-trial-card` right after
 *    `.nc-elite-trial-meta` (before `.nc-elite-trial-options`), guarded inline styles (`style: undefined`
 *    resilience), WCAG AA contrast, and >= 12px font floor
 * 3. Flat render signature including `adviceText` (zero `JSON.stringify`), strictly 0 DOM writes on
 *    unchanged `update()` and repeated `update(null)`, clean reset on `update(null)` & `destroy()`
 * 4. Boundary hardening: non-object/array/primitive `trial`, `floor` clamped to [1, 99], `floorHostility`
 *    clamped to [0, 999_999], `enemyPreviewNames` guarded against sparse/huge/inherited/non-string/
 *    prototype entries, prototype keys on `kind`/`rewardKind`
 * 5. Full keyboard ([1]/[2]/[0]/[S]/[Esc], Arrow*, Tab/Shift+Tab) & focus-trap preservation
 * 6. Static hygiene guardrails on `src/ui/eliteTrialModal.ts`
 */

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { contrastRatio } from '../src/render/palette';
import { createRun, step, type RunState } from '../src/sim/index';
import {
  mountEliteTrialModal,
  resolveEliteTrialDecisionAdvice,
  type EliteTrialChoice,
  type EliteTrialKind,
  type EliteTrialModalView,
  type EliteTrialRewardKind,
} from '../src/ui/eliteTrialModal';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import {
  auditStylesCssRedlines,
  stripCssCommentsAndStrings,
} from './helpers/stylesCssRedlines';

const WORKTREE_ROOT = path.resolve(__dirname, '..');

const MODERN_SLANG_RE =
  /(?:普攻|掉血|集火|面板|构筑|破防|大招|真伤|吃满|遗物池|血线|气血压线|爆发输出|速攻收割)/;
const ENGLISH_STAT_RE = /\b(?:HP|ATK|DEF|SPD|DPS|Buff|Debuff|RNG)\b/i;
const STALE_FACILITY_RE = /(?:灵泉|神龛)/;
const FALSE_OPTION_B_OR_PACT_RE =
  /(?:压低敌兽血量|血量压低|压低血量|压血增契|血量越低.{0,4}结契|残血.{0,4}结契率|气血越低.{0,4}结契|暂离.{0,6}回血并关闭|暂离.{0,6}熄灭|暂离.{0,6}直接获得)/;
const SCIENTIFIC_NOTATION_RE = /\b\d+(?:\.\d+)?e[+-]\d+\b/i;

function readWorkspaceFile(relPath: string): string {
  return fs.readFileSync(path.resolve(WORKTREE_ROOT, relPath), 'utf8');
}

function makeTrial(overrides: Partial<EliteTrialModalView> = {}): EliteTrialModalView {
  return {
    eliteTrialId: 'elite_trial_w6_01',
    floor: 2,
    kind: 'iron_gauntlet',
    rewardKind: 'rare_relic',
    floorHostility: 18,
    enemyPreviewNames: ['碑印兽', '苔蚀兽'],
    ...overrides,
  };
}

function assertCleanTrialCopy(text: string, label: string): void {
  expect(findForbiddenTerm(text), `${label} contains forbidden term`).toBeNull();
  expect(text, `${label} contains modern slang`).not.toMatch(MODERN_SLANG_RE);
  expect(text, `${label} contains English stat abbrev`).not.toMatch(ENGLISH_STAT_RE);
  expect(text, `${label} contains stale facility name`).not.toMatch(STALE_FACILITY_RE);
  expect(text, `${label} contains false Option B or pact claim`).not.toMatch(
    FALSE_OPTION_B_OR_PACT_RE,
  );
  expect(text, `${label} contains Western star ★`).not.toContain('★');
  expect(text, `${label} leaked undefined`).not.toContain('undefined');
  expect(text, `${label} leaked NaN`).not.toContain('NaN');
  expect(text, `${label} leaked Infinity`).not.toContain('Infinity');
  expect(text, `${label} leaked function source`).not.toContain('function');
  expect(text, `${label} leaked scientific notation`).not.toMatch(SCIENTIFIC_NOTATION_RE);
}

// =============================================================================
// Instrumented Headless DOM Harness (write counters, style:undefined mode, focus trap)
// =============================================================================

interface ListenerEntry {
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
  public tabIndex = -1;
  public isContentEditable = false;
  public parentNode: FakeElement | null = null;
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners: ListenerEntry[] = [];
  public writeCount = 0;
  public focusCount = 0;
  public blurCount = 0;

  private _className = '';
  private _hidden = false;
  private _disabled = false;
  private _textContent = '';
  private _title = '';
  public readonly style: Record<string, string> | undefined;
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

  constructor(
    tagName: string,
    docState: DocState,
    options?: { readonly omitStyle?: boolean; readonly nullStyle?: boolean },
  ) {
    this.tagName = tagName.toUpperCase();
    this.docState = docState;
    if (options?.omitStyle === true) {
      this.style = undefined;
    } else if (options?.nullStyle === true) {
      this.style = null as unknown as undefined;
    } else {
      const rawStyle: Record<string, string> = {};
      this.style = new Proxy(rawStyle, {
        set: (target, prop, value) => {
          this.writeCount += 1;
          target[String(prop)] = String(value);
          return true;
        },
      });
    }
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

  public get textContent(): string {
    if (this.children.length === 0) return this._textContent;
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(val: string) {
    this.writeCount += 1;
    this._textContent = val;
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
  }

  public get title(): string {
    return this._title;
  }

  public set title(val: string) {
    this.writeCount += 1;
    this._title = String(val ?? '');
  }

  public get isConnected(): boolean {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (cur === activeHost) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  public appendChild<T extends FakeElement>(child: T): T {
    this.writeCount += 1;
    if (child.parentNode !== null) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public removeChild(child: FakeElement): void {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.writeCount += 1;
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    this.writeCount += 1;
    for (const c of [...this.children]) this.removeChild(c);
    this._textContent = '';
    for (const n of nodes) this.appendChild(n);
  }

  public remove(): void {
    this.writeCount += 1;
    this.parentNode?.removeChild(this);
  }

  public setAttribute(name: string, value: string): void {
    this.writeCount += 1;
    this.attributes.set(name, value);
    if (name === 'id') this.id = value;
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public addEventListener(
    type: string,
    listener: (event: unknown) => void,
    capture?: boolean,
  ): void {
    this.listeners.push({ type, listener, capture: Boolean(capture) });
  }

  public removeEventListener(
    type: string,
    listener: (event: unknown) => void,
    capture?: boolean,
  ): void {
    const cap = Boolean(capture);
    const idx = this.listeners.findIndex(
      (e) => e.type === type && e.listener === listener && e.capture === cap,
    );
    if (idx >= 0) this.listeners.splice(idx, 1);
  }

  public click(): void {
    const ev = {
      type: 'click',
      target: this,
      currentTarget: this,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {},
    };
    for (const entry of [...this.listeners]) {
      if (entry.type === 'click') entry.listener(ev);
    }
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

  public matches(selector: string): boolean {
    const sel = selector.trim();
    if (sel === '[role="dialog"]') return this.getAttribute('role') === 'dialog';
    if (sel === '[hidden]') return this.hidden === true;
    if (sel.startsWith('.')) return this.classList.contains(sel.slice(1));
    return this.tagName === sel.toUpperCase();
  }

  public closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  public querySelectorAll(selector: string): FakeElement[] {
    const parts = selector.split(',').map((s) => s.trim());
    const found: FakeElement[] = [];
    const walk = (node: FakeElement): void => {
      for (const child of node.children) {
        if (parts.some((p) => child.matches(p))) found.push(child);
        walk(child);
      }
    };
    walk(this);
    return found;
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

  public sumWriteCounts(): number {
    let total = this.writeCount;
    for (const c of this.children) total += c.sumWriteCounts();
    return total;
  }

  public resetWriteCounts(): void {
    this.writeCount = 0;
    for (const c of this.children) c.resetWriteCounts();
  }
}

interface InstalledDom {
  readonly host: FakeElement;
  readonly doc: { activeElement: FakeElement | null; createElement: (tag: string) => FakeElement };
  readonly windowListeners: ListenerEntry[];
  readonly dispatchWindowKeyDown: (partial: Partial<KeyboardEvent>) => {
    readonly defaultPrevented: boolean;
    readonly propagationStopped: boolean;
    readonly immediatePropagationStopped: boolean;
  };
  readonly restore: () => void;
}

const DOM_KEYS = [
  'document',
  'window',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
] as const;

let activeHost: FakeElement | null = null;
let activeDom: InstalledDom | null = null;

function installFakeDom(options?: {
  readonly omitHtmlElementGlobal?: boolean;
  readonly omitStyle?: boolean;
  readonly nullStyle?: boolean;
}): InstalledDom {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_KEYS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  const docState: DocState = { activeElement: null };
  const host = new FakeElement('div', docState, options);
  activeHost = host;
  const windowListeners: ListenerEntry[] = [];

  const doc = {
    get activeElement(): FakeElement | null {
      return docState.activeElement;
    },
    set activeElement(el: FakeElement | null) {
      docState.activeElement = el;
    },
    createElement(tag: string): FakeElement {
      return new FakeElement(tag, docState, options);
    },
  };

  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener(type: string, listener: (event: unknown) => void, capture = false): void {
      windowListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener(type: string, listener: (event: unknown) => void, capture = false): void {
      const cap = Boolean(capture);
      const idx = windowListeners.findIndex(
        (e) => e.type === type && e.listener === listener && e.capture === cap,
      );
      if (idx >= 0) windowListeners.splice(idx, 1);
    },
  };

  Object.defineProperty(globalThis, 'Node', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  if (options?.omitHtmlElementGlobal === true) {
    Reflect.deleteProperty(globalThis, 'HTMLElement');
    Reflect.deleteProperty(globalThis, 'HTMLButtonElement');
  } else {
    Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeElement, configurable: true, writable: true });
  }
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });

  return {
    host,
    doc,
    windowListeners,
    dispatchWindowKeyDown(partial: Partial<KeyboardEvent>) {
      let prevented = Boolean(partial.defaultPrevented);
      let stopped = false;
      let immediateStopped = false;
      const ev = {
        key: partial.key ?? '',
        code: partial.code ?? '',
        shiftKey: Boolean(partial.shiftKey),
        ctrlKey: Boolean(partial.ctrlKey),
        metaKey: Boolean(partial.metaKey),
        altKey: Boolean(partial.altKey),
        repeat: Boolean(partial.repeat),
        isComposing: Boolean(partial.isComposing),
        target: partial.target ?? null,
        get defaultPrevented() {
          return prevented;
        },
        preventDefault() {
          prevented = true;
        },
        stopPropagation() {
          stopped = true;
        },
        stopImmediatePropagation() {
          immediateStopped = true;
        },
      };
      for (const entry of [...windowListeners]) {
        if (immediateStopped) break;
        if (entry.type === 'keydown') entry.listener(ev);
      }
      return {
        defaultPrevented: prevented,
        propagationStopped: stopped,
        immediatePropagationStopped: immediateStopped,
      };
    },
    restore() {
      activeHost = null;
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
// 1. Pure Helper: resolveEliteTrialDecisionAdvice (3 kinds × 2 rewards + fallback)
// =============================================================================

describe('W6.1: resolveEliteTrialDecisionAdvice situational matrix & sim alignment', () => {
  it('returns empty string for null, undefined, arrays, and primitive inputs', () => {
    for (const bad of [null, undefined, [], ['iron_gauntlet'], 'iron_gauntlet', 42, true, NaN]) {
      expect(
        resolveEliteTrialDecisionAdvice(bad as unknown as EliteTrialModalView),
        `input=${String(bad)}`,
      ).toBe('');
    }
  });

  it('produces crisp (<= 48 chars), sim-accurate, distinct tactical advice for all 3 kinds × 2 rewards', () => {
    const kinds: readonly EliteTrialKind[] = ['iron_gauntlet', 'ember_crucible', 'echo_duel'];
    const rewards: readonly EliteTrialRewardKind[] = ['rare_relic', 'high_bond_sigil'];
    const seen = new Set<string>();

    for (const kind of kinds) {
      for (const rewardKind of rewards) {
        const advice = resolveEliteTrialDecisionAdvice(makeTrial({ kind, rewardKind }));
        expect(advice.length, `${kind}/${rewardKind} non-empty`).toBeGreaterThan(15);
        expect(advice.length, `${kind}/${rewardKind} <= 48 chars: "${advice}"`).toBeLessThanOrEqual(
          48,
        );
        expect(advice, `${kind}/${rewardKind} mentions [2] leave`).toContain('[2]');
        expect(advice, `${kind}/${rewardKind} mentions 暂离`).toContain('暂离');
        assertCleanTrialCopy(advice, `${kind}/${rewardKind}`);
        seen.add(advice);
      }
    }

    // All 6 combinations produce distinct tailored guidance
    expect(seen.size).toBe(6);

    // Exact sim-mechanic alignment checks
    const ironRare = resolveEliteTrialDecisionAdvice(
      makeTrial({ kind: 'iron_gauntlet', rewardKind: 'rare_relic' }),
    );
    expect(ironRare).toContain('+6');
    expect(ironRare).toContain('破盾');
    expect(ironRare).toContain('稀珍遗物');

    const ironBond = resolveEliteTrialDecisionAdvice(
      makeTrial({ kind: 'iron_gauntlet', rewardKind: 'high_bond_sigil' }),
    );
    expect(ironBond).toContain('+6');
    expect(ironBond).toContain('破盾');
    expect(ironBond).toContain('+15%');
    expect(ironBond).toContain('回血');
    expect(ironBond).toContain('降敌意');

    const emberRare = resolveEliteTrialDecisionAdvice(
      makeTrial({ kind: 'ember_crucible', rewardKind: 'rare_relic' }),
    );
    expect(emberRare).toContain('+10%');
    expect(emberRare).toContain('[1/2/3]');
    expect(emberRare).toContain('稀珍遗物');

    const emberBond = resolveEliteTrialDecisionAdvice(
      makeTrial({ kind: 'ember_crucible', rewardKind: 'high_bond_sigil' }),
    );
    expect(emberBond).toContain('+10%');
    expect(emberBond).toContain('[1/2/3]');
    expect(emberBond).toContain('+15%');
    expect(emberBond).toContain('回血');

    const echoRare = resolveEliteTrialDecisionAdvice(
      makeTrial({ kind: 'echo_duel', rewardKind: 'rare_relic' }),
    );
    expect(echoRare).toContain('+2');
    expect(echoRare).toContain('[1/2/3]');
    expect(echoRare).toContain('稀珍遗物');

    const echoBond = resolveEliteTrialDecisionAdvice(
      makeTrial({ kind: 'echo_duel', rewardKind: 'high_bond_sigil' }),
    );
    expect(echoBond).toContain('+2');
    expect(echoBond).toContain('[1/2/3]');
    expect(echoBond).toContain('+15%');
    expect(echoBond).toContain('回血');
  });

  it('returns safe generic tactical reminder for unknown, malformed, and prototype-key kind values', () => {
    const knownOutputs = new Set<string>();
    for (const kind of ['iron_gauntlet', 'ember_crucible', 'echo_duel'] as const) {
      for (const rewardKind of ['rare_relic', 'high_bond_sigil'] as const) {
        knownOutputs.add(resolveEliteTrialDecisionAdvice(makeTrial({ kind, rewardKind })));
      }
    }

    for (const badKind of [
      'unknown_trial',
      'iron_bulwark',
      '',
      'toString',
      'constructor',
      '__proto__',
      'valueOf',
      null,
      undefined,
      123,
    ]) {
      const advice = resolveEliteTrialDecisionAdvice(
        makeTrial({ kind: badKind as unknown as EliteTrialKind }),
      );
      expect(advice.length, `badKind=${String(badKind)} non-empty`).toBeGreaterThan(15);
      expect(advice.length, `badKind=${String(badKind)} <= 48 chars`).toBeLessThanOrEqual(48);
      expect(advice).toContain('双精锐');
      expect(advice).toContain('[2]');
      expect(advice).toContain('暂离');
      expect(knownOutputs.has(advice)).toBe(false);
      assertCleanTrialCopy(advice, `fallback/${String(badKind)}`);
    }
  });

  it('handles malformed or prototype rewardKind safely on known trial kinds without throwing or leaking', () => {
    const ironRare = resolveEliteTrialDecisionAdvice(
      makeTrial({ kind: 'iron_gauntlet', rewardKind: 'rare_relic' }),
    );
    for (const badReward of ['__proto__', 'constructor', 'toString', null, undefined, 99]) {
      const advice = resolveEliteTrialDecisionAdvice(
        makeTrial({
          kind: 'iron_gauntlet',
          rewardKind: badReward as unknown as EliteTrialRewardKind,
        }),
      );
      expect(advice).toBe(ironRare);
      assertCleanTrialCopy(advice, `badReward/${String(badReward)}`);
    }
  });

  it('[H1 P1-2] never promises 稀珍遗物 when hasUnownedRelic === false and never promises 降敌意 when floorHostility normalizes to 0 (keeping unknown hostility intact)', () => {
    const kinds: readonly EliteTrialKind[] = ['iron_gauntlet', 'ember_crucible', 'echo_duel'];

    // 1. All relics owned (hasUnownedRelic === false) on rare_relic trials -> truthful regular-rest guidance
    const exhaustedSeen = new Set<string>();
    for (const kind of kinds) {
      const advice = resolveEliteTrialDecisionAdvice(
        makeTrial({ kind, rewardKind: 'rare_relic', hasUnownedRelic: false }),
      );
      expect(advice.length, `exhausted/${kind} non-empty`).toBeGreaterThan(15);
      expect(advice.length, `exhausted/${kind} <= 48 chars: "${advice}"`).toBeLessThanOrEqual(48);
      expect(advice, `exhausted/${kind} must not promise 稀珍遗物`).not.toContain('稀珍遗物');
      expect(advice, `exhausted/${kind} must not promise 夺稀珍`).not.toContain('夺稀珍');
      expect(advice, `exhausted/${kind} reflects exhausted relics`).toContain('遗物已收齐');
      expect(advice, `exhausted/${kind} reflects regular rest`).toContain('常规休整');
      expect(advice).toContain('[2]');
      expect(advice).toContain('暂离');
      assertCleanTrialCopy(advice, `exhausted/${kind}`);
      exhaustedSeen.add(advice);
    }
    expect(exhaustedSeen.size).toBe(3);

    // 2. high_bond_sigil when floorHostility normalizes to 0 (0, -0, -5) -> truthful zero-hostility guidance
    const zeroHostilitySeen = new Set<string>();
    for (const kind of kinds) {
      const zeroAdvice = resolveEliteTrialDecisionAdvice(
        makeTrial({ kind, rewardKind: 'high_bond_sigil', floorHostility: 0 }),
      );
      expect(zeroAdvice.length, `zeroHost/${kind} non-empty`).toBeGreaterThan(15);
      expect(zeroAdvice.length, `zeroHost/${kind} <= 48 chars: "${zeroAdvice}"`).toBeLessThanOrEqual(
        48,
      );
      expect(zeroAdvice, `zeroHost/${kind} must not promise 降敌意`).not.toContain('降敌意');
      expect(zeroAdvice).toContain('+15%');
      expect(zeroAdvice).toContain('回血');
      expect(zeroAdvice).toContain('敌意已归零');
      expect(zeroAdvice).toContain('[2]');
      expect(zeroAdvice).toContain('暂离');
      assertCleanTrialCopy(zeroAdvice, `zeroHost/${kind}`);
      zeroHostilitySeen.add(zeroAdvice);

      // Negative & -0 floorHostility also normalize to 0
      for (const negZero of [-0, -5]) {
        expect(
          resolveEliteTrialDecisionAdvice(
            makeTrial({ kind, rewardKind: 'high_bond_sigil', floorHostility: negZero }),
          ),
        ).toBe(zeroAdvice);
      }

      // Unknown/missing/non-finite floorHostility keeps original 降敌意 guidance
      for (const unknownHost of [undefined, Number.NaN, Number.POSITIVE_INFINITY]) {
        const unknownAdvice = resolveEliteTrialDecisionAdvice(
          makeTrial({
            kind,
            rewardKind: 'high_bond_sigil',
            floorHostility: unknownHost as number | undefined,
          }),
        );
        expect(unknownAdvice, `unknownHost=${String(unknownHost)}/${kind}`).toContain('降敌意');
      }
    }
    expect(zeroHostilitySeen.size).toBe(3);
  });

  it('[H1 P2-2] blocks prototype-inherited kind/rewardKind/hasUnownedRelic/floorHostility via Object.prototype.hasOwnProperty.call', () => {
    const inheritedKind = Object.create({
      kind: 'iron_gauntlet',
      rewardKind: 'high_bond_sigil',
    }) as EliteTrialModalView;
    const inheritedKindAdvice = resolveEliteTrialDecisionAdvice(inheritedKind);
    expect(inheritedKindAdvice).toContain('双精锐');
    expect(inheritedKindAdvice).not.toContain('重盾');
    assertCleanTrialCopy(inheritedKindAdvice, 'inherited kind');

    const inheritedReward = Object.assign(
      Object.create({
        rewardKind: 'high_bond_sigil',
        hasUnownedRelic: false,
        floorHostility: 0,
      }),
      {
        eliteTrialId: 'proto_reward_test',
        floor: 2,
        kind: 'iron_gauntlet',
      },
    ) as EliteTrialModalView;
    const expectedRare = resolveEliteTrialDecisionAdvice(
      makeTrial({ kind: 'iron_gauntlet', rewardKind: 'rare_relic' }),
    );
    expect(resolveEliteTrialDecisionAdvice(inheritedReward)).toBe(expectedRare);
  });

  it('[H1 P1-2] integrates real createRun({ eliteTrialMode: true }) + step(interact) + projectRunStateToViewModel for hasUnownedRelic:false and floorHostility:0 into mountEliteTrialModal', () => {
    const findTrialStateByReward = (
      targetReward: EliteTrialRewardKind,
    ): { readonly state: RunState; readonly trialId: string; readonly pos: { readonly x: number; readonly y: number } } => {
      for (let seed = 202601; seed <= 202720; seed += 1) {
        let state = createRun(seed, {
          starterParty: [
            { speciesId: 'echo_eave' },
            { speciesId: 'corrode_moss' },
            { speciesId: 'ember_candle' },
          ],
          maxFloors: 5,
          eliteTrialMode: true,
          content: CONTENT_PACK,
        });
        for (let floorStep = 0; floorStep < 4; floorStep += 1) {
          const matched = (state.dungeon.eliteTrials ?? []).find(
            (t) => t != null && !t.resolved && t.rewardKind === targetReward,
          );
          if (matched !== undefined) {
            return { state, trialId: matched.id, pos: matched.pos };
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
      throw new Error(`Could not locate real elite trial with rewardKind=${targetReward}`);
    };

    activeDom = installFakeDom();
    const modal = mountEliteTrialModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });
    try {
      const adviceEl = activeDom.host.findByClass('nc-elite-trial-advice')!;

      // 1. All relics owned on a real rare_relic elite trial -> hasUnownedRelic === false
      const rareFound = findTrialStateByReward('rare_relic');
      const allRelics: RunState['relics'] = CONTENT_PACK.relics.map((r) => ({
        id: r.id,
        charges: 0,
        maxCharges: null,
        active: true,
        triggeredCount: 0,
      }));
      const openedRare = step(
        {
          ...rareFound.state,
          relics: allRelics,
          dungeon: { ...rareFound.state.dungeon, playerPos: rareFound.pos },
        },
        { type: 'interact' },
        CONTENT_PACK,
      );
      expect(openedRare.pendingEliteTrialId).toBe(rareFound.trialId);
      const rareVm = projectRunStateToViewModel(openedRare, { content: CONTENT_PACK });
      expect(rareVm.eliteTrialOffer).not.toBeNull();
      expect(rareVm.eliteTrialOffer!.rewardKind).toBe('rare_relic');
      expect(rareVm.eliteTrialOffer!.hasUnownedRelic).toBe(false);

      modal.update(rareVm.eliteTrialOffer!);
      expect(modal.isOpen()).toBe(true);
      expect(adviceEl.hidden).toBe(false);
      expect(adviceEl.textContent).toBe(resolveEliteTrialDecisionAdvice(rareVm.eliteTrialOffer!));
      expect(adviceEl.textContent).not.toContain('稀珍遗物');
      expect(adviceEl.textContent).toContain('遗物已收齐');
      assertCleanTrialCopy(adviceEl.textContent, 'real sim rare_relic all-owned');

      // 2. floorHostility === 0 on a real high_bond_sigil elite trial
      const bondFound = findTrialStateByReward('high_bond_sigil');
      const openedBond = step(
        {
          ...bondFound.state,
          floorHostility: 0,
          dungeon: { ...bondFound.state.dungeon, playerPos: bondFound.pos },
        },
        { type: 'interact' },
        CONTENT_PACK,
      );
      expect(openedBond.pendingEliteTrialId).toBe(bondFound.trialId);
      const bondVm = projectRunStateToViewModel(openedBond, { content: CONTENT_PACK });
      expect(bondVm.eliteTrialOffer).not.toBeNull();
      expect(bondVm.eliteTrialOffer!.rewardKind).toBe('high_bond_sigil');
      expect(bondVm.eliteTrialOffer!.floorHostility).toBe(0);

      modal.update(bondVm.eliteTrialOffer!);
      expect(modal.isOpen()).toBe(true);
      expect(adviceEl.hidden).toBe(false);
      expect(adviceEl.textContent).toBe(resolveEliteTrialDecisionAdvice(bondVm.eliteTrialOffer!));
      expect(adviceEl.textContent).not.toContain('降敌意');
      expect(adviceEl.textContent).toContain('敌意已归零');
      assertCleanTrialCopy(adviceEl.textContent, 'real sim high_bond_sigil zero-hostility');
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 2. Live DOM Mount, Placement, Guarded Styling & WCAG Contrast
// =============================================================================

describe('W6.2: Live DOM placement, guarded inline style & style:undefined resilience', () => {
  it('mounts non-focusable .nc-elite-trial-advice after .nc-elite-trial-meta and before .nc-elite-trial-options with exact Nightcodex token styles & WCAG AA contrast', () => {
    activeDom = installFakeDom();
    const modal = mountEliteTrialModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });

    try {
      const dialog = activeDom.host.findByClass('nc-elite-trial-card')!;
      const metaEl = activeDom.host.findByClass('nc-elite-trial-meta')!;
      const adviceEl = activeDom.host.findByClass('nc-elite-trial-advice')!;
      const optionsWrap = activeDom.host.findByClass('nc-elite-trial-options')!;

      expect(adviceEl).not.toBeNull();
      expect(adviceEl.tagName).toBe('P');
      expect(adviceEl.hidden).toBe(true);
      expect(adviceEl.textContent).toBe('');
      expect(adviceEl.tabIndex).toBeLessThan(0);

      const metaIdx = dialog.children.indexOf(metaEl);
      const adviceIdx = dialog.children.indexOf(adviceEl);
      const optionsIdx = dialog.children.indexOf(optionsWrap);
      expect(metaIdx).toBeGreaterThanOrEqual(0);
      expect(adviceIdx).toBe(metaIdx + 1);
      expect(optionsIdx).toBe(adviceIdx + 1);

      // Zero inline styles on adviceEl — styled declaratively in src/ui/styles.css
      expect(Object.keys(adviceEl.style ?? {})).toEqual([]);

      // Verify full stylesheet redlines, declarative .nc-elite-trial-advice base + 680p/660p compact rules & WCAG AA contrast
      const rawCss = readWorkspaceFile('src/ui/styles.css');
      const audit = auditStylesCssRedlines(rawCss);
      expect(audit.violations).toEqual([]);

      const css = stripCssCommentsAndStrings(rawCss);
      const trialMetaIdx = css.indexOf('.nc-elite-trial-meta {');
      const trialAdviceIdx = css.indexOf('.nc-elite-trial-advice {');
      const trialOptionsIdx = css.indexOf('.nc-elite-trial-options {');
      expect(trialMetaIdx).toBeGreaterThan(-1);
      expect(trialAdviceIdx).toBeGreaterThan(trialMetaIdx);
      expect(trialOptionsIdx).toBeGreaterThan(trialAdviceIdx);

      const baseAdviceRule = /\.nc-elite-trial-advice\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
      expect(baseAdviceRule).toMatch(/font-size:\s*var\(--nc-fs-xs\)/);
      expect(baseAdviceRule).toMatch(/line-height:\s*1\.4/);
      expect(baseAdviceRule).toMatch(/color:\s*var\(--nc-amber-bright\)/);
      expect(baseAdviceRule).toMatch(/background:\s*rgba\(\s*212\s*,\s*168\s*,\s*83\s*,\s*0\.08\s*\)/);
      expect(baseAdviceRule).toMatch(/border:\s*1px\s+solid\s+rgba\(\s*212\s*,\s*168\s*,\s*83\s*,\s*0\.28\s*\)/);

      // Compact rules inside trailing @media (max-width: 1120px), (max-height: 680px) AND @media (max-height: 660px)
      const media1120Idx = css.lastIndexOf('@media (max-width: 1120px), (max-height: 680px)');
      const media660Idx = css.lastIndexOf('@media (max-height: 660px)');
      expect(media1120Idx).toBeGreaterThan(-1);
      expect(media660Idx).toBeGreaterThan(media1120Idx);
      const block1120 = css.slice(media1120Idx, media660Idx);
      const block660 = css.slice(media660Idx);
      for (const [label, block] of [
        ['<=1120px / <=680px', block1120],
        ['<=660px', block660],
      ] as const) {
        const compactRule = /\.nc-elite-trial-advice\s*\{([^}]*)\}/.exec(block)?.[1] ?? '';
        expect(compactRule, `Missing .nc-elite-trial-advice compact rule in ${label}`).not.toBe('');
        expect(compactRule, `${label} margin`).toMatch(/margin:\s*2px\s+0\s+0/);
        expect(compactRule, `${label} padding`).toMatch(/padding:\s*3px\s+8px/);
        expect(compactRule, `${label} line-height`).toMatch(/line-height:\s*1\.3/);
      }

      expect(css).toContain('--nc-fs-xs: 12px');
      const amberMatch = /--nc-amber-bright:\s*(#[0-9a-fA-F]{6})/.exec(css);
      expect(amberMatch).not.toBeNull();
      const fgHex = amberMatch![1]!;
      const crimsonTop: readonly [number, number, number] = [52, 24, 26];
      const blendedBgHex = `#${[
        Math.round(212 * 0.08 + crimsonTop[0] * 0.92),
        Math.round(168 * 0.08 + crimsonTop[1] * 0.92),
        Math.round(83 * 0.08 + crimsonTop[2] * 0.92),
      ]
        .map((c) => c.toString(16).padStart(2, '0'))
        .join('')}`;
      expect(contrastRatio(fgHex, blendedBgHex)).toBeGreaterThanOrEqual(4.5);

      // Opening populates adviceEl and reveals it
      const trial = makeTrial({ kind: 'ember_crucible', rewardKind: 'high_bond_sigil' });
      modal.update(trial);
      expect(adviceEl.hidden).toBe(false);
      expect(adviceEl.textContent).toBe(resolveEliteTrialDecisionAdvice(trial));
      assertCleanTrialCopy(dialog.textContent, 'open dialog');
    } finally {
      modal.destroy();
    }
  });

  it('mounts, updates, and destroys cleanly even when fake DOM elements omit style (style: undefined / null)', () => {
    for (const mode of [{ omitStyle: true }, { nullStyle: true }] as const) {
      activeDom?.restore();
      activeDom = installFakeDom(mode);
      const onChoose = vi.fn();
      const trial = makeTrial({ kind: 'echo_duel', rewardKind: 'rare_relic' });

      expect(() => {
        const modal = mountEliteTrialModal(activeDom!.host as unknown as HTMLElement, { onChoose });
        const adviceEl = activeDom!.host.findByClass('nc-elite-trial-advice')!;
        expect(adviceEl).not.toBeNull();
        modal.update(trial);
        expect(adviceEl.hidden).toBe(false);
        expect(adviceEl.textContent).toBe(resolveEliteTrialDecisionAdvice(trial));
        modal.update(null);
        expect(adviceEl.hidden).toBe(true);
        expect(adviceEl.textContent).toBe('');
        modal.destroy();
      }).not.toThrow();
    }
  });
});

// =============================================================================
// 3. Render Signature, Strictly 0 DOM Writes & Lifecycle Reset
// =============================================================================

describe('W6.3: Flat render signature, strictly 0 DOM writes & clean reset', () => {
  it('performs strictly 0 DOM writes on unchanged update() and repeated update(null), updates advice on kind/reward change, and resets cleanly in update(null) & destroy()', () => {
    activeDom = installFakeDom();
    const opener = activeDom.doc.createElement('button');
    activeDom.host.appendChild(opener);
    opener.focus();

    const stringifySpy = vi.spyOn(JSON, 'stringify');
    const modal = mountEliteTrialModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });
    const adviceEl = activeDom.host.findByClass('nc-elite-trial-advice')!;
    const backdrop = modal.root as unknown as FakeElement;

    // 1. Repeated update(null) while already closed -> strictly 0 DOM writes
    activeDom.host.resetWriteCounts();
    modal.update(null);
    modal.update(null);
    expect(activeDom.host.sumWriteCounts()).toBe(0);

    // 2. Open with iron_gauntlet / rare_relic
    const trialA = makeTrial({ kind: 'iron_gauntlet', rewardKind: 'rare_relic' });
    modal.update(trialA);
    expect(modal.isOpen()).toBe(true);
    expect(adviceEl.hidden).toBe(false);
    expect(adviceEl.textContent).toBe(resolveEliteTrialDecisionAdvice(trialA));

    // 3. Identical update(trialA) -> strictly 0 DOM writes (including guarded backdrop.hidden)
    activeDom.host.resetWriteCounts();
    modal.update({ ...trialA });
    expect(activeDom.host.sumWriteCounts()).toBe(0);

    // 4. Changing only rewardKind or hasUnownedRelic updates adviceEl & cards
    const trialB = makeTrial({ kind: 'iron_gauntlet', rewardKind: 'high_bond_sigil' });
    modal.update(trialB);
    expect(adviceEl.textContent).toBe(resolveEliteTrialDecisionAdvice(trialB));
    expect(adviceEl.textContent).not.toBe(resolveEliteTrialDecisionAdvice(trialA));

    const trialAExhausted = makeTrial({
      kind: 'iron_gauntlet',
      rewardKind: 'rare_relic',
      hasUnownedRelic: false,
    });
    modal.update(trialA);
    expect(adviceEl.textContent).toContain('稀珍遗物');
    modal.update(trialAExhausted);
    expect(adviceEl.textContent).toBe(resolveEliteTrialDecisionAdvice(trialAExhausted));
    expect(adviceEl.textContent).not.toContain('稀珍遗物');

    // [82b90c4a P2-3] Direct modal call with hasUnownedRelic:false & omitted rewardHeadline/rewardDetail
    // must use exhausted-relic fallback copy in buildAcceptCard consistent with adviceEl
    const exhaustedHeadlineEl = activeDom.host.findByClass('nc-elite-trial-reward-headline')!;
    const exhaustedDetailEl = activeDom.host.findByClass('nc-elite-trial-reward-detail')!;
    expect(exhaustedHeadlineEl.textContent).toBe('秘藏已满 · 常规战后休整');
    expect(exhaustedDetailEl.textContent).toBe('本局可获遗物已全数收齐，胜出改为常规战后休整。');
    expect(exhaustedHeadlineEl.textContent).not.toContain('稀珍遗物');
    expect(exhaustedDetailEl.textContent).not.toContain('稀珍遗物');
    assertCleanTrialCopy(exhaustedHeadlineEl.textContent, 'exhausted direct fallback headline');
    assertCleanTrialCopy(exhaustedDetailEl.textContent, 'exhausted direct fallback detail');

    // Explicit rewardHeadline/rewardDetail from liveAdapter keeps priority when hasUnownedRelic:false
    modal.update(
      makeTrial({
        kind: 'iron_gauntlet',
        rewardKind: 'rare_relic',
        hasUnownedRelic: false,
        rewardHeadline: '稀珍遗物（秘藏已满）',
        rewardDetail: '所有遗物皆已纳入行囊，克敌取胜后仅享常规战后休整。',
      }),
    );
    expect(activeDom.host.findByClass('nc-elite-trial-reward-headline')!.textContent).toBe(
      '稀珍遗物（秘藏已满）',
    );
    expect(activeDom.host.findByClass('nc-elite-trial-reward-detail')!.textContent).toBe(
      '所有遗物皆已纳入行囊，克敌取胜后仅享常规战后休整。',
    );

    // Prototype-inherited hasUnownedRelic:false must NOT trigger exhausted fallback
    const inheritedExhausted = Object.assign(Object.create({ hasUnownedRelic: false }), {
      eliteTrialId: 'proto_exhausted_check',
      floor: 2,
      kind: 'iron_gauntlet' as const,
      rewardKind: 'rare_relic' as const,
    }) as EliteTrialModalView;
    modal.update(inheritedExhausted);
    expect(activeDom.host.findByClass('nc-elite-trial-reward-headline')!.textContent).toContain(
      '稀珍遗物',
    );

    // 5. Closing via update(null) hides & clears adviceEl, hides backdrop, restores focus
    modal.update(null);
    expect(modal.isOpen()).toBe(false);
    expect(backdrop.hidden).toBe(true);
    expect(adviceEl.hidden).toBe(true);
    expect(adviceEl.textContent).toBe('');
    expect(activeDom.doc.activeElement).toBe(opener);

    // 6. Repeated update(null) after close -> strictly 0 DOM writes
    activeDom.host.resetWriteCounts();
    modal.update(null);
    modal.update(null);
    expect(activeDom.host.sumWriteCounts()).toBe(0);

    // 7. Re-open then destroy() clears & hides adviceEl and restores focus
    modal.update(trialA);
    expect(adviceEl.hidden).toBe(false);
    expect(adviceEl.textContent.length).toBeGreaterThan(0);

    modal.destroy();
    expect(modal.isOpen()).toBe(false);
    expect(backdrop.hidden).toBe(true);
    expect(adviceEl.hidden).toBe(true);
    expect(adviceEl.textContent).toBe('');
    expect(activeDom.host.findByClass('nc-elite-trial-backdrop')).toBeNull();
    expect(activeDom.doc.activeElement).toBe(opener);
    expect(stringifySpy).not.toHaveBeenCalled();

    // Idempotent destroy & post-destroy update no-op
    modal.destroy();
    modal.update(trialA);
    expect(modal.isOpen()).toBe(false);
  });

  it('[6c06064c P2-1] falls back metaEl reward badge to 秘藏已满 when rare_relic hasUnownedRelic===false and rewardBadge is omitted, keeps explicit rewardBadge priority, covers signature transitions, and blocks prototype-inherited hasUnownedRelic', () => {
    activeDom = installFakeDom();
    const modal = mountEliteTrialModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });
    try {
      const metaEl = activeDom.host.findByClass('nc-elite-trial-meta')!;
      const adviceEl = activeDom.host.findByClass('nc-elite-trial-advice')!;

      // 1. Standard rare_relic (hasUnownedRelic omitted) -> metaEl shows 稀珍遗物
      const normalRare = makeTrial({
        eliteTrialId: 'p2_1_badge_check',
        kind: 'iron_gauntlet',
        rewardKind: 'rare_relic',
      });
      modal.update(normalRare);
      expect(metaEl.textContent).toContain('奖赏品阶：稀珍遗物');
      expect(metaEl.textContent).not.toContain('秘藏已满');

      // 2. Flip to hasUnownedRelic: false with omitted rewardBadge -> signature invalidates,
      //    metaEl falls back to 秘藏已满 and matches adviceEl & acceptBtn (no 稀珍遗物 contradiction)
      const exhaustedRare = makeTrial({
        eliteTrialId: 'p2_1_badge_check',
        kind: 'iron_gauntlet',
        rewardKind: 'rare_relic',
        hasUnownedRelic: false,
      });
      modal.update(exhaustedRare);
      expect(metaEl.textContent).toContain('奖赏品阶：秘藏已满');
      expect(metaEl.textContent).not.toContain('稀珍遗物');
      expect(adviceEl.textContent).toContain('遗物已收齐');
      expect(adviceEl.textContent).not.toContain('稀珍遗物');
      const acceptBtn = activeDom.host.findByClass('nc-elite-trial-option--accept')!;
      expect(acceptBtn.textContent).toContain('秘藏已满 · 常规战后休整');
      expect(acceptBtn.textContent).not.toContain('稀珍遗物');
      assertCleanTrialCopy(metaEl.textContent, 'exhausted rare_relic metaEl');

      // Identical exhausted update -> strictly 0 DOM writes
      activeDom.host.resetWriteCounts();
      modal.update({ ...exhaustedRare });
      expect(activeDom.host.sumWriteCounts()).toBe(0);

      // 3. [64815cff P1-3] Single source of truth for rewardKind: whitespace-padded ' rare_relic ' & undefined
      //    both resolve to effectiveRewardKind === 'rare_relic', so hasUnownedRelic:false stays 100% consistent
      //    across metaEl, adviceEl, and acceptBtn (zero 稀珍遗物 contradiction)
      for (const badRareReward of [' rare_relic ', undefined, Symbol('reward')] as const) {
        modal.update(
          makeTrial({
            eliteTrialId: `p1_3_unified_${String(badRareReward)}`,
            kind: 'iron_gauntlet',
            rewardKind: badRareReward as unknown as EliteTrialRewardKind,
            hasUnownedRelic: false,
          }),
        );
        expect(metaEl.textContent, `reward=${String(badRareReward)}`).toContain('奖赏品阶：秘藏已满');
        expect(metaEl.textContent, `reward=${String(badRareReward)}`).not.toContain('稀珍遗物');
        expect(adviceEl.textContent, `reward=${String(badRareReward)}`).toContain('遗物已收齐');
        expect(adviceEl.textContent, `reward=${String(badRareReward)}`).not.toContain('稀珍遗物');
        const btn = activeDom.host.findByClass('nc-elite-trial-option--accept')!;
        expect(btn.textContent, `reward=${String(badRareReward)}`).toContain('秘藏已满 · 常规战后休整');
        expect(btn.textContent, `reward=${String(badRareReward)}`).not.toContain('稀珍遗物');
      }

      // 3b. [64815cff P1-3] ' high_bond_sigil ' -> 'high_bond_sigil' MUST invalidate signature (no freeze collision)
      //     even when kind is unknown (so adviceEl is identical generic copy for both updates)
      modal.update(
        makeTrial({
          eliteTrialId: 'p1_3_high_bond_pad',
          kind: 'unknown_kind' as unknown as EliteTrialKind,
          rewardKind: ' high_bond_sigil ' as unknown as EliteTrialRewardKind,
        }),
      );
      expect(metaEl.textContent).toContain('奖赏品阶：稀珍遗物');
      expect(activeDom.host.findByClass('nc-elite-trial-reward-headline')!.textContent).toContain(
        '稀珍遗物',
      );
      modal.update(
        makeTrial({
          eliteTrialId: 'p1_3_high_bond_pad',
          kind: 'unknown_kind' as unknown as EliteTrialKind,
          rewardKind: 'high_bond_sigil',
        }),
      );
      expect(metaEl.textContent).toContain('奖赏品阶：高契符印');
      expect(activeDom.host.findByClass('nc-elite-trial-reward-headline')!.textContent).toContain(
        '战中缔契率 +15%',
      );

      // 4. Explicit rewardBadge keeps priority even when hasUnownedRelic === false
      modal.update(
        makeTrial({
          eliteTrialId: 'p2_1_badge_check',
          kind: 'iron_gauntlet',
          rewardKind: 'rare_relic',
          hasUnownedRelic: false,
          rewardBadge: '稀珍遗物（已收齐）',
        }),
      );
      expect(metaEl.textContent).toContain('奖赏品阶：稀珍遗物（已收齐）');

      // 5. high_bond_sigil with hasUnownedRelic:false keeps 高契符印 badge
      modal.update(
        makeTrial({
          eliteTrialId: 'p2_1_high_bond',
          kind: 'iron_gauntlet',
          rewardKind: 'high_bond_sigil',
          hasUnownedRelic: false,
        }),
      );
      expect(metaEl.textContent).toContain('奖赏品阶：高契符印');
      expect(metaEl.textContent).not.toContain('秘藏已满');

      // 6. Prototype-inherited hasUnownedRelic:false and rewardBadge must be blocked
      const protoExhausted = Object.assign(
        Object.create({
          hasUnownedRelic: false,
          rewardBadge: '原型伪徽章',
        }),
        {
          eliteTrialId: 'p2_1_proto_exhausted',
          floor: 2,
          kind: 'iron_gauntlet' as const,
          rewardKind: 'rare_relic' as const,
        },
      ) as EliteTrialModalView;
      modal.update(protoExhausted);
      expect(metaEl.textContent).toContain('奖赏品阶：稀珍遗物');
      expect(metaEl.textContent).not.toContain('秘藏已满');
      expect(metaEl.textContent).not.toContain('原型伪徽章');
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 4. Numeric, Array & Prototype Boundary Hardening
// =============================================================================

describe('W6.4: Boundary resilience (non-object trial, floor [1,99], hostility [0,999_999], enemyPreviewNames, prototype keys)', () => {
  it('safely closes on null/undefined/array/primitive trial inputs in update() without throwing', () => {
    activeDom = installFakeDom();
    const opener = activeDom.doc.createElement('button');
    activeDom.host.appendChild(opener);
    opener.focus();

    const modal = mountEliteTrialModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });
    const adviceEl = activeDom.host.findByClass('nc-elite-trial-advice')!;

    try {
      for (const badTrial of [undefined, [], ['x'], 'bad', 42, true, NaN, null]) {
        modal.update(makeTrial());
        expect(modal.isOpen()).toBe(true);

        expect(() => modal.update(badTrial as unknown as EliteTrialModalView | null)).not.toThrow();
        expect(modal.isOpen()).toBe(false);
        expect(adviceEl.hidden).toBe(true);
        expect(adviceEl.textContent).toBe('');
        expect(activeDom.doc.activeElement).toBe(opener);
      }
    } finally {
      modal.destroy();
    }
  });

  it('clamps floor to [1, 99] and floorHostility to [0, 999_999], preventing NaN/Infinity/1e+25/undefined leaks', () => {
    activeDom = installFakeDom();
    const modal = mountEliteTrialModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });

    try {
      const dialog = activeDom.host.findByClass('nc-elite-trial-card')!;
      const titleEl = activeDom.host.findByClass('nc-elite-trial-title')!;
      const metaEl = activeDom.host.findByClass('nc-elite-trial-meta')!;

      const floorCases: ReadonlyArray<{ readonly raw: unknown; readonly expected: number }> = [
        { raw: NaN, expected: 1 },
        { raw: Infinity, expected: 1 },
        { raw: -Infinity, expected: 1 },
        { raw: -5, expected: 1 },
        { raw: 0, expected: 1 },
        { raw: 1, expected: 1 },
        { raw: 5, expected: 5 },
        { raw: 99, expected: 99 },
        { raw: 150, expected: 99 },
        { raw: 1e25, expected: 99 },
        { raw: '3', expected: 1 },
        { raw: undefined, expected: 1 },
      ];

      for (const { raw, expected } of floorCases) {
        modal.update(
          makeTrial({
            eliteTrialId: `floor_${String(raw)}`,
            floor: raw as number,
            floorHostility: 10,
          }),
        );
        expect(titleEl.textContent, `floor=${String(raw)}`).toContain(`第 ${expected} 层`);
        expect(metaEl.textContent, `floor=${String(raw)}`).toContain(`第 ${expected} 层`);
        assertCleanTrialCopy(dialog.textContent, `floor=${String(raw)}`);
      }

      const hostilityCases: ReadonlyArray<{
        readonly raw: unknown;
        readonly expectedSuffix: string | null;
      }> = [
        { raw: -5, expectedSuffix: '本层敌意 0' },
        { raw: -0, expectedSuffix: '本层敌意 0' },
        { raw: 0, expectedSuffix: '本层敌意 0' },
        { raw: 24, expectedSuffix: '本层敌意 24' },
        { raw: 999_999, expectedSuffix: '本层敌意 999999' },
        { raw: 1e25, expectedSuffix: '本层敌意 999999' },
        { raw: NaN, expectedSuffix: null },
        { raw: Infinity, expectedSuffix: null },
        { raw: -Infinity, expectedSuffix: null },
        { raw: '20', expectedSuffix: null },
        { raw: null, expectedSuffix: null },
        { raw: undefined, expectedSuffix: null },
      ];

      for (const { raw, expectedSuffix } of hostilityCases) {
        modal.update(
          makeTrial({
            eliteTrialId: `host_${String(raw)}`,
            floor: 2,
            floorHostility: raw as number,
          }),
        );
        if (expectedSuffix === null) {
          expect(metaEl.textContent, `hostility=${String(raw)}`).not.toContain('本层敌意');
        } else {
          expect(metaEl.textContent, `hostility=${String(raw)}`).toContain(expectedSuffix);
        }
        assertCleanTrialCopy(dialog.textContent, `hostility=${String(raw)}`);
      }
    } finally {
      modal.destroy();
    }
  });

  it('guards enemyPreviewNames against sparse arrays, huge sparse arrays, inherited prototype slots, non-strings, and prototype-key names', () => {
    activeDom = installFakeDom();
    const modal = mountEliteTrialModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });

    try {
      const dialog = activeDom.host.findByClass('nc-elite-trial-card')!;

      // 1. Sparse array with inherited Array.prototype[0] trap
      const sparseWithTrap: unknown[] = new Array(4);
      sparseWithTrap[2] = '烛烬兽';
      Object.defineProperty(Array.prototype, 0, {
        value: '恶意注入',
        configurable: true,
        writable: true,
      });
      try {
        modal.update(
          makeTrial({
            eliteTrialId: 'sparse_trap',
            enemyPreviewNames: sparseWithTrap as readonly string[],
          }),
        );
        const strip = activeDom.host.findByClass('nc-elite-trial-enemy-strip')!;
        expect(strip).not.toBeNull();
        expect(strip.textContent).toBe('守阵精锐：烛烬兽');
        expect(strip.textContent).not.toContain('恶意注入');
      } finally {
        Reflect.deleteProperty(Array.prototype, 0);
      }

      // 2. Huge sparse array must not hang and must omit strip cleanly when empty
      const hugeSparse: unknown[] = new Array(10_000_000);
      hugeSparse[1] = '苔蚀兽';
      expect(() =>
        modal.update(
          makeTrial({
            eliteTrialId: 'huge_sparse',
            enemyPreviewNames: hugeSparse as readonly string[],
          }),
        ),
      ).not.toThrow();
      expect(activeDom.host.findByClass('nc-elite-trial-enemy-strip')!.textContent).toBe(
        '守阵精锐：苔蚀兽',
      );

      // 3. Mixed non-strings, control chars, and prototype-key entries
      const poisonedNames: unknown[] = [
        null,
        undefined,
        NaN,
        Infinity,
        1e25,
        {},
        '   \u001f\n  ',
        '__proto__',
        'constructor',
        'prototype',
        'toString',
        'valueOf',
        '  碑印兽\u001e ',
      ];
      modal.update(
        makeTrial({
          eliteTrialId: 'poisoned_names',
          enemyPreviewNames: poisonedNames as readonly string[],
        }),
      );
      const cleanStrip = activeDom.host.findByClass('nc-elite-trial-enemy-strip')!;
      expect(cleanStrip.textContent).toBe('守阵精锐：碑印兽');
      assertCleanTrialCopy(dialog.textContent, 'poisoned_names');

      // 4. Only invalid/prototype entries -> omits enemy strip entirely
      modal.update(
        makeTrial({
          eliteTrialId: 'only_invalid_names',
          enemyPreviewNames: [
            '__proto__',
            'constructor',
            null as unknown as string,
            123 as unknown as string,
          ],
        }),
      );
      expect(activeDom.host.findByClass('nc-elite-trial-enemy-strip')).toBeNull();
      assertCleanTrialCopy(dialog.textContent, 'only_invalid_names');

      // 5. Prototype keys on kind & rewardKind render cleanly with fallback advice
      modal.update(
        makeTrial({
          eliteTrialId: 'proto_kind_reward',
          kind: '__proto__' as unknown as EliteTrialKind,
          rewardKind: 'constructor' as unknown as EliteTrialRewardKind,
        }),
      );
      const adviceEl = activeDom.host.findByClass('nc-elite-trial-advice')!;
      expect(adviceEl.hidden).toBe(false);
      expect(adviceEl.textContent).toContain('双精锐');
      expect(adviceEl.textContent).toContain('[2]');
      assertCleanTrialCopy(dialog.textContent, 'proto_kind_reward');

      // 6. [H1 P2-2] Case-insensitive & spaced unsafe preview tokens are blocked, and sanitizeOptionalCopy caps overlong strings to <= 120 chars
      modal.update(
        makeTrial({
          eliteTrialId: 'unsafe_case_and_length',
          title: '甲'.repeat(300),
          subtitle: '乙'.repeat(300),
          rewardHeadline: '丙'.repeat(300),
          enemyPreviewNames: [
            'ToString',
            'VALUEOF',
            'hasOwnProperty',
            'undefined',
            'NaN',
            'Infinity',
            'null',
            '__proto__ 兽',
            'constructor 异兽',
            'NaN 守卫',
            'NULL 灵兽',
            '檐鸣兽',
          ],
        }),
      );
      const filteredStrip = activeDom.host.findByClass('nc-elite-trial-enemy-strip')!;
      expect(filteredStrip).not.toBeNull();
      expect(filteredStrip.textContent).toBe('守阵精锐：檐鸣兽');
      const subtitleEl = activeDom.host.findByClass('nc-elite-trial-subtitle')!;
      expect(subtitleEl.textContent.length).toBeLessThanOrEqual(120);
      const rewardHeadlineEl = activeDom.host.findByClass('nc-elite-trial-reward-headline')!;
      expect(rewardHeadlineEl.textContent.length).toBeLessThanOrEqual(120);
      assertCleanTrialCopy(dialog.textContent, 'unsafe_case_and_length');
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 5. Keyboard ([1]/[2]/[0]/[S]/[Esc]) & Focus-Trap Preservation
// =============================================================================

describe('W6.5: Keyboard shortcuts & focus-trap preservation with advice node mounted', () => {
  it('preserves [1]/[2]/[0]/[S]/[Esc] shortcuts, repeat/modifier/IME/higher-dialog guards, and Tab/Arrow focus cycle strictly excluding .nc-elite-trial-advice', () => {
    activeDom = installFakeDom({ omitHtmlElementGlobal: true });
    const opener = activeDom.doc.createElement('button');
    activeDom.host.appendChild(opener);
    opener.focus();

    const chosen: EliteTrialChoice[] = [];
    const modal = mountEliteTrialModal(activeDom.host as unknown as HTMLElement, {
      onChoose: (choice) => chosen.push(choice),
    });
    const downstreamSpy = vi.fn();
    window.addEventListener('keydown', downstreamSpy, true);

    try {
      modal.update(makeTrial({ kind: 'echo_duel', rewardKind: 'high_bond_sigil' }));
      const acceptBtn = activeDom.host.findByClass('nc-elite-trial-option--accept')!;
      const leaveCardBtn = activeDom.host.findByClass('nc-elite-trial-option--leave')!;
      const footerLeaveBtn = activeDom.host.findByClass('nc-elite-trial-leave-btn')!;
      const adviceEl = activeDom.host.findByClass('nc-elite-trial-advice')!;

      expect(activeDom.doc.activeElement).toBe(acceptBtn);
      expect(adviceEl.hidden).toBe(false);

      // ArrowRight cycles strictly accept -> leaveCard -> footerLeave -> accept (never adviceEl)
      activeDom.dispatchWindowKeyDown({ code: 'ArrowRight', key: 'ArrowRight' });
      expect(activeDom.doc.activeElement).toBe(leaveCardBtn);
      activeDom.dispatchWindowKeyDown({ code: 'ArrowRight', key: 'ArrowRight' });
      expect(activeDom.doc.activeElement).toBe(footerLeaveBtn);
      activeDom.dispatchWindowKeyDown({ code: 'ArrowRight', key: 'ArrowRight' });
      expect(activeDom.doc.activeElement).toBe(acceptBtn);

      // Tab wraps footerLeave -> accept, Shift+Tab wraps accept -> footerLeave; stops propagation on all Tab
      const nonWrap = activeDom.dispatchWindowKeyDown({ code: 'Tab', key: 'Tab', shiftKey: false });
      expect(nonWrap.defaultPrevented).toBe(false);
      expect(nonWrap.immediatePropagationStopped).toBe(true);

      footerLeaveBtn.focus();
      const wrapFwd = activeDom.dispatchWindowKeyDown({ code: 'Tab', key: 'Tab', shiftKey: false });
      expect(wrapFwd.defaultPrevented).toBe(true);
      expect(activeDom.doc.activeElement).toBe(acceptBtn);

      const wrapBack = activeDom.dispatchWindowKeyDown({ code: 'Tab', key: 'Tab', shiftKey: true });
      expect(wrapBack.defaultPrevented).toBe(true);
      expect(activeDom.doc.activeElement).toBe(footerLeaveBtn);
      expect(activeDom.doc.activeElement).not.toBe(adviceEl);

      // Shortcuts: [1] -> accept; [2]/[0]/[S]/[Esc] -> leave
      activeDom.dispatchWindowKeyDown({ code: 'Digit1', key: '1' });
      activeDom.dispatchWindowKeyDown({ code: 'Digit2', key: '2' });
      activeDom.dispatchWindowKeyDown({ code: 'Digit0', key: '0' });
      activeDom.dispatchWindowKeyDown({ code: 'KeyS', key: 's' });
      activeDom.dispatchWindowKeyDown({ code: 'Escape', key: 'Escape' });
      expect(chosen).toEqual(['accept', 'leave', 'leave', 'leave', 'leave']);

      // Repeat is swallowed without firing onChoose
      chosen.length = 0;
      activeDom.dispatchWindowKeyDown({ code: 'Digit1', key: '1', repeat: true });
      activeDom.dispatchWindowKeyDown({ code: 'Escape', key: 'Escape', repeat: true });
      expect(chosen).toEqual([]);
      expect(downstreamSpy).not.toHaveBeenCalled();

      // Modifier keys (ctrlKey / metaKey / altKey), IME composition (isComposing), editable targets,
      // and visible sibling higher [role="dialog"] must NOT fire onChoose or hijack keys
      chosen.length = 0;
      const ctrlRes = activeDom.dispatchWindowKeyDown({ code: 'Digit1', key: '1', ctrlKey: true });
      const metaRes = activeDom.dispatchWindowKeyDown({ code: 'Digit1', key: '1', metaKey: true });
      const altRes = activeDom.dispatchWindowKeyDown({ code: 'Digit1', key: '1', altKey: true });
      const imeRes = activeDom.dispatchWindowKeyDown({
        code: 'Digit1',
        key: '1',
        isComposing: true,
      });
      const fakeInput = activeDom.doc.createElement('input');
      const editableRes = activeDom.dispatchWindowKeyDown({
        code: 'Digit2',
        key: '2',
        target: fakeInput as unknown as EventTarget,
      });
      expect(ctrlRes.defaultPrevented).toBe(false);
      expect(metaRes.defaultPrevented).toBe(false);
      expect(altRes.defaultPrevented).toBe(false);
      expect(imeRes.defaultPrevented).toBe(false);
      expect(editableRes.defaultPrevented).toBe(false);
      expect(chosen).toEqual([]);

      const higherDialog = activeDom.doc.createElement('section');
      higherDialog.setAttribute('role', 'dialog');
      activeDom.host.appendChild(higherDialog);
      const blockedBySibling1 = activeDom.dispatchWindowKeyDown({ code: 'Digit1', key: '1' });
      const blockedBySiblingEsc = activeDom.dispatchWindowKeyDown({
        code: 'Escape',
        key: 'Escape',
      });
      expect(blockedBySibling1.defaultPrevented).toBe(false);
      expect(blockedBySiblingEsc.defaultPrevented).toBe(false);
      expect(chosen).toEqual([]);

      // Hiding the sibling higher dialog immediately restores shortcut handling
      higherDialog.hidden = true;
      const restoredRes = activeDom.dispatchWindowKeyDown({ code: 'Digit1', key: '1' });
      expect(restoredRes.defaultPrevented).toBe(true);
      expect(chosen).toEqual(['accept']);
    } finally {
      modal.destroy();
      window.removeEventListener('keydown', downstreamSpy, true);
    }
  });

  it('[64815cff P2-11] does not hijack focus on re-render when a higher open dialog is visible or focus is outside the trial dialog, while still restoring focus inside dialog or when disconnected', () => {
    activeDom = installFakeDom();
    const outsideBtn = activeDom.doc.createElement('button');
    activeDom.host.appendChild(outsideBtn);

    const modal = mountEliteTrialModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });
    try {
      // 1. Open trial modal -> initial focus goes to acceptBtn
      modal.update(makeTrial({ eliteTrialId: 'focus_guard_1', kind: 'iron_gauntlet' }));
      const initialAccept = activeDom.host.findByClass('nc-elite-trial-option--accept')!;
      expect(activeDom.doc.activeElement).toBe(initialAccept);

      // 2. Higher open sibling dialog with focus inside it -> re-render MUST NOT steal focus
      const higherDialog = activeDom.doc.createElement('section');
      higherDialog.setAttribute('role', 'dialog');
      const higherBtn = activeDom.doc.createElement('button');
      higherDialog.appendChild(higherBtn);
      activeDom.host.appendChild(higherDialog);
      higherBtn.focus();
      expect(activeDom.doc.activeElement).toBe(higherBtn);

      modal.update(makeTrial({ eliteTrialId: 'focus_guard_2', kind: 'ember_crucible' }));
      expect(activeDom.doc.activeElement).toBe(higherBtn);

      // 3. Higher open sibling dialog visible while activeElement is null -> re-render MUST NOT steal focus
      activeDom.doc.activeElement = null;
      modal.update(makeTrial({ eliteTrialId: 'focus_guard_3', kind: 'echo_duel' }));
      expect(activeDom.doc.activeElement).toBeNull();

      // 4. Higher dialog hidden, focus on connected outside element -> re-render MUST NOT steal focus
      higherDialog.hidden = true;
      outsideBtn.focus();
      expect(activeDom.doc.activeElement).toBe(outsideBtn);
      modal.update(makeTrial({ eliteTrialId: 'focus_guard_4', kind: 'iron_gauntlet' }));
      expect(activeDom.doc.activeElement).toBe(outsideBtn);

      // 5. Focus inside dialog on leaveCardBtn (index 1) -> re-render restores focus to new leaveCardBtn
      const leaveCardBefore = activeDom.host.findByClass('nc-elite-trial-option--leave')!;
      leaveCardBefore.focus();
      modal.update(makeTrial({ eliteTrialId: 'focus_guard_5', kind: 'ember_crucible' }));
      const leaveCardAfter = activeDom.host.findByClass('nc-elite-trial-option--leave')!;
      expect(activeDom.doc.activeElement).toBe(leaveCardAfter);

      // 6. Focus on a disconnected element (no higher dialog) -> re-render recovers focus to new acceptBtn
      const detachedBtn = activeDom.doc.createElement('button');
      detachedBtn.focus();
      expect(detachedBtn.isConnected).toBe(false);
      modal.update(makeTrial({ eliteTrialId: 'focus_guard_6', kind: 'echo_duel' }));
      const acceptAfterRecovery = activeDom.host.findByClass('nc-elite-trial-option--accept')!;
      expect(activeDom.doc.activeElement).toBe(acceptAfterRecovery);
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 6. Static Source Hygiene Redlines on src/ui/eliteTrialModal.ts
// =============================================================================

describe('W6.6: Static source hygiene on src/ui/eliteTrialModal.ts', () => {
  it('enforces zero Math.random, zero JSON.stringify, zero innerHTML, zero viewModel, zero blur, zero pure hex, zero forbidden terms & zero slang', () => {
    const src = readWorkspaceFile('src/ui/eliteTrialModal.ts');
    expect(src).not.toMatch(/\bMath\.random\b/);
    expect(src).not.toContain('JSON.stringify');
    expect(src).not.toContain('innerHTML');
    expect(src).not.toContain('viewModel');
    expect(src).not.toMatch(/backdrop-filter:\s*blur/i);
    expect(src).not.toMatch(/#(?:000000|ffffff)\b/i);
    expect(src).not.toMatch(/#(?:000|fff)(?![0-9a-f])/i);
    expect(src).not.toMatch(STALE_FACILITY_RE);
    expect(src).not.toMatch(MODERN_SLANG_RE);
    expect(src).not.toMatch(/ELITE_TRIAL_(?:KIND|REWARD)_META\[[^\]]+\]!/);
    expect(src).not.toContain('adviceEl.style');
    expect(findForbiddenTerm(src)).toBeNull();
  });
});

// =============================================================================
// 7. W22: Hover Tooltips, ARIA Labels & Full Minimal-Mock-DOM Hardening
// =============================================================================

describe('W22: Elite Trial Modal Hover Tooltips, ARIA Labels & Minimal-Mock-DOM Hardening', () => {
  it('populates clean Chinese title & aria-label on accept, leave card, and footer leave buttons (normal, high_bond_sigil, exhausted rare_relic, and control-char inputs)', () => {
    activeDom = installFakeDom();
    const modal = mountEliteTrialModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });
    try {
      const footerLeaveBtn = activeDom.host.findByClass('nc-elite-trial-leave-btn')!;
      expect(footerLeaveBtn).not.toBeNull();

      // Mount-once footer leave tooltip & aria-label present immediately
      expect(footerLeaveBtn.title.length).toBeGreaterThan(10);
      expect(footerLeaveBtn.getAttribute('aria-label')).toBe(footerLeaveBtn.title);
      expect(footerLeaveBtn.title).toContain('[0]');
      expect(footerLeaveBtn.title).toContain('[S]');
      expect(footerLeaveBtn.title).toContain('[Esc]');
      expect(footerLeaveBtn.title).toContain('保留试炼坛');
      expect(footerLeaveBtn.title).not.toMatch(/[\u0000-\u001f\u007f]/);
      assertCleanTrialCopy(footerLeaveBtn.title, 'footerLeaveBtn.title');

      // 1. Normal iron_gauntlet + rare_relic with enemy previews
      modal.update(
        makeTrial({
          eliteTrialId: 'w22_iron_rare',
          kind: 'iron_gauntlet',
          rewardKind: 'rare_relic',
          enemyPreviewNames: ['碑印兽', '苔蚀兽'],
        }),
      );
      const acceptBtn = activeDom.host.findByClass('nc-elite-trial-option--accept')!;
      const leaveCardBtn = activeDom.host.findByClass('nc-elite-trial-option--leave')!;

      const expectedIronAccept =
        '[1] 迎战精锐试炼，重盾压阵，试炼奖赏：胜出必得稀珍遗物（优先未持稀珍品阶），试炼凶险：敌阵铁壁 · 全员护盾 +6，守阵精锐：碑印兽、苔蚀兽';
      expect(acceptBtn.title).toBe(expectedIronAccept);
      expect(acceptBtn.getAttribute('aria-label')).toBe(expectedIronAccept);
      expect(acceptBtn.title).not.toMatch(/[\u0000-\u001f\u007f]/);
      assertCleanTrialCopy(acceptBtn.title, 'acceptBtn iron_gauntlet rare_relic');

      expect(leaveCardBtn.title.length).toBeGreaterThan(15);
      expect(leaveCardBtn.getAttribute('aria-label')).toBe(leaveCardBtn.title);
      expect(leaveCardBtn.title).toContain('[2] 暂离保留');
      expect(leaveCardBtn.title).toContain('不触发精锐');
      expect(leaveCardBtn.title).toContain('保留试炼坛');
      expect(leaveCardBtn.title).toContain('折返再战');
      expect(leaveCardBtn.title).not.toMatch(/[\u0000-\u001f\u007f]/);
      assertCleanTrialCopy(leaveCardBtn.title, 'leaveCardBtn.title');

      // 2. Exhausted rare_relic (hasUnownedRelic: false) without enemy previews
      modal.update(
        makeTrial({
          eliteTrialId: 'w22_exhausted_rare',
          kind: 'echo_duel',
          rewardKind: 'rare_relic',
          hasUnownedRelic: false,
          enemyPreviewNames: [],
        }),
      );
      const exhaustedAcceptBtn = activeDom.host.findByClass('nc-elite-trial-option--accept')!;
      const expectedExhaustedAccept =
        '[1] 迎战精锐试炼，疾速蓄能，试炼奖赏：秘藏已满 · 常规战后休整，试炼凶险：疾鸣先机 · 速度 +2 且充能 +2';
      expect(exhaustedAcceptBtn.title).toBe(expectedExhaustedAccept);
      expect(exhaustedAcceptBtn.getAttribute('aria-label')).toBe(expectedExhaustedAccept);
      expect(exhaustedAcceptBtn.title).not.toContain('稀珍遗物');
      expect(exhaustedAcceptBtn.title).not.toContain('守阵精锐');
      assertCleanTrialCopy(exhaustedAcceptBtn.title, 'acceptBtn exhausted rare_relic');

      // 3. high_bond_sigil + ember_crucible with control chars injected into optional fields
      modal.update(
        makeTrial({
          eliteTrialId: 'w22_ctrl_sanitize',
          kind: 'ember_crucible',
          rewardKind: 'high_bond_sigil',
          tag: '烈攻\u0007增伤\n',
          rewardHeadline: '高契符印\u001f回血\t降敌意',
          modifierHeadline: '炉火\u0000炽盛\r+10%',
          enemyPreviewNames: ['烛烬兽\u001e', '苔蚀兽\n'],
        }),
      );
      const sanitizedAcceptBtn = activeDom.host.findByClass('nc-elite-trial-option--accept')!;
      expect(sanitizedAcceptBtn.title).toBe(sanitizedAcceptBtn.getAttribute('aria-label'));
      expect(sanitizedAcceptBtn.title).not.toMatch(/[\u0000-\u001f\u007f]/);
      expect(sanitizedAcceptBtn.title).toContain('[1] 迎战精锐试炼');
      expect(sanitizedAcceptBtn.title).toContain('守阵精锐：烛烬兽、苔蚀兽');
      assertCleanTrialCopy(sanitizedAcceptBtn.title, 'acceptBtn sanitized control chars');
    } finally {
      modal.destroy();
    }
  });

  it('keeps steady-frame identical update() and repeated update(null) at strictly 0 DOM writes (including title and setAttribute)', () => {
    activeDom = installFakeDom();
    const modal = mountEliteTrialModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });
    try {
      const trial = makeTrial({
        eliteTrialId: 'w22_steady',
        kind: 'ember_crucible',
        rewardKind: 'high_bond_sigil',
        enemyPreviewNames: ['烛烬兽', '苔蚀兽'],
      });
      modal.update(trial);

      const dialog = activeDom.host.findByClass('nc-elite-trial-card')!;
      const acceptBtn = activeDom.host.findByClass('nc-elite-trial-option--accept')!;
      const leaveCardBtn = activeDom.host.findByClass('nc-elite-trial-option--leave')!;
      const footerLeaveBtn = activeDom.host.findByClass('nc-elite-trial-leave-btn')!;

      expect(acceptBtn.title.length).toBeGreaterThan(0);
      expect(leaveCardBtn.title.length).toBeGreaterThan(0);
      expect(footerLeaveBtn.title.length).toBeGreaterThan(0);

      const spyDialogAttr = vi.spyOn(dialog, 'setAttribute');
      const spyAcceptAttr = vi.spyOn(acceptBtn, 'setAttribute');
      const spyLeaveAttr = vi.spyOn(leaveCardBtn, 'setAttribute');
      const spyFooterAttr = vi.spyOn(footerLeaveBtn, 'setAttribute');

      activeDom.host.resetWriteCounts();
      modal.update({ ...trial, enemyPreviewNames: [...trial.enemyPreviewNames!] });
      modal.update({ ...trial, enemyPreviewNames: [...trial.enemyPreviewNames!] });
      expect(activeDom.host.sumWriteCounts()).toBe(0);
      expect(spyDialogAttr).not.toHaveBeenCalled();
      expect(spyAcceptAttr).not.toHaveBeenCalled();
      expect(spyLeaveAttr).not.toHaveBeenCalled();
      expect(spyFooterAttr).not.toHaveBeenCalled();

      modal.update(null);
      activeDom.host.resetWriteCounts();
      modal.update(null);
      modal.update(null);
      expect(activeDom.host.sumWriteCounts()).toBe(0);
    } finally {
      modal.destroy();
    }
  });

  it('survives full-tree bare minimal mock DOM (no setAttribute/removeAttribute/classList/replaceChildren/remove/style/blur & undefined global DOM constructors) across mount -> update -> update(null) -> destroy with host.children.length === 0', () => {
    const saved = new Map<string, PropertyDescriptor | undefined>();
    for (const key of DOM_KEYS) {
      saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    }

    interface BareListener {
      readonly type: string;
      readonly listener: () => void;
    }

    interface BareEl {
      readonly tagName: string;
      id: string;
      type: string;
      title: string;
      tabIndex: number;
      hidden: boolean;
      disabled: boolean;
      className: string;
      textContent: string;
      parentNode: BareEl | null;
      readonly children: BareEl[];
      readonly listeners: BareListener[];
      appendChild(child: BareEl): BareEl;
      removeChild(child: BareEl): BareEl;
      addEventListener(type: string, listener: () => void): void;
      removeEventListener(type: string, listener: () => void): void;
      click(): void;
      findByClass(cls: string): BareEl | null;
    }

    const createBareEl = (tag: string): BareEl => {
      const el: BareEl = {
        tagName: tag.toUpperCase(),
        id: '',
        type: '',
        title: '',
        tabIndex: -1,
        hidden: false,
        disabled: false,
        className: '',
        textContent: '',
        parentNode: null,
        children: [],
        listeners: [],
        appendChild(child: BareEl): BareEl {
          if (child.parentNode && child.parentNode !== el) {
            child.parentNode.removeChild(child);
          }
          child.parentNode = el;
          el.children.push(child);
          return child;
        },
        removeChild(child: BareEl): BareEl {
          const idx = el.children.indexOf(child);
          if (idx >= 0) {
            el.children.splice(idx, 1);
            child.parentNode = null;
          }
          return child;
        },
        addEventListener(type: string, listener: () => void): void {
          el.listeners.push({ type, listener });
        },
        removeEventListener(type: string, listener: () => void): void {
          const idx = el.listeners.findIndex((e) => e.type === type && e.listener === listener);
          if (idx >= 0) el.listeners.splice(idx, 1);
        },
        click(): void {
          for (const entry of [...el.listeners]) {
            if (entry.type === 'click') entry.listener();
          }
        },
        findByClass(cls: string): BareEl | null {
          if (el.className.split(/\s+/).includes(cls)) return el;
          for (const c of el.children) {
            const found = c.findByClass(cls);
            if (found) return found;
          }
          return null;
        },
      };
      return el;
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
      for (const k of ['window', 'Node', 'Element', 'HTMLElement', 'HTMLButtonElement'] as const) {
        Object.defineProperty(globalThis, k, {
          value: undefined,
          configurable: true,
          writable: true,
        });
      }

      const chosen: EliteTrialChoice[] = [];
      const modal = mountEliteTrialModal(host as unknown as HTMLElement, {
        onChoose: (choice) => chosen.push(choice),
      });

      const optionsWrap = host.findByClass('nc-elite-trial-options')!;
      const footerLeaveBtn = host.findByClass('nc-elite-trial-leave-btn')!;
      expect(optionsWrap).not.toBeNull();
      expect(footerLeaveBtn.title).toContain('保留试炼坛');

      // Open frame 1
      expect(() =>
        modal.update(
          makeTrial({
            eliteTrialId: 'bare_1',
            kind: 'iron_gauntlet',
            rewardKind: 'rare_relic',
            enemyPreviewNames: ['碑印兽'],
          }),
        ),
      ).not.toThrow();
      expect(modal.isOpen()).toBe(true);
      expect(optionsWrap.children.length).toBe(2);
      const acceptBtn1 = host.findByClass('nc-elite-trial-option--accept')!;
      const leaveCard1 = host.findByClass('nc-elite-trial-option--leave')!;
      expect(acceptBtn1.title).toContain('[1] 迎战精锐试炼');
      expect(leaveCard1.title).toContain('[2] 暂离保留');

      // Clicking buttons without .blur() must not throw
      expect(() => acceptBtn1.click()).not.toThrow();
      expect(() => leaveCard1.click()).not.toThrow();
      expect(() => footerLeaveBtn.click()).not.toThrow();
      expect(chosen).toEqual(['accept', 'leave', 'leave']);

      // Re-render frame 2 must drain previous optionsWrap children (length stays 2, never accumulates)
      expect(() =>
        modal.update(
          makeTrial({
            eliteTrialId: 'bare_2',
            kind: 'echo_duel',
            rewardKind: 'high_bond_sigil',
          }),
        ),
      ).not.toThrow();
      expect(optionsWrap.children.length).toBe(2);

      // update(null) closes and drains optionsWrap cleanly
      expect(() => modal.update(null)).not.toThrow();
      expect(modal.isOpen()).toBe(false);
      expect(optionsWrap.children.length).toBe(0);

      // Re-open then destroy removes backdrop from host
      expect(() =>
        modal.update(makeTrial({ eliteTrialId: 'bare_3', kind: 'ember_crucible' })),
      ).not.toThrow();
      expect(optionsWrap.children.length).toBe(2);
      expect(() => modal.destroy()).not.toThrow();
      expect(modal.isOpen()).toBe(false);
      expect(optionsWrap.children.length).toBe(0);
      expect(host.children.length).toBe(0);
    } finally {
      for (const key of DOM_KEYS) {
        const desc = saved.get(key);
        if (desc === undefined) Reflect.deleteProperty(globalThis, key);
        else Object.defineProperty(globalThis, key, desc);
      }
    }
  });

  it('static guardrails: forbids .title.length, bare .blur(), bare .classList., and centralizes .setAttribute/.replaceChildren/.remove()', () => {
    const src = readWorkspaceFile('src/ui/eliteTrialModal.ts');
    expect(src).not.toContain('.title.length');
    expect(src.match(/\.setAttribute\(/g) ?? []).toHaveLength(1);
    expect(src.match(/\.removeAttribute\(/g) ?? []).toHaveLength(0);
    expect(src.match(/\.replaceChildren\(/g) ?? []).toHaveLength(1);
    expect(src.match(/\.remove\(\)/g) ?? []).toHaveLength(1);
    expect(src).not.toMatch(/\.blur\(\)/);
    expect(src).not.toMatch(/\.classList\./);
    expect(findForbiddenTerm(src)).toBeNull();
  });
});
