import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm, SANCTUARY_UNLOCK_RULES } from '../src/data/index';
import { createDefaultMetaProgress, evaluateMetaProgress, settleRunToMeta } from '../src/save/storage';
import { resolveExploreOnboardingHint } from '../src/scenes/sceneHelpers';
import {
  createRun,
  step,
  type BattleState,
  type ContentPack,
  type CreatureInstance,
  type RelicDef,
  type RunState,
  type SkillDef,
} from '../src/sim/index';
import { buildEnemyIntents } from '../src/sim/battle/combat';
import { mountHud } from '../src/ui/hud';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import { mountPactReplaceModal, type PactReplaceRequest } from '../src/ui/pactReplaceModal';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { BindingTelemetryView, SkillSlotView, UiViewModel, UnitView } from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless DOM Stub with Granular Property/Attribute Write Tracking
// =============================================================================

const MODERN_SLANG_TERMS = ['面板', '破防', '大招', '真伤', '吃满', '构筑'] as const;
const ENGLISH_STAT_ABBREVS = /\b(?:HP|ATK|DEF|SPD)\b/;

function assertCleanPlayerCopy(text: string, label: string): void {
  expect(findForbiddenTerm(text), `${label} must contain zero forbidden terms`).toBeNull();
  for (const slang of MODERN_SLANG_TERMS) {
    expect(text, `${label} must not contain modern slang "${slang}"`).not.toContain(slang);
  }
  expect(ENGLISH_STAT_ABBREVS.test(text), `${label} must not contain English stat abbreviations`).toBe(
    false,
  );
}

function readWorkspaceFile(relPath: string): string {
  return fs.readFileSync(path.resolve(import.meta.dirname, '..', relPath), 'utf8');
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
    if (child.parentNode !== null) child.parentNode.removeChild(child);
    child.parentNode = this;
    child.isConnected = true;
    this.children.push(child);
    return child;
  }

  public removeChild<T extends FakeElement>(child: T): T {
    const idx = this.children.indexOf(child);
    if (idx >= 0) this.children.splice(idx, 1);
    child.parentNode = null;
    child.isConnected = false;
    return child;
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) {
      c.parentNode = null;
      c.isConnected = false;
    }
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }
}

class FakeElement extends FakeNode {
  public readonly tagName: string;
  public id = '';
  public type = '';
  public tabIndex = 0;
  public width = 0;
  public height = 0;
  public domWriteCount = 0;
  private _className = '';
  private _hidden = false;
  private _disabled = false;
  private _title = '';
  private _text = '';
  private readonly _datasetRaw: Record<string, string | undefined> = {};
  public readonly dataset: Record<string, string | undefined>;
  public readonly style: Record<string, string> = {};
  public readonly attrs = new Map<string, string>();
  public readonly listeners = new Map<string, Array<(ev: unknown) => void>>();

  public readonly classList = {
    add: (...tokens: string[]): void => {
      this.domWriteCount += 1;
      for (const t of tokens) this.toggleClassInternal(t, true);
    },
    remove: (...tokens: string[]): void => {
      this.domWriteCount += 1;
      for (const t of tokens) this.toggleClassInternal(t, false);
    },
    toggle: (token: string, force?: boolean): boolean => {
      this.domWriteCount += 1;
      return this.toggleClassInternal(token, force);
    },
    contains: (token: string): boolean => this._className.split(/\s+/).filter(Boolean).includes(token),
  };

  constructor(tag: string) {
    super();
    this.tagName = tag.toUpperCase();
    this.dataset = new Proxy(this._datasetRaw, {
      set: (target, prop, value) => {
        this.domWriteCount += 1;
        target[String(prop)] = value === undefined ? undefined : String(value);
        return true;
      },
      deleteProperty: (target, prop) => {
        this.domWriteCount += 1;
        delete target[String(prop)];
        return true;
      },
    });
  }

  private toggleClassInternal(token: string, force?: boolean): boolean {
    const tokens = this._className.split(/\s+/).filter(Boolean);
    const has = tokens.includes(token);
    const want = force === undefined ? !has : force;
    if (want && !has) tokens.push(token);
    if (!want && has) tokens.splice(tokens.indexOf(token), 1);
    this._className = tokens.join(' ');
    return want;
  }

  public get className(): string {
    return this._className;
  }

  public set className(val: string) {
    this.domWriteCount += 1;
    this._className = val;
  }

  public get hidden(): boolean {
    return this._hidden;
  }

  public set hidden(val: boolean) {
    this.domWriteCount += 1;
    this._hidden = val;
  }

  public get disabled(): boolean {
    return this._disabled;
  }

  public set disabled(val: boolean) {
    this.domWriteCount += 1;
    this._disabled = val;
  }

  public get title(): string {
    return this._title;
  }

  public set title(val: string) {
    this.domWriteCount += 1;
    this._title = val;
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(val: string) {
    this.domWriteCount += 1;
    this._text = val;
    for (const c of this.children) {
      c.parentNode = null;
      c.isConnected = false;
    }
    this.children.length = 0;
  }

  public setAttribute(name: string, value: string): void {
    this.domWriteCount += 1;
    this.attrs.set(name, value);
  }

  public getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.domWriteCount += 1;
    this.attrs.delete(name);
  }

  public addEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }

  public removeEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type);
    if (!arr) return;
    const idx = arr.indexOf(fn);
    if (idx >= 0) arr.splice(idx, 1);
  }

  public remove(): void {
    if (this.parentNode !== null) this.parentNode.removeChild(this);
  }

  public focus(): void {
    const doc = (globalThis as { document?: { activeElement?: unknown } }).document;
    if (doc) doc.activeElement = this;
  }

  public blur(): void {
    const doc = (globalThis as { document?: { activeElement?: unknown } }).document;
    if (doc && doc.activeElement === this) doc.activeElement = null;
  }

  public getContext(): null {
    return null;
  }

  public findAll(pred: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    const walk = (n: FakeElement): void => {
      if (pred(n)) out.push(n);
      for (const c of n.children) walk(c);
    };
    walk(this);
    return out;
  }

  public findByClass(token: string): FakeElement | null {
    return this.findAll((el) => el.classList.contains(token))[0] ?? null;
  }
}

