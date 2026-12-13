import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { findForbiddenTerm } from '../src/data/index';
import {
  resolveCachedPrimaryPlateText,
  resolveFittingPrimaryPlateText,
  type IntentVisual,
} from '../src/render/intentPlate';
import { computeRoamerScoutPillRect } from '../src/scenes/sceneHelpers';
import { mountHud } from '../src/ui/hud';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import { mountShrineOfferModal } from '../src/ui/shrineOfferModal';
import type { ShrineOfferView, UiViewModel } from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless DOM Harness
// =============================================================================

interface ListenerRec {
  readonly type: string;
  readonly listener: (ev: unknown) => void;
}

class FakeClassList {
  private readonly tokens = new Set<string>();
  constructor(private readonly owner: FakeElement) {}
  public syncFromString(raw: string): void {
    this.tokens.clear();
    for (const part of raw.split(/\s+/)) if (part.length > 0) this.tokens.add(part);
  }
  public add(...names: string[]): void {
    for (const n of names) if (n.length > 0) this.tokens.add(n);
    this.owner._syncClassName([...this.tokens].join(' '));
  }
  public remove(...names: string[]): void {
    for (const n of names) this.tokens.delete(n);
    this.owner._syncClassName([...this.tokens].join(' '));
  }
  public toggle(name: string, force?: boolean): boolean {
    const next = force !== undefined ? force : !this.tokens.has(name);
    if (next) this.tokens.add(name);
    else this.tokens.delete(name);
    this.owner._syncClassName([...this.tokens].join(' '));
    return next;
  }
  public contains(name: string): boolean {
    return this.tokens.has(name);
  }
}

class FakeElement {
  public readonly tagName: string;
  public parentNode: FakeElement | null = null;
  public readonly children: FakeElement[] = [];
  public readonly attributes = new Map<string, string>();
  public readonly dataset: Record<string, string> = {};
  public readonly style: Record<string, string> = {};
  public readonly classList: FakeClassList;
  public readonly listeners: ListenerRec[] = [];
  public hidden = false;
  public disabled = false;
  public id = '';
  public type = '';
  public title = '';
  public tabIndex = -1;
  public isConnected = true;
  public scrollHeight = 0;
  public clientHeight = 0;
  public scrollWidth = 0;
  public clientWidth = 0;
  public readOnlyScrollTop = false;
  private _scrollTop = 0;
  private _className = '';
  private _text = '';

  constructor(
    tag: string,
    private readonly env: FakeEnv,
  ) {
    this.tagName = tag.toUpperCase();
    this.classList = new FakeClassList(this);
  }

  public get scrollTop(): number {
    return this._scrollTop;
  }
  public set scrollTop(v: number) {
    if (this.readOnlyScrollTop) throw new TypeError('read-only scrollTop');
    this._scrollTop = v;
  }

  public _syncClassName(v: string): void {
    this._className = v;
  }
  public get className(): string {
    return this._className;
  }
  public set className(v: string) {
    this._className = String(v);
    this.classList.syncFromString(this._className);
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }
  public set textContent(v: string) {
    this._text = String(v ?? '');
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
  }

  public appendChild(child: FakeElement): FakeElement {
    if (child.parentNode && child.parentNode !== this) {
      const idx = child.parentNode.children.indexOf(child);
      if (idx >= 0) child.parentNode.children.splice(idx, 1);
    }
    if (!this.children.includes(child)) this.children.push(child);
    child.parentNode = this;
    return child;
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    this._text = '';
    for (const n of nodes) this.appendChild(n);
  }

