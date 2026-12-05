import fs from 'node:fs';
import path from 'node:path';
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
      public readonly events = {
        off: () => {},
        once: () => {},
      };
      public readonly game: { canvas: { getBoundingClientRect: () => DOMRect } | null } = {
        canvas: null,
      };
      public readonly scale = { on: () => {}, off: () => {} };
      public readonly time = { addEvent: () => ({ remove: () => {} }) };
      constructor(_cfg?: unknown) {}
    },
    Scenes: {
      Events: {
        SHUTDOWN: 'shutdown',
        DESTROY: 'destroy',
      },
    },
  },
}));

import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { BATTLE_STAGE_SLOTS } from '../src/render/coords';
import { ELEMENT_COLORS, hexToRgb } from '../src/render/palette';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { createRun } from '../src/sim/index';
import { mountEliteTrialModal } from '../src/ui/eliteTrialModal';
import { mountHud } from '../src/ui/hud';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { EnemyIntentView, RelicToastView, UiViewModel, UnitView } from '../src/ui/viewModel';

const WORKTREE_ROOT = path.resolve(__dirname, '..');

function readWorkspaceFile(relPath: string): string {
  return fs.readFileSync(path.resolve(WORKTREE_ROOT, relPath), 'utf8');
}

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function extractAllStandaloneRuleBlocks(css: string, selector: string): string[] {
  const escaped = escapeRegExp(selector);
  const re = new RegExp(`(?:^|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`, 'g');
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(css)) !== null) {
    out.push(m[1] ?? '');
  }
  return out;
}

function extractMediaBlock(css: string, headerPattern: RegExp): string {
  const match = headerPattern.exec(css);
  if (!match || match.index === undefined) return '';
  const openBrace = css.indexOf('{', match.index);
  if (openBrace < 0) return '';
  let depth = 0;
  for (let i = openBrace; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(openBrace + 1, i);
    }
  }
  return '';
}

function extractLastMediaBlock(css: string, headerPattern: RegExp): string {
  const flags = headerPattern.flags.includes('g') ? headerPattern.flags : `${headerPattern.flags}g`;
  const globalRe = new RegExp(headerPattern.source, flags);
  let lastIndex = -1;
  let m: RegExpExecArray | null;
  while ((m = globalRe.exec(css)) !== null) {
    lastIndex = m.index;
  }
  if (lastIndex < 0) return '';
  const openBrace = css.indexOf('{', lastIndex);
  if (openBrace < 0) return '';
  let depth = 0;
  for (let i = openBrace; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(openBrace + 1, i);
    }
  }
  return '';
}

type Rgb = readonly [number, number, number];

function resolveCssHexVar(css: string, varName: string): Rgb {
  const re = new RegExp(`${escapeRegExp(varName)}\\s*:\\s*(#[0-9a-fA-F]{6})`);
  const match = re.exec(css);
  expect(match, `Missing CSS var ${varName}`).not.toBeNull();
  const { r, g, b } = hexToRgb(match![1]!);
  return [r, g, b];
}

function blendRgbaOver(fg: Rgb, alpha: number, bg: Rgb): Rgb {
  return [
    fg[0] * alpha + bg[0] * (1 - alpha),
    fg[1] * alpha + bg[1] * (1 - alpha),
    fg[2] * alpha + bg[2] * (1 - alpha),
  ];
}

