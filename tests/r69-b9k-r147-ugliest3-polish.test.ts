import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { createDefaultMetaProgress } from '../src/save/progression';
import { mountBaseCampOverlay } from '../src/ui/baseCampOverlay';
import { buildLiveBaseCampView } from '../src/ui/baseCampView';
import { mountShrineOfferModal } from '../src/ui/shrineOfferModal';
import type { ShrineOfferView } from '../src/ui/viewModel';

// =============================================================================
// Minimal Isolated Fake DOM Harness (0 global leakage)
// =============================================================================

type Listener = (event: Record<string, unknown>) => void;

class FakeClassList {
  private readonly tokens = new Set<string>();
  constructor(private readonly owner: FakeElement) {}
  setFromString(raw: string): void {
    this.tokens.clear();
    for (const t of raw.split(/\s+/)) {
      if (t) this.tokens.add(t);
    }
  }
  toString(): string {
    return Array.from(this.tokens).join(' ');
  }
  add(...names: string[]): void {
    for (const n of names) if (n) this.tokens.add(n);
    this.owner._syncClassName();
  }
  remove(...names: string[]): void {
    for (const n of names) this.tokens.delete(n);
    this.owner._syncClassName();
  }
  toggle(name: string, force?: boolean): boolean {
    if (force === undefined) {
      if (this.tokens.has(name)) {
        this.tokens.delete(name);
        this.owner._syncClassName();
        return false;
      }
      this.tokens.add(name);
      this.owner._syncClassName();
      return true;
    }
    if (force) this.tokens.add(name);
    else this.tokens.delete(name);
    this.owner._syncClassName();
    return force;
  }
  contains(name: string): boolean {
    return this.tokens.has(name);
  }
}

class FakeElement {
  readonly tagName: string;
  id = '';
  hidden = false;
  disabled = false;
  tabIndex = 0;
  type = '';
  title = '';
  value = '';
  width = 0;
  height = 0;
  scrollTop = 0;
  scrollHeight = 0;
  clientHeight = 0;
  parentNode: FakeElement | null = null;
  parentElement: FakeElement | null = null;
  children: FakeElement[] = [];
  dataset: Record<string, string> = {};
  style: Record<string, string | ((k: string, v: string) => void)> & {
    setProperty(k: string, v: string): void;
  } = {
    setProperty(k: string, v: string): void {
      this[k] = v;
    },
  };
  readonly attributes = new Map<string, string>();
  readonly listeners = new Map<string, Set<Listener>>();
  readonly classList: FakeClassList;
  private _className = '';
  private _text = '';

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
    this.classList = new FakeClassList(this);
  }

  get className(): string {
    return this._className;
  }
  set className(val: string) {
    this._className = String(val ?? '');
    this.classList.setFromString(this._className);
  }
  _syncClassName(): void {
    this._className = this.classList.toString();
  }

  get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }
  set textContent(val: string | null) {
    this._text = val == null ? '' : String(val);
    for (const c of this.children) {
      c.parentNode = null;
      c.parentElement = null;
    }
    this.children = [];
  }

  get childNodes(): FakeElement[] {
    return this.children;
  }
  get firstChild(): FakeElement | null {
    return this.children[0] ?? null;
  }
  get lastChild(): FakeElement | null {
    return this.children[this.children.length - 1] ?? null;
  }

  appendChild<T extends FakeElement>(child: T): T {
    if (child.tagName === '#DOCUMENT-FRAGMENT') {
      const moved = [...child.children];
      child.children = [];
      for (const m of moved) this.appendChild(m);
      return child;
    }
    if (child.parentNode) child.remove();
    child.parentNode = this;
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  insertBefore<T extends FakeElement>(child: T, ref: FakeElement | null): T {
    if (ref === null) return this.appendChild(child);
    if (child.parentNode) child.remove();
    const idx = this.children.indexOf(ref);
    if (idx < 0) return this.appendChild(child);
    child.parentNode = this;
    child.parentElement = this;
    this.children.splice(idx, 0, child);
    return child;
  }

  removeChild<T extends FakeElement>(child: T): T {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
      child.parentElement = null;
    }
    return child;
  }

  replaceChildren(...nodes: Array<FakeElement | string>): void {
    for (const c of this.children) {
      c.parentNode = null;
      c.parentElement = null;
    }
    this.children = [];
    this._text = '';
    for (const n of nodes) {
      if (typeof n === 'string') this._text += n;
      else this.appendChild(n);
    }
  }

  remove(): void {
    if (this.parentNode) this.parentNode.removeChild(this);
  }

  setAttribute(k: string, v: string): void {
    const str = String(v);
    this.attributes.set(k, str);
    if (k === 'class') this.className = str;
    if (k === 'id') this.id = str;
    if (k.startsWith('data-')) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      this.dataset[camel] = str;
    }
  }
  getAttribute(k: string): string | null {
    return this.attributes.get(k) ?? null;
  }
  removeAttribute(k: string): void {
    this.attributes.delete(k);
  }
  hasAttribute(k: string): boolean {
    return this.attributes.has(k);
  }
  addEventListener(type: string, fn: Listener): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }
  removeEventListener(type: string, fn: Listener): void {
    this.listeners.get(type)?.delete(fn);
  }
  dispatch(type: string, ev: Record<string, unknown> = {}): void {
    const set = this.listeners.get(type);
    if (!set) return;
    const payload = { target: this, currentTarget: this, preventDefault() {}, stopPropagation() {}, ...ev };
    for (const fn of [...set]) {
      fn(payload);
    }
  }
  contains(other: unknown): boolean {
    if (other === this) return true;
    for (const c of this.children) {
      if (c.contains(other)) return true;
    }
    return false;
  }
  focus(): void {}
  blur(): void {}
  scrollIntoView(): void {}
  getBoundingClientRect(): DOMRect {
    return {
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: 120,
      bottom: 40,
      width: 120,
      height: 40,
      toJSON: () => ({}),
    };
  }
  getContext(): CanvasRenderingContext2D {
    const grad = { addColorStop() {} };
    return {
      save() {},
      restore() {},
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      quadraticCurveTo() {},
      bezierCurveTo() {},
      arc() {},
      ellipse() {},
      rect() {},
      fill() {},
      stroke() {},
      clip() {},
      clearRect() {},
      fillRect() {},
      strokeRect() {},
      fillText() {},
      strokeText() {},
      translate() {},
      scale() {},
      rotate() {},
      setTransform() {},
      resetTransform() {},
      drawImage() {},
      setLineDash() {},
      getLineDash: () => [],
      createLinearGradient: () => grad,
      createRadialGradient: () => grad,
      measureText: (txt: string) => ({ width: txt.length * 8 }),
      globalAlpha: 1,
      fillStyle: '#0E1422',
      strokeStyle: '#0E1422',
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      miterLimit: 10,
      font: '12px sans-serif',
      textAlign: 'left',
      textBaseline: 'alphabetic',
      canvas: this,
    } as unknown as CanvasRenderingContext2D;
  }
  findByClass(cls: string): FakeElement | null {
    if (this.classList.contains(cls)) return this;
    for (const c of this.children) {
      const hit = c.findByClass(cls);
      if (hit) return hit;
    }
    return null;
  }
  findAllByClass(cls: string, out: FakeElement[] = []): FakeElement[] {
    if (this.classList.contains(cls)) out.push(this);
    for (const c of this.children) {
      c.findAllByClass(cls, out);
    }
    return out;
  }
  querySelector(sel: string): FakeElement | null {
    return this.findByClass(sel.trim().replace(/^\./, ''));
  }
  querySelectorAll(sel: string): FakeElement[] {
    return this.findAllByClass(sel.trim().replace(/^\./, ''));
  }
}

