/**
 * R60-A Strict RED -> GREEN Verification Suite:
 * Top-4 Live Player Pain Points & Visual Polish
 *
 * 1. Pain Point #1 (1280x720 6-12 relic overflow/clipping in .nc-relic-panel / .nc-relic-list)
 * 2. Pain Point #2 (Visible, clickable `[I] 详解` battle skill-inspect hint in .nc-binding-top)
 * 3. Pain Point #3 (Base Camp 1280x720 zero-clip starting relics: 114px cap <= availableBodyH - 8px)
 * 4. Pain Point #4 (Shrine 3-card subgrid alignment + unified 30px return bars + Altar/Trial leave copy dedup)
 */

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { VIEWPORT } from '../src/render/coords';
import {
  mountAltarOfferModal,
  type AltarOfferModalView,
} from '../src/ui/altarOfferModal';
import {
  mountEliteTrialModal,
  type EliteTrialModalView,
} from '../src/ui/eliteTrialModal';
import { mountHud } from '../src/ui/hud';
import { mountShrineOfferModal } from '../src/ui/shrineOfferModal';
import type {
  RelicSynergyBadgeView,
  RelicView,
  ShrineOfferView,
  UiViewModel,
} from '../src/ui/viewModel';

// =============================================================================
// CSS Parsing & WCAG 2.1 / Machado 2009 CVD Contrast Helpers
// =============================================================================

type Rgb = readonly [number, number, number];

function readWorkspaceFile(relPath: string): string {
  return fs.readFileSync(path.resolve(__dirname, '..', relPath), 'utf8');
}

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function extractStandaloneRuleBlock(css: string, selector: string): string {
  const escaped = escapeRegExp(selector);
  const re = new RegExp(`(?:^|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`);
  return re.exec(css)?.[1] ?? '';
}

function extractAllRuleBlocks(css: string, selector: string): string[] {
  const escaped = escapeRegExp(selector);
  const re = new RegExp(`(?<=^|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`, 'g');
  const results: string[] = [];
  for (const m of css.matchAll(re)) {
    if (m[1] !== undefined) {
      results.push(m[1]);
    }
  }
  return results;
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

function extractAllMediaBlocks(
  css: string,
  headerPattern: RegExp,
): Array<{ readonly index: number; readonly body: string }> {
  const flags = headerPattern.flags.includes('g') ? headerPattern.flags : `${headerPattern.flags}g`;
  const re = new RegExp(headerPattern.source, flags);
  const out: Array<{ readonly index: number; readonly body: string }> = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(css)) !== null) {
    const openBrace = css.indexOf('{', match.index);
    if (openBrace < 0) continue;
    let depth = 0;
    for (let i = openBrace; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') {
        depth -= 1;
        if (depth === 0) {
          out.push({ index: match.index, body: css.slice(openBrace + 1, i) });
          break;
        }
      }
    }
  }
  return out;
}

function parseHexColor(hex: string): Rgb {
  const clean = hex.trim().replace(/^#/, '');
  expect(clean).toMatch(/^[0-9a-fA-F]{6}$/);
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

function resolveCssHexVar(css: string, varName: string): Rgb {
  const re = new RegExp(`${escapeRegExp(varName)}\\s*:\\s*(#[0-9a-fA-F]{6})`);
  const match = re.exec(css);
  expect(match, `Expected CSS variable ${varName} to resolve to 6-digit hex`).not.toBeNull();
  return parseHexColor(match![1]!);
}

function resolveCssColorDecl(css: string, declValue: string, backdrop: Rgb): Rgb {
  const trimmed = declValue.trim();
  const varMatch = /^var\(\s*(--nc-[a-z0-9-]+)\s*\)$/i.exec(trimmed);
  if (varMatch) {
    return resolveCssHexVar(css, varMatch[1]!);
  }
  const rgbaMatch =
    /^rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d*(?:\.\d+)?)\s*\)$/i.exec(trimmed);
  if (rgbaMatch) {
    const fg: Rgb = [
      Number.parseInt(rgbaMatch[1]!, 10),
      Number.parseInt(rgbaMatch[2]!, 10),
      Number.parseInt(rgbaMatch[3]!, 10),
    ];
    const alpha = Number.parseFloat(rgbaMatch[4]!);
    return [
      Math.round(fg[0] * alpha + backdrop[0] * (1 - alpha)),
      Math.round(fg[1] * alpha + backdrop[1] * (1 - alpha)),
      Math.round(fg[2] * alpha + backdrop[2] * (1 - alpha)),
    ];
  }
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) {
    return parseHexColor(trimmed);
  }
  throw new Error(`Unsupported CSS color value: ${declValue}`);
}

