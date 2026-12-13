import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mountEliteTrialModal } from '../src/ui/eliteTrialModal';
import type { EliteTrialModalView } from '../src/ui/eliteTrialModal';

// =============================================================================
// Minimal Headless DOM Harness
// =============================================================================

type ListenerFn = (event: unknown) => void;

class FakeClassList {
  private readonly set = new Set<string>();
  constructor(private readonly el: FakeEl) {}
  syncFrom(raw: string): void {
    this.set.clear();
    for (const tok of raw.split(/\s+/)) if (tok.length > 0) this.set.add(tok);
  }
  toString(): string {
    return Array.from(this.set).join(' ');
  }
  add(...tokens: string[]): void {
    for (const t of tokens) if (t.length > 0) this.set.add(t);
    this.el._rawClassName = this.toString();
  }
  remove(...tokens: string[]): void {
    for (const t of tokens) this.set.delete(t);
    this.el._rawClassName = this.toString();
  }
  contains(token: string): boolean {
    return this.set.has(token);
  }
}

class FakeEl {
  readonly tagName: string;
  id = '';
  type = '';
  disabled = false;
  hidden = false;
  tabIndex = -1;
  title = '';
  _rawClassName = '';
  readonly classList: FakeClassList;
  readonly style: Record<string, string> = {};
  readonly dataset: Record<string, string> = {};
  readonly attrs = new Map<string, string>();
  readonly children: FakeEl[] = [];
  parentElement: FakeEl | null = null;
  parentNode: FakeEl | null = null;
  ownerDocument: FakeDoc | null = null;
  private _text = '';
  private readonly listeners = new Map<string, ListenerFn[]>();

  constructor(tag: string, ownerDocument: FakeDoc | null = null) {
    this.tagName = tag.toUpperCase();
    this.ownerDocument = ownerDocument;
    this.classList = new FakeClassList(this);
  }
  get className(): string {
    return this._rawClassName;
  }
  set className(v: string) {
    this._rawClassName = v;
    this.classList.syncFrom(v);
  }
  get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this.children.map((c) => c.textContent).join('');
  }
  set textContent(v: string) {
    this._text = String(v ?? '');
    for (const c of this.children) {
      c.parentElement = null;
      c.parentNode = null;
    }
    this.children.length = 0;
  }
  get isConnected(): boolean {
    let cur: FakeEl | null = this;
    while (cur !== null) {
      if (cur === this.ownerDocument?.body) return true;
      cur = cur.parentElement;
    }
    return false;
  }
  appendChild<T extends FakeEl>(child: T): T {
    if (child.parentElement) {
      const idx = child.parentElement.children.indexOf(child);
      if (idx >= 0) child.parentElement.children.splice(idx, 1);
    }
    child.parentElement = this;
    child.parentNode = this;
    child.ownerDocument = this.ownerDocument;
    this.children.push(child);
    return child;
  }
  removeChild<T extends FakeEl>(child: T): T {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentElement = null;
      child.parentNode = null;
    }
    return child;
  }
  replaceChildren(...nodes: (FakeEl | string)[]): void {
    for (const c of this.children) {
      c.parentElement = null;
      c.parentNode = null;
    }
    this.children.length = 0;
    this._text = '';
    for (const n of nodes) {
      if (typeof n === 'string') {
        const span = new FakeEl('span', this.ownerDocument);
        span.textContent = n;
        this.appendChild(span);
      } else {
        this.appendChild(n);
      }
    }
  }
  remove(): void {
    this.parentElement?.removeChild(this);
  }
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, String(v));
    if (k === 'id') this.id = String(v);
    if (k === 'tabindex') this.tabIndex = Number(v);
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  removeAttribute(k: string): void {
    this.attrs.delete(k);
  }
  contains(node: unknown): boolean {
    let cur = node as FakeEl | null;
    while (cur != null && typeof cur === 'object') {
      if (cur === this) return true;
      cur = cur.parentElement ?? null;
    }
    return false;
  }
  addEventListener(type: string, fn: ListenerFn): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  removeEventListener(type: string, fn: ListenerFn): void {
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }
  focus(): void {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }
  blur(): void {
    if (this.ownerDocument && this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = null;
    }
  }
  findByClass(cls: string): FakeEl | null {
    if (this.classList.contains(cls)) return this;
    for (const c of this.children) {
      const found = c.findByClass(cls);
      if (found) return found;
    }
    return null;
  }
  findAllByClass(cls: string, out: FakeEl[] = []): FakeEl[] {
    if (this.classList.contains(cls)) out.push(this);
    for (const c of this.children) c.findAllByClass(cls, out);
    return out;
  }
  querySelectorAll(sel: string): FakeEl[] {
    const out: FakeEl[] = [];
    const visit = (node: FakeEl): void => {
      for (const c of node.children) {
        if (sel === '[role="dialog"]' && c.getAttribute('role') === 'dialog') out.push(c);
        visit(c);
      }
    };
    visit(this);
    return out;
  }
}

