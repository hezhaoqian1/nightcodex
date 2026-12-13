/**
 * W14 Strict RED -> GREEN Verification Suite:
 * Explore HUD first-night clarity — 11-item Minimap Legend hover guidance + Top-bar
 * status pill tooltips (turnPill explore/battle, chasingPill dynamic danger cue,
 * codexBtn 0-bound vs >0-bound resonance cue) + zero-write & boundary hardening.
 */

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { createRun } from '../src/sim/index';
import { formatFloorProgressTooltip, mountHud } from '../src/ui/hud';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { UiViewModel } from '../src/ui/viewModel';

const WORKTREE_ROOT = path.resolve(__dirname, '..');
const SLANG_RE =
  /(?:普攻|掉血|集火|面板|构筑|破防|大招|真伤|吃满|遗物池|血线|气血压线|叠盾硬扛|爆发输出|速攻收割)/;
const ENG_STAT_RE = /\b(?:HP|ATK|DEF|SPD)\b/;
const FALSE_HP_PACT_CLAIMS = ['压低敌兽血量', '血量压低', '压低血量'] as const;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

function assertCleanPlayerCopy(text: string, label: string): void {
  expect(text.trim().length, `${label} must be non-empty`).toBeGreaterThan(0);
  expect(findForbiddenTerm(text), `${label} forbidden term`).toBeNull();
  expect(text, `${label} modern slang`).not.toMatch(SLANG_RE);
  expect(text, `${label} English stat abbrev`).not.toMatch(ENG_STAT_RE);
  expect(text, `${label} Western star glyph`).not.toContain('★');
  for (const phrase of FALSE_HP_PACT_CLAIMS) {
    expect(text, `${label} false Option B HP claim "${phrase}"`).not.toContain(phrase);
  }
  expect(text, `${label} control chars`).not.toMatch(CONTROL_CHAR_RE);
  expect(text, `${label} leaked undefined`).not.toContain('undefined');
  expect(text, `${label} leaked NaN`).not.toContain('NaN');
  expect(text, `${label} leaked Symbol text`).not.toContain('Symbol(');
  expect(text, `${label} leaked scientific notation`).not.toMatch(/\d+e\+\d+/i);
}

interface MutationCounters {
  total: number;
  ops: string[];
  record(el: FakeElement, op: string): void;
  reset(): void;
}

let activeHost: FakeElement | null = null;
let activeDoc: { activeElement: FakeElement | null } | null = null;
let activeCounters: MutationCounters | null = null;

function createMutationCounters(): MutationCounters {
  const ops: string[] = [];
  return {
    total: 0,
    ops,
    record(el: FakeElement, op: string) {
      this.total += 1;
      const primaryCls = el.className.split(/\s+/).filter(Boolean)[0] ?? el.tagName;
      ops.push(`${primaryCls}:${op}`);
    },
    reset() {
      this.total = 0;
      ops.length = 0;
    },
  };
}

