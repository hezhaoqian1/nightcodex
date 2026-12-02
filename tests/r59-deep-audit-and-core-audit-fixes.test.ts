import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { createRun, type BattleState, type RunState, type SimEvent } from '../src/sim/index';
import {
  canDispatchExploreLeadSwap,
  findWeaknessBenchAllyWithRisk,
  resolveBackRowSnipeTargetIndex,
  resolveBossBattleTacticalHint,
  resolveExploreOnboardingHint,
  resolveNearbyRoamerScout,
  resolveRecommendedPactReplaceSlot,
} from '../src/scenes/sceneHelpers';
import { mountBaseCampOverlay } from '../src/ui/baseCampOverlay';
import { createPreviewBaseCampView, type BaseCampView } from '../src/ui/baseCampView';
import { mountCodexModal } from '../src/ui/codexModal';
import { mountHud } from '../src/ui/hud';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { CodexView, UiViewModel } from '../src/ui/viewModel';

function readWorkspaceFile(relPath: string): string {
  return fs.readFileSync(path.resolve(import.meta.dirname, '..', relPath), 'utf8');
}

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function extractBalancedBlock(css: string, headerPattern: RegExp): string {
  const m = headerPattern.exec(css);
  if (!m) return '';
  const openBrace = css.indexOf('{', m.index);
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

function extractAllRuleBlocks(scopeCss: string, exactSelector: string): string[] {
  const escaped = exactSelector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?:^|[}\\n])\\s*${escaped}\\s*\\{([^}]*)\\}`, 'g');
  const out: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(scopeCss)) !== null) {
    out.push(match[1] ?? '');
  }
  return out;
}

// =============================================================================
// Minimal Headless DOM Harness with Layout-Order & Query Telemetry
// =============================================================================

interface DomHooks {
  detailScrollHeight: number;
  detailClientHeight: number;
  detailQuerySelectorAllCalls: number;
  rosterScrollHeight: number;
  rosterClientHeight: number;
  loadoutChipsScrollHeight: number;
  loadoutChipsClientHeight: number;
  loadoutLayoutReads: number;
  opsLog: string[];
  syncRaf: boolean;
  rafCalls: number;
  innerWidth: number;
  innerHeight: number;
}

class FakeNode {
  public readonly children: FakeElement[] = [];
  public parentNode: FakeNode | null = null;
  public isConnected = true;

  public contains(other: unknown): boolean {
    if (other === this) return true;
    return this.children.some((c) => c.contains(other));
  }

  public appendChild<T extends FakeElement>(child: T): T {
    if (child.parentNode !== null && child.parentNode instanceof FakeNode) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    child.isConnected = true;
    this.children.push(child);
    return child;
  }

  public removeChild(child: FakeElement): void {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
      child.isConnected = false;
    }
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) {
      c.parentNode = null;
      c.isConnected = false;
    }
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }

  public remove(): void {
    if (this.parentNode !== null && this instanceof FakeElement) {
      this.parentNode.removeChild(this);
    }
    this.isConnected = false;
  }
}

class FakeElement extends FakeNode {
  public readonly tagName: string;
  public id = '';
  public disabled = false;
  public type = '';
  public value = '';
  public placeholder = '';
  public title = '';
  public tabIndex = 0;
  public width = 0;
  public height = 0;
  public scrollTop = 0;
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly style: Record<string, string> = {};
  public readonly attrs = new Map<string, string>();
  public readonly listeners = new Map<string, Set<(...args: unknown[]) => void>>();

  private _className = '';
  private _textContent = '';
  private _hidden = false;
  private readonly hooks: DomHooks;

  public constructor(tag: string, hooks: DomHooks) {
    super();
    this.tagName = tag.toUpperCase();
    this.hooks = hooks;
  }

  public get hidden(): boolean {
    return this._hidden;
  }

  public set hidden(v: boolean) {
    if (this._className.includes('nc-basecamp-roster-scroll-cue')) {
      this.hooks.opsLog.push('write:rosterCue.hidden');
    }
    this._hidden = v;
  }

  public get className(): string {
    return this._className;
  }

  public set className(val: string) {
    this._className = val;
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._textContent;
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(val: string) {
    if (this._className.includes('nc-basecamp-loadout-label')) {
      this.hooks.opsLog.push('write:loadoutLabel.text');
    }
    this._textContent = val;
    for (const c of this.children) {
      c.parentNode = null;
      c.isConnected = false;
    }
    this.children.length = 0;
  }

  public readonly classList = {
    add: (...tokens: string[]) => {
      for (const t of tokens) if (t) this.classList.toggle(t, true);
    },
    remove: (...tokens: string[]) => {
      for (const t of tokens) if (t) this.classList.toggle(t, false);
    },
    toggle: (token: string, force?: boolean) => {
      const list = this._className.split(/\s+/).filter(Boolean);
      const has = list.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) list.push(token);
      if (!want && has) list.splice(list.indexOf(token), 1);
      this._className = list.join(' ');
      return want;
    },
    contains: (token: string) => this._className.split(/\s+/).filter(Boolean).includes(token),
  };

  public get scrollHeight(): number {
    if (this._className.includes('nc-codex-detail-pane')) return this.hooks.detailScrollHeight;
    if (this._className.includes('nc-basecamp-roster-grid')) {
      this.hooks.opsLog.push('read:rosterGrid.scrollHeight');
      return this.hooks.rosterScrollHeight;
    }
    if (this._className.includes('nc-basecamp-loadout-chips')) {
      this.hooks.loadoutLayoutReads += 1;
      this.hooks.opsLog.push('read:loadoutChips.scrollHeight');
      return this.hooks.loadoutChipsScrollHeight;
    }
    return 0;
  }

  public get clientHeight(): number {
    if (this._className.includes('nc-codex-detail-pane')) return this.hooks.detailClientHeight;
    if (this._className.includes('nc-basecamp-roster-grid')) {
      this.hooks.opsLog.push('read:rosterGrid.clientHeight');
      return this.hooks.rosterClientHeight;
    }
    if (this._className.includes('nc-basecamp-loadout-chips')) {
      this.hooks.loadoutLayoutReads += 1;
      this.hooks.opsLog.push('read:loadoutChips.clientHeight');
      return this.hooks.loadoutChipsClientHeight;
    }
    return 0;
  }

  public setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
  }
  public getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  public removeAttribute(k: string): void {
    this.attrs.delete(k);
  }
  public addEventListener(type: string, fn: (...args: unknown[]) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }
  public removeEventListener(type: string, fn: (...args: unknown[]) => void): void {
    this.listeners.get(type)?.delete(fn);
  }
  public dispatch(type: string, ev: Record<string, unknown> = {}): void {
    const set = this.listeners.get(type);
    if (!set) return;
    for (const fn of [...set]) {
      fn({ target: this, currentTarget: this, preventDefault: () => {}, stopPropagation: () => {}, ...ev });
    }
  }
  public focus(): void {}
  public blur(): void {}
  public select(): void {}
  public scrollIntoView(): void {}
  public closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (selector.startsWith('.') && cur.classList.contains(selector.slice(1))) return cur;
      if (selector === 'button[data-species-id]' && cur.tagName === 'BUTTON' && cur.dataset.speciesId) return cur;
      if (selector === 'button[data-synergy-tag]' && cur.tagName === 'BUTTON' && cur.dataset.synergyTag) return cur;
      if (selector === 'button.nc-synergy-pill' && cur.tagName === 'BUTTON' && cur.classList.contains('nc-synergy-pill')) return cur;
      cur = cur.parentNode instanceof FakeElement ? cur.parentNode : null;
    }
    return null;
  }
  public querySelectorAll(selector: string): FakeElement[] {
    if (this._className.includes('nc-codex-detail-pane')) {
      this.hooks.detailQuerySelectorAllCalls += 1;
    }
    const token = selector.startsWith('.') ? selector.slice(1) : selector;
    return this.findAll((el) => el.classList.contains(token));
  }
  public getBoundingClientRect(): DOMRect {
    const h = this._className.includes('nc-codex-detail-pane')
      ? this.hooks.detailClientHeight
      : 48;
    return {
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 240,
      bottom: h,
      width: 240,
      height: h,
      toJSON: () => ({}),
    };
  }
  public getContext(): CanvasRenderingContext2D {
    const noop = (): void => {};
    return {
      save: noop,
      restore: noop,
      setTransform: noop,
      resetTransform: noop,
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
      quadraticCurveTo: noop,
      bezierCurveTo: noop,
      arc: noop,
      ellipse: noop,
      rect: noop,
      roundRect: noop,
      fill: noop,
      stroke: noop,
      clip: noop,
      fillText: noop,
      strokeText: noop,
      drawImage: noop,
      setLineDash: noop,
      measureText: (t: string) => ({ width: t.length * 8 }) as TextMetrics,
      createLinearGradient: () => ({ addColorStop: noop }) as unknown as CanvasGradient,
      createRadialGradient: () => ({ addColorStop: noop }) as unknown as CanvasGradient,
    } as unknown as CanvasRenderingContext2D;
  }
  public findAll(pred: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    if (pred(this)) out.push(this);
    for (const c of this.children) out.push(...c.findAll(pred));
    return out;
  }
  public findByClass(token: string): FakeElement | null {
    return this.findAll((el) => el.classList.contains(token))[0] ?? null;
  }
}

interface InstalledDom {
  readonly host: FakeElement;
  readonly hooks: DomHooks;
  readonly pendingRafs: Map<number, () => void>;
  readonly dispatchResize: () => void;
  readonly flushAllRafs: () => void;
  readonly restore: () => void;
}

const DOM_KEYS = [
  'document',
  'window',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
  'HTMLInputElement',
  'HTMLCanvasElement',
] as const;

let activeDom: InstalledDom | null = null;

function installFakeDom(partial?: Partial<DomHooks>): InstalledDom {
  const g = globalThis as Record<string, unknown>;
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_KEYS) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));

  const hooks: DomHooks = {
    detailScrollHeight: 600,
    detailClientHeight: 240,
    detailQuerySelectorAllCalls: 0,
    rosterScrollHeight: 900,
    rosterClientHeight: 400,
    loadoutChipsScrollHeight: 120,
    loadoutChipsClientHeight: 82,
    loadoutLayoutReads: 0,
    opsLog: [],
    syncRaf: false,
    rafCalls: 0,
    innerWidth: 1280,
    innerHeight: 720,
    ...partial,
  };

  const host = new FakeElement('div', hooks);
  const windowListeners = new Map<string, Set<(...args: unknown[]) => void>>();
  const pendingRafs = new Map<number, () => void>();
  let nextRafId = 1;

  const winObj: Record<string, unknown> = {
    get innerWidth() {
      return hooks.innerWidth;
    },
    get innerHeight() {
      return hooks.innerHeight;
    },
    devicePixelRatio: 1,
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    requestAnimationFrame: (cb: () => void): number => {
      hooks.rafCalls += 1;
      const id = nextRafId++;
      if (hooks.syncRaf) {
        cb();
        return id;
      }
      pendingRafs.set(id, cb);
      return id;
    },
    cancelAnimationFrame: (id: number): void => {
      pendingRafs.delete(id);
    },
    addEventListener: (type: string, fn: (...args: unknown[]) => void) => {
      let set = windowListeners.get(type);
      if (!set) {
        set = new Set();
        windowListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener: (type: string, fn: (...args: unknown[]) => void) => {
      windowListeners.get(type)?.delete(fn);
    },
  };

  const docObj = {
    body: host,
    activeElement: null as FakeElement | null,
    createElement: (tag: string) => new FakeElement(tag, hooks),
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const setGlobal = (key: string, val: unknown): void => {
    Object.defineProperty(globalThis, key, { value: val, configurable: true, writable: true });
  };
  setGlobal('Node', FakeNode);
  setGlobal('Element', FakeElement);
  setGlobal('HTMLElement', FakeElement);
  setGlobal('HTMLButtonElement', FakeElement);
  setGlobal('HTMLInputElement', FakeElement);
  setGlobal('HTMLCanvasElement', FakeElement);
  setGlobal('document', docObj);
  setGlobal('window', winObj);

  return {
    host,
    hooks,
    pendingRafs,
    dispatchResize: () => {
      for (const fn of [...(windowListeners.get('resize') ?? [])]) fn();
    },
    flushAllRafs: () => {
      for (const [id, cb] of [...pendingRafs.entries()]) {
        pendingRafs.delete(id);
        cb();
      }
    },
    restore: () => {
      for (const [key, desc] of saved.entries()) {
        if (desc === undefined) delete g[key];
        else Object.defineProperty(globalThis, key, desc);
      }
    },
  };
}

afterEach(() => {
  activeDom?.restore();
  activeDom = null;
});

describe('R59 Deep 5-Class Audit (1a778974) + Core R44 Audit ([AUDIT-3/5/7]) Regression Suite (RED -> GREEN)', () => {
  it('[P1-1] syncSkillPopover closes pinned/hovered Relic Synergy popover so right-side popovers never stack or overlap', () => {
    activeDom = installFakeDom();
    const baseBattleVm = createPreviewViewModelSource('battle').getSnapshot();
    const vm: UiViewModel = {
      ...baseBattleVm,
      battle: baseBattleVm.battle
        ? {
            ...baseBattleVm.battle,
            activeSkills: [
              {
                id: 'echo_chirp',
                skillIndex: 0,
                keyHint: 'J',
                name: '檐铃惊夜',
                costTag: '无耗',
                castable: true,
                description: '鸣音轻击敌阵并蓄积充能。',
              },
            ],
          }
        : null,
      relicSynergies: [
        {
          tag: 'ember',
          label: '残薪',
          count: 2,
          tier: 1,
          nextThreshold: 3,
          pillLabel: '✦ 残薪 2件',
          activeBonusSummary: '全队攻击 +6%',
          nextBonusSummary: '3 件：全队攻击 +12%',
          tooltip: '残薪 2 件：全队攻击 +6%',
        },
      ],
    };

    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onUseSkill: () => {},
    });
    try {
      hud.update(vm);
      const root = activeDom.host.findByClass('nc-hud')!;
      const synergyPill = activeDom.host.findByClass('nc-synergy-pill')!;
      const synergyStrip = synergyPill.parentNode as FakeElement;
      expect(synergyPill).not.toBeNull();

      // 1. Pin the Relic Synergy popover -> opens .nc-relic-popover
      synergyStrip.dispatch('click', { target: synergyPill });
      expect(root.classList.contains('nc-hud--relic-open')).toBe(true);
      expect(synergyPill.getAttribute('aria-expanded')).toBe('true');

      // 2. Press [I] / cycleSkillInspect -> opens .nc-skill-popover and MUST dismiss synergy popover!
      hud.cycleSkillInspect?.();
      expect(root.classList.contains('nc-hud--skill-open')).toBe(true);
      expect(root.classList.contains('nc-hud--relic-open')).toBe(false);
      expect(synergyPill.getAttribute('aria-expanded')).toBe('false');
      expect(synergyPill.classList.contains('nc-synergy-pill--selected')).toBe(false);
      expect(activeDom.host.findByClass('nc-relic-popover')!.hidden).toBe(true);
    } finally {
      hud.destroy();
    }
  });

  it('[P1-2] keeps compact 660p minimap telemetry tight (padding: 0 2px) and guarantees 1440x900 4-chip single-row fit', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));

    // 1. @media (max-width: 780px), (max-height: 660px) must NOT re-inflate chip padding to 1px 4px
    const block660 = extractBalancedBlock(
      css,
      /@media\s*\(\s*max-width:\s*780px\s*\)\s*,\s*\(\s*max-height:\s*660px\s*\)/,
    );
    expect(block660.length).toBeGreaterThan(0);
    const chip660Rules = extractAllRuleBlocks(block660, '.nc-floor-telemetry > .nc-floor-chip');
    const lastChip660 = chip660Rules[chip660Rules.length - 1] ?? '';
    const pad660 = /padding:\s*(\d+)(?:px)?\s+(\d+)px/.exec(lastChip660);
    expect(pad660).not.toBeNull();
    expect(Number.parseInt(pad660![1]!, 10)).toBe(0);
    expect(Number.parseInt(pad660![2]!, 10)).toBeLessThanOrEqual(2);
    expect(lastChip660).toMatch(/letter-spacing:\s*-0\.03em/);

    // 2. @media (min-width: 1440px) inner minimap width fits 4 Floor-1 chips on 1 single row
    const block1440 = extractBalancedBlock(css, /@media\s*\(\s*min-width:\s*1440px\s*\)/);
    expect(block1440.length).toBeGreaterThan(0);
    const minimap1440Rules = extractAllRuleBlocks(block1440, '.nc-minimap-panel');
    const lastMinimap1440 = minimap1440Rules[minimap1440Rules.length - 1] ?? '';
    const width1440 = Number.parseInt(/width:\s*(\d+)px/.exec(lastMinimap1440)?.[1] ?? '204', 10);
    const innerWidth1440 = width1440 - 18 - 2; // base padding: 8px 9px + 1px border each side
    const chip1440Rules = extractAllRuleBlocks(block1440, '.nc-floor-telemetry > .nc-floor-chip');
    const lastChip1440 = chip1440Rules[chip1440Rules.length - 1] ?? '';
    const padH1440 = Number.parseInt(/padding:\s*\d+(?:px)?\s+(\d+)px/.exec(lastChip1440)?.[1] ?? '4', 10);
    const chrome1440 = padH1440 * 2 + 2;
    const row1440 =
      (2 * 12 + 3 * 7.5 + chrome1440) +
      (2 * 12 + 1 * 7.5 + chrome1440) +
      (4 * 12 + 10 + chrome1440) +
      (2 * 12 + chrome1440) +
      3 * 3;
    expect(row1440).toBeLessThanOrEqual(innerWidth1440);
  });

  it('[P1-3] aligns Elite Trial titles & reward badges in liveAdapter.ts to canonical 烬火熔炉 / 回声对决 / 稀珍遗物 / 高契符印', () => {
    const base = createRun(20261202, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
      eliteTrialMode: true,
    });

    const emberEntered: RunState = {
      ...base,
      tick: 5,
      lastEvents: [
        {
          type: 'elite_trial_entered',
          eliteTrialId: 'et_ember',
          kind: 'ember_crucible',
          rewardKind: 'rare_relic',
          pos: { x: 2, y: 2 },
        },
      ],
    };
    const emberVm = projectRunStateToViewModel(emberEntered, { content: CONTENT_PACK });
    expect(emberVm.latestEventLine).toContain('烬火熔炉');
    expect(emberVm.latestEventLine).toContain('稀珍遗物');
    expect(emberVm.latestEventLine).not.toContain('残薪试炼');
    expect(emberVm.latestEventLine).not.toContain('秘藏珍遗');

    const echoResolved: RunState = {
      ...base,
      tick: 6,
      lastEvents: [
        {
          type: 'elite_trial_resolved',
          eliteTrialId: 'et_echo',
          kind: 'echo_duel',
          rewardKind: 'high_bond_sigil',
          choice: 'accept',
        },
      ],
    };
    const echoVm = projectRunStateToViewModel(echoResolved, { content: CONTENT_PACK });
    expect(echoVm.latestEventLine).toContain('回声对决');
    expect(echoVm.latestEventLine).toContain('高契符印');
    expect(echoVm.latestEventLine).not.toContain('幽鸣试炼');
    expect(echoVm.latestEventLine).not.toContain('高契灵印');
  });

  it('[P2-4] strictly gates corrode_tide_surge, battle_reward whispers, floorTheme, and sight_pact POI preview counts on mode === true', () => {
    const base = createRun(20261202, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
    });

    // 1. corrode_tide_surge suppressed when floorThemeMode omitted or false, emitted when true
    const surgeEv: SimEvent = {
      type: 'corrode_tide_surge',
      pos: { x: 2, y: 2 },
      actorUid: base.party.members[0]!.uid,
      damage: 5,
      floorTurn: 3,
    };
    expect(
      projectRunStateToViewModel({ ...base, tick: 4, lastEvents: [surgeEv] }, { content: CONTENT_PACK })
        .latestEventLine,
    ).toBeNull();
    expect(
      projectRunStateToViewModel(
        { ...base, tick: 4, floorThemeMode: false, lastEvents: [surgeEv] },
        { content: CONTENT_PACK },
      ).latestEventLine,
    ).toBeNull();
    expect(
      projectRunStateToViewModel(
        { ...base, tick: 4, floorThemeMode: true, lastEvents: [surgeEv] },
        { content: CONTENT_PACK },
      ).latestEventLine,
    ).toContain('蚀潮涌漫');

    // 2. floorTheme strictly omitted when floorThemeMode is omitted (undefined), projected only when true
    const staleThemeState: RunState = {
      ...base,
      floorTheme: { ruleId: 'stele_mist', turn: 2 },
    };
    expect(projectRunStateToViewModel(staleThemeState, { content: CONTENT_PACK }).dungeon.floorTheme).toBeUndefined();

    // 3. battle_reward whispers suppressed when battleRewardMode !== true
    const rewardEvents: readonly SimEvent[] = [
      { type: 'battle_reward_claimed', encounterId: 'enc_f1_e1', source: 'elite', relicId: 'relic_night_lantern' },
      { type: 'battle_reward_skipped', encounterId: 'enc_f3_b1', source: 'boss' },
      { type: 'action_ignored', inputType: 'wait', reason: 'battle_reward_pending' },
    ];
    for (const ev of rewardEvents) {
      expect(
        projectRunStateToViewModel({ ...base, tick: 8, lastEvents: [ev] }, { content: CONTENT_PACK })
          .latestEventLine,
      ).toBeNull();
      expect(
        projectRunStateToViewModel(
          { ...base, tick: 8, battleRewardMode: true, lastEvents: [ev] },
          { content: CONTENT_PACK },
        ).latestEventLine,
      ).toBeTruthy();
    }

    // 4. sight_pact Altar preview must NOT count traps/sanctuaries/vaults/eliteTrials when their modes !== true
    const altarState: RunState = {
      ...base,
      phase: 'explore',
      altarMode: true,
      pendingAltarId: 'altar_sight_1',
      dungeon: {
        ...base.dungeon,
        altars: [{ id: 'altar_sight_1', kind: 'sight_pact', pos: { x: 1, y: 1 }, used: false, hpCostPct: 15 }],
        traps: [
          {
            id: 't_hidden',
            kind: 'spike_plate',
            pos: { x: 3, y: 3 },
            visible: false,
            triggered: false,
            disarmed: false,
          },
        ],
        sanctuaries: [{ id: 's_1', pos: { x: 4, y: 3 }, used: false }],
        vaults: [{ id: 'v_1', pos: { x: 5, y: 3 }, opened: false, alertRadius: 4 }],
        eliteTrials: [
          {
            id: 'et_1',
            kind: 'iron_gauntlet',
            rewardKind: 'rare_relic',
            pos: { x: 6, y: 3 },
            resolved: false,
          },
        ],
      },
    };
    const altarVm = projectRunStateToViewModel(altarState, { content: CONTENT_PACK });
    expect(altarVm.altarOffer).not.toBeNull();
    expect(altarVm.altarOffer!.blessingDetail).not.toContain('潜伏机关');
  });

  it('[P2-5] Codex detail scroll cue shows 兽谱纪要 for undiscovered/0-skill entries and executes 0 querySelectorAll calls on scroll', () => {
    activeDom = installFakeDom({ detailScrollHeight: 600, detailClientHeight: 240 });
    const codex: CodexView = {
      totalSpecies: 2,
      discoveredCount: 1,
      boundSpeciesCount: 1,
      completionPct: 50,
      globalBonusSummary: '全员 +2%',
      entries: [
        {
          speciesId: 'echo_eave',
          name: '檐鸣兽',
          clan: 'echo',
          element: 'metal',
          rarity: 'common',
          discovered: false, // Undiscovered -> 0 skill cards mounted!
          boundCount: 0,
          habitatLabel: '第 1 层',
          floors: [1],
          signatureAffixes: [],
          weaknessNote: '畏火',
          lore: '未知夜兽纪要。',
          bondHint: '遭遇后解锁档案。',
        },
      ],
    };

    const modal = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    try {
      modal.open(codex);
      activeDom.flushAllRafs();
      const cue = activeDom.host.findByClass('nc-codex-scroll-cue')!;
      expect(cue.textContent).toBe('↓ 下滑查看兽谱纪要');

      // Rapid scroll bursts must trigger 0 querySelectorAll calls on detailPane
      const detailPane = activeDom.host.findByClass('nc-codex-detail-pane')!;
      activeDom.hooks.detailQuerySelectorAllCalls = 0;
      detailPane.scrollTop = 40;
      detailPane.dispatch('scroll');
      activeDom.flushAllRafs();
      expect(activeDom.hooks.detailQuerySelectorAllCalls).toBe(0);
    } finally {
      modal.destroy();
    }
  });

  it('[P2-6] eliminates modern gaming slang (大招 / 吃满 / 破防) from liveAdapter.ts, ExploreScene.ts turn-order ribbon, and sceneHelpers.ts', () => {
    const liveAdapterSrc = readWorkspaceFile('src/ui/liveAdapter.ts');
    const sceneHelpersSrc = readWorkspaceFile('src/scenes/sceneHelpers.ts');
    const exploreSceneSrc = readWorkspaceFile('src/scenes/ExploreScene.ts');

    expect(liveAdapterSrc).not.toContain('首领倾泻大招');
    expect(sceneHelpersSrc).not.toMatch(/大招|吃满|破防/);
    // Turn-order ribbon deferred ultimate label in ExploreScene.ts
    expect(exploreSceneSrc).not.toMatch(/\?\s*'蓄力'\s*:\s*'大招'/);
  });

  it('[P2-7] hud.ts resize handler guards against synchronous requestAnimationFrame without wedging pendingResizeRafId', () => {
    activeDom = installFakeDom({ syncRaf: true, innerWidth: 1280, innerHeight: 720 });
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onUseSkill: () => {},
    });
    try {
      hud.update(createPreviewViewModelSource('dungeon').getSnapshot());
      activeDom.hooks.rafCalls = 0;

      // Resize #1 (desktop -> compact) invokes RAF synchronously
      activeDom.hooks.innerWidth = 1024;
      activeDom.hooks.innerHeight = 640;
      activeDom.dispatchResize();
      expect(activeDom.hooks.rafCalls).toBe(1);

      // Resize #2 (compact -> widescreen) MUST NOT be wedged by stale non-null pendingResizeRafId
      activeDom.hooks.innerWidth = 1920;
      activeDom.hooks.innerHeight = 1080;
      activeDom.dispatchResize();
      expect(activeDom.hooks.rafCalls).toBe(2);
    } finally {
      hud.destroy();
    }
  });

  it('[AUDIT-3][P1] liveAdapter.ts & sceneHelpers.ts survive bossState: null without throwing', () => {
    const base = createRun(20261202, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
    });
    const fakeBossBattle: BattleState = {
      encounterId: 'enc_boss_null_test',
      isBoss: true,
      turn: 2,
      enemies: [
        {
          ...base.party.members[0]!,
          uid: 'boss_1',
          row: 'front',
          hp: 60,
          maxHp: 120,
          shield: 10,
        },
      ],
      enemyIntents: [{ actorUid: 'boss_1', skillId: 'basic_strike', targetSide: 'player', targetRow: 'front', estimatedDamage: 10 }],
      pactTargetUid: 'boss_1',
      pactAttempts: 0,
      maxPactAttempts: 3,
      pactFactors: {
        baseChanceBp: 4500,
        weaknessBonusBp: 0,
        sameClanBonusBp: 0,
        hostilityPenaltyBp: 0,
        relicBonusBp: 0,
        chanceBp: 4500,
        conditionMet: true,
        bondCondition: { kind: 'none' },
      } as unknown as BattleState['pactFactors'],
      enemyShieldBroken: false,
      brokenEnemyUids: [],
      enemyEnrageStacks: 0,
      enemyAdvantageHits: 0,
      skillCooldowns: {},
      awaitingAction: 'player',
      bossState: null as unknown as undefined,
    };

    const nullBossState: RunState = {
      ...base,
      phase: 'battle',
      battle: fakeBossBattle,
      lastEvents: [
        {
          type: 'boss_element_shifted',
          bossUid: 'boss_1',
          phase: 2,
          fromElement: 'water',
          toElement: 'fire',
        },
      ],
    };

    const vm = projectRunStateToViewModel(nullBossState, { content: CONTENT_PACK });
    expect(vm.battle).not.toBeNull();
    expect(() => resolveBossBattleTacticalHint(nullBossState, vm, CONTENT_PACK)).not.toThrow();
  });

  it('[AUDIT-5][P1] sceneHelpers.ts survives pactFactors: null and sparse enemies/party arrays without throwing', () => {
    const base = createRun(20261202, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
    });
    const foe = {
      ...base.party.members[0]!,
      uid: 'foe_sparse_1',
      row: 'front' as const,
      hp: 40,
      maxHp: 60,
      shield: 4,
    };
    const sparseBattle = {
      encounterId: 'enc_sparse_test',
      isBoss: false,
      turn: 1,
      enemies: [null as unknown as typeof foe, foe],
      enemyIntents: [],
      pactTargetUid: 'foe_sparse_1',
      pactAttempts: 0,
      maxPactAttempts: 3,
      pactFactors: null as unknown as BattleState['pactFactors'],
      enemyShieldBroken: false,
      brokenEnemyUids: [],
      enemyEnrageStacks: 0,
      enemyAdvantageHits: 0,
      skillCooldowns: {},
      awaitingAction: 'player',
    } as unknown as BattleState;

    const sparseState: RunState = {
      ...base,
      phase: 'battle',
      party: {
        ...base.party,
        members: [
          { ...base.party.members[0]!, hp: 0 },
          null as unknown as (typeof base.party.members)[0],
          base.party.members[1]!,
        ],
        activeIndex: 0,
      },
      battle: sparseBattle,
    };

    const snap = createPreviewViewModelSource('battle').getSnapshot();
    expect(() => resolveExploreOnboardingHint(sparseState, snap, 0, false, CONTENT_PACK)).not.toThrow();
    expect(() =>
      resolveBossBattleTacticalHint(
        { ...sparseState, battle: { ...sparseBattle, isBoss: true } },
        snap,
        CONTENT_PACK,
      ),
    ).not.toThrow();

    // [AUDIT-5 R2] Remaining sparse null-entry guards in sceneHelpers.ts & ExploreScene.ts requestAttemptPact
    expect(() =>
      resolveRecommendedPactReplaceSlot(
        [
          { speciesId: 'echo_eave', hp: 70, maxHp: 80 },
          null as unknown as { speciesId: string; hp: number; maxHp: number },
          { speciesId: 'corrode_moss', hp: 50, maxHp: 80 },
        ],
        0,
      ),
    ).not.toThrow();
    expect(
      resolveBackRowSnipeTargetIndex({
        enemies: [
          null as unknown as { hp: number; row: 'front' | 'back' },
          { hp: 40, row: 'front' },
          { hp: 30, row: 'back' },
        ],
        primarySkillRowTarget: 'back',
        hasManualTargetSelection: false,
      }),
    ).toBe(2);
    expect(
      canDispatchExploreLeadSwap({
        isPreview: false,
        phase: 'explore',
        codexOpen: false,
        shrineOfferOpen: false,
        sanctuaryOpen: false,
        pactReplaceOpen: false,
        settlementOpen: false,
        hasPendingShrineOffer: false,
        hasPendingSanctuary: false,
        members: [
          { hp: 70 },
          null as unknown as { hp: number },
          { hp: 50 },
        ],
        activeIndex: 0,
        targetIndex: 1,
      }),
    ).toBe(false);
    expect(() =>
      findWeaknessBenchAllyWithRisk(
        {
          ...sparseState,
          party: {
            ...sparseState.party,
            members: [
              null as unknown as (typeof base.party.members)[0],
              base.party.members[1]!,
            ],
            activeIndex: 0,
          },
        },
        snap,
        CONTENT_PACK,
      ),
    ).not.toThrow();
    expect(() =>
      resolveNearbyRoamerScout({
        phase: 'explore',
        playerPos: { x: 2, y: 2 },
        width: 8,
        height: 8,
        visible: Array.from({ length: 64 }, () => true),
        encounters: [
          {
            id: 'enc_1',
            speciesId: 'echo_eave',
            element: 'metal',
            tier: 'common',
            pos: { x: 3, y: 2 },
            resolved: false,
          },
        ],
        party: {
          activeIndex: 0,
          members: [
            null as unknown as (typeof base.party.members)[0],
            base.party.members[1]!,
          ],
        },
        content: CONTENT_PACK,
      }),
    ).not.toThrow();
    const exploreSceneSrc = readWorkspaceFile('src/scenes/ExploreScene.ts');
    expect(exploreSceneSrc).toContain('hasLivingActiveMember: activeMember != null && activeMember.hp > 0');
    expect(exploreSceneSrc).toContain('simMember != null ? simMember.hp > 0 : unit.hp > 0');
  });

  it('[AUDIT-7][P2] baseCampOverlay.ts avoids Read->Write->Read reflow in syncRosterScrollCue and skips loadout measurement on roster scroll', () => {
    activeDom = installFakeDom();
    const overlay = mountBaseCampOverlay(activeDom.host as unknown as HTMLElement);
    try {
      const baseCampView = createPreviewBaseCampView();
      overlay.update(baseCampView as BaseCampView, { isPreview: false });
      activeDom.hooks.opsLog.length = 0;
      activeDom.flushAllRafs();

      // 1. Verify initial open sync has zero layout reads AFTER any DOM write (no Read->Write->Read thrash!)
      const firstWriteIdx = activeDom.hooks.opsLog.findIndex((op) => op.startsWith('write:'));
      const readsAfterWrite =
        firstWriteIdx >= 0
          ? activeDom.hooks.opsLog.slice(firstWriteIdx + 1).filter((op) => op.startsWith('read:'))
          : [];
      expect(readsAfterWrite, `Forced reflow opsLog: ${activeDom.hooks.opsLog.join(' -> ')}`).toEqual([]);

      // 2. Pure rosterGrid scroll MUST NOT re-measure loadoutRelicChipsEl!
      activeDom.hooks.loadoutLayoutReads = 0;
      activeDom.hooks.opsLog.length = 0;
      const rosterGrid = activeDom.host.findByClass('nc-basecamp-roster-grid')!;
      rosterGrid.scrollTop = 120;
      rosterGrid.dispatch('scroll');
      activeDom.flushAllRafs();
      expect(activeDom.hooks.loadoutLayoutReads).toBe(0);
    } finally {
      overlay.destroy();
    }
  });
});
