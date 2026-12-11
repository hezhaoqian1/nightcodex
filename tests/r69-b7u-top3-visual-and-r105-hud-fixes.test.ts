/**
 * R69-B7U Red->Green Regression Suite:
 * - R105 [P1-1]: WebKit/Blink `.nc-relic-list--overflow::-webkit-scrollbar-thumb` cascade order & specificity
 * - R105 [P2-2]: Zero 1-frame `estHidden` flicker & zero same-frame Write->Sync-Read burst reflow in `hud.ts`
 * - R102 [P1-2]: `.nc-codex-body > .nc-codex-grid-pane` 24px bottom clearance above 18px feather mask
 * - R102 [P2-6]: `.nc-basecamp-body > .nc-basecamp-squad-col` `padding-bottom: 0` sticky embark seal (1080p & 720p)
 * - R102 [P2-7]: Preserve 2px solid `[data-cross-element="..."]` left stripe on `:disabled` battle skill buttons
 * - Visual V1/V2 Top-3 Ugliest Live Screens (`audit-16781-r106-46052fc3`):
 *     1) `07-battle` `[P] 结契 43%` `.nc-battle-action-btn--pact.nc-btn--coach-pulse:not(:disabled)` rich warm amber (>= 11:1 AAA)
 *     2) `09-boss-battle` 720p/1080p negative chip `#FFD8D0` + 1080p dense action button & party card breathing room
 *     3) `02-base-camp` solid teal unlocked-available loadout chip vs dashed locked pills
 */

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { mountHud } from '../src/ui/hud';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { RelicSynergyBadgeView, RelicSynergyTag, RelicView, UiViewModel } from '../src/ui/viewModel';

const REPO_ROOT = path.resolve(__dirname, '..');

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

type Rgb = readonly [number, number, number];

