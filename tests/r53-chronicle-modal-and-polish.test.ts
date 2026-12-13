import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { VIEWPORT } from '../src/render/coords';
import {
  summarizeMetaChronicle,
  type MetaBackupExportResult,
  type MetaBackupImportErrorReason,
  type MetaBackupImportMode,
  type MetaChronicleSummary,
} from '../src/save/chronicle';
import { createDefaultMetaProgress } from '../src/save/progression';
import { mountAltarOfferModal, type AltarOfferModalView } from '../src/ui/altarOfferModal';
import {
  mountChronicleModal,
  type ChronicleImportCallbackResult,
} from '../src/ui/chronicleModal';

// =============================================================================
// CSS Parsing & WCAG / CVD Contrast Helpers
// =============================================================================

type Rgb = readonly [number, number, number];

function readWorkspaceFile(relPath: string): string {
  return fs.readFileSync(path.resolve(__dirname, '..', relPath), 'utf8');
}

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function extractStandaloneRuleBlock(css: string, selector: string): string {
  const escaped = escapeRegExp(selector);
  const re = new RegExp(`(?:^|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`);
  return re.exec(css)?.[1] ?? '';
}

function extractMediaBlock(css: string, headerPattern: RegExp): string {
  const match = headerPattern.exec(css);
  if (!match || match.index === undefined) return '';
  const openBrace = css.indexOf('{', match.index);
  if (openBrace < 0) return '';
  let depth = 0;
  for (let i = openBrace; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(openBrace + 1, i);
    }
  }
  return '';
}

function extractAllMediaBlocks(
  css: string,
  headerPattern: RegExp,
): Array<{ readonly index: number; readonly body: string }> {
  const flags = headerPattern.flags.includes('g') ? headerPattern.flags : `${headerPattern.flags}g`;
  const re = new RegExp(headerPattern.source, flags);
  const out: Array<{ readonly index: number; readonly body: string }> = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(css)) !== null) {
    const openBrace = css.indexOf('{', match.index);
    if (openBrace < 0) continue;
    let depth = 0;
    for (let i = openBrace; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') {
        depth -= 1;
        if (depth === 0) {
          out.push({ index: match.index, body: css.slice(openBrace + 1, i) });
          break;
        }
      }
    }
  }
  return out;
}

function parseHexColor(hex: string): Rgb {
  const clean = hex.trim().replace(/^#/, '');
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

function resolveCssHexVar(css: string, varName: string): Rgb {
  const re = new RegExp(`${escapeRegExp(varName)}\\s*:\\s*(#[0-9a-fA-F]{6})`);
  const match = re.exec(css);
  expect(match, `Expected CSS variable ${varName} to resolve to 6-digit hex`).not.toBeNull();
  return parseHexColor(match![1]!);
}

function resolveCssColorDecl(css: string, declValue: string, backdrop: Rgb): Rgb {
  const trimmed = declValue.trim();
  const varMatch = /^var\(\s*(--nc-[a-z0-9-]+)\s*\)$/i.exec(trimmed);
  if (varMatch) {
    return resolveCssHexVar(css, varMatch[1]!);
  }
  const rgbaMatch =
    /^rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d*(?:\.\d+)?)\s*\)$/i.exec(trimmed);
  if (rgbaMatch) {
    const fg: Rgb = [
      Number.parseInt(rgbaMatch[1]!, 10),
      Number.parseInt(rgbaMatch[2]!, 10),
      Number.parseInt(rgbaMatch[3]!, 10),
    ];
    const alpha = Number.parseFloat(rgbaMatch[4]!);
    return [
      Math.round(fg[0] * alpha + backdrop[0] * (1 - alpha)),
      Math.round(fg[1] * alpha + backdrop[1] * (1 - alpha)),
      Math.round(fg[2] * alpha + backdrop[2] * (1 - alpha)),
    ];
  }
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) {
    return parseHexColor(trimmed);
  }
  throw new Error(`Unsupported CSS color value: ${declValue}`);
}

