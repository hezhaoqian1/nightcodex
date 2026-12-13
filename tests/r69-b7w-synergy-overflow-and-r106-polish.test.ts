/**
 * R69-B7W Regression & Polish Suite (RED-FIRST):
 *
 * 1. [R107-Play-1][P1]: Visible `.nc-synergy-overflow-cue` (`▸ +N 共鸣` / `▸ 可横滚`) in `.nc-relic-header`,
 *    synced via existing coalesced rAF (0 sync layout reads on hud.update / resize / scroll),
 *    flicker-free scroll restore via cached authoritative hidden count, clean destroy() teardown,
 *    plus amber scrollbar thumb & dashed right-edge cue on `.nc-synergy-strip.nc-synergy-strip--overflow`.
 * 2. [R107-Play-3][P2]: Crisp visual separation (`gap >= 5px`, lifted chip surface & semantic borders)
 *    on `.nc-binding-factors.nc-binding-factors--compact > .nc-factor-chip` (F5 Boss compact factors).
 * 3. V4-B7U live catch: Preview-mode unlocked BaseCamp loadout chips (`:disabled:not(--locked):not(--selected)`)
 *    preserve solid teal border & primary text while keeping `cursor: not-allowed` and dashed `--locked` pills.
 * 4. R106 [P2-3]: `.nc-skill-slot--inspected > .nc-battle-action-btn[data-cross-element="..."]`
 *    (enabled & :disabled) preserves 2px solid WuXing element left stripe instead of amber shorthand overwrite.
 * 5. R106 [P1]: Simultaneous `corrode`, `emberRim`, `lowHpCrisis`, and `sealSlowShackle` plinth rings
 *    achieve strictly positive ink clearance (`minDist > (lwA + lwB) * 0.5`) across ALL pairs on BOTH
 *    front-row (`size=112`) and back-row (`size=84, 86`) while staying `bottomEdge <= 379.5` with 0 `withAlpha`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import { mountHud } from '../src/ui/hud';
import type { RelicSynergyBadgeView, RelicSynergyTag } from '../src/ui/viewModel';
import * as paletteMod from '../src/render/palette';
import { PALETTE } from '../src/render/palette';
import { drawUnitStatusAuras, type UnitStatusAuraInput } from '../src/render/statusAura';

const REPO_ROOT = process.cwd();

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function stripTsComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

function parseHexColor(hex: string): readonly [number, number, number] {
  const clean = hex.trim().replace(/^#/, '');
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

function compositeOver(
  fgHex: string,
  alpha: number,
  bgHex: string,
): readonly [number, number, number] {
  const [fr, fg, fb] = parseHexColor(fgHex);
  const [br, bg, bb] = parseHexColor(bgHex);
  return [
    Math.round(fr * alpha + br * (1 - alpha)),
    Math.round(fg * alpha + bg * (1 - alpha)),
    Math.round(fb * alpha + bb * (1 - alpha)),
  ];
}

function relLuminance(rgb: readonly [number, number, number]): number {
  const lin = rgb.map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * lin[0]! + 0.7152 * lin[1]! + 0.0722 * lin[2]!;
}

function contrastRatioRgb(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
): number {
  const la = relLuminance(a);
  const lb = relLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

// =============================================================================
// Minimal Headless DOM for HUD Synergy Overflow Cue Tests
// =============================================================================

interface FakeListenerEntry {
  readonly type: string;
  readonly listener: (ev: unknown) => void;
}

class FakeClassList {
  private readonly tokens = new Set<string>();

  public add(...items: string[]): void {
    for (const item of items) {
      if (item.trim().length > 0) this.tokens.add(item.trim());
    }
  }

  public remove(...items: string[]): void {
    for (const item of items) {
      this.tokens.delete(item.trim());
    }
  }

  public toggle(token: string, force?: boolean): boolean {
    if (force === undefined) {
      if (this.tokens.has(token)) {
        this.tokens.delete(token);
        return false;
      }
      this.tokens.add(token);
      return true;
    }
    if (force) {
      this.tokens.add(token);
      return true;
    }
    this.tokens.delete(token);
    return false;
  }

  public contains(token: string): boolean {
    return this.tokens.has(token);
  }

  public setFromString(raw: string): void {
    this.tokens.clear();
    for (const part of raw.split(/\s+/)) {
      if (part.length > 0) this.tokens.add(part);
    }
  }

  public toString(): string {
    return [...this.tokens].join(' ');
  }
}

class FakeElement {
  public readonly tagName: string;
  public readonly classList = new FakeClassList();
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners: FakeListenerEntry[] = [];
  public parentNode: FakeElement | null = null;
  public hidden = false;
  public disabled = false;
  public type = '';
  public title = '';
  public textContent = '';
  public width = 0;
  public height = 0;
  public scrollLeft = 0;
  public layoutReadCount = 0;
  public simulatedClientWidth = 0;
  public simulatedPillWidth = 74;
  public simulatedPillGap = 4;

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }

  public get clientWidth(): number {
    this.layoutReadCount += 1;
    return this.simulatedClientWidth;
  }

  public get scrollWidth(): number {
    this.layoutReadCount += 1;
    const totalW =
      this.children.length > 0
        ? this.children.length * this.simulatedPillWidth +
          Math.max(0, this.children.length - 1) * this.simulatedPillGap
        : 0;
    return Math.max(this.simulatedClientWidth, totalW);
  }

  public get lastElementChild(): FakeElement | null {
    return this.children.length > 0 ? this.children[this.children.length - 1]! : null;
  }

  public getBoundingClientRect(): { left: number; top: number; right: number; width: number; height: number } {
    this.layoutReadCount += 1;
    if (this.parentNode && this.parentNode.classList.contains('nc-synergy-strip')) {
      const idx = this.parentNode.children.indexOf(this);
      const pw = this.parentNode.simulatedPillWidth;
      const gap = this.parentNode.simulatedPillGap;
      const left = idx * (pw + gap) - this.parentNode.scrollLeft;
      return { left, top: 0, right: left + pw, width: pw, height: 22 };
    }
    return {
      left: 0,
      top: 0,
      right: this.simulatedClientWidth,
      width: this.simulatedClientWidth,
      height: 28,
    };
  }

  public get className(): string {
    return this.classList.toString();
  }

  public set className(value: string) {
    this.classList.setFromString(value);
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  public appendChild(child: FakeElement): FakeElement {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public remove(): void {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx >= 0) this.parentNode.children.splice(idx, 1);
    this.parentNode = null;
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }

  public addEventListener(type: string, listener: (ev: unknown) => void): void {
    this.listeners.push({ type, listener });
  }

  public removeEventListener(type: string, listener: (ev: unknown) => void): void {
    const idx = this.listeners.findIndex((e) => e.type === type && e.listener === listener);
    if (idx >= 0) this.listeners.splice(idx, 1);
  }

  public dispatchEvent(type: string, ev: unknown = {}): void {
    for (const entry of [...this.listeners]) {
      if (entry.type === type) entry.listener(ev);
    }
  }

  public getContext(): Record<string, unknown> {
    return {
      save() {},
      restore() {},
      scale() {},
      clearRect() {},
      fillRect() {},
      strokeRect() {},
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      arc() {},
      ellipse() {},
      rect() {},
      quadraticCurveTo() {},
      bezierCurveTo() {},
      fill() {},
      stroke() {},
      clip() {},
      translate() {},
      rotate() {},
      setTransform() {},
      setLineDash() {},
      drawImage() {},
      fillText() {},
      strokeText() {},
      measureText: () => ({ width: 8 }),
      createLinearGradient: () => ({ addColorStop() {} }),
      createRadialGradient: () => ({ addColorStop() {} }),
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      globalAlpha: 1,
      font: '',
      textAlign: 'left',
      textBaseline: 'alphabetic',
    };
  }

  public findByClass(token: string): FakeElement | null {
    if (this.classList.contains(token)) return this;
    for (const c of this.children) {
      const found = c.findByClass(token);
      if (found) return found;
    }
    return null;
  }
}

const DOM_KEYS = [
  'window',
  'document',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
  'HTMLCanvasElement',
] as const;

interface InstalledEnv {
  readonly host: FakeElement;
  readonly pendingRafs: Map<number, FrameRequestCallback>;
  dispatchResize(): void;
  flushAllRafs(): number;
  restore(): void;
}

let activeEnv: InstalledEnv | null = null;

function installEnv(): InstalledEnv {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_KEYS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const host = new FakeElement('div');
  const pendingRafs = new Map<number, FrameRequestCallback>();
  const winListeners: FakeListenerEntry[] = [];
  let nextRafId = 1;

  const doc = {
    activeElement: null as FakeElement | null,
    createElement: (tag: string) => new FakeElement(tag),
    addEventListener() {},
    removeEventListener() {},
  };

  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener(type: string, listener: (ev: unknown) => void) {
      winListeners.push({ type, listener });
    },
    removeEventListener(type: string, listener: (ev: unknown) => void) {
      const idx = winListeners.findIndex((e) => e.type === type && e.listener === listener);
      if (idx >= 0) winListeners.splice(idx, 1);
    },
    matchMedia: () => ({ matches: false }),
    requestAnimationFrame(cb: FrameRequestCallback): number {
      const id = nextRafId++;
      pendingRafs.set(id, cb);
      return id;
    },
    cancelAnimationFrame(id: number): void {
      pendingRafs.delete(id);
    },
  };

  Object.defineProperty(globalThis, 'Node', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLCanvasElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });

  return {
    host,
    pendingRafs,
    dispatchResize() {
      for (const e of [...winListeners]) {
        if (e.type === 'resize') e.listener({});
      }
    },
    flushAllRafs() {
      let ran = 0;
      while (pendingRafs.size > 0 && ran < 20) {
        const entries = [...pendingRafs.entries()];
        pendingRafs.clear();
        for (const [, cb] of entries) {
          cb(16.7 * (ran + 1));
          ran += 1;
        }
      }
      return ran;
    },
    restore() {
      for (const key of DOM_KEYS) {
        const desc = saved.get(key);
        if (desc) Object.defineProperty(globalThis, key, desc);
        else delete (globalThis as Record<string, unknown>)[key];
      }
    },
  };
}

function makeSynergies(count: number): RelicSynergyBadgeView[] {
  const tags: readonly RelicSynergyTag[] = ['corrode', 'seal', 'echo', 'ember', 'bond', 'sustain'];
  const labels = ['蚀渊', '刻印', '幽鸣', '残薪', '灵契', '续命'];
  return Array.from({ length: count }, (_, i) => ({
    tag: tags[i % tags.length]!,
    label: labels[i % labels.length]!,
    count: i === 0 ? 3 : 2,
    tier: (i === 0 ? 2 : 1) as 1 | 2,
    nextThreshold: i === 0 ? null : (3 as const),
    pillLabel: i === 0 ? `❖ ${labels[i % labels.length]!} 3件` : `✦ ${labels[i % labels.length]!} 2件`,
    activeBonusSummary: '测试 +5%',
    nextBonusSummary: null,
    tooltip: `测试共鸣 ${labels[i % labels.length]!}`,
  }));
}

afterEach(() => {
  activeEnv?.restore();
  activeEnv = null;
});

// =============================================================================
// 1. [R107-Play-1][P1]: Visible `.nc-synergy-overflow-cue` + Zero Sync Reflow
// =============================================================================

describe('R69-B7W [R107-Play-1][P1]: Visible synergy overflow cue & zero-reflow sync', () => {
  it('shows exact hidden synergy count (`▸ +2 共鸣`) in relicHeader without sync layout reads, updates cleanly on scroll/resize/shrink, and resets on destroy()', () => {
    activeEnv = installEnv();
    const hud = mountHud(activeEnv.host as unknown as HTMLElement);
    try {
      const baseVm = createPreviewViewModelSource('battle').getSnapshot();
      const relicHeader = activeEnv.host.findByClass('nc-relic-header')!;
      const strip = activeEnv.host.findByClass('nc-synergy-strip')!;
      const cue = activeEnv.host.findByClass('nc-synergy-overflow-cue');

      expect(cue, '.nc-synergy-overflow-cue must be mounted in HUD').not.toBeNull();
      expect(cue!.parentNode, 'cue must live in .nc-relic-header so overflow-x/mask never clips it').toBe(relicHeader);
      expect(cue!.hidden).toBe(true);

      // 6 pills x 74px + 5 x 4px = 464px in 312px strip => pills 0..3 fit (right=308<=312), pills 4 & 5 overflow (right=386, 464) => +2 hidden!
      strip.simulatedClientWidth = 312;
      strip.simulatedPillWidth = 74;
      strip.simulatedPillGap = 4;
      strip.scrollLeft = 0;
      strip.layoutReadCount = 0;

      hud.update({ ...baseVm, relicSynergies: makeSynergies(6) }, { isPreview: false });
      expect(strip.layoutReadCount, 'hud.update must not synchronously read synergy strip layout').toBe(0);
      expect(activeEnv.pendingRafs.size).toBeGreaterThan(0);

      activeEnv.flushAllRafs();
      expect(strip.classList.contains('nc-synergy-strip--overflow')).toBe(true);
      expect(cue!.hidden).toBe(false);
      expect(cue!.textContent).toBe('▸ +2 共鸣');
      expect(cue!.title).toContain('2');
      expect(cue!.getAttribute('aria-label')).toContain('2');

      // Scroll to right edge (scrollLeft = 152 => lastPill.right = 464 - 152 = 312 <= 312 + 2) -> 0 sync reads, cue hides immediately
      strip.layoutReadCount = 0;
      strip.scrollLeft = 152;
      strip.dispatchEvent('scroll');
      expect(strip.layoutReadCount, 'scroll handler must stay zero-reflow').toBe(0);
      expect(strip.classList.contains('nc-synergy-strip--overflow')).toBe(false);
      expect(cue!.hidden).toBe(true);

      // Scroll back left before rAF flush -> restores cached authoritative `+2` without 1-frame flicker (`+1 -> +2`)
      strip.scrollLeft = 0;
      strip.dispatchEvent('scroll');
      expect(strip.layoutReadCount).toBe(0);
      expect(cue!.hidden).toBe(false);
      expect(cue!.textContent).toBe('▸ +2 共鸣');

      // Widen viewport so all 6 fit (470 >= 464) -> cue clears cleanly
      strip.simulatedClientWidth = 470;
      activeEnv.dispatchResize();
      activeEnv.flushAllRafs();
      expect(strip.classList.contains('nc-synergy-strip--overflow')).toBe(false);
      expect(cue!.hidden).toBe(true);
      expect(cue!.textContent).toBe('');

      // Narrow viewport again -> resize re-measures overflow; then shrink synergies 6 -> 3 (230px <= 312px) -> cue hides
      strip.simulatedClientWidth = 312;
      activeEnv.dispatchResize();
      activeEnv.flushAllRafs();
      expect(cue!.hidden).toBe(false);
      expect(cue!.textContent).toBe('▸ +2 共鸣');

      hud.update({ ...baseVm, relicSynergies: makeSynergies(3) }, { isPreview: false });
      activeEnv.flushAllRafs();
      expect(cue!.hidden).toBe(true);

      // Re-open overflow, scroll to right edge, then resize while at right edge -> stale +2 cache MUST reset so scrolling left falls back to `▸ 可横滚` instead of flashing stale `+2`
      hud.update({ ...baseVm, relicSynergies: makeSynergies(6) }, { isPreview: false });
      activeEnv.flushAllRafs();
      expect(cue!.hidden).toBe(false);
      expect(cue!.textContent).toBe('▸ +2 共鸣');

      strip.scrollLeft = 152;
      strip.dispatchEvent('scroll');
      activeEnv.flushAllRafs();
      expect(cue!.hidden).toBe(true);

      // Resize at right edge (hasRightOverflow remains false, so cache is cleared and not repopulated)
      strip.simulatedClientWidth = 314;
      activeEnv.dispatchResize();
      activeEnv.flushAllRafs();
      expect(cue!.hidden).toBe(true);

      // Scroll back left synchronously before rAF -> shows generic `▸ 可横滚` (0 stale +2 flicker) then rAF commits exact count
      strip.scrollLeft = 0;
      strip.dispatchEvent('scroll');
      expect(cue!.hidden).toBe(false);
      expect(cue!.textContent).toBe('▸ 可横滚');
      activeEnv.flushAllRafs();
      expect(cue!.textContent).toBe('▸ +2 共鸣');

      // Verify destroy() clears cue state cleanly
      hud.destroy();
      expect(cue!.hidden).toBe(true);
      expect(cue!.textContent).toBe('');
      expect(cue!.getAttribute('aria-label')).toBeNull();
    } finally {
      hud.destroy();
    }
  });

  it('styles .nc-synergy-overflow-cue at WCAG AA/AAA and places amber .nc-synergy-strip--overflow scrollbar thumb after base rule', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));

    expect(css).toMatch(/\.nc-synergy-overflow-cue\s*\{[^}]*border:\s*1px\s+solid\s+var\(--nc-ally-teal\)/);
    expect(css).toMatch(/\.nc-synergy-overflow-cue\s*\{[^}]*color:\s*var\(--nc-jade-bright\)/);

    // WCAG AA/AAA math: --nc-jade-bright (#7AD4C8) over rgba(20,44,52,0.94) on #12192B
    const bg = compositeOver('#142C34', 0.94, '#12192B');
    const ratio = contrastRatioRgb(parseHexColor('#7AD4C8'), bg);
    expect(ratio, `.nc-synergy-overflow-cue contrast ${ratio.toFixed(2)}:1 >= 7.0:1 AAA`).toBeGreaterThanOrEqual(7.0);

    expect(css).toMatch(/\.nc-synergy-overflow-cue\s*\{[^}]*padding:\s*0\s+5px/);
    expect(css).toMatch(/\.nc-synergy-strip\s*\{[^}]*border-right:\s*2px\s+solid\s+transparent/);
    const baseOverflowIdx = css.indexOf('.nc-synergy-strip--overflow {');
    const denseThumbIdx = css.indexOf('.nc-synergy-strip--dense::-webkit-scrollbar-thumb');
    const overflowRuleIdx = css.indexOf('.nc-synergy-strip.nc-synergy-strip--overflow {');
    const overflowThumbIdx = css.indexOf('.nc-synergy-strip.nc-synergy-strip--overflow::-webkit-scrollbar-thumb');
    expect(baseOverflowIdx).toBeGreaterThan(-1);
    expect(denseThumbIdx).toBeGreaterThan(-1);
    expect(overflowRuleIdx, 'unmasked overflow rule must follow base --overflow rule').toBeGreaterThan(baseOverflowIdx);
    expect(overflowThumbIdx, 'amber overflow scrollbar thumb must appear after base & dense thumb rules').toBeGreaterThan(denseThumbIdx);
    expect(css).toMatch(
      /\.nc-synergy-strip\.nc-synergy-strip--overflow\s*\{[^}]*border-right:\s*2px\s+dashed[^}]*var\(--nc-ink-deep\)\s+100%/s,
    );
    expect(css).toMatch(
      /\.nc-binding-factors\.nc-binding-factors--compact\s*>\s*\.nc-factor-chip\s*\{\s*padding:\s*2px\s+7px/,
    );
  });
});

// =============================================================================
// 2. [R107-Play-3][P2], V4-B7U Live Catch, and R106 [P2-3] CSS Guarantees
// =============================================================================

describe('R69-B7W CSS Polish: F5 compact binding factors, preview BaseCamp chip, and inspected cross-element stripe', () => {
  it('separates .nc-binding-factors.nc-binding-factors--compact chips with >= 5px gap and lifted high-contrast surfaces', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    expect(css).toMatch(/\.nc-binding-factors\.nc-binding-factors--compact\s*\{[^}]*gap:\s*5px/);
    expect(css).toMatch(
      /\.nc-binding-factors\.nc-binding-factors--compact\s*>\s*\.nc-factor-chip\s*\{[^}]*padding:\s*1px\s+6px/,
    );
    expect(css).toMatch(
      /\.nc-binding-factors\.nc-binding-factors--compact\s*>\s*\.nc-factor-chip--pos\s*\{[^}]*border-color:\s*var\(--nc-ally-teal\)/,
    );
    expect(css).toMatch(
      /\.nc-binding-factors\.nc-binding-factors--compact\s*>\s*\.nc-factor-chip--clan\s*\{[^}]*border-color:\s*var\(--nc-amber-primary\)/,
    );
    expect(css).toMatch(
      /\.nc-binding-factors\.nc-binding-factors--compact\s*>\s*\.nc-factor-chip--neg\s*\{[^}]*color:\s*#FFD8D0/i,
    );

    // WCAG AA/AAA check for all 4 compact chip tones over #12192B bar
    expect(contrastRatioRgb(parseHexColor('#EDE6D6'), compositeOver('#182238', 0.94, '#12192B'))).toBeGreaterThanOrEqual(7.0);
    expect(contrastRatioRgb(parseHexColor('#68C3B7'), compositeOver('#122A30', 0.94, '#12192B'))).toBeGreaterThanOrEqual(7.0);
    expect(contrastRatioRgb(parseHexColor('#F2C57C'), compositeOver('#2E2212', 0.94, '#12192B'))).toBeGreaterThanOrEqual(7.0);
    expect(contrastRatioRgb(parseHexColor('#FFD8D0'), compositeOver('#441620', 0.94, '#12192B'))).toBeGreaterThanOrEqual(7.0);
  });

  it('keeps unlocked BaseCamp loadout chips solid teal when :disabled in preview mode (after dashed locked rule)', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const dashedDisabledRule =
      '.nc-btn.nc-basecamp-loadout-chip:disabled:not(.nc-basecamp-loadout-chip--selected)';
    const previewUnlockedRule =
      '.nc-btn.nc-basecamp-loadout-chip:disabled:not(.nc-basecamp-loadout-chip--locked):not(.nc-basecamp-loadout-chip--selected)';

    const dashedIdx = css.indexOf(dashedDisabledRule);
    const unlockedIdx = css.indexOf(previewUnlockedRule);
    expect(dashedIdx).toBeGreaterThan(-1);
    expect(unlockedIdx, 'preview unlocked solid-teal rule must appear after dashed disabled rule').toBeGreaterThan(dashedIdx);

    const blockStart = css.indexOf('{', unlockedIdx);
    const blockEnd = css.indexOf('}', blockStart);
    const block = css.slice(blockStart, blockEnd + 1);
    expect(block).toContain('border-style: solid');
    expect(block).toContain('border-color: var(--nc-ally-teal)');
    expect(block).toContain('cursor: not-allowed');
  });

  it('preserves 2px solid WuXing element left stripe on inspected battle action buttons (enabled & :disabled)', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const inspectedIdx = css.indexOf('.nc-skill-slot--inspected > .nc-battle-action-btn');
    expect(inspectedIdx).toBeGreaterThan(-1);

    for (const el of ['metal', 'wood', 'water', 'fire', 'earth'] as const) {
      const enabledSel = `.nc-skill-slot--inspected > .nc-battle-action-btn[data-cross-element="${el}"]`;
      const disabledSel = `.nc-skill-slot--inspected > .nc-battle-action-btn[data-cross-element="${el}"]:disabled`;
      const enabledIdx = css.indexOf(enabledSel);
      const disabledIdx = css.indexOf(disabledSel);
      expect(enabledIdx, `${enabledSel} must follow inspected amber rule`).toBeGreaterThan(inspectedIdx);
      expect(disabledIdx, `${disabledSel} must follow inspected amber rule`).toBeGreaterThan(inspectedIdx);

      const blockStart = css.indexOf('{', Math.max(enabledIdx, disabledIdx));
      const blockEnd = css.indexOf('}', blockStart);
      const block = css.slice(blockStart, blockEnd + 1);
      expect(block).toContain(`border-left: 2px solid var(--nc-el-${el})`);
    }
  });
});

// =============================================================================
// 3. R106 [P1]: Zero Plinth Ring Ink Overlap Across ALL 4 Rings (Front & Back)
// =============================================================================

interface RecordedEllipse {
  readonly x: number;
  readonly y: number;
  readonly rx: number;
  readonly ry: number;
  readonly start: number;
  readonly end: number;
}

interface RecordedStroke {
  readonly style: string;
  readonly lineWidth: number;
  readonly lineDash: readonly number[];
  readonly ellipses: readonly RecordedEllipse[];
}

function createPlinthRecorder(): { readonly ctx: CanvasRenderingContext2D; readonly strokes: RecordedStroke[] } {
  const strokes: RecordedStroke[] = [];
  let strokeStyle = '';
  let lineWidth = 1;
  let globalAlpha = 1;
  let lineDash: number[] = [];
  let ellipses: RecordedEllipse[] = [];
  const stack: Array<{ strokeStyle: string; lineWidth: number; globalAlpha: number; lineDash: number[] }> = [];

  const ctx = {
    get strokeStyle() { return strokeStyle; },
    set strokeStyle(v: string) { strokeStyle = String(v); },
    get fillStyle() { return ''; },
    set fillStyle(_v: unknown) {},
    get lineWidth() { return lineWidth; },
    set lineWidth(v: number) { lineWidth = v; },
    get globalAlpha() { return globalAlpha; },
    set globalAlpha(v: number) { globalAlpha = v; },
    lineCap: 'butt',
    lineJoin: 'miter',
    save() {
      stack.push({ strokeStyle, lineWidth, globalAlpha, lineDash: lineDash.slice() });
    },
    restore() {
      const top = stack.pop();
      if (top) {
        strokeStyle = top.strokeStyle;
        lineWidth = top.lineWidth;
        globalAlpha = top.globalAlpha;
        lineDash = top.lineDash;
      }
    },
    beginPath() { ellipses = []; },
    closePath() {},
    moveTo() {},
    lineTo() {},
    arc() {},
    quadraticCurveTo() {},
    ellipse(x: number, y: number, rx: number, ry: number, _rot: number, start: number, end: number) {
      ellipses.push({ x, y, rx, ry, start, end });
    },
    setLineDash(segs: readonly number[]) { lineDash = segs.slice(); },
    fill() {},
    stroke() {
      strokes.push({
        style: strokeStyle,
        lineWidth,
        lineDash: lineDash.slice(),
        ellipses: ellipses.slice(),
      });
    },
    createRadialGradient() {
      return { addColorStop() {} };
    },
  } as unknown as CanvasRenderingContext2D;

  return { ctx, strokes };
}

function minArcPairGap(
  a: readonly RecordedEllipse[],
  b: readonly RecordedEllipse[],
): number {
  let minDist = Number.POSITIVE_INFINITY;
  const samples = 200;
  for (const ea of a) {
    for (let i = 0; i <= samples; i += 1) {
      const t1 = ea.start + ((ea.end - ea.start) * i) / samples;
      const x1 = ea.x + ea.rx * Math.cos(t1);
      const y1 = ea.y + ea.ry * Math.sin(t1);
      for (const eb of b) {
        for (let j = 0; j <= samples; j += 1) {
          const t2 = eb.start + ((eb.end - eb.start) * j) / samples;
          const x2 = eb.x + eb.rx * Math.cos(t2);
          const y2 = eb.y + eb.ry * Math.sin(t2);
          const d = Math.hypot(x1 - x2, y1 - y2);
          if (d < minDist) minDist = d;
        }
      }
    }
  }
  return minDist;
}

function matchesHex(style: string, hex: string): boolean {
  const s = style.trim().toLowerCase();
  if (s === hex.toLowerCase()) return true;
  const [r, g, b] = parseHexColor(hex);
  const m = /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(s);
  return m !== null && Number(m[1]) === r && Number(m[2]) === g && Number(m[3]) === b;
}

describe('R69-B7W [R106 P1]: Zero ink overlap across all 4 simultaneous plinth rings (front & back rows)', () => {
  it('separates corrode, emberRim, lowHpCrisis (ink), and sealSlowShackle (ink) with strictly positive ink clearance on front-row (112) and back-row (84, 86)', () => {
    const withAlphaSpy = vi.spyOn(paletteMod, 'withAlpha');
    try {
      const configs: ReadonlyArray<{ readonly label: string; readonly size: number; readonly isFront: boolean; readonly y: number }> = [
        { label: 'front-112', size: 112, isFront: true, y: 392 },
        { label: 'back-84', size: 84, isFront: false, y: 334 },
        { label: 'back-86', size: 86, isFront: false, y: 334 },
      ];

      for (const cfg of configs) {
        const plinthY = cfg.y + cfg.size * 0.37;
        const rec = createPlinthRecorder();
        const input: UnitStatusAuraInput = {
          x: 640,
          y: cfg.y,
          plinthX: 640,
          plinthY,
          size: cfg.size,
          isFront: cfg.isFront,
          hp: 18,
          maxHp: 100,
          shield: 0,
          weakness: 0,
          statuses: [],
          clanTelemetry: {
            corrodeStacks: 3,
            corrodeDefShred: 6,
            corrodeEotDamage: 9,
            sealStacks: 2,
            sealSlow: 2,
            echoStacks: 0,
            pendingEcho: 0,
            emberStacks: 2,
            emberBonusPct: 16,
          },
          animTimeSec: 1.2,
          reducedMotion: true,
          reducedStimulus: false,
          layer: 'underlay',
        };

        drawUnitStatusAuras(rec.ctx, input);

        const corrode = rec.strokes.find(
          (s) => s.ellipses.length === 1 && matchesHex(s.style, PALETTE.clanCorrode),
        );
        const emberRim = rec.strokes.find(
          (s) => s.ellipses.length === 1 && matchesHex(s.style, PALETTE.amberPrimary),
        );
        const crisisInks = rec.strokes.filter(
          (s) => s.ellipses.length === 1 && s.lineDash.length > 0 && matchesHex(s.style, PALETTE.inkDeep),
        );
        const shackleInk = rec.strokes.find(
          (s) => s.ellipses.length === 1 && s.lineDash.length === 0 && matchesHex(s.style, PALETTE.inkDeep),
        );

        expect(corrode, `${cfg.label}: corrode plinth arc`).toBeDefined();
        expect(emberRim, `${cfg.label}: ember plinth rim`).toBeDefined();
        expect(crisisInks, `${cfg.label}: 2 lowHpCrisis ink arcs`).toHaveLength(2);
        expect(shackleInk, `${cfg.label}: sealSlowShackle ink ring`).toBeDefined();

        const rings = [
          { name: 'corrode', ellipses: corrode!.ellipses, lw: corrode!.lineWidth },
          { name: 'emberRim', ellipses: emberRim!.ellipses, lw: emberRim!.lineWidth },
          {
            name: 'lowHpCrisis',
            ellipses: crisisInks.flatMap((c) => c.ellipses),
            lw: crisisInks[0]!.lineWidth,
          },
          { name: 'sealSlowShackle', ellipses: shackleInk!.ellipses, lw: shackleInk!.lineWidth },
        ] as const;

        for (let i = 0; i < rings.length; i += 1) {
          for (let j = i + 1; j < rings.length; j += 1) {
            const a = rings[i]!;
            const b = rings[j]!;
            const centerGap = minArcPairGap(a.ellipses, b.ellipses);
            const inkClearance = centerGap - (a.lw + b.lw) * 0.5;
            expect(
              inkClearance,
              `${cfg.label}: ${a.name} vs ${b.name} inkClearance=${inkClearance.toFixed(2)}px (centerGap=${centerGap.toFixed(2)}px) must be > 0`,
            ).toBeGreaterThan(0);
          }
        }

        if (!cfg.isFront) {
          for (const r of rings) {
            for (const e of r.ellipses) {
              const bottomEdge = e.y + e.ry + r.lw * 0.5;
              expect(
                bottomEdge,
                `${cfg.label}: ${r.name} bottomEdge=${bottomEdge.toFixed(2)} must stay <= 379.5`,
              ).toBeLessThanOrEqual(379.5);
            }
          }
        }
      }

      expect(withAlphaSpy, '0 per-frame withAlpha() calls in plinth ring underlay').toHaveBeenCalledTimes(0);
    } finally {
      withAlphaSpy.mockRestore();
    }
  });
});

// =============================================================================
// 4. Hard Redlines: Balanced CSS Braces, Media Order & Source Hygiene
// =============================================================================

describe('R69-B7W Redlines: CSS structural integrity & zero forbidden patterns', () => {
  it('keeps styles.css braces balanced, max-height 780px before 660px, and zero forbidden properties', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    let depth = 0;
    for (let i = 0; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') depth -= 1;
      expect(depth, `CSS brace depth dipped negative at offset ${i}`).toBeGreaterThanOrEqual(0);
    }
    expect(depth).toBe(0);

    const idx780 = css.indexOf('@media (max-height: 780px)');
    const idx660 = css.indexOf('@media (max-height: 660px)');
    expect(idx780).toBeGreaterThan(-1);
    expect(idx660).toBeGreaterThan(idx780);

    expect(css).not.toMatch(/\b100vh\b/i);
    expect(css).not.toMatch(/#(?:000|000000|fff|ffffff)\b/i);
    expect(css).not.toMatch(/\bbackdrop-filter\s*:\s*(?!\s*none\b)/i);
    const tsIgnoreDirective = '@' + 'ts-ignore';
    const eslintDisableDirective = 'eslint-' + 'disable';
    const westernStar = '\u2605';
    expect(css).not.toContain(westernStar);

    for (const rel of ['src/ui/hud.ts', 'src/render/statusAura.ts', 'tests/r69-b7w-synergy-overflow-and-r106-polish.test.ts']) {
      const raw = readRepoFile(rel);
      const code = stripTsComments(raw);
      expect(code, `no explicit any in ${rel}`).not.toMatch(/:\s*any\b|\bas\s+any\b/);
      expect(raw, `no ts suppression in ${rel}`).not.toContain(tsIgnoreDirective);
      expect(raw, `no lint suppression in ${rel}`).not.toContain(eslintDisableDirective);
      if (rel.startsWith('src/')) {
        expect(code, `no innerHTML in ${rel}`).not.toContain('.innerHTML');
        expect(code, `no Math.random in ${rel}`).not.toContain('Math.random');
        expect(code, `no JSON.stringify in ${rel}`).not.toContain('JSON.stringify');
      }
    }
  });
});
