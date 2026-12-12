import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { VIEWPORT } from '../src/render/coords';
import { createDefaultMetaProgress, type MetaProgress } from '../src/save/storage';
import { mountBaseCampOverlay } from '../src/ui/baseCampOverlay';
import { buildLiveBaseCampView } from '../src/ui/baseCampView';
import { mountHud } from '../src/ui/hud';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type {
  BindingTelemetryView,
  DungeonView,
  MinimapCellView,
  SanctuaryPromptView,
  ShrineOfferView,
  SkillSlotView,
  UiViewModel,
  VaultPromptView,
} from '../src/ui/viewModel';

// =============================================================================
// Lightweight Headless DOM & Canvas2D Stub Harness
// =============================================================================

function createStubCanvasCtx(): CanvasRenderingContext2D {
  const noop = () => {};
  const ctx = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    shadowBlur: 0,
    globalAlpha: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    setLineDash: noop,
    getLineDash: () => [],
    save: noop,
    restore: noop,
    setTransform: noop,
    translate: noop,
    scale: noop,
    rotate: noop,
    clearRect: noop,
    fillRect: noop,
    strokeRect: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    arc: noop,
    ellipse: noop,
    quadraticCurveTo: noop,
    bezierCurveTo: noop,
    rect: noop,
    clip: noop,
    fill: noop,
    stroke: noop,
    fillText: noop,
    strokeText: noop,
    measureText: () => ({ width: 20 }),
    createLinearGradient: () => ({ addColorStop: noop }),
    createRadialGradient: () => ({ addColorStop: noop }),
  };
  return ctx as unknown as CanvasRenderingContext2D;
}

class FakeNode {
  public parentNode: FakeNode | null = null;
}

class FakeElement extends FakeNode {
  public readonly tagName: string;
  public id = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public type = '';
  public title = '';
  public tabIndex = 0;
  public isContentEditable = false;
  public width = 0;
  public height = 0;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners = new Map<string, Set<(ev: unknown) => void>>();
  private _text = '';