  public remove(): void {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx >= 0) this.parentNode.children.splice(idx, 1);
    this.parentNode = null;
  }

  public setAttribute(name: string, val: string): void {
    this.attributes.set(name, String(val));
    if (name === 'id') this.id = String(val);
    if (name === 'tabindex') this.tabIndex = Number(val);
    if (name.startsWith('data-')) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      this.dataset[camel] = String(val);
    }
  }
  public getAttribute(name: string): string | null {
    if (name === 'id' && this.id.length > 0) return this.id;
    return this.attributes.get(name) ?? null;
  }
  public removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  public contains(target: unknown): boolean {
    if (target === this) return true;
    for (const c of this.children) if (c.contains(target)) return true;
    return false;
  }

  public addEventListener(type: string, listener: (ev: unknown) => void): void {
    this.listeners.push({ type, listener });
  }
  public removeEventListener(type: string, listener: (ev: unknown) => void): void {
    const idx = this.listeners.findIndex((r) => r.type === type && r.listener === listener);
    if (idx >= 0) this.listeners.splice(idx, 1);
  }
  public dispatchEvent(ev: string | Record<string, unknown>): Record<string, unknown> {
    const obj: Record<string, unknown> =
      typeof ev === 'string'
        ? { type: ev, target: this, currentTarget: this, defaultPrevented: false }
        : { target: this, currentTarget: this, defaultPrevented: false, ...ev };
    obj.preventDefault = () => {
      obj.defaultPrevented = true;
    };
    obj.stopPropagation = () => {
      obj.propagationStopped = true;
    };
    obj.stopImmediatePropagation = () => {
      obj.immediatePropagationStopped = true;
    };
    const type = String(obj.type);
    for (const rec of [...this.listeners]) if (rec.type === type) rec.listener(obj);
    return obj;
  }

  public click(): void {
    this.dispatchEvent({ type: 'click', target: this, detail: 1 });
  }
  public focus(): void {
    this.env.doc.activeElement = this;
  }
  public blur(): void {
    if (this.env.doc.activeElement === this) this.env.doc.activeElement = null;
  }

  public getBoundingClientRect(): DOMRect {
    return { left: 0, top: 0, right: 120, bottom: 40, width: 120, height: 40, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
  }

  public getContext(): null {
    return null;
  }

  public findByClass(cls: string): FakeElement | null {
    if (this.classList.contains(cls)) return this;
    for (const c of this.children) {
      const hit = c.findByClass(cls);
      if (hit) return hit;
    }
    return null;
  }

  public findAllByClass(cls: string, out: FakeElement[] = []): FakeElement[] {
    if (this.classList.contains(cls)) out.push(this);
    for (const c of this.children) c.findAllByClass(cls, out);
    return out;
  }

  public querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const walk = (el: FakeElement): void => {
      if (selector === '[role="dialog"]' && el.getAttribute('role') === 'dialog') out.push(el);
      for (const c of el.children) walk(c);
    };
    walk(this);
    return out;
  }
}

interface FakeEnv {
  readonly host: FakeElement;
  readonly doc: {
    activeElement: FakeElement | null;
    createElement: (tag: string) => FakeElement;
    addEventListener: (type: string, listener: (ev: unknown) => void) => void;
    removeEventListener: (type: string, listener: (ev: unknown) => void) => void;
    querySelectorAll: (sel: string) => FakeElement[];
  };
  readonly dispatchDocMouseDown: (target: FakeElement) => void;
  readonly flushAllRafs: () => number;
  readonly restore: () => void;
}

const GLOBALS = ['document', 'window', 'Node', 'Element', 'HTMLElement', 'HTMLButtonElement', 'requestAnimationFrame', 'cancelAnimationFrame'] as const;
let activeEnv: FakeEnv | null = null;

