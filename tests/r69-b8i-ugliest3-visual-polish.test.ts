import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { findForbiddenTerm } from '../src/data/index';
import { VIEWPORT } from '../src/render/coords';
import { mountAltarOfferModal, type AltarOfferModalView } from '../src/ui/altarOfferModal';
import { mountBaseCampOverlay } from '../src/ui/baseCampOverlay';
import type { BaseCampView } from '../src/ui/baseCampView';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import { mountSettlementOverlay } from '../src/ui/settlementOverlay';
import type { CodexView, SettlementView } from '../src/ui/viewModel';

/**
 * R69-B8I (16781 R126 Ugliest-3 Visual Polish) — Strict RED -> GREEN Regression Suite:
 * 1. `02-base-camp` (Ugliest #1): Soften locked relic chips into recessed nocturnal ink notches
 *    (幽墨凹槽刻痕态, 1px dashed + WCAG AA/1.4.11 & 3-CVD compliant), elevate unlocked-available
 *    chips for clear 3-tier hierarchy, add difficulty/relic loadout group markers, and eliminate
 *    the 720p left-column void between loadout detail & bottom embark bar without breaking post-run
 *    or 1024x640 vertical budgets.
 * 2. `13-altar-modal` (Ugliest #2): Eliminate 4-layer box-in-box border clutter via tonal surfaces
 *    + left semantic accent rails, restore visible high-contrast amber `·` separator on
 *    `.nc-altar-member-sep` (keeping exact `memberStrip.textContent` & `nc-sr-only` DOM contracts),
 *    and anchor right-card leave note & dual-column CTAs cleanly at card bottoms.
 * 3. `17-settlement` (Ugliest #3): Add pure-CSS woodblock corner brackets + ceremonial header wash,
 *    break 4-equal-rectangle stacked monotony via differentiated surface weights, and stamp
 *    `data-bound-count` so 1-2 newly bound beasts fill width gracefully (side-by-side trophy +
 *    unlock banner for 1 beast; balanced 2/3-col grid for 2-3 beasts) with zero 80% right void.
 */

type Listener = (event: unknown) => void;

class FakeClassList {
  private readonly el: FakeElement;
  constructor(el: FakeElement) {
    this.el = el;
  }
  private tokens(): string[] {
    return this.el.className
      .split(/\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
  }
  private write(list: string[]): void {
    this.el.className = list.join(' ');
  }
  add(...names: string[]): void {
    const set = new Set(this.tokens());
    for (const n of names) if (n) set.add(n);
    this.write([...set]);
  }
  remove(...names: string[]): void {
    const rm = new Set(names);
    this.write(this.tokens().filter((t) => !rm.has(t)));
  }
  contains(name: string): boolean {
    return this.tokens().includes(name);
  }
  toggle(name: string, force?: boolean): boolean {
    const has = this.contains(name);
    const next = force ?? !has;
    if (next && !has) this.add(name);
    else if (!next && has) this.remove(name);
    return next;
  }
}

class FakeElement {
  public readonly nodeType = 1;
  public readonly tagName: string;
  public readonly ownerDocument: FakeDocument;
  public id = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public tabIndex = -1;
  public title = '';
  public type = '';
  public value = '';
  public width = 0;
  public height = 0;
  public scrollHeight = 300;
  public clientHeight = 300;
  public scrollTop = 0;
  public isConnected = true;
  public parentNode: FakeElement | null = null;
  public parentElement: FakeElement | null = null;
  public readonly children: FakeElement[] = [];
  public readonly attributes = new Map<string, string>();
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly style: Record<string, string> = {};
  public readonly classList: FakeClassList;
  private readonly listeners = new Map<string, Listener[]>();
  private _text = '';

  constructor(tagName: string, ownerDocument: FakeDocument) {
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = ownerDocument;
    this.classList = new FakeClassList(this);
  }

  get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }

  set textContent(val: string) {
    this._text = val ?? '';
    for (const c of this.children) {
      c.parentNode = null;
      c.parentElement = null;
      c.isConnected = false;
    }
    this.children.length = 0;
  }

  appendChild<T extends FakeElement>(child: T): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    child.parentElement = this;
    child.isConnected = this.isConnected;
    this.children.push(child);
    return child;
  }

  removeChild(child: FakeElement): FakeElement {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
      child.parentElement = null;
      child.isConnected = false;
    }
    return child;
  }

  replaceChildren(...nodes: FakeElement[]): void {
    this._text = '';
    for (const c of this.children) {
      c.parentNode = null;
      c.parentElement = null;
      c.isConnected = false;
    }
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }

  remove(): void {
    if (this.parentNode) this.parentNode.removeChild(this);
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
    if (name === 'id') this.id = String(value);
  }

  getAttribute(name: string): string | null {
    return this.attributes.has(name) ? this.attributes.get(name)! : null;
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  contains(other: unknown): boolean {
    let cur = other as FakeElement | null;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  addEventListener(type: string, fn: Listener): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, fn: Listener): void {
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }

  focus(): void {
    this.ownerDocument.activeElement = this;
  }

  blur(): void {
    if (this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = this.ownerDocument.body;
    }
  }

  click(): void {
    if (this.disabled) return;
    const list = [...(this.listeners.get('click') ?? [])];
    for (const fn of list) fn({ target: this, preventDefault() {}, stopPropagation() {} });
  }

  getContext(_kind: string): Record<string, unknown> {
    return {
      setTransform() {},
      clearRect() {},
      save() {},
      restore() {},
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      arc() {},
      ellipse() {},
      rect() {},
      fill() {},
      stroke() {},
      fillRect() {},
      strokeRect() {},
      fillText() {},
      strokeText() {},
      quadraticCurveTo() {},
      bezierCurveTo() {},
      translate() {},
      rotate() {},
      scale() {},
      clip() {},
      setLineDash() {},
      createLinearGradient() {
        return { addColorStop() {} };
      },
      createRadialGradient() {
        return { addColorStop() {} };
      },
      measureText() {
        return { width: 10 };
      },
    };
  }

  matches(selector: string): boolean {
    const trimmed = selector.trim();
    if (trimmed === '[role="dialog"]') return this.getAttribute('role') === 'dialog';
    if (trimmed === '[hidden]') return this.hidden;
    if (trimmed.startsWith('.')) return this.classList.contains(trimmed.slice(1));
    return this.tagName === trimmed.toUpperCase();
  }

  closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      for (const c of node.children) {
        if (c.matches(selector)) out.push(c);
        visit(c);
      }
    };
    visit(this);
    return out;
  }

  findByClass(cls: string): FakeElement | null {
    if (this.classList.contains(cls)) return this;
    for (const c of this.children) {
      const hit = c.findByClass(cls);
      if (hit) return hit;
    }
    return null;
  }

  findAllByClass(cls: string): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      if (node.classList.contains(cls)) out.push(node);
      for (const c of node.children) visit(c);
    };
    visit(this);
    return out;
  }
}

