/**
 * R69-B8Z (Push #46 — Close Core R149 Audits AUD-12A-3, AUD-12A-4, AUD-12A-6):
 *
 * 1. [AUD-12A-3][P1] `src/ui/hud.ts` & `src/ui/shrineOfferModal.ts`:
 *    - Bounded safe `.length` caps + own-property guards prevent sparse-array DoS (`length = 5e7`)
 *      across `activeSkills`, `foes`, `allies`, `codex.entries`, `relics`, `synergyTags`,
 *      `relicSynergies`, and `shrineOffer.options[].synergyPreviews`.
 *    - Mount-level scratch arrays (`scratchSkill*`, `scratchSynergySnaps`, `scratchRelicSnaps`,
 *      `slot.synergyTags`, `scratchShrineOptions`, `optSnap.previews`) shrink on count decrease
 *      and clear to length 0 on battle exit / modal close / destroy.
 *    - Preserves single-read (`<= 1` getter read) semantics.
 * 2. [AUD-12A-4][P1] `src/render/bossStage.ts`:
 *    - `MAX_BOSS_STATUSES = 32` and `MAX_BOSS_PHASE_THRESHOLDS = 16` enforced with safe bounded
 *      length reads in BOTH `drawBossHudBar` and `prewarmBossHudViewMetrics` (sparse `1e8` < 50ms).
 *    - `STATUS_SNAP_*` cleared in `finally` right after status snapshot loop in `drawBossHudBar`
 *      AND in `releaseBossStageContextCaches()` (global + per-ctx), plus `STATUS_DRAW_*` string
 *      slots reset to `''` on global reset.
 * 3. [AUD-12A-6][P2] `src/ui/hud.ts`:
 *    - `hud.update(vm, options)` safely handles null/non-object `vm`, `vm.dungeon`, and `vm.codex`
 *      with deterministic defaults, hides minimap when `dungeon === null`, clears `lastDungeonView`,
 *      and passes `null` codex to `renderBinding` with zero `TypeError`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  drawBossHudBar,
  prewarmBossStageMetrics,
  releaseBossStageContextCaches,
  type BossStageHudView,
  type BossStageStatusView,
} from '../src/render/bossStage';
import { mountHud } from '../src/ui/hud';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import { mountShrineOfferModal } from '../src/ui/shrineOfferModal';
import type {
  BattleView,
  CodexView,
  DungeonView,
  RelicSynergyBadgeView,
  RelicView,
  ShrineOfferView,
  SkillSlotView,
  UiViewModel,
  UnitView,
} from '../src/ui/viewModel';

const REPO_ROOT = path.resolve(__dirname, '..');

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
}

// =============================================================================
// Minimal Fake DOM & Canvas2D Spies (zero external deps, PALETTE-safe tokens)
// =============================================================================

class FakeClassList {
  private readonly set = new Set<string>();
  constructor(initial = '') {
    for (const part of initial.split(/\s+/)) {
      if (part) this.set.add(part);
    }
  }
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
    if (force) this.set.add(token);
    else this.set.delete(token);
    return force;
  }
  contains(token: string): boolean {
    return this.set.has(token);
  }
  toString(): string {
    return Array.from(this.set).join(' ');
  }
}

class FakeElement {
  public readonly tagName: string;
  public classList = new FakeClassList();
  public children: FakeElement[] = [];
  public parentElement: FakeElement | null = null;
  public parentNode: FakeElement | null = null;
  public attributes = new Map<string, string>();
  public style: Record<string, string> = {};
  public dataset: Record<string, string> = {};
  public hidden = false;
  public disabled = false;
  public tabIndex = -1;
  public title = '';
  public type = '';
  public id = '';
  public width = 0;
  public height = 0;
  private _text = '';
  private readonly listeners = new Map<string, Array<(ev: unknown) => void>>();

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }
  get className(): string {
    return this.classList.toString();
  }
  set className(v: string) {
    this.classList = new FakeClassList(v);
  }
  get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }
  set textContent(v: string) {
    this._text = v ?? '';
    this.children = [];
  }
  appendChild<T extends FakeElement>(child: T): T {
    child.parentElement = this;
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  removeChild<T extends FakeElement>(child: T): T {
    const idx = this.children.indexOf(child);
    if (idx >= 0) this.children.splice(idx, 1);
    child.parentElement = null;
    child.parentNode = null;
    return child;
  }
  replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) {
      c.parentElement = null;
      c.parentNode = null;
    }
    this.children.length = 0;
    this._text = '';
    for (const n of nodes) this.appendChild(n);
  }
  remove(): void {
    this.parentElement?.removeChild(this);
  }
  setAttribute(k: string, v: string): void {
    this.attributes.set(k, String(v));
    if (k === 'class') this.classList = new FakeClassList(v);
  }
  getAttribute(k: string): string | null {
    return this.attributes.get(k) ?? null;
  }
  removeAttribute(k: string): void {
    this.attributes.delete(k);
  }
  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }
  contains(node: unknown): boolean {
    if (node === this) return true;
    for (const c of this.children) {
      if (c.contains(node)) return true;
    }
    return false;
  }
  focus(): void {
    const doc = (globalThis as Record<string, unknown>).document as
      | { activeElement?: unknown }
      | undefined;
    if (doc) doc.activeElement = this;
  }
  blur(): void {}
  getBoundingClientRect(): {
    top: number;
    left: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
  } {
    return { top: 0, left: 0, right: 200, bottom: 80, width: 200, height: 80 };
  }
  getContext(): CanvasRenderingContext2D {
    return createBossCanvasSpy().ctx;
  }
  findByClass(cls: string): FakeElement | null {
    if (this.classList.contains(cls)) return this;
    for (const c of this.children) {
      const hit = c.findByClass(cls);
      if (hit) return hit;
    }
    return null;
  }
  findAllByClass(cls: string, out: FakeElement[] = []): FakeElement[] {
    if (this.classList.contains(cls)) out.push(this);
    for (const c of this.children) c.findAllByClass(cls, out);
    return out;
  }
}

interface ActiveEnv {
  host: FakeElement;
  dispatchWindowEvent: (type: string) => void;
  flushAllRafs: () => void;
  restore: () => void;
}

let activeEnv: ActiveEnv | null = null;

function installFakeEnv(): ActiveEnv {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const host = new FakeElement('div');
  const rafQueue = new Map<number, FrameRequestCallback>();
  let nextRafId = 1;
  const fakeDoc = {
    createElement: (tag: string) => new FakeElement(tag),
    createTextNode: (t: string) => {
      const el = new FakeElement('#text');
      el.textContent = t;
      return el;
    },
    activeElement: null as FakeElement | null,
    body: host,
    documentElement: host,
    addEventListener() {},
    removeEventListener() {},
  };
  const winListeners = new Map<string, Array<(ev: unknown) => void>>();
  const fakeWin = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener(type: string, fn: (ev: unknown) => void) {
      const list = winListeners.get(type) ?? [];
      list.push(fn);
      winListeners.set(type, list);
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      const list = winListeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    requestAnimationFrame(cb: FrameRequestCallback): number {
      const id = nextRafId++;
      rafQueue.set(id, cb);
      return id;
    },
    cancelAnimationFrame(id: number): void {
      rafQueue.delete(id);
    },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', zIndex: 'auto', position: 'static' }),
  };
  (globalThis as Record<string, unknown>).document = fakeDoc;
  (globalThis as Record<string, unknown>).window = fakeWin;
  return {
    host,
    dispatchWindowEvent(type: string) {
      const list = winListeners.get(type);
      if (!list) return;
      for (const fn of [...list]) {
        fn({ type });
      }
    },
    flushAllRafs() {
      let guard = 0;
      while (rafQueue.size > 0 && guard < 16) {
        guard += 1;
        const entries = Array.from(rafQueue.entries());
        rafQueue.clear();
        for (const [, cb] of entries) cb(performance.now());
      }
    },
    restore() {
      if (prevDoc === undefined) delete (globalThis as Record<string, unknown>).document;
      else (globalThis as Record<string, unknown>).document = prevDoc;
      if (prevWin === undefined) delete (globalThis as Record<string, unknown>).window;
      else (globalThis as Record<string, unknown>).window = prevWin;
    },
  };
}

interface BossCanvasSpy {
  readonly ctx: CanvasRenderingContext2D;
  charWidthPx: number;
  measureTextCalls: number;
  readonly fillTexts: string[];
  resetTexts(): void;
}

function createBossCanvasSpy(charWidthPx = 10): BossCanvasSpy {
  let font = '600 12px sans-serif';
  let globalAlpha = 1;
  const noop = (): void => {};
  const spy: BossCanvasSpy = {
    ctx: null as unknown as CanvasRenderingContext2D,
    charWidthPx,
    measureTextCalls: 0,
    fillTexts: [],
    resetTexts() {
      this.fillTexts.length = 0;
    },
  };
  const raw: Record<string, unknown> = {
    fillStyle: '#0B0F1A',
    strokeStyle: '#EDE6D6',
    textAlign: 'left',
    textBaseline: 'middle',
    lineWidth: 1,
    lineJoin: 'miter',
    lineCap: 'butt',
    miterLimit: 10,
    get font(): string {
      return font;
    },
    set font(v: string) {
      font = v;
    },
    get globalAlpha(): number {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      globalAlpha = v;
    },
    setTransform: noop,
    clearRect: noop,
    save: noop,
    restore: noop,
    setLineDash: noop,
    translate: noop,
    scale: noop,
    rotate: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    quadraticCurveTo: noop,
    bezierCurveTo: noop,
    arc: noop,
    ellipse: noop,
    rect: noop,
    clip: noop,
    fill: noop,
    stroke: noop,
    fillRect: noop,
    strokeRect: noop,
    strokeText: noop,
    createLinearGradient: () => ({ addColorStop: noop }),
    createRadialGradient: () => ({ addColorStop: noop }),
    drawImage: noop,
    fillText(text: string): void {
      spy.fillTexts.push(text);
    },
    measureText(text: string): { width: number } {
      spy.measureTextCalls += 1;
      return { width: text.length * spy.charWidthPx };
    },
  };
  (spy as { ctx: CanvasRenderingContext2D }).ctx = raw as unknown as CanvasRenderingContext2D;
  return spy;
}

function makeThrowingLengthArray<T>(): T[] {
  return new Proxy<T[]>([], {
    get(target, prop, receiver) {
      if (prop === 'length') {
        throw new Error('hostile length getter');
      }
      return Reflect.get(target, prop, receiver);
    },
  });
}

afterEach(() => {
  releaseBossStageContextCaches();
  if (activeEnv !== null) {
    activeEnv.restore();
    activeEnv = null;
  }
});

// =============================================================================
// 1. [AUD-12A-3][P1] src/ui/hud.ts — Sparse 5e7 DoS Caps & Scratch Clearing
// =============================================================================

describe('[AUD-12A-3][P1] hud.ts sparse 5e7 array caps, throwing .length safety & scratch shrinking', () => {
  it('completes battle update & target popover in <50ms with sparse length=5e7 activeSkills, foes, allies, and codex.entries', () => {
    activeEnv = installFakeEnv();
    const hud = mountHud(activeEnv.host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onAttemptPact: () => {},
      onCycleTarget: () => {},
    });
    const baseVm = createPreviewViewModelSource('battle').getSnapshot();
    const baseBattle = baseVm.battle!;
    const baseFoe = baseBattle.foes[0]!;
    const baseAlly = baseBattle.allies[0]!;
    const baseSkill = baseBattle.activeSkills![0]!;
    const baseBinding = baseBattle.binding!;

    let skillNameReads = 0;
    let skillRowTargetReads = 0;
    const guardedSkill: SkillSlotView = { ...baseSkill, rowTarget: 'back', castable: true };
    Object.defineProperty(guardedSkill, 'name', {
      enumerable: true,
      get() {
        skillNameReads += 1;
        return '穿影刺';
      },
    });
    Object.defineProperty(guardedSkill, 'rowTarget', {
      enumerable: true,
      get() {
        skillRowTargetReads += 1;
        return 'back';
      },
    });

    const sparseSkills: SkillSlotView[] = [];
    sparseSkills[0] = guardedSkill;
    sparseSkills.length = 5e7;

    const frontFoe: UnitView = {
      ...baseFoe,
      instanceId: 'sparse-front-foe',
      speciesId: 'sparse-species-1',
      name: '石磐守卫',
      row: 'front',
      hp: 45,
      maxHp: 60,
    };
    const backFoe: UnitView = {
      ...baseFoe,
      instanceId: 'sparse-back-foe',
      speciesId: 'sparse-species-2',
      name: '幽鸣影兽',
      row: 'back',
      hp: 30,
      maxHp: 50,
    };
    const sparseFoes: UnitView[] = [];
    sparseFoes[0] = frontFoe;
    sparseFoes[1] = backFoe;
    sparseFoes.length = 5e7;

    const activeAlly: UnitView = {
      ...baseAlly,
      instanceId: 'sparse-ally-0',
      isActive: true,
      hp: 50,
      maxHp: 60,
    };
    const sparseAllies: UnitView[] = [];
    sparseAllies[0] = activeAlly;
    sparseAllies.length = 5e7;

    const sparseCodexEntries: CodexView['entries'][number][] = [];
    if (baseVm.codex.entries[0] !== undefined) {
      sparseCodexEntries[0] = {
        ...baseVm.codex.entries[0],
        speciesId: 'sparse-species-1',
        boundCount: 2,
      };
    }
    sparseCodexEntries.length = 5e7;

    const sparseBattle: BattleView = {
      ...baseBattle,
      foes: sparseFoes,
      allies: sparseAllies,
      activeSkills: sparseSkills,
      livingFoeCount: undefined,
      hasExplicitTarget: false,
      selectedTargetName: '石磐守卫',
      selectedTargetRow: 'front',
      binding: {
        ...baseBinding,
        targetInstanceId: 'sparse-front-foe',
        targetSpeciesId: '',
        targetName: '石磐守卫',
        conditionMet: true,
        attemptsRemaining: 2,
        maxAttempts: 3,
      },
    };
    const sparseVm: UiViewModel = {
      ...baseVm,
      party: [activeAlly],
      codex: {
        ...baseVm.codex,
        entries: sparseCodexEntries,
      },
      battle: sparseBattle,
    };

    try {
      const t0 = performance.now();
      expect(() => hud.update(sparseVm)).not.toThrow();
      const updateMs = performance.now() - t0;

      // Single-read check strictly across hud.update() before opening separate target popover
      expect(skillNameReads).toBeLessThanOrEqual(1);
      expect(skillRowTargetReads).toBeLessThanOrEqual(2);

      const t1 = performance.now();
      expect(() => hud.toggleTargetPopover?.()).not.toThrow();
      const popoverMs = performance.now() - t1;

      expect(updateMs, `sparse 5e7 battle hud.update took ${updateMs.toFixed(1)}ms`).toBeLessThan(50);
      expect(popoverMs, `sparse 5e7 toggleTargetPopover took ${popoverMs.toFixed(1)}ms`).toBeLessThan(50);

      // Valid items at index 0..1 rendered accurately
      const pactBtn = activeEnv.host.findByClass('nc-battle-action-btn--pact')!;
      expect(pactBtn.disabled).toBe(false);
      const codexPill = activeEnv.host.findByClass('nc-binding-codex-pill')!;
      expect(codexPill.hidden).toBe(false);
      expect(codexPill.textContent).toBe('✓ 已入谱');
    } finally {
      hud.destroy();
    }
  }, 20_000);

  it('completes relic & synergy update in <50ms with sparse length=5e7 relics, per-relic synergyTags, and relicSynergies', () => {
    activeEnv = installFakeEnv();
    const hud = mountHud(activeEnv.host as unknown as HTMLElement, {});
    const baseVm = createPreviewViewModelSource('dungeon').getSnapshot();

    const sparseTags: NonNullable<RelicView['synergyTags']>[number][] = [];
    sparseTags[0] = { tag: 'corrode', label: '蚀渊' };
    sparseTags.length = 5e7;

    let relicNameReads = 0;
    let synergyLabelReads = 0;
    const validRelic: RelicView = {
      id: 'sparse-r-0',
      name: '古青铜铃',
      category: 'combat',
      upside: '首击增伤 +12%',
      downside: '无',
      charges: 2,
      active: true,
      synergyTags: sparseTags,
    };
    Object.defineProperty(validRelic, 'name', {
      enumerable: true,
      get() {
        relicNameReads += 1;
        return '古青铜铃';
      },
    });

    const sparseRelics: RelicView[] = [];
    sparseRelics[0] = validRelic;
    sparseRelics.length = 5e7;

    const validSynergy: RelicSynergyBadgeView = {
      tag: 'corrode',
      label: '蚀渊',
      tier: 1,
      count: 2,
      nextThreshold: 3,
      pillLabel: '✦ 蚀渊 2件',
      tooltip: '蚀渊 2件：破甲+2',
      activeBonusSummary: '破甲+2',
      nextBonusSummary: '蚀伤+4',
    };
    Object.defineProperty(validSynergy, 'label', {
      enumerable: true,
      get() {
        synergyLabelReads += 1;
        return '蚀渊';
      },
    });

    const sparseSynergies: RelicSynergyBadgeView[] = [];
    sparseSynergies[0] = validSynergy;
    sparseSynergies.length = 5e7;

    try {
      const t0 = performance.now();
      expect(() =>
        hud.update({
          ...baseVm,
          relics: sparseRelics,
          relicSynergies: sparseSynergies,
        }),
      ).not.toThrow();
      const elapsedMs = performance.now() - t0;

      expect(elapsedMs, `sparse 5e7 relics/synergies took ${elapsedMs.toFixed(1)}ms`).toBeLessThan(50);
      expect(relicNameReads).toBeLessThanOrEqual(1);
      expect(synergyLabelReads).toBeLessThanOrEqual(1);
      const relicCountEl = activeEnv.host.findByClass('nc-relic-count')!;
      expect(relicCountEl.textContent).toBe('1 件');
      const synPills = activeEnv.host.findAllByClass('nc-synergy-pill');
      expect(synPills.length).toBe(1);
    } finally {
      hud.destroy();
    }
  }, 20_000);

  it('survives throwing .length getters, enforces AUD-12A-3 caps, and shrinks/clears mount-scoped scratch arrays in hud.ts', () => {
    activeEnv = installFakeEnv();
    const hud = mountHud(activeEnv.host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onAttemptPact: () => {},
      onCycleTarget: () => {},
    });
    const baseBattleVm = createPreviewViewModelSource('battle').getSnapshot();
    const baseExploreVm = createPreviewViewModelSource('dungeon').getSnapshot();

    try {
      // Hostile arrays whose `.length` getter throws must degrade cleanly to 0 without throwing
      expect(() =>
        hud.update({
          ...baseBattleVm,
          relics: makeThrowingLengthArray<RelicView>(),
          relicSynergies: makeThrowingLengthArray<RelicSynergyBadgeView>(),
          battle: {
            ...baseBattleVm.battle!,
            foes: makeThrowingLengthArray<UnitView>(),
            allies: makeThrowingLengthArray<UnitView>(),
            activeSkills: makeThrowingLengthArray<SkillSlotView>(),
          },
        }),
      ).not.toThrow();

      // Transition battle -> explore cleanly clears binding & scratch buffers
      expect(() => hud.update(baseBattleVm)).not.toThrow();
      expect(() => hud.update(baseExploreVm)).not.toThrow();

      // Source-level white-box verification of exact AUD-12A-3 caps & scratch shrinking
      const hudSrc = readRepoFile('src/ui/hud.ts');
      expect(hudSrc).toContain('MAX_HUD_ACTIVE_SKILLS = 16');
      expect(hudSrc).toContain('MAX_HUD_BATTLE_UNITS = 16');
      expect(hudSrc).toContain('MAX_HUD_RELIC_SYNERGIES = 64');
      expect(hudSrc).toContain('MAX_HUD_RELICS = 256');
      expect(hudSrc).toContain('MAX_HUD_RELIC_TAGS = 16');
      expect(hudSrc).toContain('MAX_HUD_CODEX_ENTRIES = 512');

      // Zero uncapped higher-order scans on foes / foesList
      expect(hudSrc).not.toContain('foes.find(');
      expect(hudSrc).not.toContain('foesList.filter(');
      expect(hudSrc).not.toContain('foesList.some(');
      expect(hudSrc).not.toContain('foesList.find(');
      expect(hudSrc).not.toContain('foesList.indexOf(');

      // Scratch shrinking/clearing in renderBinding, renderRelicSynergies, renderRelics
      const renderBindingIdx = hudSrc.indexOf('function renderBinding(');
      const renderBindingEnd = hudSrc.indexOf('const onCodexClick =', renderBindingIdx);
      expect(renderBindingEnd).toBeGreaterThan(renderBindingIdx);
      const renderBindingBody = hudSrc.slice(renderBindingIdx, renderBindingEnd);
      expect(renderBindingBody).toContain('scratchSkillRowTargets.length = 0');
      expect(renderBindingBody).toContain('scratchSkillRowTargets.length = activeSkillsCount');
      expect(renderBindingBody).toContain('scratchSkillNames.length = activeSkillsCount');
      expect(renderBindingBody).toContain('scratchSkillKeyHints.length = activeSkillsCount');
      expect(renderBindingBody).toContain('scratchSkillCastables.length = activeSkillsCount');
      expect(renderBindingBody).toContain('scratchSkillBlockedReasons.length = activeSkillsCount');

      const renderSynergiesIdx = hudSrc.indexOf('function renderRelicSynergies(');
      const renderSynergiesBody = hudSrc.slice(renderSynergiesIdx, renderSynergiesIdx + 4500);
      expect(renderSynergiesBody).toContain('scratchSynergySnaps.length = activeCount');

      const renderRelicsIdx = hudSrc.indexOf('function renderRelics(');
      const renderRelicsBody = hudSrc.slice(renderRelicsIdx, renderRelicsIdx + 4500);
      expect(renderRelicsBody).toContain('slot.synergyTags.length = tagCount');
      expect(renderRelicsBody).toContain('scratchRelicSnaps.length = count');
    } finally {
      hud.destroy();
    }
  });
});

// =============================================================================
// 2. [AUD-12A-3][P1] src/ui/shrineOfferModal.ts — Sparse 5e7 & Scratch Clear
// =============================================================================

describe('[AUD-12A-3][P1] shrineOfferModal.ts sparse 5e7 synergyPreviews cap & scratch clearing', () => {
  it('completes shrine offer update in <50ms with sparse length=5e7 synergyPreviews and preserves single-read semantics', () => {
    activeEnv = installFakeEnv();
    const modal = mountShrineOfferModal(activeEnv.host as unknown as HTMLElement, {
      onPick: () => {},
      onSkip: () => {},
    });

    let tagReads = 0;
    let bonusReads = 0;
    const validPreview: NonNullable<ShrineOfferView['options'][number]['synergyPreviews']>[number] = {
      tag: 'corrode',
      tagLabel: '蚀渊',
      willActivateTier: 1,
      currentTier: 0,
      nextTier: 1,
      currentCount: 1,
      nextCount: 2,
      threshold: 2,
      chipLabel: '蚀渊 1→2',
      bonusSummary: '破甲+2',
      teaserBonusSummary: '',
    };
    Object.defineProperty(validPreview, 'tag', {
      enumerable: true,
      get() {
        tagReads += 1;
        return 'corrode';
      },
    });
    Object.defineProperty(validPreview, 'bonusSummary', {
      enumerable: true,
      get() {
        bonusReads += 1;
        return '破甲+2';
      },
    });

    const sparsePreviews: NonNullable<ShrineOfferView['options'][number]['synergyPreviews']>[number][] = [];
    sparsePreviews[0] = validPreview;
    sparsePreviews.length = 5e7;

    const offer: ShrineOfferView = {
      shrineId: 'shrine-sparse-1',
      source: 'shrine',
      options: [
        {
          id: 'r-sparse-opt',
          name: '古坛青铜铃',
          category: 'combat',
          upside: '首击增伤 +15%',
          downside: '无',
          charges: null,
          active: true,
          synergyPreviews: sparsePreviews,
        },
      ],
    };

    try {
      const t0 = performance.now();
      expect(() => modal.update(offer)).not.toThrow();
      const elapsedMs = performance.now() - t0;

      expect(elapsedMs, `sparse 5e7 shrineOfferModal.update took ${elapsedMs.toFixed(1)}ms`).toBeLessThan(50);
      expect(tagReads).toBeLessThanOrEqual(1);
      expect(bonusReads).toBeLessThanOrEqual(1);
      const chips = activeEnv.host.findAllByClass('nc-shrine-synergy-chip');
      expect(chips.length).toBe(1);
      expect(chips[0]!.textContent).toBe('蚀渊 1→2');

      // Throwing `.length` getter on synergyPreviews degrades safely
      expect(() =>
        modal.update({
          shrineId: 'shrine-throw-len',
          source: 'shrine',
          options: [
            {
              id: 'r-throw-len',
              name: '玄玉残章',
              category: 'dungeon',
              upside: '视野 +1',
              downside: '无',
              charges: null,
              active: true,
              synergyPreviews: makeThrowingLengthArray(),
            },
          ],
        }),
      ).not.toThrow();

      // Cap enforcement at MAX_SHRINE_SYNERGY_PREVIEWS = 32 (40 previews -> 3 visible + 29 collapsed)
      const manyPreviews = Array.from({ length: 40 }, (_, i) => ({
        tag: 'corrode' as const,
        tagLabel: `蚀${i}`,
        willActivateTier: null,
        currentTier: 0 as const,
        nextTier: 0 as const,
        currentCount: 0,
        nextCount: 1,
        threshold: 2 as const,
        chipLabel: `蚀${i} 0→1`,
        bonusSummary: '',
        teaserBonusSummary: '',
      }));
      modal.update({
        shrineId: 'shrine-cap-40',
        source: 'shrine',
        options: [
          {
            id: 'r-cap-40',
            name: '百纹玉璧',
            category: 'pact',
            upside: '结契率 +10%',
            downside: '无',
            charges: null,
            active: true,
            synergyPreviews: manyPreviews,
          },
        ],
      });
      const moreChip = activeEnv.host.findByClass('nc-shrine-synergy-chip--more')!;
      expect(moreChip).not.toBeNull();
      expect(moreChip.textContent).toBe('+29 共鸣词条');

      // Closing modal clears state cleanly
      modal.update(null);
      expect(modal.isOpen()).toBe(false);

      // Source white-box check for MAX_SHRINE_SYNERGY_PREVIEWS & scratch clearing on close/shrink
      const src = readRepoFile('src/ui/shrineOfferModal.ts');
      expect(src).toContain('MAX_SHRINE_SYNERGY_PREVIEWS = 32');
      expect(src).toContain('optSnap.previews.length = pCount');
      const closeIdx = src.indexOf('if (offer == null || validOptions.length === 0)');
      const closeBlock = src.slice(closeIdx, closeIdx + 1600);
      expect(closeBlock).toContain('scratchShrineOptions.length = 0');
    } finally {
      modal.destroy();
    }
  }, 20_000);
});

// =============================================================================
// 3. [AUD-12A-4][P1] src/render/bossStage.ts — Sparse 1e8 & STATUS_SNAP Clear
// =============================================================================

function makeBaseBossView(): BossStageHudView {
  return {
    archetypeId: 'f3_abyss',
    bossName: '渊蚀兽',
    bossTitle: '渊蚀守坛',
    clan: 'corrode',
    element: 'water',
    hp: 90,
    maxHp: 120,
    shield: 18,
    phase: 1,
    maxPhases: 2,
    phaseTitle: '渊潮凝盾',
    phaseThresholdsBp: [5000],
    weakness: 1,
    enrageStacks: 0,
    effectiveHostility: 12,
    statuses: [{ id: 'vulnerable', label: '易伤', stacks: 2 }],
    isSelectedTarget: true,
    hasLivingAdds: false,
    charge: null,
    intentSummary: '渊潮重击',
  };
}

describe('[AUD-12A-4][P1] bossStage.ts sparse 1e8 caps, STATUS_SNAP_* finally clear & cache release cleanup', () => {
  it('completes drawBossHudBar in <50ms with sparse length=1e8 statuses and phaseThresholdsBp and renders index-0 entries', () => {
    const spy = createBossCanvasSpy(10);
    const sparseStatuses: BossStageStatusView[] = [];
    sparseStatuses[0] = { id: 'vulnerable', label: '易伤', stacks: 2 };
    sparseStatuses.length = 1e8;

    const sparseThresholds: number[] = [];
    sparseThresholds[0] = 5000;
    sparseThresholds.length = 1e8;

    const view: BossStageHudView = {
      ...makeBaseBossView(),
      statuses: sparseStatuses,
      phaseThresholdsBp: sparseThresholds,
    };

    const t0 = performance.now();
    expect(() => drawBossHudBar(spy.ctx, view, 0.5, false, 1280)).not.toThrow();
    const elapsedMs = performance.now() - t0;

    expect(elapsedMs, `sparse 1e8 drawBossHudBar took ${elapsedMs.toFixed(1)}ms`).toBeLessThan(50);
    expect(spy.fillTexts).toContain('易伤×2');
    expect(spy.fillTexts).toContain('50%');

    // Throwing `.length` getter degrades cleanly
    expect(() =>
      drawBossHudBar(
        spy.ctx,
        {
          ...makeBaseBossView(),
          statuses: makeThrowingLengthArray<BossStageStatusView>(),
          phaseThresholdsBp: makeThrowingLengthArray<number>(),
        },
        0.5,
        false,
        1280,
      ),
    ).not.toThrow();
  }, 20_000);

  it('caps boss statuses at 32, clears STATUS_SNAP_* on normal return / exception / releaseBossStageContextCaches, and clears STATUS_DRAW_* on global reset', () => {
    const spy = createBossCanvasSpy(10);

    // 1. Cap at MAX_BOSS_STATUSES = 32: put 32 corrode statuses + 1 vulnerable status at index 32
    const manyStatuses: BossStageStatusView[] = Array.from({ length: 33 }, (_, i) =>
      i < 32
        ? { id: 'corrode', label: '蚀', stacks: i + 1 }
        : { id: 'vulnerable', label: '易伤', stacks: 9 },
    );
    drawBossHudBar(spy.ctx, { ...makeBaseBossView(), statuses: manyStatuses }, 0.5, false, 1280);
    // Index 32 (vulnerable) is beyond cap 32, so it MUST NOT be drawn as priority pill
    expect(spy.fillTexts).not.toContain('易伤×9');

    // 2. Mid-loop exception in statuses[1] still leaves clean scratch state on next draw
    const throwingStatus = { id: 'corrode', label: '蚀', stacks: 1 } as BossStageStatusView;
    Object.defineProperty(throwingStatus, 'stacks', {
      enumerable: true,
      get() {
        throw new Error('boom mid-status');
      },
    });
    expect(() =>
      drawBossHudBar(
        spy.ctx,
        {
          ...makeBaseBossView(),
          statuses: [{ id: 'vulnerable', label: '易伤', stacks: 3 }, throwingStatus],
        },
        0.5,
        false,
        1280,
      ),
    ).toThrow('boom mid-status');

    spy.resetTexts();
    drawBossHudBar(
      spy.ctx,
      { ...makeBaseBossView(), statuses: [{ id: 'ember', label: '烬', stacks: 1 }] },
      0.5,
      false,
      1280,
    );
    expect(spy.fillTexts).toContain('烬×1');
    expect(spy.fillTexts).not.toContain('易伤×3');

    // 3. prewarmBossStageMetrics & releaseBossStageContextCaches global + per-ctx work cleanly
    const siblingSpy = createBossCanvasSpy(10);
    prewarmBossStageMetrics(spy.ctx);
    drawBossHudBar(siblingSpy.ctx, makeBaseBossView(), 0.5, false, 1280);
    const siblingWarmMeasures = siblingSpy.measureTextCalls;
    releaseBossStageContextCaches(spy.ctx);
    drawBossHudBar(siblingSpy.ctx, makeBaseBossView(), 0.75, false, 1280);
    expect(siblingSpy.measureTextCalls).toBe(siblingWarmMeasures);
    releaseBossStageContextCaches();

    // 4. White-box source verification for AUD-12A-4 caps + finally + releaseBossStageContextCaches
    const src = readRepoFile('src/render/bossStage.ts');
    expect(src).toContain('MAX_BOSS_STATUSES = 32');
    expect(src).toContain('MAX_BOSS_PHASE_THRESHOLDS = 16');

    const drawHudStart = src.indexOf('export function drawBossHudBar(');
    const drawHudEnd = src.indexOf('\nexport ', drawHudStart + 32);
    expect(drawHudEnd).toBeGreaterThan(drawHudStart);
    const drawHudBody = src.slice(drawHudStart, drawHudEnd);
    expect(drawHudBody).toContain('MAX_BOSS_STATUSES');
    expect(drawHudBody).toContain('MAX_BOSS_PHASE_THRESHOLDS');
    expect(drawHudBody).toContain('finally');
    expect(drawHudBody).toContain('STATUS_SNAP_IDS.length = 0');
    expect(drawHudBody).toContain('STATUS_SNAP_LABELS.length = 0');
    expect(drawHudBody).toContain('STATUS_SNAP_STACKS.length = 0');
    expect(drawHudBody).toContain('STATUS_SNAP_PRIORITY.length = 0');

    const prewarmStart = src.indexOf('function prewarmBossHudViewMetrics(');
    const prewarmBody = src.slice(prewarmStart, prewarmStart + 3500);
    expect(prewarmBody).toContain('MAX_BOSS_STATUSES');
    expect(prewarmBody).toContain('MAX_BOSS_PHASE_THRESHOLDS');

    const releaseStart = src.indexOf('export function releaseBossStageContextCaches(');
    const releaseBody = src.slice(releaseStart, releaseStart + 1800);
    expect(releaseBody).toMatch(/clearBossStatusSnapScratch|STATUS_SNAP_IDS\.length = 0/);
    expect(releaseBody).toMatch(/clearBossStatusDrawScratch|STATUS_DRAW_IDS/);
  });
});

// =============================================================================
// 4. [AUD-12A-6][P2] src/ui/hud.ts — Null/Missing vm, vm.dungeon, vm.codex
// =============================================================================

describe('[AUD-12A-6][P2] hud.update() null/missing vm, vm.dungeon & vm.codex guards', () => {
  it('safely returns on null/undefined/primitive vm and tolerates null/missing dungeon & codex in explore & battle with zero TypeError', () => {
    activeEnv = installFakeEnv();
    const hud = mountHud(activeEnv.host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onAttemptPact: () => {},
      onCycleTarget: () => {},
    });
    const exploreVm = createPreviewViewModelSource('dungeon').getSnapshot();
    const battleVm = createPreviewViewModelSource('battle').getSnapshot();

    try {
      // 1. Null / undefined / primitive vm -> early no-op return, zero throw
      expect(() => hud.update(null as unknown as UiViewModel)).not.toThrow();
      expect(() => hud.update(undefined as unknown as UiViewModel)).not.toThrow();
      expect(() => hud.update('malformed-vm' as unknown as UiViewModel)).not.toThrow();

      // 2. Hydrate normal explore VM first so minimap & floor title are populated
      hud.update(exploreVm);
      const minimapPanel = activeEnv.host.findByClass('nc-minimap-panel')!;
      const floorBadge = activeEnv.host.findByClass('nc-floor-badge')!;
      const floorTitle = activeEnv.host.findByClass('nc-floor-title')!;
      const turnPill = activeEnv.host.findByClass('nc-meta-pill')!;
      const turnValue = turnPill.children[1]!;
      const codexPct = activeEnv.host.findByClass('nc-codex-btn-pct')!;
      const codexText = codexPct.parentElement!.children[0]!;
      expect(minimapPanel.hidden).toBe(false);

      // 3. Update with null dungeon & null codex -> zero TypeError, safe defaults, minimap hidden
      expect(() =>
        hud.update({
          ...exploreVm,
          dungeon: null as unknown as DungeonView,
          codex: null as unknown as CodexView,
        }),
      ).not.toThrow();
      expect(minimapPanel.hidden).toBe(true);
      expect(floorBadge.textContent).toBe('第 1/1 层');
      expect(floorTitle.textContent).toBe('');
      expect(turnValue.textContent).toBe('0');
      expect(codexText.textContent).toBe('兽谱 (0/0)');
      expect(codexPct.textContent).toBe('0%');

      // Window resize while lastDungeonView === null must not throw
      expect(() => {
        activeEnv!.dispatchWindowEvent('resize');
        activeEnv!.flushAllRafs();
      }).not.toThrow();

      // 4. Battle phase with missing/undefined dungeon & codex -> zero TypeError, codex pill hidden
      expect(() =>
        hud.update({
          ...battleVm,
          dungeon: undefined as unknown as DungeonView,
          codex: undefined as unknown as CodexView,
        }),
      ).not.toThrow();
      expect(minimapPanel.hidden).toBe(true);
      const bindingCodexPill = activeEnv.host.findByClass('nc-binding-codex-pill')!;
      expect(bindingCodexPill.hidden).toBe(true);

      // 5. Recovery to valid explore VM restores minimap & topbar cleanly
      expect(() => hud.update(exploreVm)).not.toThrow();
      expect(minimapPanel.hidden).toBe(false);
    } finally {
      hud.destroy();
    }
  });

  it('[R152-1/2/3/4] caps sparse party affixes/statuses, turnOrder/enemyIntents & boss phaseThresholdsBp, single-reads battle.foes/allies & vm.dungeon/codex, and clears stale lastMinimapDungeonRef', () => {
    activeEnv = installFakeEnv();
    const hud = mountHud(activeEnv.host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onAttemptPact: () => {},
      onCycleTarget: () => {},
    });
    const exploreVm = createPreviewViewModelSource('dungeon').getSnapshot();
    const bossVm = createPreviewViewModelSource('battle').getSnapshot();

    try {
      // [R152-3] Strict <=1 getter reads on vm.dungeon, vm.codex & dungeon.* fields
      let vmDungeonReads = 0;
      let vmCodexReads = 0;
      let hostilityReads = 0;
      let chasingReads = 0;
      let isBossFloorReads = 0;
      let floorTitleReads = 0;
      let floorTelemetryReads = 0;
      let exploredPctReads = 0;
      const baseDungeon = { ...exploreVm.dungeon };
      const trackedDungeon = { ...baseDungeon } as DungeonView;
      Object.defineProperties(trackedDungeon, {
        floorHostility: {
          enumerable: true,
          get() {
            hostilityReads += 1;
            return 12;
          },
        },
        chasingCount: {
          enumerable: true,
          get() {
            chasingReads += 1;
            return 1;
          },
        },
        isBossFloor: {
          enumerable: true,
          get() {
            isBossFloorReads += 1;
            return false;
          },
        },
        floorTitle: {
          enumerable: true,
          get() {
            floorTitleReads += 1;
            return '第一层 · 残灯古庭';
          },
        },
        floorTelemetry: {
          enumerable: true,
          get() {
            floorTelemetryReads += 1;
            return undefined;
          },
        },
        exploredPct: {
          enumerable: true,
          get() {
            exploredPctReads += 1;
            return 42;
          },
        },
      });
      const trackedVm = { ...exploreVm } as UiViewModel;
      Object.defineProperties(trackedVm, {
        dungeon: {
          enumerable: true,
          get() {
            vmDungeonReads += 1;
            return trackedDungeon;
          },
        },
        codex: {
          enumerable: true,
          get() {
            vmCodexReads += 1;
            return exploreVm.codex;
          },
        },
      });

      hud.update(trackedVm);
      expect(vmDungeonReads, 'vm.dungeon must be read <= 1 time per hud.update()').toBeLessThanOrEqual(1);
      expect(vmCodexReads, 'vm.codex must be read <= 1 time per hud.update()').toBeLessThanOrEqual(1);
      expect(hostilityReads, 'dungeon.floorHostility must be read <= 1 time').toBeLessThanOrEqual(1);
      expect(chasingReads, 'dungeon.chasingCount must be read <= 1 time').toBeLessThanOrEqual(1);
      expect(isBossFloorReads, 'dungeon.isBossFloor must be read <= 1 time').toBeLessThanOrEqual(1);
      expect(floorTitleReads, 'dungeon.floorTitle must be read <= 1 time').toBeLessThanOrEqual(1);
      expect(floorTelemetryReads, 'dungeon.floorTelemetry must be read <= 1 time').toBeLessThanOrEqual(1);
      expect(exploredPctReads, 'dungeon.exploredPct must be read <= 1 time').toBeLessThanOrEqual(1);

      // [R152-4] Passing dungeon: null must clear lastMinimapDungeonRef so re-passing the same reference re-scans cells instead of hitting sameRefAndViewport cache
      let baseDungeonCellsReads = 0;
      const recheckDungeon = { ...baseDungeon } as DungeonView;
      Object.defineProperty(recheckDungeon, 'cells', {
        enumerable: true,
        get() {
          baseDungeonCellsReads += 1;
          return baseDungeon.cells;
        },
      });
      hud.update({ ...exploreVm, dungeon: recheckDungeon });
      const readsAfterFirst = baseDungeonCellsReads;
      expect(readsAfterFirst).toBeGreaterThan(0);
      hud.update({ ...exploreVm, dungeon: null as unknown as DungeonView });
      hud.update({ ...exploreVm, dungeon: recheckDungeon });
      expect(
        baseDungeonCellsReads,
        're-supplying the same dungeon object after dungeon: null must not hit stale lastMinimapDungeonRef cache',
      ).toBeGreaterThan(readsAfterFirst);

      // [R152-1] 5e7 sparse party affixes/statuses, battle.turnOrder, battle.enemyIntents, and bossStage.phaseThresholdsBp
      const makeSparse = <T>(length: number, entries: readonly (readonly [number, T])[]): T[] => {
        const arr: T[] = [];
        for (const [idx, val] of entries) {
          arr[idx] = val;
        }
        arr.length = length;
        return arr;
      };
      const sparseAffixes = makeSparse(50_000_000, [
        [0, { id: 'af_test', name: '夜刃', summary: '首击 +10%', polarity: 'positive' as const }],
      ]);
      const sparseStatuses = makeSparse(50_000_000, [
        [0, { id: 'corrode', tone: 'debuff' as const, shortLabel: '蚀', stacks: 2, duration: 2 }],
      ]);
      const sparseTurnOrder = makeSparse(50_000_000, [
        [0, { instanceId: bossVm.battle!.foes[0]!.instanceId, spd: 18, name: '首领', side: 'foe' as const }],
      ]);
      const sparseIntents = makeSparse(50_000_000, [
        [0, { actorUid: bossVm.battle!.foes[0]!.instanceId, summary: '重击 14', damage: 14, kind: 'attack' as const }],
      ]);
      const sparseThresholds = makeSparse<number>(50_000_000, [[0, 6000], [1, 3000]]);
      const sparseParty = bossVm.party.map((u, idx) =>
        idx === 0
          ? {
              ...u,
              affixes: sparseAffixes,
              statuses: sparseStatuses,
            }
          : u,
      );
      const baseBossStage = bossVm.battle!.bossStage ?? {
        archetypeId: 'f3_abyss' as const,
        bossTitle: '裂渊古兽',
        bossName: '裂渊古兽',
        clan: 'corrode' as const,
        element: 'water' as const,
        phase: 1 as const,
        maxPhases: 3 as const,
        phaseTitle: '寒潮凝甲',
        intentSummary: '蓄势重击',
        hp: 120,
        maxHp: 120,
        shield: 12,
        weakness: 0,
        enrageStacks: 0,
        effectiveHostility: 10,
        charge: null,
        phaseThresholdsBp: [6000, 3000],
      };
      const sparseBossBattle: BattleView = {
        ...bossVm.battle!,
        turnOrder: sparseTurnOrder as unknown as BattleView['turnOrder'],
        enemyIntents: sparseIntents as unknown as BattleView['enemyIntents'],
        bossStage: {
          ...baseBossStage,
          phase: 1,
          maxPhases: 3,
          phaseThresholdsBp: sparseThresholds,
        },
      };
      const t0 = performance.now();
      hud.update({ ...bossVm, party: sparseParty, battle: sparseBossBattle });
      hud.toggleTargetPopover?.();
      const elapsed = performance.now() - t0;
      expect(elapsed, `R152-1 sparse party/turnOrder/intents/bossThresholds took ${elapsed.toFixed(1)}ms`).toBeLessThan(80);
      hud.closeTargetPopover?.();

      // [R152-2] Flipping battle.foes / battle.allies getters inside collectBattleLogEvents must NOT throw TypeError
      let foesGetCount = 0;
      let alliesGetCount = 0;
      const flippingBattle = {
        ...bossVm.battle!,
        turn: (bossVm.battle!.turn ?? 1) + 1,
        logEvents: [
          {
            turn: 2,
            kind: 'attack',
            actorName: '夜兽',
            targetName: '首领',
            summary: '造成 12 伤',
          },
        ],
      } as unknown as BattleView;
      Object.defineProperties(flippingBattle, {
        foes: {
          enumerable: true,
          get() {
            foesGetCount += 1;
            return foesGetCount <= 4 ? bossVm.battle!.foes : null;
          },
        },
        allies: {
          enumerable: true,
          get() {
            alliesGetCount += 1;
            return alliesGetCount <= 4 ? bossVm.battle!.allies : null;
          },
        },
      });
      expect(() => hud.update({ ...bossVm, battle: flippingBattle })).not.toThrow();
    } finally {
      hud.destroy();
    }
  });

  it('[R152-5] shrineOfferModal single-reads offer.options & offer.shrineId and clears scratchShrineOptions on mid-snapshot throw', () => {
    activeEnv = installFakeEnv();
    const modal = mountShrineOfferModal(activeEnv.host as unknown as HTMLElement, {
      onPick: () => {},
      onSkip: () => {},
    });
    const baseRelic = {
      id: 'rel_r152_a',
      name: '古灯碎片',
      category: 'combat' as const,
      upside: '首击 +12%',
      downside: '最大气血 -4',
      synergyPreviews: [],
    };
    try {
      let optionsReads = 0;
      let shrineIdReads = 0;
      const singleReadOffer = { source: 'shrine' as const } as unknown as ShrineOfferView;
      Object.defineProperties(singleReadOffer, {
        shrineId: {
          enumerable: true,
          get() {
            shrineIdReads += 1;
            return 'shrine_r152_1';
          },
        },
        options: {
          enumerable: true,
          get() {
            optionsReads += 1;
            return [baseRelic];
          },
        },
      });
      modal.update(singleReadOffer);
      expect(optionsReads, 'offer.options must be read <= 1 time per update()').toBeLessThanOrEqual(1);
      expect(shrineIdReads, 'offer.shrineId must be read <= 1 time per update()').toBeLessThanOrEqual(1);

      // Throwing getter mid-snapshot must clear scratchShrineOptions (verify source try/catch & recovery)
      const throwingOpt = { id: 'rel_throw', name: '残器', category: 'combat' as const };
      Object.defineProperty(throwingOpt, 'upside', {
        enumerable: true,
        get() {
          throw new Error('mid-snapshot boom');
        },
      });
      expect(() =>
        modal.update({
          shrineId: 'shrine_r152_throw',
          options: [baseRelic, throwingOpt as unknown as typeof baseRelic],
        } as unknown as ShrineOfferView),
      ).toThrow('mid-snapshot boom');

      // Source contract: scratchShrineOptions cleared in catch around snapshot loop
      const shrineSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'src/ui/shrineOfferModal.ts'),
        'utf8',
      );
      expect(shrineSrc).toMatch(/try\s*\{\s*for\s*\(\s*let\s+idx\s*=\s*0;\s*idx\s*<\s*validCount;[\s\S]*?catch\s*\([^)]*\)\s*\{\s*scratchShrineOptions\.length\s*=\s*0;\s*throw/);
    } finally {
      modal.destroy();
    }
  });
});