interface FakeDomEnv {
  host: FakeElement;
  restore(): void;
}

let activeEnv: FakeDomEnv | null = null;

function installFakeDom(): FakeDomEnv {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const prevRaf = (globalThis as Record<string, unknown>).requestAnimationFrame;
  const prevCaf = (globalThis as Record<string, unknown>).cancelAnimationFrame;

  const host = new FakeElement('div');
  const body = new FakeElement('body');
  body.appendChild(host);

  const windowListeners = new Map<string, Set<Listener>>();
  const documentListeners = new Map<string, Set<Listener>>();

  const fakeDoc = {
    body,
    documentElement: body,
    activeElement: body,
    createElement: (tag: string) => new FakeElement(tag),
    createDocumentFragment: () => new FakeElement('#document-fragment'),
    querySelector: (sel: string) => body.querySelector(sel),
    querySelectorAll: (sel: string) => body.querySelectorAll(sel),
    addEventListener: (type: string, fn: Listener) => {
      let set = documentListeners.get(type);
      if (!set) {
        set = new Set();
        documentListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener: (type: string, fn: Listener) => {
      documentListeners.get(type)?.delete(fn);
    },
  };

  const fakeWin = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    document: fakeDoc,
    matchMedia: () => ({ matches: false }),
    addEventListener: (type: string, fn: Listener) => {
      let set = windowListeners.get(type);
      if (!set) {
        set = new Set();
        windowListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener: (type: string, fn: Listener) => {
      windowListeners.get(type)?.delete(fn);
    },
    requestAnimationFrame: (_cb: FrameRequestCallback) => 1,
    cancelAnimationFrame: () => {},
  };

  (globalThis as Record<string, unknown>).document = fakeDoc;
  (globalThis as Record<string, unknown>).window = fakeWin;
  (globalThis as Record<string, unknown>).requestAnimationFrame = fakeWin.requestAnimationFrame;
  (globalThis as Record<string, unknown>).cancelAnimationFrame = fakeWin.cancelAnimationFrame;

  const env: FakeDomEnv = {
    host,
    restore() {
      if (prevDoc === undefined) delete (globalThis as Record<string, unknown>).document;
      else (globalThis as Record<string, unknown>).document = prevDoc;
      if (prevWin === undefined) delete (globalThis as Record<string, unknown>).window;
      else (globalThis as Record<string, unknown>).window = prevWin;
      if (prevRaf === undefined) delete (globalThis as Record<string, unknown>).requestAnimationFrame;
      else (globalThis as Record<string, unknown>).requestAnimationFrame = prevRaf;
      if (prevCaf === undefined) delete (globalThis as Record<string, unknown>).cancelAnimationFrame;
      else (globalThis as Record<string, unknown>).cancelAnimationFrame = prevCaf;
    },
  };
  activeEnv = env;
  return env;
}

afterEach(() => {
  vi.restoreAllMocks();
  if (activeEnv !== null) {
    activeEnv.restore();
    activeEnv = null;
  }
});

// =============================================================================
// CSS & Contrast Helpers
// =============================================================================

const REPO_ROOT = resolve(import.meta.dirname, '..');

function readRepoFile(relPath: string): string {
  return readFileSync(resolve(REPO_ROOT, relPath), 'utf8');
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function extractMediaBlocks(css: string, headerPattern: RegExp): Array<{ header: string; body: string }> {
  const blocks: Array<{ header: string; body: string }> = [];
  const re = new RegExp(
    headerPattern.source,
    headerPattern.flags.includes('g') ? headerPattern.flags : `${headerPattern.flags}g`,
  );
  let match: RegExpExecArray | null;
  while ((match = re.exec(css)) !== null) {
    const openBrace = css.indexOf('{', match.index);
    if (openBrace < 0) continue;
    let depth = 0;
    let endIdx = -1;
    for (let i = openBrace; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') {
        depth -= 1;
        if (depth === 0) {
          endIdx = i;
          break;
        }
      }
    }
    if (endIdx > openBrace) {
      blocks.push({
        header: css.slice(match.index, openBrace).trim(),
        body: css.slice(openBrace + 1, endIdx),
      });
      re.lastIndex = endIdx + 1;
    }
  }
  return blocks;
}

function normalizeSel(sel: string): string {
  return sel.replace(/\s+/g, ' ').trim();
}

function extractExactRuleBlocks(source: string, exactSelector: string): string[] {
  const results: string[] = [];
  const targetNorm = normalizeSel(exactSelector);
  let i = 0;
  while (i < source.length) {
    const open = source.indexOf('{', i);
    if (open < 0) break;
    let headerStart = open - 1;
    while (
      headerStart >= 0 &&
      source[headerStart] !== '}' &&
      source[headerStart] !== '{' &&
      source[headerStart] !== ';'
    ) {
      headerStart -= 1;
    }
    const rawHeader = source.slice(headerStart + 1, open).trim();
    let depth = 0;
    let close = -1;
    for (let j = open; j < source.length; j += 1) {
      if (source[j] === '{') depth += 1;
      else if (source[j] === '}') {
        depth -= 1;
        if (depth === 0) {
          close = j;
          break;
        }
      }
    }
    if (close < 0) break;
    if (!rawHeader.startsWith('@')) {
      const selectors = rawHeader.split(',').map(normalizeSel);
      if (selectors.includes(targetNorm)) {
        results.push(source.slice(open + 1, close));
      }
    }
    i = close + 1;
  }
  return results;
}

type Rgb = readonly [number, number, number];
function hexToRgb(hex: string): Rgb {
  const clean = hex.replace('#', '');
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}
function overRgb(fg: Rgb, alpha: number, bg: Rgb): Rgb {
  return [
    fg[0] * alpha + bg[0] * (1 - alpha),
    fg[1] * alpha + bg[1] * (1 - alpha),
    fg[2] * alpha + bg[2] * (1 - alpha),
  ];
}
function srgbToLin(c: number): number {
  const s = Math.max(0, Math.min(255, c)) / 255;
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}
function relLum(rgb: Rgb): number {
  return 0.2126 * srgbToLin(rgb[0]) + 0.7152 * srgbToLin(rgb[1]) + 0.0722 * srgbToLin(rgb[2]);
}
function contrastRatioRgb(a: Rgb, b: Rgb): number {
  const la = relLum(a);
  const lb = relLum(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

// =============================================================================
// 1. R147 #2 (07-shrine Ugliest #1): Mid-sentence mechanical parens + muted note pills
// =============================================================================

describe('[R69-B9K #1] R147 #2 (07-shrine Ugliest #1): O(N) mid-sentence parenthetical note wrapping & muted .nc-shrine-num inside notes', () => {
  it('wraps every balanced （...） clause >=8 chars (mid-sentence, multiple, trailing) while preserving 100% verbatim textContent, .nc-shrine-num tokens & 0 notes on <8-char / plain relics', () => {
    const env = installFakeDom();
    const modal = mountShrineOfferModal(env.host as unknown as HTMLElement, {
      onPick: () => {},
      onSkip: () => {},
    });
    try {
      const offer: ShrineOfferView = {
        shrineId: 'shrine_r147_mid_parens',
        options: [
          {
            id: 'relic_vermilion_cord',
            name: '朱砂契绳',
            category: 'pact',
            upside:
              '结契成功率额外提高 18%（多件结契加成叠加至多 +50%，最终结契率钳制 5%–95%），适合围绕叠虚弱与结契扩编组建契约流',
            downside:
              '留手结契削弱杀意，全队直接伤害降低 17%（引爆结算不受此减成），正面斩杀明显变慢（多件直伤减成叠加至多 -75% / ×0.25）',
            charges: null,
            active: false,
          },
          {
            id: 'relic_ember_vuln',
            name: '灼印古牌',
            category: 'combat',
            upside:
              '残薪族每次施加「易伤」时额外 +2 层（4 层封顶易伤增幅 +48%，余层可叠至 99 层延长回合末衰减续航）且保留完整血池，刻印族施弱 +4 层（至多叠至 5 层上限）',
            downside: '战斗撤退仅补气脉（不增敌意），首回合重置（0 层）',
            charges: null,
            active: false,
          },
          {
            id: 'relic_plain',
            name: '素心灯',
            category: 'dungeon',
            upside: '每战首回合获得护盾',
            downside: '战后不回复气血',
            charges: null,
            active: false,
          },
        ],
      };
      modal.update(offer);

      const effectTexts = env.host.findAllByClass('nc-shrine-effect-text');
      expect(effectTexts).toHaveLength(6);

      // Card 0 Upside: mid-sentence clamp note + trailing non-numeric tail -> 100% verbatim textContent!
      expect(effectTexts[0]!.textContent).toBe(offer.options[0]!.upside);
      const cordUpNotes = effectTexts[0]!.findAllByClass('nc-shrine-effect-note');
      expect(cordUpNotes).toHaveLength(1);
      expect(cordUpNotes[0]!.textContent).toBe(
        '（多件结契加成叠加至多 +50%，最终结契率钳制 5%–95%）',
      );
      expect(effectTexts[0]!.findAllByClass('nc-shrine-num').map((e) => e.textContent)).toContain(
        '18%',
      );
      expect(cordUpNotes[0]!.findAllByClass('nc-shrine-num').map((e) => e.textContent)).toContain(
        '+50%',
      );

      // Card 0 Downside: TWO parentheticals (11-char mid-sentence + 25-char trailing) BOTH wrapped!
      expect(effectTexts[1]!.textContent).toBe(offer.options[0]!.downside);
      const cordDnNotes = effectTexts[1]!.findAllByClass('nc-shrine-effect-note');
      expect(cordDnNotes).toHaveLength(2);
      expect(cordDnNotes[0]!.textContent).toBe('（引爆结算不受此减成）');
      expect(cordDnNotes[1]!.textContent).toBe('（多件直伤减成叠加至多 -75% / ×0.25）');

      // Card 1 Upside: TWO mid/trailing mechanical notes (+48% / 99层 and 至多叠至 5 层上限)
      expect(effectTexts[2]!.textContent).toBe(offer.options[1]!.upside);
      const emberNotes = effectTexts[2]!.findAllByClass('nc-shrine-effect-note');
      expect(emberNotes).toHaveLength(2);
      expect(emberNotes[0]!.textContent).toBe(
        '（4 层封顶易伤增幅 +48%，余层可叠至 99 层延长回合末衰减续航）',
      );
      expect(emberNotes[1]!.textContent).toBe('（至多叠至 5 层上限）');

      // Card 1 Downside: ONLY short parens (<8 chars: 6 chars & 5 chars) -> 0 notes!
      expect(effectTexts[3]!.textContent).toBe(offer.options[1]!.downside);
      expect(effectTexts[3]!.findAllByClass('nc-shrine-effect-note')).toHaveLength(0);

      // Card 2 Plain relic: 0 notes, 0 nums (r69-b9h compatibility)
      expect(effectTexts[4]!.textContent).toBe(offer.options[2]!.upside);
      expect(effectTexts[4]!.findAllByClass('nc-shrine-effect-note')).toHaveLength(0);
      expect(effectTexts[4]!.findAllByClass('nc-shrine-num')).toHaveLength(0);
    } finally {
      modal.destroy();
    }
  });

  it('handles nested/unbalanced parens verbatim and finishes 40,000-char adversarial input in strict O(N) (<50ms)', () => {
    const env = installFakeDom();
    const modal = mountShrineOfferModal(env.host as unknown as HTMLElement, {
      onPick: () => {},
      onSkip: () => {},
    });
    try {
      const nestedAndUnbalanced =
        '前缀）错（外层（内层满八字测试）后文（完整机械说明八字）尾';
      const adversarial = `${'（'.repeat(20_000)}伤害 +5${'）'.repeat(10_000)}`;
      const t0 = performance.now();
      modal.update({
        shrineId: 'shrine_stress',
        options: [
          {
            id: 'r_edge',
            name: '边界符',
            category: 'combat',
            upside: nestedAndUnbalanced,
            downside: adversarial,
            charges: null,
            active: false,
          },
        ],
      });
      const elapsedMs = performance.now() - t0;
      expect(elapsedMs).toBeLessThan(50);

      const effectTexts = env.host.findAllByClass('nc-shrine-effect-text');
      expect(effectTexts[0]!.textContent).toBe(nestedAndUnbalanced);
      expect(effectTexts[1]!.textContent).toBe(adversarial);
    } finally {
      modal.destroy();
    }
  });

  it('mutes .nc-shrine-card .nc-shrine-effect-note .nc-shrine-num after downside rule with WCAG AA >=5.0:1 contrast', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const dnSelector = '.nc-shrine-card .nc-shrine-effect--downside .nc-shrine-num';
    const noteNumSelector = '.nc-shrine-card .nc-shrine-effect-note .nc-shrine-num';

    const dnIdx = css.lastIndexOf(dnSelector);
    const noteNumIdx = css.lastIndexOf(noteNumSelector);
    expect(dnIdx).toBeGreaterThan(-1);
    expect(noteNumIdx, 'Note num override must appear AFTER downside .nc-shrine-num').toBeGreaterThan(
      dnIdx,
    );

    const rule = extractExactRuleBlocks(css, noteNumSelector).at(-1) ?? '';
    expect(rule).toMatch(/background:\s*transparent/);
    expect(rule).toMatch(/padding:\s*0\b/);
    expect(rule).toMatch(/font-weight:\s*600/);
    expect(rule).toMatch(/color:\s*var\(--nc-text-secondary\)/);

    const upBg = overRgb([16, 40, 48], 0.56, hexToRgb('#192238'));
    const dnBg = overRgb([50, 22, 34], 0.54, hexToRgb('#192238'));
    expect(contrastRatioRgb(hexToRgb('#B9C4D8'), upBg)).toBeGreaterThanOrEqual(5.0);
    expect(contrastRatioRgb(hexToRgb('#B9C4D8'), dnBg)).toBeGreaterThanOrEqual(5.0);
  });
});

// =============================================================================
// 2. R147 #1 (05b Boss [T] Non-Boss Preview Tabs 2/3 720p zero-clip)
// =============================================================================

describe('[R69-B9K #2] R147 #1 (05b 720p non-Boss preview Tabs 2/3): +7px statuses push without hiding --preview hint', () => {
  it('preserves r69-b8f visible --preview hint while pushing hidden-boss preview statuses +7px below 128px fold (and resets at <=680px)', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const body780 = extractMediaBlocks(css, /@media\s*\(\s*max-height:\s*780px\s*\)/)
      .map((b) => b.body)
      .join('\n');

    // Legacy contract r69-b8f:741 remains intact
    expect(body780).toMatch(
      /\.nc-target-pop-switch-hint--preview\s*,\s*\.nc-target-pop-switch-hint--snipe\s*\{[^}]*position:\s*static/s,
    );

    // Targeted non-Boss preview push rule inside @media (max-height: 780px)
    const previewSel =
      '.nc-binding-bar > .nc-target-popover:has(> .nc-target-pop-switcher:not([hidden]) > .nc-target-pop-switch-hint--preview:not([hidden])) > .nc-target-pop-boss[hidden] + .nc-target-pop-statuses';
    const previewRule = extractExactRuleBlocks(body780, previewSel).at(-1) ?? '';
    const marginMatch = /margin-top:\s*(\d+)px/.exec(previewRule);
    expect(marginMatch, `Missing 720p non-Boss preview push rule ${previewSel}`).not.toBeNull();
    const marginTopPx = Number.parseInt(marginMatch![1]!, 10);
    expect(marginTopPx).toBe(7);

    // R147 geometry proof: previous section-label topRel=122.9 vs clientH=128 (5.1px peek) -> +7px = 129.9 > 128 (0.0px clip)
    expect(122.9 + marginTopPx).toBeGreaterThan(128);

    // Compact <=680px resets margin-top to 0
    const body680 = extractMediaBlocks(css, /@media\s*\(\s*max-height:\s*680px\s*\)/)
      .map((b) => b.body)
      .join('\n');
    expect(extractExactRuleBlocks(body680, previewSel).at(-1) ?? '').toMatch(/margin-top:\s*0\b/);
  });
});

// =============================================================================
// 3. R147 #3 CSS Hook (05-boss-battle [3] 炽烬兽 5-chip squeeze at 720p)
// =============================================================================

describe('[R69-B9K #3] R147 #3 CSS hook: crowded 720p battle .nc-ember-pct-ext sr-only collapse', () => {
  it('adds standalone .nc-hud--battle .nc-slot-status-row--crowded .nc-ember-pct-ext sr-only collapse right after .nc-charge-ext in @media (max-height: 780px)', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const body780 = extractMediaBlocks(css, /@media\s*\(\s*max-height:\s*780px\s*\)/)
      .map((b) => b.body)
      .join('\n');

    const chargeSel = '.nc-hud--battle .nc-slot-status-row--crowded .nc-charge-ext';
    const emberSel = '.nc-hud--battle .nc-slot-status-row--crowded .nc-ember-pct-ext';
    expect(body780.indexOf(chargeSel)).toBeGreaterThan(-1);
    expect(body780.indexOf(emberSel)).toBeGreaterThan(body780.indexOf(chargeSel));

    const emberRule = extractExactRuleBlocks(body780, emberSel).at(-1) ?? '';
    expect(emberRule).toMatch(/position:\s*absolute/);
    expect(emberRule).toMatch(/width:\s*1px/);
    expect(emberRule).toMatch(/height:\s*1px/);
    expect(emberRule).toMatch(/overflow:\s*hidden/);
    expect(emberRule).toMatch(/clip:\s*rect\(\s*0\s*,\s*0\s*,\s*0\s*,\s*0\s*\)/);
    expect(emberRule).toMatch(/white-space:\s*nowrap/);
    expect(emberRule).toMatch(/border:\s*0\b/);
  });
});

// =============================================================================
// 4. R147 #4 (06-codex 1080p orphaned 兽谱纪要 h4 behind fade scrim)
// =============================================================================

describe('[R69-B9K #4] R147 #4 (06-codex 1080p): pushes 兽谱纪要 h4 below 1001px clipBottom while preserving r69-b8l & r69-b7c', () => {
  it('adds 32px higher-specificity margin-top inside @media (min-width: 1440px) and (min-height: 920px) without altering r69-b8l 10px or r69-b7c resting pad order', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));

    // Preserve r69-b8l:424 locked 10px rule in @media (min-height: 920px)
    const body920 = extractMediaBlocks(css, /@media\s*\(\s*min-height:\s*920px\s*\)/)
      .map((b) => b.body)
      .join('\n');
    expect(
      extractExactRuleBlocks(
        body920,
        '.nc-codex-detail-pane > .nc-detail-section--skills + .nc-detail-section--lore',
      ).at(-1) ?? '',
    ).toMatch(/margin-top:\s*10px/);

    // Preserve r69-b7c:886 cascade order
    const idxActive44 = css.lastIndexOf('.nc-codex-detail-wrap > .nc-codex-detail-pane');
    const idxResting12 = css.indexOf(
      '.nc-codex-detail-wrap:not(.nc-codex-detail-wrap--has-more-below) > .nc-codex-detail-pane',
    );
    expect(idxResting12).toBeGreaterThan(idxActive44);

    // New 1080p desktop higher-specificity push rule
    const body1440x920 = extractMediaBlocks(
      css,
      /@media\s*\(\s*min-width:\s*1440px\s*\)\s*and\s*\(\s*min-height:\s*920px\s*\)/,
    )
      .map((b) => b.body)
      .join('\n');
    const lore1080 =
      extractExactRuleBlocks(
        body1440x920,
        '.nc-codex-modal .nc-codex-detail-pane > .nc-detail-section--skills + .nc-detail-section--lore',
      ).at(-1) ?? '';
    const marginMatch = /margin-top:\s*(\d+)px/.exec(lore1080);
    expect(marginMatch, 'Expected 1080p 32px lore push inside >=1440px x >=920px').not.toBeNull();
    const marginPx = Number.parseInt(marginMatch![1]!, 10);
    expect(marginPx).toBe(32);

    // R147 geometry proof: 980.8 + (32 - 10) = 1002.8 > 1001.0 clipBottom (0.0px ghost heading)
    expect(980.8 + (marginPx - 10)).toBeGreaterThan(1001.0);
  });
});