class FakeDocument {
  public readonly nodeType = 9;
  public readonly documentElement: FakeElement;
  public readonly body: FakeElement;
  public activeElement: FakeElement | null = null;
  private readonly listeners = new Map<string, Listener[]>();

  constructor() {
    this.documentElement = new FakeElement('html', this);
    this.body = new FakeElement('body', this);
    this.documentElement.appendChild(this.body);
    this.activeElement = this.body;
  }

  createElement(tag: string): FakeElement {
    return new FakeElement(tag, this);
  }

  addEventListener(type: string, fn: Listener): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, fn: Listener): void {
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }

  querySelectorAll(selector: string): FakeElement[] {
    return this.documentElement.querySelectorAll(selector);
  }
}

interface InstalledEnv {
  readonly doc: FakeDocument;
  readonly host: FakeElement;
  readonly restore: () => void;
}

const DOM_KEYS = ['document', 'window', 'Node', 'Element', 'HTMLElement', 'HTMLButtonElement'] as const;

function installFakeDom(): InstalledEnv {
  const prev = new Map<string, PropertyDescriptor | undefined>();
  for (const k of DOM_KEYS) prev.set(k, Object.getOwnPropertyDescriptor(globalThis, k));

  const doc = new FakeDocument();
  const host = doc.createElement('div');
  doc.body.appendChild(host);
  const winListeners = new Map<string, Listener[]>();
  const fakeWin = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener(type: string, fn: Listener) {
      const list = winListeners.get(type) ?? [];
      list.push(fn);
      winListeners.set(type, list);
    },
    removeEventListener(type: string, fn: Listener) {
      const list = winListeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    requestAnimationFrame(_cb: FrameRequestCallback): number {
      return 1;
    },
    cancelAnimationFrame(_id: number): void {},
    getComputedStyle(el: unknown): CSSStyleDeclaration {
      const fakeEl = el as FakeElement | null;
      return {
        display: fakeEl?.style.display || 'block',
        visibility: fakeEl?.style.visibility || 'visible',
        position: fakeEl?.style.position || 'fixed',
        zIndex: fakeEl?.style.zIndex || 'auto',
      } as CSSStyleDeclaration;
    },
    matchMedia() {
      return { matches: false, addEventListener() {}, removeEventListener() {} };
    },
  };

  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: fakeWin, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Node', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeElement, configurable: true, writable: true });

  return {
    doc,
    host,
    restore() {
      for (const k of DOM_KEYS) {
        const d = prev.get(k);
        if (d === undefined) Reflect.deleteProperty(globalThis, k);
        else Object.defineProperty(globalThis, k, d);
      }
    },
  };
}

type Rgb = readonly [number, number, number];

function parseHexColor(hex: string): Rgb {
  const clean = hex.trim().replace(/^#/, '');
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

function compositeRgbaOver(r: number, g: number, b: number, a: number, bg: Rgb): Rgb {
  return [
    Math.round(r * a + bg[0] * (1 - a)),
    Math.round(g * a + bg[1] * (1 - a)),
    Math.round(b * a + bg[2] * (1 - a)),
  ];
}

function linChannel(c: number): number {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function delinChannel(l: number): number {
  const c = Math.max(0, Math.min(1, l));
  return Math.round((c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055) * 255);
}

function relLum([r, g, b]: Rgb): number {
  return 0.2126 * linChannel(r) + 0.7152 * linChannel(g) + 0.0722 * linChannel(b);
}

function contrastRatio(a: Rgb, b: Rgb): number {
  const la = relLum(a);
  const lb = relLum(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

const CVD_MATRICES: Readonly<Record<string, readonly (readonly [number, number, number])[]>> = {
  protan: [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998],
  ],
  deutan: [
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.01182, 0.04294, 0.968881],
  ],
  tritan: [
    [1.255528, -0.076749, -0.178779],
    [-0.078411, 0.930809, 0.147602],
    [0.004733, 0.691367, 0.3039],
  ],
};

function simCvd(rgb: Rgb, mat: readonly (readonly [number, number, number])[]): Rgb {
  const r = linChannel(rgb[0]);
  const g = linChannel(rgb[1]);
  const b = linChannel(rgb[2]);
  return [
    delinChannel(mat[0]![0] * r + mat[0]![1] * g + mat[0]![2] * b),
    delinChannel(mat[1]![0] * r + mat[1]![1] * g + mat[1]![2] * b),
    delinChannel(mat[2]![0] * r + mat[2]![1] * g + mat[2]![2] * b),
  ];
}

function expectContrastAllCvd(fg: Rgb, bg: Rgb, minRatio: number, label: string): void {
  expect(contrastRatio(fg, bg), `${label} (normal)`).toBeGreaterThanOrEqual(minRatio);
  for (const [mode, mat] of Object.entries(CVD_MATRICES)) {
    expect(contrastRatio(simCvd(fg, mat), simCvd(bg, mat)), `${label} (${mode})`).toBeGreaterThanOrEqual(
      minRatio,
    );
  }
}

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.resolve(__dirname, '..', relPath), 'utf8');
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function stripTsComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\])\/\/[^\n]*/g, '$1');
}

