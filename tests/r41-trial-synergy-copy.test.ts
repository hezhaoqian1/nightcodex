import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

import { CONTENT_PACK } from '../src/data/content-pack';
import { mountEliteTrialAndSynergyOverlay } from '../src/scenes/eliteTrialAndSynergyOverlay';
import { RELIC_SYNERGY_TAGS } from '../src/sim/battle/relicSynergy';
import {
  createRun,
  step,
  type ContentPack,
  type EliteTrialKind,
  type RelicInstance,
  type RelicSynergyTag,
  type RunState,
} from '../src/sim/index';
import { RELIC_SYNERGY_TAG_LABELS } from '../src/ui/liveAdapter';

class MockOverlayEl {
  readonly tagName: string;
  readonly children: MockOverlayEl[] = [];
  readonly attributes = new Map<string, string>();
  readonly style: Record<string, string> = {};
  readonly listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  className = '';
  private _text = '';
  hidden = false;
  type = '';
  parentNode: MockOverlayEl | null = null;
  ownerDocument: MockOverlayDoc | null = null;

  constructor(tagName: string, doc: MockOverlayDoc) {
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = doc;
  }

  get textContent(): string {
    if (this.children.length === 0) {
      return this._text;
    }
    return this.children.map((c) => c.textContent).join('');
  }

  set textContent(value: string) {
    for (const child of this.children) {
      child.parentNode = null;
    }
    this.children.length = 0;
    this._text = String(value);
  }

  get isConnected(): boolean {
    let cur: MockOverlayEl | null = this;
    while (cur !== null) {
      if (cur === this.ownerDocument?.root) {
        return true;
      }
      cur = cur.parentNode;
    }
    return false;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
  }

  getAttribute(name: string): string | null {
    return this.attributes.has(name) ? this.attributes.get(name)! : null;
  }