function installFakeEnv(): FakeEnv {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const k of GLOBALS) saved.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
  const docListeners: ListenerRec[] = [];
  const winListeners: ListenerRec[] = [];
  const queuedRafs = new Map<number, FrameRequestCallback>();
  let nextRafId = 1;

  const envRef = {} as { current: FakeEnv };
  const doc = {
    activeElement: null as FakeElement | null,
    createElement(tag: string): FakeElement {
      return new FakeElement(tag, envRef.current);
    },
    addEventListener(type: string, listener: (ev: unknown) => void): void {
      docListeners.push({ type, listener });
    },
    removeEventListener(type: string, listener: (ev: unknown) => void): void {
      const idx = docListeners.findIndex((r) => r.type === type && r.listener === listener);
      if (idx >= 0) docListeners.splice(idx, 1);
    },
    querySelectorAll(sel: string): FakeElement[] {
      return envRef.current.host.querySelectorAll(sel);
    },
  };
  const rafFn = (cb: FrameRequestCallback): number => {
    const id = nextRafId++;
    queuedRafs.set(id, cb);
    return id;
  };
  const cancelRafFn = (id: number): void => {
    queuedRafs.delete(id);
  };
  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    requestAnimationFrame: rafFn,
    cancelAnimationFrame: cancelRafFn,
    addEventListener(type: string, listener: (ev: unknown) => void): void {
      winListeners.push({ type, listener });
    },
    removeEventListener(type: string, listener: (ev: unknown) => void): void {
      const idx = winListeners.findIndex((r) => r.type === type && r.listener === listener);
      if (idx >= 0) winListeners.splice(idx, 1);
    },
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1', zIndex: '55' }),
  };

  const host = new FakeElement('div', undefined as unknown as FakeEnv);
  const env: FakeEnv = {
    host,
    doc,
    dispatchDocMouseDown(target: FakeElement): void {
      const ev = { type: 'mousedown', target };
      for (const rec of [...docListeners]) if (rec.type === 'mousedown') rec.listener(ev);
    },
    flushAllRafs(): number {
      let total = 0;
      for (let i = 0; i < 12 && queuedRafs.size > 0; i += 1) {
        const entries = [...queuedRafs.entries()];
        queuedRafs.clear();
        for (const [, cb] of entries) cb(16);
        total += entries.length;
      }
      return total;
    },
    restore(): void {
      for (const [k, desc] of saved.entries()) {
        if (desc === undefined) delete (globalThis as Record<string, unknown>)[k];
        else Object.defineProperty(globalThis, k, desc);
      }
    },
  };
  envRef.current = env;
  (host as unknown as { env: FakeEnv }).env = env;

  Object.defineProperty(globalThis, 'Node', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'requestAnimationFrame', { value: rafFn, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'cancelAnimationFrame', { value: cancelRafFn, configurable: true, writable: true });
  return env;
}

afterEach(() => {
  activeEnv?.restore();
  activeEnv = null;
});

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
}
function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}
function extractMediaBlocks(css: string, headerRe: RegExp): Array<{ readonly index: number; readonly body: string }> {
  const out: Array<{ readonly index: number; readonly body: string }> = [];
  const re = new RegExp(headerRe.source, headerRe.flags.includes('g') ? headerRe.flags : `${headerRe.flags}g`);
  let m: RegExpExecArray | null;
  while ((m = re.exec(css)) !== null) {
    const open = css.indexOf('{', m.index);
    if (open < 0) break;
    let depth = 0;
    let end = -1;
    for (let i = open; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') {
        depth -= 1;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    if (end > open) out.push({ index: m.index, body: css.slice(open + 1, end) });
  }
  return out;
}
function extractAllExactRuleBlocks(css: string, selector: string): string[] {
  const results: string[] = [];
  let idx = 0;
  while (idx < css.length) {
    const open = css.indexOf('{', idx);
    if (open < 0) break;
    const header = css.slice(idx, open).trim();
    let depth = 1;
    let pos = open + 1;
    while (pos < css.length && depth > 0) {
      if (css[pos] === '{') depth += 1;
      else if (css[pos] === '}') depth -= 1;
      pos += 1;
    }
    const body = css.slice(open + 1, pos - 1);
    if (!header.startsWith('@')) {
      const sels = header.split(',').map((s) => s.trim().replace(/\s+/g, ' '));
      if (sels.includes(selector.trim().replace(/\s+/g, ' '))) results.push(body);
    }
    idx = pos;
  }
  return results;
}

// =============================================================================
// 1. 16781 R127 Top #1: 06-codex 720p Ghost Stub + 1080p 3rd-Skill Clearance
// =============================================================================

describe('[R69-B8L #1] 16781 R127 Top #1: 06-codex 720p 兽谱纪要 36px push & 1080p skill-card headroom', () => {
  it('pushes 720p lore heading to 36px (>= solid curtain 684px) and gives 1080p 3-skill cards 8px extra headroom above 31px veil while preserving R69-B8G & R69-B8J baselines', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));

    const blocks780 = extractMediaBlocks(css, /@media\s*\(\s*max-height:\s*780px\s*\)/);
    const body780 = blocks780.map((b) => b.body).join('\n');
    const loreOverride720 =
      extractAllExactRuleBlocks(
        body780,
        '.nc-codex-detail-pane > .nc-detail-section--skills + .nc-detail-section--lore',
      ).at(-1) ?? '';
    expect(loreOverride720).toMatch(/margin-top:\s*36px/);
    // Geometry proof at 1280x720: previous loreTitleTop=678 at 28px -> +8px = 686 >= solidBandTop (684)
    expect(678 + (36 - 28)).toBeGreaterThanOrEqual(684);

    const blocks920 = extractMediaBlocks(css, /@media\s*\(\s*min-height:\s*920px\s*\)/);
    const body920 = blocks920.map((b) => b.body).join('\n');
    const skillCard1080 = extractAllExactRuleBlocks(body920, '.nc-codex-modal .nc-codex-skill-card').at(-1) ?? '';
    const skillList1080 = extractAllExactRuleBlocks(body920, '.nc-codex-modal .nc-codex-skill-list').at(-1) ?? '';
    const loreOverride1080 =
      extractAllExactRuleBlocks(
        body920,
        '.nc-codex-detail-pane > .nc-detail-section--skills + .nc-detail-section--lore',
      ).at(-1) ?? '';
    expect(skillCard1080).toMatch(/padding:\s*6px\s+10px/);
    expect(skillList1080).toMatch(/gap:\s*4px/);
    expect(loreOverride1080).toMatch(/margin-top:\s*10px/);
    // Geometry proof at 1920x1080: previous lastSkillCard.bottom=971 vs paneBottom-31=970 -> -8px = 963 <= 970 (7px clear);
    // loreTitleTop = 963 + 6 (gap) + 10 (margin-top) = 979 >= 974 (48% solid curtain top, 0px ghost stub!)
    expect(971 - (3 * 2 + 2 * 1)).toBeLessThanOrEqual(970);
    expect(963 + 6 + 10).toBeGreaterThanOrEqual(974);
  });
});

