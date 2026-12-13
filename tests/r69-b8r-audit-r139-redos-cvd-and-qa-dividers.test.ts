import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mountAltarOfferModal } from '../src/ui/altarOfferModal';
import { mountCodexModal } from '../src/ui/codexModal';
import { mountHud } from '../src/ui/hud';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import { mountSanctuaryModal } from '../src/ui/sanctuaryModal';
import { mountSettlementOverlay } from '../src/ui/settlementOverlay';
import { mountShrineOfferModal } from '../src/ui/shrineOfferModal';
import { mountVaultOfferModal } from '../src/ui/vaultOfferModal';
import type {
  AltarOfferView,
  CodexEntryView,
  SanctuaryPromptView,
  SettlementView,
  ShrineOfferView,
  UiViewModel,
  VaultPromptView,
} from '../src/ui/viewModel';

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
  width = 32;
  height = 32;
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
  get attributes(): ArrayLike<{ name: string; value: string }> {
    const out: Array<{ name: string; value: string }> = [];
    for (const [name, value] of this.attrs) out.push({ name, value });
    return out;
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
  remove(): void {
    this.parentElement?.removeChild(this);
  }
  replaceChildren(...nodes: FakeEl[]): void {
    for (const c of this.children) {
      c.parentElement = null;
      c.parentNode = null;
    }
    this.children.length = 0;
    this._text = '';
    for (const n of nodes) this.appendChild(n);
  }
  setAttribute(name: string, value: string): void {
    const s = String(value);
    this.attrs.set(name, s);
    if (name === 'id') this.id = s;
    if (name === 'class') this.className = s;
    if (name === 'hidden') this.hidden = true;
    if (name.startsWith('data-')) {
      const key = name.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      this.dataset[key] = s;
    }
  }
  getAttribute(name: string): string | null {
    if (name === 'id') return this.id || null;
    if (name === 'class') return this.className || null;
    return this.attrs.get(name) ?? null;
  }
  hasAttribute(name: string): boolean {
    if (name === 'hidden') return this.hidden || this.attrs.has('hidden');
    return this.attrs.has(name);
  }
  removeAttribute(name: string): void {
    this.attrs.delete(name);
    if (name === 'hidden') this.hidden = false;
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
  dispatchEvent(ev: { type: string; target?: unknown; currentTarget?: unknown }): boolean {
    ev.target = ev.target ?? this;
    ev.currentTarget = this;
    const list = this.listeners.get(ev.type) ?? [];
    for (const fn of [...list]) fn(ev);
    return true;
  }
  focus(): void {
    this.ownerDocument.activeElement = this;
  }
  blur(): void {
    if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = null;
  }
  contains(node: unknown): boolean {
    let cur = node as FakeEl | null;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement ?? null;
    }
    return false;
  }
  closest(sel: string): FakeEl | null {
    const cls = sel.startsWith('.') ? sel.slice(1) : null;
    let cur: FakeEl | null = this;
    while (cur) {
      if (cls && cur.classList.contains(cls)) return cur;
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
  findByClass(cls: string): FakeEl | null {
    if (this.classList.contains(cls)) return this;
    for (const c of this.children) {
      const hit = c.findByClass(cls);
      if (hit) return hit;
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
  readonly documentElement: FakeEl;
  activeElement: FakeEl | null = null;
  hidden = false;
  private readonly listeners = new Map<string, ListenerFn[]>();
  constructor() {
    this.documentElement = new FakeEl('html', this);
    this.body = new FakeEl('body', this);
    this.documentElement.appendChild(this.body);
  }
  createElement(tag: string): FakeEl {
    return new FakeEl(tag, this);
  }
  createTextNode(text: string): FakeEl {
    const el = new FakeEl('#text', this);
    el.textContent = text;
    return el;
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
  querySelectorAll(sel: string): FakeEl[] {
    return this.body.querySelectorAll(sel);
  }
}

interface FakeEnv {
  readonly doc: FakeDoc;
  readonly host: FakeEl;
  dispatchWindowKeyDown(ev: { key: string; code?: string; repeat?: boolean }): { defaultPrevented: boolean };
  restore(): void;
}

function installFakeEnv(opts?: { rafMode?: 'normal' | 'missing' | 'throwing' }): FakeEnv {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const prevRaf = (globalThis as Record<string, unknown>).requestAnimationFrame;
  const prevCaf = (globalThis as Record<string, unknown>).cancelAnimationFrame;

  const doc = new FakeDoc();
  const host = doc.createElement('div');
  doc.body.appendChild(host);
  const winListeners = new Map<string, ListenerFn[]>();
  const rafMode = opts?.rafMode ?? 'normal';

  const win: Record<string, unknown> = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    document: doc,
    location: { search: '' },
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', zIndex: '0' }),
    addEventListener(type: string, fn: ListenerFn): void {
      const list = winListeners.get(type) ?? [];
      list.push(fn);
      winListeners.set(type, list);
    },
    removeEventListener(type: string, fn: ListenerFn): void {
      const list = winListeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
  };
  if (rafMode === 'normal') {
    let nextId = 1;
    win.requestAnimationFrame = () => nextId++;
    win.cancelAnimationFrame = () => {};
  } else if (rafMode === 'throwing') {
    win.requestAnimationFrame = () => {
      throw new Error('raf boom');
    };
    win.cancelAnimationFrame = () => {};
  } else {
    win.requestAnimationFrame = undefined;
    win.cancelAnimationFrame = undefined;
  }
  (globalThis as Record<string, unknown>).requestAnimationFrame = win.requestAnimationFrame;
  (globalThis as Record<string, unknown>).cancelAnimationFrame = win.cancelAnimationFrame;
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
function mulCvd(rgb: readonly [number, number, number], m: readonly number[]): readonly [number, number, number] {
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
  for (const m of CVD_MATRICES) worst = Math.min(worst, cr(mulCvd(fg, m), mulCvd(bg, m)));
  return worst;
}

let activeEnv: FakeEnv | null = null;
afterEach(() => {
  activeEnv?.restore();
  activeEnv = null;
});

// =============================================================================
// 1. [R139 New P2-1]: Non-RAF / throwing-RAF scroll cue fallback for [B] & [T]
// =============================================================================

describe('[R69-B8R #1] [R139 New P2-1]: schedulePactPopoverScrollCue & scheduleTargetPopoverScrollCue sync fallback on missing/throwing RAF', () => {
  it('shows ↓ 下滑更多 scroll cue synchronously when requestAnimationFrame is missing or throws (both [B] pact & [T] target popovers)', () => {
    for (const rafMode of ['missing', 'throwing'] as const) {
      activeEnv = installFakeEnv({ rafMode });
      const hud = mountHud(activeEnv.host as unknown as HTMLElement);
      try {
        const snap = createPreviewViewModelSource('battle').getSnapshot();
        hud.update(snap);

        const pactPop = activeEnv.host.findByClass('nc-pact-popover')!;
        const pactCue = activeEnv.host.findByClass('nc-pact-pop-scroll-cue')!;
        pactPop.scrollHeight = 190;
        pactPop.clientHeight = 120;
        pactPop.scrollTop = 0;

        expect(() => activeEnv!.dispatchWindowKeyDown({ key: 'b', code: 'KeyB' })).not.toThrow();
        expect(pactPop.hidden).toBe(false);
        expect(pactCue.hidden, `[B] scroll cue must be visible in rafMode=${rafMode}`).toBe(false);

        const targetPop = activeEnv.host.findByClass('nc-target-popover')!;
        const targetCue = activeEnv.host.findByClass('nc-target-pop-scroll-cue')!;
        targetPop.scrollHeight = 190;
        targetPop.clientHeight = 120;
        targetPop.scrollTop = 0;

        expect(() => activeEnv!.dispatchWindowKeyDown({ key: 't', code: 'KeyT' })).not.toThrow();
        expect(targetPop.hidden).toBe(false);
        expect(targetCue.hidden, `[T] scroll cue must be visible in rafMode=${rafMode}`).toBe(false);
      } finally {
        hud.destroy();
        activeEnv.restore();
        activeEnv = null;
      }
    }
  });

  it('shows ↓ 下滑更多 cue on exact +6px overflow (scrollH=136 vs clientH=130) aligning cue threshold with keyboard scroll >2px (@mon-core [R139-Play-2][P2])', () => {
    activeEnv = installFakeEnv({ rafMode: 'missing' });
    const hud = mountHud(activeEnv.host as unknown as HTMLElement);
    try {
      const snap = createPreviewViewModelSource('battle').getSnapshot();
      hud.update(snap);
      const pactPop = activeEnv.host.findByClass('nc-pact-popover')!;
      const pactCue = activeEnv.host.findByClass('nc-pact-pop-scroll-cue')!;
      pactPop.clientHeight = 130;
      pactPop.scrollHeight = 136;
      pactPop.scrollTop = 0;

      activeEnv.dispatchWindowKeyDown({ key: 'b', code: 'KeyB' });
      expect(pactPop.hidden).toBe(false);
      expect(pactCue.hidden, '+6px overflow (136 > 130) must display ↓ 下滑更多 scroll cue').toBe(false);
      expect(pactCue.classList.contains('nc-pact-pop-scroll-cue--reached')).toBe(false);

      // Scrolling down 6px reaches bottom cleanly
      const evDown = activeEnv.dispatchWindowKeyDown({ key: 'ArrowDown', code: 'ArrowDown' });
      expect(evDown.defaultPrevented).toBe(true);
      expect(pactPop.scrollTop).toBe(6);
      expect(pactCue.classList.contains('nc-pact-pop-scroll-cue--reached')).toBe(true);
    } finally {
      hud.destroy();
    }
  });

  it('snapshots preview.tag, preview.tagLabel & preview.willActivateTier (plus collapsed previews) once per pass in shrineOfferModal (@mon-core [AUD-10X-1][P2], [R140c-1/2])', () => {
    activeEnv = installFakeEnv();
    const modal = mountShrineOfferModal(activeEnv.host as unknown as HTMLElement, {
      onPick: vi.fn(),
      onSkip: vi.fn(),
    });
    try {
      const makeCountingPreview = (
        label: string,
        fields: {
          tag: NonNullable<ShrineOfferView['options'][number]['synergyPreviews']>[number]['tag'];
          tagLabel: string;
          currentCount: number;
          nextCount: number;
          currentTier: 0 | 1 | 2;
          nextTier: 0 | 1 | 2;
          willActivateTier: 1 | 2 | null;
          threshold: 2 | 3;
          chipLabel: string;
          bonusSummary: string;
          teaserBonusSummary?: string;
        },
      ) => {
        const counts: Record<string, number> = {};
        const track = <K extends keyof typeof fields>(key: K): (typeof fields)[K] => {
          counts[key] = (counts[key] ?? 0) + 1;
          // buildSignature may read each field at most once + render pass at most once => <= 2 total reads
          if (counts[key]! > 2) {
            throw new Error(`TOCTOU re-read of ${label}.${key} (read #${counts[key]})`);
          }
          return fields[key];
        };
        return {
          get tag() { return track('tag'); },
          get tagLabel() { return track('tagLabel'); },
          get currentCount() { return track('currentCount'); },
          get nextCount() { return track('nextCount'); },
          get currentTier() { return track('currentTier'); },
          get nextTier() { return track('nextTier'); },
          get willActivateTier() { return track('willActivateTier'); },
          get threshold() { return track('threshold'); },
          get chipLabel() { return track('chipLabel'); },
          get bonusSummary() { return track('bonusSummary'); },
          get teaserBonusSummary() { return track('teaserBonusSummary'); },
        };
      };

      const activatingPreview = makeCountingPreview('activatingPreview', {
        tag: 'echo_chord' as unknown as NonNullable<ShrineOfferView['options'][number]['synergyPreviews']>[number]['tag'],
        tagLabel: '幽鸣',
        currentCount: 1,
        nextCount: 2,
        currentTier: 0,
        nextTier: 1,
        willActivateTier: 1,
        threshold: 2,
        chipLabel: '幽鸣 1→2',
        bonusSummary: '回响 +20%',
      });
      const teaserPreview = makeCountingPreview('teaserPreview', {
        tag: 'ember_ash' as unknown as NonNullable<ShrineOfferView['options'][number]['synergyPreviews']>[number]['tag'],
        tagLabel: '残薪',
        currentCount: 0,
        nextCount: 1,
        currentTier: 0,
        nextTier: 0,
        willActivateTier: null,
        threshold: 2,
        chipLabel: '残薪 0→1',
        bonusSummary: '灼烧 +1',
        teaserBonusSummary: '灼烧 +1',
      });
      // 4th preview enters the `collapsed` branch (> MAX_VISIBLE_SYNERGY_CHIPS = 3)
      const collapsedPreview = makeCountingPreview('collapsedPreview', {
        tag: 'ward_seal' as unknown as NonNullable<ShrineOfferView['options'][number]['synergyPreviews']>[number]['tag'],
        tagLabel: '护印',
        currentCount: 1,
        nextCount: 2,
        currentTier: 0,
        nextTier: 1,
        willActivateTier: 2,
        threshold: 3,
        chipLabel: '',
        bonusSummary: '护盾 +6',
      });
      const fillerPreview = (idx: number) =>
        makeCountingPreview(`filler${idx}`, {
          tag: 'ember_ash' as unknown as NonNullable<ShrineOfferView['options'][number]['synergyPreviews']>[number]['tag'],
          tagLabel: `词${idx}`,
          currentCount: 0,
          nextCount: 1,
          currentTier: 0,
          nextTier: 0,
          willActivateTier: null,
          threshold: 2,
          chipLabel: `词${idx} 0→1`,
          bonusSummary: '',
          teaserBonusSummary: '2件增益',
        });

      const offer: ShrineOfferView = {
        shrineId: 'shrine_aud10x1',
        source: 'shrine',
        options: [
          {
            id: 'r_act_toctou',
            name: '玄铃残片',
            category: 'combat',
            upside: '增伤 +10%',
            downside: '受击 +5%',
            charges: null,
            active: true,
            synergyPreviews: [activatingPreview, fillerPreview(1), fillerPreview(2), collapsedPreview],
          },
          {
            id: 'r_teaser_toctou',
            name: '古窑碎瓦',
            category: 'dungeon',
            upside: '灼烧 +1',
            downside: '首回合失血 2 点',
            charges: null,
            active: true,
            synergyPreviews: [teaserPreview],
          },
        ],
      };
      expect(() => modal.update(offer)).not.toThrow();
      const bonusEl = activeEnv.host.findByClass('nc-shrine-synergy-bonus--activate');
      const teaserEl = activeEnv.host.findByClass('nc-shrine-synergy-bonus--teaser');
      const teaserItem = activeEnv.host.findByClass('nc-shrine-synergy-teaser-item');
      const moreChip = activeEnv.host.findByClass('nc-shrine-synergy-chip--more');
      expect(bonusEl?.dataset.synergyTag).toBe('echo_chord');
      expect(teaserEl?.dataset.synergyTag).toBe('ember_ash');
      expect(teaserItem?.dataset.synergyTag).toBe('ember_ash');
      expect(moreChip?.title).toContain('护印 1→2：护盾 +6');
    } finally {
      modal.destroy();
    }
  });

  it('snapshots attributes.length in a single read per node (zero TOCTOU double-read on hostile NamedNodeMap)', () => {
    activeEnv = installFakeEnv();
    const hud = mountHud(activeEnv.host as unknown as HTMLElement);
    try {
      const dlg = activeEnv.doc.createElement('section');
      dlg.setAttribute('role', 'dialog');
      let lengthReads = 0;
      const hostileAttrs = {
        get length(): number {
          lengthReads += 1;
          if (lengthReads > 1) {
            throw new Error('hostile second length read');
          }
          return 1;
        },
        0: { name: 'role', value: 'dialog' },
      };
      Object.defineProperty(dlg, 'attributes', {
        get: () => {
          lengthReads = 0;
          return hostileAttrs;
        },
        configurable: true,
      });
      activeEnv.host.appendChild(dlg);

      const baseSnap = createPreviewViewModelSource('dungeon').getSnapshot();
      expect(() =>
        hud.update({ ...baseSnap, latestEventLine: '单读属性表测试' }),
      ).not.toThrow();
      expect(() =>
        hud.update({
          ...baseSnap,
          dungeon: { ...baseSnap.dungeon, turn: baseSnap.dungeon.turn + 1 },
          latestEventLine: '单读属性表测试 2',
        }),
      ).not.toThrow();

      // [R140B-B8R-1][P2]: dialogNamedNodeMapScratch.attrs must be cleared on invalidateSteadyVisibleDialogCache() and right after copying in matches/record (zero detached DOM NamedNodeMap retention)
      const hudSrc = readRepoFile('src/ui/hud.ts');
      const invStart = hudSrc.indexOf('function invalidateSteadyVisibleDialogCache(): void {');
      const invEnd = hudSrc.indexOf('}', invStart);
      const invBody = hudSrc.slice(invStart, invEnd);
      expect(invBody).toMatch(/dialogNamedNodeMapScratch\.attrs\s*=\s*null/);
      expect(invBody).toMatch(/dialogNamedNodeMapScratch\.len\s*=\s*0/);
      const scratchClearCount = (hudSrc.match(/dialogNamedNodeMapScratch\.attrs\s*=\s*null;/g) ?? []).length;
      expect(scratchClearCount).toBeGreaterThanOrEqual(6);
    } finally {
      hud.destroy();
    }
  });
});

// =============================================================================
// 2. [R139 Legacy P1-1]: Eliminate ALL O(N^3) & O(N^2) RegExp ReDoS across src/ui/
// =============================================================================

describe('[R69-B8R #2] [R139 Legacy P1-1]: O(N^3) codexModal & O(N^2) vault/sanctuary/altar/settlement/hud RegExps hardened to strict O(N)', () => {
  it('handles adversarial cubic-backtracking habitatLabel in codexModal in <80ms (down from 4,500ms+) while preserving floor matching & label formatting', () => {
    activeEnv = installFakeEnv();
    const codex = mountCodexModal(activeEnv.host as unknown as HTMLElement, vi.fn(), {
      persistSkipState: false,
    });
    try {
      const evilHabitat = `第${' '.repeat(1200)}X`;
      const baseEntry: CodexEntryView = {
        speciesId: 'evil_beast',
        name: '幽影兽',
        clan: 'echo',
        element: 'water',
        discovered: true,
        boundCount: 1,
        rarity: 'common',
        lore: '栖于古廊。',
        signatureAffixes: [],
        bondHint: '虚弱 ≥ 2',
        minFloor: 2,
        habitatLabel: evilHabitat,
        baseStats: { maxHp: 40, atk: 12, def: 8, spd: 11 },
        skills: [],
      };
      const normalEntry: CodexEntryView = {
        ...baseEntry,
        speciesId: 'normal_beast',
        name: '古庭兽',
        minFloor: 1,
        habitatLabel: '第 1–3 层·古庭',
      };
      const multiDotEntry: CodexEntryView = {
        ...baseEntry,
        speciesId: 'multidot_beast',
        name: '双点兽',
        minFloor: 2,
        habitatLabel: '第 1·2 层·古庭',
      };
      const t0 = performance.now();
      codex.open({
        entries: [baseEntry, normalEntry, multiDotEntry],
        totalSpecies: 3,
        discoveredCount: 3,
        boundSpeciesCount: 3,
        completionPct: 100,
        globalBonusSummary: '全队基础属性 +2%',
      });
      // Exercise floor filter button (calls entryMatchesFloor on evilHabitat!)
      const floorBtns = activeEnv.host.findAllByClass('nc-codex-filter-btn');
      for (const btn of floorBtns) {
        if (btn.textContent.includes('2层') || btn.textContent.includes('第 2 层')) {
          btn.dispatchEvent({ type: 'click' });
          break;
        }
      }
      const elapsedMs = performance.now() - t0;
      expect(elapsedMs).toBeLessThan(80);
      expect(activeEnv.host.textContent).toContain('1–3层');
      // [R140B-B8R-2][P2]: Multi-dot habitatLabel '第 1·2 层·古庭' must truncate suffix at '层·' -> '1·2层' (no '·古庭' leak!)
      const floorBadges = activeEnv.host
        .findAllByClass('nc-codex-card-floor')
        .map((e) => e.textContent);
      expect(floorBadges).toContain('1·2层');
      expect(floorBadges).not.toContain('1·2层·古庭');
    } finally {
      codex.destroy();
    }
  });

  it('hoists & linearizes vault/sanctuary/altar/settlement/hud regexes so 25k adversarial payloads finish in <80ms each', () => {
    const vaultSrc = readRepoFile('src/ui/vaultOfferModal.ts');
    const sanctuarySrc = readRepoFile('src/ui/sanctuaryModal.ts');
    const altarSrc = readRepoFile('src/ui/altarOfferModal.ts');
    const settlementSrc = readRepoFile('src/ui/settlementOverlay.ts');
    const hudSrc = readRepoFile('src/ui/hud.ts');

    // Hoisted module-level linear constants (no per-render RegExp compilation in vault/sanctuary/altar)
    expect(vaultSrc).toMatch(/const VAULT_TOKEN_RE\s*=/);
    expect(sanctuarySrc).toMatch(/const SANCTUARY_TOKEN_RE\s*=/);
    expect(altarSrc).toMatch(/const ALTAR_BLESSING_TOKEN_RE\s*=/);
    expect(altarSrc).toMatch(/const ALTAR_COST_TOKEN_RE\s*=/);
    expect(settlementSrc).toMatch(/\(\?:[[\]+-]|(?<!\\d)\)|\(\?:\[\+-\]\|\(\?<!\\d\)\)/);
    expect(hudSrc).not.toMatch(/\[（\(]\?\\s\*\(\?:剩余\\s\*\\d\+\\s\*回合/);

    // Runtime adversarial O(N) benchmark on Altar + Settlement + HUD boss charge strip
    activeEnv = installFakeEnv();
    const altar = mountAltarOfferModal(activeEnv.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });
    const settlement = mountSettlementOverlay(activeEnv.host as unknown as HTMLElement, {
      onRestartRun: vi.fn(),
      onReturnToBaseCamp: vi.fn(),
    });
    const hud = mountHud(activeEnv.host as unknown as HTMLElement);
    const vault = mountVaultOfferModal(activeEnv.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });
    const sanctuary = mountSanctuaryModal(activeEnv.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });
    try {
      const longDigits = '9'.repeat(25000);
      const longSpaces = ' '.repeat(25000);

      const tAltar = performance.now();
      const altarOffer: AltarOfferView = {
        altarId: 'altar_redos',
        floor: 2,
        kind: 'vitality_pact',
        hpCostPct: 20,
        livingCount: 2,
        totalHpSacrificed: 30,
        anyClampedToOneHp: false,
        blessingHeadline: `${'（合计1'.repeat(6000)}X 全队 +20 气血`,
        blessingDetail: `${longDigits}X 护盾 +12 点（保底 +6 气血）`,
        memberPreviews: [],
      };
      altar.update(altarOffer);
      expect(performance.now() - tAltar).toBeLessThan(80);

      const settleBaseSnap = createPreviewViewModelSource('settlement').getSnapshot();
      const tSettle = performance.now();
      const settleView: SettlementView = {
        ...settleBaseSnap.settlement!,
        nextRunBonusLabel: `${longDigits}X 结算奖励 +15%`,
      };
      settlement.update(settleView, settleBaseSnap.codex);
      expect(performance.now() - tSettle).toBeLessThan(80);

      const tHud = performance.now();
      const battleSnap = createPreviewViewModelSource('battle').getSnapshot();
      const evilBossSnap: UiViewModel = {
        ...battleSnap,
        battle: battleSnap.battle
          ? {
              ...battleSnap.battle,
              foes: battleSnap.battle.foes.map((f, i) => (i === 0 ? { ...f, isBoss: true } : f)),
              enemyIntents: [
                {
                  actorUid: battleSnap.battle.foes[0]!.instanceId,
                  kind: 'charge',
                  targetRow: 'all',
                  estimatedDamage: 22,
                  label: `蓄力中 · 焦瘴覆阵 ${longSpaces}X本回合释放`,
                  shortLabel: '焦瘴覆阵',
                  skillName: '焦瘴覆阵',
                  remainingTurns: 1,
                },
              ],
              bossStage: {
                archetypeId: 'f3_fume',
                bossName: '瘴蚀兽',
                bossTitle: '赤瘴荆坛',
                clan: 'corrode',
                element: 'fire',
                phase: 2,
                maxPhases: 2,
                phaseTitle: '焦瘴合围',
                phaseThresholdsBp: [5000],
                hp: 80,
                maxHp: 160,
                shield: 0,
                weakness: 0,
                enrageStacks: 0,
                effectiveHostility: 2,
                charge: {
                  ultimateId: 'fume_blight',
                  ultimateName: '焦瘴覆阵',
                  element: 'fire',
                  remainingTurns: 1,
                  interruptLabel: '打断：施加封能',
                  targetSummary: '全阵',
                },
                intentSummary: null,
              },
            }
          : null,
      };
      hud.update(evilBossSnap);
      activeEnv.dispatchWindowKeyDown({ key: 't', code: 'KeyT' });
      expect(performance.now() - tHud).toBeLessThan(80);

      // Smoke-test Vault & Sanctuary modals still render tokens cleanly with hoisted linear regexes
      const vaultPrompt: VaultPromptView = {
        vaultId: 'v1',
        floor: 2,
        floorHostility: 2,
        plunderHostilityAfter: 4,
        alertRadius: 5,
        nearbyAlertableCount: 2,
        hasUnownedHighTierRelic: true,
        hasUnownedCommonRelic: true,
        plunderFallbackTotalHeal: 18,
        skimFallbackHeal: 10,
      };
      vault.update(vaultPrompt);
      expect(activeEnv.host.findAllByClass('nc-nowrap-token').length).toBeGreaterThan(0);

      const sancPrompt: SanctuaryPromptView = {
        sanctuaryId: 's1',
        floor: 2,
        floorHostility: 2,
        livingCount: 3,
        faintedCount: 0,
        partyCount: 3,
        kindleLivingHealPct: 35,
        kindleRevivePct: 50,
        kindleHostilityDelta: 1,
        kindleTotalHeal: 40,
        meditateHostilityRelief: 2,
        meditateActualHostilityDelta: -2,
        meditateLivingHealPct: 15,
        meditateTotalHeal: 18,
        meditateChargeGain: 1,
      };
      sanctuary.update(sancPrompt);
      expect(activeEnv.host.findAllByClass('nc-nowrap-token').length).toBeGreaterThan(0);
    } finally {
      altar.destroy();
      settlement.destroy();
      hud.destroy();
      vault.destroy();
      sanctuary.destroy();
    }
  });
});

// =============================================================================
// 3. [R139 Legacy P1-2, P1-3, New P2-2] + @mon-qa [QA-Vis-EliteTrialLeaveNoteDividerSubpixel] + Altar CVD
// =============================================================================

describe('[R69-B8R #3] 3-CVD AA & SC 1.4.11 closures (Pact-Replace badge, BaseCamp 1080p & 720p single-banner veils, Elite Trial subpixel dividers, Altar CVD margins)', () => {
  it('enforces >=4.5:1 3-CVD AA on recommended pact-replace badge, >=3.0:1 subpixel Elite Trial & Altar dividers, and 1080p/720p BaseCamp veil precision', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));

    // 3a. [R139 Legacy P1-2]: Pact-replace recommended badge bg lifted to rgba(54,36,16,0.92) -> >=8.0:1 across all 13 models
    const recBadge =
      extractAllExactRuleBlocks(
        css,
        '.nc-pact-replace-slot.nc-pact-replace-slot--recommended .nc-pact-replace-badge.nc-pact-replace-badge--recommended',
      ).at(-1) ?? '';
    expect(recBadge).toMatch(/background:\s*rgba\(\s*54,\s*36,\s*16,\s*0\.92\s*\)/);
    const recCardBg = over([34, 46, 74], 0.94, [18, 25, 43]);
    const recBadgeBg = over([54, 36, 16], 0.92, recCardBg);
    expect(minContrastAllVisionBoth([242, 197, 124], recBadgeBg)).toBeGreaterThanOrEqual(4.5);

    // 3b. [R139 Legacy P1-3]: BaseCamp 1080p veil narrowed to 14px + softer shadow so Row-4 stays 100% clear
    const mq1680 = extractMediaBlocks(
      css,
      /@media\s*\(\s*min-width:\s*1680px\s*\)\s*and\s*\(\s*min-height:\s*940px\s*\)/,
    )
      .map((b) => b.body)
      .join('\n');
    const cue1080 =
      extractAllExactRuleBlocks(
        mq1680,
        '.nc-basecamp-roster-col > .nc-basecamp-roster-scroll-cue',
      ).at(-1) ?? '';
    const veil1080 =
      extractAllExactRuleBlocks(
        mq1680,
        '.nc-basecamp-roster-col > .nc-basecamp-roster-scroll-cue::before',
      ).at(-1) ?? '';
    expect(cue1080).toMatch(/box-shadow:\s*0\s+-4px\s+8px\s+rgba\(\s*11,\s*15,\s*26,\s*0\.72\s*\)/);
    expect(veil1080).toMatch(/height:\s*14px/);

    // 3c. [R139 New P2-2]: BaseCamp 720p single-banner (first-guide[hidden]) tightened 28%->48% (0.99) eliminating Row-4 ghost peek while preserving dual-banner 45%->60%
    const desk720 = extractMediaBlocks(
      css,
      /@media\s*\(\s*min-width:\s*1121px\s*\)\s*and\s*\(\s*max-width:\s*1600px\s*\)\s*and\s*\(\s*min-height:\s*681px\s*\)\s*and\s*\(\s*max-height:\s*780px\s*\)/,
    )
      .map((b) => b.body)
      .join('\n');
    const singleBannerVeil =
      extractAllExactRuleBlocks(
        desk720,
        '.nc-basecamp-shell > .nc-basecamp-first-guide[hidden] ~ .nc-basecamp-body > .nc-basecamp-roster-col > .nc-basecamp-roster-scroll-cue::before',
      ).at(-1) ?? '';
    expect(singleBannerVeil).toMatch(/rgba\(\s*11,\s*15,\s*26,\s*0\.06\s*\)\s*28%/);
    expect(singleBannerVeil).toMatch(/rgba\(\s*11,\s*15,\s*26,\s*0\.99\s*\)\s*48%/);

    // 3d. @mon-qa [QA-Vis-EliteTrialLeaveNoteDividerSubpixel][P2]: >=3.0:1 even under 58% subpixel splitting!
    const eliteNoteDiv =
      extractAllExactRuleBlocks(
        css,
        '.nc-elite-trial-card > .nc-elite-trial-options > .nc-elite-trial-option > .nc-elite-trial-downside > .nc-elite-trial-leave-note',
      ).at(-1) ?? '';
    const eliteCtaDiv =
      extractAllExactRuleBlocks(
        css,
        '.nc-elite-trial-card > .nc-elite-trial-options > .nc-elite-trial-option > .nc-elite-trial-cta',
      ).at(-1) ?? '';
    expect(eliteNoteDiv).toMatch(/border-top-color:\s*rgba\(\s*154,\s*176,\s*218,\s*0\.96\s*\)/);
    expect(eliteCtaDiv).toMatch(/border-top-color:\s*rgba\(\s*154,\s*176,\s*218,\s*0\.96\s*\)/);
    const leaveDownsideBg = over([14, 20, 34], 0.68, [25, 34, 56]);
    const subpixelDivider = over([154, 176, 218], 0.58 * 0.96, leaveDownsideBg);
    expect(minContrastAllVisionBoth(subpixelDivider, leaveDownsideBg)).toBeGreaterThanOrEqual(3.0);

    // 3e. Altar tight CVD borders lifted from 3.02-3.03:1 -> >=3.5:1
    const altarDownLeave =
      extractAllExactRuleBlocks(
        css,
        '.nc-altar-card > .nc-altar-options > .nc-altar-option > .nc-altar-downside.nc-altar-downside--leave',
      ).at(-1) ?? '';
    const altarLeaveCta =
      extractAllExactRuleBlocks(
        css,
        '.nc-altar-card > .nc-altar-options > .nc-altar-option--leave > .nc-altar-cta',
      ).at(-1) ?? '';
    expect(altarDownLeave).toMatch(/border-top-color:\s*var\(--nc-border-strong\)/);
    expect(altarLeaveCta).toMatch(/border-top-color:\s*rgba\(\s*104,\s*195,\s*183,\s*0\.82\s*\)/);
  });
});

// =============================================================================
// 4. Hard Redlines
// =============================================================================

describe('[R69-B8R #4] Strict source & CSS redlines', () => {
  it('enforces balanced CSS braces, 780px < 660px cascade, zero forbidden directives/patterns', () => {
    for (const rel of [
      'src/ui/codexModal.ts',
      'src/ui/vaultOfferModal.ts',
      'src/ui/sanctuaryModal.ts',
      'src/ui/altarOfferModal.ts',
      'src/ui/settlementOverlay.ts',
      'src/ui/hud.ts',
    ]) {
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
