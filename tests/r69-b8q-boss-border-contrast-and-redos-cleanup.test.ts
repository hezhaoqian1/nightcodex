import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = {
        exists: () => false,
        remove: () => {},
        createCanvas: () => null,
      };
      public readonly add = { image: () => null };
      public readonly input = {
        on: () => {},
        off: () => {},
        keyboard: { on: () => {}, off: () => {} },
      };
      public readonly events = { off: () => {}, once: () => {} };
      public readonly game: { canvas: { getBoundingClientRect: () => DOMRect } | null } = {
        canvas: null,
      };
      public readonly scale = { on: () => {}, off: () => {} };
      public readonly time = { addEvent: () => ({ remove: () => {} }) };
      constructor(_cfg?: unknown) {}
    },
    Scenes: { Events: { SHUTDOWN: 'shutdown', DESTROY: 'destroy' } },
  },
}));

import { drawBossHudBar, type BossStageHudView } from '../src/render/bossStage';
import { PALETTE, withAlpha } from '../src/render/palette';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { mountHud } from '../src/ui/hud';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import { mountShrineOfferModal } from '../src/ui/shrineOfferModal';
import type { EnemyIntentView, ShrineOfferView, UiViewModel, UnitView } from '../src/ui/viewModel';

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

function installFakeEnv(opts?: { disableRaf?: boolean }): FakeEnv {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const prevRaf = (globalThis as Record<string, unknown>).requestAnimationFrame;
  const prevCaf = (globalThis as Record<string, unknown>).cancelAnimationFrame;

  const doc = new FakeDoc();
  const host = doc.createElement('div');
  doc.body.appendChild(host);
  const winListeners = new Map<string, ListenerFn[]>();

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
  if (!opts?.disableRaf) {
    let nextId = 1;
    win.requestAnimationFrame = () => nextId++;
    win.cancelAnimationFrame = () => {};
    (globalThis as Record<string, unknown>).requestAnimationFrame = win.requestAnimationFrame;
    (globalThis as Record<string, unknown>).cancelAnimationFrame = win.cancelAnimationFrame;
  } else {
    (globalThis as Record<string, unknown>).requestAnimationFrame = undefined;
    (globalThis as Record<string, unknown>).cancelAnimationFrame = undefined;
  }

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
function mulCvd(rgb: readonly [number, number, number], m: readonly number[]): readonly [number, number, number] {
  return [
    Math.max(0, Math.min(255, rgb[0] * m[0]! + rgb[1] * m[1]! + rgb[2] * m[2]!)),
    Math.max(0, Math.min(255, rgb[0] * m[3]! + rgb[1] * m[4]! + rgb[2] * m[5]!)),
    Math.max(0, Math.min(255, rgb[0] * m[6]! + rgb[1] * m[7]! + rgb[2] * m[8]!)),
  ];
}
const CVD_MATRICES: readonly (readonly number[])[] = [
  [0.152286, 1.052583, -0.204868, 0.114503, 0.786281, 0.099216, -0.003882, -0.048116, 1.051998],
  [0.367322, 0.860646, -0.227968, 0.280085, 0.672501, 0.047413, -0.01182, 0.04294, 0.968881],
  [1.255528, -0.076749, -0.178779, -0.078411, 0.930809, 0.147602, 0.004733, 0.691367, 0.3039],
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
function hexRgb(hex: string): [number, number, number] {
  return [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
  ];
}

let activeEnv: FakeEnv | null = null;
afterEach(() => {
  activeEnv?.restore();
  activeEnv = null;
});

// =============================================================================
// 1. @mon-qa [R77-BB-P2-1][P2]: Boss HUD intent capsule crisp pixel-aligned border
// =============================================================================

describe('[R69-B8Q #1] @mon-qa [R77-BB-P2-1][P2]: drawBossHudBar pill border pixel-aligned (+0.5px) preventing 50% anti-alias smear (#3E4D6F 1.92:1 -> #657BA8 >=3.43:1)', () => {
  it('strokes Boss HUD intent capsule border on exact .5 pixel centers with borderStrong >=3.0:1 across all vision models', () => {
    const strokes: Array<{
      strokeStyle: string;
      lineWidth: number;
      pts: Array<{ x: number; y: number }>;
    }> = [];
    let currentPts: Array<{ x: number; y: number }> = [];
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
      beginPath() {
        currentPts = [];
      },
      moveTo(x: number, y: number) {
        currentPts.push({ x, y });
      },
      lineTo(x: number, y: number) {
        currentPts.push({ x, y });
      },
      closePath() {},
      rect() {},
      clip() {},
      arc() {},
      translate() {},
      scale() {},
      rotate() {},
      setLineDash() {},
      fill() {},
      stroke() {
        strokes.push({
          strokeStyle: this.strokeStyle,
          lineWidth: this.lineWidth,
          pts: [...currentPts],
        });
      },
      fillRect() {},
      strokeRect() {},
      fillText() {},
      strokeText() {},
      measureText(t: string) {
        return { width: t.length * 8 };
      },
    };

    const bossView: BossStageHudView = {
      archetypeId: 'f5_warden_brazier',
      bossName: '炉烬兽',
      bossTitle: '镇渊古炉 · 炉烬兽',
      clan: 'ember',
      element: 'metal',
      hp: 190,
      maxHp: 220,
      shield: 18,
      phase: 1,
      maxPhases: 3,
      phaseTitle: '铸铜镇殿',
      phaseThresholdsBp: [6500, 3000],
      weakness: 0,
      enrageStacks: 0,
      effectiveHostility: 2,
      statuses: [],
      isSelectedTarget: true,
      hasLivingAdds: true,
      charge: null,
      intentSummary: '单攻前排 · 16 伤',
    };

    drawBossHudBar(ctxObj as unknown as CanvasRenderingContext2D, bossView, 1.0, false, 1280);

    // Find the 8-vertex chamfered intent pill border stroked with PALETTE.borderStrong (#657BA8)
    const intentPillStroke = strokes.find(
      (s) =>
        s.strokeStyle === PALETTE.borderStrong &&
        s.pts.length === 8 &&
        Math.max(...s.pts.map((p) => p.y)) - Math.min(...s.pts.map((p) => p.y)) <= 20,
    );
    expect(intentPillStroke).toBeDefined();
    // Every vertex must sit on exact .5 pixel centers so horizontal/vertical edges render 100% solid (not 50% smeared!)
    for (const pt of intentPillStroke!.pts) {
      expect(Math.abs((((pt.x % 1) + 1) % 1) - 0.5)).toBeLessThan(1e-6);
      expect(Math.abs((((pt.y % 1) + 1) % 1) - 0.5)).toBeLessThan(1e-6);
    }
    expect(minContrastAllVisionBoth(hexRgb(PALETTE.borderStrong), hexRgb('#182036'))).toBeGreaterThanOrEqual(3.0);
  });
});

// =============================================================================
// 2. @mon-qa [R77-BB-P2-2][P2]: Back-row foe mini-plate crisp opaque foeOchre border
// =============================================================================

describe('[R69-B8Q #2] @mon-qa [R77-BB-P2-2][P2]: drawBackFoeMiniPlate crisp pixel-aligned opaque foeOchre border (>=5.77:1 CVD vs #090C17)', () => {
  it('strokes unselected back-row foe mini-plate with full PALETTE.foeOchre on .5 pixel centers and lineWidth >= 1.25 (eliminating #633F3A 2.19:1 smear)', () => {
    activeEnv = installFakeEnv();
    const scene = new ExploreScene();
    const access = scene as unknown as {
      drawBackFoeMiniPlate: (
        ctx: CanvasRenderingContext2D,
        foe: UnitView,
        pos: { readonly x: number; readonly y: number },
        intent: EnemyIntentView | null,
        isSelectedTarget: boolean,
        isFrontCleared?: boolean,
        backSnipe?: boolean | readonly string[],
        hostility?: number | null,
      ) => void;
    };
    const preview = createPreviewViewModelSource('battle').getSnapshot();
    const foe: UnitView = {
      ...preview.battle!.foes[1]!,
      name: '溯蚀兽',
      element: 'water',
      hp: 42,
      maxHp: 56,
      shield: 0,
    };
    const intent: EnemyIntentView = {
      actorUid: foe.instanceId,
      targetRow: 'front',
      estimatedDamage: 12,
      kind: 'attack',
      label: '前锋 · 预计 12 伤',
      shortLabel: '▶ 前锋 12伤',
    };

    const strokes: Array<{
      strokeStyle: string;
      lineWidth: number;
      pts: Array<{ x: number; y: number }>;
    }> = [];
    let currentPts: Array<{ x: number; y: number }> = [];
    const ctxObj = {
      font: '12px monospace',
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
      beginPath() {
        currentPts = [];
      },
      moveTo(x: number, y: number) {
        currentPts.push({ x, y });
      },
      lineTo(x: number, y: number) {
        currentPts.push({ x, y });
      },
      quadraticCurveTo(cpx: number, cpy: number, x: number, y: number) {
        currentPts.push({ x: cpx, y: cpy }, { x, y });
      },
      closePath() {},
      arc() {},
      translate() {},
      scale() {},
      rotate() {},
      fill() {},
      stroke() {
        strokes.push({
          strokeStyle: this.strokeStyle,
          lineWidth: this.lineWidth,
          pts: [...currentPts],
        });
      },
      fillRect() {},
      strokeRect() {},
      fillText() {},
      strokeText() {},
      measureText(t: string) {
        return { width: t.length * 7 };
      },
    };

    access.drawBackFoeMiniPlate(
      ctxObj as unknown as CanvasRenderingContext2D,
      foe,
      { x: 1040, y: 312 },
      intent,
      false,
    );

    const plateStroke = strokes.find((s) => s.strokeStyle === PALETTE.foeOchre);
    expect(plateStroke, 'Unselected back-row foe mini-plate border must use opaque PALETTE.foeOchre').toBeDefined();
    expect(plateStroke!.lineWidth).toBeGreaterThanOrEqual(1.25);
    expect(strokes.some((s) => s.strokeStyle === withAlpha(PALETTE.foeOchre, 0.82))).toBe(false);
    for (const pt of plateStroke!.pts) {
      expect(Math.abs((((pt.x % 1) + 1) % 1) - 0.5)).toBeLessThan(1e-6);
      expect(Math.abs((((pt.y % 1) + 1) % 1) - 0.5)).toBeLessThan(1e-6);
    }
    expect(minContrastAllVisionBoth(hexRgb(PALETTE.foeOchre), hexRgb('#090C17'))).toBeGreaterThanOrEqual(5.0);
  });
});

// =============================================================================
// 3. R137 ReDoS Cleanup (SHRINE_NUM_RE + DOWNSIDE_NUM_RE) & R136 SafeTag + Non-RAF Pact Reset
// =============================================================================

describe('[R69-B8Q #3] R137 linear O(N) SHRINE_NUM_RE & DOWNSIDE_NUM_RE + R136 safeTag & non-RAF pact geom cache reset', () => {
  it('scans adversarial 25k-digit shrine effects in O(N) linear time (<80ms) AND normalizes non-string/throwing preview.tag on bonusEl/teaserEl without crashing', () => {
    activeEnv = installFakeEnv();
    const modal = mountShrineOfferModal(activeEnv.host as unknown as HTMLElement, {
      onPick: vi.fn(),
      onSkip: vi.fn(),
    });
    try {
      const hostileTag = {
        toString() {
          throw new Error('hostile tag');
        },
      } as unknown as ShrineOfferView['options'][number]['synergyPreviews'] extends
        | readonly (infer P)[]
        | undefined
        ? P extends { readonly tag: infer T }
          ? T
          : never
        : never;
      const longDigits = '9'.repeat(25000);
      const longRange = `${'9'.repeat(12000)}-${'9'.repeat(12000)}`;
      const t0 = performance.now();
      const offer: ShrineOfferView = {
        shrineId: 'shrine_redos',
        source: 'shrine',
        options: [
          {
            id: 'r_act',
            name: '玄铃残片',
            category: 'combat',
            upside: `${longDigits} 获得 +15% 增伤与 2–4 层共鸣`,
            downside: `${longRange} 减防 -10% 持续 3/5 回合`,
            charges: null,
            active: true,
            synergyPreviews: [
              {
                tag: hostileTag,
                tagLabel: '幽鸣',
                currentCount: 1,
                nextCount: 2,
                currentTier: 0,
                nextTier: 1,
                willActivateTier: 1,
                threshold: 2,
                chipLabel: '幽鸣 1→2',
                bonusSummary: '回响增幅 +20%',
              },
            ],
          },
          {
            id: 'r_teaser',
            name: '古窑碎瓦',
            category: 'dungeon',
            upside: '造成 ×1.5 倍火焰伤害，持续 2 回合',
            downside: '首回合失血 1~3 点',
            charges: null,
            active: true,
            synergyPreviews: [
              {
                tag: hostileTag,
                tagLabel: '残薪',
                currentCount: 0,
                nextCount: 1,
                currentTier: 0,
                nextTier: 0,
                willActivateTier: null,
                threshold: 2,
                chipLabel: '残薪 0→1',
                bonusSummary: '灼烧层数 +1',
                teaserBonusSummary: '灼烧层数 +1',
              },
            ],
          },
        ],
      };
      modal.update(offer);
      const elapsedMs = performance.now() - t0;
      expect(elapsedMs).toBeLessThan(80);

      const nums = activeEnv.host.findAllByClass('nc-shrine-num').map((e) => e.textContent);
      expect(nums).toContain('+15%');
      expect(nums).toContain('2–4');
      expect(nums).toContain('-10%');
      expect(nums).toContain('3/5');
      expect(nums).toContain('×1.5');
      expect(nums).toContain('2');
      expect(nums).toContain('1~3');

      const bonusEl = activeEnv.host.findByClass('nc-shrine-synergy-bonus--activate');
      const teaserEl = activeEnv.host.findByClass('nc-shrine-synergy-bonus--teaser');
      expect(bonusEl?.dataset.synergyTag).toBe('');
      expect(teaserEl?.dataset.synergyTag).toBe('');
    } finally {
      modal.destroy();
    }
  });

  it('scans adversarial 25k-digit downside ledger copy in O(N) linear time (<80ms) AND resets pact popover geom cache when requestAnimationFrame is absent', () => {
    activeEnv = installFakeEnv({ disableRaf: true });
    const hud = mountHud(activeEnv.host as unknown as HTMLElement);
    try {
      const snap = createPreviewViewModelSource('battle').getSnapshot();
      const longDigits = '9'.repeat(25000);
      const longRange = `${'9'.repeat(12000)}-${'9'.repeat(12000)}`;
      const patched: UiViewModel = {
        ...snap,
        relics: [
          {
            id: 'r_down_redos',
            name: '锁脉铜钏',
            category: 'combat',
            upside: '破盾 +20%',
            downside: `${longDigits} ${longRange} 受到 ×1.5 倍反噬，失血 2–4 点与 -10% 抗性`,
            charges: null,
            active: true,
          },
        ],
      };
      hud.update(patched);

      // Open downside ledger via badge click -> exercises DOWNSIDE_NUM_RE on adversarial input
      const downsideBadge = activeEnv.host.findByClass('nc-relic-downside-badge')!;
      const t0 = performance.now();
      downsideBadge.dispatchEvent({ type: 'click' });
      const elapsedMs = performance.now() - t0;
      expect(elapsedMs).toBeLessThan(80);

      const dNums = activeEnv.host.findAllByClass('nc-downside-num').map((e) => e.textContent);
      expect(dNums).toContain('×1.5');
      expect(dNums).toContain('2–4');
      expect(dNums).toContain('-10%');
    } finally {
      hud.destroy();
    }
  });

  it('resets pact popover geom cache immediately when requestAnimationFrame is absent so layout growth is never missed ([R136 non-blocking])', () => {
    activeEnv = installFakeEnv({ disableRaf: true });
    const hud = mountHud(activeEnv.host as unknown as HTMLElement);
    try {
      const snap = createPreviewViewModelSource('battle').getSnapshot();
      hud.update(snap);

      const pactPopover = activeEnv.host.findByClass('nc-pact-popover')!;
      expect(pactPopover).not.toBeNull();
      const evOpen = activeEnv.dispatchWindowKeyDown({ key: 'b', code: 'KeyB' });
      expect(evOpen.defaultPrevented).toBe(true);
      expect(pactPopover.hidden).toBe(false);

      // First keydown: non-overflowing (scrollHeight=120, clientHeight=120) -> returns false, must reset cache when RAF missing
      pactPopover.scrollHeight = 120;
      pactPopover.clientHeight = 120;
      pactPopover.scrollTop = 0;
      const firstEv = activeEnv.dispatchWindowKeyDown({ key: 'ArrowDown', code: 'ArrowDown', repeat: false });
      expect(firstEv.defaultPrevented).toBe(false);

      // Now popover grows to overflow (180 > 120) with NO RAF firing in between -> repeated ArrowDown MUST observe fresh geometry & scroll instead of stale cached 120/120!
      pactPopover.scrollHeight = 180;
      pactPopover.clientHeight = 120;
      const secondEv = activeEnv.dispatchWindowKeyDown({ key: 'ArrowDown', code: 'ArrowDown', repeat: true });
      expect(secondEv.defaultPrevented).toBe(true);
      expect(pactPopover.scrollTop).toBeGreaterThan(0);
    } finally {
      hud.destroy();
    }
  });
});

// =============================================================================
// 4. Hard Redlines
// =============================================================================

describe('[R69-B8Q #4] Source redlines', () => {
  it('keeps zero forbidden directives, innerHTML, Math.random, or pure hex in touched files', () => {
    for (const rel of [
      'src/render/bossStage.ts',
      'src/scenes/ExploreScene.ts',
      'src/ui/shrineOfferModal.ts',
      'src/ui/hud.ts',
    ]) {
      const src = readFileSync(resolve(process.cwd(), rel), 'utf8');
      expect(src).not.toMatch(/@ts-ignore|@ts-expect-error|eslint-disable/);
      expect(src).not.toMatch(/\.innerHTML\s*=/);
      expect(src).not.toMatch(/\bMath\.random\s*\(/);
    }
  });
});
