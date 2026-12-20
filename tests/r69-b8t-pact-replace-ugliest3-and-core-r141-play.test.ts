import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { drawBossHudBar, type BossStageHudView } from '../src/render/bossStage';
import { PALETTE } from '../src/render/palette';
import { mountHud } from '../src/ui/hud';
import { mountPactReplaceModal, type PactReplaceRequest } from '../src/ui/pactReplaceModal';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { UnitView } from '../src/ui/viewModel';

type ListenerFn = (ev: unknown) => void;

class FakeClassList {
  private readonly set = new Set<string>();
  add(...tokens: string[]): void {
    for (const t of tokens) if (t) this.set.add(t);
  }
  remove(...tokens: string[]): void {
    for (const t of tokens) this.set.delete(t);
  }
  toggle(token: string, force?: boolean): boolean {
    if (force === undefined) {
      if (this.set.has(token)) {
        this.set.delete(token);
        return false;
      }
      this.set.add(token);
      return true;
    }
    if (force) {
      this.set.add(token);
      return true;
    }
    this.set.delete(token);
    return false;
  }
  contains(token: string): boolean {
    return this.set.has(token);
  }
  get value(): string {
    return Array.from(this.set).join(' ');
  }
  set value(v: string) {
    this.set.clear();
    for (const part of String(v).split(/\s+/)) if (part) this.set.add(part);
  }
}

class FakeEl {
  readonly tagName: string;
  readonly ownerDocument: FakeDoc;
  readonly classList = new FakeClassList();
  readonly children: FakeEl[] = [];
  readonly dataset: Record<string, string> = {};
  readonly style: Record<string, string> = {};
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, ListenerFn[]>();
  parentNode: FakeEl | null = null;
  parentElement: FakeEl | null = null;
  id = '';
  hidden = false;
  disabled = false;
  tabIndex = 0;
  title = '';
  type = '';
  value = '';
  scrollTop = 0;
  scrollLeft = 0;
  scrollHeight = 120;
  clientHeight = 120;
  scrollWidth = 200;
  clientWidth = 200;
  private _text = '';

  constructor(tag: string, doc: FakeDoc) {
    this.tagName = tag.toUpperCase();
    this.ownerDocument = doc;
  }

  get className(): string {
    return this.classList.value;
  }
  set className(v: string) {
    this.classList.value = v;
  }
  get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this.children.map((c) => c.textContent).join('');
  }
  set textContent(v: string | null) {
    this.children.length = 0;
    this._text = v ?? '';
  }
  get isConnected(): boolean {
    let cur: FakeEl | null = this;
    while (cur) {
      if (cur === this.ownerDocument.body) return true;
      cur = cur.parentElement;
    }
    return false;
  }
  get firstChild(): FakeEl | null {
    return this.children[0] ?? null;
  }
  get lastChild(): FakeEl | null {
    return this.children[this.children.length - 1] ?? null;
  }
  get nextSibling(): FakeEl | null {
    if (!this.parentElement) return null;
    const idx = this.parentElement.children.indexOf(this);
    return idx >= 0 && idx + 1 < this.parentElement.children.length
      ? this.parentElement.children[idx + 1]!
      : null;
  }
  get childNodes(): FakeEl[] {
    return this.children;
  }
  get attributes(): { readonly length: number; readonly [i: number]: { name: string; value: string } } {
    const entries: Array<{ name: string; value: string }> = [];
    for (const [name, value] of this.attrs.entries()) entries.push({ name, value });
    return entries as unknown as {
      readonly length: number;
      readonly [i: number]: { name: string; value: string };
    };
  }
  appendChild(child: FakeEl): FakeEl {
    if (child.parentElement) child.parentElement.removeChild(child);
    child.parentElement = this;
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  removeChild(child: FakeEl): FakeEl {
    const idx = this.children.indexOf(child);
    if (idx >= 0) this.children.splice(idx, 1);
    child.parentElement = null;
    child.parentNode = null;
    return child;
  }
  insertBefore(child: FakeEl, ref: FakeEl | null): FakeEl {
    if (!ref) return this.appendChild(child);
    if (child.parentElement) child.parentElement.removeChild(child);
    const idx = this.children.indexOf(ref);
    if (idx < 0) return this.appendChild(child);
    child.parentElement = this;
    child.parentNode = this;
    this.children.splice(idx, 0, child);
    return child;
  }
  replaceChildren(...nodes: Array<FakeEl | string>): void {
    for (const c of this.children) {
      c.parentElement = null;
      c.parentNode = null;
    }
    this.children.length = 0;
    this._text = '';
    for (const n of nodes) {
      if (typeof n === 'string') this._text += n;
      else this.appendChild(n);
    }
  }
  remove(): void {
    this.parentElement?.removeChild(this);
  }
  setAttribute(name: string, val: string): void {
    this.attrs.set(name, String(val));
    if (name === 'id') this.id = String(val);
    if (name === 'class') this.className = String(val);
    if (name === 'hidden') this.hidden = true;
    if (name === 'title') this.title = String(val);
    if (name.startsWith('data-')) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      this.dataset[camel] = String(val);
    }
  }
  getAttribute(name: string): string | null {
    if (name === 'id' && this.id) return this.id;
    if (name === 'class') return this.className;
    if (name === 'hidden') return this.hidden ? '' : null;
    return this.attrs.get(name) ?? null;
  }
  removeAttribute(name: string): void {
    this.attrs.delete(name);
    if (name === 'hidden') this.hidden = false;
  }
  hasAttribute(name: string): boolean {
    if (name === 'hidden') return this.hidden;
    return this.attrs.has(name);
  }
  addEventListener(type: string, fn: ListenerFn): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }
  removeEventListener(type: string, fn: ListenerFn): void {
    const arr = this.listeners.get(type);
    if (!arr) return;
    const idx = arr.indexOf(fn);
    if (idx >= 0) arr.splice(idx, 1);
  }
  focus(): void {
    this.ownerDocument.activeElement = this;
  }
  blur(): void {
    if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = null;
  }
  contains(node: FakeEl | null): boolean {
    let cur = node;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }
  closest(selector: string): FakeEl | null {
    const cls = selector.startsWith('.') ? selector.slice(1) : null;
    let cur: FakeEl | null = this;
    while (cur) {
      if (cls && cur.classList.contains(cls)) return cur;
      if (selector === '[role="dialog"]' && cur.getAttribute('role') === 'dialog') return cur;
      cur = cur.parentElement;
    }
    return null;
  }
  getBoundingClientRect(): { left: number; top: number; right: number; bottom: number; width: number; height: number } {
    return { left: 0, top: 0, right: this.clientWidth, bottom: this.clientHeight, width: this.clientWidth, height: this.clientHeight };
  }
  getContext(): null {
    return null;
  }
  querySelector(selector: string): FakeEl | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
  querySelectorAll(selector: string): FakeEl[] {
    const out: FakeEl[] = [];
    const cls = selector.startsWith('.') ? selector.slice(1) : null;
    const walk = (el: FakeEl): void => {
      for (const ch of el.children) {
        if (
          (cls && ch.classList.contains(cls)) ||
          (selector === '[role="dialog"]' && ch.getAttribute('role') === 'dialog')
        ) {
          out.push(ch);
        }
        walk(ch);
      }
    };
    walk(this);
    return out;
  }
  findByClass(cls: string): FakeEl | null {
    if (this.classList.contains(cls)) return this;
    for (const c of this.children) {
      const hit = c.findByClass(cls);
      if (hit) return hit;
    }
    return null;
  }
  findAllByClass(cls: string): FakeEl[] {
    const out: FakeEl[] = [];
    if (this.classList.contains(cls)) out.push(this);
    for (const c of this.children) out.push(...c.findAllByClass(cls));
    return out;
  }
}

