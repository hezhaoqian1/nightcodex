import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { summarizeMetaChronicle, type MetaChronicleSummary } from '../src/save/chronicle';
import {
  ONBOARDING_FUNNEL_STEPS,
  ONBOARDING_FUNNEL_STEP_LABELS,
  createEmptyOnboardingFunnel,
  recordFunnelMilestone,
  summarizeOnboardingFunnel,
  type OnboardingFunnelReport,
  type OnboardingFunnelStepId,
} from '../src/save/onboardingFunnel';
import { createDefaultMetaProgress } from '../src/save/progression';
import {
  formatBackupExportError,
  formatBackupImportError,
  formatDifficultyLabel,
  mountChronicleModal,
} from '../src/ui/chronicleModal';
import {
  auditStylesCssRedlines,
  checkStrippedCssBraceBalance,
  stripCssCommentsAndStrings,
} from './helpers/stylesCssRedlines';

const WORKTREE_ROOT = path.resolve(__dirname, '..');
const SLANG_RE =
  /(?:普攻|掉血|集火|面板|构筑|破防|大招|真伤|吃满|遗物池|血线|气血压线|爆发输出|速攻收割)/;
const FALSE_OPTION_B_HP_RE = /(?:压低敌兽血量|血量压低|压低血量)/;
const ENG_STAT_RE = /\b(?:HP|ATK|DEF|SPD)\b/;

function readWorkspaceFile(relPath: string): string {
  return fs.readFileSync(path.resolve(WORKTREE_ROOT, relPath), 'utf8');
}

function assertCleanSourceCode(src: string, label: string): void {
  expect(findForbiddenTerm(src), `${label} contains forbidden term`).toBeNull();
  expect(src, `${label} contains modern slang`).not.toMatch(SLANG_RE);
  expect(src, `${label} contains Western star`).not.toContain('\u2605');
}

function assertCleanPlayerCopy(text: string, label: string): void {
  assertCleanSourceCode(text, label);
  expect(text, `${label} leaked undefined`).not.toContain('undefined');
}

// =============================================================================
// Minimal Headless DOM Harness with DOM-Write Instrumentation
// =============================================================================

interface ListenerEntry {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

class FakeElement {
  public readonly tagName: string;
  public id = '';
  public type = '';
  public rows = 0;
  public tabIndex = -1;
  public isContentEditable = false;
  public parentNode: FakeElement | null = null;
  public readonly dataset: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners: ListenerEntry[] = [];

  private _hidden = false;
  private _text = '';
  private _className = '';
  private _disabled = false;
  private _readOnly = false;
  private _title = '';
  private _value = '';
  private _placeholder = '';
  private readonly _styleBacking: Record<string, string> = {};
  public readonly style: Record<string, string>;

  public writeStats = {
    textContent: 0,
    hidden: 0,
    className: 0,
    disabled: 0,
    readOnly: 0,
    title: 0,
    value: 0,
    placeholder: 0,
    setAttribute: 0,
    removeAttribute: 0,
    style: 0,
    replaceChildren: 0,
    appendChild: 0,
    removeChild: 0,
    classToggle: 0,
  };

  public get className(): string {
    return this._className;
  }

  public set className(val: string) {
    this.writeStats.className += 1;
    this._className = val;
  }

  public get disabled(): boolean {
    return this._disabled;
  }

  public set disabled(val: boolean) {
    this.writeStats.disabled += 1;
    this._disabled = Boolean(val);
  }

  public get readOnly(): boolean {
    return this._readOnly;
  }

  public set readOnly(val: boolean) {
    this.writeStats.readOnly += 1;
    this._readOnly = Boolean(val);
  }

  public get title(): string {
    return this._title;
  }

  public set title(val: string) {
    this.writeStats.title += 1;
    this._title = val;
  }

  public get value(): string {
    return this._value;
  }

  public set value(val: string) {
    this.writeStats.value += 1;
    this._value = val;
  }

  public get placeholder(): string {
    return this._placeholder;
  }