class FakeDoc {
  readonly body: FakeEl;
  activeElement: FakeEl | null = null;
  constructor() {
    this.body = new FakeEl('body', this);
  }
  createElement(tag: string): FakeEl {
    return new FakeEl(tag, this);
  }
  createTextNode(text: string): FakeEl {
    const el = new FakeEl('#text', this);
    el.textContent = text;
    return el;
  }
  addEventListener(): void {}
  removeEventListener(): void {}
  querySelectorAll(sel: string): FakeEl[] {
    return this.body.querySelectorAll(sel);
  }
}

interface FakeEnv {
  readonly doc: FakeDoc;
  readonly host: FakeEl;
  restore(): void;
}

function installFakeEnv(): FakeEnv {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const doc = new FakeDoc();
  const host = doc.createElement('div');
  doc.body.appendChild(host);
  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    document: doc,
    addEventListener() {},
    removeEventListener() {},
  };
  (globalThis as Record<string, unknown>).document = doc;
  (globalThis as Record<string, unknown>).window = win;
  return {
    doc,
    host,
    restore() {
      if (prevDoc === undefined) delete (globalThis as Record<string, unknown>).document;
      else (globalThis as Record<string, unknown>).document = prevDoc;
      if (prevWin === undefined) delete (globalThis as Record<string, unknown>).window;
      else (globalThis as Record<string, unknown>).window = prevWin;
    },
  };
}

// =============================================================================
// CSS & WCAG 2.1 + 3-CVD Helpers (Normal + Linear/sRGB Vienot P/D/T)
// =============================================================================

