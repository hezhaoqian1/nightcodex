import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  createRun,
  stateHash,
  step,
  type CreatureInstance,
  type Direction,
  type DungeonFloor,
  type EncounterNode,
  type RunState,
  type SimEvent,
  type StarterCreatureSpec,
  type TileKind,
} from '../src/sim/index';
import { mountHud } from '../src/ui/hud';
import {
  EXPLORE_WHISPER_PRIORITY_HOLD_STEPS,
  createExploreWhisperPriorityHold,
  createLiveViewModelSource,
  projectRunStateToViewModel,
} from '../src/ui/liveAdapter';

const WORKTREE_ROOT = path.resolve(__dirname, '..');
const HUGE_SPARSE_LEN = 10_000_000;
const INDEX_KEY_RE = /^(0|[1-9]\d*)$/;

const SLANG_RE = new RegExp(
  '(?:' +
    [
      '\u666e\u653b',
      '\u6389\u8840',
      '\u96c6\u706b',
      '\u9762\u677f',
      '\u6784\u7b51',
      '\u7834\u9632',
      '\u5927\u62db',
      '\u771f\u4f24',
      '\u5403\u6ee1',
      '\u9057\u7269\u6c60',
      '\u8840\u7ebf',
      '\u6c14\u8840\u538b\u7ebf',
    ].join('|') +
    ')',
);
const ENG_STAT_RE = new RegExp(
  '\\b(?:' +
    ['H' + 'P', 'A' + 'TK', 'D' + 'EF', 'S' + 'PD', 'R' + 'NG', 'D' + 'PS', 'E' + 'OT'].join('|') +
    ')\\b',
);
const FORBIDDEN_STAR = String.fromCharCode(0x2605);
const FORBIDDEN_P_WORD_RE = new RegExp('\\b' + 'po' + 'ke', 'i');

const STARTERS: readonly StarterCreatureSpec[] = [
  { speciesId: 'ember_candle' },
  { speciesId: 'echo_eave' },
  { speciesId: 'corrode_moss' },
];

const DIRS: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] = [
  { dir: 'right', dx: 1, dy: 0 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'up', dx: 0, dy: -1 },
];

function measureCjkEm(text: string): number {
  let em = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (code <= 0x7f || ch === '·') {
      em += 0.55;
    } else {
      em += 1.0;
    }
  }
  return Math.round(em * 100) / 100;
}

function countChar(text: string, ch: string): number {
  return text.split(ch).length - 1;
}

function assertCleanPlayerCopy(text: string | null | undefined, label: string): void {
  expect(typeof text, `${label}: expected string`).toBe('string');
  const s = text ?? '';
  expect(s.length, `${label}: expected non-empty text`).toBeGreaterThan(0);
  expect(findForbiddenTerm(s), `${label}: forbidden term in "${s}"`).toBeNull();
  expect(s, `${label}: slang in "${s}"`).not.toMatch(SLANG_RE);
  expect(s, `${label}: English stat abbrev in "${s}"`).not.toMatch(ENG_STAT_RE);
  expect(s, `${label}: leaked undefined in "${s}"`).not.toContain('undefined');
  expect(s, `${label}: leaked NaN in "${s}"`).not.toContain('NaN');
  expect(s, `${label}: leaked Infinity in "${s}"`).not.toContain('Infinity');
  expect(s, `${label}: leaked [object Object] in "${s}"`).not.toContain('[object Object]');
  expect(s, `${label}: forbidden star in "${s}"`).not.toContain(FORBIDDEN_STAR);
  expect(s, `${label}: forbidden word in "${s}"`).not.toMatch(FORBIDDEN_P_WORD_RE);
  expect(countChar(s, '「'), `${label}: balanced 「」 in "${s}"`).toBe(countChar(s, '」'));
  expect(countChar(s, '（'), `${label}: balanced （） in "${s}"`).toBe(countChar(s, '）'));
}

function enterFirstBattle(seed = 20270301): RunState {
  const base = createRun(seed, {
    starterParty: STARTERS,
    content: CONTENT_PACK,
    maxFloors: 5,
    sanctuaryMode: true,
    vaultMode: true,
    trapMode: true,
    floorThemeMode: true,
    relicSynergyMode: true,
    battleRewardMode: true,
  });
  const enc = base.dungeon.encounters.find((e) => !e.resolved);
  if (!enc) {
    throw new Error('Expected at least one unresolved encounter on Floor 1');
  }
  for (const d of DIRS) {
    const ax: number = enc.pos.x - d.dx;
    const ay: number = enc.pos.y - d.dy;
    const idx = ay * base.dungeon.width + ax;
    if (
      ax >= 0 &&
      ax < base.dungeon.width &&
      ay >= 0 &&
      ay < base.dungeon.height &&
      base.dungeon.tiles[idx] !== 'wall'
    ) {
      const positioned: RunState = {
        ...base,
        dungeon: { ...base.dungeon, playerPos: { x: ax, y: ay } },
      };
      const entered = step(positioned, { type: 'move', dir: d.dir }, CONTENT_PACK);
      if (entered.phase === 'battle' && entered.battle !== null) {
        return entered;
      }
    }
  }
  throw new Error('Could not enter Floor 1 battle');
}