function linearizeChannel(c: number): number {
  const s = Math.max(0, Math.min(255, c)) / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(rgb: Rgb): number {
  return (
    0.2126 * linearizeChannel(rgb[0]) +
    0.7152 * linearizeChannel(rgb[1]) +
    0.0722 * linearizeChannel(rgb[2])
  );
}

function contrastRatio(a: Rgb, b: Rgb): number {
  const l1 = relativeLuminance(a);
  const l2 = relativeLuminance(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function simulateMachado(rgb: Rgb, mode: 'protanopia' | 'deuteranopia'): Rgb {
  const [r, g, b] = rgb;
  if (mode === 'protanopia') {
    return [
      Math.max(0, Math.min(255, 0.152286 * r + 1.052583 * g - 0.204868 * b)),
      Math.max(0, Math.min(255, 0.114503 * r + 0.786281 * g + 0.099216 * b)),
      Math.max(0, Math.min(255, -0.003882 * r - 0.048116 * g + 1.051998 * b)),
    ];
  }
  return [
    Math.max(0, Math.min(255, 0.367322 * r + 0.860646 * g - 0.227968 * b)),
    Math.max(0, Math.min(255, 0.280085 * r + 0.672501 * g + 0.047413 * b)),
    Math.max(0, Math.min(255, -0.01182 * r + 0.04294 * g + 0.968881 * b)),
  ];
}

function expectWcagAllModes(fg: Rgb, bg: Rgb, minRatio: number, label: string): void {
  expect(contrastRatio(fg, bg), `${label} normal`).toBeGreaterThanOrEqual(minRatio);
  expect(
    contrastRatio(simulateMachado(fg, 'protanopia'), simulateMachado(bg, 'protanopia')),
    `${label} protanopia`,
  ).toBeGreaterThanOrEqual(minRatio);
  expect(
    contrastRatio(simulateMachado(fg, 'deuteranopia'), simulateMachado(bg, 'deuteranopia')),
    `${label} deuteranopia`,
  ).toBeGreaterThanOrEqual(minRatio);
}

class FakeElement {
  public readonly tagName: string;
  public className = '';
  public textContent = '';
  public hidden = false;
  public disabled = false;
  public title = '';
  public type = '';
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public parentNode: FakeElement | null = null;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }

  public get classList() {
    const self = this;
    return {
      contains(cls: string) {
        return self.className.split(/\s+/).includes(cls);
      },
      add(...clsList: string[]) {
        const set = new Set(self.className.split(/\s+/).filter(Boolean));
        for (const c of clsList) set.add(c);
        self.className = [...set].join(' ');
      },
      remove(...clsList: string[]) {
        const set = new Set(self.className.split(/\s+/).filter(Boolean));
        for (const c of clsList) set.delete(c);
        self.className = [...set].join(' ');
      },
      toggle(cls: string, force?: boolean) {
        const has = this.contains(cls);
        const next = force === undefined ? !has : Boolean(force);
        if (next) this.add(cls);
        else this.remove(cls);
        return next;
      },
    };
  }

  public appendChild<T extends FakeElement>(child: T): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public removeChild<T extends FakeElement>(child: T): T {
    const idx = this.children.indexOf(child);
    if (idx >= 0) this.children.splice(idx, 1);
    child.parentNode = null;
    return child;
  }

  public remove(): void {
    this.parentNode?.removeChild(this);
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }

  public setAttribute(k: string, v: string): void {
    this.attributes.set(k, v);
  }

  public getAttribute(k: string): string | null {
    return this.attributes.get(k) ?? null;
  }

  public removeAttribute(k: string): void {
    this.attributes.delete(k);
  }

  public addEventListener(): void {}
  public removeEventListener(): void {}
  public focus(): void {}
  public blur(): void {}
  public contains(node: unknown): boolean {
    if (node === this) return true;
    return this.children.some((c) => c.contains(node));
  }
  public getContext(): CanvasRenderingContext2D | null {
    return {
      save() {},
      restore() {},
      setTransform() {},
      translate() {},
      scale() {},
      rotate() {},
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      quadraticCurveTo() {},
      bezierCurveTo() {},
      arc() {},
      ellipse() {},
      rect() {},
      clip() {},
      clearRect() {},
      fillRect() {},
      strokeRect() {},
      fill() {},
      stroke() {},
      setLineDash() {},
      fillText() {},
      strokeText() {},
      measureText: (t: string) => ({ width: t.length * 8 }),
      createLinearGradient: () => ({ addColorStop() {} }),
      createRadialGradient: () => ({ addColorStop() {} }),
      drawImage() {},
    } as unknown as CanvasRenderingContext2D;
  }
  public findByClass(cls: string): FakeElement | null {
    if (this.classList.contains(cls)) return this;
    for (const c of this.children) {
      const found = c.findByClass(cls);
      if (found) return found;
    }
    return null;
  }
  public findAllByClass(cls: string): FakeElement[] {
    const out: FakeElement[] = [];
    if (this.classList.contains(cls)) out.push(this);
    for (const c of this.children) out.push(...c.findAllByClass(cls));
    return out;
  }
}

const DOM_KEYS = [
  'window',
  'document',
  'localStorage',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
  'HTMLCanvasElement',
] as const;

let activeDom: { host: FakeElement; restore: () => void } | null = null;

function installFakeDom(): { host: FakeElement; restore: () => void } {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_KEYS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  const store = new Map<string, string>();
  const host = new FakeElement('div');
  const doc = {
    activeElement: null,
    visibilityState: 'visible',
    body: new FakeElement('body'),
    createElement: (tag: string) => new FakeElement(tag),
    getElementById: () => null,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    location: { search: '?new=1&seed=63001' },
    addEventListener: () => {},
    removeEventListener: () => {},
    matchMedia: () => ({ matches: false }),
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  };
  const storage = {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (k: string) => store.get(k) ?? null,
    key: (i: number) => [...store.keys()][i] ?? null,
    removeItem: (k: string) => store.delete(k),
    setItem: (k: string, v: string) => store.set(k, String(v)),
  };

  Object.defineProperty(globalThis, 'Node', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLCanvasElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true, writable: true });

  return {
    host,
    restore() {
      for (const key of DOM_KEYS) {
        const desc = saved.get(key);
        if (desc === undefined) Reflect.deleteProperty(globalThis, key);
        else Object.defineProperty(globalThis, key, desc);
      }
    },
  };
}

function estimateChromiumMono12Width(text: string): number {
  let w = 0;
  for (const ch of text) {
    w += ch.charCodeAt(0) > 0x7f ? 12 : 7.2;
  }
  return w;
}

afterEach(() => {
  vi.restoreAllMocks();
  activeDom?.restore();
  activeDom = null;
});

describe('[R63-AUD-1][P1] Battle-phase .nc-party-affix-popover docks cleanly beside .nc-binding-bar (0px overlap at 1280x720 & 1024x640)', () => {
  it('docks .nc-binding-bar:not([hidden]) ~ .nc-bottom-dock .nc-party-affix-popover in the open right bay at 1280x720 and 1024x640', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));

    const battleDockRules = extractAllStandaloneRuleBlocks(
      css,
      '.nc-binding-bar:not([hidden]) ~ .nc-bottom-dock .nc-party-affix-popover',
    );
    expect(
      battleDockRules.length,
      'Missing battle-phase docking rule for .nc-party-affix-popover beside .nc-binding-bar',
    ).toBeGreaterThanOrEqual(1);

    // Base / 1280x720 rule: left > 778px (.nc-binding-bar outer width = 778px) with right edge <= 1264px
    const baseBattleDock = battleDockRules[0]!;
    expect(baseBattleDock).toMatch(/left:\s*calc\(\s*778px\s*\+\s*(?:1[02]|8)px\s*\)/);
    expect(baseBattleDock).toMatch(/width:\s*min\(\s*368px\s*,\s*calc\(\s*100vw\s*-\s*8\d\dpx\s*\)\s*\)/);

    // 1024x640 compact block (@media (min-width: 961px) and (max-width: 1120px)): left > 668px, right edge <= 1012px
    const block1024 = extractMediaBlock(css, /@media\s*\(\s*min-width:\s*961px\s*\)\s*and\s*\(\s*max-width:\s*1120px\s*\)/);
    expect(block1024).toMatch(
      /\.nc-binding-bar:not\(\[hidden\]\)\s*~\s*\.nc-bottom-dock\s+\.nc-party-affix-popover\s*\{[^}]*left:\s*calc\(\s*668px\s*\+\s*8px\s*\)/,
    );
    expect(block1024).toMatch(
      /\.nc-binding-bar:not\(\[hidden\]\)\s*~\s*\.nc-bottom-dock\s+\.nc-party-affix-popover\s*\{[^}]*width:\s*min\(\s*324px\s*,\s*calc\(\s*100vw\s*-\s*700px\s*\)\s*\)/,
    );
  });
});