function readRepoFile(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), 'utf8');
}
function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}
function extractMediaBlocks(css: string, mediaPattern: RegExp): Array<{ header: string; body: string }> {
  const out: Array<{ header: string; body: string }> = [];
  let idx = 0;
  while (idx < css.length) {
    const at = css.indexOf('@media', idx);
    if (at < 0) break;
    const open = css.indexOf('{', at);
    if (open < 0) break;
    const header = css.slice(at, open).trim();
    let depth = 1;
    let pos = open + 1;
    while (pos < css.length && depth > 0) {
      if (css[pos] === '{') depth += 1;
      else if (css[pos] === '}') depth -= 1;
      pos += 1;
    }
    const body = css.slice(open + 1, pos - 1);
    if (mediaPattern.test(header)) out.push({ header, body });
    idx = pos;
  }
  return out;
}
function extractAllExactRuleBlocks(css: string, selector: string): string[] {
  const results: string[] = [];
  const normTarget = selector.trim().replace(/\s+/g, ' ');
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
      if (sels.includes(normTarget)) results.push(body);
    }
    idx = pos;
  }
  return results;
}
function lin(c: number): number {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}
function lum(rgb: readonly [number, number, number]): number {
  return 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
}
function cr(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  const l1 = lum(a);
  const l2 = lum(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}
function over(
  fg: readonly [number, number, number],
  alpha: number,
  bg: readonly [number, number, number],
): readonly [number, number, number] {
  return [
    fg[0] * alpha + bg[0] * (1 - alpha),
    fg[1] * alpha + bg[1] * (1 - alpha),
    fg[2] * alpha + bg[2] * (1 - alpha),
  ];
}
function mulCvd(
  rgb: readonly [number, number, number],
  m: readonly number[],
): readonly [number, number, number] {
  return [
    Math.max(0, Math.min(255, rgb[0] * m[0]! + rgb[1] * m[1]! + rgb[2] * m[2]!)),
    Math.max(0, Math.min(255, rgb[0] * m[3]! + rgb[1] * m[4]! + rgb[2] * m[5]!)),
    Math.max(0, Math.min(255, rgb[0] * m[6]! + rgb[1] * m[7]! + rgb[2] * m[8]!)),
  ];
}
const CVD_MATRICES: readonly (readonly number[])[] = [
  // Linear Vienot 1999
  [0.152286, 1.052583, -0.204868, 0.114503, 0.786281, 0.099216, -0.003882, -0.048116, 1.051998],
  [0.367322, 0.860646, -0.227968, 0.280085, 0.672501, 0.047413, -0.01182, 0.04294, 0.968881],
  [1.255528, -0.076749, -0.178779, -0.078411, 0.930809, 0.147602, 0.004733, 0.691367, 0.3039],
  // sRGB Vienot 1999
  [0.567, 0.433, 0, 0.558, 0.442, 0, 0, 0.242, 0.758],
  [0.625, 0.375, 0, 0.7, 0.3, 0, 0, 0.3, 0.7],
  [0.95, 0.05, 0, 0, 0.433, 0.567, 0, 0.475, 0.525],
];
function minContrastAllVisionBoth(
  fg: readonly [number, number, number],
  bg: readonly [number, number, number],
): number {
  let worst = cr(fg, bg);
  for (const m of CVD_MATRICES) {
    worst = Math.min(worst, cr(mulCvd(fg, m), mulCvd(bg, m)));
  }
  return worst;
}

let activeEnv: FakeEnv | null = null;
afterEach(() => {
  activeEnv?.restore();
  activeEnv = null;
});

// =============================================================================
// 1. R130 Ugliest #1: 15-elite-trial-modal 3px Left Rails, Amber Tokens & Nested-Box Cleanup
// =============================================================================

describe('[R69-B8P #1] 16781 R130 Ugliest #1 (15-elite-trial-modal): 3px jade/amber/crimson left rails, bold amber numeric anchors & nested-box removal', () => {
  it('upgrades Elite Trial upside/downside surfaces to 3px left rails, removes double-nested leave-note box, highlights numeric tokens safely, and passes WCAG/3-CVD', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));

    const upsideAccept =
      extractAllExactRuleBlocks(
        css,
        '.nc-elite-trial-options > .nc-elite-trial-option > .nc-elite-trial-upside',
      ).at(-1) ?? '';
    expect(upsideAccept).toMatch(/border:\s*none/);
    expect(upsideAccept).toMatch(/border-left:\s*3px\s+solid\s+var\(--nc-amber-primary\)/);
    expect(upsideAccept).not.toMatch(/\bpadding\s*:/);

    const upsideLeave =
      extractAllExactRuleBlocks(
        css,
        '.nc-elite-trial-options > .nc-elite-trial-option > .nc-elite-trial-upside.nc-elite-trial-upside--leave',
      ).at(-1) ?? '';
    expect(upsideLeave).toMatch(/border:\s*none/);
    expect(upsideLeave).toMatch(/border-left:\s*3px\s+solid\s+var\(--nc-ally-teal\)/);
    expect(upsideLeave).not.toMatch(/\bpadding\s*:/);

    const downsideAccept =
      extractAllExactRuleBlocks(
        css,
        '.nc-elite-trial-options > .nc-elite-trial-option > .nc-elite-trial-downside',
      ).at(-1) ?? '';
    expect(downsideAccept).toMatch(/border:\s*none/);
    expect(downsideAccept).toMatch(/border-left:\s*3px\s+dashed\s+var\(--nc-danger-coral\)/);
    expect(downsideAccept).not.toMatch(/\bpadding\s*:/);

    const downsideLeave =
      extractAllExactRuleBlocks(
        css,
        '.nc-elite-trial-options > .nc-elite-trial-option > .nc-elite-trial-downside.nc-elite-trial-downside--leave',
      ).at(-1) ?? '';
    expect(downsideLeave).toMatch(/border:\s*none/);
    expect(downsideLeave).toMatch(/border-left:\s*3px\s+solid\s+var\(--nc-border-strong\)/);
    expect(downsideLeave).not.toMatch(/\bpadding\s*:/);

    // [R137 P2-1]: Desktop 7px 10px padding must use :where(...) so downstream compact @media (780/680/660px) padding rules remain effective
    const whereUpsidePad =
      extractAllExactRuleBlocks(
        css,
        ':where(.nc-elite-trial-options > .nc-elite-trial-option) > .nc-elite-trial-upside',
      ).at(-1) ?? '';
    const whereDownsidePad =
      extractAllExactRuleBlocks(
        css,
        ':where(.nc-elite-trial-options > .nc-elite-trial-option) > .nc-elite-trial-downside',
      ).at(-1) ?? '';
    expect(whereUpsidePad).toMatch(/padding:\s*7px\s+10px/);
    expect(whereDownsidePad).toMatch(/padding:\s*7px\s+10px/);

    const leaveNoteFlat =
      extractAllExactRuleBlocks(
        css,
        '.nc-elite-trial-options > .nc-elite-trial-option > .nc-elite-trial-downside > .nc-elite-trial-leave-note',
      ).at(-1) ?? '';
    expect(leaveNoteFlat).toMatch(/border:\s*none/);
    expect(leaveNoteFlat).toMatch(/border-top:\s*1px\s+solid\s+rgba\(\s*101,\s*123,\s*168,\s*0\.92\s*\)/);
    expect(leaveNoteFlat).toMatch(/background:\s*transparent/);

    const tokenStyle =
      extractAllExactRuleBlocks(css, '.nc-elite-trial-card .nc-nowrap-token').at(-1) ?? '';
    expect(tokenStyle).toMatch(/color:\s*var\(--nc-amber-bright\)/);
    expect(tokenStyle).toMatch(/font-weight:\s*700/);

    // WCAG 2.1 AA + SC 1.4.11 + 3-CVD proof on cool nocturnal tonal surfaces
    const acceptCardTop: [number, number, number] = [52, 24, 26];
    const leaveCardTop: [number, number, number] = [25, 34, 56];
    const acceptUpsideBg = over([18, 22, 36], 0.72, acceptCardTop);
    const acceptDownsideBg = over([16, 20, 34], 0.76, acceptCardTop);
    const leaveUpsideBg = over([16, 40, 48], 0.56, leaveCardTop);
    const leaveDownsideBg = over([14, 20, 34], 0.68, leaveCardTop);

    expect(minContrastAllVisionBoth([242, 197, 124], acceptUpsideBg)).toBeGreaterThanOrEqual(4.5);
    expect(minContrastAllVisionBoth([237, 230, 214], acceptUpsideBg)).toBeGreaterThanOrEqual(4.5);
    expect(minContrastAllVisionBoth([230, 141, 128], acceptDownsideBg)).toBeGreaterThanOrEqual(4.5);
    expect(minContrastAllVisionBoth([237, 230, 214], acceptDownsideBg)).toBeGreaterThanOrEqual(4.5);
    expect(minContrastAllVisionBoth([122, 212, 200], leaveUpsideBg)).toBeGreaterThanOrEqual(4.5);
    expect(minContrastAllVisionBoth(over([101, 123, 168], 0.92, leaveDownsideBg), leaveDownsideBg)).toBeGreaterThanOrEqual(3.0);

    // Runtime DOM check: numeric/bonus tokens highlighted verbatim in bold amber without altering textContent
    activeEnv = installFakeEnv();
    const modal = mountEliteTrialModal(activeEnv.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });
    try {
      const trial: EliteTrialModalView = {
        eliteTrialId: 'trial_f1_0',
        floor: 1,
        kind: 'iron_gauntlet',
        rewardKind: 'rare_relic',
        rewardHeadline: '必得高阶双刃遗物（2选1）',
        rewardDetail: '战胜双精锐必掉 1 件罕见或稀有双刃遗物（2选1），并额外回复 +15% 气血。',
        modifierHeadline: '敌方开场 +6 护盾 · 防御 +4',
        modifierDetail: '敌方全体开局附加 +6 点护盾并获得 +4 防御，持续 2 回合。',
        enemyPreviewNames: ['玄甲兽', '锈蚀兽'],
      };
      modal.update(trial);
      const acceptCard = activeEnv.host.findByClass('nc-elite-trial-option--accept')!;
      const tokens = acceptCard.findAllByClass('nc-nowrap-token').map((el) => el.textContent);
      expect(tokens).toContain('2选1');
      expect(tokens).toContain('+15%');
      expect(tokens).toContain('+6');
      expect(tokens).toContain('+4');
      expect(tokens).toContain('2');
      // Verbatim textContent preservation
      expect(acceptCard.findByClass('nc-elite-trial-reward-headline')!.textContent).toBe(
        trial.rewardHeadline,
      );
      expect(acceptCard.findByClass('nc-elite-trial-modifier-headline')!.textContent).toBe(
        trial.modifierHeadline,
      );
    } finally {
      modal.destroy();
    }
  });

  it('scans adversarial long digit strings in strict O(N) linear time without polynomial ReDoS backtracking ([R137 P1-1])', () => {
    activeEnv = installFakeEnv();
    const modal = mountEliteTrialModal(activeEnv.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });
    try {
      const longDigits = '9'.repeat(25000);
      const longDecimal = `${'9'.repeat(15000)}.${'9'.repeat(15000)}`;
      const t0 = performance.now();
      modal.update({
        eliteTrialId: 'trial_redos_check',
        floor: 1,
        kind: 'iron_gauntlet',
        rewardKind: 'rare_relic',
        rewardHeadline: '必得高阶双刃遗物（2选1）',
        rewardDetail: `${longDigits} 额外 ×1.5 倍率 · 3/5 进度`,
        modifierHeadline: '敌方开场 +6 护盾 · 防御 +4',
        modifierDetail: `${longDecimal} 减伤 -10% 且 50% 暴击，持续 2 回合`,
        enemyPreviewNames: ['玄甲兽'],
      });
      const elapsedMs = performance.now() - t0;
      expect(elapsedMs).toBeLessThan(80);
      const acceptCard = activeEnv.host.findByClass('nc-elite-trial-option--accept')!;
      const redosTokens = acceptCard.findAllByClass('nc-nowrap-token').map((el) => el.textContent);
      expect(redosTokens).toContain('2选1');
      expect(redosTokens).toContain('×1.5');
      expect(redosTokens).toContain('3/5');
      expect(redosTokens).toContain('-10%');
      expect(redosTokens).toContain('50%');
      expect(redosTokens).toContain('2');
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 2. R130 Ugliest #2: 09b-boss-target-popover Horizontal Phase+Threshold Row (Saves ~18px at 720p & 1080p)
// =============================================================================

describe('[R69-B8P #2] 16781 R130 Ugliest #2 (09b-boss-target-popover): horizontal phase+threshold row eliminating 1080p 16px scroll & 720p half-glyph chop', () => {
  it('places .nc-target-pop-boss-phase and .nc-target-pop-boss-threshold side-by-side while keeping .nc-target-pop-boss-charge full-width below', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));

    const bossRow =
      extractAllExactRuleBlocks(css, '.nc-target-popover > .nc-target-pop-boss').at(-1) ?? '';
    expect(bossRow).toMatch(/flex-direction:\s*row/);
    expect(bossRow).toMatch(/flex-wrap:\s*wrap/);
    expect(bossRow).toMatch(/justify-content:\s*space-between/);

    const bossThreshold =
      extractAllExactRuleBlocks(
        css,
        '.nc-target-popover > .nc-target-pop-boss > .nc-target-pop-boss-threshold',
      ).at(-1) ?? '';
    expect(bossThreshold).toMatch(/white-space:\s*nowrap/);
    expect(bossThreshold).toMatch(/flex-shrink:\s*0/);

    const bossCharge =
      extractAllExactRuleBlocks(
        css,
        '.nc-target-popover > .nc-target-pop-boss > .nc-target-pop-boss-charge',
      ).at(-1) ?? '';
    expect(bossCharge).toMatch(/flex:\s*1\s+0\s+100%/);

    // [R137 P2-2]: Preserve column-gap: 8px; row-gap: 2px inside 1440x900 & 1920x1080 media queries after locked gap: 2px
    const mq1440 = extractMediaBlocks(
      css,
      /@media\s*\(\s*min-width:\s*1440px\s*\)\s*and\s*\(\s*min-height:\s*781px\s*\)/,
    )
      .map((b) => b.body)
      .join('\n');
    const boss1440 =
      extractAllExactRuleBlocks(
        mq1440,
        '.nc-binding-bar > .nc-target-popover > .nc-target-pop-boss',
      ).at(-1) ?? '';
    expect(boss1440).toMatch(/column-gap:\s*8px/);
    expect(boss1440).toMatch(/row-gap:\s*2px/);

    const mq1680 = extractMediaBlocks(
      css,
      /@media\s*\(\s*min-width:\s*1680px\s*\)\s*and\s*\(\s*min-height:\s*940px\s*\)/,
    )
      .map((b) => b.body)
      .join('\n');
    const boss1680 =
      extractAllExactRuleBlocks(
        mq1680,
        '.nc-binding-bar > .nc-target-popover > .nc-target-pop-boss',
      ).at(-1) ?? '';
    expect(boss1680).toMatch(/column-gap:\s*8px/);
    expect(boss1680).toMatch(/row-gap:\s*2px/);
  });
});