function makeUnit(
  template: CreatureInstance,
  speciesId: string,
  overrides?: Partial<CreatureInstance>,
): CreatureInstance {
  const sp = CONTENT_PACK.species.find((s) => s.id === speciesId);
  if (!sp) {
    throw new Error(`Unknown species: ${speciesId}`);
  }
  return {
    ...template,
    speciesId: sp.id,
    element: sp.element,
    clan: sp.clan,
    hp: sp.baseStats.maxHp,
    maxHp: sp.baseStats.maxHp,
    shield: sp.startingShield ?? 0,
    atk: sp.baseStats.atk,
    def: sp.baseStats.def,
    spd: sp.baseStats.spd,
    skillIds: [...sp.skillIds],
    statuses: [],
    affixes: [],
    ...overrides,
  };
}

function buildOpenCorridorRun(
  seed: number,
  options?: {
    readonly width?: number;
    readonly height?: number;
    readonly playerPos?: { readonly x: number; readonly y: number };
    readonly encounters?: readonly EncounterNode[];
  },
): RunState {
  const base = createRun(seed, {
    starterParty: STARTERS,
    maxFloors: 5,
    content: CONTENT_PACK,
    trapMode: true,
    sanctuaryMode: true,
    vaultMode: true,
    altarMode: true,
    eliteTrialMode: true,
    secretRoomMode: true,
    floorThemeMode: true,
    battleRewardMode: true,
  });
  const width = options?.width ?? 18;
  const height = options?.height ?? 7;
  const tiles: TileKind[] = Array.from({ length: width * height }, (_, idx) => {
    const x = idx % width;
    const y = Math.floor(idx / width);
    return x === 0 || y === 0 || x === width - 1 || y === height - 1 ? 'wall' : 'floor';
  });
  const visible = Array.from({ length: width * height }, () => true);
  const explored = Array.from({ length: width * height }, () => true);
  const playerPos = options?.playerPos ?? { x: 12, y: 3 };
  const dungeon: DungeonFloor = {
    ...base.dungeon,
    width,
    height,
    tiles,
    visible,
    explored,
    playerPos,
    stairsPos: { x: 1, y: 1 },
    stairsUnlocked: true,
    rooms: [
      {
        id: 0,
        kind: 'spawn',
        x: 1,
        y: 1,
        width: width - 2,
        height: height - 2,
        center: { x: Math.floor(width / 2), y: Math.floor(height / 2) },
      },
    ],
    encounters: options?.encounters ? [...options.encounters] : [],
    shrines: [],
    sanctuaries: [],
    vaults: [],
    altars: [],
    eliteTrials: [],
    secretRooms: [],
    traps: [],
  };
  return {
    ...base,
    dungeon,
  };
}

function createSparseArraySpy<T>(
  length: number,
  entries: Readonly<Record<number, T>>,
  cap: number,
  failFastOverflow = 256,
): {
  readonly proxy: readonly T[];
  readonly getReadsAtOrAboveCap: () => number;
} {
  const target: T[] = [];
  for (const [k, v] of Object.entries(entries)) {
    target[Number(k)] = v;
  }
  target.length = length;
  let readsAtOrAboveCap = 0;

  const recordTouch = (prop: string | symbol): void => {
    if (typeof prop === 'string' && INDEX_KEY_RE.test(prop)) {
      const idx = Number(prop);
      if (idx >= cap) {
        readsAtOrAboveCap += 1;
        if (readsAtOrAboveCap > failFastOverflow) {
          throw new Error(`UNBOUNDED_SPARSE_SCAN: idx=${idx} cap=${cap}`);
        }
      }
    }
  };

  const proxy = new Proxy(target, {
    get(t, prop, receiver) {
      recordTouch(prop);
      return Reflect.get(t, prop, receiver);
    },
    has(t, prop) {
      recordTouch(prop);
      return Reflect.has(t, prop);
    },
    getOwnPropertyDescriptor(t, prop) {
      recordTouch(prop);
      return Reflect.getOwnPropertyDescriptor(t, prop);
    },
  });

  return {
    proxy,
    getReadsAtOrAboveCap: () => readsAtOrAboveCap,
  };
}

// Minimal Fake DOM harness to prove HUD battle log drawer renders mirror entries with zero double-prefix
class FakeElement {
  public readonly tagName: string;
  public id = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public type = '';
  public title = '';
  public tabIndex = 0;
  public width = 0;
  public height = 0;
  public parentNode: FakeElement | null = null;
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly style: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  private readonly listeners = new Map<string, Array<(ev: unknown) => void>>();
  private _textContent = '';

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._textContent;
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(val: string) {
    this._textContent = val;
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
  }

  public get isConnected(): boolean {
    return true;
  }

  public appendChild<T extends FakeElement>(child: T): T {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    this._textContent = '';
    for (const n of nodes) this.appendChild(n);
  }

  public remove(): void {
    if (this.parentNode !== null) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name === 'id') this.id = value;
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  public addEventListener(type: string, cb: (ev: unknown) => void): void {
    let list = this.listeners.get(type);
    if (!list) {
      list = [];
      this.listeners.set(type, list);
    }
    list.push(cb);
  }

  public removeEventListener(type: string, cb: (ev: unknown) => void): void {
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.indexOf(cb);
    if (idx >= 0) list.splice(idx, 1);
  }

  public click(): void {
    const list = this.listeners.get('click') ?? [];
    for (const cb of list) {
      cb({ preventDefault() {}, stopPropagation() {}, currentTarget: this, target: this });
    }
  }

  public getContext(): null {
    return null;
  }

  public focus(): void {}

  public getBoundingClientRect() {
    return { left: 0, top: 0, width: 1280, height: 720, right: 1280, bottom: 720 };
  }