class FakeDoc {
  readonly documentElement: FakeEl;
  readonly body: FakeEl;
  activeElement: FakeEl | null = null;
  private readonly listeners = new Map<string, ListenerFn[]>();

  constructor() {
    this.documentElement = new FakeEl('html', this);
    this.body = new FakeEl('body', this);
    this.documentElement.appendChild(this.body);
  }
  createElement(tag: string): FakeEl {
    return new FakeEl(tag, this);
  }
  createElementNS(_ns: string, tag: string): FakeEl {
    return new FakeEl(tag, this);
  }
  addEventListener(type: string, fn: ListenerFn): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }
  removeEventListener(type: string, fn: ListenerFn): void {
    const arr = this.listeners.get(type);
    if (!arr) return;
    const idx = arr.indexOf(fn);
    if (idx >= 0) arr.splice(idx, 1);
  }
  querySelectorAll(selector: string): FakeEl[] {
    return this.body.querySelectorAll(selector);
  }
  querySelector(selector: string): FakeEl | null {
    return this.body.querySelector(selector);
  }
}

interface FakeEnv {
  doc: FakeDoc;
  host: FakeEl;
  dispatchWindowKeyDown(ev: { key: string; code?: string; repeat?: boolean }): { defaultPrevented: boolean };
  restore(): void;
}

function installFakeEnv(): FakeEnv {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const prevRaf = (globalThis as Record<string, unknown>).requestAnimationFrame;
  const prevCaf = (globalThis as Record<string, unknown>).cancelAnimationFrame;

  const doc = new FakeDoc();
  const host = doc.createElement('div');
  doc.body.appendChild(host);
  const winListeners = new Map<string, ListenerFn[]>();
  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    document: doc,
    addEventListener(type: string, fn: ListenerFn) {
      const arr = winListeners.get(type) ?? [];
      arr.push(fn);
      winListeners.set(type, arr);
    },
    removeEventListener(type: string, fn: ListenerFn) {
      const arr = winListeners.get(type);
      if (!arr) return;
      const idx = arr.indexOf(fn);
      if (idx >= 0) arr.splice(idx, 1);
    },
    getComputedStyle() {
      return { display: 'block', visibility: 'visible', opacity: '1' };
    },
    requestAnimationFrame: undefined as unknown,
    cancelAnimationFrame: undefined as unknown,
  };
  (globalThis as Record<string, unknown>).requestAnimationFrame = undefined;
  (globalThis as Record<string, unknown>).cancelAnimationFrame = undefined;
  (globalThis as Record<string, unknown>).document = doc;
  (globalThis as Record<string, unknown>).window = win;

  return {
    doc,
    host,
    dispatchWindowKeyDown(ev) {
      let defaultPrevented = false;
      const payload = {
        type: 'keydown',
        key: ev.key,
        code: ev.code ?? ev.key,
        repeat: Boolean(ev.repeat),
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        target: doc.body,
        preventDefault() {
          defaultPrevented = true;
        },
        stopPropagation() {},
      };
      for (const fn of [...(winListeners.get('keydown') ?? [])]) fn(payload);
      return { defaultPrevented };
    },
    restore() {
      (globalThis as Record<string, unknown>).document = prevDoc;
      (globalThis as Record<string, unknown>).window = prevWin;
      (globalThis as Record<string, unknown>).requestAnimationFrame = prevRaf;
      (globalThis as Record<string, unknown>).cancelAnimationFrame = prevCaf;
    },
  };
}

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
function invLin(l: number): number {
  const c = Math.max(0, Math.min(1, l));
  return (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055) * 255;
}
function mulRgb(rgb: readonly [number, number, number], m: readonly number[]): readonly [number, number, number] {
  return [
    Math.max(0, Math.min(255, rgb[0] * m[0]! + rgb[1] * m[1]! + rgb[2] * m[2]!)),
    Math.max(0, Math.min(255, rgb[0] * m[3]! + rgb[1] * m[4]! + rgb[2] * m[5]!)),
    Math.max(0, Math.min(255, rgb[0] * m[6]! + rgb[1] * m[7]! + rgb[2] * m[8]!)),
  ];
}
function mulLinearRgb(rgb: readonly [number, number, number], m: readonly number[]): readonly [number, number, number] {
  const r = lin(rgb[0]);
  const g = lin(rgb[1]);
  const b = lin(rgb[2]);
  return [
    invLin(r * m[0]! + g * m[1]! + b * m[2]!),
    invLin(r * m[3]! + g * m[4]! + b * m[5]!),
    invLin(r * m[6]! + g * m[7]! + b * m[8]!),
  ];
}
// True 13-model WCAG vision suite: Normal + 6 Linear-RGB (Machado 2009 P/D/T + Vienot 1999 P/D/T) + 6 sRGB-gamma (Machado 2009 P/D/T + Vienot 1999 P/D/T)
const MACHADO_MATRICES: readonly (readonly number[])[] = [
  [0.152286, 1.052583, -0.204868, 0.114503, 0.786281, 0.099216, -0.003882, -0.048116, 1.051998],
  [0.367322, 0.860646, -0.227968, 0.280085, 0.672501, 0.047413, -0.01182, 0.04294, 0.968881],
  [1.255528, -0.076749, -0.178779, -0.078411, 0.930809, 0.147602, 0.004733, 0.691367, 0.3039],
];
const VIENOT_MATRICES: readonly (readonly number[])[] = [
  [0.567, 0.433, 0, 0.558, 0.442, 0, 0, 0.242, 0.758],
  [0.625, 0.375, 0, 0.7, 0.3, 0, 0, 0.3, 0.7],
  [0.95, 0.05, 0, 0, 0.433, 0.567, 0, 0.475, 0.525],
];
function minContrastAll13Models(
  fg: readonly [number, number, number],
  bg: readonly [number, number, number],
): number {
  let worst = cr(fg, bg);
  for (const m of [...MACHADO_MATRICES, ...VIENOT_MATRICES]) {
    worst = Math.min(worst, cr(mulLinearRgb(fg, m), mulLinearRgb(bg, m)));
    worst = Math.min(worst, cr(mulRgb(fg, m), mulRgb(bg, m)));
  }
  return worst;
}