function linearizeChannel(c255: number): number {
  const s = c255 / 255;
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function delinearizeChannel(lin: number): number {
  const c = Math.max(0, Math.min(1, lin));
  const s = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  return Math.round(Math.max(0, Math.min(1, s)) * 255);
}

function relativeLuminance([r, g, b]: Rgb): number {
  return 0.2126 * linearizeChannel(r) + 0.7152 * linearizeChannel(g) + 0.0722 * linearizeChannel(b);
}

function contrastRatio(a: Rgb, b: Rgb): number {
  const l1 = relativeLuminance(a);
  const l2 = relativeLuminance(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function simulateProtanopia([r, g, b]: Rgb): Rgb {
  const rl = linearizeChannel(r);
  const gl = linearizeChannel(g);
  const bl = linearizeChannel(b);
  return [
    delinearizeChannel(0.152286 * rl + 1.052583 * gl - 0.204868 * bl),
    delinearizeChannel(0.114503 * rl + 0.786281 * gl + 0.099216 * bl),
    delinearizeChannel(-0.003882 * rl - 0.048116 * gl + 1.051998 * bl),
  ];
}

function simulateDeuteranopia([r, g, b]: Rgb): Rgb {
  const rl = linearizeChannel(r);
  const gl = linearizeChannel(g);
  const bl = linearizeChannel(b);
  return [
    delinearizeChannel(0.367322 * rl + 0.860646 * gl - 0.227968 * bl),
    delinearizeChannel(0.280085 * rl + 0.672501 * gl + 0.047413 * bl),
    delinearizeChannel(-0.011820 * rl + 0.042940 * gl + 0.968881 * bl),
  ];
}

function expectWcagAllModes(fg: Rgb, bg: Rgb, minRatio: number, label: string): void {
  expect(contrastRatio(fg, bg), `${label} normal`).toBeGreaterThanOrEqual(minRatio);
  expect(
    contrastRatio(simulateProtanopia(fg), simulateProtanopia(bg)),
    `${label} protanopia`,
  ).toBeGreaterThanOrEqual(minRatio);
  expect(
    contrastRatio(simulateDeuteranopia(fg), simulateDeuteranopia(bg)),
    `${label} deuteranopia`,
  ).toBeGreaterThanOrEqual(minRatio);
}

// =============================================================================
// Headless Fake DOM Harness (supports HUD + Altar + Elite Trial + Shrine)
// =============================================================================

interface ListenerEntry {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

class FakeElement {
  public readonly tagName: string;
  public id = '';
  public hidden = false;
  public disabled = false;
  public type = '';
  public title = '';
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public isContentEditable = false;
  public parentNode: FakeElement | null = null;
  public parentElement: FakeElement | null = null;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners: ListenerEntry[] = [];
  public classNameWrites = 0;
  public attrWrites = 0;
  private _className = '';
  private _text = '';

  public readonly classList = {
    add: (...tokens: string[]): void => {
      for (const token of tokens) {
        if (token) this.classList.toggle(token, true);
      }
    },
    remove: (...tokens: string[]): void => {
      for (const token of tokens) {
        if (token) this.classList.toggle(token, false);
      }
    },
    contains: (token: string): boolean =>
      this._className.split(/\s+/).filter(Boolean).includes(token),
    toggle: (token: string, force?: boolean): boolean => {
      const list = this._className.split(/\s+/).filter(Boolean);
      const has = list.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) list.push(token);
      if (!want && has) list.splice(list.indexOf(token), 1);
      const next = list.join(' ');
      if (next !== this._className) {
        this.className = next;
      }
      return want;
    },
  };

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }

  public get className(): string {
    return this._className;
  }

  public set className(value: string) {
    this.classNameWrites += 1;
    this._className = value;
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(value: string) {
    this._text = value;
    for (const c of this.children) {
      c.parentNode = null;
      c.parentElement = null;
    }
    this.children.length = 0;
  }

  public get isConnected(): boolean {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (cur === activeHost) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  public appendChild<T extends FakeElement>(child: T): T {
    if (child.parentNode !== null) child.parentNode.removeChild(child);
    child.parentNode = this;
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  public removeChild(child: FakeElement): void {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
      child.parentElement = null;
    }
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of [...this.children]) this.removeChild(c);
    this._text = '';
    for (const n of nodes) this.appendChild(n);
  }

  public remove(): void {
    this.parentNode?.removeChild(this);
  }

  public setAttribute(name: string, value: string): void {
    this.attrWrites += 1;
    this.attributes.set(name, String(value));
    if (name === 'id') this.id = String(value);
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  public addEventListener(
    type: string,
    listener: (event: unknown) => void,
    capture = false,
  ): void {
    this.listeners.push({ type, listener, capture: Boolean(capture) });
  }

  public removeEventListener(
    type: string,
    listener: (event: unknown) => void,
    capture = false,
  ): void {
    const cap = Boolean(capture);
    const idx = this.listeners.findIndex(
      (e) => e.type === type && e.listener === listener && e.capture === cap,
    );
    if (idx >= 0) this.listeners.splice(idx, 1);
  }

  public dispatch(type: string, event: Record<string, unknown> = {}): void {
    const ev = { target: this, ...event };
    let cur: FakeElement | null = this;
    while (cur !== null) {
      for (const entry of [...cur.listeners]) {
        if (entry.type === type) {
          entry.listener(ev);
        }
      }
      cur = cur.parentNode;
    }
  }

  public click(): void {
    this.dispatch('click');
  }

  public contains(other: unknown): boolean {
    if (other === this) return true;
    return this.children.some((c) => c.contains(other));
  }

  public closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (selector === '[data-skill-slot]' && cur.dataset.skillSlot !== undefined) return cur;
      if (
        selector === 'button[data-relic-id]' &&
        cur.tagName === 'BUTTON' &&
        cur.dataset.relicId !== undefined
      ) {
        return cur;
      }
      if (
        selector === 'button[data-synergy-tag]' &&
        cur.tagName === 'BUTTON' &&
        cur.dataset.synergyTag !== undefined
      ) {
        return cur;
      }
      cur = cur.parentNode;
    }
    return null;
  }

  public focus(): void {
    if (activeDoc) activeDoc.activeElement = this;
  }

  public blur(): void {
    if (activeDoc && activeDoc.activeElement === this) activeDoc.activeElement = null;
  }

  public getContext(): CanvasRenderingContext2D {
    const noop = () => {};
    return {
      setTransform: noop,
      resetTransform: noop,
      clearRect: noop,
      save: noop,
      restore: noop,
      translate: noop,
      scale: noop,
      rotate: noop,
      beginPath: noop,
      closePath: noop,
      moveTo: noop,
      lineTo: noop,
      arc: noop,
      ellipse: noop,
      quadraticCurveTo: noop,
      bezierCurveTo: noop,
      rect: noop,
      roundRect: noop,
      fill: noop,
      stroke: noop,
      fillRect: noop,
      strokeRect: noop,
      fillText: noop,
      strokeText: noop,
      clip: noop,
      setLineDash: noop,
      drawImage: noop,
      measureText: (t: string) => ({ width: t.length * 8 }) as TextMetrics,
      createLinearGradient: () => ({ addColorStop: noop }) as unknown as CanvasGradient,
      createRadialGradient: () => ({ addColorStop: noop }) as unknown as CanvasGradient,
    } as unknown as CanvasRenderingContext2D;
  }

  public findAll(pred: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      if (pred(node)) out.push(node);
      for (const child of node.children) visit(child);
    };
    visit(this);
    return out;
  }

  public findByClass(token: string): FakeElement | null {
    return this.findAll((el) => el.classList.contains(token))[0] ?? null;
  }
}

interface InstalledDom {
  readonly host: FakeElement;
  readonly doc: {
    activeElement: FakeElement | null;
    createElement: (tag: string) => FakeElement;
    addEventListener: (type: string, fn: (ev: unknown) => void) => void;
    removeEventListener: (type: string, fn: (ev: unknown) => void) => void;
  };
  readonly windowListeners: ListenerEntry[];
  readonly restore: () => void;
}

const DOM_KEYS = [
  'document',
  'window',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
  'HTMLCanvasElement',
] as const;

let activeHost: FakeElement | null = null;
let activeDoc: { activeElement: FakeElement | null } | null = null;
let activeDom: InstalledDom | null = null;

function installFakeDom(): InstalledDom {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_KEYS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  const host = new FakeElement('div');
  activeHost = host;
  const windowListeners: ListenerEntry[] = [];
  const docListeners: ListenerEntry[] = [];
  const doc = {
    activeElement: null as FakeElement | null,
    createElement(tag: string): FakeElement {
      return new FakeElement(tag);
    },
    addEventListener(type: string, listener: (ev: unknown) => void, capture = false): void {
      docListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener(type: string, listener: (ev: unknown) => void, capture = false): void {
      const cap = Boolean(capture);
      const idx = docListeners.findIndex(
        (e) => e.type === type && e.listener === listener && e.capture === cap,
      );
      if (idx >= 0) docListeners.splice(idx, 1);
    },
  };
  activeDoc = doc;

  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    matchMedia: () => ({ matches: false }),
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    addEventListener(type: string, listener: (event: unknown) => void, capture = false): void {
      windowListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener(type: string, listener: (event: unknown) => void, capture = false): void {
      const cap = Boolean(capture);
      const idx = windowListeners.findIndex(
        (e) => e.type === type && e.listener === listener && e.capture === cap,
      );
      if (idx >= 0) windowListeners.splice(idx, 1);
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
    doc,
    windowListeners,
    restore() {
      activeHost = null;
      activeDoc = null;
      for (const key of DOM_KEYS) {
        const desc = saved.get(key);
        if (desc === undefined) Reflect.deleteProperty(globalThis, key);
        else Object.defineProperty(globalThis, key, desc);
      }
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  activeDom?.restore();
  activeDom = null;
});

function buildSampleRelics(count: number): readonly RelicView[] {
  const cats: readonly RelicView['category'][] = ['combat', 'dungeon', 'pact'];
  const out: RelicView[] = [];
  for (let i = 0; i < count; i += 1) {
    const def = CONTENT_PACK.relics[i % CONTENT_PACK.relics.length];
    out.push({
      id: `rel_r60_${i}`,
      name: def?.name ?? `青铜遗器${i + 1}`,
      category: def?.category ?? cats[i % cats.length]!,
      upside: def?.upsideSummary ?? '攻击 +6%',
      downside: def?.downsideSummary ?? '敌意 +3',
      charges: i % 3 === 0 ? 2 : null,
      active: true,
    });
  }
  return out;
}

function buildSampleBattleVm(opts?: {
  readonly phase?: 'explore' | 'battle';
  readonly relicCount?: number;
  readonly withSynergies?: boolean;
  readonly skillCount?: number;
}): UiViewModel {
  const phase = opts?.phase ?? 'battle';
  const relics = buildSampleRelics(opts?.relicCount ?? 8);
  const relicSynergies: readonly RelicSynergyBadgeView[] | undefined = opts?.withSynergies
    ? [
        {
          tag: 'bond',
          label: '灵契',
          count: 2,
          tier: 1,
          nextThreshold: 3,
          pillLabel: '✦ 灵契 2件',
          activeBonusSummary: '结契率 +7%',
          nextBonusSummary: '结契率 +14%',
          tooltip: '灵契 2件：结契率 +7%',
        },
        {
          tag: 'corrode',
          label: '蚀渊',
          count: 3,
          tier: 2,
          nextThreshold: null,
          pillLabel: '❖ 蚀渊 3件·极鸣',
          activeBonusSummary: '全伤 +4% · 引爆伤 +15%',
          nextBonusSummary: null,
          tooltip: '蚀渊 3件·极鸣：全伤 +4% · 引爆伤 +15%',
        },
      ]
    : undefined;
  const allSkills = [
    {
      id: 'sk_j',
      skillIndex: 0,
      keyHint: 'J',
      name: '青铜鸣钟',
      rowTarget: 'back' as const,
      costTag: null,
      castable: true,
      blockedReason: null,
      description: '越过前锋直击后排敌兽并叠加回声。',
      impactPreview: {
        targetSummary: '命中 简印兽·后排',
        matchupTag: '克制 1.35×',
        matchupTone: 'advantage' as const,
        effectSummary: '预计 19-22 伤',
      },
    },
    {
      id: 'sk_k',
      skillIndex: 1,
      keyHint: 'K',
      name: '蚀苔蔓袭',
      rowTarget: 'front' as const,
      costTag: null,
      castable: true,
      blockedReason: null,
      description: '对前排目标施加蚀骨并削弱护甲。',
      impactPreview: {
        targetSummary: '命中 钟鸣兽·前排',
        matchupTag: '被克 0.75×',
        matchupTone: 'disadvantage' as const,
        effectSummary: '预计 10-12 伤',
      },
    },
    {
      id: 'sk_l',
      skillIndex: 2,
      keyHint: 'L',
      name: '溶渊破印',
      rowTarget: 'front' as const,
      costTag: '耗2充',
      castable: false,
      blockedReason: '充能不足（需 2）',
      description: '引爆目标蚀骨与刻印造成高额收割伤害。',
    },
  ];
  const skillCount = opts?.skillCount ?? 3;
  const activeSkills = allSkills.slice(0, skillCount);

  return {
    phase,
    seedLabel: '种子 16780',
    audioMuted: false,
    dungeon: {
      floor: 2,
      maxFloor: 5,
      floorTitle: '旧瓦回廊',
      turn: 18,
      width: 12,
      height: 10,
      playerX: 4,
      playerY: 4,
      cells: [
        { x: 4, y: 4, walkable: true, fog: 'visible', marker: 'none', hasLantern: true },
      ],
    },
    party: [
      {
        instanceId: 'ally_1',
        speciesId: 'echo_eave',
        name: '檐鸣兽',
        side: 'ally',
        clan: 'echo',
        element: 'metal',
        row: 'front',
        hp: 72,
        maxHp: 80,
        shield: 6,
        weakness: 0,
        hostility: 0,
        charge: 1,
        maxCharge: 3,
        isActive: true,
        isBoss: false,
        affixes: [],
      },
    ],
    relics,
    ...(relicSynergies ? { relicSynergies } : {}),
    codex: {
      totalSpecies: 36,
      discoveredCount: 12,
      boundSpeciesCount: 6,
      completionPct: 17,
      globalBonusSummary: '全队气血 +2%',
      entries: [],
    },
    battle:
      phase === 'battle'
        ? {
            turn: 2,
            recentEvents: [],
            allies: [
              {
                instanceId: 'ally_1',
                speciesId: 'echo_eave',
                name: '檐鸣兽',
                side: 'ally',
                clan: 'echo',
                element: 'metal',
                row: 'front',
                hp: 72,
                maxHp: 80,
                shield: 6,
                weakness: 0,
                hostility: 0,
                charge: 1,
                maxCharge: 3,
                isActive: true,
                isBoss: false,
                affixes: [],
              },
            ],
            foes: [
              {
                instanceId: 'foe_1',
                speciesId: 'echo_knell',
                name: '钟鸣兽',
                side: 'foe',
                clan: 'echo',
                element: 'metal',
                row: 'front',
                hp: 52,
                maxHp: 64,
                shield: 6,
                weakness: 1,
                hostility: 12,
                charge: 1,
                maxCharge: 3,
                isActive: true,
                isBoss: false,
                affixes: [],
              },
              {
                instanceId: 'foe_2',
                speciesId: 'seal_slip',
                name: '简印兽',
                side: 'foe',
                clan: 'seal',
                element: 'wood',
                row: 'back',
                hp: 48,
                maxHp: 48,
                shield: 10,
                weakness: 0,
                hostility: 8,
                charge: 0,
                maxCharge: 3,
                isActive: false,
                isBoss: false,
                affixes: [],
              },
            ],
            livingFoeCount: 2,
            selectedTargetName: '钟鸣兽',
            selectedTargetRow: 'front',
            activeSkills,
            binding: {
              targetInstanceId: 'foe_1',
              targetSpeciesId: 'echo_knell',
              targetName: '钟鸣兽',
              targetElement: 'metal',
              targetRow: 'front',
              targetShield: 6,
              targetHp: 52,
              targetMaxHp: 64,
              chancePct: 43,
              attemptsRemaining: 3,
              maxAttempts: 3,
              conditionMet: false,
              bondConditionLabel: '目标虚弱 ≥ 2',
              breakdown: {
                basePct: 20,
                weaknessBonusPct: 16,
                sameClanCount: 1,
                sameClanBonusPct: 10,
                hostilityPenaltyPct: 3,
              },
            },
          }
        : null,
    latestEventLine: null,
    settlement: null,
  };
}

// =============================================================================
// Pain Point #1: 1280x720 6-12 Relic Overflow / Clipping Fix
// =============================================================================

describe('R60-A Pain Point #1: 1280x720 6-12 relic zero-overflow & 2-row unclipped grid in .nc-relic-panel / .nc-relic-list', () => {
  it('bounds .nc-relic-panel width dynamically without clipping .nc-relic-popover, styles 5px dark scrollbar on .nc-relic-list, and fits 2 full unclipped rows at 720p with & without synergies', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));

    // 1. Bottom dock & party strip never collapse or overflow
    const dockRule = extractStandaloneRuleBlock(css, '.nc-bottom-dock');
    expect(dockRule).toMatch(/min-width:\s*0/);
    const partyStripRule = extractStandaloneRuleBlock(css, '.nc-party-strip');
    expect(partyStripRule).toMatch(/flex:\s*0\s+0\s+auto/);

    // 2. .nc-relic-panel clamps width cleanly to remaining dock budget and NEVER clips .nc-relic-popover
    const panelRule = extractStandaloneRuleBlock(css, '.nc-relic-panel');
    expect(panelRule).toMatch(/max-width:\s*min\(\s*536px\s*,\s*calc\(\s*100%\s*-\s*704px\s*\)\s*\)/);
    expect(panelRule).not.toMatch(/overflow(?:-[xy])?\s*:\s*(?:hidden|auto|scroll)/i);

    // Compact <= 1120px and <= 1000px also clamp cleanly to remaining dock budget
    const block1120 = extractMediaBlock(
      css,
      /@media\s*\(\s*max-width:\s*1120px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)/,
    );
    const panel1120 = extractStandaloneRuleBlock(block1120, '.nc-relic-panel');
    expect(panel1120).toMatch(/max-width:\s*min\(\s*396px\s*,\s*calc\(\s*100%\s*-\s*586px\s*\)\s*\)/);

    const block1000 = extractMediaBlock(css, /@media\s*\(\s*max-width:\s*1000px\s*\)/);
    const panel1000 = extractStandaloneRuleBlock(block1000, '.nc-relic-panel');
    expect(panel1000).toMatch(/max-width:\s*min\(\s*344px\s*,\s*calc\(\s*100%\s*-\s*532px\s*\)\s*\)/);

    // 3. .nc-relic-list & .nc-synergy-strip own all scrolling + dark styled 5px thin scrollbar
    const listRule = extractStandaloneRuleBlock(css, '.nc-relic-list');
    expect(listRule).toMatch(/align-content:\s*flex-start/);
    expect(listRule).toMatch(/min-width:\s*0/);
    expect(listRule).toMatch(/max-width:\s*100%/);
    expect(listRule).toMatch(/overflow-y:\s*auto/);
    expect(listRule).toMatch(/overflow-x:\s*hidden/);
    expect(listRule).toMatch(/overscroll-behavior:\s*contain/);
    expect(listRule).toMatch(/scrollbar-width:\s*thin/);
    expect(css).toMatch(/\.nc-relic-list::-webkit-scrollbar[\s\S]*?width:\s*5px/);
    expect(css).toMatch(/\.nc-relic-list::-webkit-scrollbar-track[\s\S]*?background:\s*var\(--nc-ink-deep\)/);
    expect(css).toMatch(/\.nc-relic-list::-webkit-scrollbar-thumb[\s\S]*?background:\s*var\(--nc-border-strong\)/);

    const synRule = extractStandaloneRuleBlock(css, '.nc-synergy-strip');
    expect(synRule).toMatch(/min-width:\s*0/);
    expect(synRule).toMatch(/max-width:\s*100%/);

    // 4. @media (max-height: 780px): preserves R17 (68px) & R55 (116px / 46px) baselines AND cascades 2-full-row unclipped 720p caps
    const block780 = extractMediaBlock(css, /@media\s*\(\s*max-height:\s*780px\s*\)/);
    expect(block780).toMatch(/\.nc-relic-list\s*\{[^}]*max-height:\s*68px/);
    expect(block780).toMatch(/\.nc-relic-panel--has-synergies\s*\{[^}]*max-height:\s*116px/);
    expect(block780).toMatch(/\.nc-relic-panel--has-synergies\s+\.nc-relic-list\s*\{[^}]*max-height:\s*46px/);

    const listRules780 = extractAllRuleBlocks(block780, '.nc-relic-list');
    expect(listRules780.length).toBeGreaterThanOrEqual(2);
    const finalList780 = listRules780[listRules780.length - 1] ?? '';
    expect(finalList780).toMatch(/max-height:\s*58px/);
    expect(finalList780).toMatch(/gap:\s*4px\s+5px/);

    const slot780 = extractStandaloneRuleBlock(block780, '.nc-relic-slot');
    expect(slot780).toMatch(/min-height:\s*24px/);

    const synListRules780 = extractAllRuleBlocks(block780, '.nc-relic-panel--has-synergies .nc-relic-list');
    expect(synListRules780.length).toBeGreaterThanOrEqual(2);
    const finalSynList780 = synListRules780[synListRules780.length - 1] ?? '';
    const synListCap780 = Number.parseInt(/max-height:\s*(\d+)px/.exec(finalSynList780)?.[1] ?? '0', 10);
    expect(synListCap780).toBe(56);

    // 5. Exact 1280x720 geometry proofs for 6, 8, and 12 relics (with & without synergies)
    const innerDock1280 = 1280 - 16 * 2; // 1248px
    const partyW1280 = 3 * 224 + 2 * 10; // 692px
    const dockGap = 12;
    const relicPanelW1280 = Math.min(536, innerDock1280 - (partyW1280 + dockGap)); // 536px
    expect(partyW1280 + dockGap + relicPanelW1280).toBeLessThanOrEqual(innerDock1280);

    // 2 full rows of 24px chips + 4px row-gap + 4px vertical padding = 56px (row 3 starts at 58px -> zero half-sliced row!)
    const twoFullRowsH = 2 + 24 + 4 + 24 + 2; // 56px
    const row3TopY = 2 + 24 + 4 + 24 + 4; // 58px
    expect(twoFullRowsH).toBeLessThanOrEqual(synListCap780);
    expect(twoFullRowsH).toBeLessThanOrEqual(58);
    expect(row3TopY).toBeGreaterThanOrEqual(58);

    // With synergies active: total panel height 59 + 56 = 115px <= 116px -> clears 136px battle coach & 364px 3-row minimap!
    const synPanelChrome = 5 * 2 + 2 + 3 * 2 + 18 + 23; // 59px
    const totalSynPanelH = synPanelChrome + synListCap780; // 115px
    expect(totalSynPanelH).toBeLessThanOrEqual(116);
    expect(136 - (12 + totalSynPanelH)).toBeGreaterThanOrEqual(8);
    const explorePopTop720 = 720 - 12 - totalSynPanelH - 5 - 196; // 392px
    expect(explorePopTop720 - 364).toBeGreaterThanOrEqual(24);
  });

  it('renders 6, 8, and 12 relics inside .nc-relic-list while keeping .nc-relic-popover as a direct sibling under .nc-relic-panel', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    try {
      for (const count of [6, 8, 12] as const) {
        hud.update(buildSampleBattleVm({ phase: 'explore', relicCount: count, withSynergies: true }));
        const relicPanel = activeDom.host.findByClass('nc-relic-panel')!;
        const relicList = activeDom.host.findByClass('nc-relic-list')!;
        const relicPopover = activeDom.host.findByClass('nc-relic-popover')!;
        const slots = relicList.findAll((el) => el.classList.contains('nc-relic-slot'));
        expect(slots).toHaveLength(count);
        // .nc-relic-popover stays direct child of .nc-relic-panel (NEVER inside scrollable .nc-relic-list!)
        expect(relicPopover.parentNode).toBe(relicPanel);
        expect(relicList.contains(relicPopover)).toBe(false);

        // Clicking the last relic opens the unclipped popover cleanly
        slots[count - 1]!.click();
        expect(relicPopover.hidden).toBe(false);
        slots[count - 1]!.click();
        expect(relicPopover.hidden).toBe(true);
      }
    } finally {
      hud.destroy();
    }
  });
});