describe('[R63-AUD-2][P1] .nc-relic-toast docks top-right during battle (0px stage overlap) and floats above z-index:60 settlement on victory', () => {
  it('mounts .nc-relic-toast in dedicated z-index>60 .nc-relic-toast-layer, toggles battle/victory classes, and cleans up on destroy', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {});
    try {
      const toast: RelicToastView = {
        id: 'ember_tongs',
        name: '焦铁火钳',
        category: 'combat',
        totalRelics: 4,
        upside: '燃血伤害 +18%',
        downside: '全队最大气血 -10%',
      };
      const battleVm: UiViewModel = {
        ...createPreviewViewModelSource('battle').getSnapshot(),
        phase: 'battle',
        relicToast: toast,
      };
      hud.update(battleVm, { isPreview: false });

      const root = activeDom.host.findByClass('nc-hud')!;
      const toastLayer = activeDom.host.findByClass('nc-relic-toast-layer');
      const toastEl = activeDom.host.findByClass('nc-relic-toast');
      expect(toastLayer, 'Expected dedicated sibling .nc-relic-toast-layer above settlement z-index:60').not.toBeNull();
      expect(toastLayer!.parentNode).toBe(activeDom.host);
      expect(toastEl!.parentNode).toBe(toastLayer);
      expect(root.classList.contains('nc-hud--battle')).toBe(true);
      expect(toastLayer!.classList.contains('nc-relic-toast-layer--battle')).toBe(true);
      expect(toastLayer!.classList.contains('nc-relic-toast-layer--victory')).toBe(false);

      // Victory phase switches layer to victory mode above settlement backdrop
      hud.update({ ...battleVm, phase: 'victory', battle: null }, { isPreview: false });
      expect(root.classList.contains('nc-hud--battle')).toBe(false);
      expect(toastLayer!.classList.contains('nc-relic-toast-layer--battle')).toBe(false);
      expect(toastLayer!.classList.contains('nc-relic-toast-layer--victory')).toBe(true);

      // Explore phase restores top-center exploration placement
      hud.update({ ...battleVm, phase: 'explore', battle: null }, { isPreview: false });
      expect(toastLayer!.classList.contains('nc-relic-toast-layer--battle')).toBe(false);
      expect(toastLayer!.classList.contains('nc-relic-toast-layer--victory')).toBe(false);
      expect(toastEl!.hidden).toBe(false);

      // [R63-REAUD-1] Blocking explore modals suppress relicToastEl cleanly
      hud.update(
        {
          ...battleVm,
          phase: 'explore',
          battle: null,
          eliteTrialOffer: {
            id: 't1',
            floor: 2,
            kind: 'iron_bulwark',
            rewardKind: 'rare_relic',
          } as never,
        },
        { isPreview: false },
      );
      expect(toastEl!.hidden).toBe(true);
      expect(root.classList.contains('nc-hud--relic-toast-open')).toBe(false);

      hud.destroy();
      expect(activeDom.host.findByClass('nc-relic-toast-layer')).toBeNull();
    } finally {
      hud.destroy();
    }
  });

  it('keeps default .nc-relic-toast-layer below modals (z<55), elevates only --victory (z>60), hides [hidden] cleanly, and keeps 0px overlap with settlement & stage', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));

    const layerRules = extractAllStandaloneRuleBlocks(css, '.nc-relic-toast-layer');
    expect(layerRules.length).toBeGreaterThanOrEqual(1);
    const baseZ = Number(/z-index:\s*(\d+)/.exec(layerRules[0]!)?.[1] ?? '999');
    expect(baseZ, 'Default .nc-relic-toast-layer must stay below explore modals (z-index: 55-56)').toBeLessThan(55);

    const victoryLayerRules = extractAllStandaloneRuleBlocks(css, '.nc-relic-toast-layer--victory');
    expect(victoryLayerRules.length).toBeGreaterThanOrEqual(1);
    const victoryZ = Number(/z-index:\s*(\d+)/.exec(victoryLayerRules[0]!)?.[1] ?? '0');
    expect(victoryZ, 'Victory .nc-relic-toast-layer--victory must float above settlement (z-index: 60)').toBeGreaterThan(60);

    // Visual P0 guard: [hidden] inside sibling .nc-relic-toast-layer MUST enforce display: none !important
    expect(css).toMatch(/\.nc-relic-toast-layer\s+\[hidden\][^{]*\{[^}]*display:\s*none\s*!important/);

    const battleToastRules = extractAllStandaloneRuleBlocks(css, '.nc-relic-toast-layer--battle .nc-relic-toast');
    expect(battleToastRules.length).toBeGreaterThanOrEqual(1);
    expect(battleToastRules[0]!).toMatch(/right:\s*var\(--nc-safe-pad\)/);
    expect(battleToastRules[0]!).toMatch(/left:\s*auto/);
    expect(battleToastRules[0]!).toMatch(/transform:\s*none/);
    // 1280x720: width = min(328px, 1280 - 944 = 336px) = 328px -> left = 1280 - 16 - 328 = 936px > 914px
    expect(battleToastRules[0]!).toMatch(/width:\s*min\(\s*328px\s*,\s*calc\(\s*100vw\s*-\s*944px\s*\)\s*\)/);

    // Victory toast: 1280x720 right:12px width:min(244px, calc(50vw - 386px)) -> x=1024..1268 > settlement card x<=1014 (0px overlap)
    const victoryToastRules = extractAllStandaloneRuleBlocks(css, '.nc-relic-toast-layer--victory .nc-relic-toast');
    expect(victoryToastRules.length).toBeGreaterThanOrEqual(1);
    expect(victoryToastRules[0]!).toMatch(/width:\s*min\(\s*244px\s*,\s*calc\(\s*50vw\s*-\s*386px\s*\)\s*\)/);

    const compactBlock = extractMediaBlock(css, /@media\s*\(\s*max-width:\s*1240px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)/);
    expect(compactBlock).toMatch(
      /\.nc-relic-toast-layer--battle\s+\.nc-relic-toast\s*\{[^}]*width:\s*min\(\s*272px\s*,\s*calc\(\s*100vw\s*-\s*744px\s*\)\s*\)/,
    );
    // Victory toast at 1024x640: right:6px width:min(160px, calc(50vw - 350px)) -> x=858..1018 > settlement card x<=852 (0px overlap)
    expect(compactBlock).toMatch(
      /\.nc-relic-toast-layer--victory\s+\.nc-relic-toast\s*\{[^}]*width:\s*min\(\s*160px\s*,\s*calc\(\s*50vw\s*-\s*350px\s*\)\s*\)/,
    );
    // [R63-REAUD-4] Inside 160px (139px inner) victory toast at 1024x640, header & tag wrap cleanly without colliding with 知道了
    expect(compactBlock).toMatch(
      /\.nc-relic-toast-layer--victory\s+\.nc-relic-toast-head\s*\{[^}]*flex-wrap:\s*wrap/,
    );
    expect(compactBlock).toMatch(
      /\.nc-relic-toast-layer--victory\s+\.nc-relic-toast-tag\s*\{[^}]*white-space:\s*normal/,
    );
    expect(compactBlock).toMatch(
      /\.nc-relic-toast-layer--victory\s+\.nc-relic-toast-name\s*\{[^}]*overflow-wrap:\s*anywhere/,
    );
  });
});