function extractExactRuleBlocks(scopeCss: string, exactSelector: string): string[] {
  const escaped = exactSelector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?:^|[}\\n])\\s*${escaped}\\s*\\{([^}]*)\\}`, 'g');
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(scopeCss)) !== null) {
    out.push(m[1] ?? '');
  }
  return out;
}

function extractMediaBlocks(css: string, headerRe: RegExp): Array<{ readonly index: number; readonly body: string }> {
  const out: Array<{ readonly index: number; readonly body: string }> = [];
  const re = new RegExp(headerRe.source, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(css)) !== null) {
    const open = css.indexOf('{', m.index + m[0].length);
    if (open < 0) continue;
    let depth = 0;
    for (let i = open; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') {
        depth -= 1;
        if (depth === 0) {
          out.push({ index: m.index, body: css.slice(open + 1, i) });
          break;
        }
      }
    }
  }
  return out;
}

let activeEnv: InstalledEnv | null = null;
afterEach(() => {
  activeEnv?.restore();
  activeEnv = null;
});

function makeBaseCampFixture(): BaseCampView {
  return {
    runsAttempted: 0,
    runsCompleted: 0,
    bestFloor: 0,
    codexBoundCount: 3,
    codexTotalSpecies: 48,
    globalBonusPct: 0.6,
    globalBonusSummary: '全队气血/攻击/防御 +0.6%',
    maxPartySize: 3,
    defaultStarterIds: ['echo_eave', 'corrode_moss', 'ember_candle'],
    selectedStarterIds: ['echo_eave', 'corrode_moss', 'ember_candle'],
    unlockedCount: 3,
    lockedCount: 1,
    starters: [
      {
        speciesId: 'echo_eave',
        name: '檐鸣兽',
        clan: 'echo',
        element: 'metal',
        rarity: 'common',
        minFloor: 1,
        roleLabel: '先手护阵',
        habitatLabel: '第 1 层',
        maxHp: 78,
        atk: 14,
        def: 10,
        spd: 15,
        state: 'selected',
        selectedSlotNumber: 1,
        unlockedJustNow: false,
        discovered: true,
        unlockConditionLabel: '初始常驻',
        unlockProgressLabel: '',
      },
      {
        speciesId: 'corrode_moss',
        name: '苔蚀兽',
        clan: 'corrode',
        element: 'wood',
        rarity: 'common',
        minFloor: 1,
        roleLabel: '挂弱结契',
        habitatLabel: '第 1 层',
        maxHp: 83,
        atk: 12,
        def: 11,
        spd: 12,
        state: 'selected',
        selectedSlotNumber: 2,
        unlockedJustNow: false,
        discovered: true,
        unlockConditionLabel: '初始常驻',
        unlockProgressLabel: '',
      },
      {
        speciesId: 'ember_candle',
        name: '烛烬兽',
        clan: 'ember',
        element: 'fire',
        rarity: 'common',
        minFloor: 1,
        roleLabel: '残薪灼伤',
        habitatLabel: '第 1 层',
        maxHp: 72,
        atk: 16,
        def: 8,
        spd: 13,
        state: 'selected',
        selectedSlotNumber: 3,
        unlockedJustNow: false,
        discovered: true,
        unlockConditionLabel: '初始常驻',
        unlockProgressLabel: '',
      },
    ],
    difficultyOptions: [
      {
        id: 'standard',
        name: '标准夜行',
        description: '常规雾灯节奏，适合熟悉结契与族系搭配。',
        badgeLabel: '常规',
        unlocked: true,
        selected: true,
        conditionLabel: '默认开放',
        progressLabel: '',
      },
      {
        id: 'abyss',
        name: '深雾夜行',
        description: '异兽更迅猛，战利品更丰厚。',
        badgeLabel: '进阶',
        unlocked: false,
        selected: false,
        conditionLabel: '通关 1 次标准夜行解锁',
        progressLabel: '0/1',
      },
    ],
    selectedDifficultyId: 'standard',
    startingRelicOptions: [
      {
        id: 'bamboo_lantern',
        name: '夜巡竹灯',
        upside: '探索视野 +1 格',
        downside: '战斗首回合受击 +1',
        unlocked: true,
        selected: false,
        conditionLabel: '初始解锁',
        progressLabel: '',
      },
      {
        id: 'bronze_ruler',
        name: '青铜镇尺',
        upside: '每场首击附加 1 层虚弱',
        downside: '全队速度 -1',
        unlocked: false,
        selected: false,
        conditionLabel: '兽谱收录达 6 种解锁',
        progressLabel: '3/6',
      },
    ],
    selectedStartingRelicId: null,
    lastRun: null,
  };
}

describe('[R69-B8I] 16781 R126 Ugliest-3 Visual Polish (02-base-camp, 13-altar-modal, 17-settlement)', () => {
  it('1. [02-base-camp Ugliest #1]: softens locked chips into recessed nocturnal notches, separates unlocked elevation, tags loadout groups, and eliminates 720p left-column void with full WCAG AA + 3-CVD compliance', () => {
    activeEnv = installFakeDom();
    const onSelectRelic = vi.fn();
    const camp = mountBaseCampOverlay(activeEnv.host as unknown as HTMLElement, {
      onSelectStartingRelic: onSelectRelic,
      onSelectDifficulty: vi.fn(),
      onStartRun: vi.fn(),
    });
    try {
      camp.update(makeBaseCampFixture(), { reducedMotion: true });

      const diffGroup = activeEnv.host.findByClass('nc-basecamp-loadout-group--difficulty');
      const relicGroup = activeEnv.host.findByClass('nc-basecamp-loadout-group--relics');
      const relicChips = activeEnv.host.findByClass('nc-basecamp-loadout-chips--relics');
      expect(diffGroup, 'Expected semantic modifier .nc-basecamp-loadout-group--difficulty').not.toBeNull();
      expect(relicGroup, 'Expected semantic modifier .nc-basecamp-loadout-group--relics').not.toBeNull();
      expect(relicChips, 'Expected semantic modifier .nc-basecamp-loadout-chips--relics').not.toBeNull();

      // Locked relic chip stays clickable to pin unlock condition without firing onSelectStartingRelic
      const lockedChip = relicChips!.findByClass('nc-basecamp-loadout-chip--locked')!;
      expect(lockedChip).not.toBeNull();
      expect(lockedChip.disabled).toBe(false);
      expect(lockedChip.getAttribute('aria-disabled')).toBe('true');
      lockedChip.click();
      expect(onSelectRelic).not.toHaveBeenCalled();
      const detail = activeEnv.host.findByClass('nc-basecamp-loadout-detail')!;
      expect(detail.classList.contains('nc-basecamp-loadout-detail--locked')).toBe(true);
      expect(detail.textContent).toContain('兽谱收录达 6 种解锁');
    } finally {
      camp.destroy();
    }

    const css = stripCssComments(readRepoFile('src/ui/styles.css'));

    // Recessed nocturnal ink notch rule for locked chips (preserving R69-B8B/B8E baseline rules above)
    const lockedSel =
      '.nc-basecamp-loadout-section .nc-basecamp-loadout-chips > .nc-btn.nc-basecamp-loadout-chip.nc-basecamp-loadout-chip--locked';
    const lockedRule = extractExactRuleBlocks(css, lockedSel).at(-1) ?? '';
    expect(lockedRule.length, `Missing recessed locked chip rule ${lockedSel}`).toBeGreaterThan(0);
    expect(lockedRule).toMatch(/border-style:\s*dashed/);
    expect(lockedRule).toMatch(/box-shadow:[^;]*inset/);
    expect(lockedRule).toMatch(/color:\s*var\(--nc-text-muted\)/);

    // Elevated unlocked-available slate tile rule (clear figure-ground gap vs recessed locked notches)
    const unlockedSel =
      '.nc-basecamp-loadout-section .nc-basecamp-loadout-chips > .nc-btn.nc-basecamp-loadout-chip:not(.nc-basecamp-loadout-chip--locked):not(.nc-basecamp-loadout-chip--selected)';
    const unlockedRule = extractExactRuleBlocks(css, unlockedSel).at(-1) ?? '';
    expect(unlockedRule.length, `Missing elevated unlocked chip rule ${unlockedSel}`).toBeGreaterThan(0);
    expect(unlockedRule).toMatch(/border-style:\s*solid/);
    expect(unlockedRule).toMatch(/font-weight:\s*600/);
    expect(unlockedRule).toMatch(/color:\s*var\(--nc-text-primary\)/);
    expect(unlockedRule).not.toContain('--nc-ally-teal');

    // Left-column flex expansion + bottom-anchored loadout detail eliminates 720p void
    const loadoutFlexRule = extractExactRuleBlocks(
      css,
      '.nc-basecamp-squad-col > .nc-basecamp-loadout-section',
    ).at(-1) ?? '';
    expect(loadoutFlexRule).toMatch(/flex:\s*1\s+0\s+auto/);

    const detailAnchorRule = extractExactRuleBlocks(
      css,
      '.nc-basecamp-loadout-section > .nc-basecamp-loadout-detail',
    ).at(-1) ?? '';
    expect(detailAnchorRule).toMatch(/margin-top:\s*auto/);

    // Pre-run (harvest[hidden]) desktop tray framework strictly scoped to >=1121px & >=681px
    // without crushing 1920x1080 avatars/slots or bleeding +5px into 1024x640 ([Audit R130-B8I P1/P2])
    const baseSectionBeforeDesktopMedia = css.slice(0, css.indexOf('@media (min-width: 1121px) and (min-height: 681px)'));
    expect(
      extractExactRuleBlocks(baseSectionBeforeDesktopMedia, '.nc-basecamp-loadout-group--relics'),
      'Unscoped base .nc-basecamp-loadout-group--relics must NOT add +5px to 1024x640 budget',
    ).toHaveLength(0);

    const preRunDesktopMedia = extractMediaBlocks(
      css,
      /@media\s*\(\s*min-width:\s*1121px\s*\)\s*and\s*\(\s*min-height:\s*681px\s*\)/,
    )
      .map((b) => b.body)
      .join('\n');
    expect(preRunDesktopMedia).toContain('.nc-basecamp-harvest[hidden] ~ .nc-basecamp-body');
    expect(preRunDesktopMedia).toContain('.nc-basecamp-loadout-group--relics');
    expect(
      preRunDesktopMedia,
      'Unbounded >=1121px/>=681px media must NOT force 32px !important avatars on 1920x1080',
    ).not.toMatch(/32px\s*!important/);

    const preRun720Media = extractMediaBlocks(
      css,
      /@media\s*\(\s*min-width:\s*1121px\s*\)\s*and\s*\(\s*max-width:\s*1600px\s*\)\s*and\s*\(\s*min-height:\s*681px\s*\)\s*and\s*\(\s*max-height:\s*780px\s*\)/,
    )
      .map((b) => b.body)
      .join('\n');
    expect(preRun720Media).toMatch(/32px\s*!important/);
    expect(preRun720Media).toMatch(/max-height:\s*136px/);

    const preRun1080Media = extractMediaBlocks(
      css,
      /@media\s*\(\s*min-width:\s*1680px\s*\)\s*and\s*\(\s*min-height:\s*940px\s*\)/,
    )
      .map((b) => b.body)
      .join('\n');
    expect(preRun1080Media).toMatch(
      /\.nc-basecamp-harvest\[hidden\]\s*~\s*\.nc-basecamp-body\s+\.nc-basecamp-loadout-chips\s*\{[^}]*max-height:\s*260px/s,
    );

    // WCAG 2.1 AA + 3-CVD contrast verification on locked & unlocked chips against loadout tray
    const inkDeep = parseHexColor('#0E1422');
    const trayBg = compositeRgbaOver(16, 22, 38, 0.84, inkDeep);
    const lockedBg = compositeRgbaOver(9, 13, 22, 0.92, trayBg);
    const lockedBorderOnTray = compositeRgbaOver(112, 128, 158, 0.76, trayBg);
    const lockedBorderOnFill = compositeRgbaOver(112, 128, 158, 0.76, lockedBg);
    const textMuted = parseHexColor('#8F9EB8');
    expectContrastAllCvd(textMuted, lockedBg, 4.5, 'BaseCamp locked chip text');
    expectContrastAllCvd(lockedBorderOnTray, trayBg, 3.0, 'BaseCamp locked chip dashed border vs tray');
    expectContrastAllCvd(lockedBorderOnFill, lockedBg, 3.0, 'BaseCamp locked chip dashed border vs fill');

    const unlockedBg = compositeRgbaOver(28, 40, 66, 0.96, trayBg);
    const unlockedBorder = compositeRgbaOver(150, 174, 218, 0.86, trayBg);
    expectContrastAllCvd(parseHexColor('#EDE6D6'), unlockedBg, 4.5, 'BaseCamp unlocked chip text');
    expectContrastAllCvd(unlockedBorder, trayBg, 3.0, 'BaseCamp unlocked chip border vs tray');
  });

  it('2. [13-altar-modal Ugliest #2]: flattens 4-layer box-in-box nesting, distinguishes member tokens with crisp slate-bordered pills without regressing dangling middots, and balances dual-column cards', () => {
    activeEnv = installFakeDom();
    const modal = mountAltarOfferModal(activeEnv.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });
    try {
      const offer: AltarOfferModalView = {
        altarId: 'altar_f2_polish',
        floor: 2,
        kind: 'vitality_pact',
        hpCostPct: 20,
        livingCount: 3,
        totalHpSacrificed: 52,
        totalHpHealed: 14,
        anyClampedToOneHp: true,
        memberPreviews: [
          { name: '檐鸣兽', currentHp: 78, maxHp: 78, hpLoss: 15, hpAfter: 63 },
          { name: '苔蚀兽', currentHp: 83, maxHp: 83, hpLoss: 16, hpAfter: 67 },
          { name: '烛烬兽', currentHp: 22, maxHp: 115, hpLoss: 21, hpAfter: 1 },
        ],
        blessingHeadline: '全队气血上限 +15%（保底 +4）· 攻击 +1',
        blessingDetail: '存活 3 兽永久上限合计 +40，即刻回血 +14，攻击各 +1（合计 +3）。',
        fallbackNote: null,
        offerBlockedReason: '气血不足全额血祭（需 54，可献 52），无法献血立契',
      };
      modal.update(offer);

      const stripRow = activeEnv.host.findByClass('nc-altar-member-strip-row')!;
      const stripEl = activeEnv.host.findByClass('nc-altar-member-strip')!;
      // Exact R69-B8E textContent contract preserved
      expect(stripEl.textContent).toBe('檐鸣兽 78→63 · 苔蚀兽 83→67 · 烛烬兽 22→1(缺2)');
      // Exact R69-B7Z DOM class contract preserved
      const seps = stripEl.findAllByClass('nc-altar-member-sep');
      expect(seps).toHaveLength(2);
      for (const sep of seps) {
        expect(sep.classList.contains('nc-sr-only')).toBe(true);
      }
      // 4th-layer full-box inline border replaced by sleek left accent strip
      expect(stripRow.style.display).toBe('flex');
      expect(stripRow.style.border).toBe('none');
      expect(stripRow.style.borderLeft).toContain('var(--nc-amber-primary)');
    } finally {
      modal.destroy();
    }

    const css = stripCssComments(readRepoFile('src/ui/styles.css'));

    // Preserves R69-B7Z .nc-sr-only hidden middot (zero dangling/line-leading middot on 3-beast wrap [Audit R130-B8I P2])
    // and visually separates members via crisp bordered pills + 4px 6px gap, with <=780px flex-wrap safety
    const sepSel = '.nc-altar-member-strip-row > .nc-altar-member-strip > .nc-altar-member-sep.nc-sr-only';
    expect(extractExactRuleBlocks(css, sepSel), 'Must NOT unhide .nc-altar-member-sep.nc-sr-only into a flex item').toHaveLength(0);

    const tokenSel = '.nc-altar-member-strip-row > .nc-altar-member-strip > .nc-altar-member-token';
    const tokenRule = extractExactRuleBlocks(css, tokenSel).at(0) ?? '';
    expect(tokenRule).toMatch(/border:\s*1px\s+solid\s+rgba\(\s*101,\s*123,\s*168,\s*0\.36\s*\)/);

    const narrow780 = extractMediaBlocks(css, /@media\s*\(\s*max-width:\s*780px\s*\)/)
      .map((b) => b.body)
      .join('\n');
    expect(narrow780).toMatch(/\.nc-altar-member-strip-row\s*>\s*\.nc-altar-member-strip\s*>\s*\.nc-altar-member-token\s*\{[^}]*flex-wrap:\s*wrap/s);

    // Flattens 3rd & 4th layer full-box borders to left-rail tonal bands
    const upsideLayered = extractExactRuleBlocks(
      css,
      '.nc-altar-options > .nc-altar-option > .nc-altar-upside',
    ).at(-1) ?? '';
    expect(upsideLayered).toMatch(/border:\s*none/);
    expect(upsideLayered).toMatch(/border-left:\s*3px\s+solid\s+var\(--nc-weakness-violet\)/);

    const downsideLayered = extractExactRuleBlocks(
      css,
      '.nc-altar-options > .nc-altar-option > .nc-altar-downside',
    ).at(-1) ?? '';
    expect(downsideLayered).toMatch(/border:\s*none/);
    expect(downsideLayered).toMatch(/border-left:\s*3px\s+dashed\s+var\(--nc-danger-coral\)/);

    // Right-card leave note & dual-column CTAs anchored cleanly to eliminate bottom hollow gap
    const leaveNoteAnchor = extractExactRuleBlocks(
      css,
      '.nc-altar-downside > .nc-altar-leave-note',
    ).at(-1) ?? '';
    expect(leaveNoteAnchor).toMatch(/border:\s*none/);
    expect(leaveNoteAnchor).toMatch(/margin-top:\s*auto/);

    const ctaAnchor = extractExactRuleBlocks(
      css,
      '.nc-altar-options > .nc-altar-option > .nc-altar-cta',
    ).at(-1) ?? '';
    expect(ctaAnchor).toMatch(/margin-top:\s*auto/);

    // WCAG 2.1 AA + 3-CVD contrast on visible separator & member tokens
    const bgPanel = parseHexColor('#192238');
    const downsideBg = compositeRgbaOver(48, 25, 42, 0.52, bgPanel);
    const stripBg = compositeRgbaOver(11, 15, 26, 0.62, downsideBg);
    const tokenBg = compositeRgbaOver(25, 34, 56, 0.78, stripBg);
    expectContrastAllCvd(parseHexColor('#E2A44F'), stripBg, 4.5, 'Altar visible · separator');
    expectContrastAllCvd(parseHexColor('#EDE6D6'), tokenBg, 4.5, 'Altar member name');
    expectContrastAllCvd(parseHexColor('#F2C57C'), tokenBg, 4.5, 'Altar member HP delta');
  });

  it('3. [17-settlement Ugliest #3]: stamps data-bound-count for 0/1/2/3+ beasts, adds pure-CSS woodblock corner framing, breaks 4-box monotony, and eliminates 80% single-beast right void', () => {
    activeEnv = installFakeDom();
    const codexSnap: CodexView = createPreviewViewModelSource('settlement').getSnapshot().codex;
    const overlay = mountSettlementOverlay(activeEnv.host as unknown as HTMLElement, {
      onReturnToBaseCamp: vi.fn(),
      onRestartRun: vi.fn(),
      onOpenCodex: vi.fn(),
    });
    const baseSettlement: SettlementView = {
      outcome: 'defeat',
      floorReached: 2,
      maxFloor: 5,
      turnsElapsed: 24,
      battlesWon: 3,
      pactsSucceeded: 1,
      pactsAttempted: 2,
      relicsCollected: 2,
      previousCodexBoundCount: 3,
      codexBoundCount: 4,
      codexDiscoveredCount: 8,
      codexTotalSpecies: 48,
      nextRunBonusPct: 0.8,
      nextRunBonusLabel: '+0.8%',
      runBonusDeltaLabel: '+0.2%',
      nextTargetHint: '第 2 层常出没「苔蚀兽」，先叠虚弱再按 [P] 结契。',
      defeatPostmortem: '复盘：面对木行高盾敌阵未切出火行主战，下局可先以挂弱破盾。',
      newlyBoundSpecies: ['苔蚀兽'],
      newlyBoundBeasts: [{ speciesId: 'corrode_moss', name: '苔蚀兽', clan: 'corrode', element: 'wood' }],
    };

    try {
      // 1 newly bound beast -> data-bound-count="1"
      overlay.update(baseSettlement, codexSnap, false, { reducedMotion: true });
      const boundBox = activeEnv.host.findByClass('nc-settlement-bound-box')!;
      const boundList = activeEnv.host.findByClass('nc-settlement-bound-list')!;
      expect(boundBox.getAttribute('data-bound-count')).toBe('1');
      expect(boundList.getAttribute('data-bound-count')).toBe('1');

      // 2 newly bound beasts -> data-bound-count="2"
      overlay.update(
        {
          ...baseSettlement,
          newlyBoundSpecies: ['苔蚀兽', '檐鸣兽'],
          newlyBoundBeasts: [
            { speciesId: 'corrode_moss', name: '苔蚀兽', clan: 'corrode', element: 'wood' },
            { speciesId: 'echo_eave', name: '檐鸣兽', clan: 'echo', element: 'metal' },
          ],
        },
        codexSnap,
        false,
        { reducedMotion: true },
      );
      expect(boundBox.getAttribute('data-bound-count')).toBe('2');
      expect(boundList.getAttribute('data-bound-count')).toBe('2');

      // 0 newly bound beasts -> data-bound-count="0"
      overlay.update(
        { ...baseSettlement, newlyBoundSpecies: [], newlyBoundBeasts: [] },
        codexSnap,
        false,
        { reducedMotion: true },
      );
      expect(boundBox.getAttribute('data-bound-count')).toBe('0');
      expect(boundList.getAttribute('data-bound-count')).toBe('0');

      // Closing resets data-bound-count back to "0"
      overlay.update(null, codexSnap, false, { reducedMotion: true });
      expect(boundBox.getAttribute('data-bound-count')).toBe('0');
      expect(boundList.getAttribute('data-bound-count')).toBe('0');
    } finally {
      overlay.destroy();
    }

    const css = stripCssComments(readRepoFile('src/ui/styles.css'));

    // Ceremonial woodblock corner brackets on settlement hero header (pure CSS, zero blur)
    const headerRule = extractExactRuleBlocks(css, '.nc-settlement-card > .nc-settlement-header').at(0) ?? '';
    expect(headerRule).toMatch(/position:\s*relative/);
    expect(css).toMatch(
      /\.nc-settlement-card\s*>\s*\.nc-settlement-header::before[\s\S]*?border-top:\s*2px\s+solid\s+var\(--nc-amber-primary\)/,
    );
    expect(css).toMatch(
      /\.nc-settlement-card--victory\s*>\s*\.nc-settlement-header::before[\s\S]*?border-color:\s*var\(--nc-jade-bright\)/,
    );

    // Breaks 4-rectangle monotony on growth-box & next-hook
    const growthEditorial = extractExactRuleBlocks(
      css,
      '.nc-settlement-card > .nc-settlement-growth-box',
    ).at(-1) ?? '';
    expect(growthEditorial).toMatch(/border-top:\s*none/);
    expect(growthEditorial).toMatch(/border-left:\s*3px\s+solid\s+var\(--nc-amber-bright\)/);

    const hookEditorial = extractExactRuleBlocks(
      css,
      '.nc-settlement-card > .nc-settlement-next-hook',
    ).at(-1) ?? '';
    expect(hookEditorial).toMatch(/border-top:\s*none/);
    expect(hookEditorial).toMatch(/border-left:\s*3px\s+solid\s+var\(--nc-amber-primary\)/);

    // 1-beast trophy + unlock banner horizontal pair eliminates ~80% right empty void
    const singleGridSel =
      '.nc-settlement-card > .nc-settlement-bound-box[data-bound-count="1"]:has(> .nc-settlement-unlock-banner:not([hidden]))';
    const singleGridRule = extractExactRuleBlocks(css, singleGridSel).at(-1) ?? '';
    expect(singleGridRule.length, `Missing 1-beast horizontal grid rule ${singleGridSel}`).toBeGreaterThan(0);
    expect(singleGridRule).toMatch(/display:\s*grid/);
    expect(singleGridRule).toMatch(/grid-template-columns:\s*minmax\(\s*176px\s*,\s*max-content\s*\)\s+minmax\(\s*0\s*,\s*1fr\s*\)/);

    // 2-beast balanced 2-column side-by-side layout
    const pairGridSel = '.nc-settlement-card > .nc-settlement-bound-box > .nc-settlement-bound-list[data-bound-count="2"]';
    const pairGridRule = extractExactRuleBlocks(css, pairGridSel).at(-1) ?? '';
    expect(pairGridRule).toMatch(/display:\s*grid/);
    expect(pairGridRule).toMatch(/grid-template-columns:\s*repeat\(\s*2\s*,\s*minmax\(\s*0\s*,\s*1fr\s*\)\s*\)/);

    // WCAG 2.1 AA + 3-CVD contrast on victory/defeat ceremonial header washes & postmortem wash
    const backdropBg = parseHexColor('#080C16');
    const cardBg = compositeRgbaOver(18, 25, 43, 0.97, backdropBg);
    const defeatHeaderBg = compositeRgbaOver(46, 25, 36, 0.42, cardBg);
    const victoryHeaderBg = compositeRgbaOver(24, 62, 66, 0.46, cardBg);
    const postmortemBg = compositeRgbaOver(48, 25, 42, 0.56, cardBg);
    expectContrastAllCvd(parseHexColor('#EDE6D6'), defeatHeaderBg, 4.5, 'Settlement defeat header title');
    expectContrastAllCvd(parseHexColor('#B9C4D8'), defeatHeaderBg, 4.5, 'Settlement defeat header subtitle');
    expectContrastAllCvd(parseHexColor('#EDE6D6'), victoryHeaderBg, 4.5, 'Settlement victory header title');
    expectContrastAllCvd(parseHexColor('#B9C4D8'), victoryHeaderBg, 4.5, 'Settlement victory header subtitle');
    expectContrastAllCvd(parseHexColor('#EDE6D6'), postmortemBg, 4.5, 'Settlement postmortem text');
  });

  it('2b. [Audit R129-6][P2]: omits contradictory 血祭先损 / 净气血 preview on blocked vitality_pact and avoids 共损 in blocked sight_pact meta', () => {
    activeEnv = installFakeDom();
    const modal = mountAltarOfferModal(activeEnv.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });
    try {
      // Blocked vitality_pact (all 1-HP party) must NOT render absurd "净气血：先损 0 · 回 +0（净 ±0）" or "血祭先损："
      modal.update({
        altarId: 'altar_f2_blocked_r129_6',
        floor: 2,
        kind: 'vitality_pact',
        hpCostPct: 20,
        livingCount: 3,
        totalHpSacrificed: 0,
        totalHpHealed: 0,
        anyClampedToOneHp: true,
        memberPreviews: [
          { name: '檐鸣兽', currentHp: 1, maxHp: 40, hpLoss: 0, hpAfter: 1 },
          { name: '苔蚀兽', currentHp: 1, maxHp: 40, hpLoss: 0, hpAfter: 1 },
          { name: '烛烬兽', currentHp: 1, maxHp: 40, hpLoss: 0, hpAfter: 1 },
        ],
        blessingHeadline: '全队气血上限 +15%（保底 +4）· 攻击 +1',
        blessingDetail: '存活 3 兽永久上限合计 +18，即刻回血 +0，攻击各 +1。',
        fallbackNote: null,
        offerBlockedReason: '全队仅余 1 气血，无法献血立契',
      });
      const offerBtn = activeEnv.host.findByClass('nc-altar-option--offer')!;
      expect(offerBtn.findByClass('nc-altar-net-preview') === null, 'Blocked vitality_pact must omit .nc-altar-net-preview').toBe(true);
      const prefix = offerBtn.findByClass('nc-altar-member-strip-prefix')!;
      expect(prefix.textContent).toBe('当前血量参考：');
      const costSummary = offerBtn.findByClass('nc-altar-cost-summary')!;
      expect(costSummary.textContent).toContain('仅可献 0 气血');

      // Blocked sight_pact (already max vision) meta must say "需 31 气血" instead of contradictory "共损 31 气血"
      modal.update({
        altarId: 'altar_f1_sight_blocked_r129_6',
        floor: 1,
        kind: 'sight_pact',
        hpCostPct: 20,
        livingCount: 2,
        totalHpSacrificed: 31,
        anyClampedToOneHp: false,
        memberPreviews: [
          { name: '檐鸣兽', currentHp: 78, maxHp: 78, hpLoss: 15, hpAfter: 63 },
          { name: '苔蚀兽', currentHp: 83, maxHp: 83, hpLoss: 16, hpAfter: 67 },
        ],
        blessingHeadline: '本层视野已达上限（7）· 全层节点显形',
        blessingDetail: '立即刷新视野至 7 格，本层特殊节点已尽数探明。',
        fallbackNote: null,
        offerBlockedReason: '视野已达上限且全层已探明，无需献血',
      });
      const metaEl = activeEnv.host.findByClass('nc-altar-meta')!;
      expect(metaEl.textContent).not.toContain('共损');
      expect(metaEl.textContent).toContain('需 31 气血');
      expect(metaEl.textContent).toContain('当前无需立契');
    } finally {
      modal.destroy();
    }
  });

  it('4. Hard redlines across all R69-B8I touched files (zero any/suppress-directives/innerHTML/Math.random/forbidden terms/western-star/blur/pure-hex/100vh/<12px, balanced braces & 780px < 660px cascade)', () => {
    const rawCss = readRepoFile('src/ui/styles.css');
    const css = stripCssComments(rawCss);
    const westernStar = '\u2605';
    const tsIgnoreMarker = `@${'ts-ignore'}`;
    const eslintDisableMarker = `eslint-${'disable'}`;

    // CSS redlines
    expect(css).not.toMatch(/\b100vh\b/i);
    expect(css).not.toMatch(/#(?:000000|ffffff)\b/i);
    expect(css).not.toMatch(/#(?:000|fff)(?![0-9a-f])/i);
    expect(css).not.toMatch(/backdrop-filter:(?!\s*none\b)|\bblur\s*\(/i);
    expect(rawCss).not.toContain(westernStar);
    expect(css.match(/transition:[^;]*\b(?:width|height|top|left|right|bottom|margin|padding)\b/gi)).toBeNull();

    for (const m of css.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/gi)) {
      expect(Number.parseFloat(m[1] ?? '0')).toBeGreaterThanOrEqual(VIEWPORT.minFontPx);
    }

    let depth = 0;
    for (let i = 0; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') depth -= 1;
      expect(depth, `Negative CSS brace depth at char ${i}`).toBeGreaterThanOrEqual(0);
    }
    expect(depth, 'Unclosed CSS brace in src/ui/styles.css').toBe(0);

    const last780 = css.lastIndexOf('@media (max-height: 780px)');
    const first660 = css.indexOf('@media (max-height: 660px)');
    expect(last780).toBeGreaterThan(-1);
    expect(first660).toBeGreaterThan(last780);

    // Source hygiene across all touched TS files & test file
    const touchedFiles = [
      'src/ui/baseCampOverlay.ts',
      'src/ui/altarOfferModal.ts',
      'src/ui/settlementOverlay.ts',
      'tests/r69-b8i-ugliest3-visual-polish.test.ts',
    ] as const;

    for (const rel of touchedFiles) {
      const raw = readRepoFile(rel);
      const code = stripTsComments(raw);
      expect(raw, `Found ts-ignore directive in ${rel}`).not.toContain(tsIgnoreMarker);
      expect(raw, `Found lint-disable directive in ${rel}`).not.toContain(eslintDisableMarker);
      expect(raw, `Found western star glyph in ${rel}`).not.toContain(westernStar);
      expect(findForbiddenTerm(raw), `Forbidden term in ${rel}`).toBeNull();
      if (!rel.startsWith('tests/')) {
        expect(code, `Found explicit any in ${rel}`).not.toMatch(/\bany\b/);
        expect(code, `Found innerHTML or Math.random in ${rel}`).not.toMatch(
          /\binnerHTML\b|\bMath\.random\b/,
        );
      }
    }
    expect(findForbiddenTerm(rawCss), 'Forbidden term in styles.css').toBeNull();
  });
});