class FakeButtonElement extends FakeElement {
  constructor() {
    super('button');
  }
}

const DOM_KEYS = [
  'document',
  'window',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
] as const;

interface DomEnv {
  readonly host: FakeElement;
  dispatchWindowKeyDown(eventInit: {
    readonly code?: string;
    readonly key?: string;
    readonly shiftKey?: boolean;
    readonly repeat?: boolean;
    readonly ctrlKey?: boolean;
    readonly metaKey?: boolean;
    readonly altKey?: boolean;
    readonly defaultPrevented?: boolean;
  }): { defaultPrevented: boolean; propagationStopped: boolean; immediatePropagationStopped: boolean };
  restore(): void;
}

let activeDom: DomEnv | null = null;

function installFakeDom(): DomEnv {
  const prev = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_KEYS) {
    prev.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  const host = new FakeElement('div');
  const winListeners = new Map<string, Array<(ev: unknown) => void>>();
  const doc = {
    body: host,
    activeElement: null as unknown,
    createElement(tag: string): FakeElement {
      return tag.toLowerCase() === 'button' ? new FakeButtonElement() : new FakeElement(tag);
    },
    addEventListener(): void {},
    removeEventListener(): void {},
  };
  const win = {
    devicePixelRatio: 1,
    innerWidth: 1280,
    innerHeight: 720,
    addEventListener(type: string, fn: (ev: unknown) => void): void {
      const arr = winListeners.get(type) ?? [];
      arr.push(fn);
      winListeners.set(type, arr);
    },
    removeEventListener(type: string, fn: (ev: unknown) => void): void {
      const arr = winListeners.get(type);
      if (!arr) return;
      const idx = arr.indexOf(fn);
      if (idx >= 0) arr.splice(idx, 1);
    },
  };
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Node', { value: FakeNode, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', {
    value: FakeElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'HTMLButtonElement', {
    value: FakeButtonElement,
    configurable: true,
    writable: true,
  });

  const env: DomEnv = {
    host,
    dispatchWindowKeyDown(eventInit) {
      let defaultPrevented = eventInit.defaultPrevented ?? false;
      let propagationStopped = false;
      let immediatePropagationStopped = false;
      const ev = {
        code: eventInit.code ?? '',
        key: eventInit.key ?? '',
        shiftKey: eventInit.shiftKey ?? false,
        repeat: eventInit.repeat ?? false,
        ctrlKey: eventInit.ctrlKey ?? false,
        metaKey: eventInit.metaKey ?? false,
        altKey: eventInit.altKey ?? false,
        target: doc.activeElement ?? host,
        get defaultPrevented() {
          return defaultPrevented;
        },
        preventDefault() {
          defaultPrevented = true;
        },
        stopPropagation() {
          propagationStopped = true;
        },
        stopImmediatePropagation() {
          immediatePropagationStopped = true;
        },
      };
      for (const fn of [...(winListeners.get('keydown') ?? [])]) {
        if (immediatePropagationStopped) break;
        fn(ev);
      }
      return { defaultPrevented, propagationStopped, immediatePropagationStopped };
    },
    restore() {
      for (const key of DOM_KEYS) {
        const d = prev.get(key);
        if (d === undefined) delete (globalThis as Record<string, unknown>)[key];
        else Object.defineProperty(globalThis, key, d);
      }
    },
  };
  activeDom = env;
  return env;
}

afterEach(() => {
  activeDom?.restore();
  activeDom = null;
});

function makeCreature(overrides: Partial<CreatureInstance> = {}): CreatureInstance {
  return {
    uid: overrides.uid ?? 'unit_1',
    speciesId: overrides.speciesId ?? 'echo_eave',
    clan: overrides.clan ?? 'echo',
    element: overrides.element ?? 'water',
    row: overrides.row ?? 'front',
    level: overrides.level ?? 1,
    maxHp: overrides.maxHp ?? 100,
    hp: overrides.hp ?? 80,
    atk: overrides.atk ?? 20,
    def: overrides.def ?? 10,
    spd: overrides.spd ?? 12,
    shield: overrides.shield ?? 0,
    weakness: overrides.weakness ?? 0,
    hostility: overrides.hostility ?? 0,
    charge: overrides.charge ?? 0,
    maxCharge: overrides.maxCharge ?? 4,
    skillIds: overrides.skillIds ?? ['uni_quick_strike'],
    affixes: overrides.affixes ?? [],
    statuses: overrides.statuses ?? [],
  };
}

function makeUnitView(
  overrides: Partial<UnitView> & { readonly speciesId: string; readonly name: string },
): UnitView {
  return {
    instanceId: overrides.instanceId ?? `uid_${overrides.speciesId}`,
    speciesId: overrides.speciesId,
    name: overrides.name,
    clan: overrides.clan ?? 'echo',
    element: overrides.element ?? 'water',
    side: overrides.side ?? 'ally',
    row: overrides.row ?? 'front',
    isActive: overrides.isActive ?? false,
    isBoss: overrides.isBoss ?? false,
    hp: overrides.hp ?? 48,
    maxHp: overrides.maxHp ?? 60,
    shield: overrides.shield ?? 0,
    weakness: overrides.weakness ?? 0,
    hostility: overrides.hostility ?? 0,
    charge: overrides.charge ?? 0,
    maxCharge: overrides.maxCharge ?? 4,
    affixes: overrides.affixes ?? [],
  };
}

function approxCjkUnits(line: string): number {
  let units = 0;
  for (const ch of line) {
    units += ch.charCodeAt(0) > 0x7f ? 1 : 0.56;
  }
  return units;
}