describe('[R63-AUD-3][P1] .nc-synergy-strip zero vertical pill clipping under thin scrollbar & 1024x640 zero Row-2 relic sliver', () => {
  it('cascades .nc-relic-panel > .nc-synergy-strip >= 34px (base) / 32px (<=780px) and <=660px .nc-relic-panel--has-synergies > .nc-relic-list to 28px', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));

    const baseStripOverride = extractAllStandaloneRuleBlocks(css, '.nc-relic-panel > .nc-synergy-strip');
    expect(baseStripOverride.length).toBeGreaterThanOrEqual(1);
    const baseMaxH = Number(/max-height:\s*(\d+)px/.exec(baseStripOverride[0]!)?.[1] ?? '0');
    // base: border-top(1) + padding-top(4) + 19px pill + 10px thin scrollbar = 34px
    expect(baseMaxH - 4 - 1 - 10).toBeGreaterThanOrEqual(19);

    const block780 = extractMediaBlock(css, /@media\s*\(\s*max-height:\s*780px\s*\)/);
    const strip780Match = /\.nc-relic-panel\s*>\s*\.nc-synergy-strip\s*\{([^}]*)\}/.exec(block780);
    expect(strip780Match, 'Missing <=780px .nc-relic-panel > .nc-synergy-strip height override').not.toBeNull();
    const maxH780 = Number(/max-height:\s*(\d+)px/.exec(strip780Match![1]!)?.[1] ?? '0');
    // 720p: border-top(1) + padding-top(2) + 19px pill + 10px thin scrollbar = 32px
    expect(maxH780 - 2 - 1 - 10).toBeGreaterThanOrEqual(19);
    expect(block780).toMatch(/\.nc-relic-panel\.nc-relic-panel--has-synergies\s*\{[^}]*max-height:\s*124px/);

    const block660 = extractLastMediaBlock(css, /@media\s*\(\s*max-height:\s*660px\s*\)/);
    const list660Match = /\.nc-relic-panel--has-synergies\s*>\s*\.nc-relic-list\s*\{([^}]*)\}/.exec(block660);
    expect(list660Match, 'Missing <=660px .nc-relic-panel--has-synergies > .nc-relic-list 28px cap').not.toBeNull();
    const maxH660 = Number(/max-height:\s*(\d+)px/.exec(list660Match![1]!)?.[1] ?? '0');
    expect(maxH660).toBe(28);
    // [R63-REAUD-3] Match (0,2,0) specificity of <=780p panel cap so 98px wins cleanly at <=660p
    expect(block660).toMatch(/\.nc-relic-panel\.nc-relic-panel--has-synergies\s*\{[^}]*max-height:\s*98px/);

    // [R63-REAUD-3] 1920x1080 (>=1680x940): .nc-binding-bar widens to 860px -> party affix popover shifts left >= 868px
    const block1080 = extractMediaBlock(
      css,
      /@media\s*\(\s*min-width:\s*1680px\s*\)\s*and\s*\(\s*min-height:\s*940px\s*\)/,
    );
    expect(block1080).toMatch(
      /\.nc-binding-bar:not\(\[hidden\]\)\s*~\s*\.nc-bottom-dock\s+\.nc-party-affix-popover\s*\{[^}]*left:\s*calc\(\s*860px\s*\+\s*12px\s*\)/,
    );
  });
});