function createNoopCtx(): CanvasRenderingContext2D {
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

function camelToDataAttr(key: string): string {
  return `data-${key.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`)}`;
}

class FakeElement {
  public readonly tagName: string;
  public id = '';
  public type = '';
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public isContentEditable = false;
  public parentNode: FakeElement | null = null;
  public readonly style: Record<string, string>;
  public readonly dataset: Record<string, string | undefined>;
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];

  private _className = '';
  private _text = '';
  private _title = '';
  private _hidden = false;
  private _disabled = false;

  public readonly classList = {
    add: (...tokens: string[]): void => {
      for (const token of tokens) if (token) this.classList.toggle(token, true);
    },
    remove: (...tokens: string[]): void => {
      for (const token of tokens) if (token) this.classList.toggle(token, false);
    },
    contains: (token: string): boolean =>
      this._className.split(/\s+/).filter(Boolean).includes(token),
    toggle: (token: string, force?: boolean): boolean => {
      activeCounters?.record(this, `classList.toggle:${token}`);
      const list = this._className.split(/\s+/).filter(Boolean);
      const has = list.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) list.push(token);
      if (!want && has) list.splice(list.indexOf(token), 1);
      this._className = list.join(' ');
      return want;
    },
  };

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
    const rawStyle: Record<string, string> = {};
    this.style = new Proxy(rawStyle, {
      set: (target, prop, value) => {
        if (typeof prop === 'string') {
          activeCounters?.record(this, `style.${prop}`);
          target[prop] = String(value);
        }
        return true;
      },
    });
    const rawDataset: Record<string, string | undefined> = {};
    this.dataset = new Proxy(rawDataset, {
      set: (target, prop, value) => {
        if (typeof prop === 'string') {
          activeCounters?.record(this, `dataset.${prop}`);
          target[prop] = value === undefined ? undefined : String(value);
          if (value === undefined) this.attributes.delete(camelToDataAttr(prop));
          else this.attributes.set(camelToDataAttr(prop), String(value));
        }
        return true;
      },
      deleteProperty: (target, prop) => {
        if (typeof prop === 'string') {
          if (prop in target) activeCounters?.record(this, `delete dataset.${prop}`);
          delete target[prop];
          this.attributes.delete(camelToDataAttr(prop));
        }
        return true;
      },
    });
  }

  public get className(): string {
    return this._className;
  }
  public set className(v: string) {
    activeCounters?.record(this, 'className');
    this._className = v;
  }

  public get title(): string {
    return this._title;
  }
  public set title(v: string) {
    activeCounters?.record(this, 'title');
    this._title = v;
  }

  public get hidden(): boolean {
    return this._hidden;
  }
  public set hidden(v: boolean) {
    activeCounters?.record(this, 'hidden');
    this._hidden = v;
  }

  public get disabled(): boolean {
    return this._disabled;
  }
  public set disabled(v: boolean) {
    activeCounters?.record(this, 'disabled');
    this._disabled = v;
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }
  public set textContent(v: string) {
    activeCounters?.record(this, 'textContent');
    this._text = v;
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
  }

  public get parentElement(): FakeElement | null {
    return this.parentNode;
  }

  public get isConnected(): boolean {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (cur === activeHost) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  public getContext(_kind: string): CanvasRenderingContext2D {
    return createNoopCtx();
  }

  public appendChild<T extends FakeElement>(child: T): T {
    activeCounters?.record(this, 'appendChild');
    if (child.parentNode !== null) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public removeChild(child: FakeElement): void {
    activeCounters?.record(this, 'removeChild');
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    activeCounters?.record(this, 'replaceChildren');
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    this._text = '';
    for (const n of nodes) this.appendChild(n);
  }

  public remove(): void {
    this.parentNode?.removeChild(this);
  }

  public setAttribute(name: string, value: string): void {
    activeCounters?.record(this, `setAttribute:${name}`);
    this.attributes.set(name, String(value));
    if (name === 'id') this.id = String(value);
    if (name === 'tabindex') this.tabIndex = Number.parseInt(value, 10);
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    activeCounters?.record(this, `removeAttribute:${name}`);
    this.attributes.delete(name);
    if (name === 'tabindex') this.tabIndex = -1;
  }

  public contains(other: unknown): boolean {
    let cur = other instanceof FakeElement ? other : null;
    while (cur !== null) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  public addEventListener(): void {}
  public removeEventListener(): void {}
  public focus(): void {
    if (activeDoc) activeDoc.activeElement = this;
  }
  public blur(): void {
    if (activeDoc && activeDoc.activeElement === this) activeDoc.activeElement = null;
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

  public findAllByClass(token: string): FakeElement[] {
    return this.findAll((el) => el.classList.contains(token));
  }
}

interface InstalledDom {
  readonly host: FakeElement;
  readonly counters: MutationCounters;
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

let activeDom: InstalledDom | null = null;

function installFakeDom(): InstalledDom {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_KEYS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  const host = new FakeElement('div');
  const counters = createMutationCounters();
  activeHost = host;
  activeCounters = counters;

  const doc = {
    activeElement: null as FakeElement | null,
    createElement(tag: string): FakeElement {
      return new FakeElement(tag);
    },
    addEventListener(): void {},
    removeEventListener(): void {},
  };
  activeDoc = doc;

  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener(): void {},
    removeEventListener(): void {},
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    matchMedia: () => ({ matches: false }),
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
    counters,
    restore() {
      activeHost = null;
      activeDoc = null;
      activeCounters = null;
      for (const [key, desc] of saved.entries()) {
        if (desc === undefined) Reflect.deleteProperty(globalThis, key);
        else Object.defineProperty(globalThis, key, desc);
      }
    },
  };
}

afterEach(() => {
  if (activeDom !== null) {
    activeDom.restore();
    activeDom = null;
  }
});

describe('W14: Minimap 11-item Legend & Topbar Status Pill Beginner Clarity', () => {
  it('equips all 11 minimap legend items with sim-truthful, clean Chinese title and aria-label at mount', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    try {
      const legendItems = activeDom.host.findAllByClass('nc-legend-item');
      const expectedMarkers: readonly {
        readonly marker: string;
        readonly mustContain: readonly string[];
        readonly mustNotContain?: readonly string[];
      }[] = [
        { marker: 'player', mustContain: ['WASD', '[E]'] },
        { marker: 'encounter', mustContain: ['[P]'] },
        { marker: 'relic', mustContain: ['[0]', '代价'] },
        { marker: 'sanctuary', mustContain: ['燃灯', '敛息'] },
        { marker: 'exit', mustContain: ['站上按 [E]', '镇守'] },
        { marker: 'boss', mustContain: ['破盾', '五行克制'] },
        { marker: 'vault', mustContain: ['惊动', '偏匣'] },
        { marker: 'trap', mustContain: ['气血', '绕行'] },
        { marker: 'altar', mustContain: ['命脉增幅', '满充能', '本层视野', '[2] 暂留'] },
        { marker: 'elite', mustContain: ['不可撤退', '高契符印', '[2] 暂退'] },
        { marker: 'secret', mustContain: ['[E]', '零惊动'], mustNotContain: ['无代价遗物'] },
      ];

      expect(legendItems).toHaveLength(expectedMarkers.length);
      for (const spec of expectedMarkers) {
        const item = legendItems.find((el) => el.dataset.legendMarker === spec.marker);
        expect(item, `legend item for marker=${spec.marker} must exist`).toBeDefined();
        for (const phrase of spec.mustContain) {
          expect(item!.title, `legend title for ${spec.marker}`).toContain(phrase);
        }
        for (const forbidden of spec.mustNotContain ?? []) {
          expect(item!.title, `legend title for ${spec.marker}`).not.toContain(forbidden);
        }
        expect(item!.getAttribute('aria-label'), `legend aria-label for ${spec.marker}`).toBe(
          item!.title,
        );
        assertCleanPlayerCopy(item!.title, `legend:${spec.marker}`);
      }

      // [86de321c P2-2 #5] Conditional legend items (vault/trap/altar/elite/secret) reveal cleanly
      // while retaining their exact title/aria-label and incurring 0 steady-frame DOM writes.
      const baseVm = createPreviewViewModelSource().getSnapshot();
      const conditionalMarkers = ['vault', 'trap', 'altar', 'elite', 'secret'] as const;
      for (const m of conditionalMarkers) {
        const item = legendItems.find((el) => el.dataset.legendMarker === m)!;
        expect(item.hidden, `conditional legend ${m} initially hidden`).toBe(true);
      }
      const allConditionalVm: UiViewModel = {
        ...baseVm,
        phase: 'explore',
        dungeon: {
          ...baseVm.dungeon,
          width: 6,
          height: 1,
          cells: [
            { x: 0, y: 0, fog: 'visible', walkable: true, marker: 'none', hasLantern: false },
            { x: 1, y: 0, fog: 'explored', walkable: true, marker: 'vault', hasLantern: false },
            { x: 2, y: 0, fog: 'explored', walkable: true, marker: 'trap', hasLantern: false },
            { x: 3, y: 0, fog: 'explored', walkable: true, marker: 'altar', hasLantern: false },
            { x: 4, y: 0, fog: 'explored', walkable: true, marker: 'elite', hasLantern: false },
            { x: 5, y: 0, fog: 'explored', walkable: true, marker: 'secret', hasLantern: false },
          ],
        },
      };
      hud.update(allConditionalVm, { isPreview: false });
      for (const m of conditionalMarkers) {
        const item = legendItems.find((el) => el.dataset.legendMarker === m)!;
        expect(item.hidden, `conditional legend ${m} revealed`).toBe(false);
        expect(item.title.length, `revealed legend ${m} keeps title`).toBeGreaterThan(0);
        expect(item.getAttribute('aria-label')).toBe(item.title);
      }
      activeDom.counters.reset();
      hud.update(allConditionalVm, { isPreview: false });
      expect(
        activeDom.counters.total,
        `steady revealed-legend frame writes: ${activeDom.counters.ops.join(', ')}`,
      ).toBe(0);
    } finally {
      hud.destroy();
    }
  });

  it('updates turnPill, chasingPill, and codexBtn tooltips accurately across explore/battle, chasing, and 0-vs-bound states with live sim projection', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    try {
      const runState = createRun(20261212, {
        starterParty: [
          { speciesId: 'echo_eave' },
          { speciesId: 'corrode_moss' },
          { speciesId: 'ember_candle' },
        ],
        maxFloors: 5,
        content: CONTENT_PACK,
      });
      const liveExploreVm = projectRunStateToViewModel(runState, { content: CONTENT_PACK });
      const previewBattleVm = createPreviewViewModelSource().getSnapshot();

      const turnPill = activeDom.host
        .findAllByClass('nc-meta-pill')
        .find((el) => el.textContent.includes('步数'));
      const chasingPill = activeDom.host.findByClass('nc-chasing-pill');
      const codexBtn = activeDom.host.findByClass('nc-codex-btn');
      expect(turnPill).toBeDefined();
      expect(chasingPill).not.toBeNull();
      expect(codexBtn).not.toBeNull();

      // 1. Fresh live explore (0 bound, 0 chasing)
      const freshExploreVm: UiViewModel = {
        ...liveExploreVm,
        phase: 'explore',
        dungeon: { ...liveExploreVm.dungeon, turn: 4, chasingCount: 0 },
        codex: { ...liveExploreVm.codex, boundSpeciesCount: 0, totalSpecies: 84, completionPct: 0 },
      };
      hud.update(freshExploreVm, { isPreview: false });

      expect(turnPill!.title).toContain('4');
      expect(turnPill!.title).toContain('WASD');
      expect(turnPill!.title).toContain('[C]');
      expect(turnPill!.title).toContain('[1/2/3]');
      expect(turnPill!.title).toContain('[E]');
      expect(turnPill!.title).not.toContain('[H]');
      expect(turnPill!.getAttribute('aria-label')).toBe(turnPill!.title);
      assertCleanPlayerCopy(turnPill!.title, 'turnPill:explore');

      expect(chasingPill!.hidden).toBe(true);
      expect(chasingPill!.title).toBe('');
      expect(chasingPill!.getAttribute('aria-label')).toBeNull();

      expect(codexBtn!.title).toContain('0/84');
      expect(codexBtn!.title).toContain('[P]');
      expect(codexBtn!.title).toContain('下局全队共鸣');
      expect(codexBtn!.title).toContain('开局遗物');
      expect(codexBtn!.getAttribute('aria-label')).toBe('打开兽谱，已结契 0/84，完成度 0%');
      assertCleanPlayerCopy(codexBtn!.title, 'codexBtn:zero');

      // 2. Explore with chasing enemies (chasingCount = 2 -> 3 -> 0 -> 1) and bound species > 0
      const chasingExploreVm: UiViewModel = {
        ...freshExploreVm,
        dungeon: { ...freshExploreVm.dungeon, turn: 7, chasingCount: 2 },
        codex: { ...freshExploreVm.codex, boundSpeciesCount: 6, totalSpecies: 84, completionPct: 7 },
      };
      hud.update(chasingExploreVm, { isPreview: false });

      expect(chasingPill!.hidden).toBe(false);
      expect(chasingPill!.textContent).toBe('▲ 追击 2 只');
      expect(chasingPill!.title).toContain('2');
      expect(chasingPill!.title).toContain('贴近即入战');
      expect(chasingPill!.title).not.toContain('选地形');
      expect(chasingPill!.getAttribute('aria-label')).toBe(chasingPill!.title);
      assertCleanPlayerCopy(chasingPill!.title, 'chasingPill:active-2');

      expect(codexBtn!.title).toContain('6/84');
      expect(codexBtn!.title).toContain('7%');
      expect(codexBtn!.title).toContain('下局全队共鸣');
      expect(codexBtn!.title).toContain('开局遗物');
      expect(codexBtn!.getAttribute('aria-label')).toBe('打开兽谱，已结契 6/84，完成度 7%');
      assertCleanPlayerCopy(codexBtn!.title, 'codexBtn:bound');

      // [86de321c P2-2 #2] chasingCount 2 -> 3 -> 0 (explore clear) -> 1 (re-appear)
      hud.update(
        { ...chasingExploreVm, dungeon: { ...chasingExploreVm.dungeon, chasingCount: 3 } },
        { isPreview: false },
      );
      expect(chasingPill!.hidden).toBe(false);
      expect(chasingPill!.textContent).toBe('▲ 追击 3 只');
      expect(chasingPill!.title).toContain('3');
      expect(chasingPill!.getAttribute('aria-label')).toBe(chasingPill!.title);

      hud.update(
        { ...chasingExploreVm, dungeon: { ...chasingExploreVm.dungeon, chasingCount: 0 } },
        { isPreview: false },
      );
      expect(chasingPill!.hidden).toBe(true);
      expect(chasingPill!.title).toBe('');
      expect(chasingPill!.getAttribute('aria-label')).toBeNull();

      const chasingReappearVm: UiViewModel = {
        ...chasingExploreVm,
        dungeon: { ...chasingExploreVm.dungeon, chasingCount: 1 },
      };
      hud.update(chasingReappearVm, { isPreview: false });
      expect(chasingPill!.hidden).toBe(false);
      expect(chasingPill!.textContent).toBe('▲ 追击 1 只');
      expect(chasingPill!.title).toContain('1');
      expect(chasingPill!.getAttribute('aria-label')).toBe(chasingPill!.title);

      // 3. Steady explore frame -> strictly 0 DOM mutations
      activeDom.counters.reset();
      hud.update(chasingReappearVm, { isPreview: false });
      expect(activeDom.counters.total, `steady explore writes: ${activeDom.counters.ops.join(', ')}`).toBe(0);

      // 4. Transition to battle -> turnPill flips to battle guidance, chasingPill hides and clears tooltip
      const battleVm: UiViewModel = {
        ...previewBattleVm,
        phase: 'battle',
        dungeon: { ...previewBattleVm.dungeon, turn: 7, chasingCount: 2 },
      };
      hud.update(battleVm, { isPreview: false });

      expect(turnPill!.title).toContain('7');
      expect(turnPill!.title).toContain('[J/K/L]');
      expect(turnPill!.title).toContain('[P]');
      expect(turnPill!.getAttribute('aria-label')).toBe(turnPill!.title);
      assertCleanPlayerCopy(turnPill!.title, 'turnPill:battle');

      expect(chasingPill!.hidden).toBe(true);
      expect(chasingPill!.title).toBe('');
      expect(chasingPill!.getAttribute('aria-label')).toBeNull();

      // 5. Steady battle frame -> strictly 0 DOM mutations
      activeDom.counters.reset();
      hud.update(battleVm, { isPreview: false });
      expect(activeDom.counters.total, `steady battle writes: ${activeDom.counters.ops.join(', ')}`).toBe(0);

      // 6. [86de321c P2-2 #1] Transition battle -> explore keeping the EXACT SAME turn (7)
      const backToExploreSameTurnVm: UiViewModel = {
        ...battleVm,
        phase: 'explore',
        battle: null,
        dungeon: { ...battleVm.dungeon, turn: 7, chasingCount: 0 },
      };
      hud.update(backToExploreSameTurnVm, { isPreview: false });
      expect(turnPill!.title).toContain('7');
      expect(turnPill!.title).toContain('WASD');
      expect(turnPill!.title).not.toContain('[J/K/L]');
      expect(turnPill!.getAttribute('aria-label')).toBe(turnPill!.title);
      assertCleanPlayerCopy(turnPill!.title, 'turnPill:battle-to-explore-same-turn');

      // 7. [6bb7cc13 P2-1] Settled terminal phases (victory & gameover) with the EXACT SAME turn (7)
      //    must switch turnPill away from explore WASD guidance and keep 0 writes on steady settled frames.
      for (const terminalPhase of ['victory', 'gameover'] as const) {
        const terminalVm: UiViewModel = {
          ...backToExploreSameTurnVm,
          phase: terminalPhase,
          dungeon: { ...backToExploreSameTurnVm.dungeon, turn: 7, chasingCount: 0 },
        };
        hud.update(terminalVm, { isPreview: false });
        expect(turnPill!.title, `turnPill:${terminalPhase}`).toContain('7');
        expect(turnPill!.title, `turnPill:${terminalPhase}`).toContain('已结案');
        expect(turnPill!.title, `turnPill:${terminalPhase}`).not.toContain('WASD');
        expect(turnPill!.title, `turnPill:${terminalPhase}`).not.toContain('[J/K/L]');
        expect(turnPill!.getAttribute('aria-label')).toBe(turnPill!.title);
        assertCleanPlayerCopy(turnPill!.title, `turnPill:${terminalPhase}`);

        activeDom.counters.reset();
        hud.update(terminalVm, { isPreview: false });
        expect(
          activeDom.counters.total,
          `steady ${terminalPhase} writes: ${activeDom.counters.ops.join(', ')}`,
        ).toBe(0);
      }
    } finally {
      hud.destroy();
    }
  });

  it('hardens top-bar tooltips against prototype inheritance, Symbol values, NaN, and 1e25 extremes', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    try {
      const baseVm = createPreviewViewModelSource().getSnapshot();
      const turnPill = activeDom.host
        .findAllByClass('nc-meta-pill')
        .find((el) => el.textContent.includes('步数'))!;
      const chasingPill = activeDom.host.findByClass('nc-chasing-pill')!;
      const codexBtn = activeDom.host.findByClass('nc-codex-btn')!;

      // 1. Prototype-inherited phase, dungeon, and codex fields must be ignored
      const protoDungeon = Object.create({
        turn: 99,
        chasingCount: 5,
      }) as Record<string, unknown>;
      protoDungeon.floor = 1;
      protoDungeon.maxFloor = 5;
      protoDungeon.cells = [];
      protoDungeon.width = 0;
      protoDungeon.height = 0;
      protoDungeon.playerX = 0;
      protoDungeon.playerY = 0;
      protoDungeon.floorTitle = '残灯外庭';

      const protoCodex = Object.create({
        boundSpeciesCount: 50,
        totalSpecies: 84,
        completionPct: 60,
      }) as Record<string, unknown>;
      protoCodex.entries = [];

      const protoVm = Object.create({ phase: 'battle' }) as Record<string, unknown>;
      protoVm.dungeon = protoDungeon;
      protoVm.codex = protoCodex;
      protoVm.party = [];
      protoVm.relics = [];
      protoVm.battle = null;

      hud.update(protoVm as unknown as UiViewModel, { isPreview: false });
      expect(turnPill.title).toContain('0');
      expect(turnPill.title).not.toContain('99');
      expect(turnPill.title).not.toContain('[J/K/L]');
      expect(chasingPill.hidden).toBe(true);
      expect(chasingPill.title).toBe('');
      expect(codexBtn.title).toContain('0/0');
      expect(codexBtn.title).not.toContain('50/84');

      // 2. [86de321c P2-2 #3] Object.create(null) containers + actual -0 numeric inputs
      const nullDungeon = Object.create(null) as Record<string, unknown>;
      nullDungeon.floor = 1;
      nullDungeon.maxFloor = 5;
      nullDungeon.turn = -0;
      nullDungeon.chasingCount = -0;
      nullDungeon.cells = [];
      nullDungeon.width = 0;
      nullDungeon.height = 0;
      nullDungeon.playerX = 0;
      nullDungeon.playerY = 0;
      nullDungeon.floorTitle = '残灯外庭';

      const nullCodex = Object.create(null) as Record<string, unknown>;
      nullCodex.boundSpeciesCount = -0;
      nullCodex.totalSpecies = -0;
      nullCodex.completionPct = -0;
      nullCodex.entries = [];

      const nullVm = Object.create(null) as Record<string, unknown>;
      nullVm.phase = 'explore';
      nullVm.dungeon = nullDungeon;
      nullVm.codex = nullCodex;
      nullVm.party = [];
      nullVm.relics = [];
      nullVm.battle = null;

      expect(() => hud.update(nullVm as unknown as UiViewModel, { isPreview: false })).not.toThrow();
      expect(turnPill.title).toContain('0');
      expect(turnPill.title).not.toContain('-0');
      expect(chasingPill.hidden).toBe(true);
      expect(codexBtn.title).toContain('0/0');
      expect(codexBtn.title).not.toContain('-0');

      // 3. Symbol, NaN, and 1e25 extremes must never throw or leak scientific notation/Symbol
      const sym = Symbol('hostile');
      expect(() =>
        hud.update(
          {
            ...baseVm,
            phase: 'explore',
            dungeon: {
              ...baseVm.dungeon,
              turn: 1e25,
              chasingCount: 1e25,
            },
            codex: {
              ...baseVm.codex,
              boundSpeciesCount: 1e25,
              totalSpecies: sym as unknown as number,
              completionPct: Number.NaN,
            },
          },
          { isPreview: false },
        ),
      ).not.toThrow();

      expect(turnPill.title).toContain('999999');
      expect(chasingPill.hidden).toBe(false);
      expect(chasingPill.title).toContain('999999');
      expect(codexBtn.title).toContain('999999/0');
      assertCleanPlayerCopy(turnPill.title, 'extreme turnPill');
      assertCleanPlayerCopy(chasingPill.title, 'extreme chasingPill');
      assertCleanPlayerCopy(codexBtn.title, 'extreme codexBtn');

      // 4. [86de321c P2-2 #4] Calling update() after destroy() must not throw or mutate DOM
      hud.destroy();
      activeDom.counters.reset();
      expect(() =>
        hud.update(
          {
            ...baseVm,
            phase: 'battle',
            dungeon: { ...baseVm.dungeon, turn: 12, chasingCount: 3 },
          },
          { isPreview: false },
        ),
      ).not.toThrow();
      expect(
        activeDom.counters.total,
        `post-destroy update writes: ${activeDom.counters.ops.join(', ')}`,
      ).toBe(0);
    } finally {
      hud.destroy();
    }
  });

  it('[a63ecdd9 Part 1 P2-1] survives minimal mock DOM where chasingPill.title starts as undefined and cleans tooltip on 0 -> 2 -> 0 transitions', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    try {
      const baseVm = createPreviewViewModelSource().getSnapshot();
      const chasingPill = activeDom.host.findByClass('nc-chasing-pill')!;
      expect(chasingPill).not.toBeNull();
      Object.defineProperty(chasingPill, 'title', {
        value: undefined,
        writable: true,
        configurable: true,
      });

      expect(() =>
        hud.update(
          { ...baseVm, phase: 'explore', dungeon: { ...baseVm.dungeon, chasingCount: 0 } },
          { isPreview: false },
        ),
      ).not.toThrow();
      expect(chasingPill.hidden).toBe(true);

      hud.update(
        { ...baseVm, phase: 'explore', dungeon: { ...baseVm.dungeon, chasingCount: 2 } },
        { isPreview: false },
      );
      expect(chasingPill.hidden).toBe(false);
      expect(chasingPill.textContent).toBe('▲ 追击 2 只');
      expect(chasingPill.title).toContain('2 处');
      expect(chasingPill.getAttribute('aria-label')).toBe(chasingPill.title);

      hud.update(
        { ...baseVm, phase: 'explore', dungeon: { ...baseVm.dungeon, chasingCount: 0 } },
        { isPreview: false },
      );
      expect(chasingPill.hidden).toBe(true);
      expect(chasingPill.title).toBe('');
      expect(chasingPill.getAttribute('aria-label')).toBeNull();
    } finally {
      hud.destroy();
    }
  });

  it('enforces static redlines and hashMinimapCells/dungeonHasVault adjacency on src/ui/hud.ts', () => {
    const src = fs.readFileSync(path.join(WORKTREE_ROOT, 'src/ui/hud.ts'), 'utf8');
    expect(src).not.toContain('Math.' + 'random');
    expect(src).not.toContain('JSON.stringify');
    expect(src).not.toContain('inner' + 'HTML');
    expect(findForbiddenTerm(src)).toBeNull();
    expect(src).not.toContain('三选一');
    expect(src).not.toContain('地牢');
    expect(src).not.toMatch(SLANG_RE);
    for (const phrase of FALSE_HP_PACT_CLAIMS) {
      expect(src).not.toContain(phrase);
    }
    expect(src).not.toContain('★');
    expect(src).not.toContain('.title.length');
    expect(src).toContain('export function hashMinimapCells(');
    expect(src).toContain('\nfunction dungeonHasVault(');
  });
});

describe('W17: Remaining Topbar & Minimap Hover Clarity + targetBtn aria-label', () => {
  it('formats sim-truthful floor progress tooltips across standard 5F, custom <5F/>5F, and hostile title inputs', () => {
    // 1. Standard 5-floor run (sim: isBossFloor = floor % 3 === 0 || (maxFloors >= 5 && floor === maxFloors))
    const f1 = formatFloorProgressTooltip(1, 5, '残灯外庭');
    expect(f1).toContain('第 1/5 层');
    expect(f1).toContain('残灯外庭');
    expect(f1).toContain('普通层');
    expect(f1).toContain('[E]');
    expect(f1).toContain('3、5');
    expect(f1).toContain('击败或结契镇守');
    expect(f1).not.toContain('本层为镇守层');
    assertCleanPlayerCopy(f1, 'floorTip:1/5');

    const f3 = formatFloorProgressTooltip(3, 5, '蚀骨祭厅');
    expect(f3).toContain('第 3/5 层');
    expect(f3).toContain('蚀骨祭厅');
    expect(f3).toContain('本层为镇守层');
    expect(f3).toContain('击败或结契镇守');
    expect(f3).toContain('[E]');
    expect(f3).not.toContain('通关');
    assertCleanPlayerCopy(f3, 'floorTip:3/5');

    const f4 = formatFloorProgressTooltip(4, 5, '潮蚀长廊');
    expect(f4).toContain('第 4/5 层');
    expect(f4).toContain('普通层');
    expect(f4).not.toContain('本层为镇守层');
    assertCleanPlayerCopy(f4, 'floorTip:4/5');

    const f5 = formatFloorProgressTooltip(5, 5, '终夜玄坛');
    expect(f5).toContain('第 5/5 层');
    expect(f5).toContain('终夜玄坛');
    expect(f5).toContain('本层为镇守层');
    expect(f5).toContain('击败或结契镇守');
    expect(f5).toContain('通关');
    assertCleanPlayerCopy(f5, 'floorTip:5/5');

    // 2. Custom maxFloor < 5 boundaries
    const f1of1 = formatFloorProgressTooltip(1, 1, '');
    expect(f1of1).toContain('第 1/1 层');
    expect(f1of1).toContain('无镇守封阶');
    expect(f1of1).toContain('通关');
    expect(f1of1).not.toContain(' · ');
    expect(f1of1).not.toContain('第 3');
    expect(f1of1).not.toContain('第 5');
    assertCleanPlayerCopy(f1of1, 'floorTip:1/1');

    const f1of2 = formatFloorProgressTooltip(1, 2, '   ');
    expect(f1of2).toContain('第 1/2 层');
    expect(f1of2).toContain('无镇守封阶');
    expect(f1of2).not.toContain(' · ');
    expect(f1of2).not.toContain('通关');
    assertCleanPlayerCopy(f1of2, 'floorTip:1/2');

    const f2of2 = formatFloorProgressTooltip(2, 2, '双层终厅');
    expect(f2of2).toContain('第 2/2 层');
    expect(f2of2).toContain('无镇守封阶');
    expect(f2of2).toContain('通关');
    assertCleanPlayerCopy(f2of2, 'floorTip:2/2');

    const f1of3 = formatFloorProgressTooltip(1, 3, '外廊');
    expect(f1of3).toContain('第 3 层');
    expect(f1of3).not.toContain('3、5');
    assertCleanPlayerCopy(f1of3, 'floorTip:1/3');

    const f3of3 = formatFloorProgressTooltip(3, 3, '三层镇殿');
    expect(f3of3).toContain('本层为镇守层');
    expect(f3of3).toContain('通关');
    assertCleanPlayerCopy(f3of3, 'floorTip:3/3');

    // Sim truth: when maxFloor === 4 (< 5), floor 4 is NOT a boss floor!
    const f4of4 = formatFloorProgressTooltip(4, 4, '四层终廊');
    expect(f4of4).toContain('第 4/4 层');
    expect(f4of4).toContain('普通层');
    expect(f4of4).toContain('通关');
    expect(f4of4).not.toContain('本层为镇守层');
    assertCleanPlayerCopy(f4of4, 'floorTip:4/4');

    // 3. Custom maxFloor > 5 boundaries
    const f1of6 = formatFloorProgressTooltip(1, 6, '深庭');
    expect(f1of6).toContain('每 3 层');
    expect(f1of6).not.toContain('及第 6 层');
    assertCleanPlayerCopy(f1of6, 'floorTip:1/6');

    const f1of7 = formatFloorProgressTooltip(1, 7, '深庭');
    expect(f1of7).toContain('每 3 层及第 7 层');
    assertCleanPlayerCopy(f1of7, 'floorTip:1/7');

    const f7of7 = formatFloorProgressTooltip(7, 7, '七层终坛');
    expect(f7of7).toContain('本层为镇守层');
    expect(f7of7).toContain('通关');
    assertCleanPlayerCopy(f7of7, 'floorTip:7/7');

    // 4. Control chars, overly long titles, and hostile inputs
    const dirty = formatFloorProgressTooltip(2, 5, '残灯\u0000外\n庭\u001f\u007f');
    expect(dirty).toContain('残灯 外 庭');
    assertCleanPlayerCopy(dirty, 'floorTip:control-chars');

    const longTitle = '极长层名测试一二三四五六七八九十甲乙丙丁戊己庚辛壬癸子丑寅卯';
    const truncated = formatFloorProgressTooltip(1, 5, longTitle);
    expect(truncated).toContain('…');
    expect(truncated).not.toContain('子丑寅卯');
    assertCleanPlayerCopy(truncated, 'floorTip:long-title');

    const hostile = formatFloorProgressTooltip(
      Number.NaN,
      1e25,
      Symbol('bad') as unknown as string,
    );
    expect(hostile).toContain('第 1/999999 层');
    assertCleanPlayerCopy(hostile, 'floorTip:hostile');
  });

  it('wires mount defaults, dynamic updates, cleanup, and 0 steady-frame DOM writes for floorBadge, floorTitle, seedPill, saveBtn, previewBadge, muteBtn, minimapCoord, and targetBtn', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onCycleTarget: () => {},
    });
    try {
      const floorBadge = activeDom.host.findByClass('nc-floor-badge')!;
      const floorTitle = activeDom.host.findByClass('nc-floor-title')!;
      const seedPill = activeDom.host.findByClass('nc-seed-pill')!;
      const saveBtn = activeDom.host.findByClass('nc-save-pill')!;
      const previewBadge = activeDom.host.findByClass('nc-preview-badge')!;
      const muteBtn = activeDom.host
        .findAllByClass('nc-btn')
        .find((el) => el.textContent.includes('[M]'))!;
      const minimapCoord = activeDom.host.findByClass('nc-minimap-coord')!;
      const targetBtn = activeDom.host.findByClass('nc-battle-action-btn--target')!;

      expect(floorBadge).not.toBeNull();
      expect(floorTitle).not.toBeNull();
      expect(seedPill).not.toBeNull();
      expect(saveBtn).not.toBeNull();
      expect(previewBadge).not.toBeNull();
      expect(muteBtn).toBeDefined();
      expect(minimapCoord).not.toBeNull();
      expect(targetBtn).not.toBeNull();

      // 1. Mount defaults
      expect(floorBadge.title).toBe(formatFloorProgressTooltip(1, 5, ''));
      expect(floorBadge.getAttribute('aria-label')).toBe(floorBadge.title);
      expect(floorTitle.title).toBe(floorBadge.title);
      expect(floorTitle.getAttribute('aria-label')).toBe(floorTitle.title);
      assertCleanPlayerCopy(floorBadge.title, 'mount:floorBadge');

      expect(previewBadge.title).toContain('只读预览态');
      expect(previewBadge.title).toContain('不改写正式本地存档');
      expect(previewBadge.getAttribute('aria-label')).toBe(previewBadge.title);
      assertCleanPlayerCopy(previewBadge.title, 'mount:previewBadge');

      expect(muteBtn.title).toBe('当前已开启音效；点击或按 [M] 静音');
      expect(muteBtn.getAttribute('aria-label')).toBe(muteBtn.title);
      assertCleanPlayerCopy(muteBtn.title, 'mount:muteBtn');

      expect(minimapCoord.title).toContain('(0, 0)');
      expect(minimapCoord.title).toContain('方格坐标');
      expect(minimapCoord.title).toContain('侦察');
      expect(minimapCoord.getAttribute('aria-label')).toBe(minimapCoord.title);
      assertCleanPlayerCopy(minimapCoord.title, 'mount:minimapCoord');

      // 2. Live explore update (floor 3/5, seed present, normal save, muted, coord updated)
      const baseExploreVm = createPreviewViewModelSource('dungeon').getSnapshot();
      const liveExploreVm: UiViewModel = {
        ...baseExploreVm,
        phase: 'explore',
        battle: null,
        seedLabel: '种子 · 20261212',
        saveStatusLabel: '✓ 进度已保存',
        saveNotice: null,
        audioMuted: true,
        dungeon: {
          ...baseExploreVm.dungeon,
          floor: 3,
          maxFloor: 5,
          floorTitle: '蚀骨祭厅',
          playerX: 4,
          playerY: 7,
          exploredPct: 45,
          floorTelemetry: undefined,
        },
      };
      hud.update(liveExploreVm, { isPreview: false });

      const expectedF3Tip = formatFloorProgressTooltip(3, 5, '蚀骨祭厅');
      expect(floorBadge.title).toBe(expectedF3Tip);
      expect(floorBadge.getAttribute('aria-label')).toBe(expectedF3Tip);
      expect(floorTitle.title).toBe(expectedF3Tip);
      expect(floorTitle.getAttribute('aria-label')).toBe(expectedF3Tip);

      expect(seedPill.hidden).toBe(false);
      expect(seedPill.title).toContain('种子 · 20261212');
      expect(seedPill.title).toContain('?seed=');
      expect(seedPill.title).toContain('不改写正式本地存档');
      expect(seedPill.getAttribute('aria-label')).toBe(seedPill.title);
      assertCleanPlayerCopy(seedPill.title, 'explore:seedPill');

      expect(saveBtn.hidden).toBe(false);
      expect(saveBtn.classList.contains('nc-save-pill--warn')).toBe(false);
      expect(saveBtn.title).toContain('自动保存');
      expect(saveBtn.title).toContain('点击');
      expect(saveBtn.getAttribute('aria-label')).toBe(saveBtn.title);
      assertCleanPlayerCopy(saveBtn.title, 'explore:saveBtn-normal');

      expect(muteBtn.title).toBe('当前已静音；点击或按 [M] 恢复音效');
      expect(muteBtn.getAttribute('aria-label')).toBe(muteBtn.title);
      assertCleanPlayerCopy(muteBtn.title, 'explore:muteBtn-muted');

      expect(minimapCoord.textContent).toBe('(4, 7) · 45%');
      expect(minimapCoord.title).toContain('(4, 7)');
      expect(minimapCoord.title).toContain('45%');
      expect(minimapCoord.title).toContain('侦察');
      expect(minimapCoord.getAttribute('aria-label')).toBe(minimapCoord.title);
      assertCleanPlayerCopy(minimapCoord.title, 'explore:minimapCoord-pct');

      // Steady explore frame -> strictly 0 DOM mutations
      activeDom.counters.reset();
      hud.update(liveExploreVm, { isPreview: false });
      expect(
        activeDom.counters.total,
        `steady W17 explore writes: ${activeDom.counters.ops.join(', ')}`,
      ).toBe(0);

      // 3. Warn save state, unmuted audio, floorTelemetry-present coord, seedPill cleared
      const warnVm: UiViewModel = {
        ...liveExploreVm,
        seedLabel: '',
        saveStatusLabel: '⚠ 存储异常',
        saveNotice: { tone: 'warn', text: '▲ 本地存储不可用 · 进度仅暂存内存' },
        audioMuted: false,
        dungeon: {
          ...liveExploreVm.dungeon,
          floor: 5,
          maxFloor: 5,
          floorTitle: '终夜玄坛',
          playerX: 9,
          playerY: 2,
          floorTelemetry: {
            exploredPct: 80,
            remainingRoamers: 2,
            discoveredUnclaimedRelics: 0,
            discoveredUnclaimedSanctuaries: 0,
            stairsStatus: 'locked_boss',
            stairsLabel: '镇守封阶',
          },
        },
      };
      hud.update(warnVm, { isPreview: false });

      expect(seedPill.hidden).toBe(true);
      expect(seedPill.title).toBe('');
      expect(seedPill.getAttribute('aria-label')).toBeNull();

      expect(saveBtn.hidden).toBe(false);
      expect(saveBtn.textContent).toBe('▲ 存储异常');
      expect(saveBtn.classList.contains('nc-save-pill--warn')).toBe(true);
      expect(saveBtn.title).toContain('本地存储');
      expect(saveBtn.title).toContain('[H]');
      expect(saveBtn.title).toContain('备份');
      expect(saveBtn.getAttribute('aria-label')).toBe(saveBtn.title);
      assertCleanPlayerCopy(saveBtn.title, 'explore:saveBtn-warn');

      expect(muteBtn.title).toBe('当前已开启音效；点击或按 [M] 静音');
      expect(muteBtn.getAttribute('aria-label')).toBe(muteBtn.title);

      expect(minimapCoord.textContent).toBe('(9, 2)');
      expect(minimapCoord.title).toContain('(9, 2)');
      expect(minimapCoord.title).not.toContain('45%');
      expect(minimapCoord.getAttribute('aria-label')).toBe(minimapCoord.title);
      assertCleanPlayerCopy(minimapCoord.title, 'explore:minimapCoord-telemetry');

      // 4. Preview mode hides saveBtn (cleaning title & restoring default aria-label) and reveals previewBadge
      hud.update(warnVm, { isPreview: true });
      expect(previewBadge.hidden).toBe(false);
      expect(previewBadge.title).toContain('只读预览态');
      expect(previewBadge.getAttribute('aria-label')).toBe(previewBadge.title);
      expect(saveBtn.hidden).toBe(true);
      expect(saveBtn.title).toBe('');
      expect(saveBtn.getAttribute('aria-label')).toBe('立即确认保存本地进度');

      activeDom.counters.reset();
      hud.update(warnVm, { isPreview: true });
      expect(
        activeDom.counters.total,
        `steady W17 preview writes: ${activeDom.counters.ops.join(', ')}`,
      ).toBe(0);

      // 5. Battle with >=2 living foes: targetBtn syncs aria-label === title and incurs 0 steady writes
      const baseBattleVm = createPreviewViewModelSource('battle').getSnapshot();
      const battleTwoFoesVm: UiViewModel = {
        ...baseBattleVm,
        phase: 'battle',
        battle: {
          ...baseBattleVm.battle!,
          livingFoeCount: 2,
          selectedTargetName: '苔蚀兽',
          selectedTargetRow: 'back',
        },
      };
      hud.update(battleTwoFoesVm, { isPreview: false });
      expect(targetBtn.hidden).toBe(false);
      expect(targetBtn.title).toBe(
        '按 [Tab] 或 [Q] 切换攻击与结契目标（后排目标单攻受 60%、群攻受 85%、越排技受 100% 伤害；[P] 对当前选中目标结契）',
      );
      expect(targetBtn.getAttribute('aria-label')).toBe(targetBtn.title);
      assertCleanPlayerCopy(targetBtn.title, 'battle:targetBtn');

      activeDom.counters.reset();
      hud.update(battleTwoFoesVm, { isPreview: false });
      expect(
        activeDom.counters.total,
        `steady W17 battle writes: ${activeDom.counters.ops.join(', ')}`,
      ).toBe(0);
    } finally {
      hud.destroy();
    }
  });

  it('survives minimal mock DOM with undefined .title, prototype inheritance, Symbol/NaN/1e25/control chars, and destroy() reset', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onCycleTarget: () => {},
    });
    try {
      const floorBadge = activeDom.host.findByClass('nc-floor-badge')!;
      const floorTitle = activeDom.host.findByClass('nc-floor-title')!;
      const seedPill = activeDom.host.findByClass('nc-seed-pill')!;
      const saveBtn = activeDom.host.findByClass('nc-save-pill')!;
      const previewBadge = activeDom.host.findByClass('nc-preview-badge')!;
      const muteBtn = activeDom.host
        .findAllByClass('nc-btn')
        .find((el) => el.textContent.includes('[M]'))!;
      const minimapCoord = activeDom.host.findByClass('nc-minimap-coord')!;
      const targetBtn = activeDom.host.findByClass('nc-battle-action-btn--target')!;

      // Force `.title === undefined` on every W17 element to simulate minimal mock DOM
      for (const el of [
        floorBadge,
        floorTitle,
        seedPill,
        saveBtn,
        previewBadge,
        muteBtn,
        minimapCoord,
        targetBtn,
      ]) {
        Object.defineProperty(el, 'title', {
          value: undefined,
          writable: true,
          configurable: true,
        });
      }

      const baseVm = createPreviewViewModelSource('dungeon').getSnapshot();

      // 1. Initial hidden transitions for seedPill & saveBtn must never throw or touch `.title.length`
      expect(() =>
        hud.update(
          {
            ...baseVm,
            phase: 'explore',
            battle: null,
            seedLabel: '',
            saveStatusLabel: undefined,
            saveNotice: null,
          },
          { isPreview: false },
        ),
      ).not.toThrow();
      expect(seedPill.hidden).toBe(true);
      expect(saveBtn.hidden).toBe(true);

      // 2. Hidden -> shown -> hidden transitions clean up properly
      hud.update(
        {
          ...baseVm,
          phase: 'explore',
          battle: null,
          seedLabel: '种子 · 987654\u0007\n',
          saveStatusLabel: '✓ 进度已保存',
          saveNotice: null,
          audioMuted: true,
        },
        { isPreview: false },
      );
      expect(seedPill.hidden).toBe(false);
      expect(seedPill.title).toContain('种子 · 987654');
      expect(seedPill.getAttribute('aria-label')).toBe(seedPill.title);
      assertCleanPlayerCopy(seedPill.title, 'minimal-mock:seedPill');

      expect(saveBtn.hidden).toBe(false);
      expect(saveBtn.title).toContain('自动保存');
      expect(saveBtn.getAttribute('aria-label')).toBe(saveBtn.title);

      hud.update(
        {
          ...baseVm,
          phase: 'explore',
          battle: null,
          seedLabel: '   ',
          saveStatusLabel: '',
          saveNotice: null,
          audioMuted: false,
        },
        { isPreview: false },
      );
      expect(seedPill.hidden).toBe(true);
      expect(seedPill.title).toBe('');
      expect(seedPill.getAttribute('aria-label')).toBeNull();
      expect(saveBtn.hidden).toBe(true);
      expect(saveBtn.title).toBe('');
      expect(saveBtn.getAttribute('aria-label')).toBe('立即确认保存本地进度');

      // 3. Prototype-inherited topbar/minimap fields must be ignored
      const protoDungeon = Object.create({
        floor: 4,
        maxFloor: 5,
        floorTitle: '原型篡改层',
        playerX: 88,
        playerY: 99,
        exploredPct: 77,
      }) as Record<string, unknown>;
      protoDungeon.cells = [];
      protoDungeon.width = 0;
      protoDungeon.height = 0;

      const protoVm = Object.create({
        seedLabel: '种子 · 原型注入',
        saveStatusLabel: '▲ 原型存档',
        saveNotice: { tone: 'warn', text: '原型告警' },
        audioMuted: true,
      }) as Record<string, unknown>;
      protoVm.phase = 'explore';
      protoVm.dungeon = protoDungeon;
      protoVm.codex = { boundSpeciesCount: 0, totalSpecies: 0, completionPct: 0, entries: [] };
      protoVm.party = [];
      protoVm.relics = [];
      protoVm.battle = null;

      hud.update(protoVm as unknown as UiViewModel, { isPreview: false });
      expect(floorBadge.title).toContain('第 1/1 层');
      expect(floorBadge.title).not.toContain('原型篡改层');
      expect(seedPill.hidden).toBe(true);
      expect(saveBtn.hidden).toBe(true);
      expect(muteBtn.title).toBe('当前已开启音效；点击或按 [M] 静音');
      expect(minimapCoord.title).toContain('(0, 0)');
      expect(minimapCoord.title).not.toContain('88');
      expect(minimapCoord.title).not.toContain('77%');

      // 4. Symbol / NaN / 1e25 / control-char extremes must never throw or leak unsafe text
      const sym = Symbol('w17_hostile');
      expect(() =>
        hud.update(
          {
            ...baseVm,
            phase: 'explore',
            battle: null,
            seedLabel: '种子\u0000·' + '极长'.repeat(40),
            saveStatusLabel: sym as unknown as string,
            audioMuted: sym as unknown as boolean,
            dungeon: {
              ...baseVm.dungeon,
              floor: 1e25,
              maxFloor: Number.NaN,
              floorTitle: '控制\u0001字符\n' + '长名'.repeat(30),
              playerX: 1e25,
              playerY: Number.NaN,
              exploredPct: 1e25,
              floorTelemetry: undefined,
            },
          },
          { isPreview: false },
        ),
      ).not.toThrow();

      expect(floorBadge.title).toContain('第 999999/1 层');
      expect(floorBadge.title).toContain('…');
      assertCleanPlayerCopy(floorBadge.title, 'extreme:floorBadge');
      expect(seedPill.hidden).toBe(false);
      expect(seedPill.title).toContain('…');
      assertCleanPlayerCopy(seedPill.title, 'extreme:seedPill');
      expect(minimapCoord.title).toContain('(999999, 0)');
      expect(minimapCoord.title).toContain('100%');
      assertCleanPlayerCopy(minimapCoord.title, 'extreme:minimapCoord');

      // 5. Minimal mock targetBtn sets both title and aria-label cleanly
      const battleVm = createPreviewViewModelSource('battle').getSnapshot();
      expect(() =>
        hud.update(
          {
            ...battleVm,
            phase: 'battle',
            battle: {
              ...battleVm.battle!,
              livingFoeCount: 2,
              selectedTargetName: '碑印兽',
              selectedTargetRow: 'front',
            },
          },
          { isPreview: false },
        ),
      ).not.toThrow();
      expect(targetBtn.hidden).toBe(false);
      expect(targetBtn.getAttribute('aria-label')).toBe(targetBtn.title);

      // 6. destroy() resets state cleanly and post-destroy update() incurs 0 writes
      hud.destroy();
      activeDom.counters.reset();
      expect(() =>
        hud.update(
          {
            ...baseVm,
            phase: 'explore',
            seedLabel: '种子 · 1',
            saveStatusLabel: '✓ 进度已保存',
            audioMuted: true,
          },
          { isPreview: false },
        ),
      ).not.toThrow();
      expect(
        activeDom.counters.total,
        `post-destroy W17 writes: ${activeDom.counters.ops.join(', ')}`,
      ).toBe(0);
    } finally {
      hud.destroy();
    }
  });

  it('[d47222b2 P2-2] survives missing removeAttribute on seedPill/chasingPill and detects leading-whitespace ⚠ saveStatusLabel as warn state', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    try {
      const baseVm = createPreviewViewModelSource().getSnapshot();
      const seedPill = activeDom.host.findByClass('nc-seed-pill')!;
      const chasingPill = activeDom.host.findByClass('nc-chasing-pill')!;
      const saveBtn = activeDom.host.findByClass('nc-save-pill')!;

      // 1. Missing removeAttribute on seedPill and chasingPill must not throw when transitioning visible -> hidden
      Object.defineProperty(seedPill, 'removeAttribute', {
        value: undefined,
        writable: true,
        configurable: true,
      });
      Object.defineProperty(chasingPill, 'removeAttribute', {
        value: undefined,
        writable: true,
        configurable: true,
      });

      hud.update(
        {
          ...baseVm,
          phase: 'explore',
          seedLabel: '种子 · 1',
          dungeon: { ...baseVm.dungeon, chasingCount: 2 },
        },
        { isPreview: false },
      );
      expect(seedPill.hidden).toBe(false);
      expect(chasingPill.hidden).toBe(false);

      expect(() =>
        hud.update(
          {
            ...baseVm,
            phase: 'explore',
            seedLabel: '',
            dungeon: { ...baseVm.dungeon, chasingCount: 0 },
          },
          { isPreview: false },
        ),
      ).not.toThrow();
      expect(seedPill.hidden).toBe(true);
      expect(seedPill.title).toBe('');
      expect(chasingPill.hidden).toBe(true);
      expect(chasingPill.title).toBe('');

      // 2. Leading-whitespace ⚠ saveStatusLabel with null saveNotice must normalize to ▲ and trigger warn class & tooltip
      hud.update(
        {
          ...baseVm,
          phase: 'explore',
          saveStatusLabel: '  ⚠ 存储异常  ',
          saveNotice: null,
        },
        { isPreview: false },
      );
      expect(saveBtn.hidden).toBe(false);
      expect(saveBtn.textContent).toBe('▲ 存储异常');
      expect(saveBtn.className).toContain('nc-save-pill--warn');
      expect(saveBtn.title).toContain('异常');
      assertCleanPlayerCopy(saveBtn.title, 'd47222b2 P2-2 padded warn saveBtn');
    } finally {
      hud.destroy();
    }
  });

  it('[0c3837ef P1-1 / P2-2] survives full-tree minimal mock DOM (no classList/removeAttribute/replaceChildren/remove/style/contains/getContext/blur & no global DOM constructors) across explore, battle, click/pointer events, and destroy', () => {
    const GLOBAL_KEYS = [
      'document',
      'window',
      'HTMLElement',
      'Element',
      'HTMLButtonElement',
      'Node',
      'HTMLCanvasElement',
    ] as const;
    const saved = new Map<string, PropertyDescriptor | undefined>();
    for (const key of GLOBAL_KEYS) {
      saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    }

    interface MinimalEl {
      readonly tagName: string;
      id: string;
      type: string;
      tabIndex: number;
      hidden: boolean;
      disabled: boolean;
      className: string;
      textContent: string;
      width: number;
      height: number;
      title?: string;
      parentNode: MinimalEl | null;
      readonly dataset: Record<string, string | undefined>;
      readonly attributes: Map<string, string>;
      readonly children: MinimalEl[];
      readonly listeners: Array<{ type: string; fn: (e: unknown) => void }>;
      appendChild(child: MinimalEl): MinimalEl;
      removeChild(child: MinimalEl): MinimalEl;
      setAttribute(name: string, val: string): void;
      getAttribute(name: string): string | null;
      addEventListener(type: string, fn: (e: unknown) => void): void;
      removeEventListener(type: string, fn: (e: unknown) => void): void;
      closest(selector: string): MinimalEl | null;
      findByClass(cls: string): MinimalEl | null;
    }

    const createMinEl = (tag: string): MinimalEl => {
      const el: MinimalEl = {
        tagName: tag.toUpperCase(),
        id: '',
        type: '',
        tabIndex: -1,
        hidden: false,
        disabled: false,
        className: '',
        textContent: '',
        width: 0,
        height: 0,
        parentNode: null,
        dataset: {},
        attributes: new Map(),
        children: [],
        listeners: [],
        appendChild(child: MinimalEl): MinimalEl {
          if (child.parentNode && child.parentNode !== el) {
            child.parentNode.removeChild(child);
          }
          child.parentNode = el;
          el.children.push(child);
          return child;
        },
        removeChild(child: MinimalEl): MinimalEl {
          const idx = el.children.indexOf(child);
          if (idx >= 0) {
            el.children.splice(idx, 1);
            child.parentNode = null;
          }
          return child;
        },
        setAttribute(name: string, val: string): void {
          el.attributes.set(name, String(val));
        },
        getAttribute(name: string): string | null {
          return el.attributes.get(name) ?? null;
        },
        addEventListener(type: string, fn: (e: unknown) => void): void {
          el.listeners.push({ type, fn });
        },
        removeEventListener(type: string, fn: (e: unknown) => void): void {
          const idx = el.listeners.findIndex((l) => l.type === type && l.fn === fn);
          if (idx >= 0) {
            el.listeners.splice(idx, 1);
          }
        },
        closest(selector: string): MinimalEl | null {
          const cls = selector.startsWith('.') ? selector.slice(1) : null;
          let cur: MinimalEl | null = el;
          while (cur) {
            if (cls && cur.className.split(/\s+/).includes(cls)) {
              return cur;
            }
            cur = cur.parentNode;
          }
          return null;
        },
        findByClass(cls: string): MinimalEl | null {
          if (el.className.split(/\s+/).includes(cls)) {
            return el;
          }
          for (const child of el.children) {
            const found = child.findByClass(cls);
            if (found) return found;
          }
          return null;
        },
      };
      return el;
    };

    try {
      const host = createMinEl('div');
      Object.defineProperty(globalThis, 'document', {
        value: {
          activeElement: null,
          createElement: (tag: string) => createMinEl(tag),
          addEventListener() {},
          removeEventListener() {},
        },
        configurable: true,
        writable: true,
      });
      for (const k of ['window', 'HTMLElement', 'Element', 'HTMLButtonElement', 'Node', 'HTMLCanvasElement'] as const) {
        Object.defineProperty(globalThis, k, { value: undefined, configurable: true, writable: true });
      }

      const hud = mountHud(host as unknown as HTMLElement);
      const baseVm = createPreviewViewModelSource().getSnapshot();
      const exploreVm: UiViewModel = {
        ...baseVm,
        phase: 'explore',
        seedLabel: '种子 · 42',
        saveStatusLabel: '已自动保存',
        dungeon: { ...baseVm.dungeon, chasingCount: 2 },
      };
      const battleVm: UiViewModel = {
        ...baseVm,
        phase: 'battle',
        battle:
          baseVm.battle && baseVm.battle.binding
            ? {
                ...baseVm.battle,
                binding: {
                  ...baseVm.battle.binding,
                  enrageStacks: 2,
                  attemptsRemaining: 0,
                  maxAttempts: 3,
                },
              }
            : baseVm.battle,
      };

      expect(() => hud.update(exploreVm, { isPreview: false, motionMode: 'reduced' })).not.toThrow();
      expect(() => hud.update(battleVm, { isPreview: false, battleHudAlpha: 0.5 })).not.toThrow();
      expect(() => hud.update(battleVm, { isPreview: false, battleHudAlpha: 1 })).not.toThrow();

      // Trigger button clicks & hover/pointer handlers under undefined global constructors + no blur/contains
      const codexBtn = host.findByClass('nc-codex-btn');
      const relicPanel = host.findByClass('nc-relic-panel');
      const partyStrip = host.findByClass('nc-party-strip');
      expect(() => {
        for (const l of codexBtn?.listeners ?? []) {
          if (l.type === 'click') l.fn({ target: codexBtn });
        }
        for (const l of relicPanel?.listeners ?? []) {
          if (l.type === 'click' || l.type === 'mouseout' || l.type === 'focusout') {
            l.fn({ target: relicPanel, relatedTarget: host });
          }
        }
        for (const l of partyStrip?.listeners ?? []) {
          if (l.type === 'click' || l.type === 'mouseover' || l.type === 'mouseout') {
            l.fn({ target: partyStrip, relatedTarget: host });
          }
        }
      }).not.toThrow();

      expect(() =>
        hud.update(
          {
            ...exploreVm,
            seedLabel: '',
            dungeon: { ...exploreVm.dungeon, chasingCount: 0 },
          },
          { isPreview: false, motionMode: 'full' },
        ),
      ).not.toThrow();
      expect(() => hud.destroy()).not.toThrow();
      expect(host.children.length).toBe(0);
    } finally {
      for (const [key, desc] of saved) {
        if (desc === undefined) {
          delete (globalThis as Record<string, unknown>)[key];
        } else {
          Object.defineProperty(globalThis, key, desc);
        }
      }
    }
  });

  it('[313fcf15 P1-2 / P2-2] survives minimal mock DOM lacking BOTH setAttribute and closest (with parentElement present) across mount, battle pointer/focus handlers, and destroy', () => {
    const GLOBAL_KEYS = [
      'document',
      'window',
      'HTMLElement',
      'Element',
      'HTMLButtonElement',
      'Node',
      'HTMLCanvasElement',
    ] as const;
    const saved = new Map<string, PropertyDescriptor | undefined>();
    for (const key of GLOBAL_KEYS) {
      saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    }

    interface BareEl {
      readonly tagName: string;
      id: string;
      type: string;
      tabIndex: number;
      hidden: boolean;
      disabled: boolean;
      className: string;
      textContent: string;
      width: number;
      height: number;
      parentNode: BareEl | null;
      parentElement: BareEl | null;
      readonly dataset: Record<string, string | undefined>;
      readonly children: BareEl[];
      readonly listeners: Array<{ type: string; fn: (e: unknown) => void }>;
      appendChild(child: BareEl): BareEl;
      removeChild(child: BareEl): BareEl;
      addEventListener(type: string, fn: (e: unknown) => void): void;
      removeEventListener(type: string, fn: (e: unknown) => void): void;
      findByClass(cls: string): BareEl | null;
    }

    const createBareEl = (tag: string): BareEl => {
      const el: BareEl = {
        tagName: tag.toUpperCase(),
        id: '',
        type: '',
        tabIndex: -1,
        hidden: false,
        disabled: false,
        className: '',
        textContent: '',
        width: 0,
        height: 0,
        parentNode: null,
        parentElement: null,
        dataset: {},
        children: [],
        listeners: [],
        appendChild(child: BareEl): BareEl {
          if (child.parentNode && child.parentNode !== el) {
            child.parentNode.removeChild(child);
          }
          child.parentNode = el;
          child.parentElement = el;
          el.children.push(child);
          return child;
        },
        removeChild(child: BareEl): BareEl {
          const idx = el.children.indexOf(child);
          if (idx >= 0) {
            el.children.splice(idx, 1);
            child.parentNode = null;
            child.parentElement = null;
          }
          return child;
        },
        addEventListener(type: string, fn: (e: unknown) => void): void {
          el.listeners.push({ type, fn });
        },
        removeEventListener(type: string, fn: (e: unknown) => void): void {
          const idx = el.listeners.findIndex((l) => l.type === type && l.fn === fn);
          if (idx >= 0) el.listeners.splice(idx, 1);
        },
        findByClass(cls: string): BareEl | null {
          if (el.className.split(/\s+/).includes(cls)) return el;
          for (const c of el.children) {
            const f = c.findByClass(cls);
            if (f) return f;
          }
          return null;
        },
      };
      return el;
    };

    try {
      const host = createBareEl('div');
      Object.defineProperty(globalThis, 'document', {
        value: {
          activeElement: null,
          createElement: (tag: string) => createBareEl(tag),
          addEventListener() {},
          removeEventListener() {},
        },
        configurable: true,
        writable: true,
      });
      for (const k of ['window', 'HTMLElement', 'Element', 'HTMLButtonElement', 'Node', 'HTMLCanvasElement'] as const) {
        Object.defineProperty(globalThis, k, { value: undefined, configurable: true, writable: true });
      }

      const hud = mountHud(host as unknown as HTMLElement);
      const baseVm = createPreviewViewModelSource().getSnapshot();
      expect(() => hud.update({ ...baseVm, phase: 'battle' }, { isPreview: false })).not.toThrow();

      // [P1-2] Dispatch mouseover/focusin on battleActions & partyStrip with child having parentElement but NO .closest
      const battleActions = host.findByClass('nc-battle-actions')!;
      const partyStrip = host.findByClass('nc-party-strip')!;
      const skillChild = battleActions.children[0] ?? createBareEl('button');
      if (!skillChild.parentElement) battleActions.appendChild(skillChild);
      const partyChild = partyStrip.children[0] ?? createBareEl('button');
      if (!partyChild.parentElement) partyStrip.appendChild(partyChild);

      expect(() => {
        for (const l of battleActions.listeners) {
          if (l.type === 'mouseover' || l.type === 'mouseout' || l.type === 'focusin' || l.type === 'focusout') {
            l.fn({ target: skillChild, relatedTarget: host });
          }
        }
        for (const l of partyStrip.listeners) {
          if (l.type === 'mouseover' || l.type === 'mouseout' || l.type === 'focusin' || l.type === 'focusout') {
            l.fn({ target: partyChild, relatedTarget: host });
          }
        }
      }).not.toThrow();

      expect(() => hud.destroy()).not.toThrow();
      expect(host.children.length).toBe(0);
    } finally {
      for (const [key, desc] of saved) {
        if (desc === undefined) {
          delete (globalThis as Record<string, unknown>)[key];
        } else {
          Object.defineProperty(globalThis, key, desc);
        }
      }
    }
  });

  it('[e96b584e B-P2-2] survives custom globalThis.Element stub lacking .closest when battleActions/partyStrip/relicList receive pointer events', () => {
    const GLOBAL_KEYS = ['document', 'window', 'Element', 'HTMLElement', 'HTMLButtonElement', 'Node'] as const;
    const saved = new Map<string, PropertyDescriptor | undefined>();
    for (const key of GLOBAL_KEYS) {
      saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    }

    class FakeElementNoClosest {
      public readonly tagName: string;
      public id = '';
      public type = '';
      public tabIndex = -1;
      public hidden = false;
      public disabled = false;
      public className = '';
      public textContent = '';
      public width = 0;
      public height = 0;
      public parentNode: FakeElementNoClosest | null = null;
      public readonly dataset: Record<string, string | undefined> = {};
      public readonly children: FakeElementNoClosest[] = [];
      public readonly listeners: Array<{ type: string; fn: (e: unknown) => void }> = [];
      constructor(tag = 'DIV') {
        this.tagName = tag.toUpperCase();
      }
      public appendChild(child: FakeElementNoClosest): FakeElementNoClosest {
        if (child.parentNode && child.parentNode !== this) {
          child.parentNode.removeChild(child);
        }
        child.parentNode = this;
        this.children.push(child);
        return child;
      }
      public removeChild(child: FakeElementNoClosest): FakeElementNoClosest {
        const idx = this.children.indexOf(child);
        if (idx >= 0) {
          this.children.splice(idx, 1);
          child.parentNode = null;
        }
        return child;
      }
      public addEventListener(type: string, fn: (e: unknown) => void): void {
        this.listeners.push({ type, fn });
      }
      public removeEventListener(type: string, fn: (e: unknown) => void): void {
        const idx = this.listeners.findIndex((l) => l.type === type && l.fn === fn);
        if (idx >= 0) this.listeners.splice(idx, 1);
      }
      public findByClass(cls: string): FakeElementNoClosest | null {
        if (this.className.split(/\s+/).includes(cls)) return this;
        for (const c of this.children) {
          const found = c.findByClass(cls);
          if (found) return found;
        }
        return null;
      }
    }

    try {
      const host = new FakeElementNoClosest('div');
      Object.defineProperty(globalThis, 'document', {
        value: {
          activeElement: null,
          createElement: (tag: string) => new FakeElementNoClosest(tag),
          addEventListener() {},
          removeEventListener() {},
        },
        configurable: true,
        writable: true,
      });
      Object.defineProperty(globalThis, 'window', { value: undefined, configurable: true, writable: true });
      Object.defineProperty(globalThis, 'Element', { value: FakeElementNoClosest, configurable: true, writable: true });
      Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElementNoClosest, configurable: true, writable: true });
      Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeElementNoClosest, configurable: true, writable: true });
      Object.defineProperty(globalThis, 'Node', { value: FakeElementNoClosest, configurable: true, writable: true });

      const hud = mountHud(host as unknown as HTMLElement);
      try {
        const baseVm = createPreviewViewModelSource().getSnapshot();
        hud.update({ ...baseVm, phase: 'battle' }, { isPreview: false });

        const battleActions = host.findByClass('nc-battle-actions')!;
        const partyStrip = host.findByClass('nc-party-strip')!;
        const relicList = host.findByClass('nc-relic-list')!;
        const stubTarget = new FakeElementNoClosest('button');

        expect(() => {
          for (const el of [battleActions, partyStrip, relicList]) {
            for (const l of el.listeners) {
              if (l.type === 'mouseover' || l.type === 'click' || l.type === 'focusin') {
                l.fn({ target: stubTarget, relatedTarget: stubTarget });
              }
            }
          }
        }).not.toThrow();
      } finally {
        hud.destroy();
      }
    } finally {
      for (const [key, desc] of saved) {
        if (desc === undefined) {
          delete (globalThis as Record<string, unknown>)[key];
        } else {
          Object.defineProperty(globalThis, key, desc);
        }
      }
    }
  });
});