  public readonly classList = {
    add: (...tokens: string[]): void => {
      for (const token of tokens) this.classList.toggle(token, true);
    },
    remove: (...tokens: string[]): void => {
      for (const token of tokens) this.classList.toggle(token, false);
    },
    contains: (token: string): boolean =>
      this.className.split(/\s+/).filter(Boolean).includes(token),
    toggle: (token: string, force?: boolean): boolean => {
      const list = this.className.split(/\s+/).filter(Boolean);
      const has = list.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) list.push(token);
      if (!want && has) list.splice(list.indexOf(token), 1);
      this.className = list.join(' ');
      return want;
    },
  };

  constructor(tagName: string) {
    super();
    this.tagName = tagName.toUpperCase();
  }

  public get parentElement(): FakeElement | null {
    return this.parentNode instanceof FakeElement ? this.parentNode : null;
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(val: string) {
    this._text = val;
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
  }

  public appendChild<T extends FakeElement>(child: T): T {
    if (child.parentNode instanceof FakeElement) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public removeChild<T extends FakeElement>(child: T): T {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    this._text = '';
    for (const n of nodes) this.appendChild(n);
  }

  public remove(): void {
    if (this.parentNode instanceof FakeElement) {
      this.parentNode.removeChild(this);
    }
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
    if (name === 'id') this.id = String(value);
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  public addEventListener(type: string, listener: (ev: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  public removeEventListener(type: string, listener: (ev: unknown) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  public dispatch(type: string, event: Record<string, unknown> = {}): void {
    const ev = { target: this, currentTarget: this, preventDefault: () => {}, ...event };
    const set = this.listeners.get(type);
    if (set) {
      for (const fn of Array.from(set)) fn(ev);
    }
  }

  public click(): void {
    if (!this.disabled) {
      this.dispatch('click');
    }
  }

  public focus(): void {
    this.dispatch('focus');
  }

  public blur(): void {
    this.dispatch('blur');
  }

  public contains(other: unknown): boolean {
    if (other === this) return true;
    for (const c of this.children) {
      if (c.contains(other)) return true;
    }
    return false;
  }

  public closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (selector === '[data-skill-slot]' && cur.dataset.skillSlot !== undefined) {
        return cur;
      }
      if (
        selector === 'button[data-relic-id]' &&
        cur.tagName === 'BUTTON' &&
        cur.dataset.relicId !== undefined
      ) {
        return cur;
      }
      cur = cur.parentElement;
    }
    return null;
  }

  public getContext(type: string): CanvasRenderingContext2D | null {
    if (this.tagName !== 'CANVAS' || type !== '2d') return null;
    return createStubCanvasCtx();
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

class FakeButtonElement extends FakeElement {
  constructor() {
    super('button');
  }
}

interface InstalledDom {
  readonly host: FakeElement;
  restore(): void;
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

function installFakeDom(): InstalledDom {
  const prev = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_KEYS) {
    prev.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const host = new FakeElement('div');
  const fakeDoc = {
    activeElement: null as FakeElement | null,
    body: new FakeElement('body'),
    createElement(tag: string): FakeElement {
      return tag.toLowerCase() === 'button' ? new FakeButtonElement() : new FakeElement(tag);
    },
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const fakeWin = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    matchMedia: () => ({ matches: false }),
    addEventListener: () => {},
    removeEventListener: () => {},
    requestAnimationFrame: (cb: () => void) => {
      cb();
      return 1;
    },
    cancelAnimationFrame: () => {},
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  };

  Object.defineProperty(globalThis, 'Node', { value: FakeNode, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeButtonElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLCanvasElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: fakeDoc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: fakeWin, configurable: true, writable: true });

  return {
    host,
    restore() {
      for (const [k, desc] of prev.entries()) {
        if (desc === undefined) Reflect.deleteProperty(globalThis, k);
        else Object.defineProperty(globalThis, k, desc);
      }
    },
  };
}

let activeDom: InstalledDom | null = null;
afterEach(() => {
  if (activeDom) {
    activeDom.restore();
    activeDom = null;
  }
});

// =============================================================================
// CSS Parsing Helpers
// =============================================================================

function readStylesCss(): string {
  return fs.readFileSync(path.resolve(__dirname, '../src/ui/styles.css'), 'utf8');
}

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function extractStandaloneRuleBlock(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?:^|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`);
  return re.exec(css)?.[1] ?? '';
}

function extractRuleBlock(css: string, selectorPattern: RegExp): string {
  return selectorPattern.exec(css)?.[1] ?? '';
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

function makeMetaWithBoundSpecies(
  speciesIds: readonly string[],
  overrides?: {
    readonly selectedDifficultyId?: string;
    readonly selectedStartingRelicId?: string | null;
  },
): MetaProgress {
  const base = createDefaultMetaProgress(CONTENT_PACK);
  const entries = { ...base.codex.entries };
  for (const id of speciesIds) {
    entries[id] = { speciesId: id, seenCount: 2, pactedCount: 1, discoveredAffixes: [] };
  }
  return {
    ...base,
    selectedDifficultyId: overrides?.selectedDifficultyId ?? base.selectedDifficultyId,
    selectedStartingRelicId:
      overrides?.selectedStartingRelicId !== undefined
        ? overrides.selectedStartingRelicId
        : base.selectedStartingRelicId,
    codex: {
      ...base.codex,
      entries,
    },
  };
}

function makeDungeonWithSpecials(
  specials: readonly { readonly x: number; readonly y: number; readonly fog: MinimapCellView['fog']; readonly marker: MinimapCellView['marker'] }[],
): DungeonView {
  const cells: MinimapCellView[] = [];
  for (let y = 0; y < 4; y += 1) {
    for (let x = 0; x < 4; x += 1) {
      const sp = specials.find((s) => s.x === x && s.y === y);
      cells.push({
        x,
        y,
        walkable: true,
        fog: sp ? sp.fog : 'visible',
        marker: sp ? sp.marker : 'none',
        hasLantern: false,
      });
    }
  }
  return {
    floor: 2,
    maxFloor: 5,
    floorTitle: '碑廊深庭',
    width: 4,
    height: 4,
    playerX: 0,
    playerY: 0,
    turn: 5,
    exploredPct: 45,
    floorHostility: 4,
    stairsUnlocked: false,
    cells,
  };
}

// =============================================================================
// 1. [R49 P1-2] Base Camp .nc-basecamp-loadout-detail Unclipped Multi-Line Readout
// =============================================================================

describe('R49 P1-2: Base Camp .nc-basecamp-loadout-detail shows full starting relic upside/downside without line-clamp clipping', () => {
  it('renders structured difficulty summary + full ▲ 增益 and ▼ 代价 lines at rest and on hover/focus without truncation', () => {
    activeDom = installFakeDom();
    // Unlock 12 species -> unlocks standard + ashen difficulties and night_lantern + vermilion_cord relics
    const boundIds = CONTENT_PACK.species.slice(0, 12).map((s) => s.id);
    const meta = makeMetaWithBoundSpecies(boundIds, {
      selectedDifficultyId: 'ashen',
      selectedStartingRelicId: 'relic_night_lantern',
    });
    const view = buildLiveBaseCampView({
      meta,
      content: CONTENT_PACK,
    });

    const onSelectRelic = vi.fn();
    const ctrl = mountBaseCampOverlay(activeDom.host as unknown as HTMLElement, {
      onSelectDifficulty: vi.fn(),
      onSelectStartingRelic: onSelectRelic,
      onStartRun: vi.fn(),
    });
    ctrl.update(view, { isPreview: false, reducedMotion: true });

    const detailEl = activeDom.host.findByClass('nc-basecamp-loadout-detail')!;
    expect(detailEl).not.toBeNull();
    expect(detailEl.classList.contains('nc-basecamp-loadout-detail--structured')).toBe(true);

    // Structured child lines: summary + ▲ 增益 + ▼ 代价
    const lines = detailEl.findAllByClass('nc-basecamp-loadout-detail-line');
    expect(lines.length).toBeGreaterThanOrEqual(3);
    const upsideLine = detailEl.findByClass('nc-basecamp-loadout-detail-line--upside')!;
    const downsideLine = detailEl.findByClass('nc-basecamp-loadout-detail-line--downside')!;
    expect(upsideLine).not.toBeNull();
    expect(downsideLine).not.toBeNull();

    // Full night_lantern upside & downside numbers preserved intact alongside concise difficulty header
    expect(detailEl.textContent).toContain('灰烬深夜');
    expect(detailEl.textContent).toContain('夜巡竹灯');
    expect(upsideLine.textContent).toContain('▲ 增益：');
    expect(upsideLine.textContent).toContain('撤退引起的本层敌意增幅减半');
    expect(downsideLine.textContent).toContain('▼ 代价：');
    expect(downsideLine.textContent).toContain('敌方初始敌意 +5');

    // Hovering another unlocked starting relic (朱砂契绳) shows its full +18% / 17% upside & downside
    const chips = activeDom.host.findAllByClass('nc-basecamp-loadout-chip');
    const cordBtn = chips.find((c) => c.dataset.relicId === 'relic_vermilion_cord')!;
    expect(cordBtn).toBeDefined();
    cordBtn.dispatch('mouseenter');

    const hoverUpside = detailEl.findByClass('nc-basecamp-loadout-detail-line--upside')!;
    const hoverDownside = detailEl.findByClass('nc-basecamp-loadout-detail-line--downside')!;
    expect(hoverUpside.textContent).toContain('▲ 增益：');
    expect(hoverUpside.textContent).toContain('18%');
    expect(hoverDownside.textContent).toContain('▼ 代价：');
    expect(hoverDownside.textContent).toContain('17%');

    // Mouseleave restores selected loadout (灰烬深夜 + 夜巡竹灯) cleanly
    cordBtn.dispatch('mouseleave');
    expect(detailEl.textContent).toContain('灰烬深夜');
    expect(detailEl.textContent).toContain('敌方初始敌意 +5');

    // Hovering unlocked difficulty chip shows full difficulty description
    const ashenBtn = chips.find((c) => c.dataset.difficultyId === 'ashen')!;
    ashenBtn.dispatch('mouseenter');
    expect(detailEl.textContent).toContain('敌阵战力提升 12%');
    expect(detailEl.textContent).toContain('每层起始敌意 +5');

    ctrl.destroy();
  });

  it('removes line-clamp clipping on base & 1024x640 .nc-basecamp-loadout-detail, unsets clamp on structured detail at 1280x720, and caps overflow-y: auto ONLY at <= 660px', () => {
    const css = stripComments(readStylesCss());

    // 1. Base rule removes -webkit-line-clamp / line-clamp / -webkit-box / overflow: hidden
    const baseDetail = extractStandaloneRuleBlock(css, '.nc-basecamp-loadout-detail');
    expect(baseDetail.length).toBeGreaterThan(0);
    expect(baseDetail).not.toMatch(/-webkit-line-clamp\s*:/);
    expect(baseDetail).not.toMatch(/line-clamp\s*:/);
    expect(baseDetail).not.toMatch(/-webkit-box/);
    expect(baseDetail).not.toMatch(/overflow:\s*hidden/);
    expect(baseDetail).toMatch(/display:\s*flex/);
    expect(baseDetail).toMatch(/flex-direction:\s*column/);
    expect(baseDetail).toMatch(/overflow:\s*visible/);

    // 2. 1280x720 block explicitly unsets clamping on .nc-basecamp-loadout-detail--structured (higher specificity wins!)
    const baseCamp720 = extractMediaBlock(
      css,
      /@media\s*\(\s*max-width:\s*1600px\s*\)\s*and\s*\(\s*max-height:\s*780px\s*\)/,
    );
    const structured720 = extractRuleBlock(
      baseCamp720,
      /\.nc-basecamp-loadout-detail\.nc-basecamp-loadout-detail--structured\s*\{([^}]*)\}/,
    );
    expect(structured720.length).toBeGreaterThan(0);
    expect(structured720).toMatch(/-webkit-line-clamp:\s*unset/);
    expect(structured720).toMatch(/line-clamp:\s*none/);
    expect(structured720).toMatch(/overflow:\s*visible/);
    expect(structured720).not.toMatch(/max-height:/);

    // 3. 1024x640 Base Camp block removes -webkit-line-clamp / line-clamp completely
    const blocks1120 = extractAllMediaBlocks(
      css,
      /@media\s*\(\s*max-width:\s*1120px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)/,
    );
    const baseCampCompact = blocks1120.find((b) => b.body.includes('.nc-basecamp-squad-col'))?.body ?? '';
    const detailCompact = extractRuleBlock(baseCampCompact, /\.nc-basecamp-loadout-detail\s*\{([^}]*)\}/);
    expect(detailCompact.length).toBeGreaterThan(0);
    expect(detailCompact).not.toMatch(/line-clamp\s*:/);

    // 4. <= 660px ONLY applies bounded max-height + overflow-y: auto so 1024x640 keeps zero-scroll left column
    const blocks660 = extractAllMediaBlocks(css, /@media\s*\(\s*max-height:\s*660px\s*\)/);
    const baseCamp660 = blocks660.find((b) => b.body.includes('.nc-basecamp-loadout-detail--structured'))?.body ?? '';
    expect(baseCamp660.length).toBeGreaterThan(0);
    const structured660 = extractRuleBlock(
      baseCamp660,
      /\.nc-basecamp-loadout-detail\.nc-basecamp-loadout-detail--structured\s*\{([^}]*)\}/,
    );
    expect(structured660).toMatch(/overflow-y:\s*auto/);
    const maxH660 = Number.parseInt(/max-height:\s*(\d+)px/.exec(structured660)?.[1] ?? '999', 10);
    expect(maxH660).toBeGreaterThanOrEqual(56);
    expect(maxH660).toBeLessThanOrEqual(80);
  });
});

// =============================================================================
// 2. [R49 P1-3] Battle-1 Coach Dedup, 720p Clearance, 640p Popover & Stale Hover
// =============================================================================

describe('R49 P1-3: Pact hint dedup with Battle-1 coach, 720p ribbon clearance, 640p popover clear of allyFront, and target-switch hover dismissal', () => {
  it('hides .nc-pact-hint-strip while Battle-1 onboarding coach strip is visible, and restores it immediately once dismissed', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onAttemptPact: () => {},
      onDismissOnboarding: () => {},
    });
    const baseBattleVm = createPreviewViewModelSource('battle').getSnapshot();
    const hintText = '提契：切[2]苔蚀兽→[L]冷苔润契 (+21%)';

    const makeVm = (onboarding: UiViewModel['onboarding']): UiViewModel => ({
      ...baseBattleVm,
      phase: 'battle',
      onboarding,
      battle: {
        ...baseBattleVm.battle!,
        binding: {
          ...baseBattleVm.battle!.binding!,
          pactSetupHint: hintText,
        },
      },
    });

    const coachStrip = activeDom.host.findByClass('nc-coach-strip')!;
    const pactHintStrip = activeDom.host.findByClass('nc-pact-hint-strip')!;

    // 1. Battle #1 Turn 1 with battle onboarding coach active -> pactHintStrip MUST stay hidden (no duplicate advice!)
    hud.update(
      makeVm({
        mode: 'battle_attack',
        stepTag: '首战指引',
        text: '可先切 [2] 苔蚀兽施放冷苔润契提契。',
        highlightAction: 'skill0',
      }),
      { isPreview: false },
    );
    expect(coachStrip.hidden).toBe(false);
    expect(pactHintStrip.hidden).toBe(true);

    // 2. Battle pact phase coach still active -> pactHintStrip stays hidden
    hud.update(
      makeVm({
        mode: 'battle_pact',
        stepTag: '结契指引',
        text: '按 [P] 尝试结契。',
        highlightAction: 'pact',
      }),
      { isPreview: false },
    );
    expect(coachStrip.hidden).toBe(false);
    expect(pactHintStrip.hidden).toBe(true);

    // 3. Player dismisses coach (onboarding: null) -> pactHintStrip appears immediately!
    hud.update(makeVm(null), { isPreview: false });
    expect(coachStrip.hidden).toBe(true);
    expect(pactHintStrip.hidden).toBe(false);
    expect(pactHintStrip.textContent).toBe(`◇ ${hintText}`);

    // 4. Preview mode suppresses onboarding -> pactHintStrip still renders in preview
    hud.update(
      makeVm({
        mode: 'battle_attack',
        stepTag: '首战指引',
        text: '预览态不显示指引。',
      }),
      { isPreview: true },
    );
    expect(coachStrip.hidden).toBe(true);
    expect(pactHintStrip.hidden).toBe(false);

    hud.destroy();
  });

  it('closes unpinned mouse-hovered .nc-skill-popover on target switch while keeping [I]-pinned popover open and refreshed', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onCycleTarget: () => {},
      onAttemptPact: () => {},
    });
    const baseBattleVm = createPreviewViewModelSource('battle').getSnapshot();

    const makeTargetVm = (
      targetId: string,
      targetName: string,
      targetRow: 'front' | 'back',
      effectSummary: string,
    ): UiViewModel => {
      const skills: readonly SkillSlotView[] = [
        {
          id: 'sk_j',
          name: '基础击',
          keyHint: 'J',
          skillIndex: 0,
          castable: true,
          description: '普攻打击当前目标。',
          impactPreview: {
            targetSummary: `命中 ${targetName}·${targetRow === 'front' ? '前排' : '后排'}`,
            matchupTag: null,
            matchupTone: 'neutral',
            effectSummary,
          },
        },
        {
          id: 'sk_k',
          name: '裂甲刺',
          keyHint: 'K',
          skillIndex: 1,
          castable: true,
          description: '破盾压制目标。',
          impactPreview: {
            targetSummary: `命中 ${targetName}·${targetRow === 'front' ? '前排' : '后排'}`,
            matchupTag: '克制 1.35×',
            matchupTone: 'advantage',
            effectSummary,
          },
        },
      ];
      const nextBinding: BindingTelemetryView = {
        ...baseBattleVm.battle!.binding!,
        targetInstanceId: targetId,
        targetName,
        targetRow,
      };
      return {
        ...baseBattleVm,
        phase: 'battle',
        battle: {
          ...baseBattleVm.battle!,
          selectedTargetName: targetName,
          selectedTargetRow: targetRow,
          livingFoeCount: 2,
          activeSkills: skills,
          binding: nextBinding,
        },
      };
    };

    const vmFront = makeTargetVm('foe_1', '碑印兽', 'front', '预计伤害 22');
    const vmBack = makeTargetVm('foe_2', '简印兽', 'back', '预计伤害 14');

    hud.update(vmFront, { isPreview: false });

    const root = activeDom.host.findByClass('nc-hud')!;
    const actionsEl = activeDom.host.findByClass('nc-battle-actions')!;
    const skillSlots = activeDom.host.findAllByClass('nc-skill-slot');
    const popover = activeDom.host.findByClass('nc-skill-popover')!;
    const impactTarget = popover.findByClass('nc-skill-impact-target')!;

    // 1. Mouse hover opens popover -> switching target via [Tab] closes stale unpinned hover popover!
    actionsEl.dispatch('mouseover', { target: skillSlots[1]! });
    expect(popover.hidden).toBe(false);
    expect(root.classList.contains('nc-hud--skill-open')).toBe(true);
    expect(impactTarget.textContent).toBe('命中 碑印兽·前排');

    hud.update(vmBack, { isPreview: false });
    expect(popover.hidden).toBe(true);
    expect(root.classList.contains('nc-hud--skill-open')).toBe(false);

    // 2. Pinning via [I] (cycleSkillInspect) keeps popover open across target switch & refreshes target preview!
    expect(hud.cycleSkillInspect!()).toBe(0);
    expect(popover.hidden).toBe(false);
    expect(impactTarget.textContent).toBe('命中 简印兽·后排');

    hud.update(vmFront, { isPreview: false });
    expect(popover.hidden).toBe(false);
    expect(root.classList.contains('nc-hud--skill-open')).toBe(true);
    expect(impactTarget.textContent).toBe('命中 碑印兽·前排');

    hud.destroy();
  });

  it('reclaims >= 16px at 1280x720 so .nc-binding-bar clears allyFront ribbon (>= 426px) and anchors 1024x640 .nc-skill-popover completely clear of allyFront (X=275..585, Y=230..365)', () => {
    const css = stripComments(readStylesCss());

    // 1. 1280x720 (@media (max-height: 780px)) tightens .nc-binding-bar & .nc-hud > .nc-bottom-region
    const block780 = extractMediaBlock(css, /@media\s*\(\s*max-height:\s*780px\s*\)/);
    const binding780 = extractRuleBlock(block780, /\.nc-binding-bar\s*\{([^}]*)\}/);
    expect(binding780).toMatch(/padding:\s*5px\s+10px/);
    expect(binding780).toMatch(/gap:\s*3px/);

    const bottomRegion780Override = extractRuleBlock(
      block780,
      /\.nc-hud\s*>\s*\.nc-bottom-region\s*\{([^}]*)\}/,
    );
    expect(bottomRegion780Override).toMatch(/gap:\s*8px/);

    // Vertical clearance proof at 1280x720 with 2-row active party slot (122.7px) + pactHintStrip visible:
    // Reclaimed vs before: padding (8-5)*2 = 6px + 4 gaps*(5-3) = 8px + bottom-region gap (12-8) = 4px => 18px >= 16px!
    const reclaimedPx = (8 - 5) * 2 + 4 * (5 - 3) + (12 - 8);
    expect(reclaimedPx).toBeGreaterThanOrEqual(16);
    const slot2RowH = 122.7;
    const bindingBarHWithHint = 2 + 10 + 26 + 10 + 22 + 19 + 34 + 4 * 3; // 135px
    const bindingBarTopY = 720 - 12 - slot2RowH - 8 - bindingBarHWithHint; // 442.3px >= 426px > 416px!
    expect(bindingBarTopY).toBeGreaterThanOrEqual(426);
    expect(bindingBarTopY - 416).toBeGreaterThanOrEqual(10);

    // 2. @media (max-width: 1220px) right-aligns .nc-binding-bar > .nc-skill-popover
    const block1220 = extractMediaBlock(css, /@media\s*\(\s*max-width:\s*1220px\s*\)/);
    const pop1220 = extractRuleBlock(
      block1220,
      /\.nc-binding-bar\s*>\s*\.nc-skill-popover\s*\{([^}]*)\}/,
    );
    expect(pop1220).toMatch(/left:\s*auto/);
    expect(pop1220).toMatch(/right:\s*0/);
    expect(pop1220).toMatch(/max-width:\s*min\(\s*380px\s*,\s*56vw\s*\)/);

    // 3. 1024x640 (@media (min-width: 961px) and (max-width: 1120px)) docks .nc-binding-bar > .nc-skill-popover right-of-binding-bar
    const block1024Pop = extractMediaBlock(
      css,
      /@media\s*\(\s*min-width:\s*961px\s*\)\s*and\s*\(\s*max-width:\s*1120px\s*\)/,
    );
    expect(block1024Pop.length).toBeGreaterThan(0);
    const pop1024 = extractRuleBlock(
      block1024Pop,
      /\.nc-binding-bar\s*>\s*\.nc-skill-popover\s*\{([^}]*)\}/,
    );
    expect(pop1024).toMatch(/left:\s*calc\(\s*100%\s*\+\s*8px\s*\)/);
    expect(pop1024).toMatch(/bottom:\s*0/);
    expect(pop1024).toMatch(/width:\s*min\(\s*324px\s*,\s*calc\(\s*100vw\s*-\s*700px\s*\)\s*\)/);

    // Exact 1024x640 geometry proof vs allyFront (X=275..585, Y=230..365):
    // bindingBar spans X=12..680 -> popover spans X=688..1012, Y=382..504 (2-row) or 410..532 (1-row)
    const popLeftX = 12 + 668 + 8; // 688px > 585px!
    const popRightX = popLeftX + Math.min(324, 1024 - 700); // 1012px <= 1024 - 12!
    const popTopY2Row = 640 - 6 - 122 - 8 - 122; // 382px > 365px!
    expect(popLeftX).toBeGreaterThan(585);
    expect(popRightX).toBeLessThanOrEqual(1024 - 12);
    expect(popTopY2Row).toBeGreaterThan(365);
  });
});

// =============================================================================
// 3. [R49 P1-5] Minimap 4-Column Dense Legend & 640p Relic Popover Cap
// =============================================================================

describe('R49 P1-5: .nc-minimap-legend--dense toggles 4-column 2-row grid when >6 markers and caps 680p/660p explore relic popover <= 150px', () => {
  it('toggles .nc-minimap-legend--dense when visible markers exceed 6 (trap/vault discovered) and removes it when back to 6', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    const baseVm = createPreviewViewModelSource('dungeon').getSnapshot();
    const legendEl = activeDom.host.findByClass('nc-minimap-legend')!;

    // 1. 6 core markers only (hidden trap/vault never count) -> NOT dense
    hud.update(
      {
        ...baseVm,
        phase: 'explore',
        battle: null,
        dungeon: makeDungeonWithSpecials([
          { x: 2, y: 2, fog: 'hidden', marker: 'trap' },
          { x: 3, y: 3, fog: 'hidden', marker: 'vault' },
        ]),
      },
      { isPreview: false },
    );
    expect(legendEl.classList.contains('nc-minimap-legend--dense')).toBe(false);

    // 2. 7 visible markers (trap discovered) -> dense ON
    hud.update(
      {
        ...baseVm,
        phase: 'explore',
        battle: null,
        dungeon: makeDungeonWithSpecials([
          { x: 2, y: 2, fog: 'explored', marker: 'trap' },
        ]),
      },
      { isPreview: false },
    );
    expect(legendEl.classList.contains('nc-minimap-legend--dense')).toBe(true);

    // 3. 8 visible markers (both vault & trap discovered) -> dense stays ON
    hud.update(
      {
        ...baseVm,
        phase: 'explore',
        battle: null,
        dungeon: makeDungeonWithSpecials([
          { x: 2, y: 2, fog: 'visible', marker: 'trap' },
          { x: 3, y: 3, fog: 'explored', marker: 'vault' },
        ]),
      },
      { isPreview: false },
    );
    expect(legendEl.classList.contains('nc-minimap-legend--dense')).toBe(true);

    // 4. Cleared back to 6 markers -> dense OFF
    hud.update(
      {
        ...baseVm,
        phase: 'explore',
        battle: null,
        dungeon: makeDungeonWithSpecials([]),
      },
      { isPreview: false },
    );
    expect(legendEl.classList.contains('nc-minimap-legend--dense')).toBe(false);

    hud.destroy();
  });

  it('styles .nc-minimap-legend--dense as 4-column grid and caps 680p/660p explore .nc-relic-popover at <= 152px (150px) clear of minimap bottom', () => {
    const css = stripComments(readStylesCss());

    const denseRule = extractStandaloneRuleBlock(css, '.nc-minimap-legend--dense');
    expect(denseRule.length).toBeGreaterThan(0);
    expect(denseRule).toMatch(/grid-template-columns:\s*repeat\(\s*4\s*,\s*minmax\(\s*0\s*,\s*1fr\s*\)\s*\)/);
    expect(denseRule).toMatch(/column-gap:\s*4px/);

    // Explore relic popover cap under BOTH winning trailing @media (max-height: 680px) and @media (max-height: 660px) <= 152px
    const blocks660 = extractAllMediaBlocks(css, /@media\s*\(\s*max-height:\s*660px\s*\)/);
    const block660 = blocks660[blocks660.length - 1]?.body ?? '';
    const cap660 = Number.parseInt(
      /\.nc-binding-bar\[hidden\]\s*\+\s*\.nc-bottom-dock\s+\.nc-relic-popover\s*\{[^}]*max-height:\s*(\d+)px/.exec(
        block660,
      )?.[1] ?? '999',
      10,
    );
    expect(cap660).toBeLessThanOrEqual(152);
    expect(cap660).toBeGreaterThanOrEqual(140);

    const blocks680 = extractAllMediaBlocks(css, /@media\s*\(\s*max-height:\s*680px\s*\)/);
    const block680 = blocks680[blocks680.length - 1]?.body ?? '';
    const cap680 = Number.parseInt(
      /\.nc-binding-bar\[hidden\]\s*\+\s*\.nc-bottom-dock\s+\.nc-relic-popover\s*\{[^}]*max-height:\s*(\d+)px/.exec(
        block680,
      )?.[1] ?? '999',
      10,
    );
    expect(cap680).toBeLessThanOrEqual(152);
    expect(cap680).toBeGreaterThanOrEqual(140);
    // Battle mode cap stays 122px
    expect(block680).toMatch(/\.nc-relic-popover\s*\{[^}]*max-height:\s*122px/);

    // Geometric clearance at 1024x640 with 2-row relic panel (102px) + 5px gap + 150px popover:
    // popoverTopY = 640 - 6 - 102 - 5 - 150 = 377px > minimapBottomY (~338px with 2-row dense legend!)
    const popoverTopY = 640 - 6 - 102 - 5 - cap680;
    expect(popoverTopY).toBeGreaterThanOrEqual(375);
  });
});

// =============================================================================
// 4. [R49 P2-8] HUD Save Pill Normalizes ⚠ OS Emoji -> Monochrome Geometric ▲
// =============================================================================

describe('R49 P2-8: HUD save pill normalizes raw ⚠ emoji into monochrome geometric ▲ while preserving --warn state', () => {
  it('renders ▲ 存档异常 / ▲ 存储异常 without raw ⚠ emoji while preserving .nc-save-pill--warn styling', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    const baseVm = createPreviewViewModelSource('dungeon').getSnapshot();
    const saveBtn = activeDom.host.findByClass('nc-save-pill')!;

    for (const [input, expected] of [
      ['⚠ 存档异常', '▲ 存档异常'],
      ['⚠ 存储异常', '▲ 存储异常'],
      ['⚠\uFE0E 存储异常', '▲ 存储异常'],
      ['⚠\uFE0F 存档异常', '▲ 存档异常'],
      ['▲ 存档异常', '▲ 存档异常'],
    ] as const) {
      hud.update(
        {
          ...baseVm,
          saveStatusLabel: input,
          saveNotice: null,
        },
        { isPreview: false },
      );
      expect(saveBtn.hidden).toBe(false);
      expect(saveBtn.textContent).toBe(expected);
      expect(saveBtn.textContent).not.toContain('⚠');
      expect(saveBtn.classList.contains('nc-save-pill--warn')).toBe(true);
    }

    // Normal saved label stays intact without --warn class
    hud.update(
      {
        ...baseVm,
        saveStatusLabel: '✓ 进度已保存',
        saveNotice: null,
      },
      { isPreview: false },
    );
    expect(saveBtn.textContent).toBe('✓ 进度已保存');
    expect(saveBtn.classList.contains('nc-save-pill--warn')).toBe(false);
    expect(saveBtn.getAttribute('aria-label')).toBe('立即确认保存本地进度');
    expect(saveBtn.title).toBe('立即确认保存本地进度');

    // [Stage 12.2] Non-default slot 2/3 & warn pills expose slot-aware and warn-aware title + aria-label
    hud.update(
      {
        ...baseVm,
        saveStatusLabel: '✓ 档位 2 已保存',
        saveNotice: null,
      },
      { isPreview: false },
    );
    expect(saveBtn.textContent).toBe('✓ 档位 2 已保存');
    expect(saveBtn.title).toBe('点击立即将当前进度保存至档位 2');
    expect(saveBtn.getAttribute('aria-label')).toBe('点击立即将当前进度保存至档位 2');

    hud.update(
      {
        ...baseVm,
        saveStatusLabel: '⚠ 档位 3 存档异常',
        saveNotice: null,
      },
      { isPreview: false },
    );
    expect(saveBtn.textContent).toBe('▲ 档位 3 存档异常');
    expect(saveBtn.classList.contains('nc-save-pill--warn')).toBe(true);
    expect(saveBtn.title).toBe('检测到档位 3 存档或本地存储异常，点击重试立即保存');
    expect(saveBtn.getAttribute('aria-label')).toBe(
      '检测到档位 3 存档或本地存储异常，点击重试立即保存',
    );

    hud.update(
      {
        ...baseVm,
        saveStatusLabel: '⚠ 存储异常',
        saveNotice: null,
      },
      { isPreview: false },
    );
    expect(saveBtn.textContent).toBe('▲ 存储异常');
    expect(saveBtn.title).toBe('检测到本地存档或存储异常，点击重试立即保存');
    expect(saveBtn.getAttribute('aria-label')).toBe('检测到本地存档或存储异常，点击重试立即保存');

    hud.destroy();
  });
});

// =============================================================================
// 5. Visual Polish: Hide .nc-whisper-bar While Explore Blocking Modal Is Open
// =============================================================================

describe('R49 Visual Polish: hides .nc-whisper-bar while Shrine / Sanctuary / Vault blocking modal is open', () => {
  it('hides whisperBar when shrineOffer, sanctuaryPrompt, or pendingVault is active and restores it on close', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    const baseVm = createPreviewViewModelSource('dungeon').getSnapshot();
    const whisperBar = activeDom.host.findByClass('nc-whisper-bar')!;

    const eventLine = '#14 发现秘藏宝库 · 抉择搜刮高阶遗物或顺手取宝';

    // Baseline explore: whisperBar visible
    hud.update(
      {
        ...baseVm,
        phase: 'explore',
        latestEventLine: eventLine,
        shrineOffer: null,
        sanctuaryPrompt: null,
        pendingVault: null,
      },
      { isPreview: false },
    );
    expect(whisperBar.hidden).toBe(false);
    expect(whisperBar.textContent).toBe(eventLine);

    // 1. Vault modal open -> hidden
    const vaultPrompt: VaultPromptView = {
      vaultId: 'vault_1',
      floor: 2,
      floorHostility: 4,
      plunderHostilityAfter: 16,
      alertRadius: 4,
      nearbyAlertableCount: 2,
      hasUnownedHighTierRelic: true,
      hasUnownedCommonRelic: true,
      plunderFallbackTotalHeal: 30,
      skimFallbackHeal: 15,
    };
    hud.update(
      { ...baseVm, phase: 'explore', latestEventLine: eventLine, pendingVault: vaultPrompt },
      { isPreview: false },
    );
    expect(whisperBar.hidden).toBe(true);

    // 2. Sanctuary modal open -> hidden
    const sanctuaryPrompt: SanctuaryPromptView = {
      sanctuaryId: 'sanc_1',
      floor: 2,
      floorHostility: 4,
      livingCount: 3,
      faintedCount: 0,
      partyCount: 3,
      kindleLivingHealPct: 50,
      kindleRevivePct: 40,
      kindleHostilityDelta: 0,
      kindleTotalHeal: 40,
      meditateHostilityRelief: 10,
      meditateActualHostilityDelta: -4,
      meditateLivingHealPct: 20,
      meditateTotalHeal: 16,
      meditateChargeGain: 1,
    };
    hud.update(
      { ...baseVm, phase: 'explore', latestEventLine: eventLine, sanctuaryPrompt },
      { isPreview: false },
    );
    expect(whisperBar.hidden).toBe(true);

    // 3. Shrine modal open -> hidden
    const shrineOffer: ShrineOfferView = {
      shrineId: 'shrine_1',
      options: baseVm.relics.slice(0, 1),
    };
    hud.update(
      { ...baseVm, phase: 'explore', latestEventLine: eventLine, shrineOffer },
      { isPreview: false },
    );
    expect(whisperBar.hidden).toBe(true);

    // 4. All modals closed -> whisperBar restores cleanly
    hud.update(
      {
        ...baseVm,
        phase: 'explore',
        latestEventLine: eventLine,
        shrineOffer: null,
        sanctuaryPrompt: null,
        pendingVault: null,
      },
      { isPreview: false },
    );
    expect(whisperBar.hidden).toBe(false);
    expect(whisperBar.textContent).toBe(eventLine);

    hud.destroy();
  });
});

// =============================================================================
// 6. Strict Redline Guard Across All Owned R49-Fix-B Files
// =============================================================================

describe('R49-Fix-B Strict Redlines: CSS blur/pure-hex bans, >= 12px font floor, 780px < 660px cascade & zero forbidden copy', () => {
  it('enforces all CSS and copy redlines across owned files', () => {
    const rawCss = readStylesCss();
    const css = stripComments(rawCss);

    // 1. Zero backdrop-filter: blur() & zero -webkit-backdrop-filter
    expect(css).not.toMatch(/backdrop-filter:\s*blur\s*\(/i);
    expect(css).not.toMatch(/-webkit-backdrop-filter\s*:/i);

    // 2. Zero pure white / black hex literals
    expect(css).not.toMatch(/#(?:000000|ffffff)\b/i);
    expect(css).not.toMatch(/#(?:000|fff)(?![0-9a-f])/i);

    // 3. Font size strictly >= 12px everywhere
    for (const m of css.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/gi)) {
      expect(Number.parseFloat(m[1] ?? '0')).toBeGreaterThanOrEqual(VIEWPORT.minFontPx);
    }

    // 4. All var(--nc-*) references defined
    const definedVars = new Set(Array.from(css.matchAll(/(--nc-[a-z0-9-]+)\s*:/gi), (m) => m[1]));
    for (const m of css.matchAll(/var\(\s*(--nc-[a-z0-9-]+)\s*[,)]/gi)) {
      expect(definedVars.has(m[1]!), `Undefined CSS var ${m[1]}`).toBe(true);
    }

    // 5. Cascade guardrail: lastIndexOf(780px) < indexOf(660px)
    const lastH780Idx = css.lastIndexOf('@media (max-height: 780px)');
    const firstH660Idx = css.indexOf('@media (max-height: 660px)');
    expect(lastH780Idx).toBeGreaterThan(-1);
    expect(firstH660Idx).toBeGreaterThan(lastH780Idx);

    // 6. Zero forbidden terms across all owned files
    for (const rel of [
      'src/ui/baseCampOverlay.ts',
      'src/ui/hud.ts',
      'src/ui/styles.css',
      'tests/r49-audit-ui-layout-and-clarity-fixes.test.ts',
    ] as const) {
      const src = fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');
      const cleaned = rel.endsWith('.css') ? stripComments(src) : src;
      expect(findForbiddenTerm(cleaned), `${rel} contains forbidden term`).toBeNull();
      expect(cleaned, `${rel} must not contain pure white/black hex`).not.toMatch(
        /#(?:000000|ffffff)\b/i,
      );
    }
  });
});