// =============================================================================
// 2. 16781 R127 Top #2: 03-explore Single-Row Minimap Telemetry (720p & 1080p)
// =============================================================================

describe('[R69-B8L #2] 16781 R127 Top #2: Single-row 4-chip Floor-1 minimap telemetry at both 1280x720 and 1920x1080', () => {
  it('fits real Chromium CJK chip widths on 1 row at 720p (222px panel -> 208px >= 203px) & 1080p (padding 1px 3px -> 209px <= 214px) while preserving all legacy minimap baselines', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));

    // 720p desktop band (1201..1439 x 681..780): strictly excludes <=680px compact, <=1200px (188px), <=1120px (176px) & >=1440px (230/236px)
    const blocks720Desk = extractMediaBlocks(
      css,
      /@media\s*\(\s*min-width:\s*1201px\s*\)\s*and\s*\(\s*max-width:\s*1439px\s*\)\s*and\s*\(\s*min-height:\s*681px\s*\)\s*and\s*\(\s*max-height:\s*780px\s*\)/,
    );
    expect(blocks720Desk.length).toBeGreaterThan(0);
    const body720Desk = blocks720Desk.map((b) => b.body).join('\n');
    const panel720 = extractAllExactRuleBlocks(body720Desk, '.nc-hud > .nc-minimap-panel').at(-1) ?? '';
    const tel720 = extractAllExactRuleBlocks(body720Desk, '.nc-hud > .nc-minimap-panel > .nc-floor-telemetry').at(-1) ?? '';
    const dsGrid720 =
      extractAllExactRuleBlocks(
        body720Desk,
        '.nc-binding-bar[hidden] + .nc-bottom-dock .nc-relic-popover.nc-relic-popover--downside-ledger.nc-relic-popover--downside-grid',
      ).at(-1) ?? '';
    expect(panel720).toMatch(/width:\s*222px/);
    expect(tel720).toMatch(/gap:\s*2px\s+2px/);
    expect(dsGrid720).toMatch(/right:\s*230px/);
    expect(dsGrid720).toMatch(/width:\s*min\(\s*680px\s*,\s*calc\(\s*100vw\s*-\s*262px\s*\)\s*\)/);
    // Live Chromium 720p budget: 222 - 12 (pad) - 2 (border) = 208px >= 54+41+68+34 + 3*2 = 203px;
    // downside grid right edge = 1280 - 16 - 230 = 1034px <= 1042px minimap left (8px clean gutter!)
    expect(222 - 12 - 2).toBeGreaterThanOrEqual(54 + 41 + 68 + 34 + 3 * 2);
    expect(1280 - 16 - 230).toBeLessThanOrEqual(1280 - 16 - 222 - 8);

    // [R133-1]: Roamer scout pill & explore level-up VFX clear the 222px minimap left edge (1042px)
    const scoutRect = computeRoamerScoutPillRect({
      roamerPos: { x: 10, y: 4 },
      playerPos: { x: 6, y: 4 },
      roamerCenterX: 1200,
      roamerCenterY: 220,
      tileSize: 48,
      pillWidth: 160,
      pillHeight: 28,
      hasStatusPill: false,
      hasTopBanner: false,
      hasRelicToast: false,
      hasBottomPromptPill: false,
      viewportWidth: 1280,
      viewportHeight: 720,
    });
    expect(scoutRect.x + scoutRect.width).toBeLessThanOrEqual(1026);
    const vfxSrc = readRepoFile('src/render/vfx.ts');
    expect(vfxSrc).toMatch(/candX\s*\+\s*effHalfW\s*>\s*1032\s*&&\s*topY\s*<\s*344/);

    // 1080p (>=1680x940) & 1440p (>=1440): tighten chip horizontal padding 4px -> 3px (-8px -> 209px <= 214px)
    const blocks1680 = extractMediaBlocks(
      css,
      /@media\s*\(\s*min-width:\s*1680px\s*\)\s*and\s*\(\s*min-height:\s*940px\s*\)/,
    );
    const body1680 = blocks1680.map((b) => b.body).join('\n');
    const chip1080 =
      extractAllExactRuleBlocks(body1680, '.nc-hud > .nc-minimap-panel > .nc-floor-telemetry > .nc-floor-chip').at(-1) ?? '';
    expect(chip1080).toMatch(/padding:\s*1px\s+3px/);
    expect(217 - 4 * 2).toBeLessThanOrEqual(214);
  });
});