function linearizeChannel(c255: number): number {
  const s = c255 / 255;
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function delinearizeChannel(lin: number): number {
  const c = Math.max(0, Math.min(1, lin));
  const s = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  return Math.round(Math.max(0, Math.min(1, s)) * 255);
}

function relativeLuminance([r, g, b]: Rgb): number {
  return 0.2126 * linearizeChannel(r) + 0.7152 * linearizeChannel(g) + 0.0722 * linearizeChannel(b);
}

function contrastRatio(a: Rgb, b: Rgb): number {
  const l1 = relativeLuminance(a);
  const l2 = relativeLuminance(b);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

function simulateProtanopia([r, g, b]: Rgb): Rgb {
  const rl = linearizeChannel(r);
  const gl = linearizeChannel(g);
  const bl = linearizeChannel(b);
  return [
    delinearizeChannel(0.152286 * rl + 1.052583 * gl - 0.204868 * bl),
    delinearizeChannel(0.114503 * rl + 0.786281 * gl + 0.099216 * bl),
    delinearizeChannel(-0.003882 * rl - 0.048116 * gl + 1.051998 * bl),
  ];
}

function simulateDeuteranopia([r, g, b]: Rgb): Rgb {
  const rl = linearizeChannel(r);
  const gl = linearizeChannel(g);
  const bl = linearizeChannel(b);
  return [
    delinearizeChannel(0.367322 * rl + 0.860646 * gl - 0.227968 * bl),
    delinearizeChannel(0.280085 * rl + 0.672501 * gl + 0.047413 * bl),
    delinearizeChannel(-0.011820 * rl + 0.042940 * gl + 0.968881 * bl),
  ];
}

// =============================================================================
// Minimal Headless DOM Harness (supports textarea, clipboard, capture keydown)
// =============================================================================

interface ListenerEntry {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

class FakeElement {
  public readonly tagName: string;
  public id = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public readOnly = false;
  public type = '';
  public title = '';
  public value = '';
  public placeholder = '';
  public rows = 0;
  public tabIndex = -1;
  public isContentEditable = false;
  public selectedCount = 0;
  public parentNode: FakeElement | null = null;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners: ListenerEntry[] = [];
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
      this.className.split(/\s+/).filter(Boolean).includes(token),
    toggle: (token: string, force?: boolean): boolean => {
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
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(value: string) {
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

  public appendChild<T extends FakeElement>(child: T): T {
    if (child.parentNode !== null) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public removeChild(child: FakeElement): void {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of [...this.children]) this.removeChild(c);
    this._text = '';
    for (const n of nodes) this.appendChild(n);
  }

  public remove(): void {
    this.parentNode?.removeChild(this);
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name === 'id') this.id = value;
    if (name === 'placeholder') this.placeholder = value;
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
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

  public click(targetOverride?: FakeElement): void {
    const ev = {
      type: 'click',
      target: targetOverride ?? this,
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
    if (activeDoc) activeDoc.activeElement = this;
  }

  public blur(): void {
    if (activeDoc && activeDoc.activeElement === this) activeDoc.activeElement = null;
  }

  public select(): void {
    this.selectedCount += 1;
  }

  public contains(target: unknown): boolean {
    if (target === this) return true;
    return this.children.some((c) => c.contains(target));
  }

  public matches(selector: string): boolean {
    const sel = selector.trim();
    if (sel === '[role="dialog"]') return this.getAttribute('role') === 'dialog';
    if (sel === '[hidden]') return this.hidden === true;
    if (sel === 'button:not([disabled])') return this.tagName === 'BUTTON' && !this.disabled;
    if (sel === 'textarea:not([disabled])') return this.tagName === 'TEXTAREA' && !this.disabled;
    if (sel === 'input:not([disabled])') return this.tagName === 'INPUT' && !this.disabled;
    if (sel === 'select:not([disabled])') return this.tagName === 'SELECT' && !this.disabled;
    if (sel === '[tabindex]:not([tabindex="-1"])') return this.tabIndex >= 0;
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
  readonly dispatchWindowKeyDown: (partial: Partial<KeyboardEvent>) => {
    readonly defaultPrevented: boolean;
    readonly propagationStopped: boolean;
    readonly immediatePropagationStopped: boolean;
  };
  readonly setClipboard: (clipboard: { writeText?: (text: string) => unknown } | undefined) => void;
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

function installFakeDom(options?: {
  readonly omitHtmlElementGlobal?: boolean;
  readonly clipboard?: { writeText?: (text: string) => unknown };
}): InstalledDom {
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

  const navObj: { clipboard?: { writeText?: (text: string) => unknown } } = {};
  if (options?.clipboard !== undefined) {
    navObj.clipboard = options.clipboard;
  }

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
  Object.defineProperty(globalThis, 'navigator', { value: navObj, configurable: true, writable: true });

  return {
    host,
    doc,
    windowListeners,
    setClipboard(clipboard) {
      navObj.clipboard = clipboard;
    },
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

function buildSpeciesNameMap(): ReadonlyMap<string, string> {
  return new Map(CONTENT_PACK.species.map((s) => [s.id, s.name]));
}

function buildRichSummary(): MetaChronicleSummary {
  return {
    totalRuns: 6,
    totalVictories: 4,
    winRateBp: 6667, // floor(6667 / 100) === 66% strictly integer (NEVER 67% or 66.67%)
    bestFloor: 5,
    bestWinStreak: 3,
    currentBestStreak: 2,
    fastestVictoryTurns: 29,
    clearedDifficultyCount: 2,
    totalDifficultyCount: 3,
    difficulties: [
      {
        difficulty: 'standard',
        unlocked: true,
        cleared: true,
        runs: 3,
        victories: 2,
        winRateBp: 6667,
        currentStreak: 2,
        bestStreak: 2,
        bestFloor: 5,
        fastestVictoryTurns: 34,
      },
      {
        difficulty: 'ashen',
        unlocked: true,
        cleared: false,
        runs: 1,
        victories: 0,
        winRateBp: 0,
        currentStreak: 0,
        bestStreak: 0,
        bestFloor: 4,
        fastestVictoryTurns: null,
      },
      {
        difficulty: 'abyssal',
        unlocked: false,
        cleared: false,
        runs: 0,
        victories: 0,
        winRateBp: 0,
        currentStreak: 0,
        bestStreak: 0,
        bestFloor: 0,
        fastestVictoryTurns: null,
      },
    ],
    recentRuns: [
      {
        runNumber: 6,
        seed: 20261201,
        difficulty: 'standard',
        outcome: 'victory',
        maxFloor: 5,
        turns: 29,
        defeatedCount: 11,
        bondedCount: 3,
        partySpeciesIds: ['echo_eave', 'corrode_moss', 'ember_candle'],
        relicIds: ['relic_night_lantern'],
        finalFoeSpeciesId: 'corrode_abyss',
        recordedOrder: 60,
      },
      {
        runNumber: 5,
        seed: 20261130,
        difficulty: 'ashen',
        outcome: 'defeat',
        maxFloor: 4,
        turns: 22,
        defeatedCount: 7,
        bondedCount: 1,
        partySpeciesIds: ['echo_eave', 'unknown_legacy_beast'],
        relicIds: [],
        finalFoeSpeciesId: 'corrode_abyss',
        recordedOrder: 50,
      },
    ],
  };
}

// =============================================================================
// Task 1: Chronicle & NC1 Portable Backup Modal (src/ui/chronicleModal.ts)
// =============================================================================

describe('R53-A Task 1: Chronicle & NC1 Portable Backup Modal (夜行志与跨设备备份)', () => {
  it('mounts closed with ARIA dialog contract, renders fresh empty state & rich populated state with pure integer winRate, species lookup fallback, flat signature & focus restoration', () => {
    activeDom = installFakeDom();
    const opener = new FakeElement('button');
    activeDom.host.appendChild(opener);
    opener.focus();

    const onClose = vi.fn();
    const modal = mountChronicleModal(activeDom.host as unknown as HTMLElement, {
      onExportBackup: () => ({ ok: true, code: 'NC1-0123456789abcdef-AAAA' }),
      onImportBackup: (_code, mode) => ({ ok: true, mode }),
      onClose,
    });

    expect(modal.isOpen()).toBe(false);
    expect(modal.root).toBe(activeDom.host.findByClass('nc-chronicle-backdrop'));
    expect((modal.root as unknown as FakeElement).hidden).toBe(true);

    const dialog = activeDom.host.findByClass('nc-chronicle-card')!;
    expect(dialog.getAttribute('role')).toBe('dialog');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    const titleId = dialog.getAttribute('aria-labelledby');
    expect(titleId).toBeTruthy();
    expect(activeDom.host.findByClass('nc-chronicle-title')!.id).toBe(titleId);

    // Calling update(summary) while closed must NOT pop open the modal
    const freshSummary = summarizeMetaChronicle(createDefaultMetaProgress(CONTENT_PACK), CONTENT_PACK);
    modal.update(freshSummary);
    expect(modal.isOpen()).toBe(false);
    expect((modal.root as unknown as FakeElement).hidden).toBe(true);

    const stringifySpy = vi.spyOn(JSON, 'stringify');

    // Open with fresh empty summary
    modal.open(freshSummary);
    expect(modal.isOpen()).toBe(true);
    expect((modal.root as unknown as FakeElement).hidden).toBe(false);
    expect(stringifySpy).not.toHaveBeenCalled();

    // Header copy
    expect(activeDom.host.findByClass('nc-chronicle-eyebrow')!.textContent).toBe(
      '❖ 夜行档案 · 跨局记录',
    );
    expect(activeDom.host.findByClass('nc-chronicle-title')!.textContent).toBe(
      '夜行志与跨设备备份',
    );
    const closeBtn = activeDom.host.findByClass('nc-chronicle-close-btn')!;
    expect(closeBtn.textContent).toContain('[Esc] 关闭');
    expect(activeDom.doc.activeElement).toBe(closeBtn);

    // Overview strip: 4 compact tiles for fresh state
    const overviewTiles = activeDom.host.findAll((el) =>
      el.classList.contains('nc-chronicle-stat'),
    );
    expect(overviewTiles).toHaveLength(4);
    expect(overviewTiles[0]!.textContent).toContain('0 / 0 · 0%');
    expect(overviewTiles[1]!.textContent).toContain('第 0 层');
    expect(overviewTiles[2]!.textContent).toContain('0 连胜');
    expect(overviewTiles[3]!.textContent).toContain('尚无通关');

    // Empty runs state
    const emptyEl = activeDom.host.findByClass('nc-chronicle-empty');
    expect(emptyEl).not.toBeNull();
    expect(emptyEl!.textContent).toBe('尚无归档夜行记录，完成一局后将自动刻录。');

    // Update live with rich populated summary & speciesNameById map
    const speciesMap = buildSpeciesNameMap();
    const rich = buildRichSummary();
    modal.update(rich, { speciesNameById: speciesMap });
    expect(stringifySpy).not.toHaveBeenCalled();

    // Overview strip uses strict integer Math.floor(winRateBp / 100) -> 66% (never 66.67% or 67%)
    const richOverview = activeDom.host.findByClass('nc-chronicle-overview')!;
    expect(richOverview.textContent).toContain('4 / 6 · 66%');
    expect(richOverview.textContent).not.toContain('66.67%');
    expect(richOverview.textContent).not.toContain('67%');
    expect(richOverview.textContent).toContain('第 5 层');
    expect(richOverview.textContent).toContain('3 连胜');
    expect(richOverview.textContent).toContain('29 回合');

    // 3 equal Difficulty Mastery cards
    const diffCards = activeDom.host.findAll((el) =>
      el.classList.contains('nc-chronicle-diff-card'),
    );
    expect(diffCards).toHaveLength(3);
    expect(diffCards[0]!.textContent).toContain('常规夜行');
    expect(diffCards[0]!.textContent).toContain('✓ 已通关');
    expect(diffCards[0]!.textContent).toContain('66%');
    expect(diffCards[0]!.textContent).toContain('2/3');
    expect(diffCards[0]!.textContent).toContain('2 连胜');
    expect(diffCards[0]!.textContent).toContain('34 回合');

    expect(diffCards[1]!.textContent).toContain('灰烬深夜');
    expect(diffCards[1]!.textContent).toContain('已解锁');
    expect(diffCards[1]!.textContent).toContain('0%');
    expect(diffCards[1]!.textContent).toContain('尚无通关');

    expect(diffCards[2]!.textContent).toContain('渊夜试炼');
    expect(diffCards[2]!.textContent).toContain('未解锁');

    // Recent runs ledger rows
    const runRows = activeDom.host.findAll((el) => el.classList.contains('nc-chronicle-run-row'));
    expect(runRows).toHaveLength(2);
    expect(runRows[0]!.textContent).toContain('凯旋');
    expect(runRows[0]!.textContent).toContain('常规夜行');
    expect(runRows[0]!.textContent).toContain('第 5/5 层');
    expect(runRows[0]!.textContent).toContain('29 回合');
    expect(runRows[0]!.textContent).toContain('胜 11 战');
    expect(runRows[0]!.textContent).toContain('新契 +3');
    expect(runRows[0]!.textContent).toContain(speciesMap.get('echo_eave')!);
    expect(runRows[0]!.textContent).toContain(speciesMap.get('corrode_moss')!);

    expect(runRows[1]!.textContent).toContain('止步');
    expect(runRows[1]!.textContent).toContain('灰烬深夜');
    expect(runRows[1]!.textContent).toContain('第 4/5 层');
    expect(runRows[1]!.textContent).toContain('22 回合');
    expect(runRows[1]!.textContent).toContain('胜 7 战');
    expect(runRows[1]!.textContent).toContain('新契 +1');
    // Unmapped species falls back cleanly to raw ID
    expect(runRows[1]!.textContent).toContain('unknown_legacy_beast');
    // Defeat row shows resolved final foe / cause
    expect(runRows[1]!.textContent).toContain(speciesMap.get('corrode_abyss')!);

    // Identical signature skips DOM rebuild (preserves exact run row node reference)
    const firstRowBefore = runRows[0];
    modal.update({ ...rich, difficulties: [...rich.difficulties], recentRuns: [...rich.recentRuns] }, { speciesNameById: speciesMap });
    expect(activeDom.host.findAll((el) => el.classList.contains('nc-chronicle-run-row'))[0]).toBe(
      firstRowBefore,
    );
    expect(stringifySpy).not.toHaveBeenCalled();

    // Zero forbidden terms across entire dialog
    expect(findForbiddenTerm(dialog.textContent)).toBeNull();

    // Close button closes modal, restores focus, and invokes onClose
    closeBtn.click();
    expect(modal.isOpen()).toBe(false);
    expect((modal.root as unknown as FakeElement).hidden).toBe(true);
    expect(activeDom.doc.activeElement).toBe(opener);
    expect(onClose).toHaveBeenCalledTimes(1);

    // Reopen then close silently via update(null) without double-firing onClose
    modal.open(rich, { speciesNameById: speciesMap });
    expect(modal.isOpen()).toBe(true);
    modal.update(null);
    expect(modal.isOpen()).toBe(false);
    expect(activeDom.doc.activeElement).toBe(opener);
    expect(onClose).toHaveBeenCalledTimes(1);

    modal.destroy();
    expect(activeDom.host.findByClass('nc-chronicle-backdrop')).toBeNull();
  });

  it('handles NC1 export/clipboard success & fallback, merge/replace import flows, all error reasons, and preview mode lockouts', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    activeDom = installFakeDom({ clipboard: { writeText } });

    let exportResult: MetaBackupExportResult = {
      ok: true,
      code: 'NC1-1234567890abcdef-eyJ2IjoxfQ',
    };
    const importCalls: Array<{ readonly code: string; readonly mode: MetaBackupImportMode }> = [];
    let nextImportResult: ChronicleImportCallbackResult = { ok: true, mode: 'merge' };

    const modal = mountChronicleModal(activeDom.host as unknown as HTMLElement, {
      onExportBackup: () => exportResult,
      onImportBackup: (code, mode) => {
        importCalls.push({ code, mode });
        return nextImportResult;
      },
    });

    const rich = buildRichSummary();

    // 1. Preview mode disables export/import controls and renders crisp preview notice
    modal.open(rich, { isPreview: true });
    const exportBtn = activeDom.host.findByClass('nc-chronicle-export-btn')!;
    const mergeBtn = activeDom.host.findByClass('nc-chronicle-import-merge-btn')!;
    const replaceBtn = activeDom.host.findByClass('nc-chronicle-import-replace-btn')!;
    const textarea = activeDom.host.findByClass('nc-chronicle-backup-input')!;
    const statusEl = activeDom.host.findByClass('nc-chronicle-backup-status')!;
    const previewNotice = activeDom.host.findByClass('nc-chronicle-preview-notice')!;

    expect(exportBtn.dataset.action).toBe('export-backup');
    expect(exportBtn.disabled).toBe(true);
    expect(mergeBtn.disabled).toBe(true);
    expect(replaceBtn.disabled).toBe(true);
    expect(textarea.disabled).toBe(true);
    expect(previewNotice.hidden).toBe(false);
    expect(statusEl.getAttribute('role')).toBe('status');

    // 2. Live mode enables controls
    modal.update(rich, { isPreview: false });
    expect(exportBtn.disabled).toBe(false);
    expect(mergeBtn.disabled).toBe(false);
    expect(replaceBtn.disabled).toBe(false);
    expect(textarea.disabled).toBe(false);
    expect(previewNotice.hidden).toBe(true);

    // 3. Export with working clipboard -> populates textarea and confirms clipboard copy
    exportBtn.click();
    await Promise.resolve();
    await Promise.resolve();
    expect(textarea.value).toBe('NC1-1234567890abcdef-eyJ2IjoxfQ');
    expect(writeText).toHaveBeenCalledWith('NC1-1234567890abcdef-eyJ2IjoxfQ');
    expect(statusEl.textContent).toBe('已生成 NC1 备份码（已复制至剪贴板）');

    // 4. Export when clipboard rejects -> manual copy fallback with zero unhandled rejections
    activeDom.setClipboard({
      writeText: vi.fn().mockRejectedValue(new Error('ClipboardDenied')),
    });
    exportBtn.click();
    await Promise.resolve();
    await Promise.resolve();
    expect(statusEl.textContent).toBe('已生成 NC1 备份码，请手动全选复制');

    // 5. Export when clipboard throws synchronously or is unavailable -> immediate manual copy fallback
    activeDom.setClipboard({
      writeText: () => {
        throw new Error('SyncClipboardError');
      },
    });
    exportBtn.click();
    expect(statusEl.textContent).toBe('已生成 NC1 备份码，请手动全选复制');

    activeDom.setClipboard(undefined);
    exportBtn.click();
    expect(statusEl.textContent).toBe('已生成 NC1 备份码，请手动全选复制');

    // 6. Export error reasons
    for (const reason of ['oversized', 'invalid_meta'] as const) {
      exportResult = { ok: false, reason };
      exportBtn.click();
      expect(statusEl.textContent).toContain('导出失败');
      expect(findForbiddenTerm(statusEl.textContent)).toBeNull();
    }

    // 7. Empty input validation blocks callback and reports localized error
    textarea.value = '   \n\t  ';
    mergeBtn.click();
    expect(importCalls).toEqual([]);
    expect(statusEl.textContent).toContain('粘贴');

    // 8. Merge & Replace success flows trim whitespace and pass exact mode
    textarea.value = '  NC1-1234567890abcdef-eyJ2IjoxfQ \n ';
    nextImportResult = { ok: true, mode: 'merge' };
    mergeBtn.click();
    expect(importCalls[0]).toEqual({
      code: 'NC1-1234567890abcdef-eyJ2IjoxfQ',
      mode: 'merge',
    });
    expect(statusEl.textContent).toContain('合并导入');

    nextImportResult = { ok: true, mode: 'replace' };
    replaceBtn.click();
    expect(importCalls[1]).toEqual({
      code: 'NC1-1234567890abcdef-eyJ2IjoxfQ',
      mode: 'replace',
    });
    expect(statusEl.textContent).toContain('覆盖导入');

    // 9. Every MetaBackupImportErrorReason + storage reasons yields distinct crisp localized error
    const errorReasons: readonly (
      | MetaBackupImportErrorReason
      | 'storage_unavailable'
      | 'existing_meta_unreadable'
      | 'quota_or_write_error'
    )[] = [
      'oversized',
      'invalid_format',
      'unsupported_version',
      'checksum_mismatch',
      'invalid_payload',
      'invalid_meta',
      'storage_unavailable',
      'existing_meta_unreadable',
      'quota_or_write_error',
    ];
    const seenMessages = new Set<string>();
    for (const reason of errorReasons) {
      nextImportResult = { ok: false, reason };
      mergeBtn.click();
      expect(statusEl.textContent.length, `Missing error message for ${reason}`).toBeGreaterThan(6);
      expect(statusEl.textContent, `Reason ${reason} should report failure`).toContain('导入失败');
      expect(findForbiddenTerm(statusEl.textContent)).toBeNull();
      seenMessages.add(statusEl.textContent);
    }
    expect(seenMessages.size).toBe(errorReasons.length);

    modal.destroy();
  });

  it('enforces capture-phase Escape/Tab/Shift+Tab trap, respects editable textarea/input focus, defaultPrevented, repeat, IME isComposing, higher dialog, headless safety & clean destroy()', () => {
    activeDom = installFakeDom({ omitHtmlElementGlobal: true });
    const opener = new FakeElement('button');
    activeDom.host.appendChild(opener);
    opener.focus();

    const onClose = vi.fn();
    const modal = mountChronicleModal(activeDom.host as unknown as HTMLElement, {
      onExportBackup: () => ({ ok: true, code: 'NC1-0123456789abcdef-AAAA' }),
      onImportBackup: (_code, mode) => ({ ok: true, mode }),
      onClose,
    });

    const downstreamSpy = vi.fn();
    window.addEventListener('keydown', downstreamSpy, true);

    modal.open(buildRichSummary());
    const backdrop = activeDom.host.findByClass('nc-chronicle-backdrop')!;
    const dialog = activeDom.host.findByClass('nc-chronicle-card')!;
    const closeBtn = activeDom.host.findByClass('nc-chronicle-close-btn')!;
    const textarea = activeDom.host.findByClass('nc-chronicle-backup-input')!;
    const replaceBtn = activeDom.host.findByClass('nc-chronicle-import-replace-btn')!;

    // 1. Respects defaultPrevented, IME isComposing, modifiers, and repeat on Escape
    const prePrevented = activeDom.dispatchWindowKeyDown({
      code: 'Escape',
      key: 'Escape',
      defaultPrevented: true,
    });
    expect(prePrevented.immediatePropagationStopped).toBe(false);
    expect(modal.isOpen()).toBe(true);

    activeDom.dispatchWindowKeyDown({ code: 'Escape', key: 'Escape', isComposing: true });
    activeDom.dispatchWindowKeyDown({ code: 'Escape', key: 'Escape', ctrlKey: true });
    activeDom.dispatchWindowKeyDown({ code: 'Escape', key: 'Escape', metaKey: true });
    activeDom.dispatchWindowKeyDown({ code: 'Escape', key: 'Escape', altKey: true });
    expect(modal.isOpen()).toBe(true);

    const repeatEsc = activeDom.dispatchWindowKeyDown({
      code: 'Escape',
      key: 'Escape',
      repeat: true,
    });
    expect(repeatEsc).toEqual({
      defaultPrevented: true,
      propagationStopped: true,
      immediatePropagationStopped: true,
    });
    expect(modal.isOpen()).toBe(true);

    // 2. Respects external editable input target & higher open dialog
    const extInput = new FakeElement('input');
    activeDom.host.appendChild(extInput);
    activeDom.dispatchWindowKeyDown({
      code: 'Escape',
      key: 'Escape',
      target: extInput as unknown as EventTarget,
    });
    expect(modal.isOpen()).toBe(true);

    const higherDialog = new FakeElement('section');
    higherDialog.setAttribute('role', 'dialog');
    activeDom.host.appendChild(higherDialog);
    activeDom.dispatchWindowKeyDown({ code: 'Escape', key: 'Escape' });
    expect(modal.isOpen()).toBe(true);
    higherDialog.hidden = true;

    // 3. Respects internal <textarea> focus on Escape: stays open on first Escape (shifts focus out of textarea), closes on next Escape
    textarea.focus();
    const escInTextarea = activeDom.dispatchWindowKeyDown({
      code: 'Escape',
      key: 'Escape',
      target: textarea as unknown as EventTarget,
    });
    expect(escInTextarea.propagationStopped).toBe(true);
    expect(modal.isOpen()).toBe(true);
    expect(activeDom.doc.activeElement).toBe(closeBtn);

    // 4. Tab / Shift+Tab focus trap stops immediate propagation on BOTH wrapping and non-wrapping Tab
    downstreamSpy.mockClear();
    closeBtn.focus();
    const nonWrapTab = activeDom.dispatchWindowKeyDown({
      code: 'Tab',
      key: 'Tab',
      shiftKey: false,
    });
    expect(nonWrapTab.defaultPrevented).toBe(false);
    expect(nonWrapTab.propagationStopped).toBe(true);
    expect(nonWrapTab.immediatePropagationStopped).toBe(true);
    expect(downstreamSpy).not.toHaveBeenCalled();

    replaceBtn.focus();
    const wrapFwd = activeDom.dispatchWindowKeyDown({
      code: 'Tab',
      key: 'Tab',
      shiftKey: false,
    });
    expect(wrapFwd).toEqual({
      defaultPrevented: true,
      propagationStopped: true,
      immediatePropagationStopped: true,
    });
    expect(activeDom.doc.activeElement).toBe(closeBtn);

    const wrapBack = activeDom.dispatchWindowKeyDown({
      code: 'Tab',
      key: 'Tab',
      shiftKey: true,
    });
    expect(wrapBack).toEqual({
      defaultPrevented: true,
      propagationStopped: true,
      immediatePropagationStopped: true,
    });
    expect(activeDom.doc.activeElement).toBe(replaceBtn);

    // 5. Clicking inside dialog does NOT close; clicking backdrop DOES close
    backdrop.click(dialog);
    expect(modal.isOpen()).toBe(true);
    backdrop.click(backdrop);
    expect(modal.isOpen()).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(activeDom.doc.activeElement).toBe(opener);

    // 6. Reopen and close via Escape from non-editable button
    modal.open(buildRichSummary());
    closeBtn.focus();
    const cleanEsc = activeDom.dispatchWindowKeyDown({ code: 'Escape', key: 'Escape' });
    expect(cleanEsc).toEqual({
      defaultPrevented: true,
      propagationStopped: true,
      immediatePropagationStopped: true,
    });
    expect(modal.isOpen()).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(activeDom.doc.activeElement).toBe(opener);

    // 7. Reopen and destroy() cleans DOM, listeners, restores focus (without HTMLElement global) & is idempotent
    modal.open(buildRichSummary());
    modal.destroy();
    modal.destroy();
    expect(modal.isOpen()).toBe(false);
    expect(activeDom.host.findByClass('nc-chronicle-backdrop')).toBeNull();
    expect(activeDom.doc.activeElement).toBe(opener);
    activeDom.dispatchWindowKeyDown({ code: 'Escape', key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(2);
    window.removeEventListener('keydown', downstreamSpy, true);
  });
});

// =============================================================================
// Task 2: .nc-chronicle-* & .nc-basecamp-chronicle-btn CSS, CVD Contrast & Redlines
// =============================================================================

describe('R53-A Task 2: .nc-chronicle-* & .nc-basecamp-chronicle-btn Styles, CVD Contrast & Redlines', () => {
  const REQUIRED_CHRONICLE_CLASSES = [
    '.nc-basecamp-chronicle-btn',
    '.nc-chronicle-backdrop',
    '.nc-chronicle-card',
    '.nc-chronicle-header',
    '.nc-chronicle-eyebrow',
    '.nc-chronicle-title',
    '.nc-chronicle-close-btn',
    '.nc-chronicle-overview',
    '.nc-chronicle-stat',
    '.nc-chronicle-diff-grid',
    '.nc-chronicle-diff-card',
    '.nc-chronicle-ledger',
    '.nc-chronicle-run-row',
    '.nc-chronicle-backup',
    '.nc-chronicle-backup-input',
    '.nc-chronicle-backup-actions',
    '.nc-chronicle-backup-status',
  ] as const;

  it('defines all required Chronicle CSS classes with 860px / calc(100vh - 34px) fit, scoped box-sizing/hidden/focus-visible, reduced-motion, responsive breakpoints, and strict redlines', () => {
    const rawCss = readWorkspaceFile('src/ui/styles.css');
    const css = stripComments(rawCss);

    for (const cls of REQUIRED_CHRONICLE_CLASSES) {
      expect(css, `Missing CSS selector ${cls}`).toContain(cls);
    }

    // Scoped box-sizing, hidden, base typography & focus-visible
    expect(css).toMatch(/\.nc-chronicle-backdrop\s*,\s*\.nc-chronicle-backdrop\s*\*/);
    expect(css).toContain('.nc-chronicle-backdrop [hidden]');
    expect(css).toMatch(/\.nc-chronicle-backup-input:focus-visible/);

    // Card dimensions fit 1280x720 cleanly
    const cardRule = extractStandaloneRuleBlock(css, '.nc-chronicle-card');
    expect(cardRule).toMatch(/max-width:\s*860px/);
    expect(cardRule).toMatch(/max-height:\s*calc\(\s*100%\s*-\s*20px\s*\)/);
    expect(cardRule).toMatch(/overflow-y:\s*auto/);

    // Backdrop: above Base Camp (65), zero blur
    const backdropRule = extractStandaloneRuleBlock(css, '.nc-chronicle-backdrop');
    const zMatch = /z-index:\s*(\d+)/.exec(backdropRule);
    expect(Number.parseInt(zMatch?.[1] ?? '0', 10)).toBeGreaterThan(65);
    expect(backdropRule).not.toMatch(/backdrop-filter/i);

    // 4-tile overview strip & 3-card difficulty grid
    const overviewRule = extractStandaloneRuleBlock(css, '.nc-chronicle-overview');
    expect(overviewRule).toMatch(/grid-template-columns:\s*repeat\(\s*4\s*,\s*minmax\(\s*0\s*,\s*1fr\s*\)\s*\)/);

    const diffGridRule = extractStandaloneRuleBlock(css, '.nc-chronicle-diff-grid');
    expect(diffGridRule).toMatch(/grid-template-columns:\s*repeat\(\s*3\s*,\s*minmax\(\s*0\s*,\s*1fr\s*\)\s*\)/);

    // Responsive coverage & exact cascade invariants
    const block780 = extractMediaBlock(css, /@media\s*\(\s*max-height:\s*780px\s*\)/);
    expect(block780).toContain('.nc-chronicle-card');

    const block1080 = extractMediaBlock(
      css,
      /@media\s*\(\s*min-width:\s*1680px\s*\)\s*and\s*\(\s*min-height:\s*940px\s*\)/,
    );
    expect(block1080).toContain('.nc-chronicle-card');

    const blocks1120 = extractAllMediaBlocks(
      css,
      /@media\s*\(\s*max-width:\s*1120px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)/,
    );
    const trailing1120 = blocks1120[blocks1120.length - 1]?.body ?? '';
    expect(trailing1120).toContain('.nc-chronicle-card');
    expect(trailing1120.indexOf('.nc-codex-search-input')).toBeLessThan(
      trailing1120.indexOf('.nc-chronicle-card'),
    );

    // Reduced-motion coverage
    expect(css).toContain('[data-nc-motion="reduced"] .nc-chronicle-card');

    // Global CSS redlines
    expect(css).not.toMatch(/backdrop-filter:\s*blur\s*\(/i);
    expect(css).not.toMatch(/-webkit-backdrop-filter\s*:/i);
    expect(css).not.toMatch(/#(?:000000|ffffff)\b/i);
    expect(css).not.toMatch(/#(?:000|fff)(?![0-9a-f])/i);
    expect(
      css.match(/transition:[^;]*\b(?:width|height|top|left|right|bottom|margin|padding)\b/gi),
    ).toBeNull();

    for (const m of css.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/gi)) {
      expect(Number.parseFloat(m[1] ?? '0')).toBeGreaterThanOrEqual(VIEWPORT.minFontPx);
    }

    const definedVars = new Set(Array.from(css.matchAll(/(--nc-[a-z0-9-]+)\s*:/gi), (m) => m[1]));
    for (const m of css.matchAll(/var\(\s*(--nc-[a-z0-9-]+)\s*[,)]/gi)) {
      expect(definedVars.has(m[1]!), `Undefined CSS var ${m[1]}`).toBe(true);
    }

    // Balanced braces
    let depth = 0;
    for (let i = 0; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') depth -= 1;
      expect(depth, `Unmatched closing brace at offset ${i}`).toBeGreaterThanOrEqual(0);
    }
    expect(depth, 'Unclosed opening brace in styles.css').toBe(0);

    // Media query ordering invariants: 780px < 660px and exact .nc-codex-search-input first-rule order
    const lastH780 = css.lastIndexOf('@media (max-height: 780px)');
    const firstH660 = css.indexOf('@media (max-height: 660px)');
    expect(lastH780).toBeGreaterThan(-1);
    expect(firstH660).toBeGreaterThan(lastH780);

    const idx1440 = rawCss.search(
      /@media\s*\(\s*max-width:\s*1440px\s*\)\s*,\s*\(\s*max-height:\s*780px\s*\)/,
    );
    const idx1120Search = rawCss.indexOf(
      '@media (max-width: 1120px), (max-height: 680px) {\n  .nc-codex-search-input',
    );
    expect(idx1440).toBeGreaterThan(-1);
    expect(idx1120Search).toBeGreaterThan(idx1440);
  });

  it('meets WCAG AA >= 4.5:1 text and >= 3.0:1 UI contrast across Normal, Protanopia & Deuteranopia for Chronicle surfaces and .nc-basecamp-chronicle-btn', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));
    const bgInk = resolveCssHexVar(css, '--nc-ink-deep');
    const bgPanel = resolveCssHexVar(css, '--nc-bg-panel');

    for (const varName of [
      '--nc-text-primary',
      '--nc-text-secondary',
      '--nc-amber-bright',
      '--nc-jade-bright',
      '--nc-danger-coral',
    ] as const) {
      const fg = resolveCssHexVar(css, varName);
      for (const surface of [bgInk, bgPanel]) {
        expect(contrastRatio(fg, surface), `${varName} normal`).toBeGreaterThanOrEqual(4.5);
        expect(
          contrastRatio(simulateProtanopia(fg), simulateProtanopia(surface)),
          `${varName} protanopia`,
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          contrastRatio(simulateDeuteranopia(fg), simulateDeuteranopia(surface)),
          `${varName} deuteranopia`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }

    const btnRule = extractStandaloneRuleBlock(css, '.nc-basecamp-chronicle-btn');
    const borderDecl = /border-color:\s*([^;]+);/.exec(btnRule)?.[1] ?? 'var(--nc-ally-teal)';
    const effBorder = resolveCssColorDecl(css, borderDecl, bgPanel);
    expect(contrastRatio(effBorder, bgPanel)).toBeGreaterThanOrEqual(3.0);
    expect(
      contrastRatio(simulateProtanopia(effBorder), simulateProtanopia(bgPanel)),
    ).toBeGreaterThanOrEqual(3.0);
    expect(
      contrastRatio(simulateDeuteranopia(effBorder), simulateDeuteranopia(bgPanel)),
    ).toBeGreaterThanOrEqual(3.0);
  });
});

// =============================================================================
// Task 3: Visual Polish Items #1 (Altar Leave Card Density) & #2 (1080p Telemetry Crispness)
// =============================================================================

describe('R53-A Task 3: Visual Polish #1 (Altar Leave Card) & #2 (1080p Telemetry Chip Crispness)', () => {
  it('Polish #1: adds balanced second context note inside Altar [2] 暂离保留 downside box without breaking 5-slot cadence', () => {
    activeDom = installFakeDom();
    const modal = mountAltarOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });
    const offer: AltarOfferModalView = {
      altarId: 'altar_f2_balance',
      floor: 2,
      kind: 'vitality_pact',
      hpCostPct: 20,
      livingCount: 2,
      totalHpSacrificed: 30,
      anyClampedToOneHp: false,
      memberPreviews: [
        { name: '檐鸣兽', currentHp: 78, maxHp: 78, hpLoss: 15, hpAfter: 63 },
        { name: '苔蚀兽', currentHp: 83, maxHp: 83, hpLoss: 15, hpAfter: 68 },
      ],
      blessingHeadline: '存活全队最大气血 +15% 且攻击 +2',
      blessingDetail: '立契后立即按新增气血上限的一半回复气血。',
      fallbackNote: null,
    };
    modal.update(offer);

    const leaveCard = activeDom.host.findByClass('nc-altar-option--leave')!;
    const leaveDownside = leaveCard.findByClass('nc-altar-downside--leave')!;
    expect(leaveDownside.textContent).toContain('▼ 权衡');
    expect(leaveDownside.textContent).toContain(
      '暂不启封本座血契古坛，稍后重返此格可按 [E] 再次抉择。',
    );
    expect(leaveDownside.textContent).toContain(
      '当前存活全员气血保持不变，可先探图补血或整备后再折返立契。',
    );
    expect(findForbiddenTerm(leaveCard.textContent)).toBeNull();
    modal.destroy();
  });

  it('Polish #2: removes letter-spacing: -0.02em from >= 1440px and >= 1680px .nc-floor-telemetry > .nc-floor-chip while keeping padding: 1px 2px and gap: 4px 6px intact', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));

    const block1440 = extractMediaBlock(css, /@media\s*\(\s*min-width:\s*1440px\s*\)/);
    const chip1440 =
      /\.nc-floor-telemetry\s*>\s*\.nc-floor-chip\s*\{([^}]*)\}/.exec(block1440)?.[1] ?? '';
    expect(chip1440).toMatch(/padding:\s*1px\s+2px/);
    expect(chip1440).not.toMatch(/letter-spacing:\s*-0\.02em/);

    const block1080 = extractMediaBlock(
      css,
      /@media\s*\(\s*min-width:\s*1680px\s*\)\s*and\s*\(\s*min-height:\s*940px\s*\)/,
    );
    const telemetry1080 = /\.nc-floor-telemetry\s*\{([^}]*)\}/.exec(block1080)?.[1] ?? '';
    expect(telemetry1080).toMatch(/gap:\s*4px\s+6px/);

    const chip1080 =
      /\.nc-floor-telemetry\s*>\s*\.nc-floor-chip\s*\{([^}]*)\}/.exec(block1080)?.[1] ?? '';
    expect(chip1080).toMatch(/padding:\s*1px\s+2px/);
    expect(chip1080).not.toMatch(/letter-spacing:\s*-0\.02em/);
  });

  it('[R53-Audit P1-2 & P2-2] keeps .nc-chronicle-import-replace-btn:hover WCAG AA >= 4.5:1 across Normal/Protanopia/Deuteranopia with coral border & covers .nc-chronicle-backdrop active btn in OS prefers-reduced-motion', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));
    const panelBg = resolveCssHexVar(css, '--nc-bg-panel');

    // P1-2: Explicit hover rule for .nc-chronicle-import-replace-btn:hover:not(:disabled)
    const replaceHoverMatch =
      /\.nc-chronicle-import-replace-btn:hover:not\(:disabled\)\s*\{([^}]*)\}/.exec(css);
    expect(
      replaceHoverMatch,
      'Must define .nc-chronicle-import-replace-btn:hover:not(:disabled) so coral button does not fall back to amber/slate hover with 3.84:1 Protanopia contrast',
    ).not.toBeNull();
    const replaceHoverBody = replaceHoverMatch![1] ?? '';
    expect(replaceHoverBody).toMatch(/border-color:\s*var\(--nc-danger-coral\)/);

    const bgMatch = /background:\s*([^;]+);/.exec(replaceHoverBody);
    const colorMatch = /(?:^|[;\s])color:\s*([^;]+);/.exec(replaceHoverBody);
    expect(bgMatch).not.toBeNull();
    expect(colorMatch).not.toBeNull();

    const hoverBg = resolveCssColorDecl(css, bgMatch![1]!, panelBg);
    const hoverFg = resolveCssColorDecl(css, colorMatch![1]!, hoverBg);
    const hoverBorder = resolveCssHexVar(css, '--nc-danger-coral');

    expect(contrastRatio(hoverFg, hoverBg)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(simulateProtanopia(hoverFg), simulateProtanopia(hoverBg))).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(simulateDeuteranopia(hoverFg), simulateDeuteranopia(hoverBg))).toBeGreaterThanOrEqual(4.5);

    expect(contrastRatio(hoverBorder, hoverBg)).toBeGreaterThanOrEqual(3.0);
    expect(contrastRatio(simulateProtanopia(hoverBorder), simulateProtanopia(hoverBg))).toBeGreaterThanOrEqual(3.0);
    expect(contrastRatio(simulateDeuteranopia(hoverBorder), simulateDeuteranopia(hoverBg))).toBeGreaterThanOrEqual(3.0);

    // P2-2: OS prefers-reduced-motion: reduce transform suppression block includes .nc-chronicle-backdrop
    const reducedMedia = extractMediaBlock(
      css,
      /@media\s*\(\s*prefers-reduced-motion:\s*reduce\s*\)/,
    );
    expect(reducedMedia).toContain(
      ':not([data-nc-motion="full"]):not(.nc-motion--full) > .nc-chronicle-backdrop .nc-btn:active:not(:disabled)',
    );
  });

  it('enforces zero JSON.stringify, zero Math.random, zero pure hex & zero forbidden terms across all R53-A owned files', () => {
    const chronicleSrc = readWorkspaceFile('src/ui/chronicleModal.ts');
    expect(chronicleSrc).not.toContain('JSON.stringify');
    expect(chronicleSrc).not.toContain('Math.' + 'random');

    for (const rel of [
      'src/ui/chronicleModal.ts',
      'src/ui/altarOfferModal.ts',
      'src/ui/styles.css',
      'tests/r53-chronicle-modal-and-polish.test.ts',
    ] as const) {
      const src = readWorkspaceFile(rel);
      const cleaned = rel.endsWith('.css') ? stripComments(src) : src;
      expect(findForbiddenTerm(cleaned), `Forbidden term in ${rel}`).toBeNull();
      expect(cleaned, `Pure white/black hex in ${rel}`).not.toMatch(/#(?:000000|ffffff)\b/i);
    }
  });
});