describe('[R63-REAUD-2][P1] ExploreScene wires targetAlreadyInCodex into pactReplaceModal.open()', () => {
  it('passes targetAlreadyInCodex from currentVm.codex.entries into pactReplaceModal.open()', () => {
    const src = readWorkspaceFile('src/scenes/ExploreScene.ts');
    const openIdx = src.indexOf('this.pactReplaceModal.open({');
    expect(openIdx).toBeGreaterThan(-1);
    const openSlice = src.slice(Math.max(0, openIdx - 600), openIdx + 450);
    expect(openSlice).toContain('targetAlreadyInCodex');
    expect(openSlice).toContain('this.currentVm.codex.entries');
  });
});

describe('[R63-AUD-4][P1] Elite Trial leave guidance references canonical dungeon facilities (憩息火盆 & 遗物祭坛)', () => {
  it('mentions 憩息火盆 and 遗物祭坛 and zero 灵泉 or 神龛', () => {
    activeDom = installFakeDom();
    const modal = mountEliteTrialModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });
    try {
      modal.update({
        id: 'trial_f2',
        floor: 2,
        floorHostility: 16,
        kind: 'iron_bulwark',
        rewardKind: 'rare_relic',
        trialTitle: '铁壁试炼',
        enemySummary: '双精锐敌全员额外护盾 +6',
        rewardSummary: '胜出必得稀珍遗物',
      } as never);
      const leaveNote = activeDom.host.findByClass('nc-elite-trial-leave-note')!;
      expect(leaveNote.textContent).toContain('憩息火盆');
      expect(leaveNote.textContent).toContain('遗物祭坛');
      expect(leaveNote.textContent).not.toContain('灵泉');
      expect(leaveNote.textContent).not.toContain('神龛');
    } finally {
      modal.destroy();
    }
  });
});