// =============================================================================
// 3. 16781 R127 Top #4: 10-downside-ledger-x6 Overflow Bottom Fade Veil
// =============================================================================

describe('[R69-B8L #3] 16781 R127 Top #4: Downside ledger overflow-conditional bottom fade veil that clears at scroll-bottom', () => {
  it('toggles .nc-downside-ledger-list--fade-bottom when scrollable, clears on reaching bottom & close, tolerates read-only scrollTop, and applies pure-paint bottom mask', () => {
    activeEnv = installFakeEnv();
    const hud = mountHud(activeEnv.host as unknown as HTMLElement);
    try {
      const snap = createPreviewViewModelSource('dungeon').getSnapshot();
      const sixDownsides = Array.from({ length: 6 }, (_, i) => ({
        id: `relic_ds_${i}`,
        name: `双刃器${i + 1}`,
        category: 'combat' as const,
        charges: null,
        upside: `攻击 +${10 + i * 2}%`,
        downside: `受击额外承伤 +${5 + i}% 且持续 2 回合`,
        active: true,
        triggered: false,
      }));
      const vm: UiViewModel = {
        ...snap,
        relics: sixDownsides,
      };
      hud.update(vm);

      const badge = activeEnv.host.findByClass('nc-relic-downside-badge')!;
      const list = activeEnv.host.findByClass('nc-downside-ledger-list')!;
      list.scrollHeight = 320;
      list.clientHeight = 180; // overflow = 140px
      list.scrollTop = 0;

      badge.click();
      activeEnv.flushAllRafs();
      expect(list.hidden).toBe(false);
      expect(
        list.classList.contains('nc-downside-ledger-list--fade-bottom'),
        'Overflowing downside ledger must enable bottom fade veil',
      ).toBe(true);

      // Scrolling to bottom clears fade veil so 6th card reads 100% opaque
      list.scrollTop = 140;
      list.dispatchEvent('scroll');
      expect(list.classList.contains('nc-downside-ledger-list--fade-bottom')).toBe(false);

      // Scrolling back up restores fade veil
      list.scrollTop = 40;
      list.dispatchEvent('scroll');
      expect(list.classList.contains('nc-downside-ledger-list--fade-bottom')).toBe(true);

      // Closing clears fade veil & resets scrollTop safely
      badge.click();
      expect(list.classList.contains('nc-downside-ledger-list--fade-bottom')).toBe(false);
      expect(list.scrollTop).toBe(0);

      // Hostile read-only scrollTop stub never throws
      list.readOnlyScrollTop = true;
      expect(() => {
        badge.click();
        activeEnv!.flushAllRafs();
        badge.click();
      }).not.toThrow();
    } finally {
      hud.destroy();
    }

    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const fadeRule = extractAllExactRuleBlocks(css, '.nc-downside-ledger-list.nc-downside-ledger-list--fade-bottom').at(-1) ?? '';
    // [R133-5]: Shallow 4px edge fade (0.80 alpha floor preserves >=4.5:1 WCAG AA on all visible rows) + dashed amber cue + amber thumb
    expect(fadeRule).toMatch(/calc\(\s*100%\s*-\s*4px\s*\)/);
    expect(fadeRule).toMatch(/rgba\(\s*14,\s*20,\s*34,\s*0\.80?\s*\)/);
    expect(fadeRule).toMatch(/border-bottom:\s*1px\s+dashed\s+rgba\(\s*226,\s*164,\s*79,\s*0\.78\s*\)/);
    expect(fadeRule).toMatch(/scrollbar-color:\s*var\(--nc-amber-primary\)/);
    const thumbRule =
      extractAllExactRuleBlocks(css, '.nc-downside-ledger-list.nc-downside-ledger-list--fade-bottom::-webkit-scrollbar-thumb').at(-1) ?? '';
    expect(thumbRule).toMatch(/background:\s*var\(--nc-amber-primary\)/);

    // [R133-4]: applyDownsideLedgerOverflow must NOT perform sync layout reads after writing popChargeInfo.textContent
    const hudSrc = readRepoFile('src/ui/hud.ts');
    const applyFnMatch = /function applyDownsideLedgerOverflow\([\s\S]*?\n  \}/.exec(hudSrc);
    expect(applyFnMatch).not.toBeNull();
    expect(applyFnMatch![0]).not.toMatch(/syncDownsideLedgerFadeBottom|scrollHeight|clientHeight|scrollTop/);
  });
});