  public set placeholder(val: string) {
    this.writeStats.placeholder += 1;
    this._placeholder = val;
  }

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
      this.className.split(/\s+/).filter(Boolean).includes(token),
    toggle: (token: string, force?: boolean): boolean => {
      this.writeStats.classToggle += 1;
      const list = this.className.split(/\s+/).filter(Boolean);
      const has = list.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) list.push(token);
      if (!want && has) list.splice(list.indexOf(token), 1);
      this.className = list.join(' ');
      return want;
    },
  };

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
    this.style = new Proxy(this._styleBacking, {
      set: (target, prop, value) => {
        this.writeStats.style += 1;
        target[String(prop)] = String(value);
        return true;
      },
      get: (target, prop) => target[String(prop)],
    });
  }

  public get hidden(): boolean {
    return this._hidden;
  }

  public set hidden(val: boolean) {
    this.writeStats.hidden += 1;
    this._hidden = Boolean(val);
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(value: string) {
    this.writeStats.textContent += 1;
    this._text = value;
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
  }

  public get isConnected(): boolean {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (cur === activeHost) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  public resetWriteStatsDeep(): void {
    this.writeStats = {
      textContent: 0,
      hidden: 0,
      className: 0,
      disabled: 0,
      readOnly: 0,
      title: 0,
      value: 0,
      placeholder: 0,
      setAttribute: 0,
      removeAttribute: 0,
      style: 0,
      replaceChildren: 0,
      appendChild: 0,
      removeChild: 0,
      classToggle: 0,
    };
    for (const child of this.children) {
      child.resetWriteStatsDeep();
    }
  }

  public totalWritesDeep(): number {
    const own =
      this.writeStats.textContent +
      this.writeStats.hidden +
      this.writeStats.className +
      this.writeStats.disabled +
      this.writeStats.readOnly +
      this.writeStats.title +
      this.writeStats.value +
      this.writeStats.placeholder +
      this.writeStats.setAttribute +
      this.writeStats.removeAttribute +
      this.writeStats.style +
      this.writeStats.replaceChildren +
      this.writeStats.appendChild +
      this.writeStats.removeChild +
      this.writeStats.classToggle;
    let sum = own;
    for (const child of this.children) {
      sum += child.totalWritesDeep();
    }
    return sum;
  }

  public appendChild<T extends FakeElement>(child: T): T {
    this.writeStats.appendChild += 1;
    if (child.parentNode !== null) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public removeChild(child: FakeElement): void {
    this.writeStats.removeChild += 1;
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    this.writeStats.replaceChildren += 1;
    for (const c of [...this.children]) this.removeChild(c);
    this._text = '';
    for (const n of nodes) this.appendChild(n);
  }

  public remove(): void {
    this.parentNode?.removeChild(this);
  }

  public setAttribute(name: string, value: string): void {
    this.writeStats.setAttribute += 1;
    this.attributes.set(name, value);
    if (name === 'id') this.id = value;
    if (name === 'placeholder') this.placeholder = value;
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.writeStats.removeAttribute += 1;
    this.attributes.delete(name);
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

  public focus(): void {
    if (activeDoc) activeDoc.activeElement = this;
  }

  public blur(): void {
    if (activeDoc && activeDoc.activeElement === this) activeDoc.activeElement = null;
  }

  public select(): void {}

  public contains(target: unknown): boolean {
    if (target === this) return true;
    return this.children.some((c) => c.contains(target));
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
}

interface InstalledDom {
  readonly host: FakeElement;
  readonly doc: { activeElement: FakeElement | null; createElement: (tag: string) => FakeElement };
  readonly windowListeners: ListenerEntry[];
  readonly restore: () => void;
}

const DOM_KEYS = [
  'document',
  'window',
  'navigator',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
] as const;

let activeHost: FakeElement | null = null;
let activeDoc: { activeElement: FakeElement | null } | null = null;
let activeDom: InstalledDom | null = null;

function installFakeDom(): InstalledDom {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_KEYS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  const host = new FakeElement('div');
  activeHost = host;
  const windowListeners: ListenerEntry[] = [];

  const doc = {
    activeElement: null as FakeElement | null,
    createElement(tag: string): FakeElement {
      return new FakeElement(tag);
    },
  };
  activeDoc = doc;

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
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true, writable: true });

  return {
    host,
    doc,
    windowListeners,
    restore() {
      activeHost = null;
      activeDoc = null;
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

function buildFreshChronicleSummary(): MetaChronicleSummary {
  return summarizeMetaChronicle(createDefaultMetaProgress(CONTENT_PACK), CONTENT_PACK);
}

function buildFunnelReportWithFirstNSteps(count: number, startMs = 1_700_000_000_000): OnboardingFunnelReport {
  let funnel = createEmptyOnboardingFunnel();
  const limit = Math.max(0, Math.min(ONBOARDING_FUNNEL_STEPS.length, count));
  for (let i = 0; i < limit; i += 1) {
    funnel = recordFunnelMilestone(funnel, ONBOARDING_FUNNEL_STEPS[i]!, {
      nowMs: startMs + i * 5000,
      runNumber: 1,
      floor: 1,
      stepsTaken: i,
    });
  }
  return summarizeOnboardingFunnel(funnel);
}

// =============================================================================
// M4-2B: Night Chronicle 14-Step Onboarding Progress Strip
// =============================================================================

describe('M4-2B: Night Chronicle 14-Step Onboarding Progress Bar', () => {
  it('stays hidden by default when onboardingFunnel is omitted or null, and sits between overview and difficulty mastery', () => {
    activeDom = installFakeDom();
    const modal = mountChronicleModal(activeDom.host as unknown as HTMLElement, {});
    try {
      const dialog = activeDom.host.findByClass('nc-chronicle-card')!;
      const overview = activeDom.host.findByClass('nc-chronicle-overview')!;
      const onboarding = activeDom.host.findByClass('nc-chronicle-onboarding');
      const diffGrid = activeDom.host.findByClass('nc-chronicle-diff-grid')!;
      const diffSection = diffGrid.parentNode!;

      expect(onboarding, 'Expected .nc-chronicle-onboarding section inside chronicle dialog').not.toBeNull();
      expect(onboarding!.tagName).toBe('SECTION');
      expect(onboarding!.getAttribute('aria-label')).toBe('初夜上手进度');
      expect(onboarding!.hidden).toBe(true);

      // Clean placement right between Overview Strip and Difficulty Mastery
      expect(dialog.children.indexOf(onboarding!)).toBeGreaterThan(dialog.children.indexOf(overview));
      expect(dialog.children.indexOf(onboarding!)).toBeLessThan(dialog.children.indexOf(diffSection));

      const summary = buildFreshChronicleSummary();

      // Open without onboardingFunnel -> stays hidden
      modal.open(summary);
      expect(onboarding!.hidden).toBe(true);

      // Open with explicit null -> stays hidden
      modal.open(summary, { onboardingFunnel: null });
      expect(onboarding!.hidden).toBe(true);

      // Update with explicit null -> stays hidden
      modal.update(summary, { onboardingFunnel: null });
      expect(onboarding!.hidden).toBe(true);
    } finally {
      modal.destroy();
    }
  });

  it('renders partial progress (3/14 · 21%, ARIA progressbar attrs, 21% fill width, next step label) using strict integer floor percent', () => {
    activeDom = installFakeDom();
    const modal = mountChronicleModal(activeDom.host as unknown as HTMLElement, {});
    try {
      const summary = buildFreshChronicleSummary();
      const report3 = buildFunnelReportWithFirstNSteps(3);

      modal.open(summary, { onboardingFunnel: report3 });

      const onboarding = activeDom.host.findByClass('nc-chronicle-onboarding')!;
      const titleEl = activeDom.host.findByClass('nc-chronicle-onboarding-title')!;
      const countEl = activeDom.host.findByClass('nc-chronicle-onboarding-count')!;
      const trackEl = activeDom.host.findByClass('nc-chronicle-onboarding-track')!;
      const fillEl = activeDom.host.findByClass('nc-chronicle-onboarding-fill')!;
      const nextEl = activeDom.host.findByClass('nc-chronicle-onboarding-next')!;

      expect(onboarding.hidden).toBe(false);
      expect(onboarding.classList.contains('nc-chronicle-onboarding--complete')).toBe(false);
      expect(titleEl.textContent).toBe('初夜上手进度');
      expect(countEl.textContent).toBe('3/14 · 21%');

      expect(trackEl.getAttribute('role')).toBe('progressbar');
      expect(trackEl.getAttribute('aria-valuemin')).toBe('0');
      expect(trackEl.getAttribute('aria-valuemax')).toBe('14');
      expect(trackEl.getAttribute('aria-valuenow')).toBe('3');
      expect(fillEl.style.width).toBe('21%');
      expect(nextEl.textContent).toBe('下一步可体验：首次施放技能');
      assertCleanPlayerCopy(onboarding.textContent, 'partial 3/14 onboarding strip');

      // Advance to 4/14: floor(400 / 14) === 28% (never rounded 29%)
      const report4 = buildFunnelReportWithFirstNSteps(4);
      modal.update(summary, { onboardingFunnel: report4 });
      expect(countEl.textContent).toBe('4/14 · 28%');
      expect(trackEl.getAttribute('aria-valuenow')).toBe('4');
      expect(fillEl.style.width).toBe('28%');
      expect(nextEl.textContent).toBe('下一步可体验：首次施加虚弱');

      // Advance to 13/14: floor(1300 / 14) === 92% (never rounded 93% or 100%)
      const report13 = buildFunnelReportWithFirstNSteps(13);
      modal.update(summary, { onboardingFunnel: report13 });
      expect(countEl.textContent).toBe('13/14 · 92%');
      expect(trackEl.getAttribute('aria-valuenow')).toBe('13');
      expect(fillEl.style.width).toBe('92%');
      expect(nextEl.textContent).toBe('下一步可体验：次夜再度启程');
    } finally {
      modal.destroy();
    }
  });

  it('renders 100% completed state (14/14 · 100%, mastery text, no stale next-step label)', () => {
    activeDom = installFakeDom();
    const modal = mountChronicleModal(activeDom.host as unknown as HTMLElement, {});
    try {
      const summary = buildFreshChronicleSummary();
      const report3 = buildFunnelReportWithFirstNSteps(3);
      const report14 = buildFunnelReportWithFirstNSteps(14);

      modal.open(summary, { onboardingFunnel: report3 });
      modal.update(summary, { onboardingFunnel: report14 });

      const onboarding = activeDom.host.findByClass('nc-chronicle-onboarding')!;
      const countEl = activeDom.host.findByClass('nc-chronicle-onboarding-count')!;
      const trackEl = activeDom.host.findByClass('nc-chronicle-onboarding-track')!;
      const fillEl = activeDom.host.findByClass('nc-chronicle-onboarding-fill')!;
      const nextEl = activeDom.host.findByClass('nc-chronicle-onboarding-next')!;

      expect(onboarding.hidden).toBe(false);
      expect(onboarding.classList.contains('nc-chronicle-onboarding--complete')).toBe(true);
      expect(countEl.textContent).toBe('14/14 · 100%');
      expect(trackEl.getAttribute('aria-valuemin')).toBe('0');
      expect(trackEl.getAttribute('aria-valuemax')).toBe('14');
      expect(trackEl.getAttribute('aria-valuenow')).toBe('14');
      expect(fillEl.style.width).toBe('100%');
      expect(nextEl.textContent).toBe('初夜全部核心循环已掌握，可尝试更深层与多遗物共鸣！');
      expect(nextEl.textContent).not.toContain('首次施放技能');
      expect(nextEl.textContent).not.toContain('下一步可体验');
      assertCleanPlayerCopy(onboarding.textContent, 'completed 14/14 onboarding strip');
    } finally {
      modal.destroy();
    }
  });

  it('transitions cleanly from visible to hidden when updated with onboardingFunnel: null and leaves no stale state on close() / destroy()', () => {
    activeDom = installFakeDom();
    const opener = new FakeElement('button');
    activeDom.host.appendChild(opener);
    opener.focus();

    const modal = mountChronicleModal(activeDom.host as unknown as HTMLElement, {});
    const summary = buildFreshChronicleSummary();
    const report3 = buildFunnelReportWithFirstNSteps(3);
    const report14 = buildFunnelReportWithFirstNSteps(14);

    modal.open(summary, { onboardingFunnel: report3 });
    const onboarding = activeDom.host.findByClass('nc-chronicle-onboarding')!;
    const countEl = activeDom.host.findByClass('nc-chronicle-onboarding-count')!;
    const trackEl = activeDom.host.findByClass('nc-chronicle-onboarding-track')!;
    const fillEl = activeDom.host.findByClass('nc-chronicle-onboarding-fill')!;
    const nextEl = activeDom.host.findByClass('nc-chronicle-onboarding-next')!;

    expect(onboarding.hidden).toBe(false);
    expect(countEl.textContent).toBe('3/14 · 21%');

    // Updating without onboardingFunnel key preserves current strip state
    modal.update(summary, { isPreview: false });
    expect(onboarding.hidden).toBe(false);
    expect(countEl.textContent).toBe('3/14 · 21%');

    // Visible -> Hidden transition via update({ onboardingFunnel: null })
    modal.update(summary, { onboardingFunnel: null });
    expect(onboarding.hidden).toBe(true);
    expect(fillEl.style.width).toBe('0%');
    expect(trackEl.getAttribute('aria-valuenow')).toBe('0');
    expect(nextEl.textContent).toBe('');

    // Re-show completed state, then close() -> no stale visible state or leaked funnel on reopen without option
    modal.update(summary, { onboardingFunnel: report14 });
    expect(onboarding.hidden).toBe(false);
    expect(onboarding.classList.contains('nc-chronicle-onboarding--complete')).toBe(true);

    modal.close();
    expect(modal.isOpen()).toBe(false);
    expect(onboarding.hidden).toBe(true);
    expect(onboarding.classList.contains('nc-chronicle-onboarding--complete')).toBe(false);
    expect(activeDom.doc.activeElement).toBe(opener);

    // Reopen WITHOUT onboardingFunnel -> must stay hidden (no leaked previous funnel)
    modal.open(summary);
    expect(onboarding.hidden).toBe(true);

    // Reopen WITH onboardingFunnel, then destroy() -> zero leaked window listeners & detached root
    modal.open(summary, { onboardingFunnel: report3 });
    expect(onboarding.hidden).toBe(false);
    expect(activeDom.windowListeners.length).toBeGreaterThan(0);

    modal.destroy();
    expect(modal.isOpen()).toBe(false);
    expect(activeDom.windowListeners).toHaveLength(0);
    expect(activeDom.host.findByClass('nc-chronicle-backdrop')).toBeNull();
    expect(onboarding.hidden).toBe(true);
  });

  it('signature cache performs 0 redundant DOM writes when unchanged onboardingFunnel is re-passed to update()', () => {
    activeDom = installFakeDom();
    const modal = mountChronicleModal(activeDom.host as unknown as HTMLElement, {});
    try {
      const stringifySpy = vi.spyOn(JSON, 'stringify');
      const summary = buildFreshChronicleSummary();
      const report3a = buildFunnelReportWithFirstNSteps(3, 1_700_000_000_000);
      const report3b = buildFunnelReportWithFirstNSteps(3, 1_700_999_000_000); // different timestamps, identical normalized progress

      modal.open(summary, { onboardingFunnel: report3a });
      const dialog = activeDom.host.findByClass('nc-chronicle-card')!;
      const onboarding = activeDom.host.findByClass('nc-chronicle-onboarding')!;
      const countEl = activeDom.host.findByClass('nc-chronicle-onboarding-count')!;

      dialog.resetWriteStatsDeep();

      // Re-pass cloned summary & cloned/timestamp-shifted onboardingFunnel -> MUST do 0 DOM writes
      modal.update(
        { ...summary, difficulties: [...summary.difficulties], recentRuns: [...summary.recentRuns] },
        { onboardingFunnel: { ...report3b, steps: [...report3b.steps] } },
      );

      expect(onboarding.totalWritesDeep()).toBe(0);
      expect(dialog.totalWritesDeep()).toBe(0);
      expect(stringifySpy).not.toHaveBeenCalled();

      // Changing onboarding progress DOES write to DOM
      const report4 = buildFunnelReportWithFirstNSteps(4);
      modal.update(summary, { onboardingFunnel: report4 });
      expect(onboarding.totalWritesDeep()).toBeGreaterThan(0);
      expect(countEl.textContent).toBe('4/14 · 28%');
      expect(stringifySpy).not.toHaveBeenCalled();
    } finally {
      modal.destroy();
    }
  });

  it('handles boundary & malformed inputs (NaN, negative, reached > total, total <= 0, total > 64, blank/control-char/overlong labels, preview mode) defensively', () => {
    activeDom = installFakeDom();
    const modal = mountChronicleModal(activeDom.host as unknown as HTMLElement, {
      onExportBackup: () => ({ ok: true, code: 'NC1-0123456789abcdef-AAAA' }),
      onImportBackup: (_code, mode) => ({ ok: true, mode }),
    });
    try {
      const summary = buildFreshChronicleSummary();
      const baseReport = buildFunnelReportWithFirstNSteps(3);

      modal.open(summary, { onboardingFunnel: baseReport });
      const onboarding = activeDom.host.findByClass('nc-chronicle-onboarding')!;
      const countEl = activeDom.host.findByClass('nc-chronicle-onboarding-count')!;
      const trackEl = activeDom.host.findByClass('nc-chronicle-onboarding-track')!;
      const fillEl = activeDom.host.findByClass('nc-chronicle-onboarding-fill')!;
      const nextEl = activeDom.host.findByClass('nc-chronicle-onboarding-next')!;

      // 1. Invalid totalSteps (0, -3, NaN, Infinity, 0.9) -> hidden
      for (const badTotal of [0, -3, Number.NaN, Number.POSITIVE_INFINITY, 0.9]) {
        modal.update(summary, {
          onboardingFunnel: { ...baseReport, totalSteps: badTotal },
        });
        expect(onboarding.hidden, `Expected hidden for totalSteps=${String(badTotal)}`).toBe(true);
      }

      // 2. completedCount: NaN -> clamped to 0
      modal.update(summary, {
        onboardingFunnel: { ...baseReport, completedCount: Number.NaN },
      });
      expect(onboarding.hidden).toBe(false);
      expect(countEl.textContent).toBe('0/14 · 0%');
      expect(trackEl.getAttribute('aria-valuenow')).toBe('0');
      expect(fillEl.style.width).toBe('0%');

      // 3. completedCount: negative -> clamped to 0
      modal.update(summary, {
        onboardingFunnel: { ...baseReport, completedCount: -8 },
      });
      expect(onboarding.hidden).toBe(false);
      expect(countEl.textContent).toBe('0/14 · 0%');
      expect(trackEl.getAttribute('aria-valuenow')).toBe('0');
      expect(fillEl.style.width).toBe('0%');

      // 4. completedCount > totalSteps -> clamped to safeTotal (100% completed)
      modal.update(summary, {
        onboardingFunnel: { ...baseReport, completedCount: 99, totalSteps: 14 },
      });
      expect(onboarding.hidden).toBe(false);
      expect(countEl.textContent).toBe('14/14 · 100%');
      expect(trackEl.getAttribute('aria-valuenow')).toBe('14');
      expect(trackEl.getAttribute('aria-valuemax')).toBe('14');
      expect(fillEl.style.width).toBe('100%');
      expect(nextEl.textContent).toBe('初夜全部核心循环已掌握，可尝试更深层与多遗物共鸣！');

      // 5. totalSteps > 64 -> clamped to 64
      modal.update(summary, {
        onboardingFunnel: { ...baseReport, completedCount: 32, totalSteps: 120 },
      });
      expect(countEl.textContent).toBe('32/64 · 50%');
      expect(trackEl.getAttribute('aria-valuemax')).toBe('64');
      expect(trackEl.getAttribute('aria-valuenow')).toBe('32');
      expect(fillEl.style.width).toBe('50%');

      // 6. Blank / control-char next step label -> fallback cue
      const blankLabelSteps = baseReport.steps.map((s) =>
        s.stepId === baseReport.firstMissingStep
          ? { ...s, label: '  \u0000\u0007\r\n\t\u007f  ' }
          : s,
      );
      modal.update(summary, {
        onboardingFunnel: { ...baseReport, steps: blankLabelSteps },
      });
      expect(nextEl.textContent).toBe('继续探索夜墟以解锁剩余上手节点');

      // 7. Control chars stripped + label clamped <= 32 chars
      const noisyLongLabel = `\u001b\u0000${'夜'.repeat(40)}\r\n`;
      const longLabelSteps = baseReport.steps.map((s) =>
        s.stepId === baseReport.firstMissingStep ? { ...s, label: noisyLongLabel } : s,
      );
      modal.update(summary, {
        onboardingFunnel: { ...baseReport, steps: longLabelSteps },
      });
      expect(nextEl.textContent).toBe(`下一步可体验：${'夜'.repeat(32)}`);
      expect(nextEl.textContent.replace('下一步可体验：', '').length).toBeLessThanOrEqual(32);

      // 8. Missing/empty steps array -> fallback cue
      modal.update(summary, {
        onboardingFunnel: { ...baseReport, steps: [] },
      });
      expect(nextEl.textContent).toBe('继续探索夜墟以解锁剩余上手节点');

      // 9. Preview mode: renders onboarding progress safely while keeping backup controls locked
      modal.update(summary, { isPreview: true, onboardingFunnel: baseReport });
      expect(onboarding.hidden).toBe(false);
      expect(countEl.textContent).toBe('3/14 · 21%');
      expect(activeDom.host.findByClass('nc-chronicle-export-btn')!.disabled).toBe(true);
      expect(activeDom.host.findByClass('nc-chronicle-backup-input')!.disabled).toBe(true);
      expect(activeDom.host.findByClass('nc-chronicle-preview-notice')!.hidden).toBe(false);

      // Preview mode without onboardingFunnel -> hidden
      modal.open(summary, { isPreview: true });
      expect(onboarding.hidden).toBe(true);
    } finally {
      modal.destroy();
    }
  });

  it('[9da28ff5 P2-3a] truncates surrogate-pair step labels at index 32 without leaving a lone high surrogate', () => {
    activeDom = installFakeDom();
    const modal = mountChronicleModal(activeDom.host as unknown as HTMLElement, {});
    try {
      const summary = buildFreshChronicleSummary();
      const baseReport = buildFunnelReportWithFirstNSteps(3);

      // 31 BMP chars + 1 surrogate pair (UTF-16 length 33) -> slice(0, 32) cuts inside pair, must strip lone high surrogate
      const splitSurrogateLabel = `${'夜'.repeat(31)}\u{1F525}`;
      expect(splitSurrogateLabel.length).toBe(33);
      const splitSteps = baseReport.steps.map((s) =>
        s.stepId === baseReport.firstMissingStep ? { ...s, label: splitSurrogateLabel } : s,
      );
      modal.open(summary, {
        onboardingFunnel: { ...baseReport, steps: splitSteps },
      });

      const nextEl = activeDom.host.findByClass('nc-chronicle-onboarding-next')!;
      expect(nextEl.textContent).toBe(`下一步可体验：${'夜'.repeat(31)}`);
      const renderedLabel = nextEl.textContent.replace('下一步可体验：', '');
      expect(renderedLabel.length).toBe(31);
      expect(renderedLabel).not.toMatch(/[\uD800-\uDFFF]/);

      // Exact boundary: 30 BMP chars + 1 surrogate pair (UTF-16 length 32) stays intact
      const exactFitLabel = `${'夜'.repeat(30)}\u{1F525}`;
      expect(exactFitLabel.length).toBe(32);
      const exactSteps = baseReport.steps.map((s) =>
        s.stepId === baseReport.firstMissingStep ? { ...s, label: exactFitLabel } : s,
      );
      modal.update(summary, {
        onboardingFunnel: { ...baseReport, steps: exactSteps },
      });
      expect(nextEl.textContent).toBe(`下一步可体验：${'夜'.repeat(30)}\u{1F525}`);
    } finally {
      modal.destroy();
    }
  });

  it('[9da28ff5 P2-1 / P2-3b] resolves next step via second-pass fallback (null/unmatched/already-reached firstMissingStep & sparse steps) and bounds scan to MAX_ONBOARDING_STEPS (64)', () => {
    activeDom = installFakeDom();
    const modal = mountChronicleModal(activeDom.host as unknown as HTMLElement, {});
    try {
      const summary = buildFreshChronicleSummary();
      const baseReport = buildFunnelReportWithFirstNSteps(3);
      const reachedStep = baseReport.steps[0]!;
      const unreachedStep = baseReport.steps[3]!;
      const laterUnreachedStep = baseReport.steps[4]!;

      modal.open(summary, { onboardingFunnel: baseReport });
      const nextEl = activeDom.host.findByClass('nc-chronicle-onboarding-next')!;

      // 1. firstMissingStep === null + sparse steps [null, undefined, reached, unreached] -> second-pass fallback
      modal.update(summary, {
        onboardingFunnel: {
          ...baseReport,
          firstMissingStep: null,
          steps: [
            null as unknown as OnboardingFunnelReport['steps'][number],
            undefined as unknown as OnboardingFunnelReport['steps'][number],
            reachedStep,
            unreachedStep,
          ],
        },
      });
      expect(nextEl.textContent).toBe(`下一步可体验：${unreachedStep.label}`);

      // 2. Unmatched firstMissingStep + sparse steps [null, laterUnreachedStep] -> second-pass fallback
      modal.update(summary, {
        onboardingFunnel: {
          ...baseReport,
          firstMissingStep: 'nonexistent_step_id' as OnboardingFunnelReport['firstMissingStep'],
          steps: [
            null as unknown as OnboardingFunnelReport['steps'][number],
            laterUnreachedStep,
          ],
        },
      });
      expect(nextEl.textContent).toBe(`下一步可体验：${laterUnreachedStep.label}`);

      // 3. firstMissingStep points to an already-reached step -> skips it and falls back to first unreached step
      modal.update(summary, {
        onboardingFunnel: {
          ...baseReport,
          firstMissingStep: reachedStep.stepId,
          steps: [
            reachedStep,
            null as unknown as OnboardingFunnelReport['steps'][number],
            unreachedStep,
          ],
        },
      });
      expect(nextEl.textContent).toBe(`下一步可体验：${unreachedStep.label}`);

      // 4. Positive boundary: unreached step at index 63 (64th item, inside MAX_ONBOARDING_STEPS) IS resolved
      const stepsWithinLimit: Array<OnboardingFunnelReport['steps'][number] | null> = new Array(64).fill(
        reachedStep,
      );
      stepsWithinLimit[63] = { ...unreachedStep, label: '边界节点六四', reached: false };
      modal.update(summary, {
        onboardingFunnel: {
          ...baseReport,
          firstMissingStep: unreachedStep.stepId,
          steps: stepsWithinLimit as OnboardingFunnelReport['steps'],
        },
      });
      expect(nextEl.textContent).toBe('下一步可体验：边界节点六四');

      // 5. Oversized steps array (length 10,000) with unreached step at index 64 -> scan MUST stop at index 63 (scanLimit = 64)
      const backingOversized: Array<OnboardingFunnelReport['steps'][number] | null> = new Array(
        10_000,
      ).fill(reachedStep);
      backingOversized[64] = { ...unreachedStep, label: '越界节点', reached: false };
      let maxIndexAccessed = -1;
      const trackedOversizedSteps = new Proxy(backingOversized, {
        get(target, prop, receiver) {
          if (typeof prop === 'string' && /^(?:0|[1-9]\d*)$/.test(prop)) {
            const idx = Number(prop);
            if (idx > maxIndexAccessed) {
              maxIndexAccessed = idx;
            }
          }
          return Reflect.get(target, prop, receiver);
        },
      }) as unknown as OnboardingFunnelReport['steps'];

      // 5a. First-pass lookup with firstMissingStep matching index 64 must NOT read past index 63
      modal.update(summary, {
        onboardingFunnel: {
          ...baseReport,
          firstMissingStep: unreachedStep.stepId,
          steps: trackedOversizedSteps,
        },
      });
      expect(nextEl.textContent).toBe('继续探索夜墟以解锁剩余上手节点');
      expect(maxIndexAccessed).toBe(63);

      // 5b. Second-pass lookup with firstMissingStep: null must also NOT read past index 63
      maxIndexAccessed = -1;
      modal.update(summary, {
        onboardingFunnel: {
          ...baseReport,
          completedCount: 2,
          firstMissingStep: null,
          steps: trackedOversizedSteps,
        },
      });
      expect(nextEl.textContent).toBe('继续探索夜墟以解锁剩余上手节点');
      expect(maxIndexAccessed).toBe(63);
    } finally {
      modal.destroy();
    }
  });

  it('[9da28ff5 P2-2 / P2-3c] restores visibility on close() -> open(sameSummary, sameReport) and performs 0 onboardingSection DOM writes on summary-only update() while hidden', () => {
    activeDom = installFakeDom();
    const modal = mountChronicleModal(activeDom.host as unknown as HTMLElement, {});
    try {
      const summary1 = buildFreshChronicleSummary();
      const summary2: MetaChronicleSummary = {
        ...summary1,
        totalRuns: summary1.totalRuns + 1,
        bestFloor: summary1.bestFloor + 1,
      };
      const summary3: MetaChronicleSummary = {
        ...summary2,
        totalRuns: summary2.totalRuns + 1,
        bestFloor: summary2.bestFloor + 1,
      };
      const report3 = buildFunnelReportWithFirstNSteps(3);

      const dialog = activeDom.host.findByClass('nc-chronicle-card')!;
      const onboarding = activeDom.host.findByClass('nc-chronicle-onboarding')!;
      const countEl = activeDom.host.findByClass('nc-chronicle-onboarding-count')!;
      const trackEl = activeDom.host.findByClass('nc-chronicle-onboarding-track')!;
      const fillEl = activeDom.host.findByClass('nc-chronicle-onboarding-fill')!;
      const nextEl = activeDom.host.findByClass('nc-chronicle-onboarding-next')!;

      // 1. close() -> open(sameSummary, { onboardingFunnel: sameReport }) restores visibility cleanly
      modal.open(summary1, { onboardingFunnel: report3 });
      expect(onboarding.hidden).toBe(false);
      expect(countEl.textContent).toBe('3/14 · 21%');

      modal.close();
      expect(modal.isOpen()).toBe(false);
      expect(onboarding.hidden).toBe(true);

      modal.open(summary1, { onboardingFunnel: report3 });
      expect(modal.isOpen()).toBe(true);
      expect(onboarding.hidden).toBe(false);
      expect(countEl.textContent).toBe('3/14 · 21%');
      expect(trackEl.getAttribute('aria-valuenow')).toBe('3');
      expect(fillEl.style.width).toBe('21%');
      expect(nextEl.textContent).toBe('下一步可体验：首次施放技能');

      // 2. Visible -> hidden via update({ onboardingFunnel: null }), then summary-only update(summary2) performs 0 DOM writes on onboardingSection
      modal.update(summary1, { onboardingFunnel: null });
      expect(onboarding.hidden).toBe(true);

      dialog.resetWriteStatsDeep();
      modal.update(summary2);
      expect(dialog.totalWritesDeep()).toBeGreaterThan(0);
      expect(onboarding.totalWritesDeep()).toBe(0);
      expect(onboarding.hidden).toBe(true);

      // 3. Reopen without onboardingFunnel (already reset after close), then summary-only update(summary3) also performs 0 DOM writes on onboardingSection
      modal.close();
      dialog.resetWriteStatsDeep();
      modal.open(summary2);
      expect(onboarding.hidden).toBe(true);
      expect(onboarding.totalWritesDeep()).toBe(0);

      dialog.resetWriteStatsDeep();
      modal.update(summary3);
      expect(dialog.totalWritesDeep()).toBeGreaterThan(0);
      expect(onboarding.totalWritesDeep()).toBe(0);
      expect(onboarding.hidden).toBe(true);
    } finally {
      modal.destroy();
    }
  });

  it('satisfies auditStylesCssRedlines, required .nc-chronicle-onboarding-* CSS rules, zero runtime funnel imports, zero innerHTML, and zero forbidden terms/slang', () => {
    const css = readWorkspaceFile('src/ui/styles.css');
    const strippedCss = stripCssCommentsAndStrings(css);

    const braceCheck = checkStrippedCssBraceBalance(strippedCss);
    expect(braceCheck.balanced, braceCheck.reason ?? 'Unbalanced CSS braces').toBe(true);

    const audit = auditStylesCssRedlines(css, strippedCss);
    expect(audit.violations).toEqual([]);

    const requiredSelectors = [
      '.nc-chronicle-onboarding',
      '.nc-chronicle-onboarding-head',
      '.nc-chronicle-onboarding-title',
      '.nc-chronicle-onboarding-count',
      '.nc-chronicle-onboarding-track',
      '.nc-chronicle-onboarding-fill',
      '.nc-chronicle-onboarding-next',
    ] as const;

    // Extract all @media (max-width: 1120px), (max-height: 680px) blocks and top-level CSS outside @media
    const extractMediaBlocks = (source: string, headerRe: RegExp): string[] => {
      const blocks: string[] = [];
      const flags = headerRe.flags.includes('g') ? headerRe.flags : `${headerRe.flags}g`;
      const re = new RegExp(headerRe.source, flags);
      let match: RegExpExecArray | null;
      while ((match = re.exec(source)) !== null) {
        const openIdx = source.indexOf('{', match.index);
        if (openIdx < 0) break;
        let depth = 0;
        let endIdx = -1;
        for (let i = openIdx; i < source.length; i += 1) {
          if (source[i] === '{') depth += 1;
          else if (source[i] === '}') {
            depth -= 1;
            if (depth === 0) {
              endIdx = i;
              break;
            }
          }
        }
        if (endIdx > openIdx) {
          blocks.push(source.slice(openIdx + 1, endIdx));
          re.lastIndex = endIdx + 1;
        }
      }
      return blocks;
    };

    const stripAllMediaBlocks = (source: string): string => {
      let out = '';
      let i = 0;
      while (i < source.length) {
        const mediaIdx = source.indexOf('@media', i);
        if (mediaIdx < 0) {
          out += source.slice(i);
          break;
        }
        out += source.slice(i, mediaIdx);
        const openIdx = source.indexOf('{', mediaIdx);
        if (openIdx < 0) break;
        let depth = 0;
        let endIdx = openIdx;
        for (let j = openIdx; j < source.length; j += 1) {
          if (source[j] === '{') depth += 1;
          else if (source[j] === '}') {
            depth -= 1;
            if (depth === 0) {
              endIdx = j;
              break;
            }
          }
        }
        i = endIdx + 1;
      }
      return out;
    };

    const topLevelCss = stripAllMediaBlocks(strippedCss);

    for (const sel of requiredSelectors) {
      const escaped = sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const topLevelMatches =
        topLevelCss.match(new RegExp(`(?:^|\\})\\s*${escaped}\\s*\\{`, 'g')) ?? [];
      expect(
        topLevelMatches.length,
        `Expected exactly 1 top-level standalone rule block for ${sel} (found ${topLevelMatches.length})`,
      ).toBe(1);
    }

    const containerMatch = /(?:^|\})\s*\.nc-chronicle-onboarding\s*\{([^}]*)\}/.exec(topLevelCss);
    expect(containerMatch).not.toBeNull();
    expect(containerMatch![1]).toMatch(/padding:\s*7px\s+11px/);
    expect(containerMatch![1]).toMatch(/gap:\s*4px/);

    // [9bb137f8 P2-4] Compact 640p rules inside trailing @media (max-width: 1120px), (max-height: 680px)
    const compactBlocks = extractMediaBlocks(
      strippedCss,
      /@media\s*\(\s*max-width:\s*1120px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)/,
    );
    expect(compactBlocks.length).toBeGreaterThan(0);
    const trailingCompactBlock = compactBlocks[compactBlocks.length - 1]!;
    expect(trailingCompactBlock).toContain('.nc-chronicle-card');
    const compactOnboardingMatch =
      /(?:^|\})\s*\.nc-chronicle-onboarding\s*\{([^}]*)\}/.exec(trailingCompactBlock);
    expect(
      compactOnboardingMatch,
      'Expected .nc-chronicle-onboarding compact rule inside @media (max-width: 1120px), (max-height: 680px)',
    ).not.toBeNull();
    expect(compactOnboardingMatch![1]).toMatch(/padding:\s*5px\s+9px/);
    expect(compactOnboardingMatch![1]).toMatch(/gap:\s*3px/);
    const compactTrackMatch =
      /(?:^|\})\s*\.nc-chronicle-onboarding-track\s*\{([^}]*)\}/.exec(trailingCompactBlock);
    expect(
      compactTrackMatch,
      'Expected .nc-chronicle-onboarding-track compact rule inside @media (max-width: 1120px), (max-height: 680px)',
    ).not.toBeNull();
    expect(compactTrackMatch![1]).toMatch(/height:\s*6px/);
    expect(trailingCompactBlock.indexOf('.nc-codex-search-input')).toBeLessThan(
      trailingCompactBlock.indexOf('.nc-chronicle-onboarding'),
    );

    // No width/height/margin/padding transition violations
    expect(
      strippedCss.match(/transition:[^;]*\b(?:width|height|top|left|right|bottom|margin|padding)\b/gi),
    ).toBeNull();

    // chronicleModal.ts source guardrails: type-only import from onboardingFunnel, zero innerHTML, zero forbidden terms/slang
    const modalSrc = readWorkspaceFile('src/ui/chronicleModal.ts');
    expect(modalSrc).toMatch(/import\s+type\s+\{[^}]*OnboardingFunnelReport[^}]*\}\s+from\s+['"]\.\.\/save\/onboardingFunnel['"]/);
    expect(modalSrc).not.toMatch(/import\s+(?!type\b)[^;]*from\s+['"]\.\.\/save\/onboardingFunnel['"]/);
    expect(modalSrc).not.toContain('innerHTML');
    expect(modalSrc).not.toContain('JSON.stringify');
    expect(modalSrc).not.toContain('Math.' + 'random');
    expect(modalSrc).not.toContain('.title.length');
    expect(modalSrc).not.toContain('三选一');
    expect(modalSrc).not.toContain('地牢');
    expect(modalSrc).not.toContain('NCBK1');
    expect(modalSrc).not.toMatch(ENG_STAT_RE);
    const directSetAttrMatches = modalSrc.match(/\.setAttribute\(/g) ?? [];
    expect(directSetAttrMatches).toHaveLength(1);

    assertCleanSourceCode(modalSrc, 'src/ui/chronicleModal.ts');
    assertCleanSourceCode(strippedCss, 'src/ui/styles.css');
  });
});

// =============================================================================
// W1: [H] Night Chronicle Actionable Next-Step Keybinding Hint
// =============================================================================

const EXPECTED_ACTION_TIPS: Readonly<Record<OnboardingFunnelStepId, string>> = {
  run1_started: '操作：据点按 [Enter] 提灯踏入第 1 层',
  first_move: '操作：按 [W/A/S/D] 或点击格面探索夜墟',
  first_battle_entered: '操作：靠近巡逻异兽触发首场战斗',
  first_skill_cast: '操作：战中按 [J/K/L] 施放主动技',
  first_weakness_applied: '操作：战中切苔蚀兽按 [L] 叠虚弱（每层 +8% 结契率）',
  first_party_switch: '操作：战中按 [1/2/3] 切阵换人抢克制或止损',
  first_pact_attempted: '操作：叠虚弱后按 [P] 与敌兽结契入谱',
  first_pact_succeeded: '操作：叠 2 层以上虚弱再按 [P] 稳妥结契',
  first_relic_claimed: '操作：探明发光祭坛或神龛择一留用遗物',
  first_floor_descended: '操作：踏上发光石阶按 [E] 下探（升级并回血）',
  first_boss_encountered: '操作：深入第 3 层迎战层中镇守',
  first_run_ended: '操作：完成首夜潜行并查看结算复盘',
  first_basecamp_visited: '操作：结算后返回归灯据点查收收获与解锁',
  second_night_started: '操作：据点整备阵容与遗物，按 [Enter] 再探夜墟',
};

describe('W1: Night Chronicle Actionable Next-Step Keybinding Hint (.nc-chronicle-onboarding-tip)', () => {
  it('renders exact hotkey tip for all 14 OnboardingFunnelStepIds as a sibling right after .nc-chronicle-onboarding-next without altering nextEl text or violating copy redlines', () => {
    activeDom = installFakeDom();
    const modal = mountChronicleModal(activeDom.host as unknown as HTMLElement, {});
    try {
      const summary = buildFreshChronicleSummary();
      const onboarding = activeDom.host.findByClass('nc-chronicle-onboarding')!;
      const nextEl = activeDom.host.findByClass('nc-chronicle-onboarding-next')!;
      const tipEl = activeDom.host.findByClass('nc-chronicle-onboarding-tip');

      expect(tipEl, 'Expected .nc-chronicle-onboarding-tip inside .nc-chronicle-onboarding').not.toBeNull();
      expect(tipEl!.parentNode).toBe(onboarding);
      expect(onboarding.children.indexOf(tipEl!)).toBe(onboarding.children.indexOf(nextEl) + 1);
      expect(tipEl!.hidden).toBe(true);
      expect(tipEl!.textContent).toBe('');

      modal.open(summary, { onboardingFunnel: buildFunnelReportWithFirstNSteps(0) });

      for (let i = 0; i < ONBOARDING_FUNNEL_STEPS.length; i += 1) {
        const stepId = ONBOARDING_FUNNEL_STEPS[i]!;
        const report = buildFunnelReportWithFirstNSteps(i);
        modal.update(summary, { onboardingFunnel: report });

        const expectedLabel = ONBOARDING_FUNNEL_STEP_LABELS[stepId];
        const expectedTip = EXPECTED_ACTION_TIPS[stepId];

        expect(nextEl.textContent, `step ${stepId} nextEl text`).toBe(`下一步可体验：${expectedLabel}`);
        expect(tipEl!.hidden, `step ${stepId} tip visibility`).toBe(false);
        expect(tipEl!.textContent, `step ${stepId} tip text`).toBe(expectedTip);
        expect(tipEl!.textContent.length, `step ${stepId} tip length <= 34`).toBeLessThanOrEqual(34);
        assertCleanPlayerCopy(tipEl!.textContent, `action tip (${stepId})`);
        expect(tipEl!.textContent, `step ${stepId} English stat`).not.toMatch(ENG_STAT_RE);
        expect(tipEl!.textContent, `step ${stepId} false Option B HP`).not.toMatch(FALSE_OPTION_B_HP_RE);
      }

      // Second-pass fallback when firstMissingStep is null resolves tip from first unreached stepId within scanLimit=64
      const baseReport = buildFunnelReportWithFirstNSteps(3);
      modal.update(summary, {
        onboardingFunnel: {
          ...baseReport,
          firstMissingStep: null,
          steps: [
            null as unknown as OnboardingFunnelReport['steps'][number],
            undefined as unknown as OnboardingFunnelReport['steps'][number],
            baseReport.steps[0]!,
            baseReport.steps[4]!,
          ],
        },
      });
      expect(nextEl.textContent).toBe(`下一步可体验：${baseReport.steps[4]!.label}`);
      expect(tipEl!.hidden).toBe(false);
      expect(tipEl!.textContent).toBe(EXPECTED_ACTION_TIPS.first_weakness_applied);

      // [26321da7 W1 P1-1] Data-driven check: referenced hotkey for corrode_moss in first_weakness_applied
      // must map to an actual active skill on corrode_moss that applies weakness in CONTENT_PACK.
      const mossSpecies = CONTENT_PACK.species.find((s) => s.id === 'corrode_moss');
      expect(mossSpecies, 'corrode_moss must exist in CONTENT_PACK').toBeDefined();
      const skillById = new Map(CONTENT_PACK.skills.map((sk) => [sk.id, sk]));
      const activeSkillKeys = ['J', 'K', 'L'] as const;
      const mossActiveSkills = mossSpecies!.skillIds
        .map((id) => skillById.get(id))
        .filter((sk): sk is NonNullable<typeof sk> => sk !== undefined && sk.trigger === 'active');
      const keyMatch = /\[([JKL])\]/.exec(tipEl!.textContent);
      expect(keyMatch, 'first_weakness_applied tip must reference a concrete [J/K/L] hotkey').not.toBeNull();
      const keyIdx = activeSkillKeys.indexOf(keyMatch![1] as (typeof activeSkillKeys)[number]);
      expect(keyIdx).toBeGreaterThanOrEqual(0);
      const boundSkill = mossActiveSkills[keyIdx];
      expect(boundSkill, `corrode_moss active slot ${keyMatch![1]} must exist`).toBeDefined();
      expect(
        (boundSkill!.effects ?? []).some(
          (eff) => eff.kind === 'apply_status' && eff.statusId === 'weakness',
        ),
        `corrode_moss [${keyMatch![1]}] (${boundSkill!.id}) must apply weakness`,
      ).toBe(true);
    } finally {
      modal.destroy();
    }
  });

  it('hides .nc-chronicle-onboarding-tip cleanly at 14/14 complete and when clamped completedCount >= totalSteps', () => {
    activeDom = installFakeDom();
    const modal = mountChronicleModal(activeDom.host as unknown as HTMLElement, {});
    try {
      const summary = buildFreshChronicleSummary();
      const report3 = buildFunnelReportWithFirstNSteps(3);
      const report14 = buildFunnelReportWithFirstNSteps(14);

      modal.open(summary, { onboardingFunnel: report3 });
      const nextEl = activeDom.host.findByClass('nc-chronicle-onboarding-next')!;
      const tipEl = activeDom.host.findByClass('nc-chronicle-onboarding-tip')!;
      expect(tipEl).not.toBeNull();
      expect(tipEl.hidden).toBe(false);
      expect(tipEl.textContent).toBe(EXPECTED_ACTION_TIPS.first_skill_cast);

      // 14/14 complete -> hides tip and clears text
      modal.update(summary, { onboardingFunnel: report14 });
      expect(nextEl.textContent).toBe('初夜全部核心循环已掌握，可尝试更深层与多遗物共鸣！');
      expect(tipEl.hidden).toBe(true);
      expect(tipEl.textContent).toBe('');

      // Clamped completedCount > totalSteps with stale firstMissingStep -> stays hidden
      modal.update(summary, {
        onboardingFunnel: { ...report3, completedCount: 99, totalSteps: 14 },
      });
      expect(tipEl.hidden).toBe(true);
      expect(tipEl.textContent).toBe('');
    } finally {
      modal.destroy();
    }
  });

  it('hides .nc-chronicle-onboarding-tip for malformed/prototype/unknown firstMissingStep or stepId without throwing or leaking Object.prototype', () => {
    activeDom = installFakeDom();
    const modal = mountChronicleModal(activeDom.host as unknown as HTMLElement, {});
    try {
      const summary = buildFreshChronicleSummary();
      const baseReport = buildFunnelReportWithFirstNSteps(3);

      modal.open(summary, { onboardingFunnel: baseReport });
      const tipEl = activeDom.host.findByClass('nc-chronicle-onboarding-tip')!;
      expect(tipEl).not.toBeNull();
      expect(tipEl.hidden).toBe(false);

      const badStepIds: readonly unknown[] = [
        '__proto__',
        'constructor',
        'toString',
        'valueOf',
        'hasOwnProperty',
        'unknown_step',
        123,
        '',
        null,
      ];

      for (const badStepId of badStepIds) {
        expect(() => {
          modal.update(summary, {
            onboardingFunnel: {
              ...baseReport,
              firstMissingStep: badStepId as OnboardingFunnelReport['firstMissingStep'],
              steps: [],
            },
          });
        }).not.toThrow();
        expect(tipEl.hidden, `hidden for empty steps + bad firstMissingStep=${String(badStepId)}`).toBe(true);
        expect(tipEl.textContent, `empty text for bad firstMissingStep=${String(badStepId)}`).toBe('');
        expect(tipEl.textContent).not.toContain('function');
        expect(tipEl.textContent).not.toContain('native code');
      }

      // Malformed / prototype stepId inside an unreached step object also hides tip cleanly
      for (const badStepId of ['__proto__', 'constructor', 'toString', 'unknown_step'] as const) {
        expect(() => {
          modal.update(summary, {
            onboardingFunnel: {
              ...baseReport,
              firstMissingStep: badStepId as unknown as OnboardingFunnelReport['firstMissingStep'],
              steps: [
                {
                  ...baseReport.steps[3]!,
                  stepId: badStepId as unknown as OnboardingFunnelStepId,
                  label: '异常节点',
                  reached: false,
                },
              ],
            },
          });
        }).not.toThrow();
        expect(tipEl.hidden, `hidden for unreached step with bad stepId=${badStepId}`).toBe(true);
        expect(tipEl.textContent, `empty text for unreached step with bad stepId=${badStepId}`).toBe('');
      }

      // Already-reached firstMissingStep with no other unreached steps hides tip cleanly
      modal.update(summary, {
        onboardingFunnel: {
          ...baseReport,
          firstMissingStep: baseReport.steps[0]!.stepId,
          steps: [baseReport.steps[0]!],
        },
      });
      expect(tipEl.hidden).toBe(true);
      expect(tipEl.textContent).toBe('');
    } finally {
      modal.destroy();
    }
  });

  it('performs 0 DOM writes when tip is unchanged and invalidates render signature when only firstMissingStep (or stepId) changes', () => {
    activeDom = installFakeDom();
    const modal = mountChronicleModal(activeDom.host as unknown as HTMLElement, {});
    try {
      const stringifySpy = vi.spyOn(JSON, 'stringify');
      const summary = buildFreshChronicleSummary();
      const report3 = buildFunnelReportWithFirstNSteps(3);

      modal.open(summary, { onboardingFunnel: report3 });
      const dialog = activeDom.host.findByClass('nc-chronicle-card')!;
      const onboarding = activeDom.host.findByClass('nc-chronicle-onboarding')!;
      const nextEl = activeDom.host.findByClass('nc-chronicle-onboarding-next')!;
      const tipEl = activeDom.host.findByClass('nc-chronicle-onboarding-tip')!;

      // 1. Identical funnel update -> 0 DOM writes anywhere
      dialog.resetWriteStatsDeep();
      modal.update(summary, {
        onboardingFunnel: { ...report3, steps: [...report3.steps] },
      });
      expect(tipEl.totalWritesDeep()).toBe(0);
      expect(onboarding.totalWritesDeep()).toBe(0);
      expect(dialog.totalWritesDeep()).toBe(0);

      // 2. Changing ONLY firstMissingStep while nextCueText stays identical (fallback cue via steps: [])
      modal.update(summary, {
        onboardingFunnel: { ...report3, firstMissingStep: 'first_skill_cast', steps: [] },
      });
      expect(nextEl.textContent).toBe('继续探索夜墟以解锁剩余上手节点');
      expect(tipEl.hidden).toBe(false);
      expect(tipEl.textContent).toBe(EXPECTED_ACTION_TIPS.first_skill_cast);

      dialog.resetWriteStatsDeep();
      modal.update(summary, {
        onboardingFunnel: { ...report3, firstMissingStep: 'first_weakness_applied', steps: [] },
      });
      expect(nextEl.textContent).toBe('继续探索夜墟以解锁剩余上手节点');
      expect(tipEl.hidden).toBe(false);
      expect(tipEl.textContent).toBe(EXPECTED_ACTION_TIPS.first_weakness_applied);
      expect(tipEl.totalWritesDeep()).toBeGreaterThan(0);

      // 3. Changing ONLY stepId across two unreached steps sharing the same label still invalidates signature
      const sharedLabelSteps = [
        { ...report3.steps[6]!, stepId: 'first_pact_attempted' as const, label: '相同步骤', reached: false },
        { ...report3.steps[7]!, stepId: 'first_pact_succeeded' as const, label: '相同步骤', reached: false },
      ];
      modal.update(summary, {
        onboardingFunnel: {
          ...report3,
          firstMissingStep: 'first_pact_attempted',
          steps: sharedLabelSteps,
        },
      });
      expect(nextEl.textContent).toBe('下一步可体验：相同步骤');
      expect(tipEl.textContent).toBe(EXPECTED_ACTION_TIPS.first_pact_attempted);

      dialog.resetWriteStatsDeep();
      modal.update(summary, {
        onboardingFunnel: {
          ...report3,
          firstMissingStep: 'first_pact_succeeded',
          steps: sharedLabelSteps,
        },
      });
      expect(nextEl.textContent).toBe('下一步可体验：相同步骤');
      expect(tipEl.textContent).toBe(EXPECTED_ACTION_TIPS.first_pact_succeeded);
      expect(tipEl.totalWritesDeep()).toBeGreaterThan(0);

      // 4. Already-hidden tip (14/14 complete) does 0 redundant writes to tipEl when summary changes
      modal.update(summary, { onboardingFunnel: buildFunnelReportWithFirstNSteps(14) });
      expect(tipEl.hidden).toBe(true);
      dialog.resetWriteStatsDeep();
      modal.update({ ...summary, totalRuns: summary.totalRuns + 1 });
      expect(dialog.totalWritesDeep()).toBeGreaterThan(0);
      expect(tipEl.totalWritesDeep()).toBe(0);
      expect(stringifySpy).not.toHaveBeenCalled();
    } finally {
      modal.destroy();
    }
  });

  it('cleanly hides and resets .nc-chronicle-onboarding-tip across preview mode, null report, close(), and destroy()', () => {
    activeDom = installFakeDom();
    const modal = mountChronicleModal(activeDom.host as unknown as HTMLElement, {});
    const summary = buildFreshChronicleSummary();
    const report3 = buildFunnelReportWithFirstNSteps(3);

    const onboarding = activeDom.host.findByClass('nc-chronicle-onboarding')!;
    const tipEl = activeDom.host.findByClass('nc-chronicle-onboarding-tip')!;

    // Preview mode with report -> renders tip cleanly; preview mode without report -> hides & clears tip
    modal.open(summary, { isPreview: true, onboardingFunnel: report3 });
    expect(onboarding.hidden).toBe(false);
    expect(tipEl.hidden).toBe(false);
    expect(tipEl.textContent).toBe(EXPECTED_ACTION_TIPS.first_skill_cast);

    modal.open(summary, { isPreview: true });
    expect(onboarding.hidden).toBe(true);
    expect(tipEl.hidden).toBe(true);
    expect(tipEl.textContent).toBe('');

    // Null report transition -> hides & clears tip
    modal.open(summary, { onboardingFunnel: report3 });
    expect(tipEl.hidden).toBe(false);
    modal.update(summary, { onboardingFunnel: null });
    expect(onboarding.hidden).toBe(true);
    expect(tipEl.hidden).toBe(true);
    expect(tipEl.textContent).toBe('');

    // close() resets tip and reopening with same report restores it cleanly; reopening without report keeps it hidden
    modal.update(summary, { onboardingFunnel: report3 });
    expect(tipEl.hidden).toBe(false);
    modal.close();
    expect(tipEl.hidden).toBe(true);
    expect(tipEl.textContent).toBe('');

    modal.open(summary, { onboardingFunnel: report3 });
    expect(tipEl.hidden).toBe(false);
    expect(tipEl.textContent).toBe(EXPECTED_ACTION_TIPS.first_skill_cast);

    modal.close();
    modal.open(summary);
    expect(onboarding.hidden).toBe(true);
    expect(tipEl.hidden).toBe(true);
    expect(tipEl.textContent).toBe('');

    // destroy() resets tip cleanly with zero leaked listeners
    modal.open(summary, { onboardingFunnel: report3 });
    expect(tipEl.hidden).toBe(false);
    modal.destroy();
    expect(onboarding.hidden).toBe(true);
    expect(tipEl.hidden).toBe(true);
    expect(tipEl.textContent).toBe('');
    expect(activeDom.windowListeners).toHaveLength(0);
  });

  it('CSS contract defines a single top-level .nc-chronicle-onboarding-tip rule with font-size >= 12px, 640p compaction, preserved media order, and zero styles.css redline violations', () => {
    const css = readWorkspaceFile('src/ui/styles.css');
    const strippedCss = stripCssCommentsAndStrings(css);

    const braceCheck = checkStrippedCssBraceBalance(strippedCss);
    expect(braceCheck.balanced, braceCheck.reason ?? 'Unbalanced CSS braces').toBe(true);

    const audit = auditStylesCssRedlines(css, strippedCss);
    expect(audit.violations).toEqual([]);

    // Extract top-level CSS outside @media blocks
    let topLevelCss = '';
    let i = 0;
    while (i < strippedCss.length) {
      const mediaIdx = strippedCss.indexOf('@media', i);
      if (mediaIdx < 0) {
        topLevelCss += strippedCss.slice(i);
        break;
      }
      topLevelCss += strippedCss.slice(i, mediaIdx);
      const openIdx = strippedCss.indexOf('{', mediaIdx);
      if (openIdx < 0) break;
      let depth = 0;
      let endIdx = openIdx;
      for (let j = openIdx; j < strippedCss.length; j += 1) {
        if (strippedCss[j] === '{') depth += 1;
        else if (strippedCss[j] === '}') {
          depth -= 1;
          if (depth === 0) {
            endIdx = j;
            break;
          }
        }
      }
      i = endIdx + 1;
    }

    // Exactly 1 top-level rule for .nc-chronicle-onboarding-tip
    const tipMatches =
      topLevelCss.match(/(?:^|\})\s*\.nc-chronicle-onboarding-tip\s*\{/g) ?? [];
    expect(tipMatches.length).toBe(1);

    const tipBodyMatch = /(?:^|\})\s*\.nc-chronicle-onboarding-tip\s*\{([^}]*)\}/.exec(topLevelCss);
    expect(tipBodyMatch).not.toBeNull();
    const tipBody = tipBodyMatch![1]!;
    expect(tipBody).toMatch(/font-size:\s*(?:1[2-9]px|[2-9]\dpx|var\(--nc-fs-(?:xs|sm|base|md|lg|xl)\))/);
    expect(tipBody).toMatch(/margin:\s*0\b/);
    expect(tipBody).toMatch(/line-height:\s*1\.35\b/);

    // Compact rule inside trailing @media (max-width: 1120px), (max-height: 680px)
    const compactRe = /@media\s*\(\s*max-width:\s*1120px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)/g;
    let lastCompactBlock = '';
    let m: RegExpExecArray | null;
    while ((m = compactRe.exec(strippedCss)) !== null) {
      const openIdx = strippedCss.indexOf('{', m.index);
      if (openIdx < 0) break;
      let depth = 0;
      let endIdx = -1;
      for (let k = openIdx; k < strippedCss.length; k += 1) {
        if (strippedCss[k] === '{') depth += 1;
        else if (strippedCss[k] === '}') {
          depth -= 1;
          if (depth === 0) {
            endIdx = k;
            break;
          }
        }
      }
      if (endIdx > openIdx) {
        lastCompactBlock = strippedCss.slice(openIdx + 1, endIdx);
        compactRe.lastIndex = endIdx + 1;
      }
    }
    expect(lastCompactBlock).toMatch(/(?:^|\})\s*\.nc-chronicle-onboarding-tip\s*\{[^}]*\}/);

    // Media query order preserved: every @media (max-height: 780px) appears before @media (max-height: 660px)
    const idx780 = strippedCss.lastIndexOf('@media (max-height: 780px)');
    const idx660 = strippedCss.indexOf('@media (max-height: 660px)');
    expect(idx780).toBeGreaterThan(-1);
    expect(idx660).toBeGreaterThan(idx780);
  });
});