describe('[R63-AUD-5][P1] Shrine & Altar structured box borders meet WCAG 2.1 AA >= 3.0:1 across Normal, Protanopia, and Deuteranopia', () => {
  it('upgrades .nc-shrine-synergy-bonus, .nc-altar-member-strip, .nc-altar-leave-note, and .nc-altar-cta borders to var(--nc-border-strong)', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));
    const inkDeep = resolveCssHexVar(css, '--nc-ink-deep');
    const bgPanel = resolveCssHexVar(css, '--nc-bg-panel');
    const borderStrong = resolveCssHexVar(css, '--nc-border-strong');
    const altarDownsideBg = blendRgbaOver([48, 25, 42], 0.78, bgPanel);

    for (const sel of [
      '.nc-shrine-synergy-bonus',
      '.nc-altar-member-strip',
      '.nc-altar-leave-note',
      '.nc-altar-cta',
    ]) {
      const blocks = extractAllStandaloneRuleBlocks(css, sel);
      expect(blocks.length, `Missing ${sel}`).toBeGreaterThanOrEqual(1);
      expect(blocks[0]!, `${sel} must use --nc-border-strong`).toContain('var(--nc-border-strong)');
      expect(blocks[0]!, `${sel} must not use --nc-border-subtle`).not.toContain('var(--nc-border-subtle)');
    }

    expectWcagAllModes(borderStrong, inkDeep, 3.0, '--nc-border-strong vs --nc-ink-deep');
    expectWcagAllModes(borderStrong, bgPanel, 3.0, '--nc-border-strong vs --nc-bg-panel');
    expectWcagAllModes(borderStrong, altarDownsideBg, 3.0, '--nc-border-strong vs .nc-altar-downside');
  });
});

