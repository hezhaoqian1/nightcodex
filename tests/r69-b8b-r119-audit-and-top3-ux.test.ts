import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter.js';
import { mountHud } from '../src/ui/hud.js';
import type { UiViewModel } from '../src/ui/viewModel.js';

/**
 * R69-B8B — Quality-First RED-to-GREEN Closure of RedTeam R119 (`4 P1 + 5 P2`)
 * + Visual QA V12-R119 Top-1/2/3 UX Defects + `@mon-core [R119-Play-6][P3]`:
 * - [R119-1][P1] + V12-R119 Top-1 + @mon-qa [06:11]: 720p `.nc-binding-top` crowding & `盾...` clip fix,
 *   static meta badge vs interactive tool button distinction, balanced `.nc-skill-el-tag` optical padding.
 * - [R119-2][P1]: Right-bay battle popovers capped `<= 132px` at `<=780px` (0px overlap on back-row mini-plates y=444px).
 * - [R119-3][P1] + [R119-9][P2]: `[✦ 敌情]` Boss stage promoted above fold right after intent with Chinese
 *   `✦ 镇守阶段 · 第 X/Y 阶` + `.nc-sr-only` `PX/Y`; battle popovers get 6px amber scrollbars; default modal
 *   scrollbar thumb lifted from `#3A4A6B` (`2.08:1`) to `var(--nc-border-strong)` (`4.34:1 >= 3.0:1`).
 * - [R119-4][P1] + [R119-7][P2]: `@media` cascade ordering (`<=780px` -> `<=680px` -> `<=660px`, zero dead/inverted rules),
 *   WCAG AA `#7E8999` -> `var(--nc-text-muted)`, active tool-button hover border contrast (`--nc-text-primary`).
 * - [R119-5][P2] + [R119-6][P2]: `[P]` pact popover `hasEmbeddedBondProgress` dedupe & `[H]` `bind_fail_rage` coral tone.
 * - [R119-8][P2]: Hoist `hasOtherVisibleDialog()` into Phase 1 Pure Reads in `hud.update()` (0 Write->Read FSL).
 * - V12-R119 Top-2/3 + [R119-Play-6][P3]: `0x0` initial hidden HUD canvases, 720p party-slot bottom clearance,
 *   BaseCamp locked starting-relic visual de-emphasis (`--nc-text-muted` default, `--nc-text-primary` hover/focus).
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
  public min = '';
  public max = '';
  public step = '';
  public width: number;
  public height: number;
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
    // Simulate real browser HTMLCanvasElement default 300x150 backing store!
    this.width = this.tagName === 'CANVAS' ? 300 : 0;
    this.height = this.tagName === 'CANVAS' ? 150 : 0;
    this.classList = new FakeClassList(this);
  }

  get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }

  set textContent(val: string) {
    this.ownerDocument.onDomWrite?.(this, 'textContent');
    this._text = val ?? '';
    for (const c of this.children) {
      c.parentNode = null;
      c.parentElement = null;
    }
    this.children.length = 0;
  }

  get firstChild(): FakeElement | null {
    return this.children[0] ?? null;
  }

  appendChild(child: FakeElement): FakeElement {
    this.ownerDocument.onDomWrite?.(this, 'appendChild');
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  removeChild(child: FakeElement): FakeElement {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
      child.parentElement = null;
    }
    return child;
  }

  replaceChildren(...nodes: FakeElement[]): void {
    this.ownerDocument.onDomWrite?.(this, 'replaceChildren');
    this._text = '';
    for (const c of this.children) {
      c.parentNode = null;
      c.parentElement = null;
    }
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }

  remove(): void {
    if (this.parentNode) this.parentNode.removeChild(this);
  }

  setAttribute(name: string, value: string): void {
    this.ownerDocument.onDomWrite?.(this, `setAttribute:${name}`);
    this.attributes.set(name, String(value));
    if (name === 'id') this.id = String(value);
  }

  getAttribute(name: string): string | null {
    return this.attributes.has(name) ? this.attributes.get(name)! : null;
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name) || (name === 'hidden' && this.hidden);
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

  dispatchEvent(ev: Record<string, unknown>): void {
    const list = [...(this.listeners.get(String(ev.type)) ?? [])];
    for (const fn of list) fn(ev);
  }

  click(): void {
    this.dispatchEvent({ type: 'click', target: this, preventDefault() {}, stopPropagation() {} });
  }

  focus(): void {
    this.ownerDocument.activeElement = this;
  }

  blur(): void {
    if (this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = this.ownerDocument.body;
    }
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

  getBoundingClientRect(): DOMRect {
    return {
      left: 0,
      top: 0,
      right: 100,
      bottom: 40,
      width: 100,
      height: 40,
      x: 0,
      y: 0,
      toJSON() {
        return {};
      },
    };
  }

  matches(selector: string): boolean {
    const trimmed = selector.trim();
    if (trimmed === '[role="dialog"]') return this.getAttribute('role') === 'dialog';
    if (trimmed === '[hidden]') return this.hidden;
    if (trimmed.startsWith('.')) return this.classList.contains(trimmed.slice(1));
    if (trimmed.startsWith('#')) return this.id === trimmed.slice(1);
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
      for (const child of node.children) {
        if (child.matches(selector)) out.push(child);
        visit(child);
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
}

class FakeDocument {
  public readonly documentElement: FakeElement;
  public readonly body: FakeElement;
  public activeElement: FakeElement | null = null;
  public onDomWrite: ((el: FakeElement, op: string) => void) | null = null;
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

interface FakeDomEnv {
  readonly doc: FakeDocument;
  readonly host: FakeElement;
  readonly onGetComputedStyle: Array<(el: unknown) => void>;
  readonly cleanup: () => void;
}

function installFakeDom(): FakeDomEnv {
  const doc = new FakeDocument();
  const host = doc.createElement('div');
  doc.body.appendChild(host);
  const winListeners = new Map<string, Listener[]>();
  const onGetComputedStyle: Array<(el: unknown) => void> = [];
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;

  const fakeWindow = {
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
      for (const hook of onGetComputedStyle) hook(el);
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

  (globalThis as Record<string, unknown>).document = doc;
  (globalThis as Record<string, unknown>).window = fakeWindow;

  return {
    doc,
    host,
    onGetComputedStyle,
    cleanup() {
      if (prevDoc === undefined) delete (globalThis as Record<string, unknown>).document;
      else (globalThis as Record<string, unknown>).document = prevDoc;
      if (prevWin === undefined) delete (globalThis as Record<string, unknown>).window;
      else (globalThis as Record<string, unknown>).window = prevWin;
    },
  };
}

function readStrippedCss(): string {
  const raw = fs.readFileSync(path.resolve(__dirname, '../src/ui/styles.css'), 'utf8');
  return raw.replace(/\/\*[\s\S]*?\*\//g, '');
}

function extractMediaBlocks(css: string, headerRe: RegExp): Array<{ readonly index: number; readonly body: string }> {
  const results: Array<{ readonly index: number; readonly body: string }> = [];
  const globalRe = new RegExp(headerRe.source, 'g');
  let m: RegExpExecArray | null;
  while ((m = globalRe.exec(css)) !== null) {
    const startBrace = css.indexOf('{', m.index + m[0].length);
    if (startBrace < 0) continue;
    let depth = 0;
    let endBrace = -1;
    for (let i = startBrace; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') {
        depth -= 1;
        if (depth === 0) {
          endBrace = i;
          break;
        }
      }
    }
    if (endBrace > startBrace) {
      results.push({ index: m.index, body: css.slice(startBrace + 1, endBrace) });
    }
  }
  return results;
}

let activeEnv: FakeDomEnv | null = null;
afterEach(() => {
  activeEnv?.cleanup();
  activeEnv = null;
});

describe('[R69-B8B] RedTeam R119 (4 P1 + 5 P2) + V12-R119 Top-1/2/3 UX + [R119-Play-6]', () => {
  it('1. [R119-1][P1] + V12-R119 Top-1: compacts 720p .nc-binding-top (zero 盾... truncation), distinguishes static meta vs tool buttons & balances .nc-skill-el-tag', () => {
    const css = readStrippedCss();
    const h780 = extractMediaBlocks(css, /@media\s*\(\s*max-height:\s*780px\s*\)/);
    expect(h780.length).toBeGreaterThan(0);
    const body780 = h780.map((b) => b.body).join('\n');

    expect(body780, '720p @media (max-height: 780px) must compact .nc-binding-top gap to <= 5px').toMatch(
      /\.nc-binding-top\s*\{[^}]*gap:\s*[1-5]px/,
    );
    expect(body780, '720p must compact .nc-binding-target gap to <= 4px').toMatch(
      /\.nc-binding-target\s*\{[^}]*gap:\s*[1-4]px/,
    );
    expect(
      body780,
      '720p must visually collapse redundant 结契目标 prefix (.nc-binding-target > span:first-child) to recover 56px while preserving sr-only textContent',
    ).toMatch(/\.nc-binding-target\s*>\s*span:first-child\s*\{[^}]*width:\s*1px/);
    expect(body780, '720p must compact tool buttons in .nc-binding-top').toMatch(
      /\.nc-binding-top\s+\.nc-target-inspect-btn[\s\S]*?padding:\s*1px\s+5px/,
    );
    expect(css, 'Optical left padding balance on .nc-battle-action-btn > .nc-skill-el-tag').toMatch(
      /\.nc-battle-action-btn\s*>\s*\.nc-skill-el-tag\s*\{[^}]*padding:\s*0\s+4px\s+0\s+2px/,
    );
  });

  it('2. [R119-2][P1]: caps all 4 right-bay battle popovers <= 132px at <=780px so back-row foe mini-plates (y=444px) suffer 0px overlap', () => {
    const css = readStrippedCss();
    const body780 = extractMediaBlocks(css, /@media\s*\(\s*max-height:\s*780px\s*\)/)
      .map((b) => b.body)
      .join('\n');

    for (const sel of [
      '.nc-target-popover',
      '.nc-battle-log-drawer',
      '.nc-pact-popover',
      '.nc-hud:has(.nc-synergy-strip:not([hidden])) .nc-binding-bar > .nc-skill-popover.nc-skill-popover--has-impact',
    ]) {
      const escaped = sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
      const re = new RegExp(`${escaped}\\s*\\{[^}]*max-height:\\s*(\\d+)px`, 'g');
      const matches = [...body780.matchAll(re)];
      expect(matches.length, `Missing <=780px max-height cap for ${sel}`).toBeGreaterThan(0);
      const effectiveMaxH = Number(matches[matches.length - 1]![1]);
      expect(
        effectiveMaxH,
        `${sel} effective <=780px max-height (${effectiveMaxH}px) must be <= 132px to clear y=444px back-row mini-plates`,
      ).toBeLessThanOrEqual(132);
    }

    // [P1-1] Matching (0,6,0) specificity cap inside <=680px and <=660px so <=780px 132px cannot override 112px at 1280x680 / 1024x640
    const synergySel =
      '\\.nc-hud:has\\(\\.nc-synergy-strip:not\\(\\[hidden\\]\\)\\)\\s+\\.nc-binding-bar\\s*>\\s*\\.nc-skill-popover\\.nc-skill-popover--has-impact\\s*\\{[^}]*max-height:\\s*(\\d+)px';
    const body680 = extractMediaBlocks(css, /@media\s*\(\s*max-height:\s*680px\s*\)/)
      .map((b) => b.body)
      .join('\n');
    const body660 = extractMediaBlocks(css, /@media\s*\(\s*max-height:\s*660px\s*\)/)
      .map((b) => b.body)
      .join('\n');
    const m680 = new RegExp(synergySel).exec(body680);
    const m660 = new RegExp(synergySel).exec(body660);
    expect(m680, 'Missing (0,6,0) synergy skill-popover cap inside @media (max-height: 680px)').not.toBeNull();
    expect(Number(m680![1])).toBeLessThanOrEqual(112);
    expect(m660, 'Missing (0,6,0) synergy skill-popover cap inside @media (max-height: 660px)').not.toBeNull();
    expect(Number(m660![1])).toBeLessThanOrEqual(112);
  });

  it('3. [R119-3][P1] + [R119-9][P2]: promotes Boss stage above fold in [✦ 敌情] with Chinese 第 X/Y 阶 + sr-only PX/Y, adds 6px battle popover scrollbars & lifts default thumb >= 3.0:1', () => {
    const css = readStrippedCss();
    // Effective modal scrollbar thumb upgrade MUST cascade AFTER legacy #3A4A6B block with WCAG 1.4.11 >= 3.0:1 var(--nc-border-strong)
    const legacyThumbIdx = css.indexOf('background: #3A4A6B;');
    const liftedThumbIdx = css.indexOf('background: var(--nc-border-strong);', legacyThumbIdx > 0 ? legacyThumbIdx : 0);
    expect(liftedThumbIdx, 'Modal scrollbar thumb upgrade to var(--nc-border-strong) (4.34:1) must cascade AFTER #3A4A6B').toBeGreaterThan(legacyThumbIdx);
    for (const sel of [
      '.nc-target-popover',
      '.nc-battle-log-drawer',
      '.nc-pact-popover',
      '.nc-party-affix-popover',
    ]) {
      expect(css, `${sel} must declare ::-webkit-scrollbar-thumb styling`).toContain(
        `${sel}::-webkit-scrollbar-thumb`,
      );
    }

    activeEnv = installFakeDom();
    const hud = mountHud(activeEnv.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });
    try {
      const baseSnap = createPreviewViewModelSource('battle').getSnapshot();
      const bossVm: UiViewModel = {
        ...baseSnap,
        battle: {
          ...baseSnap.battle!,
          isBoss: true,
          foes: [
            { ...baseSnap.battle!.foes[0]!, isBoss: true, name: '瘴蚀兽' },
            ...baseSnap.battle!.foes.slice(1),
          ],
          bossStage: {
            archetypeId: 'f3_fume',
            bossName: '瘴蚀兽',
            bossTitle: '赤瘴荆坛',
            clan: 'corrode',
            element: 'fire',
            phase: 2,
            maxPhases: 2,
            phaseTitle: '瘴雾蔽坛',
            phaseThresholdsBp: [5000],
            hp: 40,
            maxHp: 80,
            shield: 20,
            weakness: 0,
            enrageStacks: 0,
            effectiveHostility: 0,
            intentSummary: '焦瘴覆阵 · 蓄力中',
            charge: {
              ultimateId: 'fume_blight',
              ultimateName: '焦瘴覆阵',
              element: 'fire',
              remainingTurns: 2,
              targetSummary: '全阵',
              interruptLabel: '叠至 3 层虚弱打断',
            },
          },
        },
      };
      hud.update(bossVm);
      const inspectBtn = activeEnv.host.findByClass('nc-target-inspect-btn')!;
      inspectBtn.click();

      const targetPop = activeEnv.host.findByClass('nc-target-popover')!;
      const childClasses = targetPop.children.map((c) => c.className);
      const intentIdx = childClasses.findIndex((c) => c.includes('nc-target-pop-intent'));
      const bossIdx = childClasses.findIndex((c) => c.includes('nc-target-pop-boss'));
      const statusesIdx = childClasses.findIndex((c) => c.includes('nc-target-pop-statuses'));
      expect(intentIdx).toBeGreaterThanOrEqual(0);
      expect(bossIdx, '.nc-target-pop-boss must be placed directly after intent and BEFORE statuses (above the fold!)').toBeGreaterThan(intentIdx);
      expect(bossIdx, '.nc-target-pop-boss must precede .nc-target-pop-statuses').toBeLessThan(statusesIdx);

      const phaseEl = targetPop.findByClass('nc-target-pop-boss-phase')!;
      expect(phaseEl.textContent, 'Must display Chinese 第 2/2 阶').toContain('第 2/2 阶');
      expect(phaseEl.textContent, 'Must retain accessible P2/2 token for existing screen/test parity').toContain('P2/2');
      expect(phaseEl.findByClass('nc-sr-only')?.textContent).toContain('P2/2');
    } finally {
      hud.destroy();
    }
  });

  it('4. [R119-4][P1] + [R119-7][P2]: enforces strict @media cascade (<=780px -> <=680px -> <=660px), 3px codex guide bar at <=680px, WCAG AA chronicle placeholder & active hover border', () => {
    const css = readStrippedCss();
    const h780 = extractMediaBlocks(css, /@media\s*\(\s*max-height:\s*780px\s*\)/);
    const h680 = extractMediaBlocks(css, /@media\s*\(\s*max-height:\s*680px\s*\)/);
    const h660 = extractMediaBlocks(css, /@media\s*\(\s*max-height:\s*660px\s*\)/);
    expect(h780.length).toBeGreaterThan(0);
    expect(h680.length).toBeGreaterThan(0);
    expect(h660.length).toBeGreaterThan(0);

    const last780 = h780[h780.length - 1]!.index;
    const last680 = h680[h680.length - 1]!.index;
    const last660 = h660[h660.length - 1]!.index;
    expect(last660, 'Authoritative trailing @media (max-height: 660px) must cascade AFTER last @media (max-height: 780px)').toBeGreaterThan(last780);
    expect(last660, 'Authoritative trailing @media (max-height: 660px) must cascade AFTER last @media (max-height: 680px)').toBeGreaterThan(last680);
    const last660Body = h660[h660.length - 1]!.body;
    expect(last660Body, 'Trailing <=660px must own active .nc-pact-hint-strip compact rule').toMatch(
      /\.nc-pact-hint-strip\s*\{[^}]*padding:\s*1px\s+6px/,
    );
    expect(last660Body, 'Trailing <=660px must effectively cap explore relic popover to 146px').toMatch(
      /\.nc-binding-bar\[hidden\]\s*\+\s*\.nc-bottom-dock\s+\.nc-relic-popover\s*\{[^}]*max-height:\s*146px/,
    );

    // Dead 118px duplicate inside <=680px must be removed & trailing .nc-codex-modal .nc-codex-guide-bar enforces 3px 14px
    const last680Body = h680[h680.length - 1]!.body;
    expect(last680Body, 'Dead 118px duplicate before 112px inside <=680px must be removed').not.toMatch(
      /\.nc-binding-bar\s*>\s*\.nc-skill-popover\.nc-skill-popover--has-impact\s*\{\s*max-height:\s*118px;\s*\}/,
    );
    const h1120 = extractMediaBlocks(css, /@media\s*\(\s*max-width:\s*1120px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)/);
    expect(h1120.length).toBeGreaterThan(0);
    const last1120Body = h1120[h1120.length - 1]!.body;
    expect(
      last1120Body,
      'Trailing <=1120px/<=680px block must effectively override .nc-codex-guide-bar padding to 3px 14px via .nc-codex-modal .nc-codex-guide-bar',
    ).toMatch(/\.nc-codex-modal\s+\.nc-codex-guide-bar\s*\{[^}]*padding:\s*3px\s+14px/);

    // [R119-7][P2]: trailing cascade upgrade from #7E8999 -> var(--nc-text-muted) (6.81:1) & distinct active hover border on all 3 battle tool buttons
    const legacyDisabledIdx = css.toLowerCase().indexOf('#7e8999');
    expect(legacyDisabledIdx).toBeGreaterThan(-1);
    const afterLegacy = css.slice(legacyDisabledIdx);
    expect(
      afterLegacy,
      'Chronicle preview-locked backup textarea must cascade-override #7E8999 to var(--nc-text-muted) (6.81:1)',
    ).toMatch(
      /\.nc-chronicle-backup-input:disabled,\s*\.nc-chronicle-backup--preview-locked\s+\.nc-chronicle-backup-input\s*\{[^}]*color:\s*var\(--nc-text-muted\)[^}]*-webkit-text-fill-color:\s*var\(--nc-text-muted\)/,
    );
    expect(
      afterLegacy,
      'Chronicle preview-locked backup placeholder must cascade-override #7E8999 to var(--nc-text-muted) (6.81:1)',
    ).toMatch(
      /\.nc-chronicle-backup-input:disabled::placeholder,\s*\.nc-chronicle-backup--preview-locked\s+\.nc-chronicle-backup-input::placeholder\s*\{[^}]*color:\s*var\(--nc-text-muted\)/,
    );
    for (const cls of ['nc-skill-inspect-btn', 'nc-target-inspect-btn', 'nc-battle-log-btn']) {
      const hoverRe = new RegExp(`\\.nc-btn\\.${cls}\\.nc-btn--active:hover:not\\(:disabled\\)\\s*\\{([^}]*)\\}`);
      const m = hoverRe.exec(css);
      expect(m, `Missing active hover rule for .${cls}`).not.toBeNull();
      expect(m![1], `.${cls}.nc-btn--active:hover border must contrast against --nc-amber-bright background`).toMatch(
        /border-color:\s*var\(--nc-text-primary\)/,
      );
    }
  });

  it('5. [R119-5][P2] + [R119-6][P2]: deduplicates embedded boss phase progress in [P] pact popover & renders bind_fail_rage in coral (phase) tone in [H] battle log', () => {
    activeEnv = installFakeDom();
    const hud = mountHud(activeEnv.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });
    try {
      const baseSnap = createPreviewViewModelSource('battle').getSnapshot();
      const vm: UiViewModel = {
        ...baseSnap,
        battle: {
          ...baseSnap.battle!,
          binding: {
            ...baseSnap.battle!.binding!,
            conditionMet: false,
            bondConditionLabel: '需先将镇守压入终阶（当前 1/2 阶）',
            bondConditionProgress: '1/2阶',
          },
          recentEvents: [
            {
              id: 'ev_rage_1',
              kind: 'bind_fail_rage',
              sourceId: null,
              targetId: 'foe_0',
              value: 1,
              effectiveness: null,
              label: '结契未果 · 敌兽激怒！',
            },
          ],
        },
      };
      hud.update(vm);

      // Open [P] pact popover via mouseover on .nc-binding-chance (which owns onPactTriggerPointerOver)
      const chanceWrap = activeEnv.host.findByClass('nc-binding-chance')!;
      chanceWrap.dispatchEvent({ type: 'mouseover', target: chanceWrap });
      const pactPop = activeEnv.host.findByClass('nc-pact-popover')!;
      expect(pactPop.hidden, 'Pact popover must open on .nc-binding-chance mouseover').toBe(false);
      expect(pactPop.textContent).toContain('需先将镇守压入终阶（当前 1/2 阶）');
      expect(
        pactPop.textContent,
        '[R119-5] Pact popover must NOT append duplicate （1/2阶） when already embedded in label',
      ).not.toContain('（1/2阶）');

      // Open [H] battle log drawer
      const logBtn = activeEnv.host.findByClass('nc-battle-log-btn')!;
      logBtn.click();
      const logDrawer = activeEnv.host.findByClass('nc-battle-log-drawer')!;
      const rageBadge = logDrawer.findByClass('nc-battle-log-badge');
      expect(rageBadge).not.toBeNull();
      expect(rageBadge!.textContent).toContain('激怒');
      expect(
        rageBadge!.classList.contains('nc-battle-log-badge--phase'),
        '[R119-6] bind_fail_rage must use danger coral --phase tone, not positive jade --pact tone',
      ).toBe(true);
      expect(rageBadge!.classList.contains('nc-battle-log-badge--pact')).toBe(false);
    } finally {
      hud.destroy();
    }
  });

  it('6. [R119-8][P2]: hoists hasOtherVisibleDialog() into Phase 1 Pure Reads before top-bar DOM writes (0 Write->Read FSL when audio mixer is open)', () => {
    activeEnv = installFakeDom();
    const { doc, host, onGetComputedStyle } = activeEnv;
    const hud = mountHud(host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
      onToggleMute: vi.fn(),
    });
    try {
      const snap = createPreviewViewModelSource('dungeon').getSnapshot();
      hud.update(snap);

      // Open the audio mixer popover via .nc-audio-mixer-toggle
      const mixerBtn = host.findByClass('nc-audio-mixer-toggle')!;
      mixerBtn.click();
      const mixerPop = host.findByClass('nc-audio-mixer-popover')!;
      expect(mixerPop.hidden, 'Audio mixer popover must be open').toBe(false);

      // Mount an external visible sibling dialog so hasOtherVisibleDialog() executes getComputedStyle
      const siblingDlg = doc.createElement('div');
      siblingDlg.setAttribute('role', 'dialog');
      siblingDlg.hidden = false;
      host.appendChild(siblingDlg);

      // Record Write -> getComputedStyle timeline during hud.update() with changed top-bar turn
      let domWritesDuringUpdate = 0;
      let postWriteComputedStyleCalls = 0;
      doc.onDomWrite = () => {
        domWritesDuringUpdate += 1;
      };
      onGetComputedStyle.push(() => {
        if (domWritesDuringUpdate > 0) {
          postWriteComputedStyleCalls += 1;
        }
      });

      hud.update({
        ...snap,
        dungeon: { ...snap.dungeon, turn: snap.dungeon.turn + 1 },
      });

      expect(domWritesDuringUpdate, 'Top-bar turn update must have executed DOM writes').toBeGreaterThan(0);
      expect(
        postWriteComputedStyleCalls,
        '[R119-8] hasOtherVisibleDialog() must execute in Phase 1 Pure Reads BEFORE top-bar DOM writes (0 Write->Read FSL)',
      ).toBe(0);
    } finally {
      doc.onDomWrite = null;
      hud.destroy();
    }
  });

  it('7. [R119-Play-6][P3] + V12-R119 Top-2/3: zeroes initial hidden HUD canvases (0x0 vs 300x150), adds 720p party-slot bottom padding & dims locked BaseCamp relics', () => {
    activeEnv = installFakeDom();
    const hud = mountHud(activeEnv.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });
    try {
      // Right after mountHud() (before any battle/shield update), hidden shield/weakness/charge & factor canvases must be 0x0, NOT browser default 300x150!
      const iconCanvases = activeEnv.host.querySelectorAll('canvas').filter((c) =>
        c.classList.contains('nc-canvas-icon'),
      );
      expect(iconCanvases.length).toBeGreaterThanOrEqual(11);
      const oversized = iconCanvases.filter((c) => c.width === 300 || c.height === 150);
      expect(
        oversized.length,
        `[R119-Play-6] Zero hidden HUD icon canvases may keep default 300x150 backing store (found ${oversized.length})`,
      ).toBe(0);
    } finally {
      hud.destroy();
    }

    const css = readStrippedCss();
    const body780 = extractMediaBlocks(css, /@media\s*\(\s*max-height:\s*780px\s*\)/)
      .map((b) => b.body)
      .join('\n');
    expect(body780, 'V12-R119 Top-2: 720p status row compacts badges and adds bottom breathing padding').toMatch(
      /\.nc-slot-status-row\s*\{[^}]*padding-bottom:\s*2px/,
    );
    expect(css, 'V12-R119 Top-3: BaseCamp locked loadout chips use subdued --nc-text-muted text until hovered/focused').toMatch(
      /\.nc-btn\.nc-basecamp-loadout-chip--locked[^{]*\{[^}]*color:\s*var\(--nc-text-muted\)/,
    );
    expect(
      css,
      'R69-B8B R2 ([P2-1]): BaseCamp locked loadout chip dashed border keeps >= 3.0:1 WCAG 1.4.11 contrast (rgba(101, 123, 168, 0.78))',
    ).toMatch(
      /\.nc-btn\.nc-basecamp-loadout-chip--locked[^{]*\{[^}]*border-color:\s*rgba\(101,\s*123,\s*168,\s*0\.78\)/,
    );
  });
});