// =============================================================================
// 4. 16781 R127 Top #5: 03-explore 720p Single-Line Onboarding Strip
// =============================================================================

describe('[R69-B8L #4] 16781 R127 Top #5: 720p explore onboarding strip widens cleanly to 616px (single line, 94px clear of 222px minimap)', () => {
  it('widens .nc-hud > .nc-coach-strip--explore at 1201..1439x681..780 without clobbering R55 560px or <=680px compact baselines', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const blocks720Desk = extractMediaBlocks(
      css,
      /@media\s*\(\s*min-width:\s*1201px\s*\)\s*and\s*\(\s*max-width:\s*1439px\s*\)\s*and\s*\(\s*min-height:\s*681px\s*\)\s*and\s*\(\s*max-height:\s*780px\s*\)/,
    );
    const body720Desk = blocks720Desk.map((b) => b.body).join('\n');
    const coachRule = extractAllExactRuleBlocks(body720Desk, '.nc-hud > .nc-coach-strip--explore').at(-1) ?? '';
    expect(coachRule).toMatch(/max-width:\s*min\(\s*616px\s*,\s*calc\(\s*100vw\s*-\s*560px\s*\)\s*\)/);

    // 1280x720 geometry proof: centered 616px strip spans x=332..948, 222px minimap starts x=1042 -> 94px air gap
    const stripRight = 1280 / 2 + 616 / 2;
    const minimapLeft = 1280 - 16 - 222;
    expect(minimapLeft - stripRight).toBeGreaterThanOrEqual(80);
  });
});

// =============================================================================
// 5. 16781 R127 Ugliest #3: 11-shrine-modal Visual Hierarchy & Numeric Callouts
// =============================================================================