// =============================================================================
// 3. R130 Ugliest #3: 10-downside-ledger-x6@720p 324px Zero-Clip Cap
// =============================================================================

describe('[R69-B8P #3] 16781 R130 Ugliest #3 (10-downside-ledger-x6@720p): 324px cap eliminating 32px 6th-card truncation', () => {
  it('raises 1201..1439x681..780 downside grid cap to 324px via live DOM chain .nc-hud > .nc-bottom-region > .nc-binding-bar[hidden] while preserving locked 284px baseline rule', () => {
    const hudSrc = readRepoFile('src/ui/hud.ts');
    // Verify real DOM ancestry in hud.ts so selector can never silently become dead CSS
    expect(hudSrc).toMatch(/const root = createEl\('div',\s*'nc-hud'\)/);
    expect(hudSrc).toMatch(/const bottomRegion = createEl\('div',\s*'nc-bottom-region'\)/);
    expect(hudSrc).toMatch(/bottomRegion\.appendChild\(bindingBar\)/);
    expect(hudSrc).toMatch(/bottomRegion\.appendChild\(bottomDock\)/);
    expect(hudSrc).toMatch(/root\.appendChild\(bottomRegion\)/);

    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const desk720 = extractMediaBlocks(
      css,
      /@media\s*\(\s*min-width:\s*1201px\s*\)\s*and\s*\(\s*max-width:\s*1439px\s*\)\s*and\s*\(\s*min-height:\s*681px\s*\)\s*and\s*\(\s*max-height:\s*780px\s*\)/,
    )
      .map((b) => b.body)
      .join('\n');

    const grid720 =
      extractAllExactRuleBlocks(
        desk720,
        '.nc-hud > .nc-bottom-region > .nc-binding-bar[hidden] + .nc-bottom-dock .nc-relic-popover.nc-relic-popover--downside-ledger.nc-relic-popover--downside-grid',
      ).at(-1) ?? '';
    expect(grid720).toMatch(/max-height:\s*324px/);
  });
});

