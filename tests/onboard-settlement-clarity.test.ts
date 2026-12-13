/**
 * W9 Settlement Overlay Clarity & Hardening Suite (`src/ui/settlementOverlay.ts`):
 * - Contextual defeat/victory subtitle clarity (BaseCamp vs legacy/preview)
 * - Real `createRun + projectRunStateToViewModel` gameover & victory integration
 * - Bounded sparse-array (1e7) + `Array.prototype[0]` pollution immunity
 * - Extreme numeric upper caps (`1e25`, `NaN`, `±Infinity`, negative)
 * - Prototype-inheritance (`Object.create`) & `Symbol` crash immunity
 * - Control-char (`\u001f`/`\u001e`/`\u001d`) signature collision resistance & 0 DOM writes on repeat update
 * - Static Nightcodex copy/determinism redlines
 */

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { createRun, type RunState } from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import {
  formatBaseCampBtnTooltip,
  formatCodexBtnTooltip,
  formatRestartBtnTooltip,
  mountSettlementOverlay,
} from '../src/ui/settlementOverlay';
import type { CodexView, SettlementView } from '../src/ui/viewModel';

const WORKTREE_ROOT = path.resolve(__dirname, '..');
const SLANG_RE =
  /(?:普攻|掉血|集火|面板|构筑|破防|大招|真伤|吃满|遗物池|血线|气血压线|爆发输出|速攻收割)/;
const ENG_STAT_RE = /\b(?:HP|ATK|DEF|SPD)\b/;
const FALSE_OPTION_B_HP_RE = /(?:压低敌兽血量|血量压低|压低血量)/;

function assertCleanCopy(text: string, label: string): void {
  expect(findForbiddenTerm(text), `${label}: forbidden term`).toBeNull();
  expect(text, `${label}: modern slang`).not.toMatch(SLANG_RE);
  expect(text, `${label}: English stat abbrev`).not.toMatch(ENG_STAT_RE);
  expect(text, `${label}: false Option B HP claim`).not.toMatch(FALSE_OPTION_B_HP_RE);
  expect(text, `${label}: Western star`).not.toContain('★');
  expect(text, `${label}: leaked undefined`).not.toContain('undefined');
  expect(text, `${label}: leaked NaN`).not.toContain('NaN');
  expect(text, `${label}: leaked Infinity`).not.toContain('Infinity');
  expect(text, `${label}: leaked scientific notation`).not.toMatch(/\de\+\d/i);
}

class StubElement {
  public readonly tagName: string;
  public id = '';
  public type = '';
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public parentNode: StubElement | null = null;
  private readonly _styleBacking: Record<string, string> = {};
  public readonly style: Record<string, string>;
  public readonly attributes = new Map<string, string>();
  public readonly children: StubElement[] = [];
  public readonly listeners: Array<{ type: string; listener: (ev: unknown) => void }> = [];
  private _text = '';
  private _className = '';
  private _hidden = false;
  private _disabled = false;
  private _title = '';
  public static writeCounter: { count: number } | null = null;

  private static bump(): void {
    if (StubElement.writeCounter !== null) {
      StubElement.writeCounter.count += 1;
    }
  }

  get hidden(): boolean {
    return this._hidden;
  }

  set hidden(val: boolean) {
    StubElement.bump();
    this._hidden = Boolean(val);
  }

  get disabled(): boolean {
    return this._disabled;
  }

  set disabled(val: boolean) {
    StubElement.bump();
    this._disabled = Boolean(val);
  }

  get title(): string {
    return this._title;
  }

  set title(val: string) {
    StubElement.bump();
    this._title = String(val);
  }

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
      StubElement.bump();
      const list = this._className.split(/\s+/).filter(Boolean);
      const has = list.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) {
        list.push(token);
        this.className = list.join(' ');
      } else if (!want && has) {
        list.splice(list.indexOf(token), 1);
        this.className = list.join(' ');
      }
      return want;
    },
  };

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
    this.style = new Proxy(this._styleBacking, {
      set: (target, prop, value) => {
        StubElement.bump();
        target[String(prop)] = String(value);
        return true;
      },
      get: (target, prop) => target[String(prop)],
    });
  }

  get className(): string {
    return this._className;
  }

  set className(val: string) {
    StubElement.bump();
    this._className = val;
  }

  get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }

  set textContent(val: string) {
    StubElement.bump();
    this._text = String(val);
    this.children.length = 0;
  }

  appendChild<T extends StubElement>(child: T): T {
    StubElement.bump();
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  replaceChildren(...nodes: StubElement[]): void {
    StubElement.bump();
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    this._text = '';
    for (const n of nodes) this.appendChild(n);
  }

  setAttribute(name: string, value: string): void {
    StubElement.bump();
    this.attributes.set(name, String(value));
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name: string): void {
    StubElement.bump();
    this.attributes.delete(name);
  }

  addEventListener(type: string, listener: (ev: unknown) => void): void {
    this.listeners.push({ type, listener });
  }

  removeEventListener(type: string, listener: (ev: unknown) => void): void {
    const idx = this.listeners.findIndex((l) => l.type === type && l.listener === listener);
    if (idx >= 0) this.listeners.splice(idx, 1);
  }

  remove(): void {
    if (this.parentNode) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
  }

  focus(): void {}
  blur(): void {}

  getContext(): Record<string, unknown> {
    return {
      setTransform: () => {},
      clearRect: () => {},
      save: () => {},
      restore: () => {},
      beginPath: () => {},
      closePath: () => {},
      moveTo: () => {},
      lineTo: () => {},
      arc: () => {},
      ellipse: () => {},
      rect: () => {},
      roundRect: () => {},
      quadraticCurveTo: () => {},
      bezierCurveTo: () => {},
      fill: () => {},
      stroke: () => {},
      fillRect: () => {},
      strokeRect: () => {},
      translate: () => {},
      scale: () => {},
      rotate: () => {},
      createLinearGradient: () => ({ addColorStop: () => {} }),
      createRadialGradient: () => ({ addColorStop: () => {} }),
    };
  }

  findByClass(cls: string): StubElement | null {
    if (this.classList.contains(cls)) return this;
    for (const c of this.children) {
      const found = c.findByClass(cls);
      if (found) return found;
    }
    return null;
  }

  findAllByClass(cls: string, out: StubElement[] = []): StubElement[] {
    if (this.classList.contains(cls)) out.push(this);
    for (const c of this.children) c.findAllByClass(cls, out);
    return out;
  }

  querySelectorAll(sel: string): StubElement[] {
    if (sel === '[role="dialog"]') {
      const out: StubElement[] = [];
      const walk = (node: StubElement): void => {
        if (node.getAttribute('role') === 'dialog') out.push(node);
        for (const c of node.children) walk(c);
      };
      walk(this);
      return out;
    }
    return [];
  }
}

const origDocument = (globalThis as Record<string, unknown>).document;
const origWindow = (globalThis as Record<string, unknown>).window;