function parseHexColor(hex: string): Rgb {
  const clean = hex.trim().replace(/^#/, '');
  if (clean.length === 3) {
    return [
      Number.parseInt(clean[0]! + clean[0]!, 16),
      Number.parseInt(clean[1]! + clean[1]!, 16),
      Number.parseInt(clean[2]! + clean[2]!, 16),
    ];
  }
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

function relLum([r, g, b]: Rgb): number {
  const lin = (c: number): number => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrastRatio(a: Rgb, b: Rgb): number {
  const la = relLum(a);
  const lb = relLum(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function resolveCssHexVar(css: string, varName: string): Rgb {
  const escaped = varName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`${escaped}\\s*:\\s*(#[0-9a-fA-F]{3,6})`).exec(css);
  if (!m?.[1]) {
    throw new Error(`Missing CSS color variable ${varName}`);
  }
  return parseHexColor(m[1]);
}

function extractStandaloneRuleBlocks(css: string, selector: string): string[] {
  const out: string[] = [];
  let idx = 0;
  while (idx < css.length) {
    const pos = css.indexOf(selector, idx);
    if (pos < 0) break;
    const prev = pos > 0 ? css[pos - 1]! : '\n';
    const after = css.slice(pos + selector.length);
    const wsMatch = /^\s*\{/.exec(after);
    if ((prev === '\n' || prev === '}' || prev === ' ' || prev === '\t' || pos === 0) && wsMatch) {
      let depth = 0;
      const openIdx = pos + selector.length + wsMatch[0].length - 1;
      let endIdx = openIdx;
      for (let i = openIdx; i < css.length; i += 1) {
        if (css[i] === '{') depth += 1;
        else if (css[i] === '}') {
          depth -= 1;
          if (depth === 0) {
            endIdx = i;
            break;
          }
        }
      }
      out.push(css.slice(openIdx + 1, endIdx));
      idx = endIdx + 1;
    } else {
      idx = pos + selector.length;
    }
  }
  return out;
}

function extractMediaBlocks(css: string, headerPattern: RegExp): string[] {
  const out: string[] = [];
  const flags = headerPattern.flags.includes('g') ? headerPattern.flags : `${headerPattern.flags}g`;
  const re = new RegExp(headerPattern.source, flags);
  let m: RegExpExecArray | null;
  while ((m = re.exec(css)) !== null) {
    const openIdx = css.indexOf('{', m.index + m[0].length - 1);
    if (openIdx < 0) continue;
    let depth = 0;
    let endIdx = openIdx;
    for (let i = openIdx; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') {
        depth -= 1;
        if (depth === 0) {
          endIdx = i;
          break;
        }
      }
    }
    out.push(css.slice(openIdx + 1, endIdx));
  }
  return out;
}

// =============================================================================
// Minimal Instrumented Fake DOM for R105 [P2-2] HUD Scroll Reflow Verification
// =============================================================================

interface TimelineEvent {
  readonly kind: 'read' | 'write';
  readonly op: string;
}

class ScrollTimeline {
  public readonly events: TimelineEvent[] = [];

  public record(kind: 'read' | 'write', op: string): void {
    this.events.push({ kind, op });
  }

  public reset(): void {
    this.events.length = 0;
  }

  public countReads(opPrefix?: string): number {
    return this.events.filter(
      (e) => e.kind === 'read' && (opPrefix === undefined || e.op.startsWith(opPrefix)),
    ).length;
  }

  public hasWriteThenRead(): boolean {
    let sawWrite = false;
    for (const ev of this.events) {
      if (ev.kind === 'write') sawWrite = true;
      else if (sawWrite && ev.kind === 'read') return true;
    }
    return false;
  }
}

class FakeClassList {
  private readonly tokens = new Set<string>();

  constructor(
    private readonly el: FakeElement,
    private readonly timeline: ScrollTimeline,
  ) {}

  public syncFromString(str: string): void {
    this.tokens.clear();
    for (const t of str.split(/\s+/)) {
      if (t) this.tokens.add(t);
    }
  }

  public toString(): string {
    return Array.from(this.tokens).join(' ');
  }

  public contains(t: string): boolean {
    return this.tokens.has(t);
  }

  public add(...ts: string[]): void {
    let changed = false;
    for (const t of ts) {
      if (t && !this.tokens.has(t)) {
        this.tokens.add(t);
        changed = true;
      }
    }
    if (changed) this.timeline.record('write', `${this.el.tag}.classList.add`);
  }

  public remove(...ts: string[]): void {
    let changed = false;
    for (const t of ts) {
      if (this.tokens.delete(t)) changed = true;
    }
    if (changed) this.timeline.record('write', `${this.el.tag}.classList.remove`);
  }

  public toggle(t: string, force?: boolean): boolean {
    const next = force ?? !this.tokens.has(t);
    if (next) this.add(t);
    else this.remove(t);
    return next;
  }
}

class FakeStyle {
  private readonly props = new Map<string, string>();
  public setProperty(k: string, v: string): void {
    this.props.set(k, String(v));
  }
  public removeProperty(k: string): void {
    this.props.delete(k);
  }
  public getPropertyValue(k: string): string {
    return this.props.get(k) ?? '';
  }
}

class FakeElement {
  public readonly tagName: string;
  public id = '';
  public type = '';
  public title = '';
  public width = 0;
  public height = 0;
  public parentNode: FakeElement | null = null;
  public readonly children: FakeElement[] = [];
  public readonly dataset: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly listeners = new Map<string, Array<(ev: unknown) => void>>();
  public readonly style = new FakeStyle();
  public readonly classList: FakeClassList;
  public customRect: {
    left: number;
    top: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
  } | null = null;

  private _hidden = false;
  private _disabled = false;
  private _textContent = '';
  private _scrollTop = 0;
  private _scrollLeft = 0;
  private _clientWidth = 0;
  private _clientHeight = 0;
  private _scrollWidth = 0;
  private _scrollHeight = 0;

  constructor(
    tag: string,
    private readonly timeline: ScrollTimeline,
  ) {
    this.tagName = tag.toUpperCase();
    this.classList = new FakeClassList(this, timeline);
  }

  public get tag(): string {
    const cls = this.classList.toString().split(/\s+/).find(Boolean);
    return cls ? `${this.tagName.toLowerCase()}.${cls}` : this.tagName.toLowerCase();
  }

  public get className(): string {
    return this.classList.toString();
  }
  public set className(v: string) {
    this.classList.syncFromString(v);
    this.timeline.record('write', `${this.tag}.className`);
  }

  public get hidden(): boolean {
    return this._hidden;
  }
  public set hidden(v: boolean) {
    if (this._hidden !== Boolean(v)) {
      this._hidden = Boolean(v);
      this.timeline.record('write', `${this.tag}.hidden`);
    }
  }

  public get disabled(): boolean {
    return this._disabled;
  }
  public set disabled(v: boolean) {
    this._disabled = Boolean(v);
  }

  public get textContent(): string {
    return this._textContent;
  }
  public set textContent(v: string) {
    const next = String(v);
    if (this._textContent !== next) {
      this._textContent = next;
      this.timeline.record('write', `${this.tag}.textContent`);
    }
  }

  public setScrollTopSilent(v: number): void {
    this._scrollTop = v;
  }
  public get scrollTop(): number {
    this.timeline.record('read', `${this.tag}.scrollTop`);
    return this._scrollTop;
  }
  public set scrollTop(v: number) {
    this._scrollTop = v;
  }

  public setScrollLeftSilent(v: number): void {
    this._scrollLeft = v;
  }
  public get scrollLeft(): number {
    this.timeline.record('read', `${this.tag}.scrollLeft`);
    return this._scrollLeft;
  }
  public set scrollLeft(v: number) {
    this._scrollLeft = v;
  }

  public get clientWidth(): number {
    this.timeline.record('read', `${this.tag}.clientWidth`);
    return this._clientWidth;
  }
  public set clientWidth(v: number) {
    this._clientWidth = v;
  }

  public get clientHeight(): number {
    this.timeline.record('read', `${this.tag}.clientHeight`);
    return this._clientHeight;
  }
  public set clientHeight(v: number) {
    this._clientHeight = v;
  }

  public get scrollWidth(): number {
    this.timeline.record('read', `${this.tag}.scrollWidth`);
    return this._scrollWidth;
  }
  public set scrollWidth(v: number) {
    this._scrollWidth = v;
  }

  public get scrollHeight(): number {
    this.timeline.record('read', `${this.tag}.scrollHeight`);
    return this._scrollHeight;
  }
  public set scrollHeight(v: number) {
    this._scrollHeight = v;
  }

  public get lastElementChild(): FakeElement | null {
    return this.children.length > 0 ? this.children[this.children.length - 1]! : null;
  }

  public getBoundingClientRect() {
    this.timeline.record('read', `${this.tag}.getBoundingClientRect`);
    return (
      this.customRect ?? {
        left: 0,
        top: 0,
        right: this._clientWidth,
        bottom: this._clientHeight,
        width: this._clientWidth,
        height: this._clientHeight,
      }
    );
  }

  public appendChild<T extends FakeElement>(child: T): T {
    if (child.parentNode) child.parentNode.removeChild(child);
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
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }

  public remove(): void {
    if (this.parentNode) this.parentNode.removeChild(this);
  }

  public setAttribute(k: string, v: string): void {
    this.attributes.set(k, String(v));
  }
  public getAttribute(k: string): string | null {
    return this.attributes.get(k) ?? null;
  }
  public removeAttribute(k: string): void {
    this.attributes.delete(k);
  }
  public contains(target: unknown): boolean {
    if (target === this) return true;
    for (const c of this.children) {
      if (c.contains(target)) return true;
    }
    return false;
  }
  public addEventListener(type: string, fn: (ev: unknown) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  public removeEventListener(type: string, fn: (ev: unknown) => void): void {
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }
  public dispatchEvent(ev: { readonly type: string; readonly target?: unknown }): void {
    const list = this.listeners.get(ev.type);
    if (!list) return;
    for (const fn of [...list]) fn(ev);
  }
  public getContext(): null {
    return null;
  }
  public focus(): void {}
  public blur(): void {}
  public findByClass(token: string): FakeElement | null {
    if (this.classList.contains(token)) return this;
    for (const c of this.children) {
      const found = c.findByClass(token);
      if (found) return found;
    }
    return null;
  }
}

interface InstalledFakeHudEnv {
  readonly host: FakeElement;
  readonly timeline: ScrollTimeline;
  readonly pendingRafs: Map<number, (ts: number) => void>;
  flushRafs(): void;
  restore(): void;
}

let activeEnv: InstalledFakeHudEnv | null = null;

afterEach(() => {
  activeEnv?.restore();
  activeEnv = null;
});

function installFakeHudEnv(): InstalledFakeHudEnv {
  const keys = ['document', 'window', 'requestAnimationFrame', 'cancelAnimationFrame', 'HTMLElement'] as const;
  const prev = new Map<string, PropertyDescriptor | undefined>();
  for (const k of keys) prev.set(k, Object.getOwnPropertyDescriptor(globalThis, k));

  const timeline = new ScrollTimeline();
  const host = new FakeElement('div', timeline);
  const body = new FakeElement('body', timeline);
  body.appendChild(host);
  const pendingRafs = new Map<number, (ts: number) => void>();
  let nextRaf = 1;

  const raf = (cb: (ts: number) => void): number => {
    const id = nextRaf++;
    pendingRafs.set(id, cb);
    return id;
  };
  const caf = (id: number): void => {
    pendingRafs.delete(id);
  };

  const docObj = {
    body,
    documentElement: body,
    activeElement: null,
    createElement: (tag: string) => new FakeElement(tag, timeline),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const winObj = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    requestAnimationFrame: raf,
    cancelAnimationFrame: caf,
    addEventListener: () => {},
    removeEventListener: () => {},
    matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
  };

  Object.defineProperty(globalThis, 'document', { value: docObj, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: winObj, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'requestAnimationFrame', { value: raf, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'cancelAnimationFrame', { value: caf, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });

  const env: InstalledFakeHudEnv = {
    host,
    timeline,
    pendingRafs,
    flushRafs(): void {
      const batch = Array.from(pendingRafs.entries());
      pendingRafs.clear();
      for (const [, cb] of batch) cb(16);
    },
    restore(): void {
      for (const k of keys) {
        const desc = prev.get(k);
        if (desc) Object.defineProperty(globalThis, k, desc);
        else delete (globalThis as Record<string, unknown>)[k];
      }
    },
  };
  activeEnv = env;
  return env;
}

function makeHighRelicVm(relicCount: number): UiViewModel {
  const categories = ['combat', 'dungeon', 'pact'] as const;
  const relics: RelicView[] = Array.from({ length: relicCount }, (_, i) => ({
    id: `r69_b7u_relic_${i}`,
    name: `古器${i + 1}`,
    category: categories[i % categories.length]!,
    upside: `攻+${i + 1}`,
    downside: i % 2 === 0 ? `受击+${i + 1}%` : '无额外代价',
    charges: null,
    active: true,
  }));
  const tags: readonly RelicSynergyTag[] = ['ember', 'seal', 'echo', 'corrode'];
  const labels = ['余烬', '镇印', '幽鸣', '蚀渊'];
  const relicSynergies: RelicSynergyBadgeView[] = tags.map((tag, idx) => ({
    tag,
    label: labels[idx]!,
    count: 2,
    tier: 1 as const,
    nextThreshold: 3 as const,
    pillLabel: `✦ ${labels[idx]!} 2件`,
    activeBonusSummary: '增益 +8%',
    nextBonusSummary: '极鸣 +16%',
    tooltip: '共鸣说明',
  }));
  const baseExplore = createPreviewViewModelSource('dungeon').getSnapshot();
  return {
    ...baseExplore,
    relics,
    relicSynergies,
  };
}

// =============================================================================
// 1. R105 [P1-1] WebKit/Blink Amber Overflow Scrollbar Cascade Order
// =============================================================================

describe('R69-B7U [R105 P1-1]: WebKit/Blink amber overflow scrollbar thumb wins cascade over base rule', () => {
  it('places .nc-relic-list--overflow::-webkit-scrollbar-thumb strictly AFTER .nc-relic-list::-webkit-scrollbar-thumb with higher specificity and hover state', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const baseThumbIdx = css.indexOf('.nc-relic-list::-webkit-scrollbar-thumb');
    const baseHoverIdx = css.indexOf('.nc-relic-list::-webkit-scrollbar-thumb:hover');
    const overflowThumbIdx = css.lastIndexOf('.nc-relic-list--overflow::-webkit-scrollbar-thumb');
    const compoundThumbIdx = css.indexOf('.nc-relic-list.nc-relic-list--overflow::-webkit-scrollbar-thumb');
    const compoundHoverIdx = css.indexOf('.nc-relic-list.nc-relic-list--overflow::-webkit-scrollbar-thumb:hover');

    expect(baseThumbIdx).toBeGreaterThan(-1);
    expect(baseHoverIdx).toBeGreaterThan(baseThumbIdx);
    expect(
      overflowThumbIdx,
      '.nc-relic-list--overflow::-webkit-scrollbar-thumb must appear AFTER .nc-relic-list::-webkit-scrollbar-thumb',
    ).toBeGreaterThan(baseHoverIdx);
    expect(compoundThumbIdx).toBeGreaterThan(baseHoverIdx);
    expect(compoundHoverIdx).toBeGreaterThan(compoundThumbIdx);

    const blocks = extractStandaloneRuleBlocks(
      css,
      '.nc-relic-list.nc-relic-list--overflow::-webkit-scrollbar-thumb',
    );
    expect(blocks.join('\n')).toMatch(/background:\s*var\(--nc-amber-primary\)/);
  });
});

// =============================================================================
// 2. Visual V1 #2 + R102 [P2-7] + V1 #1/#4 — Battle & Boss Battle Polish
// =============================================================================

describe('R69-B7U Top #1: Battle coached [P] pact clarity, disabled cross-element left stripe & Boss HUD polish', () => {
  it('lifts coached enabled [P] pact button (.nc-battle-action-btn--pact.nc-btn--coach-pulse:where(:not(:disabled))) above normal amber with >= 11:1 contrast while preserving reduced-motion & :hover cascade', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const coachIdx = css.indexOf('.nc-btn--coach-pulse {');
    const reducedCoachIdx = css.indexOf('[data-nc-motion="reduced"] .nc-btn--coach-pulse');
    const pactCoachSelector = '.nc-battle-action-btn--pact.nc-btn--coach-pulse:where(:not(:disabled))';
    const pactCoachIdx = css.indexOf(pactCoachSelector);
    expect(coachIdx).toBeGreaterThan(-1);
    expect(pactCoachIdx, 'coached [P] rule must appear after .nc-btn--coach-pulse').toBeGreaterThan(coachIdx);
    expect(
      reducedCoachIdx,
      'reduced-motion 2px amber ring must appear after (0,2,0) coached [P] rule so static ring wins',
    ).toBeGreaterThan(pactCoachIdx);

    const blocks = extractStandaloneRuleBlocks(css, pactCoachSelector);
    expect(blocks.length).toBeGreaterThan(0);
    const body = blocks.at(-1)!;
    const bgMatch = /background:\s*rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([0-9.]+)\s*\)/.exec(body);
    const fgMatch = /color:\s*(#[0-9a-fA-F]{6})/.exec(body);
    expect(bgMatch).not.toBeNull();
    expect(fgMatch).not.toBeNull();

    const bgAlpha = Number(bgMatch![4]);
    expect(bgAlpha, 'coached [P] fill alpha must be opaque enough (>= 0.92) to never wash out').toBeGreaterThanOrEqual(0.92);

    const panelBg = resolveCssHexVar(css, '--nc-bg-panel');
    const compBg = compositeRgbaOver(
      Number(bgMatch![1]),
      Number(bgMatch![2]),
      Number(bgMatch![3]),
      bgAlpha,
      panelBg,
    );
    const cr = contrastRatio(parseHexColor(fgMatch![1]!), compBg);
    expect(cr, `coached [P] contrast ${cr.toFixed(2)}:1 must be >= 11.0:1`).toBeGreaterThanOrEqual(11.0);
  });

  it('R102 [P2-7]: preserves 2px solid cross-element left stripe on :disabled battle action buttons for all 5 elements', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const disabledBaseIdx = css.indexOf('.nc-battle-action-btn:disabled {');
    expect(disabledBaseIdx).toBeGreaterThan(-1);

    const disabledFill = compositeRgbaOver(14, 20, 34, 0.92, resolveCssHexVar(css, '--nc-bg-panel'));
    for (const [el, cssVar] of [
      ['metal', '--nc-el-metal'],
      ['wood', '--nc-el-wood'],
      ['water', '--nc-el-water'],
      ['fire', '--nc-el-fire'],
      ['earth', '--nc-el-earth'],
    ] as const) {
      const sel = `.nc-battle-action-btn[data-cross-element="${el}"]:disabled`;
      const idx = css.indexOf(sel);
      expect(idx, `${sel} must appear after .nc-battle-action-btn:disabled`).toBeGreaterThan(disabledBaseIdx);
      const body = extractStandaloneRuleBlocks(css, sel).at(-1) ?? '';
      expect(body).toMatch(new RegExp(`border-left:\\s*2px\\s+solid\\s+var\\(${cssVar}\\)`));
      const cr = contrastRatio(resolveCssHexVar(css, cssVar), disabledFill);
      expect(cr, `${el} disabled stripe contrast ${cr.toFixed(2)}:1 >= 3.0:1`).toBeGreaterThanOrEqual(3.0);
    }
  });

  it('brightens Boss battle negative factor chips and gives 1080p dense action buttons & party cards breathing room', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const negSel = '.nc-binding-factors > .nc-factor-chip--neg';
    const negBody = extractStandaloneRuleBlocks(css, negSel).at(-1) ?? '';
    expect(negBody).toMatch(/color:\s*#FFD8D0/i);
    const bgMatch = /background:\s*rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([0-9.]+)\s*\)/.exec(negBody);
    expect(bgMatch).not.toBeNull();
    const compBg = compositeRgbaOver(
      Number(bgMatch![1]),
      Number(bgMatch![2]),
      Number(bgMatch![3]),
      Number(bgMatch![4]),
      resolveCssHexVar(css, '--nc-bg-panel'),
    );
    expect(contrastRatio(parseHexColor('#FFD8D0'), compBg)).toBeGreaterThanOrEqual(11.0);

    const blocks1680 = extractMediaBlocks(
      css,
      /@media\s*\(\s*min-width:\s*1680px\s*\)\s*and\s*\(\s*min-height:\s*940px\s*\)/,
    );
    const joined1680 = blocks1680.join('\n');
    expect(joined1680).toMatch(
      /\.nc-battle-actions\.nc-battle-actions--dense\s+\.nc-battle-action-btn\s*\{[^}]*font-size:\s*var\(--nc-fs-sm\)/,
    );
    expect(joined1680).toMatch(
      /\.nc-party-slot-wrap\s*>\s*\.nc-party-slot:not\(\.nc-party-slot--empty\)\s*\{[^}]*padding-bottom:\s*(?:9|10)px/,
    );
  });
});

// =============================================================================
// 3. Visual V1 #3 + R102 [P1-2] (Codex) & V1 #7 + R102 [P2-6] (BaseCamp)
// =============================================================================

describe('R69-B7U Top #2 & #3: Codex bottom feather clearance & BaseCamp unlocked relic distinction + sticky embark seal', () => {
  it('R102 [P1-2]: clears .nc-codex-grid-pane last row >= 6px above 18px bottom feather mask via .nc-codex-body > .nc-codex-grid-pane', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const body = extractStandaloneRuleBlocks(css, '.nc-codex-body > .nc-codex-grid-pane').at(-1) ?? '';
    const pbMatch = /padding-bottom:\s*(\d+)px/.exec(body);
    expect(pbMatch, 'Expected .nc-codex-body > .nc-codex-grid-pane padding-bottom').not.toBeNull();
    expect(Number(pbMatch![1])).toBeGreaterThanOrEqual(24);

    const detailBody =
      extractStandaloneRuleBlocks(
        css,
        '.nc-codex-detail-wrap.nc-codex-detail-wrap--has-more-below > .nc-codex-detail-pane',
      ).at(-1) ?? '';
    const detailPb = /padding-bottom:\s*(\d+)px/.exec(detailBody);
    expect(detailPb).not.toBeNull();
    expect(Number(detailPb![1])).toBeGreaterThanOrEqual(48);
  });

  it('distinguishes unlocked-available BaseCamp loadout chips with solid teal border and seals squad-col padding-bottom: 0 at 1080p & 720p (R102 [P2-6])', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const unlockedSel =
      '.nc-btn.nc-basecamp-loadout-chip:not(.nc-basecamp-loadout-chip--locked):not(.nc-basecamp-loadout-chip--selected):not(:disabled)';
    const unlockedBody = extractStandaloneRuleBlocks(css, unlockedSel).at(-1) ?? '';
    expect(unlockedBody).toMatch(/border-style:\s*solid/);
    expect(unlockedBody).toMatch(/border-color:\s*var\(--nc-ally-teal\)/);
    const teal = resolveCssHexVar(css, '--nc-ally-teal');
    const inkDeep = resolveCssHexVar(css, '--nc-ink-deep');
    expect(contrastRatio(teal, inkDeep)).toBeGreaterThanOrEqual(4.5);

    const blocks1080 = extractMediaBlocks(
      css,
      /@media\s*\(\s*min-width:\s*1680px\s*\)\s*and\s*\(\s*min-height:\s*940px\s*\)/,
    );
    const blocks720 = extractMediaBlocks(
      css,
      /@media\s*\(\s*max-width:\s*1600px\s*\)\s*and\s*\(\s*max-height:\s*780px\s*\)/,
    );
    expect(blocks1080.join('\n')).toMatch(
      /\.nc-basecamp-body\s*>\s*\.nc-basecamp-squad-col\s*\{[^}]*padding-bottom:\s*0\b/,
    );
    expect(blocks720.join('\n')).toMatch(
      /\.nc-basecamp-body\s*>\s*\.nc-basecamp-squad-col\s*\{[^}]*padding-bottom:\s*0\b/,
    );
  });
});

// =============================================================================
// 4. R105 [P2-2]: Zero 1-Frame `estHidden` Flicker & Zero Burst Write->Read Reflow
// =============================================================================

describe('R69-B7U [R105 P2-2]: Passive scroll handlers avoid 1-frame +1->+N flicker and same-frame Write->Sync-Read burst reflow', () => {
  it('avoids ratio-estimated +N text flicker when scrolling up off bottom and performs 0 Write->Read sync layout reads across rapid scroll bursts', () => {
    const env = installFakeHudEnv();
    const hud = mountHud(env.host as unknown as HTMLElement, {});
    try {
      const vm = makeHighRelicVm(12);
      hud.update(vm, { isPreview: false });

      const relicList = env.host.findByClass('nc-relic-list')!;
      const overflowCue = env.host.findByClass('nc-relic-overflow-cue')!;
      const synergyStrip = env.host.findByClass('nc-synergy-strip')!;

      relicList.clientHeight = 56;
      relicList.scrollHeight = 168;
      relicList.setScrollTopSilent(0);
      relicList.customRect = { left: 0, top: 0, right: 360, bottom: 56, width: 360, height: 56 };
      for (let i = 0; i < relicList.children.length; i += 1) {
        const row = Math.floor(i / 4);
        const col = i % 4;
        relicList.children[i]!.customRect = {
          left: col * 88,
          top: row * 28,
          right: col * 88 + 84,
          bottom: (row + 1) * 28,
          width: 84,
          height: 26,
        };
      }

      synergyStrip.clientWidth = 300;
      synergyStrip.scrollWidth = 440;
      synergyStrip.setScrollLeftSilent(0);
      synergyStrip.customRect = { left: 0, top: 0, right: 300, bottom: 24, width: 300, height: 24 };
      const lastPill = synergyStrip.lastElementChild!;
      lastPill.customRect = { left: 380, top: 0, right: 440, bottom: 20, width: 60, height: 20 };

      // Flush initial measurement -> authoritative 4 hidden below row 2 (or 4..8 depending on rects)
      env.flushRafs();
      expect(relicList.classList.contains('nc-relic-list--overflow')).toBe(true);
      expect(overflowCue.hidden).toBe(false);
      expect(overflowCue.textContent).toBe('▾ +4 可滚');

      // 1. Mid-scroll burst (staying above bottom) performs ZERO DOM writes and ZERO heavy layout reads
      env.timeline.reset();
      for (let k = 1; k <= 6; k += 1) {
        relicList.setScrollTopSilent(k * 8);
        relicList.dispatchEvent({ type: 'scroll', target: relicList });
      }
      expect(env.timeline.events.filter((e) => e.kind === 'write')).toHaveLength(0);
      expect(
        env.timeline.events.filter(
          (e) =>
            e.kind === 'read' &&
            (e.op.endsWith('getBoundingClientRect') ||
              e.op.endsWith('clientHeight') ||
              e.op.endsWith('scrollHeight')),
        ),
      ).toHaveLength(0);
      expect(overflowCue.textContent).toBe('▾ +4 可滚');

      // 2. Scroll to bottom clears overflow & hides cue immediately, then flush rAF at bottom
      relicList.setScrollTopSilent(112);
      relicList.dispatchEvent({ type: 'scroll', target: relicList });
      expect(relicList.classList.contains('nc-relic-list--overflow')).toBe(false);
      expect(overflowCue.hidden).toBe(true);

      for (let i = 0; i < relicList.children.length; i += 1) {
        const row = Math.floor(i / 4);
        const col = i % 4;
        relicList.children[i]!.customRect = {
          left: col * 88,
          top: row * 28 - 112,
          right: col * 88 + 84,
          bottom: (row + 1) * 28 - 112,
          width: 84,
          height: 26,
        };
      }
      env.flushRafs();
      expect(relicList.classList.contains('nc-relic-list--overflow')).toBe(false);

      // 3. Scroll slightly upward off the bottom edge (scrollTop = 104, 8px above bottom):
      //    MUST restore `.nc-relic-list--overflow` & cue using lastAuthoritativeRelicHiddenCount ('▾ +4 可滚'),
      //    NEVER writing a fake ratio-estimated '▾ +1 可滚' that flickers on next rAF!
      env.timeline.reset();
      relicList.setScrollTopSilent(104);
      relicList.dispatchEvent({ type: 'scroll', target: relicList });
      expect(relicList.classList.contains('nc-relic-list--overflow')).toBe(true);
      expect(overflowCue.hidden).toBe(false);
      expect(
        overflowCue.textContent,
        'Must reuse authoritative +4 count instead of ratio-estimated +1 flicker',
      ).toBe('▾ +4 可滚');
      expect(
        env.timeline.events.filter(
          (e) =>
            e.kind === 'read' &&
            (e.op.endsWith('getBoundingClientRect') ||
              e.op.endsWith('clientHeight') ||
              e.op.endsWith('scrollHeight')),
        ),
      ).toHaveLength(0);

      // 4. Rapid synergyStrip scroll burst does ZERO getBoundingClientRect/clientWidth/scrollWidth reads
      env.timeline.reset();
      for (let k = 1; k <= 5; k += 1) {
        synergyStrip.setScrollLeftSilent(k * 10);
        synergyStrip.dispatchEvent({ type: 'scroll', target: synergyStrip });
      }
      expect(env.timeline.events.filter((e) => e.kind === 'write')).toHaveLength(0);
      expect(
        env.timeline.events.filter(
          (e) =>
            e.kind === 'read' &&
            (e.op.endsWith('getBoundingClientRect') ||
              e.op.endsWith('clientWidth') ||
              e.op.endsWith('scrollWidth')),
        ),
      ).toHaveLength(0);

      // 5. Shrinking relic list or emptying resets lastAuthoritativeRelicHiddenCount so stale counts never leak
      hud.update(makeHighRelicVm(0), { isPreview: false });
      env.flushRafs();
      expect(relicList.classList.contains('nc-relic-list--overflow')).toBe(false);
      expect(overflowCue.hidden).toBe(true);

      hud.update(makeHighRelicVm(10), { isPreview: false });
      relicList.clientHeight = 56;
      relicList.scrollHeight = 140;
      relicList.setScrollTopSilent(84); // already at bottom before first rAF measurement
      relicList.dispatchEvent({ type: 'scroll', target: relicList });
      // Before authoritative measurement on new list, scrolling up off bottom must NOT flash stale '+4' from old 12-relic run
      relicList.setScrollTopSilent(40);
      relicList.dispatchEvent({ type: 'scroll', target: relicList });
      expect(overflowCue.textContent).not.toBe('▾ +4 可滚');
    } finally {
      hud.destroy();
    }
  });
});

// =============================================================================
// 5. Hard CSS & Source Redlines
// =============================================================================

describe('R69-B7U Redlines: balanced CSS braces, media query order & zero forbidden tokens', () => {
  it('keeps styles.css braces balanced, 780px media before 660px, and zero forbidden properties', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    let depth = 0;
    for (let i = 0; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') depth -= 1;
      expect(depth).toBeGreaterThanOrEqual(0);
    }
    expect(depth).toBe(0);
    expect(css).not.toMatch(/\b100vh\b/i);
    expect(css).not.toMatch(/\bbackdrop-filter\s*:\s*(?!\s*none\b)/i);
    expect(css).not.toMatch(/filter\s*:\s*[^;]*blur\(/i);

    const idx780 = css.indexOf('@media (max-height: 780px)');
    const idx660 = css.indexOf('@media (max-height: 660px)');
    if (idx780 >= 0 && idx660 >= 0) {
      expect(idx780).toBeLessThan(idx660);
    }
  });
});