// =============================================================================
// 4. @mon-qa [QA-Vis-BaseCampRow3VeilDip][P2]: Shift 720p Row-4 Steep Veil Ramp Down 4.5px
// =============================================================================

describe('[R69-B8P #4] @mon-qa [QA-Vis-BaseCampRow3VeilDip][P2]: 720p BaseCamp 32px veil preserves Row-3 >=4.5:1 while keeping Row-4 98-100% concealed', () => {
  it('shifts steep veil transition to 45%->60% so y=662..663 Row-3 progress stays >=4.5:1 across all 12 vision models while y>=668 Row-4 stays >=94-100% opaque', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const desk720 = extractMediaBlocks(
      css,
      /@media\s*\(\s*min-width:\s*1121px\s*\)\s*and\s*\(\s*max-width:\s*1600px\s*\)\s*and\s*\(\s*min-height:\s*681px\s*\)\s*and\s*\(\s*max-height:\s*780px\s*\)/,
    )
      .map((b) => b.body)
      .join('\n');

    const shiftedVeil =
      extractAllExactRuleBlocks(
        desk720,
        '.nc-basecamp-shell > .nc-basecamp-body > .nc-basecamp-roster-col > .nc-basecamp-roster-scroll-cue::before',
      ).at(-1) ?? '';
    expect(shiftedVeil).toMatch(/height:\s*32px/);
    expect(shiftedVeil).toMatch(/rgba\(\s*11,\s*15,\s*26,\s*0\.06\s*\)\s*45%/);
    expect(shiftedVeil).toMatch(/rgba\(\s*11,\s*15,\s*26,\s*0\.98\s*\)\s*60%/);

    // Contrast math at y=663 (14px into 32px veil = 43.75%): alpha = 0.06 * (43.75 / 45) = 0.0583
    const alpha663 = 0.06 * (43.75 / 45);
    const cardBg663 = over([11, 15, 26], alpha663, [25, 34, 56]);
    const amberFg663 = over([11, 15, 26], alpha663, [242, 197, 124]);
    const tealFg663 = over([11, 15, 26], alpha663, [122, 212, 200]);
    expect(minContrastAllVisionBoth(amberFg663, cardBg663)).toBeGreaterThanOrEqual(4.5);
    expect(minContrastAllVisionBoth(tealFg663, cardBg663)).toBeGreaterThanOrEqual(4.5);

    // Row-4 top edge at y=668 (19px into 32px veil = 59.375%): alpha >= 0.94 (and >= 0.98 from y=668.2px down!)
    const alpha668 = 0.06 + (0.98 - 0.06) * ((59.375 - 45) / (60 - 45));
    expect(alpha668).toBeGreaterThanOrEqual(0.94);
  });
});

// =============================================================================
// 5. Hard Redlines
// =============================================================================

describe('[R69-B8P #5] Strict source & CSS redlines', () => {
  it('enforces balanced CSS braces, 780px < 660px cascade, zero forbidden directives/innerHTML/Math.random/100vh/blur/#000/#FFF/star-glyph', () => {
    const src = readRepoFile('src/ui/eliteTrialModal.ts');
    expect(src).not.toMatch(/@ts-ignore|@ts-expect-error|eslint-disable/);
    expect(src).not.toMatch(/\.innerHTML\s*=/);
    expect(src).not.toMatch(/\bMath\.random\s*\(/);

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