function installDom(): { host: StubElement } {
  const host = new StubElement('div');
  (globalThis as Record<string, unknown>).document = {
    activeElement: null,
    createElement: (tag: string) => new StubElement(tag),
  };
  (globalThis as Record<string, unknown>).window = {
    devicePixelRatio: 1,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  return { host };
}

function makeBaseCodex(): CodexView {
  return {
    boundSpeciesCount: 4,
    totalSpecies: 36,
    completionPct: 11,
    globalBonusPct: 1.2,
    globalBonusSummary: '下局全员 +1.2%',
    discoveredCount: 8,
    entries: [],
    nextTarget: {
      speciesId: 'seal_stele',
      floorLabel: '第 1 层',
      summary: '第 1 层可遇「碑印兽」',
    },
  };
}

function makeBaseSettlement(overrides: Partial<SettlementView> = {}): SettlementView {
  return {
    outcome: 'defeat',
    floorReached: 2,
    maxFloor: 5,
    turnsElapsed: 42,
    newlyBoundSpecies: [],
    newlyBoundBeasts: [],
    relicsCollected: 2,
    battlesWon: 5,
    pactsSucceeded: 0,
    pactsAttempted: 1,
    deathCauseName: '霜棘兽',
    codexBoundCount: 3,
    previousCodexBoundCount: 3,
    codexDiscoveredCount: 6,
    codexTotalSpecies: 36,
    nextRunBonusPct: 0.9,
    nextRunBonusLabel: '+0.9%',
    runBonusDeltaLabel: null,
    nextMilestoneLabel: '再契 1 种可解锁新首发',
    carryoverBullets: ['兽谱进度永久保留'],
    nextTargetHint: '第 1 层可遇「碑印兽」',
    defeatPostmortem: '复盘：第 2 层敌兽出手渐猛，优先按 [1/2/3] 换克制夜兽抢先破盾。',
    ...overrides,
  };
}

afterEach(() => {
  StubElement.writeCounter = null;
  (globalThis as Record<string, unknown>).document = origDocument;
  (globalThis as Record<string, unknown>).window = origWindow;
});

describe('W9 Settlement Overlay Clarity & Hardening (src/ui/settlementOverlay.ts)', () => {
  it('renders contextual actionable subtitles across BaseCamp defeat/victory, zero-bind defeat, preview, and legacy (no BaseCamp) modes', () => {
    const { host } = installDom();
    const withBaseCamp = mountSettlementOverlay(host as unknown as HTMLElement, {
      onReturnToBaseCamp: vi.fn(),
      onRestartRun: vi.fn(),
      onOpenCodex: vi.fn(),
    });

    // 1a. Defeat with BaseCamp + newly bound species BUT 0 discrete unlocks -> MUST NOT falsely promise 新解锁阵容与遗物
    withBaseCamp.update(
      makeBaseSettlement({
        newlyBoundSpecies: ['碑印兽'],
        newlyBoundBeasts: [
          { speciesId: 'seal_stele', name: '碑印兽', clan: 'seal', element: 'earth' },
        ],
        codexBoundCount: 5,
        previousCodexBoundCount: 4,
        runBonusDeltaLabel: '+0.3%',
      }),
      makeBaseCodex(),
      false,
      { reducedMotion: true, unlockNoticeTitles: [] },
    );
    const subWildOnly = host.findByClass('nc-settlement-subtitle')!.textContent;
    expect(subWildOnly).toContain('[B]');
    expect(subWildOnly).toContain('返回据点');
    expect(subWildOnly).toContain('永久保留');
    expect(subWildOnly).toContain('新入谱夜兽');
    expect(subWildOnly).not.toContain('新解锁阵容与遗物');
    assertCleanCopy(subWildOnly, 'defeat with wild bind only (0 unlocks) + BaseCamp');

    // 1b. Defeat with BaseCamp + discrete unlockNoticeTitles -> explicitly directs to [B] BaseCamp for 新解锁阵容与遗物
    withBaseCamp.update(
      makeBaseSettlement({
        newlyBoundSpecies: ['碑印兽'],
        newlyBoundBeasts: [
          { speciesId: 'seal_stele', name: '碑印兽', clan: 'seal', element: 'earth' },
        ],
        codexBoundCount: 4,
        previousCodexBoundCount: 3,
        runBonusDeltaLabel: '+0.3%',
      }),
      makeBaseCodex(),
      false,
      { reducedMotion: true, unlockNoticeTitles: ['夜巡竹灯'] },
    );
    const sub1 = host.findByClass('nc-settlement-subtitle')!.textContent;
    expect(sub1).toContain('[B]');
    expect(sub1).toContain('返回据点');
    expect(sub1).toContain('新解锁阵容与遗物');
    expect(sub1).toContain('永久保留');
    assertCleanCopy(sub1, 'defeat with discrete unlock + BaseCamp');

    // 2. Defeat with BaseCamp + 0 new binds & 0 unlocks -> directs to [B] adjust roster/relic or [R] quick retry
    withBaseCamp.update(
      makeBaseSettlement({
        newlyBoundSpecies: [],
        newlyBoundBeasts: [],
        codexBoundCount: 3,
        previousCodexBoundCount: 3,
      }),
      makeBaseCodex(),
      false,
      { reducedMotion: true, unlockNoticeTitles: [] },
    );
    const sub2 = host.findByClass('nc-settlement-subtitle')!.textContent;
    expect(sub2).toContain('[B]');
    expect(sub2).toContain('[R]');
    expect(sub2).toContain('永久保留');
    assertCleanCopy(sub2, 'defeat zero bind + BaseCamp');

    // 3. Defeat in preview mode -> MUST NOT direct to disabled [B] BaseCamp
    withBaseCamp.update(
      makeBaseSettlement({
        newlyBoundSpecies: ['碑印兽'],
        newlyBoundBeasts: [
          { speciesId: 'seal_stele', name: '碑印兽', clan: 'seal', element: 'earth' },
        ],
      }),
      makeBaseCodex(),
      true,
      { reducedMotion: true },
    );
    const subPreview = host.findByClass('nc-settlement-subtitle')!.textContent;
    expect(subPreview).not.toContain('[B]');
    expect(subPreview).not.toContain('返回据点');
    assertCleanCopy(subPreview, 'defeat preview');

    // 4a. Victory with BaseCamp + wild binds ONLY (0 unlocks) -> accurate resonance copy, NOT 新解锁阵容与遗物
    withBaseCamp.update(
      makeBaseSettlement({
        outcome: 'victory',
        floorReached: 5,
        maxFloor: 5,
        newlyBoundSpecies: ['碑印兽'],
        newlyBoundBeasts: [
          { speciesId: 'seal_stele', name: '碑印兽', clan: 'seal', element: 'earth' },
        ],
      }),
      makeBaseCodex(),
      false,
      { reducedMotion: true, unlockNoticeTitles: [] },
    );
    const subVictoryWildOnly = host.findByClass('nc-settlement-subtitle')!.textContent;
    expect(subVictoryWildOnly).toContain('[B]');
    expect(subVictoryWildOnly).toContain('新入谱夜兽');
    expect(subVictoryWildOnly).not.toContain('新解锁阵容与遗物');
    assertCleanCopy(subVictoryWildOnly, 'victory with wild bind only + BaseCamp');

    // 4b. Victory with BaseCamp + discrete unlocks -> mentions 新解锁阵容与遗物
    withBaseCamp.update(
      makeBaseSettlement({
        outcome: 'victory',
        floorReached: 5,
        maxFloor: 5,
        newlyBoundSpecies: ['碑印兽'],
        newlyBoundBeasts: [
          { speciesId: 'seal_stele', name: '碑印兽', clan: 'seal', element: 'earth' },
        ],
      }),
      makeBaseCodex(),
      false,
      { reducedMotion: true, unlockNoticeTitles: ['夜巡竹灯'] },
    );
    const subVictory = host.findByClass('nc-settlement-subtitle')!.textContent;
    expect(subVictory).toContain('[B]');
    expect(subVictory).toContain('返回据点');
    expect(subVictory).toContain('新解锁阵容与遗物');
    assertCleanCopy(subVictory, 'victory with unlocks + BaseCamp');
    withBaseCamp.destroy();

    // 5. Legacy mode (no onReturnToBaseCamp) -> NEVER mentions [B] / 返回据点
    const { host: legacyHost } = installDom();
    const legacy = mountSettlementOverlay(legacyHost as unknown as HTMLElement, {
      onRestartRun: vi.fn(),
      onOpenCodex: vi.fn(),
    });
    legacy.update(
      makeBaseSettlement({
        newlyBoundSpecies: ['碑印兽'],
        newlyBoundBeasts: [
          { speciesId: 'seal_stele', name: '碑印兽', clan: 'seal', element: 'earth' },
        ],
      }),
      makeBaseCodex(),
      false,
      { reducedMotion: true, unlockNoticeTitles: ['夜巡竹灯'] },
    );
    const subLegacy = legacyHost.findByClass('nc-settlement-subtitle')!.textContent;
    expect(subLegacy).not.toContain('[B]');
    expect(subLegacy).not.toContain('返回据点');
    assertCleanCopy(subLegacy, 'legacy no BaseCamp');
    legacy.destroy();
  });

  it('integrates cleanly with real createRun + projectRunStateToViewModel for gameover and victory states', () => {
    const { host } = installDom();
    const run = createRun(20261211, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const gameoverState: RunState = {
      ...run,
      phase: 'gameover',
      stats: {
        ...run.stats,
        maxFloorReached: 2,
        stepsTaken: 31,
        battlesWon: 3,
        pactsAttempted: 1,
        pactsSucceeded: 0,
      },
    };
    const vmDefeat = projectRunStateToViewModel(gameoverState, {
      content: CONTENT_PACK,
      meta: {
        runsAttempted: 1,
        runsCompleted: 0,
        bestFloor: 2,
        unlockedStarterIds: ['echo_eave', 'corrode_moss', 'seal_stele'],
        unlockedStartingRelicIds: [],
        unlockedDifficultyIds: ['standard'],
        codex: {
          entries: {},
          pactedSpeciesCount: 0,
          totalSpeciesCount: CONTENT_PACK.species.length,
          globalBonusBp: 0,
        },
      },
    });
    expect(vmDefeat.settlement).not.toBeNull();

    const overlay = mountSettlementOverlay(host as unknown as HTMLElement, {
      onReturnToBaseCamp: vi.fn(),
      onRestartRun: vi.fn(),
      onOpenCodex: vi.fn(),
    });
    overlay.update(vmDefeat.settlement, vmDefeat.codex, false, { reducedMotion: true });
    expect(overlay.isOpen()).toBe(true);
    assertCleanCopy(host.textContent, 'real gameover vm render');
    expect(host.findByClass('nc-settlement-postmortem')!.hidden).toBe(false);
    const realDefeatSub = host.findByClass('nc-settlement-subtitle')!.textContent;
    expect(realDefeatSub).toContain('[B]');
    expect(realDefeatSub).not.toContain('新解锁阵容与遗物');

    const victoryState: RunState = {
      ...run,
      phase: 'victory',
      stats: {
        ...run.stats,
        maxFloorReached: 5,
        stepsTaken: 180,
        battlesWon: 18,
        pactsAttempted: 4,
        pactsSucceeded: 3,
      },
    };
    const vmVictory = projectRunStateToViewModel(victoryState, { content: CONTENT_PACK });
    expect(vmVictory.settlement).not.toBeNull();
    overlay.update(vmVictory.settlement, vmVictory.codex, false, { reducedMotion: true });
    expect(host.findByClass('nc-settlement-badge')!.textContent).toContain('凯旋');
    expect(host.findByClass('nc-settlement-postmortem')!.hidden).toBe(true);
    // [14c9c972 P2-5] Explicit subtitle check for BaseCamp victory with 0 newly bound & 0 unlocks
    expect(host.findByClass('nc-settlement-subtitle')!.textContent).toBe(
      '所有兽谱收录与全局共鸣已永久刻录，可继续下潜补齐余下异兽。',
    );
    assertCleanCopy(host.textContent, 'real victory vm render');
    overlay.destroy();
  });

  it('bounds sparse 1e7 arrays and ignores Array.prototype[0] pollution across newlyBoundBeasts, newlyBoundSpecies, carryoverBullets, and unlockNoticeTitles', () => {
    const { host } = installDom();
    const overlay = mountSettlementOverlay(host as unknown as HTMLElement, {
      onReturnToBaseCamp: vi.fn(),
      onRestartRun: vi.fn(),
      onOpenCodex: vi.fn(),
    });

    const sparseBeasts = new Array(1e7);
    sparseBeasts[1] = {
      speciesId: 'seal_stele',
      name: '碑印兽',
      clan: 'seal',
      element: 'earth',
    };
    const sparseSpecies = new Array(1e7);
    sparseSpecies[1] = '回声兽';
    const sparseBullets = new Array(1e7);
    sparseBullets[1] = '真实继承说明';
    const sparseUnlocks = new Array(1e7);
    sparseUnlocks[1] = '夜巡竹灯';

    const origProto0 = Object.getOwnPropertyDescriptor(Array.prototype, 0);
    Object.defineProperty(Array.prototype, 0, {
      value: {
        speciesId: 'proto_poison',
        name: 'PROTOTYPE_POISON',
        clan: 'corrode',
        element: 'metal',
      },
      configurable: true,
      writable: true,
    });
    try {
      const t0 = performance.now();
      overlay.update(
        makeBaseSettlement({
          newlyBoundBeasts: sparseBeasts as unknown as SettlementView['newlyBoundBeasts'],
          newlyBoundSpecies: sparseSpecies as unknown as SettlementView['newlyBoundSpecies'],
          carryoverBullets: sparseBullets as unknown as SettlementView['carryoverBullets'],
        }),
        makeBaseCodex(),
        false,
        {
          reducedMotion: true,
          unlockNoticeTitles: sparseUnlocks as unknown as readonly string[],
        },
      );
      const elapsedMs = performance.now() - t0;
      expect(elapsedMs).toBeLessThan(200);
      expect(host.textContent).not.toContain('PROTOTYPE_POISON');
      expect(host.textContent).toContain('碑印兽');
      expect(host.textContent).toContain('真实继承说明');
      expect(host.textContent).toContain('夜巡竹灯');
      expect(host.findAllByClass('nc-settlement-beast-chip').length).toBe(1);
    } finally {
      if (origProto0) {
        Object.defineProperty(Array.prototype, 0, origProto0);
      } else {
        delete (Array.prototype as unknown as Record<number, unknown>)[0];
      }
      overlay.destroy();
    }
  });

  it('caps extreme numeric values (1e25, NaN, Infinity, negatives) without scientific notation or layout blowup', () => {
    const { host } = installDom();
    const overlay = mountSettlementOverlay(host as unknown as HTMLElement, {
      onReturnToBaseCamp: vi.fn(),
      onRestartRun: vi.fn(),
      onOpenCodex: vi.fn(),
    });
    overlay.update(
      makeBaseSettlement({
        floorReached: 1e25,
        maxFloor: 1e25,
        turnsElapsed: 1e25,
        battlesWon: 1e25,
        pactsSucceeded: 1e25,
        pactsAttempted: 1e25,
        relicsCollected: 1e25,
        codexBoundCount: 1e25,
        previousCodexBoundCount: -50,
        codexDiscoveredCount: 1e25,
        codexTotalSpecies: 1e25,
        nextRunBonusPct: 1e25,
        nextRunBonusLabel: '',
      }),
      makeBaseCodex(),
      false,
      { reducedMotion: true },
    );

    const text = host.textContent;
    expect(text).toContain('第 99/99 层');
    expect(text).toContain('行走 999999 步 · 胜 999999 战');
    expect(text).toContain('结契 999999/999999');
    expect(text).toContain('遗物 999999 件');
    expect(text).toContain('9999/9999');
    expect(text).toContain('+999%');
    assertCleanCopy(text, 'extreme numeric values');

    // [4c232966 P2-1] Explicitly test NaN, +Infinity, -Infinity, and negative lower-bound fallbacks
    overlay.update(
      makeBaseSettlement({
        floorReached: -5,
        maxFloor: Number.NaN,
        turnsElapsed: Number.NEGATIVE_INFINITY,
        battlesWon: Number.POSITIVE_INFINITY,
        pactsSucceeded: Number.NaN,
        pactsAttempted: -3,
        relicsCollected: Number.POSITIVE_INFINITY,
        codexBoundCount: Number.NaN,
        previousCodexBoundCount: Number.NEGATIVE_INFINITY,
        codexDiscoveredCount: Number.NaN,
        codexTotalSpecies: Number.POSITIVE_INFINITY,
        nextRunBonusPct: -10,
        nextRunBonusLabel: '',
      }),
      {
        ...makeBaseCodex(),
        boundSpeciesCount: Number.NaN,
        totalSpecies: Number.NEGATIVE_INFINITY,
        discoveredCount: Number.NaN,
        globalBonusPct: Number.NaN,
      },
      false,
      { reducedMotion: true },
    );
    const nanText = host.textContent;
    expect(nanText).toContain('第 1/5 层');
    expect(nanText).toContain('行走 0 步 · 胜 0 战');
    expect(nanText).toContain('结契 0/0');
    expect(nanText).toContain('遗物 0 件');
    expect(nanText).toContain('+0%');
    assertCleanCopy(nanText, 'NaN/Infinity/negative fallback values');
    overlay.destroy();
  });

  it('isolates prototype-inherited properties and survives Symbol fields without throwing', () => {
    const { host } = installDom();
    const overlay = mountSettlementOverlay(host as unknown as HTMLElement, {
      onReturnToBaseCamp: vi.fn(),
      onRestartRun: vi.fn(),
      onOpenCodex: vi.fn(),
    });

    // 1. Prototype-inherited settlement & options MUST be ignored
    const protoSettlement = Object.create({
      outcome: 'victory',
      floorReached: 5,
      maxFloor: 5,
      deathCauseName: 'PROTO_BOSS',
      defeatPostmortem: 'PROTO_POSTMORTEM',
      nextTargetHint: 'PROTO_HINT',
      newlyBoundBeasts: [
        { speciesId: 'proto_beast', name: 'PROTO_BEAST', clan: 'seal', element: 'earth' },
      ],
      carryoverBullets: ['PROTO_BULLET'],
    }) as SettlementView;
    const protoCodex = Object.create({
      boundSpeciesCount: 30,
      totalSpecies: 36,
      globalBonusPct: 8,
      nextTarget: { speciesId: 'proto_t', floorLabel: '第 1 层', summary: 'PROTO_CODEX_HINT' },
    }) as CodexView;
    const protoOptions = Object.create({
      reducedMotion: false,
      unlockNoticeTitles: ['PROTO_UNLOCK'],
    });

    expect(() => overlay.update(protoSettlement, protoCodex, false, protoOptions)).not.toThrow();
    expect(host.findByClass('nc-settlement-badge')!.textContent).toBe('夜行止步');
    expect(host.textContent).not.toContain('PROTO_');

    // 2. Symbol fields everywhere MUST NOT throw TypeError
    const sym = Symbol('evil');
    const symbolSettlement = {
      outcome: sym,
      floorReached: sym,
      maxFloor: sym,
      turnsElapsed: sym,
      battlesWon: sym,
      pactsSucceeded: sym,
      pactsAttempted: sym,
      relicsCollected: sym,
      deathCauseName: sym,
      defeatPostmortem: sym,
      nextTargetHint: sym,
      nextRunBonusPct: sym,
      nextRunBonusLabel: sym,
      runBonusDeltaLabel: sym,
      nextMilestoneLabel: sym,
      newlyBoundSpecies: [sym, '有效夜兽'],
      newlyBoundBeasts: [
        { speciesId: sym, name: sym, clan: sym, element: sym },
        { speciesId: 'seal_stele', name: '碑印兽', clan: sym, element: sym },
      ],
      carryoverBullets: [sym, '安全继承行'],
    } as unknown as SettlementView;

    expect(() =>
      overlay.update(symbolSettlement, makeBaseCodex(), false, {
        reducedMotion: true,
        unlockNoticeTitles: [sym as unknown as string, '夜巡竹灯'],
      }),
    ).not.toThrow();
    expect(host.textContent).toContain('碑印兽');
    expect(host.textContent).toContain('安全继承行');
    expect(host.textContent).toContain('夜巡竹灯');
    assertCleanCopy(host.textContent, 'Symbol resilience');
    overlay.destroy();
  });

  it('prevents control-character signature collisions (\\u001f/\\u001e/\\u001d) and performs 0 DOM writes on identical repeat updates', () => {
    const { host } = installDom();
    const overlay = mountSettlementOverlay(host as unknown as HTMLElement, {
      onReturnToBaseCamp: vi.fn(),
      onRestartRun: vi.fn(),
      onOpenCodex: vi.fn(),
    });

    const s1 = makeBaseSettlement({
      deathCauseName: '甲\u001f乙',
      nextTargetHint: '丙',
    });
    const s2 = makeBaseSettlement({
      deathCauseName: '甲',
      nextTargetHint: '乙\u001f丙',
    });
    const codex = makeBaseCodex();

    overlay.update(s1, codex, false, { reducedMotion: true });
    const title1 = host.findByClass('nc-settlement-title')!.textContent;
    const hook1 = host.findByClass('nc-settlement-next-hook')!.textContent;
    expect(title1).not.toContain('\u001f');
    expect(title1).toContain('甲 乙');
    expect(hook1).toContain('丙');

    // Control-char shifted payload MUST NOT collide with previous signature
    overlay.update(s2, codex, false, { reducedMotion: true });
    const title2 = host.findByClass('nc-settlement-title')!.textContent;
    const hook2 = host.findByClass('nc-settlement-next-hook')!.textContent;
    expect(title2).toContain('败于「甲」');
    expect(hook2).toContain('乙 丙');
    expect(hook2).not.toContain('\u001f');

    // Repeat identical update (both same ref and cloned ref) -> strictly 0 DOM writes
    const counter = { count: 0 };
    StubElement.writeCounter = counter;
    overlay.update(s2, codex, false, { reducedMotion: true });
    overlay.update({ ...s2 }, { ...codex }, false, { reducedMotion: true });
    StubElement.writeCounter = null;
    expect(counter.count).toBe(0);
    overlay.destroy();
  });

  it('enforces static Nightcodex redlines on src/ui/settlementOverlay.ts', () => {
    const src = fs.readFileSync(path.join(WORKTREE_ROOT, 'src/ui/settlementOverlay.ts'), 'utf8');
    expect(src).not.toContain('JSON.stringify');
    expect(src).not.toContain('Math.random');
    expect(src).not.toContain('innerHTML');
    expect(src).not.toContain('★');
    expect(src).not.toContain('.title.length');
    expect(src).not.toContain('三选一');
    expect(src).not.toContain('地牢');
    expect(src).not.toContain('NCBK1');
    expect(src).not.toMatch(FALSE_OPTION_B_HP_RE);
    expect(src).not.toMatch(SLANG_RE);
    expect(src).not.toMatch(ENG_STAT_RE);
    expect(findForbiddenTerm(src)).toBeNull();
    // Guard every .setAttribute call inside safeSetAttr
    const directSetAttrMatches = src.match(/\.setAttribute\(/g) ?? [];
    expect(directSetAttrMatches).toHaveLength(1);
  });

  it('[64815cff P1-4, P1-6 & P2-8] preserves null/Symbol codex fallbacks, accurate first-night/preview/no-restart subtitles & unlockBanner, and string Array.prototype[0] isolation', () => {
    const { host } = installDom();
    const overlay = mountSettlementOverlay(host as unknown as HTMLElement, {
      onReturnToBaseCamp: vi.fn(),
      onRestartRun: vi.fn(),
      onOpenCodex: vi.fn(),
    });

    // [P1-4] null / Symbol in settlement codex fields must fall back to codex.* instead of collapsing to 0 / 1 / +0%
    const sym = Symbol('num');
    overlay.update(
      makeBaseSettlement({
        codexBoundCount: 5,
        codexTotalSpecies: null as unknown as number,
        nextRunBonusPct: null as unknown as number,
        nextRunBonusLabel: '',
        codexDiscoveredCount: sym as unknown as number,
        previousCodexBoundCount: sym as unknown as number,
      }),
      makeBaseCodex(),
      false,
      { reducedMotion: true },
    );
    expect(host.textContent).toContain('5/36');
    expect(host.textContent).not.toContain('5/1');
    expect(host.textContent).not.toContain('→');
    expect(host.textContent).not.toContain('0/36');
    expect(host.textContent).toContain('+1.2%');
    expect(host.textContent).not.toContain('已圆满收录');

    // [4c232966 P2-2] Explicitly cover settlement.codexBoundCount null / NaN / Symbol fallback to codex.boundSpeciesCount (4/36) and maxFloor: Symbol fallback (5)
    for (const badBound of [null, Number.NaN, sym] as unknown[]) {
      overlay.update(
        makeBaseSettlement({
          floorReached: 2,
          maxFloor: sym as unknown as number,
          codexBoundCount: badBound as number,
          codexTotalSpecies: null as unknown as number,
          previousCodexBoundCount: null as unknown as number,
          codexDiscoveredCount: null as unknown as number,
          nextRunBonusPct: sym as unknown as number,
          nextRunBonusLabel: '',
        }),
        makeBaseCodex(),
        false,
        { reducedMotion: true },
      );
      expect(host.textContent).toContain('第 2/5 层');
      expect(host.textContent).toContain('4/36');
      expect(host.textContent).not.toContain('0/36');
      expect(host.textContent).toContain('+1.2%');
    }

    // [P1-6a] First-night defeat with starterNewlyBound=3, newlyBoundCount=0, unlockTitles=[] must NOT claim 新解锁阵容与遗物
    overlay.update(
      makeBaseSettlement({
        codexBoundCount: 3,
        previousCodexBoundCount: 0,
        codexDiscoveredCount: 5,
        newlyBoundBeasts: [],
        newlyBoundSpecies: [],
      }),
      makeBaseCodex(),
      false,
      { reducedMotion: true, unlockNoticeTitles: [] },
    );
    const firstNightSub = host.findByClass('nc-settlement-subtitle')!.textContent;
    expect(firstNightSub).not.toContain('新解锁阵容与遗物');
    expect(firstNightSub).toContain('[B]');
    expect(firstNightSub).toContain('[R]');
    assertCleanCopy(firstNightSub, 'first-night 0 wild bind defeat');

    // [P1-6b] Preview mode with unlockNoticeTitles must NOT show 返回据点 in unlockBanner AND switching isPreview must refresh boundSignature
    overlay.update(
      makeBaseSettlement({
        newlyBoundBeasts: [],
        newlyBoundSpecies: [],
      }),
      makeBaseCodex(),
      false,
      { reducedMotion: true, unlockNoticeTitles: ['夜巡竹灯'] },
    );
    expect(host.findByClass('nc-settlement-unlock-banner')!.textContent).toContain('返回据点');
    overlay.update(
      makeBaseSettlement({
        newlyBoundBeasts: [],
        newlyBoundSpecies: [],
      }),
      makeBaseCodex(),
      true,
      { reducedMotion: true, unlockNoticeTitles: ['夜巡竹灯'] },
    );
    const previewBanner = host.findByClass('nc-settlement-unlock-banner')!.textContent;
    expect(previewBanner).toContain('夜巡竹灯');
    expect(previewBanner).not.toContain('返回据点');

    // [P2-8] String-typed Array.prototype[0] pollution + newlyBoundSpecies fallback (with newlyBoundBeasts: [])
    const sparseSpecies = new Array(1e7);
    sparseSpecies[1] = '回声兽';
    const sparseBullets = new Array(1e7);
    sparseBullets[1] = '安全继承条目';
    const sparseUnlocks = new Array(1e7);
    sparseUnlocks[1] = '朱砂契绳';
    const origProto0 = Object.getOwnPropertyDescriptor(Array.prototype, 0);
    Object.defineProperty(Array.prototype, 0, {
      value: 'PROTOTYPE_STRING_POISON',
      configurable: true,
      writable: true,
    });
    try {
      const t0 = performance.now();
      overlay.update(
        makeBaseSettlement({
          newlyBoundBeasts: [],
          newlyBoundSpecies: sparseSpecies as unknown as SettlementView['newlyBoundSpecies'],
          carryoverBullets: sparseBullets as unknown as SettlementView['carryoverBullets'],
        }),
        makeBaseCodex(),
        false,
        {
          reducedMotion: true,
          unlockNoticeTitles: sparseUnlocks as unknown as readonly string[],
        },
      );
      expect(performance.now() - t0).toBeLessThan(200);
      expect(host.textContent).not.toContain('PROTOTYPE_STRING_POISON');
      expect(host.textContent).toContain('回声兽');
      expect(host.textContent).toContain('安全继承条目');
      expect(host.textContent).toContain('朱砂契绳');
    } finally {
      if (origProto0) {
        Object.defineProperty(Array.prototype, 0, origProto0);
      } else {
        delete (Array.prototype as unknown as Record<number, unknown>)[0];
      }
    }
    overlay.destroy();

    // [P1-6c] BaseCamp wired WITHOUT onRestartRun -> subtitle must NOT prompt [R]
    const { host: noRestartHost } = installDom();
    const noRestart = mountSettlementOverlay(noRestartHost as unknown as HTMLElement, {
      onReturnToBaseCamp: vi.fn(),
      onOpenCodex: vi.fn(),
    });
    noRestart.update(
      makeBaseSettlement({
        newlyBoundBeasts: [],
        newlyBoundSpecies: [],
      }),
      makeBaseCodex(),
      false,
      { reducedMotion: true, unlockNoticeTitles: [] },
    );
    const noRestartSub = noRestartHost.findByClass('nc-settlement-subtitle')!.textContent;
    expect(noRestartSub).toContain('[B]');
    expect(noRestartSub).not.toContain('[R]');
    assertCleanCopy(noRestartSub, 'no restart handler subtitle');

    // [14c9c972 P2-5] Defeat + BaseCamp + wild newly bound (0 unlocks) + restartDisabled === true
    noRestart.update(
      makeBaseSettlement({
        newlyBoundBeasts: [
          {
            speciesId: 'seal_stele',
            name: '碑印兽',
            clan: 'seal',
            element: 'earth',
          },
        ],
        newlyBoundSpecies: ['碑印兽'],
      }),
      makeBaseCodex(),
      false,
      { reducedMotion: true, unlockNoticeTitles: [] },
    );
    const noRestartWildBindSub = noRestartHost.findByClass('nc-settlement-subtitle')!.textContent;
    expect(noRestartWildBindSub).toBe(
      '你的兽谱收录与全局共鸣已永久保留——本局新入谱夜兽已提升共鸣并推进据点解锁，可按 [B] 返回据点整备。',
    );
    expect(noRestartWildBindSub).not.toContain('[R]');
    expect(noRestartWildBindSub).not.toContain('新解锁阵容与遗物');
    assertCleanCopy(noRestartWildBindSub, 'no restart wild-bind subtitle');

    // [4c232966 P2-2] Double destroy() and post-destroy update() must be safe no-ops
    expect(() => noRestart.destroy()).not.toThrow();
    expect(() => noRestart.destroy()).not.toThrow();
    expect(noRestart.isOpen()).toBe(false);
    const postDestroyCounter = { count: 0 };
    StubElement.writeCounter = postDestroyCounter;
    expect(() => noRestart.update(makeBaseSettlement(), makeBaseCodex(), false, { reducedMotion: true })).not.toThrow();
    StubElement.writeCounter = null;
    expect(noRestart.isOpen()).toBe(false);
    expect(postDestroyCounter.count).toBe(0);
  });
});

describe('W19-HubModals: Settlement Action CTA Tooltips, ARIA Labels & Minimal-Mock-DOM Safety', () => {
  it('sets contextual Chinese title & aria-label on baseCampBtn, restartBtn, and codexBtn across unlock / newly-bound / starter-bound / standard states while preserving existing tooltips', () => {
    const { host } = installDom();
    const overlay = mountSettlementOverlay(host as unknown as HTMLElement, {
      onReturnToBaseCamp: vi.fn(),
      onRestartRun: vi.fn(),
      onOpenCodex: vi.fn(),
    });

    const baseCampBtn = host.findByClass('nc-settlement-basecamp-btn')!;
    const restartBtn = host.findByClass('nc-settlement-restart-btn')!;
    const codexBtn = host.findByClass('nc-settlement-codex-btn')!;

    // 1. Live with discrete unlockNoticeTitles (>3 unlocks + >6 beasts to verify existing unlockBanner/overflowPill/powerVal stay untouched)
    const manyBeasts = Array.from({ length: 7 }, (_, i) => ({
      speciesId: `sp_${i}`,
      name: `夜兽${i + 1}`,
      clan: 'seal' as const,
      element: 'earth' as const,
    }));
    overlay.update(
      makeBaseSettlement({
        newlyBoundBeasts: manyBeasts,
        newlyBoundSpecies: manyBeasts.map((b) => b.name),
        codexBoundCount: 10,
        previousCodexBoundCount: 3,
        codexTotalSpecies: 36,
        nextRunBonusPct: 3,
        nextRunBonusLabel: '+3%',
        runBonusDeltaLabel: '+2.1%',
      }),
      makeBaseCodex(),
      false,
      {
        reducedMotion: true,
        unlockNoticeTitles: ['夜巡竹灯', '朱砂契绳', '碑印兽', '灰烬深夜'],
      },
    );

    const expectedUnlockBaseTip =
      '本局已解锁新内容，按 [B] 返回归灯据点即可更换首发夜兽、搭配起始遗物或切换难度。';
    const expectedLiveBaseCampRestartTip =
      '按 [R] 保留当前首发阵容与起始配置，携永久兽谱共鸣立刻开启新一夜潜行。';

    expect(baseCampBtn.title).toBe(expectedUnlockBaseTip);
    expect(baseCampBtn.getAttribute('aria-label')).toBe(expectedUnlockBaseTip);

    expect(restartBtn.title).toBe(expectedLiveBaseCampRestartTip);
    expect(restartBtn.getAttribute('aria-label')).toBe(expectedLiveBaseCampRestartTip);

    expect(codexBtn.title).toBeTruthy();
    expect(codexBtn.getAttribute('aria-label')).toBe(codexBtn.title);
    expect(codexBtn.title).toContain('[C]');
    expect(codexBtn.title).toContain('10/36');
    expect(codexBtn.title).toContain('+3%');
    expect(codexBtn.title).toContain('生命');
    expect(codexBtn.title).toContain('攻击');
    expect(codexBtn.title).toContain('防御');
    expect(codexBtn.title).toContain('+10%');
    expect(codexBtn.title).not.toContain('速度');
    assertCleanCopy(baseCampBtn.title, 'settlement baseCampBtn unlock tooltip');
    assertCleanCopy(restartBtn.title, 'settlement restartBtn basecamp tooltip');
    assertCleanCopy(codexBtn.title, 'settlement codexBtn live tooltip');

    // Existing powerVal, overflowPill, unlockBanner title/aria-label behavior stays untouched
    const powerVal = host.findByClass('nc-settlement-metric-val--amber')!;
    expect(powerVal.title).toContain('共鸣 +3%');
    expect(powerVal.getAttribute('aria-label')).toBe(powerVal.title);
    const overflowPill = host.findByClass('nc-settlement-beast-pill')!;
    expect(overflowPill.title).toContain('夜兽7');
    expect(overflowPill.getAttribute('aria-label')).toBe(overflowPill.title);
    const unlockBanner = host.findByClass('nc-settlement-unlock-banner')!;
    expect(unlockBanner.title).toContain('灰烬深夜');
    expect(unlockBanner.getAttribute('aria-label')).toBe(unlockBanner.title);

    // 2. Live with wild newlyBoundCount > 0 (0 unlocks)
    overlay.update(
      makeBaseSettlement({
        newlyBoundBeasts: [
          { speciesId: 'seal_stele', name: '碑印兽', clan: 'seal', element: 'earth' },
        ],
        newlyBoundSpecies: ['碑印兽'],
        codexBoundCount: 5,
        previousCodexBoundCount: 4,
        codexTotalSpecies: 36,
        nextRunBonusLabel: '+1.5%',
      }),
      makeBaseCodex(),
      false,
      { reducedMotion: true, unlockNoticeTitles: [] },
    );
    const expectedNewlyBoundBaseTip =
      '本局新入谱夜兽与永久兽谱共鸣已保留，按 [B] 返回归灯据点可调整首发阵容与起始遗物。';
    expect(baseCampBtn.title).toBe(expectedNewlyBoundBaseTip);
    expect(baseCampBtn.getAttribute('aria-label')).toBe(expectedNewlyBoundBaseTip);
    expect(codexBtn.title).toContain('5/36');
    expect(codexBtn.title).toContain('+1.5%');
    assertCleanCopy(baseCampBtn.title, 'settlement baseCampBtn wild newly-bound tooltip');

    // 3. Live with starterNewlyBound > 0 (newlyBoundCount === 0, 0 unlocks)
    overlay.update(
      makeBaseSettlement({
        newlyBoundBeasts: [],
        newlyBoundSpecies: [],
        codexBoundCount: 3,
        previousCodexBoundCount: 0,
        codexDiscoveredCount: 5,
        codexTotalSpecies: 36,
        nextRunBonusLabel: '+0.9%',
      }),
      makeBaseCodex(),
      false,
      { reducedMotion: true, unlockNoticeTitles: [] },
    );
    expect(baseCampBtn.title).toBe(expectedNewlyBoundBaseTip);
    expect(baseCampBtn.getAttribute('aria-label')).toBe(expectedNewlyBoundBaseTip);

    // 4. Live standard (0 unlocks, 0 newly bound, 0 starterNewlyBound)
    overlay.update(
      makeBaseSettlement({
        newlyBoundBeasts: [],
        newlyBoundSpecies: [],
        codexBoundCount: 3,
        previousCodexBoundCount: 3,
        codexDiscoveredCount: 6,
        codexTotalSpecies: 36,
        nextRunBonusLabel: '+0.9%',
      }),
      makeBaseCodex(),
      false,
      { reducedMotion: true, unlockNoticeTitles: [] },
    );
    const expectedStandardBaseTip =
      '按 [B] 返回归灯据点，保留全部永久兽谱共鸣，可自由调整首发阵容、起始遗物与夜行难度。';
    expect(baseCampBtn.title).toBe(expectedStandardBaseTip);
    expect(baseCampBtn.getAttribute('aria-label')).toBe(expectedStandardBaseTip);
    assertCleanCopy(baseCampBtn.title, 'settlement baseCampBtn standard tooltip');

    overlay.destroy();
  });

  it('covers preview, legacy (!hasBaseCamp), and missing onRestartRun / onOpenCodex CTA tooltips & aria-labels', () => {
    // 1. Preview mode with BaseCamp wired
    const { host: previewHost } = installDom();
    const previewOverlay = mountSettlementOverlay(previewHost as unknown as HTMLElement, {
      onReturnToBaseCamp: vi.fn(),
      onRestartRun: vi.fn(),
      onOpenCodex: vi.fn(),
    });
    previewOverlay.update(
      makeBaseSettlement({
        codexBoundCount: 6,
        codexTotalSpecies: 36,
        nextRunBonusLabel: '+1.8%',
      }),
      makeBaseCodex(),
      true,
      { reducedMotion: true, unlockNoticeTitles: ['夜巡竹灯'] },
    );

    const pBaseBtn = previewHost.findByClass('nc-settlement-basecamp-btn')!;
    const pRestartBtn = previewHost.findByClass('nc-settlement-restart-btn')!;
    const pCodexBtn = previewHost.findByClass('nc-settlement-codex-btn')!;

    const expectedPreviewBaseTip =
      '预览模式不可返回归灯据点；切换正式存档后可在此整备阵容、遗物与难度。';
    const expectedPreviewRestartTip =
      '预览模式结算展示，不支持直接重开；切换正式存档后可按 [R] 开启新夜。';
    expect(pBaseBtn.title).toBe(expectedPreviewBaseTip);
    expect(pBaseBtn.getAttribute('aria-label')).toBe(expectedPreviewBaseTip);
    expect(pRestartBtn.title).toBe(expectedPreviewRestartTip);
    expect(pRestartBtn.getAttribute('aria-label')).toBe(expectedPreviewRestartTip);
    expect(pCodexBtn.title).toContain('[C]');
    expect(pCodexBtn.title).toContain('6/36');
    expect(pCodexBtn.title).toContain('+1.8%');
    expect(pCodexBtn.getAttribute('aria-label')).toBe(pCodexBtn.title);
    assertCleanCopy(pBaseBtn.title, 'settlement preview baseCampBtn tooltip');
    assertCleanCopy(pRestartBtn.title, 'settlement preview restartBtn tooltip');
    assertCleanCopy(pCodexBtn.title, 'settlement preview codexBtn tooltip');
    previewOverlay.destroy();

    // 2. Legacy mode (!hasBaseCamp) with onRestartRun & onOpenCodex
    const { host: legacyHost } = installDom();
    const legacyOverlay = mountSettlementOverlay(legacyHost as unknown as HTMLElement, {
      onRestartRun: vi.fn(),
      onOpenCodex: vi.fn(),
    });
    legacyOverlay.update(
      makeBaseSettlement({
        codexBoundCount: 8,
        codexTotalSpecies: 36,
        nextRunBonusLabel: '+2.4%',
      }),
      makeBaseCodex(),
      false,
      { reducedMotion: true },
    );
    const lBaseBtn = legacyHost.findByClass('nc-settlement-basecamp-btn')!;
    const lRestartBtn = legacyHost.findByClass('nc-settlement-cta')!;
    const lCodexBtn = legacyHost.findByClass('nc-settlement-codex-btn')!;

    const expectedLegacyBaseTip = '返回归灯据点整备出征阵容与遗物 [B]';
    const expectedLegacyRestartTip = '按 [R] 携永久兽谱共鸣立刻开启新一夜潜行。';
    expect(lBaseBtn.hidden).toBe(true);
    expect(lBaseBtn.title).toBe(expectedLegacyBaseTip);
    expect(lBaseBtn.getAttribute('aria-label')).toBe(expectedLegacyBaseTip);
    expect(lRestartBtn.title).toBe(expectedLegacyRestartTip);
    expect(lRestartBtn.getAttribute('aria-label')).toBe(expectedLegacyRestartTip);
    expect(lCodexBtn.title).toContain('8/36');
    expect(lCodexBtn.title).toContain('+2.4%');
    expect(lCodexBtn.getAttribute('aria-label')).toBe(lCodexBtn.title);
    assertCleanCopy(lBaseBtn.title, 'settlement legacy baseCampBtn fallback tooltip');
    assertCleanCopy(lRestartBtn.title, 'settlement legacy restartBtn tooltip');
    legacyOverlay.destroy();

    // 3. Missing onRestartRun & onOpenCodex
    const { host: partialHost } = installDom();
    const partialOverlay = mountSettlementOverlay(partialHost as unknown as HTMLElement, {
      onReturnToBaseCamp: vi.fn(),
    });
    partialOverlay.update(makeBaseSettlement(), makeBaseCodex(), false, { reducedMotion: true });
    const mRestartBtn = partialHost.findByClass('nc-settlement-restart-btn')!;
    const mCodexBtn = partialHost.findByClass('nc-settlement-codex-btn')!;

    const expectedNoRestartTip = '当前未接入快速再潜入口，暂不可重开。';
    const expectedHiddenCodexTip = '按 [C] 打开兽谱查看收录进度与结契条件。';
    expect(mRestartBtn.disabled).toBe(true);
    expect(mRestartBtn.title).toBe(expectedNoRestartTip);
    expect(mRestartBtn.getAttribute('aria-label')).toBe(expectedNoRestartTip);
    expect(mCodexBtn.hidden).toBe(true);
    expect(mCodexBtn.title).toBe(expectedHiddenCodexTip);
    expect(mCodexBtn.getAttribute('aria-label')).toBe(expectedHiddenCodexTip);
    assertCleanCopy(mRestartBtn.title, 'settlement no-restart tooltip');
    assertCleanCopy(mCodexBtn.title, 'settlement hidden codex tooltip');
    partialOverlay.destroy();
  });

  it('keeps steady-frame identical update() at strictly 0 DOM writes (including title and setAttribute)', () => {
    const { host } = installDom();
    const overlay = mountSettlementOverlay(host as unknown as HTMLElement, {
      onReturnToBaseCamp: vi.fn(),
      onRestartRun: vi.fn(),
      onOpenCodex: vi.fn(),
    });
    const settlement = makeBaseSettlement({
      codexBoundCount: 7,
      previousCodexBoundCount: 6,
      codexTotalSpecies: 36,
      nextRunBonusLabel: '+2.1%',
    });
    const codex = makeBaseCodex();
    overlay.update(settlement, codex, false, {
      reducedMotion: true,
      unlockNoticeTitles: ['夜巡竹灯'],
    });

    const baseCampBtn = host.findByClass('nc-settlement-basecamp-btn')!;
    const restartBtn = host.findByClass('nc-settlement-restart-btn')!;
    const codexBtn = host.findByClass('nc-settlement-codex-btn')!;
    expect(baseCampBtn.title).toContain('[B]');
    expect(restartBtn.title).toContain('[R]');
    expect(codexBtn.title).toContain('7/36');

    const setAttrSpyBase = vi.spyOn(baseCampBtn, 'setAttribute');
    const setAttrSpyRestart = vi.spyOn(restartBtn, 'setAttribute');
    const setAttrSpyCodex = vi.spyOn(codexBtn, 'setAttribute');
    const counter = { count: 0 };
    StubElement.writeCounter = counter;

    overlay.update(settlement, codex, false, {
      reducedMotion: true,
      unlockNoticeTitles: ['夜巡竹灯'],
    });
    overlay.update({ ...settlement }, { ...codex }, false, {
      reducedMotion: true,
      unlockNoticeTitles: ['夜巡竹灯'],
    });

    StubElement.writeCounter = null;
    expect(counter.count).toBe(0);
    expect(setAttrSpyBase).not.toHaveBeenCalled();
    expect(setAttrSpyRestart).not.toHaveBeenCalled();
    expect(setAttrSpyCodex).not.toHaveBeenCalled();
    overlay.destroy();
  });

  it('survives minimal mock DOM lacking setAttribute, removeAttribute, and classList without throwing', () => {
    const makeBareEl = (tag: string): Record<string, unknown> => {
      const el: Record<string, unknown> = {
        tagName: tag.toUpperCase(),
        id: '',
        type: '',
        tabIndex: -1,
        width: 0,
        height: 0,
        className: '',
        textContent: '',
        hidden: false,
        disabled: false,
        title: undefined,
        style: {},
        children: [] as Record<string, unknown>[],
        appendChild(child: Record<string, unknown>) {
          (this.children as Record<string, unknown>[]).push(child);
          return child;
        },
        replaceChildren(...nodes: Record<string, unknown>[]) {
          (this.children as Record<string, unknown>[]).length = 0;
          for (const n of nodes) (this.children as Record<string, unknown>[]).push(n);
        },
        addEventListener: () => {},
        removeEventListener: () => {},
        remove: () => {},
        getContext: () => null,
      };
      return el;
    };
    const findBareByClass = (
      root: Record<string, unknown>,
      token: string,
    ): Record<string, unknown> | null => {
      const cls = String(root.className ?? '').split(/\s+/).filter(Boolean);
      if (cls.includes(token)) return root;
      for (const child of (root.children as Record<string, unknown>[]) ?? []) {
        const hit = findBareByClass(child, token);
        if (hit) return hit;
      }
      return null;
    };

    (globalThis as Record<string, unknown>).document = {
      activeElement: null,
      createElement: makeBareEl,
    };
    (globalThis as Record<string, unknown>).window = {
      devicePixelRatio: 1,
      addEventListener: () => {},
      removeEventListener: () => {},
    };

    const bareHost = makeBareEl('div');
    let overlay!: ReturnType<typeof mountSettlementOverlay>;
    expect(() => {
      overlay = mountSettlementOverlay(bareHost as unknown as HTMLElement, {
        onReturnToBaseCamp: vi.fn(),
        onRestartRun: vi.fn(),
        onOpenCodex: vi.fn(),
      });
    }).not.toThrow();

    const manyBeasts = Array.from({ length: 7 }, (_, i) => ({
      speciesId: `sp_${i}`,
      name: `夜兽${i + 1}`,
      clan: 'seal' as const,
      element: 'earth' as const,
    }));
    expect(() => {
      overlay.update(
        makeBaseSettlement({
          newlyBoundBeasts: manyBeasts,
          newlyBoundSpecies: manyBeasts.map((b) => b.name),
          codexBoundCount: 9,
          codexTotalSpecies: 36,
          nextRunBonusLabel: '+2.7%',
        }),
        makeBaseCodex(),
        false,
        { reducedMotion: true, unlockNoticeTitles: ['甲', '乙', '丙', '丁'] },
      );
      overlay.update(makeBaseSettlement(), makeBaseCodex(), false, {
        reducedMotion: true,
        unlockNoticeTitles: ['甲'],
      });
      overlay.update(makeBaseSettlement(), makeBaseCodex(), true, { reducedMotion: true });
      overlay.update(null, makeBaseCodex(), false, { reducedMotion: true });
    }).not.toThrow();

    const baseBtn = findBareByClass(bareHost, 'nc-settlement-basecamp-btn')!;
    const restartBtn = findBareByClass(bareHost, 'nc-settlement-restart-btn')!;
    const codexBtn = findBareByClass(bareHost, 'nc-settlement-codex-btn')!;
    expect(typeof baseBtn.title).toBe('string');
    expect(String(baseBtn.title)).toContain('预览模式');
    expect(typeof restartBtn.title).toBe('string');
    expect(String(restartBtn.title)).toContain('预览模式');
    expect(typeof codexBtn.title).toBe('string');
    expect(String(codexBtn.title)).toContain('[C]');

    expect(() => overlay.destroy()).not.toThrow();
  });

  it('[313fcf15 P1-1] sanitizes null/undefined/Symbol/NaN/1e25/control-char inputs on exported tooltip formatters without throwing or leaking raw strings', () => {
    expect(() => formatBaseCampBtnTooltip(null as never)).not.toThrow();
    expect(() => formatBaseCampBtnTooltip(undefined as never)).not.toThrow();
    expect(() =>
      formatBaseCampBtnTooltip({
        isPreview: Symbol('p') as unknown as boolean,
        hasBaseCamp: Symbol('b') as unknown as boolean,
        hasNewUnlocks: Symbol('u') as unknown as boolean,
        hasNewlyBound: Symbol('n') as unknown as boolean,
      }),
    ).not.toThrow();
    expect(() => formatRestartBtnTooltip(null as never)).not.toThrow();
    expect(() => formatRestartBtnTooltip(undefined as never)).not.toThrow();
    expect(() => formatCodexBtnTooltip(null as never)).not.toThrow();
    expect(() => formatCodexBtnTooltip(undefined as never)).not.toThrow();

    const symCodexTip = formatCodexBtnTooltip({
      codexHidden: false,
      boundCount: Symbol('b') as unknown as number,
      totalSpecies: Symbol('t') as unknown as number,
      bonusLabel: Symbol('l') as unknown as string,
    });
    expect(symCodexTip).toContain('0/1');
    expect(symCodexTip).toContain('+0%');
    assertCleanCopy(symCodexTip, 'P1-1 Symbol codex tooltip');

    const badNumTip = formatCodexBtnTooltip({
      codexHidden: false,
      boundCount: Number.NaN,
      totalSpecies: 1e25,
      bonusLabel: '\u0000\u001f',
    });
    expect(badNumTip).not.toContain('NaN');
    expect(badNumTip).not.toContain('1e+25');
    expect(badNumTip).not.toMatch(/[\u0000-\u001f]/);
    expect(badNumTip).toContain('0/9999');
    expect(badNumTip).toContain('+0%');
    assertCleanCopy(badNumTip, 'P1-1 NaN/1e25/ctrl codex tooltip');

    // [e96b584e note] boundCount must never exceed totalSpecies in direct formatter calls
    const clampedBoundTip = formatCodexBtnTooltip({
      codexHidden: false,
      boundCount: 1e25,
      totalSpecies: 48,
      bonusLabel: '+5%',
    });
    expect(clampedBoundTip).toContain('48/48');
    expect(clampedBoundTip).not.toContain('9999/48');
    assertCleanCopy(clampedBoundTip, 'e96b584e clamped boundCount/totalSpecies tooltip');
  });
});