// =============================================================================
// W11: [H] Night Chronicle Bounded Scan, Extreme Caps, Prototype/Symbol &
// Control-Char Collision Hardening
// =============================================================================

describe('W11: Night Chronicle Defensive Hardening (Entry, Sparse 1e7, Prototype, Symbol, Caps, Control-Char)', () => {
  it('[W11-1] guards open() and update() against null/undefined/array/primitive/Symbol inputs without throwing or mutating openState/backdrop', () => {
    activeDom = installFakeDom();
    const modal = mountChronicleModal(activeDom.host as unknown as HTMLElement, {});
    try {
      const backdrop = activeDom.host.findByClass('nc-chronicle-backdrop')!;
      const validSummary = buildFreshChronicleSummary();
      const badSummaries: readonly unknown[] = [
        null,
        undefined,
        [],
        'bad-summary',
        42,
        true,
        Symbol('bad_summary'),
      ];

      // 1. While closed: malformed open() / non-null update() must not throw or touch DOM/openState
      activeDom.host.resetWriteStatsDeep();
      for (const bad of badSummaries) {
        expect(() => modal.open(bad as unknown as MetaChronicleSummary)).not.toThrow();
        expect(modal.isOpen()).toBe(false);
        expect(backdrop.hidden).toBe(true);
      }
      expect(activeDom.host.totalWritesDeep()).toBe(0);

      for (const bad of badSummaries) {
        if (bad === null) continue;
        expect(() => modal.update(bad as unknown as MetaChronicleSummary)).not.toThrow();
        expect(modal.isOpen()).toBe(false);
        expect(backdrop.hidden).toBe(true);
      }
      expect(activeDom.host.totalWritesDeep()).toBe(0);

      // 2. Open validly (even with malformed options) -> opens cleanly
      for (const badOpts of [null, [], 'bad-opt', 123, Symbol('opt')] as const) {
        expect(() =>
          modal.open(validSummary, badOpts as unknown as Parameters<typeof modal.open>[1]),
        ).not.toThrow();
      }
      expect(modal.isOpen()).toBe(true);
      expect(backdrop.hidden).toBe(false);

      // 3. While open: malformed open() / non-null update() must not throw, close, or mutate DOM
      activeDom.host.resetWriteStatsDeep();
      for (const bad of badSummaries) {
        expect(() => modal.open(bad as unknown as MetaChronicleSummary)).not.toThrow();
        expect(modal.isOpen()).toBe(true);
        expect(backdrop.hidden).toBe(false);
      }
      for (const bad of badSummaries) {
        if (bad === null) continue;
        expect(() => modal.update(bad as unknown as MetaChronicleSummary)).not.toThrow();
        expect(modal.isOpen()).toBe(true);
        expect(backdrop.hidden).toBe(false);
      }
      expect(activeDom.host.totalWritesDeep()).toBe(0);

      // 4. update(null) retains hideSilently() contract; repeated update(null) writes 0 DOM
      modal.update(null);
      expect(modal.isOpen()).toBe(false);
      expect(backdrop.hidden).toBe(true);
      activeDom.host.resetWriteStatsDeep();
      modal.update(null);
      expect(activeDom.host.totalWritesDeep()).toBe(0);
    } finally {
      modal.destroy();
    }
  });

  it('[W11-2] bounds sparse 1e7 arrays and blocks BOTH object and string Array.prototype[0] pollution across difficulties, recentRuns, partySpeciesIds, and onboardingFunnel.steps', () => {
    activeDom = installFakeDom();
    const modal = mountChronicleModal(activeDom.host as unknown as HTMLElement, {});
    const speciesMap = new Map(CONTENT_PACK.species.map((s) => [s.id, s.name]));
    const baseReport = buildFunnelReportWithFirstNSteps(3);
    const origProto0 = Object.getOwnPropertyDescriptor(Array.prototype, 0);

    try {
      // Part A: Object Array.prototype[0] pollution + sparse 1e7 arrays + scan cap boundaries
      Object.defineProperty(Array.prototype, 0, {
        value: {
          difficulty: 'abyssal',
          unlocked: true,
          cleared: true,
          runs: 77,
          victories: 77,
          winRateBp: 10000,
          currentStreak: 77,
          bestStreak: 77,
          bestFloor: 5,
          fastestVictoryTurns: 11,
          runNumber: 99,
          outcome: 'victory',
          maxFloor: 5,
          turns: 11,
          defeatedCount: 15,
          bondedCount: 4,
          partySpeciesIds: ['PROTO_OBJ_BEAST'],
          deathCause: 'PROTO_OBJ_CAUSE',
          stepId: 'first_boss_encountered',
          reached: false,
          label: 'PROTO_OBJ_STEP',
        },
        configurable: true,
        writable: true,
      });

      const sparseDifficulties = new Array(1e7);
      sparseDifficulties[1] = {
        difficulty: 'ashen',
        unlocked: true,
        cleared: true,
        runs: 4,
        victories: 3,
        winRateBp: 7500,
        currentStreak: 2,
        bestStreak: 3,
        bestFloor: 5,
        fastestVictoryTurns: 31,
      };
      // Beyond MAX_DIFFICULTY_SCAN (32): must not be scanned
      sparseDifficulties[32] = {
        difficulty: 'abyssal',
        unlocked: true,
        cleared: true,
        runs: 5,
        victories: 5,
        winRateBp: 10000,
        currentStreak: 5,
        bestStreak: 5,
        bestFloor: 5,
        fastestVictoryTurns: 19,
      };

      const sparseParty = new Array(1e7);
      sparseParty[1] = 'echo_eave';
      // Beyond MAX_PARTY_SPECIES_SCAN (16): must not be scanned
      sparseParty[16] = 'OUT_OF_BOUND_SPECIES';

      const sparseRuns = new Array(1e7);
      sparseRuns[1] = {
        runNumber: 7,
        seed: 1001,
        difficulty: 'ashen',
        outcome: 'defeat',
        maxFloor: 4,
        turns: 27,
        defeatedCount: 8,
        bondedCount: 2,
        partySpeciesIds: sparseParty,
        relicIds: [],
        finalFoeSpeciesId: 'corrode_abyss',
      };
      // Beyond MAX_RECENT_RUNS (32): must not be scanned
      sparseRuns[32] = {
        runNumber: 8,
        seed: 1002,
        difficulty: 'abyssal',
        outcome: 'victory',
        maxFloor: 5,
        turns: 15,
        defeatedCount: 12,
        bondedCount: 3,
        partySpeciesIds: ['OUT_OF_BOUND_RUN_BEAST'],
        relicIds: [],
      };

      const sparseSteps = new Array(1e7);
      sparseSteps[1] = {
        ...baseReport.steps[4]!,
        stepId: 'first_weakness_applied',
        label: '真实稀疏节点',
        reached: false,
      };

      const t0 = performance.now();
      modal.open(
        {
          ...buildFreshChronicleSummary(),
          totalRuns: 4,
          totalVictories: 3,
          winRateBp: 7500,
          bestFloor: 5,
          bestWinStreak: 3,
          fastestVictoryTurns: 31,
          clearedDifficultyCount: 1,
          totalDifficultyCount: 3,
          difficulties: sparseDifficulties as unknown as MetaChronicleSummary['difficulties'],
          recentRuns: sparseRuns as unknown as MetaChronicleSummary['recentRuns'],
        },
        {
          speciesNameById: speciesMap,
          onboardingFunnel: {
            ...baseReport,
            firstMissingStep: null,
            steps: sparseSteps as unknown as OnboardingFunnelReport['steps'],
          },
        },
      );
      const elapsedMs = performance.now() - t0;
      expect(elapsedMs).toBeLessThan(200);

      const dialogText = activeDom.host.findByClass('nc-chronicle-card')!.textContent;
      expect(dialogText).not.toContain('PROTO_OBJ_');
      expect(dialogText).not.toContain('OUT_OF_BOUND_');

      // Difficulty mastery: ashen from index 1 present, abyssal NOT polluted by proto[0] or index 32
      const diffCards = activeDom.host.findAll((el) =>
        el.classList.contains('nc-chronicle-diff-card'),
      );
      expect(diffCards).toHaveLength(3);
      expect(diffCards[1]!.textContent).toContain('✓ 已通关');
      expect(diffCards[1]!.textContent).toContain('75%（3/4）');
      expect(diffCards[2]!.textContent).toContain('未解锁');
      expect(diffCards[2]!.textContent).toContain('0%（0/0）');

      // Ledger: strictly 1 row collected, exact count text, real species mapped
      const ledgerMeta = activeDom.host.findByClass('nc-chronicle-ledger-section')!
        .findByClass('nc-chronicle-section-meta')!;
      expect(ledgerMeta.textContent).toBe('近 1 / 10 局');
      const runRows = activeDom.host.findAll((el) => el.classList.contains('nc-chronicle-run-row'));
      expect(runRows).toHaveLength(1);
      expect(runRows[0]!.textContent).toContain(speciesMap.get('echo_eave')!);
      expect(runRows[0]!.textContent).toContain(speciesMap.get('corrode_abyss')!);

      // Onboarding: resolved from own index 1, NOT proto[0] (both second-pass AND first-pass firstMissingStep)
      const nextEl = activeDom.host.findByClass('nc-chronicle-onboarding-next')!;
      const tipEl = activeDom.host.findByClass('nc-chronicle-onboarding-tip')!;
      expect(nextEl.textContent).toBe('下一步可体验：真实稀疏节点');
      expect(tipEl.textContent).toBe(EXPECTED_ACTION_TIPS.first_weakness_applied);

      // First-pass lookup where firstMissingStep matches ONLY Array.prototype[0] must ignore proto[0] and fall back to own index 1
      modal.update(buildFreshChronicleSummary(), {
        onboardingFunnel: {
          ...baseReport,
          firstMissingStep: 'first_boss_encountered',
          steps: sparseSteps as unknown as OnboardingFunnelReport['steps'],
        },
      });
      expect(nextEl.textContent).toBe('下一步可体验：真实稀疏节点');
      expect(nextEl.textContent).not.toContain('PROTO_OBJ_STEP');
      expect(tipEl.textContent).toBe(EXPECTED_ACTION_TIPS.first_weakness_applied);

      // Part B: String Array.prototype[0] pollution on partySpeciesIds & empty sparse recentRuns
      Object.defineProperty(Array.prototype, 0, {
        value: 'PROTO_STR_BEAST',
        configurable: true,
        writable: true,
      });

      const sparsePartyWithHole = new Array(1e7);
      sparsePartyWithHole[1] = 'corrode_moss';
      const sparsePartyAllHoles = new Array(1e7);

      modal.update(
        {
          ...buildFreshChronicleSummary(),
          recentRuns: [
            {
              runNumber: 1,
              seed: 11,
              difficulty: 'standard',
              outcome: 'victory',
              maxFloor: 5,
              turns: 20,
              defeatedCount: 6,
              bondedCount: 1,
              partySpeciesIds: sparsePartyWithHole as unknown as readonly string[],
              relicIds: [],
            },
            {
              runNumber: 2,
              seed: 12,
              difficulty: 'standard',
              outcome: 'victory',
              maxFloor: 3,
              turns: 14,
              defeatedCount: 4,
              bondedCount: 0,
              partySpeciesIds: sparsePartyAllHoles as unknown as readonly string[],
              relicIds: [],
            },
          ],
        },
        { speciesNameById: speciesMap },
      );

      const rowsAfterStrProto = activeDom.host.findAll((el) =>
        el.classList.contains('nc-chronicle-run-row'),
      );
      expect(rowsAfterStrProto).toHaveLength(2);
      expect(rowsAfterStrProto[0]!.textContent).toContain(speciesMap.get('corrode_moss')!);
      expect(rowsAfterStrProto[0]!.textContent).not.toContain('PROTO_STR_BEAST');
      expect(rowsAfterStrProto[1]!.textContent).toContain('阵容：未记录');
      expect(rowsAfterStrProto[1]!.textContent).not.toContain('PROTO_STR_BEAST');

      // All-hole sparse 1e7 recentRuns renders exact locked empty copy
      modal.update({
        ...buildFreshChronicleSummary(),
        recentRuns: new Array(1e7) as unknown as MetaChronicleSummary['recentRuns'],
      });
      const emptyEl = activeDom.host.findByClass('nc-chronicle-empty');
      expect(emptyEl).not.toBeNull();
      expect(emptyEl!.textContent).toBe('尚无归档夜行记录，完成一局后将自动刻录。');
    } finally {
      if (origProto0) {
        Object.defineProperty(Array.prototype, 0, origProto0);
      } else {
        delete (Array.prototype as unknown as Record<number, unknown>)[0];
      }
      modal.destroy();
    }
  });

  it('[W11-3] isolates Object.create prototype-inherited properties across summary, difficulty items, recentRuns, options, and onboardingFunnel', () => {
    activeDom = installFakeDom();
    const modal = mountChronicleModal(activeDom.host as unknown as HTMLElement, {
      onExportBackup: () => ({ ok: true, code: 'NC1-0123456789abcdef-AAAA' }),
      onImportBackup: (_code, mode) => ({ ok: true, mode }),
    });
    try {
      const report3 = buildFunnelReportWithFirstNSteps(3);

      // 1. Prototype-inherited summary & prototype-inherited options
      const protoSummary = Object.create({
        totalRuns: 55,
        totalVictories: 44,
        winRateBp: 8000,
        bestFloor: 5,
        bestWinStreak: 12,
        currentBestStreak: 6,
        fastestVictoryTurns: 18,
        clearedDifficultyCount: 3,
        totalDifficultyCount: 3,
        difficulties: [
          {
            difficulty: 'abyssal',
            unlocked: true,
            cleared: true,
            runs: 9,
            victories: 9,
            winRateBp: 10000,
            currentStreak: 9,
            bestStreak: 9,
            bestFloor: 5,
            fastestVictoryTurns: 18,
          },
        ],
        recentRuns: [
          {
            runNumber: 9,
            seed: 9,
            difficulty: 'abyssal',
            outcome: 'victory',
            maxFloor: 5,
            turns: 18,
            defeatedCount: 10,
            bondedCount: 3,
            partySpeciesIds: ['PROTO_INHERITED_BEAST'],
            relicIds: [],
          },
        ],
      }) as MetaChronicleSummary;

      const protoOptions = Object.create({
        isPreview: true,
        speciesNameById: new Map([['echo_eave', 'PROTO_MAPPED']]),
        onboardingFunnel: report3,
      }) as Parameters<typeof modal.open>[1];

      expect(() => modal.open(protoSummary, protoOptions)).not.toThrow();
      const overview = activeDom.host.findByClass('nc-chronicle-overview')!;
      expect(overview.textContent).toContain('0 / 0 · 0%');
      expect(overview.textContent).toContain('第 0 层');
      expect(overview.textContent).toContain('0 连胜');
      expect(overview.textContent).toContain('尚无通关');
      expect(activeDom.host.findByClass('nc-chronicle-empty')!.textContent).toBe(
        '尚无归档夜行记录，完成一局后将自动刻录。',
      );
      expect(activeDom.host.findByClass('nc-chronicle-onboarding')!.hidden).toBe(true);
      expect(activeDom.host.findByClass('nc-chronicle-export-btn')!.disabled).toBe(false);
      expect(activeDom.host.textContent).not.toContain('PROTO_');

      // 2. Own containers with prototype-inherited difficulty item, run entry, and onboardingFunnel/steps
      const ownDiffWithProtoStats = Object.assign(
        Object.create({
          unlocked: true,
          cleared: true,
          runs: 20,
          victories: 15,
          winRateBp: 7500,
          currentStreak: 4,
          bestStreak: 8,
          bestFloor: 5,
          fastestVictoryTurns: 21,
        }),
        { difficulty: 'ashen' },
      );
      const fullyProtoDiff = Object.create({
        difficulty: 'abyssal',
        unlocked: true,
        cleared: true,
        runs: 10,
        victories: 10,
        winRateBp: 10000,
      });
      const protoRunEntry = Object.create({
        runNumber: 5,
        outcome: 'victory',
        difficulty: 'abyssal',
        maxFloor: 5,
        maxFloors: 8,
        turns: 33,
        defeatedCount: 9,
        bondedCount: 4,
        partySpeciesIds: ['PROTO_RUN_BEAST'],
        deathCause: 'PROTO_RUN_CAUSE',
        finalFoeSpeciesId: 'PROTO_RUN_FOE',
      });

      modal.update(
        {
          ...buildFreshChronicleSummary(),
          difficulties: [
            ownDiffWithProtoStats,
            fullyProtoDiff,
          ] as unknown as MetaChronicleSummary['difficulties'],
          recentRuns: [protoRunEntry] as unknown as MetaChronicleSummary['recentRuns'],
        },
        {
          onboardingFunnel: Object.create(report3) as OnboardingFunnelReport,
        },
      );

      const diffCards = activeDom.host.findAll((el) =>
        el.classList.contains('nc-chronicle-diff-card'),
      );
      expect(diffCards[1]!.textContent).toContain('未解锁');
      expect(diffCards[1]!.textContent).toContain('0%（0/0）');
      expect(diffCards[1]!.textContent).toContain('尚无通关');
      expect(diffCards[2]!.textContent).toContain('未解锁');
      expect(diffCards[2]!.textContent).toContain('0%（0/0）');

      const runRow = activeDom.host.findByClass('nc-chronicle-run-row')!;
      expect(runRow.textContent).toContain('止步');
      expect(runRow.textContent).toContain('未知难度');
      expect(runRow.textContent).toContain('第 1/5 层');
      expect(runRow.textContent).toContain('0 回合');
      expect(runRow.textContent).toContain('胜 0 战');
      expect(runRow.textContent).toContain('新契 +0');
      expect(runRow.textContent).toContain('阵容：未记录');
      expect(runRow.textContent).not.toContain('PROTO_');
      expect(activeDom.host.findByClass('nc-chronicle-onboarding')!.hidden).toBe(true);

      // 3. Own onboardingFunnel with prototype-inherited step object inside steps
      const protoStep = Object.create({
        stepId: 'first_skill_cast',
        reached: false,
        label: 'PROTO_STEP_LABEL',
      });
      modal.update(buildFreshChronicleSummary(), {
        onboardingFunnel: {
          ...report3,
          firstMissingStep: null,
          steps: [protoStep] as unknown as OnboardingFunnelReport['steps'],
        },
      });
      const nextEl = activeDom.host.findByClass('nc-chronicle-onboarding-next')!;
      const tipEl = activeDom.host.findByClass('nc-chronicle-onboarding-tip')!;
      expect(nextEl.textContent).toBe('继续探索夜墟以解锁剩余上手节点');
      expect(tipEl.hidden).toBe(true);
      expect(activeDom.host.textContent).not.toContain('PROTO_');
    } finally {
      modal.destroy();
    }
  });

  it('[W11-4] survives Symbol values across all summary, difficulty, recentRun, onboardingFunnel, options, speciesNameById, and formatter APIs without throwing', () => {
    activeDom = installFakeDom();
    const modal = mountChronicleModal(activeDom.host as unknown as HTMLElement, {});
    const sym = Symbol('evil');
    try {
      // Exported formatters must survive Symbol / non-string and sanitize control chars
      expect(() => formatDifficultyLabel(sym as unknown as string)).not.toThrow();
      expect(formatDifficultyLabel(sym as unknown as string)).toBe('未知难度');
      expect(formatDifficultyLabel(null as unknown as string)).toBe('未知难度');
      expect(formatDifficultyLabel('custom\u001fdiff')).toBe('custom diff');

      expect(() => formatBackupExportError(sym as unknown as string)).not.toThrow();
      expect(formatBackupExportError(sym as unknown as string)).toBe(
        '导出失败：暂无法生成跨设备备份码。',
      );
      expect(formatBackupExportError(null as unknown as string)).toBe(
        '导出失败：暂无法生成跨设备备份码。',
      );

      expect(() => formatBackupImportError(sym as unknown as string)).not.toThrow();
      expect(formatBackupImportError(sym as unknown as string)).toBe('导入失败：备份码校验未通过。');
      expect(formatBackupImportError(null as unknown as string)).toBe('导入失败：备份码校验未通过。');
      expect(formatBackupImportError('weird\u001freason')).toBe(
        '导入失败：备份码校验未通过（weird reason）。',
      );

      const badSpeciesMap = new Map<string, string>([
        ['echo_eave', sym as unknown as string],
        ['corrode_moss', '苔\u001f蚀兽'],
      ]);

      const symbolSummary = {
        totalRuns: sym,
        totalVictories: sym,
        winRateBp: sym,
        bestFloor: sym,
        bestWinStreak: sym,
        currentBestStreak: sym,
        fastestVictoryTurns: sym,
        clearedDifficultyCount: sym,
        totalDifficultyCount: sym,
        difficulties: [
          sym,
          {
            difficulty: sym,
            unlocked: sym,
            cleared: sym,
            runs: sym,
            victories: sym,
            winRateBp: sym,
            currentStreak: sym,
            bestStreak: sym,
            bestFloor: sym,
            fastestVictoryTurns: sym,
          },
          {
            difficulty: 'ashen',
            unlocked: sym,
            cleared: sym,
            runs: sym,
            victories: sym,
            winRateBp: sym,
            currentStreak: sym,
            bestStreak: sym,
            bestFloor: sym,
            fastestVictoryTurns: sym,
          },
        ],
        recentRuns: [
          sym,
          {
            runNumber: sym,
            seed: sym,
            difficulty: sym,
            outcome: sym,
            maxFloor: sym,
            maxFloors: sym,
            turns: sym,
            defeatedCount: sym,
            bondedCount: sym,
            partySpeciesIds: [sym, 'echo_eave', 'corrode_moss'],
            relicIds: [sym],
            deathCause: sym,
            finalFoeSpeciesId: sym,
          },
          {
            runNumber: 2,
            seed: 2,
            difficulty: 'standard',
            outcome: 'defeat',
            maxFloor: 2,
            turns: 10,
            defeatedCount: 1,
            bondedCount: 0,
            partySpeciesIds: sym,
            relicIds: [],
            finalFoeSpeciesId: sym,
          },
        ],
      } as unknown as MetaChronicleSummary;

      const symbolFunnel = {
        totalSteps: 14,
        completedCount: sym,
        firstMissingStep: sym,
        steps: [
          sym,
          { stepId: sym, reached: sym, label: sym },
          { stepId: sym, reached: false, label: sym },
        ],
      } as unknown as OnboardingFunnelReport;

      expect(() =>
        modal.open(symbolSummary, {
          isPreview: sym as unknown as boolean,
          speciesNameById: badSpeciesMap,
          onboardingFunnel: symbolFunnel,
        }),
      ).not.toThrow();

      // Update with Symbol speciesNameById & Symbol onboardingFunnel
      expect(() =>
        modal.update(symbolSummary, {
          speciesNameById: sym as unknown as ReadonlyMap<string, string>,
          onboardingFunnel: sym as unknown as OnboardingFunnelReport,
        }),
      ).not.toThrow();

      // Re-open with badSpeciesMap to inspect sanitized rendering
      modal.update(symbolSummary, {
        speciesNameById: badSpeciesMap,
        onboardingFunnel: symbolFunnel,
      });

      const dialogText = activeDom.host.findByClass('nc-chronicle-card')!.textContent;
      expect(dialogText).toContain('0 / 0 · 0%');
      expect(dialogText).toContain('第 0 层');
      expect(dialogText).toContain('尚无通关');
      expect(dialogText).toContain('echo_eave · 苔 蚀兽');
      expect(dialogText).toContain('阵容：未记录');
      expect(dialogText).not.toContain('\u001f');
      assertCleanPlayerCopy(dialogText, 'Symbol resilience dialog');
    } finally {
      modal.destroy();
    }
  });

  it('[W11-5] caps extreme numeric values (1e25, NaN, +/-Infinity, negatives) without scientific notation across overview, difficulty cards, and recentRuns', () => {
    activeDom = installFakeDom();
    const modal = mountChronicleModal(activeDom.host as unknown as HTMLElement, {});
    try {
      // 1. Extreme large values (1e25)
      modal.open({
        totalRuns: 1e25,
        totalVictories: 1e25,
        winRateBp: 1e25,
        bestFloor: 1e25,
        bestWinStreak: 1e25,
        currentBestStreak: 1e25,
        fastestVictoryTurns: 1e25,
        clearedDifficultyCount: 1e25,
        totalDifficultyCount: 1e25,
        difficulties: [
          {
            difficulty: 'standard',
            unlocked: true,
            cleared: true,
            runs: 1e25,
            victories: 1e25,
            winRateBp: 1e25,
            currentStreak: 1e25,
            bestStreak: 1e25,
            bestFloor: 1e25,
            fastestVictoryTurns: 1e25,
          },
        ],
        recentRuns: [
          {
            runNumber: 1e25,
            seed: 1,
            difficulty: 'standard',
            outcome: 'victory',
            maxFloor: 1e25,
            maxFloors: 1e25,
            turns: 1e25,
            defeatedCount: 1e25,
            bondedCount: 1e25,
            partySpeciesIds: ['echo_eave'],
            relicIds: [],
          } as unknown as MetaChronicleSummary['recentRuns'][number],
        ],
      });

      const dialogText = activeDom.host.findByClass('nc-chronicle-card')!.textContent;
      expect(dialogText).toContain('999999 / 999999 · 100%');
      expect(dialogText).toContain('第 99 层');
      expect(dialogText).toContain('999999 连胜');
      expect(dialogText).toContain('999999 回合');
      expect(dialogText).toContain('99/99 已通关');
      expect(dialogText).toContain('100%（999999/999999）');
      expect(dialogText).toContain('第 99/99 层');
      expect(dialogText).toContain('胜 999999 战');
      expect(dialogText).toContain('新契 +999999');
      expect(dialogText).not.toMatch(/e\+/i);
      expect(dialogText).not.toContain('Infinity');
      expect(dialogText).not.toContain('NaN');
      assertCleanPlayerCopy(dialogText, 'extreme 1e25 chronicle values');

      // 2. NaN, +Infinity, -Infinity, and negative values
      modal.update({
        totalRuns: Number.NaN,
        totalVictories: Number.POSITIVE_INFINITY,
        winRateBp: Number.NEGATIVE_INFINITY,
        bestFloor: -9,
        bestWinStreak: Number.NaN,
        currentBestStreak: -3,
        fastestVictoryTurns: -1,
        clearedDifficultyCount: Number.NaN,
        totalDifficultyCount: -5,
        difficulties: [
          {
            difficulty: 'standard',
            unlocked: true,
            cleared: false,
            runs: Number.NaN,
            victories: -10,
            winRateBp: Number.POSITIVE_INFINITY,
            currentStreak: Number.NEGATIVE_INFINITY,
            bestStreak: Number.NaN,
            bestFloor: -2,
            fastestVictoryTurns: Number.POSITIVE_INFINITY,
          },
        ],
        recentRuns: [
          {
            runNumber: -1,
            seed: 1,
            difficulty: 'standard',
            outcome: 'defeat',
            maxFloor: -4,
            maxFloors: Number.NaN,
            turns: Number.NEGATIVE_INFINITY,
            defeatedCount: Number.POSITIVE_INFINITY,
            bondedCount: Number.NaN,
            partySpeciesIds: [],
            relicIds: [],
          } as unknown as MetaChronicleSummary['recentRuns'][number],
        ],
      });

      const nanText = activeDom.host.findByClass('nc-chronicle-card')!.textContent;
      expect(nanText).toContain('0 / 0 · 0%');
      expect(nanText).toContain('第 0 层');
      expect(nanText).toContain('0 连胜');
      expect(nanText).toContain('尚无通关');
      expect(nanText).toContain('0/3 已通关');
      expect(nanText).toContain('0%（0/0）');
      expect(nanText).toContain('第 1/5 层');
      expect(nanText).toContain('0 回合');
      expect(nanText).toContain('胜 0 战');
      expect(nanText).toContain('新契 +0');
      expect(nanText).not.toContain('NaN');
      expect(nanText).not.toContain('Infinity');
      assertCleanPlayerCopy(nanText, 'NaN/Infinity/negative chronicle values');
    } finally {
      modal.destroy();
    }
  });

  it('[W11-6] prevents control-char (\\u001f/\\u001e/\\u001d) signature collisions and performs strictly 0 DOM writes (including backdrop) on identical repeat update()', () => {
    activeDom = installFakeDom();
    const modal = mountChronicleModal(activeDom.host as unknown as HTMLElement, {});
    try {
      const stringifySpy = vi.spyOn(JSON, 'stringify');
      const base = buildFreshChronicleSummary();
      const makeSingleRunSummary = (
        difficulty: string,
        partySpeciesIds: readonly string[],
        deathCause: string,
      ): MetaChronicleSummary => ({
        ...base,
        totalRuns: 1,
        recentRuns: [
          {
            runNumber: 1,
            seed: 42,
            difficulty: difficulty as MetaChronicleSummary['recentRuns'][number]['difficulty'],
            outcome: 'defeat',
            maxFloor: 2,
            turns: 15,
            defeatedCount: 3,
            bondedCount: 1,
            partySpeciesIds,
            relicIds: [],
            deathCause,
          } as unknown as MetaChronicleSummary['recentRuns'][number],
        ],
      });

      const s1 = makeSingleRunSummary('甲\u001f乙', ['丙'], '丁');
      const s2 = makeSingleRunSummary('甲', ['乙\u001f丙'], '丁');
      const s3 = makeSingleRunSummary('甲', ['丙'], '乙\u001f丁');
      const s4 = makeSingleRunSummary('甲', ['丙,丁'], '');
      const s5 = makeSingleRunSummary('甲', ['丙', '丁'], '');
      const s6 = makeSingleRunSummary('甲\u001e乙', ['丙\u001d丁'], '戊\u001f己\u001e庚');

      modal.open(s1);
      const getRowText = (): string =>
        activeDom!.host.findByClass('nc-chronicle-run-row')!.textContent;

      expect(getRowText()).toContain('甲 乙');
      expect(getRowText()).toContain('阵容：丙');
      expect(getRowText()).toContain('止步于：丁');
      expect(getRowText()).not.toMatch(/[\u0000-\u001f\u007f]/);

      modal.update(s2);
      expect(getRowText()).toContain('阵容：乙 丙');
      expect(getRowText()).toContain('止步于：丁');
      expect(getRowText()).not.toMatch(/[\u0000-\u001f\u007f]/);

      modal.update(s3);
      expect(getRowText()).toContain('阵容：丙');
      expect(getRowText()).toContain('止步于：乙 丁');
      expect(getRowText()).not.toMatch(/[\u0000-\u001f\u007f]/);

      // Single species '丙,丁' vs two species ['丙', '丁'] must NOT collide in signature
      modal.update(s4);
      expect(getRowText()).toContain('阵容：丙,丁');

      modal.update(s5);
      expect(getRowText()).toContain('阵容：丙 · 丁');

      modal.update(s6);
      expect(getRowText()).toContain('甲 乙');
      expect(getRowText()).toContain('阵容：丙 丁');
      expect(getRowText()).toContain('止步于：戊 己 庚');
      expect(getRowText()).not.toMatch(/[\u0000-\u001f\u007f]/);

      // Identical repeat update() (both same ref & deep-cloned ref) -> strictly 0 DOM writes anywhere (including backdrop)
      const backdrop = activeDom.host.findByClass('nc-chronicle-backdrop')!;
      const dialog = activeDom.host.findByClass('nc-chronicle-card')!;
      activeDom.host.resetWriteStatsDeep();

      modal.update(s6);
      modal.update(makeSingleRunSummary('甲\u001e乙', ['丙\u001d丁'], '戊\u001f己\u001e庚'));

      expect(backdrop.writeStats.hidden).toBe(0);
      expect(dialog.totalWritesDeep()).toBe(0);
      expect(activeDom.host.totalWritesDeep()).toBe(0);
      expect(stringifySpy).not.toHaveBeenCalled();
    } finally {
      modal.destroy();
    }
  });

  it('[14c9c972 P2-4 & P2-5] performs 0 DOM writes when toggling isPreview while closed, and safely handles Object.create(null) inputs', () => {
    activeDom = installFakeDom();
    const modal = mountChronicleModal(activeDom.host as unknown as HTMLElement, {});
    try {
      // [P2-4] While modal is closed (openState === false), toggling options.isPreview via update() must perform 0 DOM writes
      expect(modal.isOpen()).toBe(false);
      activeDom.host.resetWriteStatsDeep();
      modal.update(buildFreshChronicleSummary(), { isPreview: true });
      modal.update(buildFreshChronicleSummary(), { isPreview: false });
      expect(modal.isOpen()).toBe(false);
      expect(activeDom.host.totalWritesDeep()).toBe(0);

      // [P2-5] Object.create(null) summary, difficulty item, recent run, onboardingFunnel, and options all render cleanly
      const toNullProto = (value: unknown): unknown => {
        if (Array.isArray(value)) {
          return value.map((item) => toNullProto(item));
        }
        if (value !== null && typeof value === 'object') {
          const out = Object.create(null) as Record<string, unknown>;
          for (const key of Object.keys(value as Record<string, unknown>)) {
            out[key] = toNullProto((value as Record<string, unknown>)[key]);
          }
          return out;
        }
        return value;
      };

      const baseSummary = buildFreshChronicleSummary();
      const populatedSummary: MetaChronicleSummary = {
        ...baseSummary,
        totalRuns: 2,
        totalVictories: 1,
        winRateBp: 5000,
        bestFloor: 5,
        bestWinStreak: 1,
        currentBestStreak: 1,
        fastestVictoryTurns: 64,
        clearedDifficultyCount: 1,
        difficulties: baseSummary.difficulties.map((d) =>
          d.difficulty === 'standard'
            ? {
                ...d,
                unlocked: true,
                cleared: true,
                runs: 2,
                victories: 1,
                winRateBp: 5000,
                currentStreak: 1,
                bestStreak: 1,
                bestFloor: 5,
                fastestVictoryTurns: 64,
              }
            : d,
        ),
        recentRuns: [
          {
            runNumber: 2,
            seed: 42,
            difficulty: 'standard',
            outcome: 'victory',
            maxFloor: 5,
            turns: 64,
            defeatedCount: 12,
            bondedCount: 3,
            partySpeciesIds: ['echo_eave'],
            relicIds: [],
          },
        ],
      };

      const nullProtoSummary = toNullProto(populatedSummary) as MetaChronicleSummary;
      const nullProtoFunnel = toNullProto(buildFunnelReportWithFirstNSteps(3)) as OnboardingFunnelReport;
      const nullProtoOptions = Object.create(null) as Record<string, unknown>;
      nullProtoOptions.isPreview = false;
      nullProtoOptions.onboardingFunnel = nullProtoFunnel;

      expect(Object.getPrototypeOf(nullProtoSummary)).toBeNull();
      expect(Object.getPrototypeOf(nullProtoSummary.difficulties[0])).toBeNull();
      expect(Object.getPrototypeOf(nullProtoSummary.recentRuns[0])).toBeNull();
      expect(Object.getPrototypeOf(nullProtoFunnel)).toBeNull();
      expect(Object.getPrototypeOf(nullProtoFunnel.steps[0])).toBeNull();

      expect(() =>
        modal.open(
          nullProtoSummary,
          nullProtoOptions as unknown as Parameters<typeof modal.open>[1],
        ),
      ).not.toThrow();

      expect(modal.isOpen()).toBe(true);
      const card = activeDom.host.findByClass('nc-chronicle-card')!;
      expect(card.textContent).toContain('64 回合');
      expect(card.textContent).toContain('3/14');
      expect(card.textContent).toContain('1 / 2 · 50%');
      expect(card.textContent).toContain('常规夜行');
      expect(card.textContent).toContain('1/3 已通关');
    } finally {
      modal.destroy();
    }
  });

  it('[d47222b2 P1-4] survives minimal mock DOM elements lacking classList across open, preview toggle, and onboarding completion/reset', () => {
    activeDom = installFakeDom();
    const origCreate = (globalThis.document as unknown as { createElement: (tag: string) => FakeElement }).createElement;
    (globalThis.document as unknown as { createElement: (tag: string) => FakeElement }).createElement = (tag: string) => {
      const el = origCreate(tag);
      Object.defineProperty(el, 'classList', { value: undefined, configurable: true, writable: true });
      return el;
    };

    const modal = mountChronicleModal(activeDom.host as unknown as HTMLElement, {});
    try {
      const summary = buildFreshChronicleSummary();
      const fullFunnel = buildFunnelReportWithFirstNSteps(14);
      expect(() =>
        modal.open(summary, { isPreview: false, onboardingFunnel: fullFunnel }),
      ).not.toThrow();
      expect(modal.isOpen()).toBe(true);
      const onboardingEl = activeDom.host.findAll((el) =>
        el.className.split(/\s+/).includes('nc-chronicle-onboarding'),
      )[0]!;
      expect(onboardingEl.className).toContain('nc-chronicle-onboarding--complete');

      expect(() =>
        modal.update(summary, { isPreview: true, onboardingFunnel: null }),
      ).not.toThrow();
      const backupEl = activeDom.host.findAll((el) =>
        el.className.split(/\s+/).includes('nc-chronicle-backup'),
      )[0]!;
      expect(backupEl.className).toContain('nc-chronicle-backup--preview-locked');
      expect(onboardingEl.className).not.toContain('nc-chronicle-onboarding--complete');
    } finally {
      modal.destroy();
    }
  });

  it('[0c3837ef P1-2 / P2-2] survives full-tree minimal mock DOM (no classList/removeAttribute/replaceChildren/remove/style/focus & no global DOM constructors) across mount, open, update, close, and destroy', () => {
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

    interface MinimalEl {
      readonly tagName: string;
      id: string;
      type: string;
      tabIndex: number;
      hidden: boolean;
      disabled: boolean;
      readOnly: boolean;
      rows: number;
      value: string;
      placeholder: string;
      className: string;
      textContent: string;
      parentNode: MinimalEl | null;
      readonly dataset: Record<string, string | undefined>;
      readonly attributes: Map<string, string>;
      readonly children: MinimalEl[];
      appendChild(child: MinimalEl): MinimalEl;
      removeChild(child: MinimalEl): MinimalEl;
      setAttribute(name: string, val: string): void;
      getAttribute(name: string): string | null;
      addEventListener(): void;
      removeEventListener(): void;
    }

    const createMinEl = (tag: string): MinimalEl => {
      const el: MinimalEl = {
        tagName: tag.toUpperCase(),
        id: '',
        type: '',
        tabIndex: -1,
        hidden: false,
        disabled: false,
        readOnly: false,
        rows: 2,
        value: '',
        placeholder: '',
        className: '',
        textContent: '',
        parentNode: null,
        dataset: {},
        attributes: new Map(),
        children: [],
        appendChild(child: MinimalEl): MinimalEl {
          if (child.parentNode && child.parentNode !== el) {
            child.parentNode.removeChild(child);
          }
          child.parentNode = el;
          el.children.push(child);
          return child;
        },
        removeChild(child: MinimalEl): MinimalEl {
          const idx = el.children.indexOf(child);
          if (idx >= 0) {
            el.children.splice(idx, 1);
            child.parentNode = null;
          }
          return child;
        },
        setAttribute(name: string, val: string): void {
          el.attributes.set(name, String(val));
        },
        getAttribute(name: string): string | null {
          return el.attributes.get(name) ?? null;
        },
        addEventListener() {},
        removeEventListener() {},
      };
      return el;
    };

    try {
      const host = createMinEl('div');
      Object.defineProperty(globalThis, 'document', {
        value: {
          activeElement: null,
          createElement: (tag: string) => createMinEl(tag),
          addEventListener() {},
          removeEventListener() {},
        },
        configurable: true,
        writable: true,
      });
      for (const k of ['window', 'HTMLElement', 'Element', 'HTMLButtonElement', 'Node'] as const) {
        Object.defineProperty(globalThis, k, { value: undefined, configurable: true, writable: true });
      }

      const modal = mountChronicleModal(host as unknown as HTMLElement, {});
      const summary = buildFreshChronicleSummary();
      const fullFunnel = buildFunnelReportWithFirstNSteps(14);

      expect(() =>
        modal.open(summary, { isPreview: false, onboardingFunnel: fullFunnel }),
      ).not.toThrow();
      expect(modal.isOpen()).toBe(true);
      expect(() =>
        modal.update(summary, { isPreview: true, onboardingFunnel: null }),
      ).not.toThrow();
      expect(() => modal.close()).not.toThrow();
      expect(modal.isOpen()).toBe(false);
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
});

// =============================================================================
// W19-HubModals: Chronicle Close & Backup Control Tooltips, ARIA & Minimal DOM
// =============================================================================

describe('W19-HubModals: Chronicle Close & Cross-Device Backup Tooltips, ARIA Labels & Minimal-Mock-DOM Safety', () => {
  it('sets mount-once closeBtn.title while preserving locked aria-labels, and populates live backup tooltips & aria-labels', () => {
    activeDom = installFakeDom();
    const modal = mountChronicleModal(activeDom.host as unknown as HTMLElement, {
      onExportBackup: () => ({ ok: true, code: 'NC1-0123456789abcdef-AAAA' }),
      onImportBackup: (_code, mode) => ({ ok: true, mode }),
      onClose: vi.fn(),
    });
    try {
      const closeBtn = activeDom.host.findByClass('nc-chronicle-close-btn')!;
      const backupInput = activeDom.host.findByClass('nc-chronicle-backup-input')!;
      const exportBtn = activeDom.host.findByClass('nc-chronicle-export-btn')!;
      const importMergeBtn = activeDom.host.findByClass('nc-chronicle-import-merge-btn')!;
      const importReplaceBtn = activeDom.host.findByClass('nc-chronicle-import-replace-btn')!;
      const onboardingSection = activeDom.host.findByClass('nc-chronicle-onboarding')!;
      const onboardingTrack = activeDom.host.findByClass('nc-chronicle-onboarding-track')!;

      // Mount-once closeBtn.title + locked aria-label
      expect(closeBtn.title).toBe('关闭夜行志与跨设备备份，返回当前界面 [Esc]');
      expect(closeBtn.getAttribute('aria-label')).toBe('关闭夜行志与跨设备备份');
      expect(backupInput.getAttribute('aria-label')).toBe('跨设备备份码输入框');
      expect(onboardingSection.getAttribute('aria-label')).toBe('初夜上手进度');
      expect(onboardingTrack.getAttribute('aria-label')).toBe('初夜上手进度');

      const summary = buildFreshChronicleSummary();
      modal.open(summary, {
        isPreview: false,
        onboardingFunnel: buildFunnelReportWithFirstNSteps(3),
      });

      const expectedLiveInputTip =
        '显示生成的 NC1 跨设备备份码，或在此粘贴其他设备导出的 NC1 备份码进行合并/覆盖导入（按 Esc 退出输入焦点）。';
      const expectedLiveExportTip =
        '生成并尝试复制当前正式存档的 NC1 跨设备备份码（含兽谱、解锁、难度专精与近 10 局夜行录，纯本地校验）。';
      const expectedLiveMergeTip =
        '安全合并导入：保留本地已有兽谱、解锁与更高专精记录，仅补入备份码中的新增进度，不会清空当前存档。';
      const expectedLiveReplaceTip =
        '完全覆盖导入：以粘贴的 NC1 备份码完整替换当前本地档案（会覆写本地进度，覆盖前建议先导出备份）。';

      expect(backupInput.title).toBe(expectedLiveInputTip);
      expect(backupInput.getAttribute('aria-label')).toBe('跨设备备份码输入框');

      expect(exportBtn.title).toBe(expectedLiveExportTip);
      expect(exportBtn.getAttribute('aria-label')).toBe(expectedLiveExportTip);

      expect(importMergeBtn.title).toBe(expectedLiveMergeTip);
      expect(importMergeBtn.getAttribute('aria-label')).toBe(expectedLiveMergeTip);

      expect(importReplaceBtn.title).toBe(expectedLiveReplaceTip);
      expect(importReplaceBtn.getAttribute('aria-label')).toBe(expectedLiveReplaceTip);

      // Locked aria-labels remain completely untouched after open
      expect(closeBtn.getAttribute('aria-label')).toBe('关闭夜行志与跨设备备份');
      expect(onboardingSection.getAttribute('aria-label')).toBe('初夜上手进度');
      expect(onboardingTrack.getAttribute('aria-label')).toBe('初夜上手进度');

      for (const [label, tip] of [
        ['closeBtn', closeBtn.title],
        ['backupInput', backupInput.title],
        ['exportBtn', exportBtn.title],
        ['importMergeBtn', importMergeBtn.title],
        ['importReplaceBtn', importReplaceBtn.title],
      ] as const) {
        assertCleanPlayerCopy(tip, `chronicle live ${label} tooltip`);
        expect(tip).not.toMatch(ENG_STAT_RE);
        expect(tip).not.toMatch(FALSE_OPTION_B_HP_RE);
        expect(tip).not.toContain('三选一');
        expect(tip).not.toContain('地牢');
        expect(tip).not.toContain('NCBK1');
      }
    } finally {
      modal.destroy();
    }
  });

  it('switches backup tooltips & aria-labels cleanly across live <-> preview toggles and unavailable handlers', () => {
    activeDom = installFakeDom();
    const modal = mountChronicleModal(activeDom.host as unknown as HTMLElement, {
      onExportBackup: () => ({ ok: true, code: 'NC1-0123456789abcdef-AAAA' }),
      onImportBackup: (_code, mode) => ({ ok: true, mode }),
    });
    const summary = buildFreshChronicleSummary();
    try {
      const backupInput = activeDom.host.findByClass('nc-chronicle-backup-input')!;
      const exportBtn = activeDom.host.findByClass('nc-chronicle-export-btn')!;
      const importMergeBtn = activeDom.host.findByClass('nc-chronicle-import-merge-btn')!;
      const importReplaceBtn = activeDom.host.findByClass('nc-chronicle-import-replace-btn')!;

      const expectedPreviewInputTip =
        '预览模式已锁定备份码输入框，切换正式存档后可导出或粘贴 NC1 跨设备备份码。';
      const expectedPreviewExportTip =
        '预览模式已禁用导出；切换正式存档后可生成带校验的 NC1 跨设备备份码。';
      const expectedPreviewMergeTip =
        '预览模式已禁用导入；切换正式存档后可粘贴 NC1 备份码安全合并进度。';
      const expectedPreviewReplaceTip =
        '预览模式已禁用导入；切换正式存档后可粘贴 NC1 备份码覆盖当前档案。';

      // Open live -> toggle to preview
      modal.open(summary, { isPreview: false });
      modal.update(summary, { isPreview: true });

      expect(backupInput.title).toBe(expectedPreviewInputTip);
      expect(backupInput.getAttribute('aria-label')).toBe('跨设备备份码输入框');
      expect(exportBtn.title).toBe(expectedPreviewExportTip);
      expect(exportBtn.getAttribute('aria-label')).toBe(expectedPreviewExportTip);
      expect(importMergeBtn.title).toBe(expectedPreviewMergeTip);
      expect(importMergeBtn.getAttribute('aria-label')).toBe(expectedPreviewMergeTip);
      expect(importReplaceBtn.title).toBe(expectedPreviewReplaceTip);
      expect(importReplaceBtn.getAttribute('aria-label')).toBe(expectedPreviewReplaceTip);

      for (const tip of [
        backupInput.title,
        exportBtn.title,
        importMergeBtn.title,
        importReplaceBtn.title,
      ]) {
        assertCleanPlayerCopy(tip, 'chronicle preview tooltip');
        expect(tip).not.toContain('NCBK1');
        expect(tip).not.toMatch(ENG_STAT_RE);
      }

      // Toggle preview -> live
      modal.update(summary, { isPreview: false });
      expect(backupInput.title).toContain('按 Esc 退出输入焦点');
      expect(backupInput.getAttribute('aria-label')).toBe('跨设备备份码输入框');
      expect(exportBtn.title).toContain('生成并尝试复制');
      expect(exportBtn.getAttribute('aria-label')).toBe(exportBtn.title);
      expect(importMergeBtn.title).toContain('安全合并导入');
      expect(importMergeBtn.getAttribute('aria-label')).toBe(importMergeBtn.title);
      expect(importReplaceBtn.title).toContain('完全覆盖导入');
      expect(importReplaceBtn.getAttribute('aria-label')).toBe(importReplaceBtn.title);
    } finally {
      modal.destroy();
    }

    // Missing onExportBackup / onImportBackup handlers
    const noHandlerModal = mountChronicleModal(activeDom.host as unknown as HTMLElement, {});
    try {
      const backupInput = activeDom.host.findByClass('nc-chronicle-backup-input')!;
      const exportBtn = activeDom.host.findByClass('nc-chronicle-export-btn')!;
      const importMergeBtn = activeDom.host.findByClass('nc-chronicle-import-merge-btn')!;
      const importReplaceBtn = activeDom.host.findByClass('nc-chronicle-import-replace-btn')!;

      noHandlerModal.open(summary, { isPreview: false });
      expect(exportBtn.disabled).toBe(true);
      expect(exportBtn.title).toBe('当前未接入跨设备备份导出功能。');
      expect(exportBtn.getAttribute('aria-label')).toBe('当前未接入跨设备备份导出功能。');
      expect(importMergeBtn.disabled).toBe(true);
      expect(importMergeBtn.title).toBe('当前未接入跨设备备份导入功能。');
      expect(importMergeBtn.getAttribute('aria-label')).toBe('当前未接入跨设备备份导入功能。');
      expect(importReplaceBtn.disabled).toBe(true);
      expect(importReplaceBtn.title).toBe('当前未接入跨设备备份导入功能。');
      expect(importReplaceBtn.getAttribute('aria-label')).toBe('当前未接入跨设备备份导入功能。');
      expect(backupInput.title).toContain('NC1');
      assertCleanPlayerCopy(exportBtn.title, 'chronicle no-export tooltip');
      assertCleanPlayerCopy(importMergeBtn.title, 'chronicle no-import-merge tooltip');
      assertCleanPlayerCopy(importReplaceBtn.title, 'chronicle no-import-replace tooltip');

      // Preview mode takes precedence over missing handlers
      noHandlerModal.update(summary, { isPreview: true });
      expect(exportBtn.title).toContain('预览模式已禁用导出');
      expect(importMergeBtn.title).toContain('预览模式已禁用导入');
      expect(importReplaceBtn.title).toContain('预览模式已禁用导入');
    } finally {
      noHandlerModal.destroy();
    }
  });

  it('preserves strictly 0 DOM writes on closed update(isPreview), steady-frame open update(), and summary-only update with unchanged isPreview', () => {
    activeDom = installFakeDom();
    const modal = mountChronicleModal(activeDom.host as unknown as HTMLElement, {
      onExportBackup: () => ({ ok: true, code: 'NC1-0123456789abcdef-AAAA' }),
      onImportBackup: (_code, mode) => ({ ok: true, mode }),
    });
    const summary = buildFreshChronicleSummary();
    try {
      const closeBtn = activeDom.host.findByClass('nc-chronicle-close-btn')!;
      const backupInput = activeDom.host.findByClass('nc-chronicle-backup-input')!;
      const exportBtn = activeDom.host.findByClass('nc-chronicle-export-btn')!;
      const importMergeBtn = activeDom.host.findByClass('nc-chronicle-import-merge-btn')!;
      const importReplaceBtn = activeDom.host.findByClass('nc-chronicle-import-replace-btn')!;

      // 1. Closed-state update(summary, { isPreview: true }) -> 0 DOM writes
      activeDom.host.resetWriteStatsDeep();
      modal.update(summary, { isPreview: true });
      expect(activeDom.host.totalWritesDeep()).toBe(0);

      // 2. Open live -> steady-frame identical update() -> 0 DOM writes
      modal.open(summary, { isPreview: false });
      activeDom.host.resetWriteStatsDeep();
      modal.update(summary, { isPreview: false });
      expect(activeDom.host.totalWritesDeep()).toBe(0);

      // 3. Summary changes while isPreview stays false -> 0 DOM writes on closeBtn & all 4 backup controls
      activeDom.host.resetWriteStatsDeep();
      modal.update({ ...summary, totalRuns: summary.totalRuns + 1 }, { isPreview: false });
      expect(closeBtn.totalWritesDeep()).toBe(0);
      expect(backupInput.totalWritesDeep()).toBe(0);
      expect(exportBtn.totalWritesDeep()).toBe(0);
      expect(importMergeBtn.totalWritesDeep()).toBe(0);
      expect(importReplaceBtn.totalWritesDeep()).toBe(0);

      // 4. Open preview -> steady-frame identical update() -> 0 DOM writes
      modal.update(summary, { isPreview: true });
      activeDom.host.resetWriteStatsDeep();
      modal.update(summary, { isPreview: true });
      expect(activeDom.host.totalWritesDeep()).toBe(0);
    } finally {
      modal.destroy();
    }
  });

  it('survives minimal mock DOM elements lacking setAttribute, removeAttribute, and classList without throwing', () => {
    activeDom = installFakeDom();
    const origCreate = (
      globalThis.document as unknown as { createElement: (tag: string) => FakeElement }
    ).createElement;
    (
      globalThis.document as unknown as { createElement: (tag: string) => FakeElement }
    ).createElement = (tag: string) => {
      const el = origCreate(tag);
      Object.defineProperty(el, 'setAttribute', { value: undefined, configurable: true, writable: true });
      Object.defineProperty(el, 'removeAttribute', { value: undefined, configurable: true, writable: true });
      Object.defineProperty(el, 'classList', { value: undefined, configurable: true, writable: true });
      Object.defineProperty(el, 'title', { value: undefined, configurable: true, writable: true });
      return el;
    };

    let modal!: ReturnType<typeof mountChronicleModal>;
    expect(() => {
      modal = mountChronicleModal(activeDom!.host as unknown as HTMLElement, {
        onExportBackup: () => ({ ok: true, code: 'NC1-0123456789abcdef-AAAA' }),
        onImportBackup: (_code, mode) => ({ ok: true, mode }),
      });
    }).not.toThrow();

    try {
      const summary = buildFreshChronicleSummary();
      const report3 = buildFunnelReportWithFirstNSteps(3);

      expect(() => {
        modal.open(summary, { isPreview: false, onboardingFunnel: report3 });
        modal.update(summary, { isPreview: true, onboardingFunnel: null });
        modal.update(summary, { isPreview: false, onboardingFunnel: report3 });
        modal.close();
        modal.open(summary, { isPreview: true });
      }).not.toThrow();

      const findByCls = (token: string): FakeElement =>
        activeDom!.host.findAll((el) => el.className.split(/\s+/).includes(token))[0]!;
      expect(findByCls('nc-chronicle-close-btn').title).toContain('[Esc]');
      expect(findByCls('nc-chronicle-backup-input').title).toContain('预览模式');
      expect(findByCls('nc-chronicle-export-btn').title).toContain('预览模式');
      expect(findByCls('nc-chronicle-import-merge-btn').title).toContain('预览模式');
      expect(findByCls('nc-chronicle-import-replace-btn').title).toContain('预览模式');
    } finally {
      expect(() => modal.destroy()).not.toThrow();
    }
  });
});