let activeEnv: FakeEnv | null = null;
afterEach(() => {
  activeEnv?.restore();
  activeEnv = null;
});

function makeSlotUnit(spIdx: number, isActive: boolean): UnitView {
  const sp = CONTENT_PACK.species[spIdx]!;
  return {
    instanceId: `u_${sp.id}`,
    speciesId: sp.id,
    name: sp.name,
    side: 'ally',
    clan: sp.clan,
    element: sp.element,
    row: isActive ? 'front' : 'back',
    hp: sp.baseStats.maxHp,
    maxHp: sp.baseStats.maxHp,
    shield: 0,
    charge: 0,
    maxCharge: 2,
    spd: sp.baseStats.spd,
    hostility: 0,
    isActive,
    isBoss: false,
    weakness: 0,
    statuses: [],
    affixes: [],
  };
}

// =============================================================================
// 1. R133 Ugliest #3: 16-pact-replace-modal (Compact Header, [0] Visual Dedup, [1] Locked Note, Color Stat Deltas)
// =============================================================================

describe('[R69-B8T #1] R133 Ugliest #3 (16-pact-replace-modal): compact header, visual [0] dedup, [1] locked summary & colored stat deltas', () => {
  it('visually deduplicates [0] in subtitle/footer while preserving exact locked textContent, fills [1] void via .nc-pact-replace-locked-note (never .nc-pact-replace-diff), and renders colored stat deltas on replaceable slots', () => {
    activeEnv = installFakeEnv();
    const modal = mountPactReplaceModal(activeEnv.host as unknown as HTMLElement, {
      onSelectSlot: vi.fn(),
    });
    try {
      const targetSp = CONTENT_PACK.species[3]!;
      const s0 = makeSlotUnit(0, true);
      const s1 = makeSlotUnit(1, false);
      const s2 = makeSlotUnit(2, false);
      const req: PactReplaceRequest = {
        targetIndex: 0,
        targetName: targetSp.name,
        targetSpeciesId: targetSp.id,
        targetClan: targetSp.clan,
        targetElement: targetSp.element,
        chancePct: 68,
        targetAlreadyInCodex: false,
        recommendedSlotIndex: 1,
        slots: [
          { slotIndex: 0, unit: s0, isLivingActive: true, isRecommended: false },
          { slotIndex: 1, unit: s1, isLivingActive: false, isRecommended: true },
          { slotIndex: 2, unit: s2, isLivingActive: false, isRecommended: false },
        ],
      };
      modal.open(req);

      // 1a. Subtitle keeps exact <BR> + 2-line textContent, marks 2nd line .nc-pact-replace-subtitle-extra for visual hide
      const subtitle = activeEnv.host.findByClass('nc-pact-replace-subtitle')!;
      const brExtra = subtitle.children.find((c) => c.tagName === 'BR');
      const extraSpan = subtitle.findAllByClass('nc-pact-replace-subtitle-extra');
      expect(brExtra?.classList.contains('nc-pact-replace-subtitle-extra')).toBe(true);
      expect(extraSpan.length).toBeGreaterThanOrEqual(2);
      expect(subtitle.textContent).toContain('[0] 仅入谱不换阵');

      // 1b. Footer hint keeps exact 34-char textContent while wrapping duplicate [0] clause in .nc-sr-only
      const footerHint = activeEnv.host.findByClass('nc-pact-replace-hint')!;
      expect(footerHint.textContent).toBe(
        '提示：出战存活兽不可换；按 [0] 仅入谱不换阵，按数字键立即结契。',
      );
      const srDup = footerHint.findByClass('nc-sr-only');
      expect(srDup).not.toBeNull();
      expect(srDup!.textContent).toBe('按 [0] 仅入谱不换阵，');

      // 1c. [1] locked slot fills void via .nc-pact-replace-locked-note (NEVER .nc-pact-replace-diff!) and removes hardcoded white inline color on slot-stats
      const cards = activeEnv.host.findAllByClass('nc-pact-replace-slot');
      expect(cards).toHaveLength(3);
      expect(cards[0]!.findByClass('nc-pact-replace-diff')).toBeNull();
      const lockedNote = cards[0]!.findByClass('nc-pact-replace-locked-note');
      expect(lockedNote).not.toBeNull();
      expect(lockedNote!.textContent).toContain('当前主战');
      expect(lockedNote!.textContent).not.toContain('[0]');
      const s0Stats = cards[0]!.findByClass('nc-pact-replace-slot-stats')!;
      expect(s0Stats.style.color ?? '').toBe('');
      expect(cards[0]!.findByClass('nc-pact-replace-stat-delta')).toBeNull();

      // 1d. Replaceable [2]/[3] slots keep exact slot-stats textContent right after hpWrap AND add colored .nc-pact-replace-stat-delta
      for (const idx of [1, 2] as const) {
        const card = cards[idx]!;
        const sp = CONTENT_PACK.species[idx]!;
        const statsEl = card.findByClass('nc-pact-replace-slot-stats')!;
        expect(statsEl.style.color ?? '').toBe('');
        expect(statsEl.textContent).toBe(
          `基础：攻 ${sp.baseStats.atk} · 防 ${sp.baseStats.def} · 速 ${sp.baseStats.spd}`,
        );
        const deltaEl = card.findByClass('nc-pact-replace-stat-delta');
        expect(deltaEl).not.toBeNull();
        expect(deltaEl!.textContent).toContain('换入：');
        const items = deltaEl!.findAllByClass('nc-pact-replace-stat-delta-item');
        expect(items).toHaveLength(3);
      }

      // [R143 P1-1]: targetBaseStats overrides speciesPreview (and works without speciesPreview) + single-read TOCTOU safety on request/unit/affix getters
      const reads = { targetSp: 0, targetStats: 0, codex: 0, s1Species: 0, s1Affixes: 0, affixName: 0 };
      const customTargetBase = { maxHp: 90, atk: 28, def: 17, spd: 21 };
      const s1Sp = CONTENT_PACK.species[1]!;
      const hostileAffix = {
        id: 'afx_test_single_read',
        polarity: 'positive' as const,
        get name(): string {
          reads.affixName += 1;
          if (reads.affixName > 2) throw new Error('TOCTOU re-read of affix.name');
          return '灵犀';
        },
        summary: '充能 +1',
      };
      const hostileS1: UnitView = {
        ...s1,
        get speciesId(): string {
          reads.s1Species += 1;
          // buildModalSignature + recommendation + renderSlots => <= 3 total (1 per pass, NOT 5 in renderSlots!)
          if (reads.s1Species > 3) throw new Error(`TOCTOU re-read of unit.speciesId (#${reads.s1Species})`);
          return s1Sp.id;
        },
        get affixes() {
          reads.s1Affixes += 1;
          if (reads.s1Affixes > 2) throw new Error(`TOCTOU re-read of unit.affixes (#${reads.s1Affixes})`);
          return [hostileAffix];
        },
      };
      const overrideReq: PactReplaceRequest = {
        targetIndex: 1,
        targetName: '异变古兽',
        get targetSpeciesId(): string {
          reads.targetSp += 1;
          if (reads.targetSp > 4) throw new Error(`TOCTOU re-read of request.targetSpeciesId (#${reads.targetSp})`);
          return 'custom_unknown_species';
        },
        get targetBaseStats() {
          reads.targetStats += 1;
          if (reads.targetStats > 2) throw new Error(`TOCTOU re-read of request.targetBaseStats (#${reads.targetStats})`);
          return customTargetBase;
        },
        get targetAlreadyInCodex(): boolean {
          reads.codex += 1;
          if (reads.codex > 3) throw new Error(`TOCTOU re-read of request.targetAlreadyInCodex (#${reads.codex})`);
          return false;
        },
        targetClan: 'echo',
        targetElement: 'water',
        chancePct: 72,
        recommendedSlotIndex: 1,
        slots: [
          { slotIndex: 0, unit: s0, isLivingActive: true, isRecommended: false },
          { slotIndex: 1, unit: hostileS1, isLivingActive: false, isRecommended: true },
          { slotIndex: 2, unit: s2, isLivingActive: false, isRecommended: false },
        ],
      };
      expect(() => modal.open(overrideReq)).not.toThrow();
      const overrideCards = activeEnv.host.findAllByClass('nc-pact-replace-slot');
      const s1Delta = overrideCards[1]!.findByClass('nc-pact-replace-stat-delta');
      expect(s1Delta, 'targetBaseStats must render stat deltas even without speciesPreview').not.toBeNull();
      const expectedAtkDiff = customTargetBase.atk - s1Sp.baseStats.atk;
      const expectedDefDiff = customTargetBase.def - s1Sp.baseStats.def;
      const expectedSpdDiff = customTargetBase.spd - s1Sp.baseStats.spd;
      expect(s1Delta!.textContent).toContain(`攻 ${expectedAtkDiff > 0 ? `+${expectedAtkDiff}` : expectedAtkDiff}`);
      expect(s1Delta!.textContent).toContain(`防 ${expectedDefDiff > 0 ? `+${expectedDefDiff}` : expectedDefDiff}`);
      expect(s1Delta!.textContent).toContain(`速 ${expectedSpdDiff > 0 ? `+${expectedSpdDiff}` : expectedSpdDiff}`);
    } finally {
      modal.destroy();
    }
  });

  it('enforces compact header, sr-only subtitle hide, locked-note, bench hover, elite-trial hover & stat-delta true 13-model WCAG AA contrast in CSS', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));

    const headerCompact =
      extractAllExactRuleBlocks(css, '.nc-pact-replace-card > .nc-pact-replace-header').at(-1) ?? '';
    expect(headerCompact).toMatch(/gap:\s*3px/);
    expect(headerCompact).toMatch(/padding-bottom:\s*7px/);

    const hideBr =
      extractAllExactRuleBlocks(css, '.nc-pact-replace-subtitle > br.nc-pact-replace-subtitle-extra').at(-1) ??
      '';
    expect(hideBr).toMatch(/display:\s*none/);

    const lockedNoteCss = extractAllExactRuleBlocks(css, '.nc-pact-replace-locked-note').at(-1) ?? '';
    expect(lockedNoteCss).toMatch(/border-left:\s*2px\s+solid\s+var\(--nc-border-strong\)/);

    // [R143 P1-2]: stat-delta border lifted to #8CA4D4 (>=3.0:1 across all 13 models on normal/recommended/hover/inner bg)
    const deltaBarCss = extractAllExactRuleBlocks(css, '.nc-pact-replace-stat-delta').at(-1) ?? '';
    expect(deltaBarCss).toMatch(/background:\s*rgba\(\s*14,\s*20,\s*34,\s*0\.78\s*\)/);
    expect(deltaBarCss).toMatch(/border:\s*1px\s+solid\s+#8CA4D4/i);

    const recCardBg = over([34, 46, 74], 0.94, [18, 25, 43]);
    const hoverCardBg: readonly [number, number, number] = [34, 46, 74];
    const deltaBg = over([14, 20, 34], 0.78, recCardBg);
    // True 13-model WCAG AA check for stat-delta text & border
    expect(minContrastAll13Models([122, 212, 200], deltaBg)).toBeGreaterThanOrEqual(4.5);
    expect(minContrastAll13Models([230, 141, 128], deltaBg)).toBeGreaterThanOrEqual(4.5);
    expect(minContrastAll13Models([185, 196, 216], deltaBg)).toBeGreaterThanOrEqual(4.5);
    expect(minContrastAll13Models([140, 164, 212], recCardBg)).toBeGreaterThanOrEqual(3.0);
    expect(minContrastAll13Models([140, 164, 212], hoverCardBg)).toBeGreaterThanOrEqual(3.0);
    expect(minContrastAll13Models([140, 164, 212], deltaBg)).toBeGreaterThanOrEqual(3.0);

    // Locked-note text & border across all 13 models on disabled card
    const disabledCardBg = over([14, 20, 34], 0.88, [18, 25, 43]);
    const lockedNoteBg = over([25, 34, 56], 0.52, disabledCardBg);
    expect(minContrastAll13Models([233, 238, 248], lockedNoteBg)).toBeGreaterThanOrEqual(4.5);
    expect(minContrastAll13Models([185, 196, 216], lockedNoteBg)).toBeGreaterThanOrEqual(4.5);
    expect(minContrastAll13Models([101, 123, 168], disabledCardBg)).toBeGreaterThanOrEqual(3.0);

    // [R143 P2-3]: Pact-Replace --bench badge & Elite Trial hover/focus dividers pass all 13 models on hover #222E4A
    const benchBadgeLift =
      extractAllExactRuleBlocks(
        css,
        '.nc-pact-replace-slot .nc-pact-replace-badge.nc-pact-replace-badge--bench',
      ).at(-1) ?? '';
    expect(benchBadgeLift).toMatch(/background:\s*rgba\(\s*16,\s*38,\s*42,\s*0\.92\s*\)/);
    const benchBgHover = over([16, 38, 42], 0.92, hoverCardBg);
    expect(minContrastAll13Models([122, 212, 200], benchBgHover)).toBeGreaterThanOrEqual(4.5);

    const eliteHoverDiv =
      extractAllExactRuleBlocks(
        css,
        '.nc-elite-trial-card > .nc-elite-trial-options > .nc-elite-trial-option:hover > .nc-elite-trial-downside > .nc-elite-trial-leave-note',
      ).at(-1) ?? '';
    expect(eliteHoverDiv).toMatch(/border-top-color:\s*rgba\(\s*170,\s*192,\s*232,\s*0\.98\s*\)/);
    const eliteHoverBg = over([14, 20, 34], 0.68, hoverCardBg);
    const eliteSubpixelHover = over([170, 192, 232], 0.58 * 0.98, eliteHoverBg);
    expect(minContrastAll13Models(eliteSubpixelHover, eliteHoverBg)).toBeGreaterThanOrEqual(3.0);
  });
});