describe('[R63-AUD-6 (Part B)][P2] ExploreScene reuses idle redraw scratch input and guards battle backdrop key allocation', () => {
  it('uses scratchIdleRedrawArgs in update() and short-circuits bakeBattleBackdropCanvas() on unchanged dungeon/size refs', () => {
    const src = readWorkspaceFile('src/scenes/ExploreScene.ts');
    expect(src).toContain('scratchIdleRedrawArgs');
    expect(src).toMatch(/shouldIdleRedrawStage\(\s*this\.scratchIdleRedrawArgs\s*\)/);
    expect(src).toContain('battleBackdropDungeonRef');
    expect(src).toContain('battleBackdropWidth');
    expect(src).toContain('battleBackdropHeight');
  });
});

describe('[R63-AUD-7][P2] Eliminates residual modern slang (血线/爆发输出/速攻收割) & Western ★ star glyph across mon-ui', () => {
  it('removes 血线, 爆发输出, 速攻收割 from liveAdapter, sceneHelpers, codexModal and ★ from hud.ts', () => {
    const adapterSrc = readWorkspaceFile('src/ui/liveAdapter.ts');
    const helpersSrc = readWorkspaceFile('src/scenes/sceneHelpers.ts');
    const codexSrc = readWorkspaceFile('src/ui/codexModal.ts');
    const hudSrc = readWorkspaceFile('src/ui/hud.ts');

    expect(adapterSrc).not.toContain('血线');
    expect(helpersSrc).not.toContain('血线');
    expect(codexSrc).not.toContain('爆发输出');
    expect(codexSrc).not.toContain('速攻收割');
    expect(hudSrc).not.toContain('★');

    // Runtime check on pact_condition_invalidated whisper
    const base = createRun(63007, { starterParty: [{ speciesId: 'corrode_moss' }], content: CONTENT_PACK });
    const vm = projectRunStateToViewModel(
      {
        ...base,
        lastEvents: [{ type: 'action_ignored', reason: 'pact_condition_invalidated' } as never],
      },
      { content: CONTENT_PACK },
    );
    if (vm.latestEventLine) {
      expect(vm.latestEventLine).not.toContain('血线');
      expect(findForbiddenTerm(vm.latestEventLine)).toBeNull();
    }
  });
});