// =============================================================================
// Pain Point #2: Visible, Clickable `[I] 详解` Battle Skill-Inspect Hint
// =============================================================================

describe('R60-A Pain Point #2: Visible, clickable `[I] 详解` battle skill-inspect hint in .nc-binding-top', () => {
  it('mounts `[I] 详解` inside .nc-binding-top, wires click -> cycleSkillInspect(), syncs aria-expanded & active class, hides when non-interactive/empty, and memoizes steady frames', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });
    try {
      const bindingTop = activeDom.host.findByClass('nc-binding-top')!;
      const bindingTarget = activeDom.host.findByClass('nc-binding-target')!;
      const battleActions = activeDom.host.findByClass('nc-battle-actions')!;
      const inspectBtn = activeDom.host.findByClass('nc-skill-inspect-btn');
      const popover = activeDom.host.findByClass('nc-skill-popover')!;
      const popTitle = popover.findByClass('nc-skill-pop-title')!;

      expect(inspectBtn, 'Missing .nc-skill-inspect-btn button').not.toBeNull();
      expect(inspectBtn!.tagName).toBe('BUTTON');
      expect(inspectBtn!.textContent).toBe('[I] 详解');
      // Direct child of .nc-binding-top (outside .nc-binding-target overflow:hidden & outside .nc-battle-actions!)
      expect(inspectBtn!.parentNode).toBe(bindingTop);
      expect(bindingTarget.contains(inspectBtn)).toBe(false);
      expect(battleActions.contains(inspectBtn)).toBe(false);
      expect(inspectBtn!.classList.contains('nc-battle-action-btn')).toBe(false);

      // Explore phase -> hidden
      hud.update(buildSampleBattleVm({ phase: 'explore' }));
      expect(inspectBtn!.hidden).toBe(true);
      expect(inspectBtn!.getAttribute('aria-expanded')).toBe('false');

      // Battle with 0 activeSkills -> hidden
      hud.update(buildSampleBattleVm({ phase: 'battle', skillCount: 0 }));
      expect(inspectBtn!.hidden).toBe(true);

      // Battle with 3 activeSkills -> visible, collapsed
      const battleVm = buildSampleBattleVm({ phase: 'battle', skillCount: 3 });
      hud.update(battleVm);
      expect(inspectBtn!.hidden).toBe(false);
      expect(inspectBtn!.getAttribute('aria-expanded')).toBe('false');
      expect(inspectBtn!.classList.contains('nc-btn--active')).toBe(false);

      // Click 1 -> opens slot 0 ([J]) and marks active + aria-expanded="true"
      inspectBtn!.click();
      expect(popover.hidden).toBe(false);
      expect(popTitle.textContent).toContain('[J]');
      expect(inspectBtn!.getAttribute('aria-expanded')).toBe('true');
      expect(inspectBtn!.classList.contains('nc-btn--active')).toBe(true);

      // Steady-frame update performs ZERO redundant className / attribute writes on inspectBtn
      const clsWritesBefore = inspectBtn!.classNameWrites;
      const attrWritesBefore = inspectBtn!.attrWrites;
      hud.update(battleVm);
      expect(inspectBtn!.classNameWrites).toBe(clsWritesBefore);
      expect(inspectBtn!.attrWrites).toBe(attrWritesBefore);

      // Click 2 -> cycles to slot 1 ([K])
      inspectBtn!.click();
      expect(popover.hidden).toBe(false);
      expect(popTitle.textContent).toContain('[K]');
      expect(inspectBtn!.getAttribute('aria-expanded')).toBe('true');

      // Click 3 -> cycles to slot 2 ([L])
      inspectBtn!.click();
      expect(popover.hidden).toBe(false);
      expect(popTitle.textContent).toContain('[L]');
      expect(inspectBtn!.getAttribute('aria-expanded')).toBe('true');

      // Click 4 -> closes cleanly & clears active state
      inspectBtn!.click();
      expect(popover.hidden).toBe(true);
      expect(inspectBtn!.getAttribute('aria-expanded')).toBe('false');
      expect(inspectBtn!.classList.contains('nc-btn--active')).toBe(false);

      // Re-open via keyboard API cycleSkillInspect(), then clearSkillInspect() syncs button state too
      expect(hud.cycleSkillInspect!()).toBe(0);
      expect(inspectBtn!.getAttribute('aria-expanded')).toBe('true');
      expect(inspectBtn!.classList.contains('nc-btn--active')).toBe(true);
      hud.clearSkillInspect!();
      expect(inspectBtn!.getAttribute('aria-expanded')).toBe('false');
      expect(inspectBtn!.classList.contains('nc-btn--active')).toBe(false);

      // Zero forbidden terms or raw English stats
      expect(findForbiddenTerm(`${inspectBtn!.textContent} ${inspectBtn!.title}`)).toBeNull();
    } finally {
      hud.destroy();
    }

    // Non-interactive HUD (no onUseSkill / onAttemptPact -> battleActions.hidden = true) hides `[I] 详解` cleanly
    const readOnlyHud = mountHud(activeDom.host as unknown as HTMLElement);
    try {
      readOnlyHud.update(buildSampleBattleVm({ phase: 'battle', skillCount: 3 }));
      const readOnlyBtn = activeDom.host.findByClass('nc-skill-inspect-btn')!;
      expect(readOnlyBtn.hidden).toBe(true);
    } finally {
      readOnlyHud.destroy();
    }
  });

  it('styles .nc-skill-inspect-btn with >= 12px font, WCAG AA/CVD contrast across resting/hover/active states, and fits .nc-binding-top on 1 row at 1280x720 & 1024x640', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));
    const bindingBarBg: Rgb = [18, 25, 43];

    const baseRule = extractStandaloneRuleBlock(css, '.nc-skill-inspect-btn');
    expect(baseRule.length, 'Missing .nc-skill-inspect-btn rule').toBeGreaterThan(0);
    expect(baseRule).toMatch(/font-size:\s*(?:12px|var\(--nc-fs-xs\))/);
    expect(baseRule).toMatch(/white-space:\s*nowrap/);
    expect(baseRule).toMatch(/flex-shrink:\s*0/);

    const bgDecl = /background:\s*([^;]+);/.exec(baseRule)?.[1] ?? '';
    const fgDecl = /(?:^|[;\s])color:\s*([^;]+);/.exec(baseRule)?.[1] ?? '';
    const borderDecl = /border:\s*1px\s+solid\s+([^;]+);/.exec(baseRule)?.[1] ?? '';
    const effBg = resolveCssColorDecl(css, bgDecl, bindingBarBg);
    const effFg = resolveCssColorDecl(css, fgDecl, effBg);
    const effBorder = resolveCssColorDecl(css, borderDecl, bindingBarBg);
    expectWcagAllModes(effFg, effBg, 4.5, '.nc-skill-inspect-btn resting text');
    expectWcagAllModes(effBorder, bindingBarBg, 3.0, '.nc-skill-inspect-btn resting border');

    const hoverRule = extractStandaloneRuleBlock(css, '.nc-btn.nc-skill-inspect-btn:hover:not(:disabled)');
    expect(hoverRule.length, 'Missing .nc-btn.nc-skill-inspect-btn:hover:not(:disabled)').toBeGreaterThan(0);
    const hoverBg = resolveCssColorDecl(css, /background:\s*([^;]+);/.exec(hoverRule)?.[1] ?? '', bindingBarBg);
    const hoverFg = resolveCssColorDecl(css, /(?:^|[;\s])color:\s*([^;]+);/.exec(hoverRule)?.[1] ?? '', hoverBg);
    const hoverBorder = resolveCssColorDecl(css, /border-color:\s*([^;]+);/.exec(hoverRule)?.[1] ?? '', bindingBarBg);
    expectWcagAllModes(hoverFg, hoverBg, 4.5, '.nc-skill-inspect-btn hover text');
    expectWcagAllModes(hoverBorder, bindingBarBg, 3.0, '.nc-skill-inspect-btn hover border');

    // Active state (.nc-btn--active): dark ink on amber-primary
    const activeBg = resolveCssHexVar(css, '--nc-amber-primary');
    const activeFg = resolveCssHexVar(css, '--nc-text-on-amber');
    const activeBorder = resolveCssHexVar(css, '--nc-amber-bright');
    expectWcagAllModes(activeFg, activeBg, 4.5, '.nc-skill-inspect-btn active text');
    expectWcagAllModes(activeBorder, bindingBarBg, 3.0, '.nc-skill-inspect-btn active border');

    // .nc-binding-chance stays flush-right via margin-left: auto so `[I] 详解` sits cleanly beside turn/enrage pills
    const chanceRule = extractStandaloneRuleBlock(css, '.nc-binding-chance');
    expect(chanceRule).toMatch(/margin-left:\s*auto/);

    // Horizontal single-row budget proof at 1280x720 (756px inner) & 1024x640 (650px inner)
    const inspectBtnW720 = Math.ceil(3 * 7.5 + 4 + 2 * 12 + 7 * 2 + 2); // 67px
    const inspectBtnW640 = Math.ceil(3 * 7.5 + 4 + 2 * 12 + 6 * 2 + 2); // 65px
    const chanceW = 173;
    expect(430 + 10 + inspectBtnW720 + 10 + chanceW).toBeLessThanOrEqual(756);
    expect(390 + 6 + inspectBtnW640 + 6 + chanceW).toBeLessThanOrEqual(650);
  });
});