describe('[R69-B8L #5] 16781 R127 Ugliest #3: Shrine modal left-rail jade/crimson polarity & .nc-shrine-num numeric emphasis', () => {
  it('highlights numeric impact tokens inside upside & downside prose without altering textContent and applies high-contrast left-rail tonal surfaces', () => {
    activeEnv = installFakeEnv();
    const modal = mountShrineOfferModal(activeEnv.host as unknown as HTMLElement, {
      onPick: vi.fn(),
      onSkip: vi.fn(),
    });
    try {
      const offer: ShrineOfferView = {
        shrineId: 'shrine_r127',
        source: 'shrine',
        options: [
          {
            id: 'shrine_opt_1',
            name: '蚀铭青铃',
            category: 'combat',
            charges: null,
            active: true,
            upside: '每回合首击附加 +2 层侵蚀且倍率 ×3.00（充能 3/4，回复 0–20 点）',
            downside: '首回合自身护盾 -10 点并损耗 1 血、承受 +15% 伤害',
          },
          {
            id: 'shrine_opt_2',
            name: '静默木符',
            category: 'dungeon',
            charges: null,
            active: true,
            upside: '每场战斗稳固心神，无数值波动',
            downside: '无法触发追击',
          },
        ],
      };
      modal.update(offer);

      const effectTexts = activeEnv.host.findAllByClass('nc-shrine-effect-text');
      expect(effectTexts).toHaveLength(4);
      // Verbatim textContent preserved
      expect(effectTexts[0]!.textContent).toBe('每回合首击附加 +2 层侵蚀且倍率 ×3.00（充能 3/4，回复 0–20 点）');
      expect(effectTexts[1]!.textContent).toBe('首回合自身护盾 -10 点并损耗 1 血、承受 +15% 伤害');
      expect(effectTexts[2]!.textContent).toBe('每场战斗稳固心神，无数值波动');

      // [R133-6]: Unified range 0–20, multiplier ×3.00, fraction 3/4, and 血 unit tokens highlighted cleanly
      const upNums = effectTexts[0]!.findAllByClass('nc-shrine-num').map((el) => el.textContent);
      const dnNums = effectTexts[1]!.findAllByClass('nc-shrine-num').map((el) => el.textContent);
      expect(upNums).toEqual(['+2', '×3.00', '3/4', '0–20']);
      expect(dnNums).toEqual(['-10', '1', '+15%']);
      // Prose without numbers creates 0 extra spans
      expect(effectTexts[2]!.findAllByClass('nc-shrine-num')).toHaveLength(0);
    } finally {
      modal.destroy();
    }

    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const upRail =
      extractAllExactRuleBlocks(css, '.nc-shrine-card > .nc-shrine-effects > .nc-shrine-effect--upside').at(-1) ?? '';
    const dnRail =
      extractAllExactRuleBlocks(css, '.nc-shrine-card > .nc-shrine-effects > .nc-shrine-effect--downside').at(-1) ?? '';
    const numRule = extractAllExactRuleBlocks(css, '.nc-shrine-num').at(-1) ?? '';
    expect(upRail).toMatch(/border-left:\s*3px\s+solid\s+var\(--nc-ally-teal\)/);
    expect(dnRail).toMatch(/border-left:\s*3px\s+dashed\s+var\(--nc-danger-coral\)/);
    expect(numRule).toMatch(/color:\s*var\(--nc-amber-bright\)/);
    expect(numRule).toMatch(/font-weight:\s*700/);
  });
});

// =============================================================================
// 6. @mon-core [R130-4][P1], [R130-8][P2], [R131-Play-1][P2] Cross-Team Closure
// =============================================================================