describe('Back-foe Row-2 WuXing element emblem alignment preserves R61 后·越满 (<= 1.08x) AND R62 zero-overlap clearances', () => {
  it('draws 12px WuXing emblem in Row-2 left slot beside intent while keeping exact ◎ 锈蚀兽 后·越满 88/88+12 in Row-1 with >= 5px right inset', () => {
    activeDom = installFakeDom();
    const scene = new ExploreScene();
    try {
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
        name: '锈蚀兽',
        element: 'metal',
        hp: 88,
        maxHp: 88,
        shield: 12,
      };
      const intent: EnemyIntentView = {
        actorUid: foe.instanceId,
        targetRow: 'front',
        estimatedDamage: 14,
        kind: 'attack',
        label: '前锋 · 预计 14 伤',
        shortLabel: '▶ 前锋 14伤',
      };

      const pathPts: Array<{ x: number; y: number }> = [];
      const texts: Array<{ op: string; text: string; x: number; y: number; maxWidth?: number }> = [];
      const arcs: Array<{ x: number; y: number; r: number }> = [];
      const fills: string[] = [];
      let tx = 0;
      let ty = 0;
      const stack: Array<{ tx: number; ty: number }> = [];
      const ctxObj = {
        font: '12px monospace',
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        textAlign: 'left',
        textBaseline: 'alphabetic',
        save() {
          stack.push({ tx, ty });
        },
        restore() {
          const prev = stack.pop();
          if (prev) {
            tx = prev.tx;
            ty = prev.ty;
          }
        },
        translate(dx: number, dy: number) {
          tx += dx;
          ty += dy;
        },
        scale() {},
        rotate() {},
        beginPath() {},
        closePath() {},
        moveTo(x: number, y: number) {
          pathPts.push({ x: x + tx, y: y + ty });
        },
        lineTo(x: number, y: number) {
          pathPts.push({ x: x + tx, y: y + ty });
        },
        quadraticCurveTo(_a: number, _b: number, x: number, y: number) {
          pathPts.push({ x: x + tx, y: y + ty });
        },
        arc(x: number, y: number, r: number) {
          arcs.push({ x: x + tx, y: y + ty, r });
        },
        fillRect() {},
        fill() {
          fills.push(String(ctxObj.fillStyle));
        },
        stroke() {
          fills.push(String(ctxObj.strokeStyle));
        },
        measureText: (t: string) => ({ width: estimateChromiumMono12Width(t) }),
        fillText(text: string, x: number, y: number, maxWidth?: number) {
          texts.push({ op: 'fillText', text, x: x + tx, y: y + ty, maxWidth });
        },
        strokeText(text: string, x: number, y: number, maxWidth?: number) {
          texts.push({ op: 'strokeText', text, x: x + tx, y: y + ty, maxWidth });
        },
      };
      const ctx = ctxObj as unknown as CanvasRenderingContext2D;

      access.drawBackFoeMiniPlate(ctx, foe, BATTLE_STAGE_SLOTS.foeBackSlots[1], intent, true, false, ['J'], 20);

      const minX = Math.min(...pathPts.map((p) => p.x));
      const maxX = Math.max(...pathPts.map((p) => p.x));
      expect(maxX - minX).toBeLessThanOrEqual(178);

      const headerOp = texts.find((t) => t.op === 'fillText' && t.text.includes('88/88+12'))!;
      expect(headerOp.text).toBe('◎ 锈蚀兽 后·越满 88/88+12');
      const headerMaxW = headerOp.maxWidth ?? 164;
      expect(Math.ceil(estimateChromiumMono12Width(headerOp.text)) / headerMaxW).toBeLessThanOrEqual(1.08);
      expect(headerOp.x - headerMaxW * 0.5).toBeGreaterThanOrEqual(minX + 4);
      expect(headerOp.x + headerMaxW * 0.5).toBeLessThanOrEqual(maxX - 5);

      const intentOp = texts.find((t) => t.op === 'fillText' && t.text.includes('前锋'))!;
      const backingArc = arcs.find((a) => a.r === 5)!;
      expect(backingArc).toBeDefined();
      expect(backingArc.x - 5.5).toBeGreaterThanOrEqual(minX + 4);
      // Emblem is centered on Row-2 (same vertical row as intent, strictly below Row-1 header)
      expect(Math.abs(backingArc.y - intentOp.y)).toBeLessThanOrEqual(1);
      const intentMaxW = intentOp.maxWidth ?? 153;
      expect(intentOp.x - intentMaxW * 0.5).toBeGreaterThanOrEqual(backingArc.x + 6.5);
      expect(intentOp.x + intentMaxW * 0.5).toBeLessThanOrEqual(maxX - 5);
      expect(fills.some((s) => s.toUpperCase() === ELEMENT_COLORS.metal.toUpperCase())).toBe(true);
    } finally {
      scene.dispose();
    }
  });
});