// =============================================================================
// 2. @mon-core [R141-Play-1][P2] + [R143 P2-1]: [B] Pact Popover Clamp/Floor/Ceiling Notes
// =============================================================================

describe('[R69-B8T #2] @mon-core [R141-Play-1][P2] + [R143 P2-1]: [B] pact popover -50%（触底）/+50%（封顶） & exact half-pct 5%/95% notes', () => {
  it('labels 契修 -50%（触底） & 保底 5%, 契修 +50%（封顶） & 上限 95% (including odd hostility 95.5%->95%), and omits tags when unclamped', () => {
    activeEnv = installFakeEnv();
    const hud = mountHud(activeEnv.host as unknown as HTMLElement);
    try {
      const base = createPreviewViewModelSource('battle').getSnapshot();
      const baseBinding = base.battle!.binding!;
      const baseBreakdown = baseBinding.breakdown!;

      // Case 1: Floor-clamped 5% (22 - 19 - 50 = -47 < 5) + -50% relic lower clamp -> 触底
      hud.update({
        ...base,
        battle: {
          ...base.battle!,
          binding: {
            ...baseBinding,
            chancePct: 5,
            breakdown: {
              ...baseBreakdown,
              basePct: 22,
              weaknessBonusPct: 0,
              sameClanCount: 0,
              sameClanBonusPct: 0,
              hostilityPenaltyPct: 19,
              targetHostility: 20,
              floorHostility: 18,
              relicAffixBonusPct: -50,
            },
          },
        },
      });
      activeEnv.dispatchWindowKeyDown({ key: 'b', code: 'KeyB' });
      const pactPop = activeEnv.host.findByClass('nc-pact-popover')!;
      expect(pactPop.textContent).toContain('契修 -50%（触底）');
      expect(pactPop.textContent).toContain('保底 5%');
      expect(pactPop.textContent).not.toContain('上限 95%');

      // Case 2: [R143 P2-1] Odd hostility ceiling clamp: base=15 + weak=30 + clan=5 + bonus=50 - 9*0.5 = 95.5% > 95% (display hostilityPenaltyPct=5 would have rawSum=95!)
      hud.update({
        ...base,
        battle: {
          ...base.battle!,
          binding: {
            ...baseBinding,
            chancePct: 95,
            breakdown: {
              ...baseBreakdown,
              basePct: 15,
              weaknessBonusPct: 30,
              sameClanCount: 1,
              sameClanBonusPct: 5,
              hostilityPenaltyPct: 5,
              targetHostility: 5,
              floorHostility: 4,
              relicAffixBonusPct: 50,
            },
          },
        },
      });
      expect(pactPop.textContent).toContain('契修 +50%（封顶）');
      expect(pactPop.textContent).toContain('上限 95%');
      expect(pactPop.textContent).not.toContain('保底 5%');

      // Case 3: Unclamped (chance=5, raw=25-10-10=5%, exact hostility 20 -> 5.0%; bonus=-10) -> NO spurious 触底 / 封顶 / 保底
      hud.update({
        ...base,
        battle: {
          ...base.battle!,
          binding: {
            ...baseBinding,
            chancePct: 5,
            breakdown: {
              ...baseBreakdown,
              basePct: 25,
              weaknessBonusPct: 0,
              sameClanCount: 0,
              sameClanBonusPct: 0,
              hostilityPenaltyPct: 10,
              targetHostility: 12,
              floorHostility: 8,
              relicAffixBonusPct: -10,
            },
          },
        },
      });
      expect(pactPop.textContent).toContain('契修 -10%');
      expect(pactPop.textContent).not.toContain('触底');
      expect(pactPop.textContent).not.toContain('封顶');
      expect(pactPop.textContent).not.toContain('保底 5%');
    } finally {
      hud.destroy();
    }

    // True 13-model contrast check for .nc-pact-pop-chip--cap text & border
    const popBg: readonly [number, number, number] = [14, 20, 34];
    const capBg = over([54, 36, 16], 0.92, popBg);
    expect(minContrastAll13Models([242, 197, 124], capBg)).toBeGreaterThanOrEqual(4.5);
    expect(minContrastAll13Models([226, 164, 79], popBg)).toBeGreaterThanOrEqual(3.0);
  });
});