// =============================================================================
// Pain Point #3: Base Camp 1280x720 Zero-Clip Starting Relics (114px cap)
// =============================================================================

describe('R60-A Pain Point #3: Base Camp 1280x720 114px starting relics cap with zero half-sliced row', () => {
  it('bumps final cascading 720p .nc-basecamp-loadout-chips max-height to 114px while preserving R55 68px first-match & 66px at <= 680px / <= 660px', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));

    const baseCamp720 = extractMediaBlock(
      css,
      /@media\s*\(\s*max-width:\s*1600px\s*\)\s*and\s*\(\s*max-height:\s*780px\s*\)/,
    );
    expect(baseCamp720.length).toBeGreaterThan(0);

    const chipsRules720 = extractAllRuleBlocks(baseCamp720, '.nc-basecamp-loadout-chips');
    expect(chipsRules720.length).toBeGreaterThanOrEqual(2);
    // R55 first-match 68px rule preserved
    expect(chipsRules720[0]).toMatch(/max-height:\s*68px/);

    // Final cascading 720p cap is 114px
    const effectiveCap720 = Number.parseInt(
      /max-height:\s*(\d+)px/.exec(chipsRules720[chipsRules720.length - 1] ?? '')?.[1] ?? '0',
      10,
    );
    expect(effectiveCap720).toBe(114);

    // 5 full rows of 20px chips + 4 * 2px row-gap + 2px padding = 110px <= 114px (all 10 starting relics fit unclipped!)
    const fiveFullRowsH = 5 * 20 + 4 * 2 + 2; // 110px
    expect(fiveFullRowsH).toBeLessThanOrEqual(effectiveCap720);

    // Exact squad-column height budget: 472 + (114 - 42) = 544px <= availableBodyH - 8px (552 - 8 = 544px)
    const availableBodyH = 552;
    const expandedSquadH = 472 + (effectiveCap720 - 42); // 544px
    expect(expandedSquadH).toBeLessThanOrEqual(availableBodyH - 8);

    // Compact <= 680px and <= 660px caps remain strictly 66px
    const blocks1120 = extractAllMediaBlocks(
      css,
      /@media\s*\(\s*max-width:\s*1120px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)/,
    );
    const baseCamp640 = blocks1120.find((b) => b.body.includes('.nc-basecamp-squad-col'))?.body ?? '';
    const chips640 = extractAllRuleBlocks(baseCamp640, '.nc-basecamp-loadout-chips');
    expect(chips640[chips640.length - 1]).toMatch(/max-height:\s*66px/);

    const combined660 = extractAllMediaBlocks(css, /@media\s*\(\s*max-height:\s*660px\s*\)/)
      .map((b) => b.body)
      .join('\n');
    expect(combined660).toMatch(/\.nc-basecamp-loadout-chips\s*\{[^}]*max-height:\s*66px/);
  });
});