// =============================================================================
// 5. R147 #5 (02-base-camp detail box clarity: idle 2nd line + softened clamp notes)
// =============================================================================

describe('[R69-B9K #5] R147 #5 (02-base-camp detail clarity): 2nd idle loadout status line & O(N) softened clamp-range notes', () => {
  it('shows crisp 2nd muted summary line at rest when no starting relic is selected (both 0 unlocked and >0 unlocked)', () => {
    const env = installFakeDom();
    const freshMeta = createDefaultMetaProgress(CONTENT_PACK);
    const freshView = buildLiveBaseCampView({ meta: freshMeta, content: CONTENT_PACK });

    const boundEntries: Record<
      string,
      {
        readonly speciesId: string;
        readonly discovered: boolean;
        readonly pactedCount: number;
        readonly seenCount: number;
        readonly discoveredAffixes: readonly string[];
      }
    > = {};
    for (const sp of CONTENT_PACK.species.slice(0, 12)) {
      boundEntries[sp.id] = {
        speciesId: sp.id,
        discovered: true,
        pactedCount: 1,
        seenCount: 1,
        discoveredAffixes: [],
      };
    }
    const unlockedMeta = {
      ...createDefaultMetaProgress(CONTENT_PACK),
      codex: {
        entries: boundEntries,
        pactedSpeciesCount: 12,
        totalSpeciesCount: CONTENT_PACK.species.length,
        globalBonusBp: 140,
      },
    };
    const unlockedView = buildLiveBaseCampView({ meta: unlockedMeta, content: CONTENT_PACK });

    const camp = mountBaseCampOverlay(env.host as unknown as HTMLElement, {
      onSelectDifficulty: () => {},
      onSelectStartingRelic: () => {},
      onStartRun: () => {},
    });
    try {
      // 1. Fresh save (0 unlocked relics, no starting relic selected)
      camp.update(freshView, { isPreview: false, reducedMotion: true });
      const detailFresh = env.host.findByClass('nc-basecamp-loadout-detail')!;
      const freshLines = detailFresh.findAllByClass('nc-basecamp-loadout-detail-line');
      expect(freshLines.length).toBeGreaterThanOrEqual(2);
      expect(freshLines[0]!.textContent).toContain('常规夜行');
      const hintFresh = detailFresh.findByClass('nc-basecamp-loadout-detail-line--hint');
      expect(hintFresh).not.toBeNull();
      expect(hintFresh!.textContent).toContain('开局遗物：未携行');
      expect(hintFresh!.textContent).toContain('0/');

      // 2. Unlocked save (>0 unlocked relics, still no starting relic selected)
      camp.update(unlockedView, { isPreview: false, reducedMotion: true });
      const detailUnlocked = env.host.findByClass('nc-basecamp-loadout-detail')!;
      const hintUnlocked = detailUnlocked.findByClass('nc-basecamp-loadout-detail-line--hint');
      expect(hintUnlocked).not.toBeNull();
      expect(hintUnlocked!.textContent).toContain('开局遗物：未携行');
      expect(hintUnlocked!.textContent).toContain('增益、代价与解锁进度');
    } finally {
      camp.destroy();
    }
  });

  it('softens verbose clamp-range parentheticals (>=16 chars or 钳制) in relic upside/downside into .nc-basecamp-detail-note while keeping full verbatim textContent & tooltip', () => {
    const env = installFakeDom();
    const boundEntries: Record<
      string,
      {
        readonly speciesId: string;
        readonly discovered: boolean;
        readonly pactedCount: number;
        readonly seenCount: number;
        readonly discoveredAffixes: readonly string[];
      }
    > = {};
    for (const sp of CONTENT_PACK.species.slice(0, 12)) {
      boundEntries[sp.id] = {
        speciesId: sp.id,
        discovered: true,
        pactedCount: 1,
        seenCount: 1,
        discoveredAffixes: [],
      };
    }
    const meta = {
      ...createDefaultMetaProgress(CONTENT_PACK),
      codex: {
        entries: boundEntries,
        pactedSpeciesCount: 12,
        totalSpeciesCount: CONTENT_PACK.species.length,
        globalBonusBp: 140,
      },
      selectedStartingRelicId: 'relic_night_lantern',
    };
    const view = buildLiveBaseCampView({ meta, content: CONTENT_PACK });
    const camp = mountBaseCampOverlay(env.host as unknown as HTMLElement, {
      onSelectDifficulty: () => {},
      onSelectStartingRelic: () => {},
      onStartRun: () => {},
    });
    try {
      camp.update(view, { isPreview: false, reducedMotion: true });
      const detailEl = env.host.findByClass('nc-basecamp-loadout-detail')!;
      const selectedLantern = view.startingRelicOptions!.find((r) => r.id === 'relic_night_lantern')!;

      // Selected 夜巡竹灯 rest detail: long clamp paren softened, short （-50%，仅增 5 点敌意） stays bright upside
      const upsideLine = detailEl.findByClass('nc-basecamp-loadout-detail-line--upside')!;
      expect(upsideLine.textContent).toBe(`▲ 增益：${selectedLantern.upside}`);
      const lanternNotes = upsideLine.findAllByClass('nc-basecamp-detail-note');
      expect(lanternNotes).toHaveLength(1);
      expect(lanternNotes[0]!.textContent).toContain('撤退敌意增幅叠加钳制');
      expect(detailEl.title).toContain(selectedLantern.upside);

      // Hovering 朱砂契绳 (infoDetail): long upside clamp note + long downside clamp note softened; short （引爆结算不受此减成） preserved bright
      const cordBtn = env.host
        .findAllByClass('nc-basecamp-loadout-chip')
        .find((c) => c.dataset.relicId === 'relic_vermilion_cord')!;
      const cordRelic = view.startingRelicOptions!.find((r) => r.id === 'relic_vermilion_cord')!;
      cordBtn.dispatch('mouseenter');

      const cordUp = detailEl.findByClass('nc-basecamp-loadout-detail-line--upside')!;
      const cordDn = detailEl.findByClass('nc-basecamp-loadout-detail-line--downside')!;
      expect(cordUp.textContent).toBe(`▲ 增益：${cordRelic.upside}`);
      expect(cordDn.textContent).toBe(`▼ 代价：${cordRelic.downside}`);
      expect(cordUp.findAllByClass('nc-basecamp-detail-note')).toHaveLength(1);
      expect(cordUp.findByClass('nc-basecamp-detail-note')!.textContent).toContain('钳制');
      expect(cordDn.findAllByClass('nc-basecamp-detail-note')).toHaveLength(1);
      expect(cordDn.findByClass('nc-basecamp-detail-note')!.textContent).toContain('多件直伤减成叠加至多');
      expect(detailEl.title).toContain(cordRelic.upside);
      expect(detailEl.title).toContain(cordRelic.downside);
    } finally {
      camp.destroy();
    }
  });

  it('styles .nc-basecamp-detail-note & .nc-basecamp-loadout-detail-line--hint with WCAG AAA contrast and tightens 720p/1080p internal line rhythm without breaking locked heights', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));

    const hintRule = extractExactRuleBlocks(css, '.nc-basecamp-loadout-detail-line--hint').at(-1) ?? '';
    expect(hintRule).toMatch(/color:\s*var\(--nc-text-secondary\)/);

    const noteRule = extractExactRuleBlocks(css, '.nc-basecamp-detail-note').at(-1) ?? '';
    expect(noteRule).toMatch(/color:\s*var\(--nc-text-secondary\)/);
    expect(noteRule).not.toMatch(/font-size:\s*(?:[0-9]|1[01])px/);

    // Contrast of --nc-text-secondary (#B9C4D8) over detail panel surface (#12192B)
    expect(contrastRatioRgb(hexToRgb('#B9C4D8'), hexToRgb('#12192B'))).toBeGreaterThanOrEqual(7.0);

    // 1080p 126px detail box keeps min-height: 126px and tightens line-height to 1.24 so 7-line 夜巡竹灯 has ~8px breathing room
    const mq900 = extractMediaBlocks(
      css,
      /@media\s*\(\s*min-width:\s*1121px\s*\)\s*and\s*\(\s*min-height:\s*900px\s*\)/,
    )
      .map((b) => b.body)
      .join('\n');
    const detail1080 =
      extractExactRuleBlocks(
        mq900,
        '.nc-basecamp-backdrop > .nc-basecamp-shell > .nc-basecamp-body > .nc-basecamp-squad-col > .nc-basecamp-loadout-section > .nc-basecamp-loadout-detail.nc-basecamp-loadout-detail--structured',
      ).at(-1) ?? '';
    expect(detail1080).toMatch(/min-height:\s*126px/);
    expect(detail1080).toMatch(/line-height:\s*1\.24/);
    // 7 lines * 12 * 1.24 + 2 gaps * 1 + 10 pad + 2 border = 118.16 <= 126 (7.84px margin)
    expect(7 * 12 * 1.24 + 2 + 10 + 2).toBeLessThanOrEqual(120);

    // 720p 700..780px band preserves r69-b9g 1.17 parent rule while tightening child line-height to 1.15
    const mq700 = extractMediaBlocks(
      css,
      /@media\s*\(\s*min-width:\s*1121px\s*\)\s*and\s*\(\s*max-width:\s*1600px\s*\)\s*and\s*\(\s*min-height:\s*700px\s*\)\s*and\s*\(\s*max-height:\s*780px\s*\)/,
    )
      .map((b) => b.body)
      .join('\n');
    const childLine720 =
      extractExactRuleBlocks(
        mq700,
        '.nc-basecamp-loadout-detail.nc-basecamp-loadout-detail--structured > .nc-basecamp-loadout-detail-line',
      ).at(-1) ?? '';
    expect(childLine720).toMatch(/line-height:\s*1\.15/);
  });
});

