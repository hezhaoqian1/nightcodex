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
import { mountHud } from '../src/ui/hud';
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
    const activeDom = installFakeDom();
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
    expect(src).toContain('export function hashMinimapCells(');
    expect(src).toContain('\nfunction dungeonHasVault(');
  });
});