  appendChild(child: MockOverlayEl): MockOverlayEl {
    if (child.parentNode !== null) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  removeChild(child: MockOverlayEl): MockOverlayEl {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  remove(): void {
    this.parentNode?.removeChild(this);
  }

  addEventListener(type: string, fn: (...args: unknown[]) => void): void {
    let set = this.listeners.get(type);
    if (set === undefined) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: (...args: unknown[]) => void): void {
    this.listeners.get(type)?.delete(fn);
  }

  focus(): void {
    if (this.ownerDocument !== null) {
      this.ownerDocument.activeElement = this;
    }
  }

  findByClass(cls: string): MockOverlayEl | null {
    if (this.className.split(/\s+/).includes(cls)) {
      return this;
    }
    for (const child of this.children) {
      const hit = child.findByClass(cls);
      if (hit !== null) {
        return hit;
      }
    }
    return null;
  }

  findAllByClass(cls: string, out: MockOverlayEl[] = []): MockOverlayEl[] {
    if (this.className.split(/\s+/).includes(cls)) {
      out.push(this);
    }
    for (const child of this.children) {
      child.findAllByClass(cls, out);
    }
    return out;
  }
}

class MockOverlayDoc {
  activeElement: MockOverlayEl | null = null;
  readonly root: MockOverlayEl;
  readonly defaultView = {
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  constructor() {
    this.root = new MockOverlayEl('div', this);
  }

  createElement(tag: string): MockOverlayEl {
    return new MockOverlayEl(tag, this);
  }
}

function makeBaseRun(seed = 42): RunState {
  return createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    maxFloors: 5,
    content: CONTENT_PACK,
    eliteTrialMode: true,
    relicSynergyMode: true,
  });
}

function makePendingTrialState(base: RunState, kind: EliteTrialKind): RunState {
  const trialId = `trial_r41_${kind}`;
  return {
    ...base,
    phase: 'explore',
    eliteTrialMode: true,
    pendingEliteTrialId: trialId,
    dungeon: {
      ...base.dungeon,
      eliteTrials: [
        {
          id: trialId,
          pos: { ...base.dungeon.playerPos },
          kind,
          rewardKind: 'rare_relic',
          resolved: false,
        },
      ],
    },
  };
}

function makeIsolatedRelicContent(tag: RelicSynergyTag): {
  readonly content: ContentPack;
  readonly twoRelics: readonly RelicInstance[];
  readonly threeRelics: readonly RelicInstance[];
} {
  const template = CONTENT_PACK.relics[0]!;
  const defs = [0, 1, 2].map((i) => ({
    ...template,
    id: `r41_syn_${tag}_${i}`,
    synergyTags: [tag] as readonly RelicSynergyTag[],
  }));
  const insts: RelicInstance[] = defs.map((d) => ({
    id: d.id,
    active: true,
    charges: 0,
    maxCharges: null,
    triggeredCount: 0,
  }));
  return {
    content: {
      ...CONTENT_PACK,
      relics: [...CONTENT_PACK.relics, ...defs],
    },
    twoRelics: insts.slice(0, 2),
    threeRelics: insts,
  };
}

describe('R41 eliteTrialAndSynergyOverlay copy alignment & mechanical truthfulness', () => {
  it('aligns all 3 elite trial titles with canonical src/ui/eliteTrialModal.ts titles (zero stale titles)', () => {
    const modalSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/ui/eliteTrialModal.ts'),
      'utf8',
    );
    const expectedTitles: Readonly<Record<EliteTrialKind, string>> = {
      iron_gauntlet: '铁壁试炼',
      ember_crucible: '烬火熔炉',
      echo_duel: '回声对决',
    };

    // Confirm canonical modal titles exist verbatim in src/ui/eliteTrialModal.ts
    for (const [kind, title] of Object.entries(expectedTitles)) {
      const pattern = new RegExp(`${kind}:\\s*\\{[\\s\\S]*?title:\\s*'${title}'`);
      expect(modalSource, `src/ui/eliteTrialModal.ts should define ${kind} title "${title}"`).toMatch(
        pattern,
      );
    }

    const doc = new MockOverlayDoc();
    const ctrl = mountEliteTrialAndSynergyOverlay(doc.root as unknown as HTMLElement, {
      onChooseEliteTrial: () => {},
    });
    const base = makeBaseRun(42);

    try {
      for (const kind of ['iron_gauntlet', 'ember_crucible', 'echo_duel'] as const) {
        ctrl.update(makePendingTrialState(base, kind), CONTENT_PACK, false);
        const titleEl = doc.root.findByClass('nc-elite-trial-title');
        expect(titleEl).not.toBeNull();
        expect(titleEl!.textContent).toBe(`精锐试炼坛 · ${expectedTitles[kind]}`);
        expect(titleEl!.textContent).not.toContain('赤窑熔试');
        expect(titleEl!.textContent).not.toContain('回响决斗');
      }
    } finally {
      ctrl.destroy();
    }
  });

  it('matches real applyEliteTrialModifier sim mechanics honestly for iron_gauntlet, ember_crucible, and echo_duel', () => {
    // Use a minimal zero-passive synthetic content pack so all 3 trial kinds spawn the exact
    // same species and we verify applyEliteTrialModifier's exact stat deltas with zero noise.
    const templateSpecies = CONTENT_PACK.species[0]!;
    const templateSkill = CONTENT_PACK.skills[0]!;
    const cleanContent: ContentPack = {
      ...CONTENT_PACK,
      species: [
        {
          ...templateSpecies,
          id: 'r41_probe_beast',
          name: '试炼标尺兽',
          element: 'metal',
          clan: 'seal',
          rarity: 'rare',
          baseStats: { maxHp: 50, atk: 20, def: 12, spd: 8 },
          startingShield: 0,
          skillIds: ['r41_probe_strike'],
          description: 'R41 数值校验标尺异兽',
        },
      ],
      skills: [
        {
          ...templateSkill,
          id: 'r41_probe_strike',
          name: '试击',
          element: 'metal',
          power: 10,
          target: 'enemy_active',
          cost: { type: 'none', amount: 0 },
          effects: [],
          description: '基础攻击',
        },
      ],
      encounters: [],
    };
    const probeBase = createRun(42, {
      starterParty: [{ speciesId: 'r41_probe_beast' }],
      maxFloors: 5,
      content: cleanContent,
      eliteTrialMode: true,
      relicSynergyMode: true,
    });

    // Run all 3 trial kinds on the exact same species/seed/floor and cross-check exact deltas
    const ironBattle = step(
      makePendingTrialState(probeBase, 'iron_gauntlet'),
      { type: 'choose_elite_trial', choice: 'accept' },
      cleanContent,
    );
    const emberBattle = step(
      makePendingTrialState(probeBase, 'ember_crucible'),
      { type: 'choose_elite_trial', choice: 'accept' },
      cleanContent,
    );
    const echoBattle = step(
      makePendingTrialState(probeBase, 'echo_duel'),
      { type: 'choose_elite_trial', choice: 'accept' },
      cleanContent,
    );

    expect(ironBattle.phase).toBe('battle');
    expect(emberBattle.phase).toBe('battle');
    expect(echoBattle.phase).toBe('battle');
    expect(ironBattle.battle?.enemies.length).toBe(2);
    expect(emberBattle.battle?.enemies.length).toBe(2);
    expect(echoBattle.battle?.enemies.length).toBe(2);

    const [ironFront, ironBack] = ironBattle.battle!.enemies as [
      NonNullable<RunState['battle']>['enemies'][number],
      NonNullable<RunState['battle']>['enemies'][number],
    ];
    const [emberFront, emberBack] = emberBattle.battle!.enemies as [
      NonNullable<RunState['battle']>['enemies'][number],
      NonNullable<RunState['battle']>['enemies'][number],
    ];
    const [echoFront, echoBack] = echoBattle.battle!.enemies as [
      NonNullable<RunState['battle']>['enemies'][number],
      NonNullable<RunState['battle']>['enemies'][number],
    ];

    // 1. Ground truth for iron_gauntlet: ONLY +6 shield; ZERO defense/atk/spd/charge/status bonus!
    expect(ironFront.shield - emberFront.shield).toBe(6);
    expect(ironBack.shield - emberBack.shield).toBe(6);
    expect(ironFront.def).toBe(emberFront.def);
    expect(ironBack.def).toBe(emberBack.def);
    expect(ironFront.def).toBe(echoFront.def);
    expect(ironBack.def).toBe(echoBack.def);
    expect(ironFront.atk).toBe(echoFront.atk);
    expect(ironFront.spd).toBe(emberFront.spd);
    expect(ironFront.charge).toBe(emberFront.charge);
    expect(ironBack.charge).toBe(emberBack.charge);
    expect(ironFront.statuses).toEqual([]);
    expect(ironBack.statuses).toEqual([]);

    // 2. Ground truth for ember_crucible: ONLY +10% atk & +1000bp powerScaleBp; ZERO ember stacks!
    expect((emberFront.powerScaleBp ?? 10000) - (ironFront.powerScaleBp ?? 10000)).toBe(1000);
    expect((emberBack.powerScaleBp ?? 10000) - (ironBack.powerScaleBp ?? 10000)).toBe(1000);
    expect(emberFront.atk).toBe(Math.round((ironFront.atk * 11000) / 10000));
    expect(emberBack.atk).toBe(Math.round((ironBack.atk * 11000) / 10000));
    expect(emberFront.shield).toBe(echoFront.shield);
    expect(emberBack.shield).toBe(echoBack.shield);
    for (const unit of [...emberBattle.battle!.enemies, ...emberBattle.party.members]) {
      expect(unit.statuses.some((s) => s.id === 'ember')).toBe(false);
    }

    // 3. Ground truth for echo_duel: ONLY +2 spd & +2 starting charge!
    expect(echoFront.spd - ironFront.spd).toBe(2);
    expect(echoBack.spd - ironBack.spd).toBe(2);
    expect(echoFront.charge - ironFront.charge).toBe(2);
    expect(echoBack.charge - ironBack.charge).toBe(2);
    expect(echoFront.atk).toBe(ironFront.atk);
    expect(echoBack.atk).toBe(ironBack.atk);
    expect(echoFront.def).toBe(ironFront.def);
    expect(echoBack.def).toBe(ironBack.def);

    // Now verify rendered overlay copy reflects ONLY these real mechanics
    const base = makeBaseRun(42);
    const doc = new MockOverlayDoc();
    const ctrl = mountEliteTrialAndSynergyOverlay(doc.root as unknown as HTMLElement, {
      onChooseEliteTrial: () => {},
    });

    try {
      // iron_gauntlet copy: honest +6 shield, ZERO fabricated defense bonus
      ctrl.update(makePendingTrialState(base, 'iron_gauntlet'), CONTENT_PACK, false);
      const ironMod = doc.root.findByClass('nc-elite-trial-mod')!.textContent;
      expect(ironMod).toContain('+6');
      expect(ironMod).toContain('护盾');
      expect(ironMod).not.toContain('厚防');
      expect(ironMod).not.toContain('防御');

      // ember_crucible copy: honest +10% offense/power, ZERO fabricated ember stacks or "余烬"
      ctrl.update(makePendingTrialState(base, 'ember_crucible'), CONTENT_PACK, false);
      const emberMod = doc.root.findByClass('nc-elite-trial-mod')!.textContent;
      expect(emberMod).toContain('+10%');
      expect(emberMod).toMatch(/攻击与技能威力|攻威/);
      expect(emberMod).not.toContain('余烬');
      expect(emberMod).not.toContain('高频施加');
      expect(emberMod).not.toContain('施加');

      // echo_duel copy: honest +2 speed and +2 starting charge
      ctrl.update(makePendingTrialState(base, 'echo_duel'), CONTENT_PACK, false);
      const echoMod = doc.root.findByClass('nc-elite-trial-mod')!.textContent;
      expect(echoMod).toContain('速度 +2');
      expect(echoMod).toContain('充能 +2');
    } finally {
      ctrl.destroy();
    }
  });

  it('aligns all 8 SYNERGY_TAG_COPY labels to canonical RELIC_SYNERGY_TAG_LABELS (残薪, 幽鸣, etc.)', () => {
    const doc = new MockOverlayDoc();
    const ctrl = mountEliteTrialAndSynergyOverlay(doc.root as unknown as HTMLElement, {
      onChooseEliteTrial: () => {},
    });
    const base = makeBaseRun(42);

    try {
      for (const tag of RELIC_SYNERGY_TAGS) {
        const canonicalLabel = RELIC_SYNERGY_TAG_LABELS[tag];
        const { content, twoRelics, threeRelics } = makeIsolatedRelicContent(tag);

        // Tier 1 (2 relics -> 共鸣)
        ctrl.update(
          { ...base, phase: 'explore', relics: twoRelics },
          content,
          false,
        );
        const tier1Chip = doc.root
          .findAllByClass('nc-relic-synergy-chip')
          .find((el) => el.getAttribute('data-synergy-tag') === tag);
        expect(tier1Chip, `missing Tier 1 synergy chip for tag "${tag}"`).toBeDefined();
        expect(
          tier1Chip!.textContent,
          `Tier 1 chip for "${tag}" should use canonical label "${canonicalLabel}"`,
        ).toMatch(new RegExp(`^${canonicalLabel}共鸣×2 \\(`));
        expect(tier1Chip!.textContent).not.toContain('余烬');
        expect(tier1Chip!.textContent).not.toContain('鸣响');

        // Tier 2 (3 relics -> 极鸣)
        ctrl.update(
          { ...base, phase: 'explore', relics: threeRelics },
          content,
          false,
        );
        const tier2Chip = doc.root
          .findAllByClass('nc-relic-synergy-chip')
          .find((el) => el.getAttribute('data-synergy-tag') === tag);
        expect(tier2Chip, `missing Tier 2 synergy chip for tag "${tag}"`).toBeDefined();
        expect(
          tier2Chip!.textContent,
          `Tier 2 chip for "${tag}" should use canonical label "${canonicalLabel}"`,
        ).toMatch(new RegExp(`^${canonicalLabel}极鸣×3 \\(`));
        expect(tier2Chip!.textContent).not.toContain('余烬');
        expect(tier2Chip!.textContent).not.toContain('鸣响');
      }
    } finally {
      ctrl.destroy();
    }
  });

  it('keeps src/scenes/eliteTrialAndSynergyOverlay.ts free of stale trial titles, fabricated buffs, and non-canonical clan names', () => {
    const src = fs.readFileSync(
      path.resolve(process.cwd(), 'src/scenes/eliteTrialAndSynergyOverlay.ts'),
      'utf8',
    );
    const bannedCopy = [
      '厚防压制',
      '高频施加余烬',
      '余烬',
      '赤窑熔试',
      '回响决斗',
      '鸣响',
    ];
    for (const term of bannedCopy) {
      expect(src.includes(term), `stale/incorrect copy "${term}" found in eliteTrialAndSynergyOverlay.ts`).toBe(
        false,
      );
    }
  });
});