// =============================================================================
// 6. Redline Hygiene & CSS Structural Guardrails
// =============================================================================

describe('[R69-B9K #6] Redline hygiene, balanced braces & media query cascade order', () => {
  it('enforces zero forbidden terms, zero banned patterns, balanced CSS braces, and max-height:780px strictly before max-height:660px', () => {
    const ownedFiles = [
      'src/ui/shrineOfferModal.ts',
      'src/ui/baseCampOverlay.ts',
      'src/ui/styles.css',
      'tests/r69-b9k-r147-ugliest3-polish.test.ts',
    ];
    for (const rel of ownedFiles) {
      const content = readRepoFile(rel);
      expect(findForbiddenTerm(content), `Forbidden term in ${rel}`).toBeNull();
    }

    for (const tsRel of ['src/ui/shrineOfferModal.ts', 'src/ui/baseCampOverlay.ts']) {
      const codeOnly = readRepoFile(tsRel)
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/.*$/gm, '');
      expect(codeOnly).not.toMatch(/:\s*any\b|\bas\s+any\b|<any>|@ts-ignore|innerHTML|Math\.random/);
    }

    const css = readRepoFile('src/ui/styles.css');
    const stripped = stripCssComments(css);
    expect(stripped).not.toMatch(/100vh|\u2605|backdrop-filter\s*:(?!\s*none\b)|blur\(/i);

    let depth = 0;
    for (let i = 0; i < stripped.length; i += 1) {
      if (stripped[i] === '{') depth += 1;
      else if (stripped[i] === '}') {
        depth -= 1;
        expect(depth, 'Unbalanced closing brace in styles.css').toBeGreaterThanOrEqual(0);
      }
    }
    expect(depth, 'Unbalanced CSS braces in styles.css').toBe(0);

    const idx780 = stripped.indexOf('@media (max-height: 780px)');
    const idx660 = stripped.indexOf('@media (max-height: 660px)');
    expect(idx780).toBeGreaterThan(-1);
    expect(idx660).toBeGreaterThan(idx780);

    const r69b9kBlocks = css.match(/\/\* R69-B9K[\s\S]*?\}/g) ?? [];
    expect(r69b9kBlocks.length).toBeGreaterThanOrEqual(5);
    for (const block of r69b9kBlocks) {
      expect(block).not.toMatch(/100vh|#000\b|#FFF\b|#000000|#FFFFFF|backdrop-filter|blur\(|\u2605/i);
    }
  });
});