// =============================================================================
// 3. @mon-core [R141-Play-2][P2] + R134 Top #5 + [R143 P1-3/P2-4]: Inline Statuses & Target Intent Single-Read
// =============================================================================

describe('[R69-B8T #3] @mon-core [R141-Play-2][P2] + R134 Top #5 + [R143 P1-3/P2-4]: inline target statuses flex share & single-read intent getters', () => {
  it('sets baseline alignment, non-shrinking heading & flex:1 1 0 status list so multi-status wraps beside heading, plus +2px 720p boss clearance', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const inlineStatus =
      extractAllExactRuleBlocks(css, '.nc-target-popover > .nc-target-pop-statuses').at(-1) ?? '';
    expect(inlineStatus).toMatch(/flex-direction:\s*row/);
    expect(inlineStatus).toMatch(/flex-wrap:\s*wrap/);
    expect(inlineStatus).toMatch(/align-items:\s*baseline/);

    const statusHeading =
      extractAllExactRuleBlocks(
        css,
        '.nc-target-popover > .nc-target-pop-statuses > .nc-target-pop-section-label',
      ).at(-1) ?? '';
    expect(statusHeading).toMatch(/flex-shrink:\s*0/);

    const statusList =
      extractAllExactRuleBlocks(
        css,
        '.nc-target-popover > .nc-target-pop-statuses > .nc-target-pop-status-list',
      ).at(-1) ?? '';
    expect(statusList).toMatch(/flex:\s*1\s+1\s+0/);
    expect(statusList).toMatch(/min-width:\s*0\b/);

    const mq780 = extractMediaBlocks(css, /@media\s*\(\s*max-height:\s*780px\s*\)/)
      .map((b) => b.body)
      .join('\n');
    const bossStatus720 =
      extractAllExactRuleBlocks(
        mq780,
        '.nc-target-popover > .nc-target-pop-boss:not([hidden]) + .nc-target-pop-statuses',
      ).at(-1) ?? '';
    expect(bossStatus720).toMatch(/margin-top:\s*2px/);
  });

  it('snapshots intent.actsFirst/remainingTurns/label/shortLabel & boss.phaseThresholdsBp once per pass ([R143 P2-4])', () => {
    activeEnv = installFakeEnv();
    const hud = mountHud(activeEnv.host as unknown as HTMLElement);
    try {
      const base = createPreviewViewModelSource('battle').getSnapshot();
      const baseFoe = base.battle!.foes[0]!;
      const bossFoe = { ...baseFoe, instanceId: 'boss_r143_p24', name: '赤炉兽', isBoss: true };
      const r = { actsFirst: 0, rem: 0, label: 0, shortLabel: 0, thresholds: 0 };
      const hostileIntent = {
        actorUid: bossFoe.instanceId,
        targetRow: 'all' as const,
        estimatedDamage: 24,
        kind: 'sweep' as const,
        skillName: '焦瘴覆阵',
        get actsFirst(): boolean {
          r.actsFirst += 1;
          if (r.actsFirst > 2) throw new Error('TOCTOU re-read of intent.actsFirst');
          return true;
        },
        get remainingTurns(): number {
          r.rem += 1;
          if (r.rem > 2) throw new Error('TOCTOU re-read of intent.remainingTurns');
          return 2;
        },
        get label(): string {
          r.label += 1;
          if (r.label > 2) throw new Error('TOCTOU re-read of intent.label');
          return '先手 · 蓄力中 · 焦瘴覆阵（剩余 2 回合）';
        },
        get shortLabel(): string {
          r.shortLabel += 1;
          if (r.shortLabel > 2) throw new Error('TOCTOU re-read of intent.shortLabel');
          return '▲ 蓄力';
        },
      };
      hud.update({
        ...base,
        battle: {
          ...base.battle!,
          foes: [bossFoe],
          enemyIntents: [hostileIntent],
          bossStage: {
            archetypeId: 'f3_abyss',
            bossName: '赤炉兽',
            bossTitle: '镇渊古兽',
            clan: 'corrode',
            element: 'fire',
            hp: 160,
            maxHp: 220,
            shield: 0,
            phase: 1,
            maxPhases: 2,
            phaseTitle: '赤瘴布阵',
            get phaseThresholdsBp(): readonly number[] {
              r.thresholds += 1;
              if (r.thresholds > 2) throw new Error('TOCTOU re-read of boss.phaseThresholdsBp');
              return [5000];
            },
            weakness: 0,
            enrageStacks: 0,
            effectiveHostility: 2,
            statuses: [],
            isSelectedTarget: true,
            hasLivingAdds: false,
            charge: {
              ultimateId: 'f3_abyss_ult',
              ultimateName: '焦瘴覆阵',
              element: 'fire',
              remainingTurns: 2,
              targetSummary: '全体',
              interruptLabel: '再施弱即破',
              pierceShield: true,
            },
            intentSummary: '蓄力中',
          },
        },
      });
      expect(() => activeEnv!.dispatchWindowKeyDown({ key: 't', code: 'KeyT' })).not.toThrow();
      expect(r.actsFirst).toBeLessThanOrEqual(2);
      expect(r.rem).toBeLessThanOrEqual(2);
      expect(r.label).toBeLessThanOrEqual(2);
      expect(r.shortLabel).toBeLessThanOrEqual(2);
      expect(r.thresholds).toBeLessThanOrEqual(2);
    } finally {
      hud.destroy();
    }
  });
});