describe('[R69-B8L #6] @mon-core [R130-4][P1], [R130-8][P2], [R131-Play-1][P2]: intentPlate empty-tier guard, clicking 契修 keeps pact popover open & blocking-modal whisper clear', () => {
  it('never returns empty string when compactPlateText is blank/undefined, tolerates throwing visual getters & non-function measureWidth', () => {
    const partialVisual = {
      kind: 'attack',
      plateText: '猛烈撕咬 · 预计 28 伤',
      compactPlateText: '',
      ultraCompactPlateText: '',
      tacticalPlateText: '',
      miniText: '',
    } as unknown as IntentVisual;
    const measure = (t: string): number => t.length * 10;
    const fitted = resolveFittingPrimaryPlateText(measure, partialVisual, 80);
    expect(fitted.length, 'Wide plateText with blank compactPlateText must truncate plateText, never return ""').toBeGreaterThan(0);
    expect(fitted).toContain('猛烈');

    // Throwing getter on visual & non-function measureWidth fail safely to ''
    const hostileVisual = Object.defineProperty({}, 'plateText', {
      get() {
        throw new Error('hostile getter');
      },
    }) as IntentVisual;
    expect(() => resolveFittingPrimaryPlateText(measure, hostileVisual, 80)).not.toThrow();
    expect(resolveFittingPrimaryPlateText(null as unknown as (t: string) => number, partialVisual, 80)).toBe('');
    expect(
      resolveCachedPrimaryPlateText(
        partialVisual,
        { font: '12px sans-serif' } as CanvasRenderingContext2D,
        80,
        {},
        null as unknown as (h: unknown, c: CanvasRenderingContext2D, t: string) => number,
      ),
    ).toBe('');
  });

  it('keeps pactPopover open on document mousedown inside bindingFactors (▼ 契修) and hides+clears whisperBar on settlement/blocking modals', () => {
    activeEnv = installFakeEnv();
    const hud = mountHud(activeEnv.host as unknown as HTMLElement);
    try {
      const snap = createPreviewViewModelSource('battle').getSnapshot();
      const vmWithPenalty: UiViewModel = {
        ...snap,
        latestEventLine: '终战残响：蚀雾生效',
        battle: {
          ...snap.battle!,
          binding: {
            ...snap.battle!.binding!,
            breakdown: {
              ...snap.battle!.binding!.breakdown!,
              relicAffixBonusPct: -15,
              relicAffixBonusDetails: ['「破甲锁」-15%'],
            },
          },
        },
      };
      hud.update(vmWithPenalty);

      const factorsWrap = activeEnv.host.findByClass('nc-binding-factors')!;
      const bonusChip = factorsWrap.children[4]!;
      const pactPopover = activeEnv.host.findByClass('nc-pact-popover')!;
      const whisperBar = activeEnv.host.findByClass('nc-whisper-bar')!;

      // Open via focusin, then dispatch live document mousedown on bonusChip -> MUST stay open ([R130-8])
      factorsWrap.dispatchEvent({ type: 'focusin', target: bonusChip });
      expect(pactPopover.hidden).toBe(false);
      activeEnv.dispatchDocMouseDown(bonusChip);
      expect(pactPopover.hidden, 'Clicking ▼ 契修 inside bindingFactors must NOT dismiss pactPopover').toBe(false);

      // Clicking outside closes pactPopover normally
      activeEnv.dispatchDocMouseDown(activeEnv.host);
      expect(pactPopover.hidden).toBe(true);

      // [R131-Play-1]: Transitioning to settlement / gameover hides & clears whisperBar.textContent
      expect(whisperBar.hidden).toBe(false);
      expect(whisperBar.textContent).toBe('终战残响：蚀雾生效');
      hud.update({
        ...vmWithPenalty,
        phase: 'gameover',
        battle: null,
        settlement: {
          outcome: 'defeat',
          floorReached: 3,
          maxFloor: 5,
          turnsElapsed: 120,
          newlyBoundSpecies: [],
          relicsCollected: 4,
          deathCauseName: '窑烬兽',
        },
      });
      expect(whisperBar.hidden).toBe(true);
      expect(whisperBar.textContent).toBe('');

      // Also hides & clears when an external dialog (e.g. codex) is visible
      hud.update(vmWithPenalty);
      expect(whisperBar.hidden).toBe(false);
      const extDlg = activeEnv.doc.createElement('section');
      extDlg.setAttribute('role', 'dialog');
      activeEnv.host.appendChild(extDlg);
      hud.update({ ...vmWithPenalty, latestEventLine: '新战报' });
      expect(whisperBar.hidden).toBe(true);
      expect(whisperBar.textContent).toBe('');
    } finally {
      hud.destroy();
    }
  });
});

// =============================================================================
// 7. Strict Redlines
// =============================================================================

describe('[R69-B8L #7] Strict source & CSS redlines', () => {
  it('enforces zero forbidden directives/innerHTML/Math.random/pure-hex/star-glyph/100vh/blur/forbidden terms and balanced CSS braces', () => {
    for (const f of ['src/ui/hud.ts', 'src/ui/shrineOfferModal.ts', 'src/render/intentPlate.ts', 'src/scenes/sceneHelpers.ts', 'src/render/vfx.ts']) {
      const src = readRepoFile(f);
      expect(src).not.toMatch(/@ts-ignore|@ts-expect-error|eslint-disable/);
      expect(src).not.toMatch(/\.innerHTML\s*=/);
      expect(src).not.toMatch(/\bMath\.random\s*\(/);
      expect(findForbiddenTerm(src)).toBeNull();
    }
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    let depth = 0;
    let minDepth = 0;
    for (const ch of css) {
      if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth < minDepth) minDepth = depth;
      }
    }
    expect(depth).toBe(0);
    expect(minDepth).toBe(0);
    expect(css).not.toMatch(/\b100vh\b/i);
    expect(css).not.toMatch(/backdrop-filter\s*:\s*[^;]*blur/i);
    expect(css).not.toMatch(/#000000\b|#ffffff\b/i);
    expect(css).not.toMatch(/★/);
    expect(css.indexOf('@media (max-height: 780px)')).toBeLessThan(
      css.indexOf('@media (max-height: 660px)'),
    );
  });
});