  public hasToken(token: string): boolean {
    return this.className.split(/\s+/).filter(Boolean).includes(token);
  }

  public findAllByClass(token: string, out: FakeElement[] = []): FakeElement[] {
    if (this.hasToken(token)) out.push(this);
    for (const c of this.children) c.findAllByClass(token, out);
    return out;
  }

  public querySelectorAll(): FakeElement[] {
    return [];
  }
}

let cleanupFakeDom: (() => void) | null = null;
afterEach(() => {
  cleanupFakeDom?.();
  cleanupFakeDom = null;
});

function installFakeDom(): { readonly host: FakeElement } {
  const prevDoc = (globalThis as { document?: unknown }).document;
  const prevWin = (globalThis as { window?: unknown }).window;
  const html = new FakeElement('html');
  const body = new FakeElement('body');
  const host = new FakeElement('div');
  html.appendChild(body);
  body.appendChild(host);
  const doc = {
    documentElement: html,
    body,
    activeElement: body,
    createElement: (tag: string) => new FakeElement(tag),
    querySelectorAll: () => [],
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const win = {
    document: doc,
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener: () => {},
    removeEventListener: () => {},
    matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', zIndex: '0' }),
  };
  (globalThis as { document?: unknown }).document = doc;
  (globalThis as { window?: unknown }).window = win;
  cleanupFakeDom = () => {
    if (prevDoc === undefined) delete (globalThis as { document?: unknown }).document;
    else (globalThis as { document?: unknown }).document = prevDoc;
    if (prevWin === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = prevWin;
  };
  return { host };
}

// =============================================================================
// 1. [R169-Play-1][P1-UX] Mirror-Species Battle Log & KO Whisper Attribution
// =============================================================================

describe('[R169-Play-1] Mirror-species side attribution in battle log & KO whispers', () => {
  const baseBattle = enterFirstBattle(20270301);
  const allyCandle = makeUnit(baseBattle.party.members[0]!, 'ember_candle', {
    uid: 'ally_candle_0',
    hp: 90,
    maxHp: 90,
    shield: 14,
    spd: 14,
  });
  const allyEcho = makeUnit(baseBattle.party.members[1]!, 'echo_eave', {
    uid: 'ally_echo_1',
    hp: 88,
    maxHp: 88,
  });
  const allyMoss = makeUnit(baseBattle.party.members[2]!, 'corrode_moss', {
    uid: 'ally_moss_2',
    hp: 84,
    maxHp: 84,
  });
  const foeTemplate = baseBattle.battle!.enemies[0]!;
  const foeSaltFront = makeUnit(foeTemplate, 'corrode_salt', {
    uid: 'foe_salt_front',
    row: 'front',
    hp: 120,
    maxHp: 120,
    shield: 6,
    spd: 8,
  });
  const foeCandleBack = makeUnit(foeTemplate, 'ember_candle', {
    uid: 'foe_candle_back',
    row: 'back',
    hp: 120,
    maxHp: 120,
    shield: 8,
    spd: 18,
  });
  const foeLoamBack = makeUnit(foeTemplate, 'corrode_loam', {
    uid: 'foe_loam_back',
    row: 'back',
    hp: 110,
    maxHp: 110,
    shield: 6,
    spd: 16,
  });

  const mirrorBattleState: RunState = {
    ...baseBattle,
    tick: 53,
    party: {
      ...baseBattle.party,
      activeIndex: 0,
      members: [allyCandle, allyEcho, allyMoss],
    },
    battle: {
      ...baseBattle.battle!,
      enemies: [foeSaltFront, foeCandleBack],
      pactTargetUid: foeSaltFront.uid,
    },
  };

  it('1. Real step() mirror-species battle (烛烬兽 vs 烛烬兽) disambiguates combatLogEvents & HUD log drawer without altering recentEvents VFX labels', () => {
    const mirrorSoloBattle: RunState = {
      ...mirrorBattleState,
      battle: {
        ...mirrorBattleState.battle!,
        enemies: [{ ...foeCandleBack, row: 'front', hp: 160, maxHp: 160, shield: 0, spd: 10 }],
        enemyIntents: [
          {
            actorUid: foeCandleBack.uid,
            skillId: 'basic_strike',
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: 12,
          },
        ],
        pactTargetUid: foeCandleBack.uid,
      },
    };
    const next = step(mirrorSoloBattle, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
    expect(next.phase).toBe('battle');
    expect(next.battle).not.toBeNull();

    const hashBefore = stateHash(next);
    const vm = projectRunStateToViewModel(next, { content: CONTENT_PACK });
    expect(stateHash(next)).toBe(hashBefore);

    // combatLogEvents is populated for mirror-species battle and disambiguates sides explicitly
    const logEvents = vm.battle?.combatLogEvents;
    expect(Array.isArray(logEvents)).toBe(true);
    const playerHitLog = logEvents!.find(
      (ev) => ev.sourceId === allyCandle.uid && ev.targetId === foeCandleBack.uid && (ev.kind === 'hit' || ev.kind === 'crit'),
    );
    expect(playerHitLog).toBeDefined();
    assertCleanPlayerCopy(playerHitLog!.label, 'real mirror player->foe combatLogEvent');
    expect(playerHitLog!.label).toContain('我方「烛烬兽」 → 敌兽「烛烬兽」：');

    const foeHitLog = logEvents!.find(
      (ev) => ev.sourceId === foeCandleBack.uid && ev.targetId === allyCandle.uid && (ev.kind === 'hit' || ev.kind === 'crit'),
    );
    expect(foeHitLog).toBeDefined();
    assertCleanPlayerCopy(foeHitLog!.label, 'real mirror foe->player combatLogEvent');
    expect(foeHitLog!.label).toContain('敌兽「烛烬兽」 → 我方「烛烬兽」：');

    // recentEvents keeps raw compact VFX labels untouched!
    const rawPlayerHit = vm.battle!.recentEvents.find((ev) => ev.id === playerHitLog!.id);
    expect(rawPlayerHit).toBeDefined();
    expect(rawPlayerHit!.label).not.toContain('我方「');
    expect(rawPlayerHit!.label).not.toContain('敌兽「');

    // Render through real HUD battle log drawer -> ZERO double-prefixing!
    const { host } = installFakeDom();
    const hud = mountHud(host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });
    try {
      hud.update(vm);
      const logToggleBtn = host.findAllByClass('nc-battle-log-btn')[0];
      expect(logToggleBtn).toBeDefined();
      logToggleBtn!.click();
      const rowTexts = host.findAllByClass('nc-battle-log-text').map((el) => el.textContent);
      expect(rowTexts.some((t) => t.startsWith('我方「烛烬兽」 → 敌兽「烛烬兽」：'))).toBe(true);
      expect(rowTexts.some((t) => t.startsWith('敌兽「烛烬兽」 → 我方「烛烬兽」：'))).toBe(true);
      for (const rowText of rowTexts) {
        expect(rowText).not.toContain('烛烬兽 → 烛烬兽：');
      }
    } finally {
      hud.destroy();
    }
  });

  it('2. Disambiguates mirror-species self-recoil (ember_recoil & self attack_resolved), shield_break, faint, and preserves zero-overhead omission on non-mirror battles', () => {
    const mirrorEvents: readonly SimEvent[] = [
      {
        type: 'attack_resolved',
        actorUid: allyCandle.uid,
        targetUid: foeCandleBack.uid,
        skillId: 'basic_strike',
        damage: 18,
        blockedByShield: 0,
        relation: 'neutral',
        isCrit: false,
      },
      {
        type: 'status_damage',
        targetUid: allyCandle.uid,
        statusId: 'ember_recoil',
        stacks: 1,
        damage: 4,
        blockedByShield: 0,
        remainingHp: 86,
      },
      {
        type: 'attack_resolved',
        actorUid: foeCandleBack.uid,
        targetUid: foeCandleBack.uid,
        skillId: 'ember_pyre',
        damage: 6,
        blockedByShield: 0,
        relation: 'neutral',
        isCrit: false,
      },
      {
        type: 'shield_broken',
        targetUid: foeCandleBack.uid,
      },
      {
        type: 'unit_fainted',
        uid: foeCandleBack.uid,
        side: 'enemy',
      },
    ];
    const vmMirror = projectRunStateToViewModel(
      { ...mirrorBattleState, lastEvents: mirrorEvents },
      { content: CONTENT_PACK },
    );
    const labels = (vmMirror.battle?.combatLogEvents ?? []).map((e) => e.label);
    expect(labels).toContain('我方「烛烬兽」 → 敌兽「烛烬兽」：造成 18 伤');
    expect(labels).toContain('我方「烛烬兽」自身：燃血 -4');
    expect(labels).toContain('敌兽「烛烬兽」自身：造成 6 伤');
    expect(labels).toContain('敌兽「烛烬兽」：破盾');
    expect(labels).toContain('敌兽「烛烬兽」：已被击倒');
    for (const label of labels) {
      assertCleanPlayerCopy(label, 'mirror combatLogEvent label');
    }

    // Self-hit attack_resolved whisper uses 自身 instead of 「X」→ 「X」
    const selfHitWhisperVm = projectRunStateToViewModel(
      {
        ...mirrorBattleState,
        tick: 54,
        lastEvents: [
          {
            type: 'attack_resolved',
            actorUid: allyCandle.uid,
            targetUid: allyCandle.uid,
            skillId: 'ember_pyre',
            damage: 4,
            blockedByShield: 0,
            relation: 'neutral',
            isCrit: false,
          },
        ],
      },
      { content: CONTENT_PACK },
    );
    assertCleanPlayerCopy(selfHitWhisperVm.latestEventLine, 'self-hit attack whisper');
    expect(selfHitWhisperVm.latestEventLine).toBe('#54 我方「烛烬兽」自身：薪尽爆燃 造成 4 伤');
    expect(selfHitWhisperVm.latestEventLine).not.toContain('→');

    // Non-mirror battle: combatLogEvents remains undefined (0 overhead & 100% existing contract preserved!)
    const nonMirrorState: RunState = {
      ...mirrorBattleState,
      battle: {
        ...mirrorBattleState.battle!,
        enemies: [foeSaltFront, foeLoamBack],
      },
      lastEvents: [
        {
          type: 'attack_resolved',
          actorUid: allyCandle.uid,
          targetUid: foeSaltFront.uid,
          skillId: 'basic_strike',
          damage: 18,
          blockedByShield: 0,
          relation: 'neutral',
          isCrit: false,
        },
        {
          type: 'status_damage',
          targetUid: allyCandle.uid,
          statusId: 'ember_recoil',
          stacks: 1,
          damage: 4,
          blockedByShield: 0,
          remainingHp: 86,
        },
      ],
    };
    const vmNonMirror = projectRunStateToViewModel(nonMirrorState, { content: CONTENT_PACK });
    expect(vmNonMirror.battle?.combatLogEvents).toBeUndefined();
    expect(vmNonMirror.battle?.recentEvents[0]?.label).toBe('命中 18');
  });

  it('3. Mirror-species KO whisper disambiguates enemy kill (2-foe back-row, 1-foe lead, gameover wipe, hijack) and self-recoil KO, while preserving non-mirror KO copy', () => {
    // 3a. Exact SYNC.md [08:18] repro: #53 我方「烛烬兽」 遭 敌兽「烛烬兽」「薪尽爆燃」4 伤 · 力竭退场
    const mirrorBackRowKoState: RunState = {
      ...mirrorBattleState,
      tick: 53,
      party: {
        ...mirrorBattleState.party,
        activeIndex: 1,
        members: [{ ...allyCandle, hp: 0, shield: 0 }, allyEcho, allyMoss],
      },
      lastEvents: [
        {
          type: 'attack_resolved',
          actorUid: foeCandleBack.uid,
          targetUid: allyCandle.uid,
          skillId: 'ember_pyre',
          damage: 4,
          blockedByShield: 0,
          relation: 'neutral',
          isCrit: false,
        },
        { type: 'unit_fainted', uid: allyCandle.uid, side: 'player' },
      ],
    };
    const backRowKoLine =
      projectRunStateToViewModel(mirrorBackRowKoState, { content: CONTENT_PACK }).latestEventLine ?? '';
    assertCleanPlayerCopy(backRowKoLine, 'mirror back-row KO whisper');
    expect(backRowKoLine).toBe('#53 我方「烛烬兽」 遭 敌兽「烛烬兽」「薪尽爆燃」4 伤 · 力竭退场');
    expect(measureCjkEm(backRowKoLine)).toBeLessThanOrEqual(55);

    // 3b. 1v1 solo mirror battle KO (enemyIndex === 0) STILL disambiguates 我方「烛烬兽」 vs 敌兽「烛烬兽」
    const soloMirrorKoVm = projectRunStateToViewModel(
      {
        ...mirrorBackRowKoState,
        battle: { ...mirrorBackRowKoState.battle!, enemies: [foeCandleBack] },
      },
      { content: CONTENT_PACK },
    );
    assertCleanPlayerCopy(soloMirrorKoVm.latestEventLine, 'solo 1v1 mirror KO whisper');
    expect(soloMirrorKoVm.latestEventLine).toBe(
      '#53 我方「烛烬兽」 遭 敌兽「烛烬兽」「薪尽爆燃」4 伤 · 力竭退场',
    );

    // 3c. Mirror gameover wipe (via createLiveViewModelSource caching lastBattleEnemies)
    let liveMirrorState: RunState = {
      ...mirrorBattleState,
      tick: 52,
      party: {
        ...mirrorBattleState.party,
        activeIndex: 0,
        members: [
          { ...allyCandle, hp: 3, shield: 0, spd: 4, def: 2 },
          { ...allyEcho, hp: 0, shield: 0 },
          { ...allyMoss, hp: 0, shield: 0 },
        ],
      },
      battle: {
        ...mirrorBattleState.battle!,
        enemies: [
          { ...foeSaltFront, spd: 2, atk: 4 },
          { ...foeCandleBack, spd: 30, atk: 40, skillIds: ['ember_pyre'] },
        ],
        enemyIntents: [
          {
            actorUid: foeCandleBack.uid,
            skillId: 'ember_pyre',
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: 24,
          },
        ],
      },
    };
    const source = createLiveViewModelSource(() => liveMirrorState, { content: CONTENT_PACK });
    expect(source.getSnapshot().phase).toBe('battle');

    liveMirrorState = {
      ...liveMirrorState,
      tick: 53,
      phase: 'gameover',
      battle: null,
      party: {
        ...liveMirrorState.party,
        members: liveMirrorState.party.members.map((m) => ({ ...m, hp: 0, shield: 0 })),
      },
      lastEvents: [
        {
          type: 'attack_resolved',
          actorUid: foeCandleBack.uid,
          targetUid: allyCandle.uid,
          skillId: 'ember_pyre',
          damage: 4,
          blockedByShield: 0,
          relation: 'neutral',
          isCrit: false,
        },
        { type: 'unit_fainted', uid: allyCandle.uid, side: 'player' },
        { type: 'phase_changed', from: 'battle', to: 'gameover' },
      ],
    };
    const gameoverMirrorLine = source.getSnapshot().latestEventLine ?? '';
    assertCleanPlayerCopy(gameoverMirrorLine, 'mirror gameover wipe whisper');
    expect(gameoverMirrorLine).toBe('#53 我方「烛烬兽」 遭 敌兽「烛烬兽」「薪尽爆燃」4 伤 · 全队力竭');

    // 3d. Self-recoil KO in a mirror battle (status_damage ember_recoil & self attack_resolved)
    const mirrorEmberRecoilKoVm = projectRunStateToViewModel(
      {
        ...mirrorBackRowKoState,
        tick: 55,
        lastEvents: [
          {
            type: 'status_damage',
            targetUid: allyCandle.uid,
            statusId: 'ember_recoil',
            stacks: 2,
            damage: 4,
            blockedByShield: 0,
            remainingHp: 0,
          },
          { type: 'unit_fainted', uid: allyCandle.uid, side: 'player' },
        ],
      },
      { content: CONTENT_PACK },
    );
    assertCleanPlayerCopy(mirrorEmberRecoilKoVm.latestEventLine, 'mirror ember_recoil KO whisper');
    expect(mirrorEmberRecoilKoVm.latestEventLine).toBe(
      '#55 我方「烛烬兽」 因自身残薪燃血 4 伤 · 力竭退场',
    );

    const mirrorSelfAttackKoVm = projectRunStateToViewModel(
      {
        ...mirrorBackRowKoState,
        tick: 56,
        lastEvents: [
          {
            type: 'attack_resolved',
            actorUid: allyCandle.uid,
            targetUid: allyCandle.uid,
            skillId: 'ember_pyre',
            damage: 4,
            blockedByShield: 0,
            relation: 'neutral',
            isCrit: false,
          },
          { type: 'unit_fainted', uid: allyCandle.uid, side: 'player' },
        ],
      },
      { content: CONTENT_PACK },
    );
    assertCleanPlayerCopy(mirrorSelfAttackKoVm.latestEventLine, 'mirror self-hit KO whisper');
    expect(mirrorSelfAttackKoVm.latestEventLine).toBe(
      '#56 我方「烛烬兽」 因自身「薪尽爆燃」反噬 4 伤 · 力竭退场',
    );

    // 3e. Non-mirror KO preserves 100% exact existing phrasing (r147-play-1 contract)
    const nonMirrorKoVm = projectRunStateToViewModel(
      {
        ...mirrorBackRowKoState,
        tick: 57,
        battle: { ...mirrorBackRowKoState.battle!, enemies: [foeSaltFront, foeLoamBack] },
        lastEvents: [
          {
            type: 'attack_resolved',
            actorUid: foeLoamBack.uid,
            targetUid: allyCandle.uid,
            skillId: 'corrode_slake',
            damage: 18,
            blockedByShield: 0,
            relation: 'neutral',
            isCrit: false,
          },
          { type: 'unit_fainted', uid: allyCandle.uid, side: 'player' },
        ],
      },
      { content: CONTENT_PACK },
    );
    expect(nonMirrorKoVm.latestEventLine).toBe('#57 烛烬兽 遭 冢蚀兽「腐灰蚀骨」18 伤 · 力竭退场');
  });
});

// =============================================================================
// 2. [R169-Play-3][P2-UX] Consecutive Identical Melee Chase Whisper Spam Dedup
// =============================================================================

describe('[R169-Play-3] Explore chase whisper spam dedup & cooldown', () => {
  it('1. Real step() 1F corridor kiting deduplicates consecutive identical 距 1 格 chase whispers while preserving stateless projectRunStateToViewModel', () => {
    const chaserEnc: EncounterNode = {
      id: 'enc_elite_kiter',
      speciesId: 'corrode_bronze',
      tier: 'elite',
      pos: { x: 13, y: 3 },
      aiState: 'chasing',
      aggroRadius: 6,
      resolved: false,
    };
    let current = buildOpenCorridorRun(20270301, {
      width: 18,
      height: 7,
      playerPos: { x: 12, y: 3 },
      encounters: [chaserEnc],
    });
    // Ensure species is unseen so whisper produces exact SYNC.md line: 未知精锐 自东侧逼近 · 距 1 格
    current = {
      ...current,
      codex: {
        ...current.codex,
        entries: {
          ...current.codex.entries,
          corrode_bronze: {
            speciesId: 'corrode_bronze',
            seenCount: 0,
            pactedCount: 0,
            discoveredAffixes: [],
          },
        },
      },
    };

    let muted = false;
    const source = createLiveViewModelSource(() => current, {
      content: CONTENT_PACK,
      getAudioMuted: () => muted,
    });
    source.getSnapshot();

    const statelessLines: string[] = [];
    const liveLines: string[] = [];

    for (let i = 0; i < 8; i += 1) {
      current = step(current, { type: 'move', dir: 'left' }, CONTENT_PACK);
      const stateless = projectRunStateToViewModel(current, { content: CONTENT_PACK }).latestEventLine ?? '';
      const live = source.getSnapshot().latestEventLine ?? '';
      assertCleanPlayerCopy(stateless, `stateless kite step ${i + 1}`);
      assertCleanPlayerCopy(live, `live kite step ${i + 1}`);
      expect(stateless).toContain('未知精锐 自东侧逼近 · 距 1 格');
      statelessLines.push(stateless);
      liveLines.push(live);

      // Idempotent same-tick re-read (mute toggle) must NEVER consume cooldown budget
      if (i === 0) {
        muted = true;
        expect(source.getSnapshot().latestEventLine).toBe(live);
        muted = false;
        expect(source.getSnapshot().latestEventLine).toBe(live);
      }
    }

    // Stateless contract: all 8 steps have distinct #<tick> lines (0 regression for r111/r150/r163-play-1)
    expect(new Set(statelessLines).size).toBe(8);

    // Stateful live source: 3-step cooldown collapses 8 identical chase ticks into only 2 distinct emissions!
    expect(new Set(liveLines).size).toBe(2);
    expect(liveLines[0]).toBe(statelessLines[0]);
    expect(liveLines[1]).toBe(liveLines[0]);
    expect(liveLines[2]).toBe(liveLines[0]);
    expect(liveLines[3]).toBe(liveLines[0]);
    expect(liveLines[4]).toBe(statelessLines[4]);
    expect(liveLines[5]).toBe(liveLines[4]);
    expect(liveLines[6]).toBe(liveLines[4]);
    expect(liveLines[7]).toBe(liveLines[4]);
  });

  it('2. Immediately re-emits when bearing, distance, chaser count, tier, or higher-priority event changes, and resets cleanly on routine move / battle / restart', () => {
    const base = buildOpenCorridorRun(20270302, { width: 14, height: 7, playerPos: { x: 6, y: 3 } });
    const makeChaseTick = (tick: number, encId = 'enc_1'): RunState => ({
      ...base,
      tick,
      stats: { ...base.stats, stepsTaken: tick },
      lastEvents: [
        { type: 'moved', dir: 'left', from: { x: 7, y: 3 }, to: { x: 6, y: 3 }, floor: 1 },
        {
          type: 'encounter_moved',
          encounterId: encId,
          from: { x: 8, y: 3 },
          to: { x: 7, y: 3 },
          aiState: 'chasing',
        },
      ],
    });

    const tracker = createExploreWhisperPriorityHold();
    expect(EXPLORE_WHISPER_PRIORITY_HOLD_STEPS).toBe(2);

    // Step 0: first emission
    expect(tracker.resolve(makeChaseTick(34), '#34 未知精锐 自东侧逼近 · 距 1 格')).toBe(
      '#34 未知精锐 自东侧逼近 · 距 1 格',
    );
    // Step +1: identical body -> suppressed (holds #34)
    expect(tracker.resolve(makeChaseTick(35), '#35 未知精锐 自东侧逼近 · 距 1 格')).toBe(
      '#34 未知精锐 自东侧逼近 · 距 1 格',
    );
    // Step +2: bearing changes -> IMMEDIATELY emits #36!
    expect(tracker.resolve(makeChaseTick(36), '#36 未知精锐 自南侧逼近 · 距 1 格')).toBe(
      '#36 未知精锐 自南侧逼近 · 距 1 格',
    );
    // Step +3: distance changes -> IMMEDIATELY emits #37!
    expect(tracker.resolve(makeChaseTick(37), '#37 未知精锐 自南侧逼近 · 距 2 格')).toBe(
      '#37 未知精锐 自南侧逼近 · 距 2 格',
    );
    // Step +4: chaser count changes -> IMMEDIATELY emits #38!
    expect(tracker.resolve(makeChaseTick(38), '#38 未知精锐 等 2 股追兵 · 距 1 格')).toBe(
      '#38 未知精锐 等 2 股追兵 · 距 1 格',
    );
    // Step +5: tier/species changes -> IMMEDIATELY emits #39!
    expect(tracker.resolve(makeChaseTick(39), '#39 镇守·瘴蚀兽 自东侧逼近 · 距 1 格')).toBe(
      '#39 镇守·瘴蚀兽 自东侧逼近 · 距 1 格',
    );
    // Step +6: identical boss chase -> suppressed (holds #39)
    expect(tracker.resolve(makeChaseTick(40), '#40 镇守·瘴蚀兽 自东侧逼近 · 距 1 格')).toBe(
      '#39 镇守·瘴蚀兽 自东侧逼近 · 距 1 格',
    );

    // Step +7: intervening routine non-chase move clears dedup so next chase emits fresh tick (never goes backwards!)
    const quietMove: RunState = {
      ...base,
      tick: 41,
      stats: { ...base.stats, stepsTaken: 41 },
      lastEvents: [{ type: 'moved', dir: 'left', from: { x: 6, y: 3 }, to: { x: 5, y: 3 }, floor: 1 }],
    };
    expect(tracker.resolve(quietMove, '#41 向西行至 (5, 3)')).toBe('#41 向西行至 (5, 3)');
    expect(tracker.resolve(makeChaseTick(42), '#42 镇守·瘴蚀兽 自东侧逼近 · 距 1 格')).toBe(
      '#42 镇守·瘴蚀兽 自东侧逼近 · 距 1 格',
    );

    // Intervening high-priority trap clears chase dedup and holds trap whisper
    const trapTick: RunState = {
      ...base,
      tick: 43,
      stats: { ...base.stats, stepsTaken: 43 },
      lastEvents: [
        {
          type: 'trap_triggered',
          trapId: 'trap_1',
          kind: 'spike_plate',
          pos: { x: 5, y: 3 },
          actorUid: base.party.members[0]!.uid,
          damage: 5,
          chargeGained: 0,
          hostilityDelta: 0,
        },
      ],
    };
    expect(tracker.resolve(trapTick, '#43 踏中断刃石板 · 烛烬兽损血 -5')).toBe(
      '#43 踏中断刃石板 · 烛烬兽损血 -5',
    );

    // reset() clears dedup state cleanly
    tracker.reset();
    expect(tracker.resolve(makeChaseTick(44), '#44 未知精锐 自东侧逼近 · 距 1 格')).toBe(
      '#44 未知精锐 自东侧逼近 · 距 1 格',
    );
    expect(tracker.resolve(makeChaseTick(45), '#45 未知精锐 自东侧逼近 · 距 1 格')).toBe(
      '#44 未知精锐 自东侧逼近 · 距 1 格',
    );

    // Battle entry resets dedup state so returning to explore emits fresh tick
    expect(
      tracker.resolve({ ...base, phase: 'battle', tick: 46 } as RunState, '#46 迎面遭遇 瓦印兽'),
    ).toBe('#46 迎面遭遇 瓦印兽');
    expect(tracker.resolve(makeChaseTick(47), '#47 未知精锐 自东侧逼近 · 距 1 格')).toBe(
      '#47 未知精锐 自东侧逼近 · 距 1 格',
    );
  });
});

// =============================================================================
// 3. Adversarial Hardening & Static Redlines
// =============================================================================

describe('[R169-Play-1 & Play-3] Adversarial Proxies, sparse arrays & static redlines', () => {
  it('1. Survives revoked Proxies, throwing getters, and 1e7 sparse arrays in mirror attribution & chase dedup', () => {
    const baseBattle = enterFirstBattle(20270303);
    const allyCandle = makeUnit(baseBattle.party.members[0]!, 'ember_candle', { uid: 'ally_c' });
    const foeCandle = makeUnit(baseBattle.battle!.enemies[0]!, 'ember_candle', { uid: 'foe_c' });

    const sparseEnemies = createSparseArraySpy<CreatureInstance>(
      HUGE_SPARSE_LEN,
      { 0: foeCandle },
      64,
    );
    const revokedEnemy = Proxy.revocable<CreatureInstance>({ ...foeCandle }, {});
    revokedEnemy.revoke();

    const sparseBattleState: RunState = {
      ...baseBattle,
      tick: 70,
      party: { ...baseBattle.party, members: [{ ...allyCandle, hp: 0, shield: 0 }] },
      battle: { ...baseBattle.battle!, enemies: sparseEnemies.proxy as unknown as CreatureInstance[] },
      lastEvents: [
        {
          type: 'attack_resolved',
          actorUid: foeCandle.uid,
          targetUid: allyCandle.uid,
          skillId: 'ember_pyre',
          damage: 4,
          blockedByShield: 0,
          relation: 'neutral',
          isCrit: false,
        },
        { type: 'unit_fainted', uid: allyCandle.uid, side: 'player' },
      ],
    };
    const t0 = performance.now();
    const vmSparse = projectRunStateToViewModel(sparseBattleState, { content: CONTENT_PACK });
    expect(performance.now() - t0).toBeLessThan(30);
    expect(sparseEnemies.getReadsAtOrAboveCap()).toBe(0);
    expect(vmSparse.latestEventLine).toBe('#70 我方「烛烬兽」 遭 敌兽「烛烬兽」「薪尽爆燃」4 伤 · 力竭退场');

    // Revoked enemy inside lastBattleEnemies never throws
    const vmRevoked = projectRunStateToViewModel(
      {
        ...sparseBattleState,
        phase: 'gameover',
        battle: null,
      },
      {
        content: CONTENT_PACK,
        lastBattleEnemies: [revokedEnemy.proxy, foeCandle],
      },
    );
    expect(vmRevoked.latestEventLine).toBe(
      '#70 我方「烛烬兽」 遭 敌兽「烛烬兽」「薪尽爆燃」4 伤 · 全队力竭',
    );

    // Hostile non-string rawWhisper & revoked state in createExploreWhisperPriorityHold
    const tracker = createExploreWhisperPriorityHold();
    const revokedState = Proxy.revocable<RunState>(baseBattle, {});
    revokedState.revoke();
    expect(() => tracker.resolve(revokedState.proxy, '#10 未知精锐 自东侧逼近 · 距 1 格')).not.toThrow();
    expect(tracker.resolve(buildOpenCorridorRun(20270304), '   ')).toBe('   ');
  });

  it('2. Static redline hygiene on src/ui/liveAdapter.ts & this test', () => {
    const testSrc = fs.readFileSync(
      path.resolve(WORKTREE_ROOT, 'tests/r169-play-1-3-mirror-attribution-and-chase-dedup.test.ts'),
      'utf8',
    );
    const liveAdapterSrc = fs.readFileSync(
      path.resolve(WORKTREE_ROOT, 'src/ui/liveAdapter.ts'),
      'utf8',
    );
    const forbiddenSuppressRe = new RegExp(
      '@' + 'ts-ignore|@' + 'ts-expect-error|eslint' + '-disable',
    );
    const forbiddenAnyRe = new RegExp(':\\s*a' + 'ny\\b|\\bas\\s+a' + 'ny\\b|<a' + 'ny>');
    const forbiddenPureHexRe = new RegExp('#' + 'FFFFFF|#' + '000000', 'i');
    const forbiddenDomRe = new RegExp('inner' + 'HTML|\\.class' + 'List|\\.bl' + 'ur\\(\\)');
    const forbiddenMathRand = 'Math.' + 'random';
    const nonBarrelSimImportRe = /from\s+['"]\.\.\/sim\/(?!index['"])/;

    for (const [label, src] of [
      ['test', testSrc],
      ['liveAdapter', liveAdapterSrc],
    ] as const) {
      expect(src, `${label}: ts/eslint suppress`).not.toMatch(forbiddenSuppressRe);
      expect(src, `${label}: explicit a-n-y`).not.toMatch(forbiddenAnyRe);
      expect(src, `${label}: banned franchise token`).not.toMatch(FORBIDDEN_P_WORD_RE);
      expect(src, `${label}: pure white/black hex`).not.toMatch(forbiddenPureHexRe);
      expect(src, `${label}: forbidden star`).not.toContain(FORBIDDEN_STAR);
      expect(src, `${label}: forbidden drop blood`).not.toContain('\u6389\u8840');
      expect(src, `${label}: Math rand`).not.toContain(forbiddenMathRand);
      expect(src, `${label}: unsafe DOM API`).not.toMatch(forbiddenDomRe);
    }
    expect(liveAdapterSrc, 'liveAdapter: uppercase stat abbrevs').not.toMatch(ENG_STAT_RE);
    expect(liveAdapterSrc, 'liveAdapter: sim barrel import only').not.toMatch(nonBarrelSimImportRe);
  });
});