// =============================================================================
// 4. R134 Ugliest #1 ([R143 P2-2] drawPill 1.5px, #8CA4D4 + overflow +N, non-charging intentPill, 0.75 bilinear) & Ugliest #3
// =============================================================================

describe('[R69-B8T #4] R134 Ugliest #1 (drawPill 1.5px #8CA4D4 on counter/target + 2.5px borderStrong on +N/intentPill, 13-model bilinear) & Ugliest #3', () => {
  it('strokes Boss HUD pills at >=1.5px (#8CA4D4 on counter/target) and >=2.5px (PALETTE.borderStrong on +N overflow & non-charging intentPill) clearing true 13-model bilinear contrast', () => {
    const makeCtx = () => {
      const strokes: Array<{ strokeStyle: string; lineWidth: number; pts: Array<{ x: number; y: number }> }> = [];
      let curPts: Array<{ x: number; y: number }> = [];
      const ctxObj = {
        font: '12px sans-serif',
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        lineJoin: 'miter',
        lineCap: 'butt',
        miterLimit: 10,
        textAlign: 'left',
        textBaseline: 'alphabetic',
        globalAlpha: 1,
        save() {},
        restore() {},
        beginPath() { curPts = []; },
        moveTo(x: number, y: number) { curPts.push({ x, y }); },
        lineTo(x: number, y: number) { curPts.push({ x, y }); },
        closePath() {},
        rect() {},
        clip() {},
        arc() {},
        translate() {},
        scale() {},
        rotate() {},
        setLineDash() {},
        fill() {},
        stroke() { strokes.push({ strokeStyle: this.strokeStyle, lineWidth: this.lineWidth, pts: [...curPts] }); },
        fillRect() {},
        strokeRect() {},
        fillText() {},
        strokeText() {},
        measureText(t: string) { return { width: t.length * 8 }; },
      };
      return { ctxObj, strokes };
    };

    const chargingBoss: BossStageHudView = {
      archetypeId: 'f3_abyss',
      bossName: '焦瘴古兽',
      bossTitle: '镇渊瘴兽',
      clan: 'corrode',
      element: 'fire',
      hp: 120,
      maxHp: 220,
      shield: 0,
      phase: 2,
      maxPhases: 2,
      phaseTitle: '焦瘴合围',
      phaseThresholdsBp: [5000],
      weakness: 0,
      enrageStacks: 0,
      effectiveHostility: 2,
      statuses: [
        { id: 'corrode', label: '蚀', stacks: 2 },
        { id: 'burn', label: '灼', stacks: 2 },
        { id: 'seal', label: '印', stacks: 2 },
        { id: 'weakness', label: '弱', stacks: 2 },
      ],
      isSelectedTarget: true,
      hasLivingAdds: false,
      charge: {
        ultimateId: 'f3_abyss_ult',
        ultimateName: '焦瘴覆阵',
        element: 'fire',
        remainingTurns: 2,
        targetSummary: '全阵',
        interruptLabel: '再施弱即破',
        pierceShield: true,
      },
      intentSummary: '蓄力中',
    };
    const runCharging = makeCtx();
    drawBossHudBar(runCharging.ctxObj as unknown as CanvasRenderingContext2D, chargingBoss, 1.0, false, 1280);
    // [惧水] counter uses #8CA4D4 (>= 1.5px); [全阵] charge-strip target pill upgraded in R69-B8W to #BACFF2 (>= 2.0px) for >=4.96:1 13-model 1.5x bilinear contrast
    const counterPills = runCharging.strokes.filter(
      (s) => s.strokeStyle.toUpperCase() === '#8CA4D4' && s.pts.length === 8,
    );
    expect(counterPills.length).toBeGreaterThanOrEqual(1);
    for (const s of counterPills) {
      expect(s.lineWidth).toBeGreaterThanOrEqual(1.5);
    }
    const targetPills = runCharging.strokes.filter(
      (s) => s.strokeStyle.toUpperCase() === '#BACFF2' && s.pts.length === 8,
    );
    expect(targetPills.length).toBeGreaterThanOrEqual(1);
    for (const s of targetPills) {
      expect(s.lineWidth).toBeGreaterThanOrEqual(2.0);
    }

    // Overflow +1 status pill preserves PALETTE.borderStrong (r69-b7a contract) at >= 2.5px (0.9167 bilinear -> >=3.0:1 across all 13 models!)
    const overflowPill = runCharging.strokes.find(
      (s) =>
        s.strokeStyle === PALETTE.borderStrong &&
        s.pts.length === 8 &&
        Math.max(...s.pts.map((p) => p.y)) - Math.min(...s.pts.map((p) => p.y)) <= 20,
    );
    expect(overflowPill).toBeDefined();
    expect(overflowPill!.lineWidth).toBeGreaterThanOrEqual(2.5);

    // Non-charging Boss MUST actually render & assert PALETTE.borderStrong intent pill at lineWidth >= 2.5 (zero dead branch!)
    const nonChargingBoss: BossStageHudView = {
      ...chargingBoss,
      statuses: [],
      charge: null,
      intentSummary: '单攻前排 · 18 伤',
    };
    const runNormal = makeCtx();
    drawBossHudBar(runNormal.ctxObj as unknown as CanvasRenderingContext2D, nonChargingBoss, 1.0, false, 1280);
    const intentPill = runNormal.strokes.find(
      (s) =>
        s.strokeStyle === PALETTE.borderStrong &&
        s.pts.length === 8 &&
        Math.max(...s.pts.map((p) => p.y)) - Math.min(...s.pts.map((p) => p.y)) <= 20,
    );
    expect(intentPill).toBeDefined();
    expect(intentPill!.lineWidth).toBeGreaterThanOrEqual(2.5);

    // True 13-model WCAG SC 1.4.11 checks:
    // (a) #8CA4D4 at 1.5px (worst-case 0.75 bilinear) over charge strip [38,39,59] >= 3.5:1
    const chargeBg: readonly [number, number, number] = [38, 39, 59];
    const bilinearPeak = over([140, 164, 212], 0.75, chargeBg);
    expect(minContrastAll13Models(bilinearPeak, chargeBg)).toBeGreaterThanOrEqual(3.5);
    // (b) PALETTE.borderStrong (#657BA8) at 2.5px (worst-case 2/3*1.0 + 1/3*0.75 = 11/12 = 0.9167 bilinear) over PANEL_BG & CHIP_BG >= 3.0:1
    const borderStrongRgb: readonly [number, number, number] = [101, 123, 168];
    const hudPanelBg: readonly [number, number, number] = [25, 34, 56];
    const chipBg: readonly [number, number, number] = [19, 27, 46];
    expect(minContrastAll13Models(over(borderStrongRgb, 11 / 12, hudPanelBg), hudPanelBg)).toBeGreaterThanOrEqual(3.0);
    expect(minContrastAll13Models(over(borderStrongRgb, 11 / 12, chipBg), chipBg)).toBeGreaterThanOrEqual(3.0);
  });

  it('aligns 12-sanctuary-modal (--meditate) and 14-vault-modal (--skim) [2] shortcut key badges to jade/teal with true 13-model AA contrast', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const sancKey =
      extractAllExactRuleBlocks(css, '.nc-sanctuary-card--meditate .nc-sanctuary-key').at(-1) ?? '';
    const vaultKey =
      extractAllExactRuleBlocks(css, '.nc-vault-option--skim .nc-vault-option-key').at(-1) ?? '';
    expect(sancKey).toMatch(/border-color:\s*var\(--nc-ally-teal\)/);
    expect(sancKey).toMatch(/color:\s*var\(--nc-jade-bright\)/);
    expect(vaultKey).toMatch(/border-color:\s*var\(--nc-ally-teal\)/);
    expect(vaultKey).toMatch(/color:\s*var\(--nc-jade-bright\)/);
    // True 13-model check: #7AD4C8 text on #0E1422, #68C3B7 border on resting #192238 & hover #222E4A
    expect(minContrastAll13Models([122, 212, 200], [14, 20, 34])).toBeGreaterThanOrEqual(4.5);
    expect(minContrastAll13Models([104, 195, 183], [25, 34, 56])).toBeGreaterThanOrEqual(3.0);
    expect(minContrastAll13Models([104, 195, 183], [34, 46, 74])).toBeGreaterThanOrEqual(3.0);
  });
});

// =============================================================================
// 5. Strict Source & CSS Redlines
// =============================================================================

describe('[R69-B8T #5] Strict source & CSS redlines', () => {
  it('enforces balanced CSS braces, 780px < 660px cascade, and zero forbidden patterns', () => {
    for (const rel of ['src/ui/pactReplaceModal.ts', 'src/ui/hud.ts', 'src/render/bossStage.ts']) {
      const src = readRepoFile(rel);
      expect(src).not.toMatch(/@ts-ignore|@ts-expect-error|eslint-disable/);
      expect(src).not.toMatch(/\.innerHTML\s*=/);
      expect(src).not.toMatch(/\bMath\.random\s*\(/);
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