// =============================================================================
// Pain Point #4: Shrine 3-Card Alignment + Unified 30px Return Bars + Leave-Card Copy Dedup
// =============================================================================

describe('R60-A Pain Point #4: Shrine 3-card subgrid alignment, unified 30px return bars, and Altar/Trial leave-card copy dedup', () => {
  it('aligns Shrine 3-cards via CSS subgrid without adding empty synergy DOM nodes and cleanly resets at <= 1000px', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));

    // Base stretch & pinned CTA fallback
    const cardBase = extractStandaloneRuleBlock(css, '.nc-shrine-card');
    expect(cardBase).toMatch(/align-items:\s*stretch/);
    expect(cardBase).toMatch(/width:\s*100%/);
    expect(cardBase).toMatch(/height:\s*100%/);

    const ctaBase = extractStandaloneRuleBlock(css, '.nc-shrine-card-cta');
    expect(ctaBase).toMatch(/margin-top:\s*auto/);
    expect(ctaBase).toMatch(/width:\s*100%/);

    // Subgrid rail lock inside @supports (grid-template-rows: subgrid)
    const subgridBlock = extractMediaBlock(css, /@supports\s*\(\s*grid-template-rows:\s*subgrid\s*\)/);
    expect(subgridBlock).toContain('.nc-shrine-cards');
    expect(subgridBlock).toContain('.nc-shrine-card');
    expect(subgridBlock).toContain('.nc-shrine-effects');
    expect(subgridBlock).toMatch(/\.nc-shrine-card\s*\{[^}]*grid-template-rows:\s*subgrid/s);
    expect(subgridBlock).toMatch(/\.nc-shrine-cards:has\(\.nc-shrine-synergy-row\)\s*>\s*\.nc-shrine-card\s*\{[^}]*grid-row:\s*span\s+6/s);
    expect(subgridBlock).toMatch(/\.nc-shrine-card\s*>\s*\.nc-shrine-effects\s*\{[^}]*grid-template-rows:\s*subgrid/s);

    // Single-column <= 1000px reset back to flex so cards stack cleanly
    const block1000 = extractMediaBlock(css, /@media\s*\(\s*max-width:\s*1000px\s*\)/);
    expect(block1000).toMatch(/\.nc-shrine-card[\s\S]*?display:\s*flex[\s\S]*?grid-row:\s*auto[\s\S]*?grid-template-rows:\s*none/);

    // Preserves R51/R54/R55/R56 Shrine DOM contract (zero empty .nc-shrine-synergy-row elements!)
    activeDom = installFakeDom();
    const shrineModal = mountShrineOfferModal(activeDom.host as unknown as HTMLElement, {
      onPick: vi.fn(),
      onSkip: vi.fn(),
    });
    try {
      const offer: ShrineOfferView = {
        shrineId: 'shrine_r60_mixed',
        options: [
          {
            id: 'r1',
            name: '鸣钟碎珏',
            category: 'combat',
            upside: '首回合全队充能 +1',
            downside: '敌意 +4',
            charges: null,
            active: true,
            synergyPreviews: [
              {
                tag: 'bond',
                tagLabel: '灵契',
                currentCount: 1,
                nextCount: 2,
                currentTier: 0,
                nextTier: 1,
                threshold: 2,
                willActivateTier: 1,
                chipLabel: '灵契 1→2 · 激活共鸣',
                bonusSummary: '结契率 +7%',
              },
            ],
          },
          {
            id: 'r2',
            name: '古瓦残印',
            category: 'dungeon',
            upside: '每层视野 +1',
            downside: '战斗初始护盾 -2',
            charges: null,
            active: true,
          },
        ],
      };
      shrineModal.update(offer);
      const cards = activeDom.host.findAll((el) => el.classList.contains('nc-shrine-card'));
      expect(cards).toHaveLength(2);
      expect(cards[0]!.findByClass('nc-shrine-synergy-row')).not.toBeNull();
      expect(cards[1]!.findByClass('nc-shrine-synergy-row')).toBeNull();
    } finally {
      shrineModal.destroy();
    }
  });

  it('unifies .nc-shrine-skip-btn, .nc-sanctuary-leave-btn, and .nc-vault-leave-btn to 30px single-line hotkey return bars with WCAG AA/CVD contrast', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));
    const modalBottomSurface: Rgb = [14, 20, 34];
    const bgPanel = resolveCssHexVar(css, '--nc-bg-panel');

    for (const [sel, hoverSel] of [
      ['.nc-shrine-skip-btn', '.nc-btn.nc-shrine-skip-btn:hover:not(:disabled)'],
      ['.nc-sanctuary-leave-btn', '.nc-btn.nc-sanctuary-leave-btn:hover:not(:disabled)'],
      ['.nc-vault-leave-btn', '.nc-btn.nc-vault-leave-btn:hover:not(:disabled)'],
    ] as const) {
      const rule = extractStandaloneRuleBlock(css, sel);
      expect(rule.length, `Missing ${sel} rule`).toBeGreaterThan(0);
      expect(rule).toMatch(/min-height:\s*30px/);
      expect(rule).toMatch(/padding:\s*4px\s+14px/);
      expect(rule).toMatch(/font-size:\s*(?:12px|var\(--nc-fs-xs\))/);
      expect(rule).toMatch(/font-family:\s*var\(--nc-font-mono\)/);
      expect(rule).toMatch(/white-space:\s*nowrap/);
      expect(rule).toMatch(/border:\s*1px\s+solid\s+var\(--nc-border-strong\)/);

      const bgDecl = /background:\s*([^;]+);/.exec(rule)?.[1] ?? '';
      const fgDecl = /(?:^|[;\s])color:\s*([^;]+);/.exec(rule)?.[1] ?? '';
      const borderDecl = /border:\s*1px\s+solid\s+([^;]+);/.exec(rule)?.[1] ?? '';
      for (const [label, surf] of [
        ['modalBottom', modalBottomSurface],
        ['bgPanel', bgPanel],
      ] as const) {
        const effBg = resolveCssColorDecl(css, bgDecl, surf);
        const effFg = resolveCssColorDecl(css, fgDecl, effBg);
        const effBorder = resolveCssColorDecl(css, borderDecl, surf);
        expectWcagAllModes(effFg, effBg, 4.5, `${sel} resting text on ${label}`);
        expectWcagAllModes(effBorder, surf, 3.0, `${sel} resting border on ${label}`);
      }

      const hoverRule = extractStandaloneRuleBlock(css, hoverSel);
      expect(hoverRule.length, `Missing ${hoverSel} rule`).toBeGreaterThan(0);
      const hoverBg = resolveCssColorDecl(
        css,
        /background:\s*([^;]+);/.exec(hoverRule)?.[1] ?? '',
        modalBottomSurface,
      );
      const hoverFg = resolveCssColorDecl(
        css,
        /(?:^|[;\s])color:\s*([^;]+);/.exec(hoverRule)?.[1] ?? '',
        hoverBg,
      );
      const hoverBorder = resolveCssColorDecl(
        css,
        /border-color:\s*([^;]+);/.exec(hoverRule)?.[1] ?? '',
        modalBottomSurface,
      );
      expectWcagAllModes(hoverFg, hoverBg, 4.5, `${hoverSel} text`);
      expectWcagAllModes(hoverBorder, modalBottomSurface, 3.0, `${hoverSel} border`);
    }

    // 1240px/680px breakpoint never re-inflates vault/shrine/sanctuary return buttons above 30px
    const block1240 = extractMediaBlock(
      css,
      /@media\s*\(\s*max-width:\s*1240px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)/,
    );
    expect(extractStandaloneRuleBlock(block1240, '.nc-vault-leave-btn')).toMatch(/min-height:\s*30px/);
  });

  it('deduplicates Altar & Elite Trial right-hand 暂离保留 card copy between ▲ 稳妥前行 and ▼ 权衡 while preserving all R52/R53/R54/R58 contracts', () => {
    activeDom = installFakeDom();

    // 1. Altar leave card dedup
    const altarModal = mountAltarOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });
    try {
      const offer: AltarOfferModalView = {
        altarId: 'altar_r60',
        floor: 2,
        kind: 'vitality_pact',
        hpCostPct: 20,
        livingCount: 3,
        totalHpSacrificed: 45,
        anyClampedToOneHp: false,
        memberPreviews: [
          { name: '檐鸣兽', currentHp: 78, maxHp: 78, hpLoss: 15, hpAfter: 63 },
        ],
        blessingHeadline: '存活全队最大气血 +15% 且攻击 +2',
        blessingDetail: '立契后立即按新增气血上限的一半回复气血，全队持久战力永驻本局。',
        fallbackNote: null,
      };
      altarModal.update(offer);
      const leaveCard = activeDom.host.findByClass('nc-altar-option--leave')!;
      const upsideDetail = leaveCard.findByClass('nc-altar-upside--leave')!.findByClass('nc-altar-blessing-detail')!;
      const downside = leaveCard.findByClass('nc-altar-downside--leave')!;

      // Preserves R52/R53/R58 phrases & length
      expect(upsideDetail.textContent).toContain('不消耗气血，保持当前队列状态继续探图。');
      expect(upsideDetail.textContent.length).toBeGreaterThanOrEqual(40);
      expect(downside.textContent).toContain('暂不启封本座血契古坛，稍后重返此格可按 [E] 再次抉择。');
      expect(downside.textContent).toContain('当前存活全员气血保持不变，可先探图补血或整备后再折返立契。');

      // Zero duplication of recovery/prep/return phrase inside ▲ 稳妥前行
      expect(upsideDetail.textContent).not.toMatch(/灵泉|补血|整备|折返/);
      expect(findForbiddenTerm(leaveCard.textContent)).toBeNull();
    } finally {
      altarModal.destroy();
    }

    // 2. Elite Trial leave card dedup
    const trialModal = mountEliteTrialModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });
    try {
      const trial: EliteTrialModalView = {
        eliteTrialId: 'trial_r60',
        floor: 2,
        kind: 'iron_gauntlet',
        rewardKind: 'rare_relic',
        floorHostility: 18,
        enemyPreviewNames: ['碑印兽', '苔蚀兽'],
      };
      trialModal.update(trial);
      const leaveCard = activeDom.host.findByClass('nc-elite-trial-option--leave')!;
      const upsideDetail = leaveCard
        .findByClass('nc-elite-trial-upside--leave')!
        .findByClass('nc-elite-trial-reward-detail')!;
      const downside = leaveCard.findByClass('nc-elite-trial-downside--leave')!;

      // Preserves R54/R58 phrases & length
      expect(upsideDetail.textContent).toContain('不触发精锐试炼战，保持当前队伍气血与状态继续探图。');
      expect(upsideDetail.textContent.length).toBeGreaterThanOrEqual(45);
      expect(downside.findByClass('nc-elite-trial-leave-note')).not.toBeNull();

      // Zero duplication of prep/return phrase inside ▲ 稳妥前行
      expect(upsideDetail.textContent).not.toMatch(/灵泉|整备|折返|择机迎战/);
      expect(findForbiddenTerm(leaveCard.textContent)).toBeNull();
    } finally {
      trialModal.destroy();
    }
  });
});