// =============================================================================
// R61-AuditFix-A RED -> GREEN Suite
// =============================================================================

describe('R61-AuditFix-A: Core HUD, Modal, SceneHelpers, LiveAdapter & Unlock Decoupling', () => {
  it('[R61-AUD-1][P1] hud.ts binding hostility chip tooltip truthfully describes combined hostility (floor + target) and rejects false standalone claims', () => {
    const env = installFakeDom();
    const baseBattleVm = createPreviewViewModelSource('battle').getSnapshot();
    const hud = mountHud(env.host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onAttemptPact: () => {},
    });

    try {
      hud.update(baseBattleVm, { isPreview: false });
      const bindingFactors = env.host.findByClass('nc-binding-factors')!;
      const factorHostChip = bindingFactors.children[3]!;
      expect(factorHostChip.title).toBe(
        '综合敌意（本层敌意 + 目标自身敌意）带来的结契减益（-12%；结契失败会推高敌意，可通过安抚技或火盆敛息降低）',
      );
      expect(factorHostChip.getAttribute('aria-label')).toBe(factorHostChip.title);
      expect(factorHostChip.title).not.toContain('独立于顶栏本层敌意');
      expect(factorHostChip.title).not.toContain('随回合与承伤上升');
      assertCleanPlayerCopy(factorHostChip.title, 'factorHostChip combined hostility tip');

      // Dynamic penalty value updates cleanly
      const updatedBinding: BindingTelemetryView = {
        ...baseBattleVm.battle!.binding!,
        breakdown: {
          ...baseBattleVm.battle!.binding!.breakdown,
          hostilityPenaltyPct: 25,
        },
      };
      hud.update(
        {
          ...baseBattleVm,
          battle: { ...baseBattleVm.battle!, binding: updatedBinding },
        },
        { isPreview: false },
      );
      expect(factorHostChip.title).toBe(
        '综合敌意（本层敌意 + 目标自身敌意）带来的结契减益（-25%；结契失败会推高敌意，可通过安抚技或火盆敛息降低）',
      );
      expect(factorHostChip.getAttribute('aria-label')).toBe(factorHostChip.title);
    } finally {
      hud.destroy();
    }
  });

  it('[R61-AUD-2][P1] pactReplaceModal KeyP with shiftKey confirms codex-only (-1) instead of replacing bench, and subtitle breaks cleanly with zero trailing middot at 1280x720', () => {
    const env = installFakeDom();
    const onSelectSlot = vi.fn();
    const modal = mountPactReplaceModal(env.host as unknown as HTMLElement, {
      onSelectSlot,
    });

    const makeReq = (recommendedSlotIndex: number, allLivingActive = false): PactReplaceRequest => ({
      targetIndex: 1,
      targetName: '碑印兽',
      targetSpeciesId: 'seal_stele',
      targetClan: 'seal',
      targetElement: 'earth',
      chancePct: 76,
      recommendedSlotIndex,
      slots: [
        {
          slotIndex: 0,
          unit: makeUnitView({ speciesId: 'echo_eave', name: '檐鸣兽', isActive: true }),
          isLivingActive: true,
          isRecommended: false,
        },
        {
          slotIndex: 1,
          unit: makeUnitView({ speciesId: 'corrode_moss', name: '苔蚀兽', row: 'back' }),
          isLivingActive: allLivingActive,
          isRecommended: recommendedSlotIndex === 1,
        },
        {
          slotIndex: 2,
          unit: makeUnitView({ speciesId: 'ember_candle', name: '残烛灵', row: 'back', hp: 0 }),
          isLivingActive: allLivingActive,
          isRecommended: recommendedSlotIndex === 2,
        },
      ],
    });

    try {
      // 1. Shift+P when recommendedSlotIndex=2 MUST call confirmSlot(-1) (codex-only), NEVER slot 2!
      modal.open(makeReq(2));
      const resShiftP = env.dispatchWindowKeyDown({
        code: 'KeyP',
        key: 'P',
        shiftKey: true,
        repeat: false,
      });
      expect(resShiftP.defaultPrevented).toBe(true);
      expect(resShiftP.propagationStopped).toBe(true);
      expect(resShiftP.immediatePropagationStopped).toBe(true);
      expect(onSelectSlot).toHaveBeenCalledTimes(1);
      expect(onSelectSlot).toHaveBeenLastCalledWith(1, -1);
      expect(modal.isOpen()).toBe(false);

      // 2. Shift+P even when effectiveRecommendedSlot === -1 MUST still confirm codex-only (-1)
      modal.open(makeReq(-1, true));
      env.dispatchWindowKeyDown({
        code: 'KeyP',
        key: 'P',
        shiftKey: true,
        repeat: false,
      });
      expect(onSelectSlot).toHaveBeenCalledTimes(2);
      expect(onSelectSlot).toHaveBeenLastCalledWith(1, -1);
      expect(modal.isOpen()).toBe(false);

      // 3. Repeat Shift+P is suppressed cleanly without firing onSelectSlot
      modal.open(makeReq(2));
      const resRepeat = env.dispatchWindowKeyDown({
        code: 'KeyP',
        key: 'P',
        shiftKey: true,
        repeat: true,
      });
      expect(resRepeat.defaultPrevented).toBe(true);
      expect(onSelectSlot).toHaveBeenCalledTimes(2);
      expect(modal.isOpen()).toBe(true);

      // 4. Plain KeyP (shiftKey: false) still confirms effectiveRecommendedSlot (2)
      env.dispatchWindowKeyDown({
        code: 'KeyP',
        key: 'p',
        shiftKey: false,
        repeat: false,
      });
      expect(onSelectSlot).toHaveBeenCalledTimes(3);
      expect(onSelectSlot).toHaveBeenLastCalledWith(1, 2);
      expect(modal.isOpen()).toBe(false);

      // 5. Subtitle breaks cleanly into lines with zero dangling trailing middot '·' at 1280x720
      modal.open(makeReq(2));
      const subtitle = env.host.findByClass('nc-pact-replace-subtitle')!;
      expect(subtitle.textContent).toContain('[0] 仅入谱不换阵');
      expect(subtitle.textContent).toContain('战中按 [Shift+P] 可跳过本窗直接仅入谱');
      assertCleanPlayerCopy(subtitle.textContent, 'pactReplaceModal subtitle');

      const lines: string[] = [];
      if (subtitle.children.length > 0) {
        let current = '';
        for (const child of subtitle.children) {
          if (child.tagName === 'BR') {
            lines.push(current.trim());
            current = '';
          } else {
            current += child.textContent;
          }
        }
        if (current.trim().length > 0) {
          lines.push(current.trim());
        }
      } else {
        lines.push(subtitle.textContent.trim());
      }
      expect(lines.length).toBeGreaterThanOrEqual(1);
      for (const line of lines) {
        expect(line.endsWith('·'), `Subtitle line must not end with dangling middot: "${line}"`).toBe(
          false,
        );
        // 720px card content width at 12px font holds ~58 CJK units; keep each explicit line <= 54 units
        expect(
          approxCjkUnits(line),
          `Subtitle line should fit cleanly on 1 line inside 760px card at 1280x720: "${line}"`,
        ).toBeLessThanOrEqual(54);
      }
    } finally {
      modal.destroy();
    }
  });

  it('[R61-AUD-6 (Part A)][P2] sceneHelpers computeSelfHpCostDeltaBpForCoach avoids [...effects, def.downside] spread allocation while computing exact effects + downside HP cost deltas', () => {
    const helperSrc = readWorkspaceFile('src/scenes/sceneHelpers.ts');
    expect(helperSrc).not.toContain('[...effects, def.downside]');

    const baseRun = createRun(20261203, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    const previewBattleVm = createPreviewViewModelSource('battle').getSnapshot();

    const hpPctWeaknessSkill: SkillDef = {
      id: 'test_r61_aud6_hp_weak',
      name: '微焰引弱',
      clan: 'ember',
      element: 'fire',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'apply_weakness',
      weaknessStacks: 1,
      power: 0,
      cost: { type: 'hp_pct', amount: 2000 }, // rawCost = 20 on maxHp 100
      description: '自损气血并对敌施加虚弱。',
    };
    const bothEffectsAndDownsideRelic: RelicDef = {
      ...(CONTENT_PACK.relics[0] as RelicDef),
      id: 'relic_r61_aud6_hp_cost',
      effects: [
        {
          hook: 'on_hit',
          op: { op: 'modify_self_hp_cost_bp', value: -5000 }, // -50%
        },
      ],
      downside: {
        hook: 'on_hit',
        oncePerBattle: true,
        op: { op: 'modify_self_hp_cost_bp', value: 2500 }, // +25% at trigIdx=1 => net -25% => cost 15
      },
    };
    const customContent: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, hpPctWeaknessSkill],
      relics: [...CONTENT_PACK.relics, bothEffectsAndDownsideRelic],
    };

    const ally = makeCreature({
      uid: 'ally_hp_aud6',
      speciesId: 'ember_candle',
      clan: 'ember',
      element: 'fire',
      hp: 15, // === net cost 15 (NOT > 15 -> uncastable when downside active; > 10 -> castable once downside trigIdx=1 consumed!)
      maxHp: 100,
      skillIds: ['test_r61_aud6_hp_weak'],
    });
    const foe = makeCreature({
      uid: 'foe_hp_aud6',
      speciesId: 'seal_stele',
      hp: 80,
      maxHp: 80,
      weakness: 0,
    });
    const makeState = (triggeredOnceKeys: readonly string[]): RunState => ({
      ...baseRun,
      phase: 'battle',
      codex: { ...baseRun.codex, pactedSpeciesCount: 1 },
      stats: { ...baseRun.stats, battlesWon: 0, pactsSucceeded: 0, pactsAttempted: 0 },
      party: { ...baseRun.party, activeIndex: 0, members: [ally] },
      relics: [
        {
          id: 'relic_r61_aud6_hp_cost',
          charges: 0,
          maxCharges: null,
          active: true,
          triggeredCount: 0,
        },
      ],
      battle: {
        encounterId: 'enc_r61_aud6',
        encounterTier: 'common',
        isBoss: false,
        turn: 1,
        enemies: [foe],
        pactTargetUid: foe.uid,
        pactAttempts: 0,
        maxPactAttempts: 3,
        enemyShieldBroken: false,
        brokenEnemyUids: [],
        allowEvade: true,
        triggeredOnceKeys,
        pactFactors: {
          chanceBp: 2500,
          conditionMet: true,
          breakdown: {
            baseBp: 2500,
            weaknessBp: 0,
            sameClanCount: 0,
            sameClanBp: 0,
            hostilityBp: 0,
          },
        },
      } as unknown as BattleState,
    });

    const vm: UiViewModel = {
      ...previewBattleVm,
      phase: 'battle',
      battle: {
        ...previewBattleVm.battle!,
        activeSkills: undefined,
        binding: {
          ...previewBattleVm.battle!.binding!,
          targetInstanceId: foe.uid,
          targetName: '碑印兽',
          chancePct: 25,
          conditionMet: true,
        },
      },
    };

    // With downside active (trigIdx = 1 not triggered): net delta = -2500 -> cost 15 -> ally hp=15 cannot cast!
    const hintBlocked = resolveExploreOnboardingHint(makeState([]), vm, 0, false, customContent);
    expect(hintBlocked?.text ?? '').toContain('当前气血不足以发动「微焰引弱」');

    // Once downside triggeredOnceKey `relic:relic_r61_aud6_hp_cost:1` is consumed: net delta = -5000 -> cost 10 -> ally hp=15 CAN cast!
    const hintCastable = resolveExploreOnboardingHint(
      makeState(['relic:relic_r61_aud6_hp_cost:1']),
      vm,
      0,
      false,
      customContent,
    );
    expect(hintCastable?.text ?? '').toContain('微焰引弱');
    expect(hintCastable?.text ?? '').not.toContain('当前气血不足以发动');
    expect(hintCastable?.highlightAction).toBe('skill0');
  });

  it('[R48-5][P2] hud.ts safely handles sparse battle.activeSkills ([null] and [null, skill]) and matches interactive canFlee in non-interactive battleActionHint', () => {
    const env = installFakeDom();
    const baseBattleVm = createPreviewViewModelSource('battle').getSnapshot();
    const baseBattle = baseBattleVm.battle!;

    // 1. Interactive HUD with sparse activeSkills: [null]
    const hud = mountHud(env.host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onAttemptPact: () => {},
      onFlee: () => {},
    });
    try {
      const allNullSkillsVm: UiViewModel = {
        ...baseBattleVm,
        battle: {
          ...baseBattle,
          activeSkills: [null as unknown as SkillSlotView],
        },
      };
      expect(() => hud.update(allNullSkillsVm, { isPreview: false })).not.toThrow();
      const inspectBtn = env.host.findByClass('nc-skill-inspect-btn')!;
      expect(inspectBtn.hidden).toBe(true);
      expect(hud.cycleSkillInspect?.()).toBeNull();

      // 2. Sparse activeSkills with a valid skill at index 1 ([null, validSkill])
      const validSkill: SkillSlotView = {
        id: 'test_r48_5_back_snipe',
        skillIndex: 1,
        keyHint: 'K',
        name: '穿廊回音',
        rowTarget: 'back',
        castable: true,
        description: '越排锁定后排敌兽。',
      };
      const sparseWithValidVm: UiViewModel = {
        ...baseBattleVm,
        battle: {
          ...baseBattle,
          activeSkills: [null as unknown as SkillSlotView, validSkill],
        },
      };
      expect(() => hud.update(sparseWithValidVm, { isPreview: false })).not.toThrow();
      expect(inspectBtn.hidden).toBe(false);
      // cycleSkillInspect skips null slot 0 -> lands on valid slot 1 -> closes on next press
      expect(hud.cycleSkillInspect?.()).toBe(1);
      expect(hud.cycleSkillInspect?.()).toBeNull();
    } finally {
      hud.destroy();
    }

    // 3. Non-interactive HUD canFlee consistency: isBoss or isEliteTrial MUST override canFlee: true
    const previewEnv = installFakeDom();
    const previewHud = mountHud(previewEnv.host as unknown as HTMLElement);
    try {
      previewHud.update(
        {
          ...baseBattleVm,
          battle: {
            ...baseBattle,
            canFlee: true,
            isBoss: true,
            isEliteTrial: false,
          },
        },
        { isPreview: false },
      );
      const hint = previewEnv.host.findByClass('nc-battle-hint-pill')!;
      expect(hint.hidden).toBe(false);
      expect(hint.textContent).toBe('镇守不可撤退 · [R] 重开');

      previewHud.update(
        {
          ...baseBattleVm,
          battle: {
            ...baseBattle,
            canFlee: true,
            isBoss: false,
            isEliteTrial: true,
          },
        },
        { isPreview: false },
      );
      expect(hint.hidden).toBe(false);
      expect(hint.textContent).toBe('试炼不可撤退 · [R] 重开');
    } finally {
      previewHud.destroy();
    }
  });

  it('[R61-AUD-6 (Part A)][P2] hud.ts eliminates steady-frame allocations and performs 0 redundant DOM writes on whisperBar, skillBtn0..2, pactBtn, fleeBtn, and battleActionHint', () => {
    const hudSrc = readWorkspaceFile('src/ui/hud.ts');
    expect(hudSrc).toContain('DEFAULT_SKILL_FALLBACKS');
    expect(hudSrc).not.toContain('const skillSlots = [skillSlot0, skillSlot1, skillSlot2]');
    expect(hudSrc).not.toContain('skillSlots.filter(');

    // 1. Interactive HUD steady-frame memoization + live update accuracy
    const env = installFakeDom();
    const baseBattleVm = createPreviewViewModelSource('battle').getSnapshot();
    const baseExploreVm = createPreviewViewModelSource().getSnapshot();
    const hud = mountHud(env.host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onAttemptPact: () => {},
      onCycleTarget: () => {},
      onFlee: () => {},
    });

    try {
      const explicitSkills: readonly SkillSlotView[] = [
        {
          id: 'skill_j',
          skillIndex: 0,
          keyHint: 'J',
          name: '檐鸣迅击',
          castable: true,
          description: '迅捷打击目标。',
          impactPreview: {
            targetSummary: '目标：碑印兽',
            matchupTag: '相克',
            matchupTone: 'advantage',
            effectSummary: '预计 18 伤',
          },
        },
        {
          id: 'skill_k',
          skillIndex: 1,
          keyHint: 'K',
          name: '穿廊越响',
          rowTarget: 'back',
          costTag: '2能',
          castable: true,
          description: '越排打击后排目标。',
        },
      ];
      const battleVm1: UiViewModel = {
        ...baseBattleVm,
        latestEventLine: '檐鸣兽以清啸逼退前锋',
        battle: {
          ...baseBattleVm.battle!,
          activeSkills: explicitSkills,
          canFlee: true,
          isBoss: false,
          isEliteTrial: false,
        },
      };
      hud.update(battleVm1, { isPreview: false });

      const whisperBar = env.host.findByClass('nc-whisper-bar')!;
      const skillBtns = env.host.findAll(
        (el) => el.tagName === 'BUTTON' && el.dataset.skillSlot !== undefined,
      );
      expect(skillBtns).toHaveLength(3);
      const pactBtn = env.host.findByClass('nc-battle-action-btn--pact')!;
      const fleeBtn = env.host.findByClass('nc-battle-action-btn--flee')!;
      const battleActionHint = env.host.findByClass('nc-battle-hint-pill')!;

      // Reset write counters after initial paint
      const tracked = [whisperBar, ...skillBtns, pactBtn, fleeBtn, battleActionHint];
      for (const el of tracked) el.domWriteCount = 0;

      // Identical steady-state hud.update() MUST perform 0 DOM writes on all tracked nodes
      hud.update(battleVm1, { isPreview: false });
      expect(whisperBar.domWriteCount, 'whisperBar steady-state writes').toBe(0);
      expect(skillBtns[0]!.domWriteCount, 'skillBtn0 steady-state writes').toBe(0);
      expect(skillBtns[1]!.domWriteCount, 'skillBtn1 steady-state writes').toBe(0);
      expect(skillBtns[2]!.domWriteCount, 'skillBtn2 steady-state writes').toBe(0);
      expect(pactBtn.domWriteCount, 'pactBtn steady-state writes').toBe(0);
      expect(fleeBtn.domWriteCount, 'fleeBtn steady-state writes').toBe(0);
      expect(battleActionHint.domWriteCount, 'battleActionHint steady-state writes').toBe(0);

      // Legitimate updates MUST NOT be skipped!
      const updatedSkill0: SkillSlotView = {
        ...explicitSkills[0]!,
        castable: false,
        blockedReason: '蓄能不足',
      };
      const battleVm2: UiViewModel = {
        ...battleVm1,
        latestEventLine: '碑印兽护盾已破，正是结契良机',
        battle: {
          ...battleVm1.battle!,
          activeSkills: [updatedSkill0, explicitSkills[1]!],
          canFlee: false,
          binding: {
            ...battleVm1.battle!.binding!,
            chancePct: 84,
          },
        },
      };
      hud.update(battleVm2, { isPreview: false });
      expect(whisperBar.textContent).toBe('碑印兽护盾已破，正是结契良机');
      expect(skillBtns[0]!.disabled).toBe(true);
      expect(skillBtns[0]!.title).toContain('蓄能不足');
      expect(pactBtn.textContent).toContain('84%');
      expect(fleeBtn.disabled).toBe(true);

      // Transition battle -> explore -> battle MUST cleanly repaint on re-entry
      hud.update(baseExploreVm, { isPreview: false });
      hud.update(battleVm2, { isPreview: false });
      expect(skillBtns[0]!.disabled).toBe(true);
      expect(pactBtn.textContent).toContain('84%');
      expect(fleeBtn.disabled).toBe(true);
    } finally {
      hud.destroy();
    }

    // 2. Non-interactive HUD battleActionHint steady-frame memoization
    const previewEnv = installFakeDom();
    const previewHud = mountHud(previewEnv.host as unknown as HTMLElement);
    try {
      const nonInteractiveVm: UiViewModel = {
        ...baseBattleVm,
        battle: {
          ...baseBattleVm.battle!,
          canFlee: true,
          isBoss: false,
          isEliteTrial: false,
        },
      };
      previewHud.update(nonInteractiveVm, { isPreview: false });
      const hint = previewEnv.host.findByClass('nc-battle-hint-pill')!;
      hint.domWriteCount = 0;

      previewHud.update(nonInteractiveVm, { isPreview: false });
      expect(hint.domWriteCount, 'non-interactive battleActionHint steady-state writes').toBe(0);

      // Legitimate change updates immediately
      previewHud.update(
        {
          ...nonInteractiveVm,
          battle: { ...nonInteractiveVm.battle!, canFlee: false },
        },
        { isPreview: false },
      );
      expect(hint.domWriteCount).toBeGreaterThan(0);
      expect(hint.textContent).toBe('此战不可撤退 · [R] 重开');
    } finally {
      previewHud.destroy();
    }
  });

  it('[R48-2][P1] liveAdapter simulateUnitSwitchIncoming runs resolveSimBossPostAction() inside afterSwitchIntents so second slower foe reflects Phase 2 element/DEF/shield/ember', () => {
    const baseRun = createRun(20261204, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      content: CONTENT_PACK,
      maxFloors: 5,
    });

    // Bench ally passive: on_hit AoE counter that deals enough damage to push f3_kiln Boss into Phase 2
    const counterPassive: SkillDef = {
      id: 'test_r48_2_counter_aoe',
      name: '碎甲反震',
      clan: 'echo',
      element: 'metal',
      trigger: 'on_hit',
      target: 'enemy_all',
      effect: 'damage',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 80 }],
      description: '受击时反震全体敌兽。',
    };
    const customContent: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, counterPassive],
    };

    // Active ally has spd=20 (faster than BOTH foes -> both land in afterSwitchIntents!)
    const activeAlly = makeCreature({
      uid: 'ally_fast',
      speciesId: 'echo_eave',
      clan: 'echo',
      element: 'water',
      row: 'front',
      hp: 120,
      maxHp: 120,
      atk: 20,
      def: 10,
      spd: 20,
      skillIds: ['uni_quick_strike'],
    });
    // Bench ally is 'metal' so f3_kiln shifting 'earth' -> 'fire' deals 1.25x advantage (+ 2 ember = +20%!)
    const benchAlly = makeCreature({
      uid: 'ally_metal_counter',
      speciesId: 'echo_eave',
      clan: 'echo',
      element: 'metal',
      row: 'back',
      hp: 240,
      maxHp: 240,
      atk: 45,
      def: 10,
      spd: 12,
      skillIds: ['uni_quick_strike', counterPassive.id],
    });

    // f3_kiln Boss acts SECOND in afterSwitchIntents (spd=8 < add spd=14 < active spd=20).
    // Starts at 105/200 HP in Phase 1 (threshold 5000bp = 100 HP) with element='earth' and 0 ember.
    const kilnBoss = makeCreature({
      uid: 'boss_kiln_r48_2',
      speciesId: 'ember_kiln',
      clan: 'ember',
      element: 'earth',
      row: 'front',
      hp: 105,
      maxHp: 200,
      atk: 34,
      def: 10,
      spd: 8,
      shield: 0,
      skillIds: [],
    });
    // Slower add acts FIRST in afterSwitchIntents (spd=14), triggering benchAlly's on_hit counter -> Phase 2!
    const slowerAdd = makeCreature({
      uid: 'add_r48_2',
      speciesId: 'corrode_moss',
      clan: 'corrode',
      element: 'water',
      row: 'front',
      hp: 120,
      maxHp: 120,
      atk: 22,
      def: 10,
      spd: 14,
      shield: 0,
      skillIds: [],
    });

    const bossState = {
      bossUid: kilnBoss.uid,
      archetypeId: 'f3_kiln' as const,
      phase: 1 as const,
      maxPhases: 2 as const,
      phaseThresholdsBp: [5000] as const,
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: null,
    };
    const enemyIntents = buildEnemyIntents(
      [kilnBoss, slowerAdd],
      activeAlly,
      1,
      customContent,
      {},
      2,
      [activeAlly, benchAlly],
      10000,
      bossState,
    );

    const battleState: RunState = {
      ...baseRun,
      phase: 'battle',
      relics: [],
      party: {
        ...baseRun.party,
        activeIndex: 0,
        members: [activeAlly, benchAlly],
      },
      battle: {
        encounterId: 'enc_r48_2_kiln',
        encounterTier: 'boss',
        isBoss: true,
        turn: 1,
        enemies: [kilnBoss, slowerAdd],
        enemyIntents,
        skillCooldowns: {},
        enemyEnrageStacks: 0,
        pactTargetUid: kilnBoss.uid,
        pactAttempts: 0,
        maxPactAttempts: 3,
        enemyShieldBroken: false,
        brokenEnemyUids: [],
        allowEvade: false,
        pactFactors: {
          chanceBp: 1500,
          conditionMet: false,
          bondCondition: { kind: 'shield_broken' },
          breakdown: {
            baseBp: 1500,
            weaknessBp: 0,
            sameClanCount: 0,
            sameClanBp: 0,
            hostilityBp: 0,
          },
        },
        bossState,
      } as unknown as BattleState,
    };

    // 1. Run real combat step for switch_active -> memberIndex 1 to get ground-truth HP lost by benchAlly
    const stepped = step(battleState, { type: 'switch_active', memberIndex: 1 }, customContent);
    const liveBenchAfter = stepped.party.members[1]!;
    const liveBossAfter = stepped.battle!.enemies.find((e) => e.uid === kilnBoss.uid)!;
    // Confirm the live engine genuinely transitioned f3_kiln into Phase 2 (element -> fire) during the turn!
    expect(stepped.battle!.bossState?.phase).toBe(2);
    expect(liveBossAfter.element).toBe('fire');
    const exactLiveIncomingDamage = benchAlly.hp - liveBenchAfter.hp;
    expect(exactLiveIncomingDamage).toBeGreaterThan(0);

    // 2. Project switchForecast via liveAdapter and assert exact parity with live combat!
    const vm = projectRunStateToViewModel(battleState, { content: customContent });
    const benchView = vm.party[1]!;
    expect(benchView.switchForecast).toBeDefined();
    expect(benchView.switchForecast!.estimatedIncomingDamage).toBe(exactLiveIncomingDamage);
    expect(benchView.switchForecast!.estimatedNetDamage).toBe(exactLiveIncomingDamage);
  });

  it('@mon-content 4/5 unlock curve decoupling: r28-base-camp-integration looks up thresholds from SANCTUARY_UNLOCK_RULES and settles cleanly under simulated 4/5 curve', () => {
    const r28Src = readWorkspaceFile('tests/r28-base-camp-integration.test.ts');
    expect(r28Src).toContain('SANCTUARY_UNLOCK_RULES');
    expect(r28Src).toContain('relic_night_lantern');

    // Verify dynamic settlement logic also passes cleanly under simulated 4/5 curve (seal_stele: 4, night_lantern: 5)
    const rules45 = SANCTUARY_UNLOCK_RULES.map((rule) => {
      if (rule.reward.kind === 'starter_species' && rule.reward.speciesId === 'seal_stele') {
        return { ...rule, condition: { kind: 'codex_bound_count' as const, count: 4 } };
      }
      if (rule.reward.kind === 'starting_relic' && rule.reward.relicId === 'relic_night_lantern') {
        return { ...rule, condition: { kind: 'codex_bound_count' as const, count: 5 } };
      }
      return rule;
    });
    const content45: ContentPack = {
      ...CONTENT_PACK,
      unlockRules: rules45,
    };

    const makeCodex = (speciesIds: readonly string[]) => {
      const entries: Record<
        string,
        { speciesId: string; seenCount: number; pactedCount: number; discoveredAffixes: readonly string[] }
      > = {};
      for (const id of speciesIds) {
        entries[id] = { speciesId: id, seenCount: 1, pactedCount: 1, discoveredAffixes: [] };
      }
      const count = speciesIds.length;
      return {
        totalSpeciesCount: CONTENT_PACK.species.length,
        pactedSpeciesCount: count,
        globalBonusBp: Math.min(1000, Math.floor((count * 1000) / CONTENT_PACK.species.length)),
        entries,
      };
    };

    const metaAt3 = evaluateMetaProgress(
      { ...createDefaultMetaProgress(), codex: makeCodex(['echo_eave', 'corrode_moss', 'ember_candle']) },
      content45,
    );
    expect(metaAt3.unlockedStarterIds).not.toContain('seal_stele');
    expect(metaAt3.unlockedStartingRelicIds).not.toContain('relic_night_lantern');

    const base45Meta = {
      ...createDefaultMetaProgress(),
      codex: makeCodex(['echo_eave', 'corrode_moss', 'ember_candle']),
    };
    const run1Base = createRun(40501, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      maxFloors: 5,
      content: content45,
      codex: base45Meta.codex,
    });
    const run1End: RunState = {
      ...run1Base,
      phase: 'gameover',
      codex: makeCodex(['echo_eave', 'corrode_moss', 'ember_candle', 'corrode_salt']),
      stats: { ...run1Base.stats, newlyPactedSpeciesIds: ['corrode_salt'] },
    };
    const settled4 = settleRunToMeta(base45Meta, run1End, content45);
    expect(settled4.codex.pactedSpeciesCount).toBe(4);
    expect((settled4.lastRunUnlocks ?? []).map((u) => u.title)).toEqual(['碑印兽']);

    const run2End: RunState = {
      ...run1End,
      codex: makeCodex(['echo_eave', 'corrode_moss', 'ember_candle', 'corrode_salt', 'echo_well']),
      stats: { ...run1End.stats, newlyPactedSpeciesIds: ['echo_well'] },
    };
    const settled5 = settleRunToMeta(settled4, run2End, content45);
    expect(settled5.codex.pactedSpeciesCount).toBe(5);
    expect((settled5.lastRunUnlocks ?? []).map((u) => u.title)).toEqual(['夜巡竹灯']);
  });

  it('[R49-1][P1] pactReplaceModal maps [1]/[2]/[3] badges, aria-label, and digit keys by display position for sparse party slotIndices ([1,2,3] & [0,2,3]) while dispatching true sim slotIndex', () => {
    const env = installFakeDom();
    const onSelectSlot = vi.fn();
    const modal = mountPactReplaceModal(env.host as unknown as HTMLElement, {
      onSelectSlot,
    });

    try {
      // Case 1: Sparse party [null, m1, m2, m3] -> sim slotIndices [1, 2, 3]
      modal.open({
        targetIndex: 0,
        targetName: '铭印兽',
        targetSpeciesId: 'seal_inscribe',
        targetClan: 'seal',
        targetElement: 'earth',
        chancePct: 68,
        recommendedSlotIndex: 2,
        slots: [
          {
            slotIndex: 1,
            unit: makeUnitView({ speciesId: 'echo_eave', name: '檐鸣兽', isActive: true }),
            isLivingActive: true,
            isRecommended: false,
          },
          {
            slotIndex: 2,
            unit: makeUnitView({ speciesId: 'corrode_moss', name: '苔蚀兽', row: 'back' }),
            isLivingActive: false,
            isRecommended: true,
          },
          {
            slotIndex: 3,
            unit: makeUnitView({ speciesId: 'ember_candle', name: '烛烬兽', row: 'back', hp: 0 }),
            isLivingActive: false,
            isRecommended: false,
          },
        ],
      });

      const slotBtns = env.host.findByClass('nc-pact-replace-slots')!.children;
      expect(slotBtns.length).toBe(3);
      // Display hotkey badges must be [1], [2], [3] (NOT [2], [3], [4])
      expect(slotBtns.map((b) => b.findByClass('nc-pact-replace-key')?.textContent)).toEqual([
        '[1]',
        '[2]',
        '[3]',
      ]);
      // dataset.slotIndex still holds exact sim indices [1, 2, 3]
      expect(slotBtns.map((b) => b.dataset.slotIndex)).toEqual(['1', '2', '3']);
      // aria-label uses display seat number 1, 2, 3
      expect(slotBtns[0]!.getAttribute('aria-label')).toContain('席位 1 檐鸣兽');
      expect(slotBtns[1]!.getAttribute('aria-label')).toContain('席位 2 苔蚀兽');
      expect(slotBtns[2]!.getAttribute('aria-label')).toContain('席位 3 烛烬兽');

      // Pressing [1] targets display slot 0 (sim slotIndex 1, living active) -> does NOT select
      env.dispatchWindowKeyDown({ code: 'Digit1', key: '1', repeat: false });
      expect(onSelectSlot).toHaveBeenCalledTimes(0);

      // Pressing [3] selects the 3rd rendered card -> true sim slotIndex 3 (NOT 2!)
      env.dispatchWindowKeyDown({ code: 'Digit3', key: '3', repeat: false });
      expect(onSelectSlot).toHaveBeenCalledTimes(1);
      expect(onSelectSlot).toHaveBeenLastCalledWith(0, 3);

      // Case 2: Sparse party [m0, null, m2, m3] -> sim slotIndices [0, 2, 3]
      onSelectSlot.mockClear();
      modal.open({
        targetIndex: 1,
        targetName: '碑印兽',
        targetSpeciesId: 'seal_stele',
        targetClan: 'seal',
        targetElement: 'earth',
        chancePct: 72,
        recommendedSlotIndex: 2,
        slots: [
          {
            slotIndex: 0,
            unit: makeUnitView({ speciesId: 'echo_eave', name: '檐鸣兽', isActive: true }),
            isLivingActive: true,
            isRecommended: false,
          },
          {
            slotIndex: 2,
            unit: makeUnitView({ speciesId: 'corrode_moss', name: '苔蚀兽', row: 'back' }),
            isLivingActive: false,
            isRecommended: true,
          },
          {
            slotIndex: 3,
            unit: makeUnitView({ speciesId: 'ember_candle', name: '烛烬兽', row: 'back' }),
            isLivingActive: false,
            isRecommended: false,
          },
        ],
      });

      // Pressing [2] selects 2nd rendered card -> true sim slotIndex 2
      env.dispatchWindowKeyDown({ code: 'Digit2', key: '2', repeat: false });
      expect(onSelectSlot).toHaveBeenCalledTimes(1);
      expect(onSelectSlot).toHaveBeenLastCalledWith(1, 2);
    } finally {
      modal.destroy();
    }
  });
});