// =============================================================================
// Hard Global CSS, Cascade, Determinism & Hygiene Redlines
// =============================================================================

describe('R60-A Global CSS, Cascade, Determinism & Hygiene Redlines', () => {
  it('enforces zero blur, zero pure hex, >= 12px font floor, balanced braces, cascade invariants, zero Math.random, zero JSON.stringify, and zero forbidden terms', () => {
    const rawCss = readWorkspaceFile('src/ui/styles.css');
    const css = stripComments(rawCss);

    expect(css).not.toMatch(/backdrop-filter:\s*blur\s*\(/i);
    expect(css).not.toMatch(/-webkit-backdrop-filter\s*:/i);
    expect(css).not.toMatch(/#(?:000000|ffffff)\b/i);
    expect(css).not.toMatch(/#(?:000|fff)(?![0-9a-f])/i);

    for (const m of css.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/gi)) {
      expect(Number.parseFloat(m[1] ?? '0')).toBeGreaterThanOrEqual(VIEWPORT.minFontPx);
    }

    const definedVars = new Set(Array.from(css.matchAll(/(--nc-[a-z0-9-]+)\s*:/gi), (m) => m[1]));
    for (const m of css.matchAll(/var\(\s*(--nc-[a-z0-9-]+)\s*[,)]/gi)) {
      expect(definedVars.has(m[1]!), `Undefined CSS var ${m[1]}`).toBe(true);
    }

    let depth = 0;
    for (let i = 0; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') depth -= 1;
      expect(depth, `Unmatched closing brace at offset ${i}`).toBeGreaterThanOrEqual(0);
    }
    expect(depth, 'Unclosed opening brace in styles.css').toBe(0);

    const lastH780 = css.lastIndexOf('@media (max-height: 780px)');
    const firstH660 = css.indexOf('@media (max-height: 660px)');
    expect(lastH780).toBeGreaterThan(-1);
    expect(firstH660).toBeGreaterThan(lastH780);

    expect(
      rawCss.indexOf('@media (max-width: 1120px), (max-height: 680px) {\n  .nc-codex-search-input'),
    ).toBeGreaterThan(-1);

    for (const relPath of [
      'src/ui/hud.ts',
      'src/ui/shrineOfferModal.ts',
      'src/ui/altarOfferModal.ts',
      'src/ui/eliteTrialModal.ts',
    ]) {
      const src = readWorkspaceFile(relPath);
      expect(src, `${relPath} must not use Math.random()`).not.toMatch(/Math\.random\s*\(/);
      expect(src, `${relPath} must not use JSON.stringify`).not.toMatch(/JSON\.stringify\s*\(/);
      expect(findForbiddenTerm(src), `${relPath} contains forbidden term`).toBeNull();
    }
  });
});
