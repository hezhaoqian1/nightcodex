import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = {
        exists: () => false,
        remove: () => {},
        createCanvas: () => null,
      };
      public readonly add = { image: () => null };
      public readonly input = {
        on: () => {},
        off: () => {},
        keyboard: { on: () => {}, off: () => {} },
      };
      public readonly events = {
        off: () => {},
        once: () => {},
      };
      public readonly game = { canvas: null };
      constructor(_cfg?: unknown) {}
    },
    Scenes: {
      Events: {
        SHUTDOWN: 'shutdown',
        DESTROY: 'destroy',
      },
    },
  },
}));

import { DEFAULT_AUDIO_PREFERENCES } from '../src/audio/preferences';
import { NightcodexAudio } from '../src/audio/synth';
import { CONTENT_PACK } from '../src/data/content-pack';
import type { BattleEntranceDirector } from '../src/render/battleEntrance';
import type { BossStageDirector } from '../src/render/bossStage';
import { buildSkillVfxCatalog } from '../src/render/fxSkillCatalog';
import type { BattleVfxDirector } from '../src/render/vfx';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { createRun, type RunState, type SimEvent } from '../src/sim/index';
import type {
  AudioMixerView,
  BattleEventView,
  BattleView,
  BossStageHudView,
  UiViewModel,
  UiViewModelSource,
  UnitView,
} from '../src/ui/viewModel';

// =============================================================================
// Lightweight Headless Scene Harness (strict TS, zero `any`)
// =============================================================================

class FakeDomElement {
  public readonly tagName: string;
  public className = '';
  public id = '';
  public hidden = false;
  public disabled = false;
  public title = '';
  public type = '';
  public min = '';
  public max = '';
  public step = '';
  public value = '';
  public htmlFor = '';
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public textContent = '';
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly style: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeDomElement[] = [];
  public parentNode: FakeDomElement | null = null;
  public readonly classList = {
    add: (...tokens: string[]) => {
      for (const t of tokens) this.classList.toggle(t, true);
    },
    remove: (...tokens: string[]) => {
      for (const t of tokens) this.classList.toggle(t, false);
    },
    toggle: (token: string, force?: boolean) => {
      const list = this.className.split(/\s+/).filter(Boolean);
      const has = list.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) list.push(token);
      if (!want && has) list.splice(list.indexOf(token), 1);
      this.className = list.join(' ');
      return want;
    },
    contains: (token: string) => this.className.split(/\s+/).filter(Boolean).includes(token),
  };

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }

  public appendChild(child: FakeDomElement): FakeDomElement {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public remove(): void {
    if (this.parentNode !== null) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
  }

  public replaceChildren(...nodes: FakeDomElement[]): void {
    for (const c of this.children) {
      c.parentNode = null;
    }
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }

  public setAttribute(k: string, v: string): void {
    this.attributes.set(k, v);
    if (k === 'id') this.id = v;
  }

  public getAttribute(k: string): string | null {
    return this.attributes.get(k) ?? null;
  }

  public removeAttribute(k: string): void {
    this.attributes.delete(k);
  }

  public addEventListener(): void {}
  public removeEventListener(): void {}

  public contains(target: unknown): boolean {
    if (target === this) return true;
    return this.children.some((c) => c.contains(target));
  }

  public focus(): void {}
  public blur(): void {}
  public querySelector(): FakeDomElement | null {
    return null;
  }
  public querySelectorAll(): FakeDomElement[] {
    return [];
  }
  public getContext(): null {
    return null;
  }
  public getBoundingClientRect(): {
    x: number;
    y: number;
    top: number;
    left: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
  } {
    return { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 };
  }
}

interface SceneInternals {
  create(): void;
  dispose(): void;
  audio: NightcodexAudio;
  vfx: BattleVfxDirector;
  bossStageDirector: BossStageDirector;
  battleEntrance: BattleEntranceDirector;
  currentVm: UiViewModel;
  vmSource: UiViewModelSource;
  runState: RunState | null;
  reducedMotion: boolean;
  reducedStimulus: boolean;
  storedMotionChoice: 'full' | 'reduced';
  battleOutroView: BattleView | null;
  pendingBossCeremonies: Array<{ remainingSec: number; audioRemainingSec?: number }>;
  pendingDelayedBossAudio: Array<{ remainingSec: number; rescheduleAudio: (nextDelaySec: number) => void }>;
  readonly scratchAudioMixer: {
    masterVolume: number;
    sfxVolume: number;
    ambienceVolume: number;
  };
  syncMotionStimulusMode(): void;
  toggleMotionMode(): void;
  flushDeferredAoeWaveSfx(): void;
  flushPendingBattleStartFeedback(): void;
  teardownResources(disposeAudio: boolean): void;
  clearPendingBossCeremonies(options?: {
    readonly preserveVictoryCeremonies?: boolean;
    readonly flushVictoryCeremonies?: boolean;
  }): void;
  triggerFeedbackForStep(
    state: RunState,
    vm: UiViewModel,
    prevBattleView: BattleView | null,
    isDeferredBattleStartFlush?: boolean,
  ): void;
}

const savedGlobals = new Map<string, PropertyDescriptor | undefined>();
const installedKeys = ['document', 'window', 'localStorage', 'HTMLElement', 'Element'] as const;

function installHeadlessGlobals(): FakeDomElement {
  if (savedGlobals.size === 0) {
    for (const key of installedKeys) {
      savedGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    }
  }
  const host = new FakeDomElement('div');
  const doc = {
    body: host,
    activeElement: null,
    hidden: false,
    visibilityState: 'visible',
    createElement: (tag: string) => new FakeDomElement(tag),
    getElementById: () => null,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const storageMap = new Map<string, string>();
  const storage = {
    getItem: (k: string) => storageMap.get(k) ?? null,
    setItem: (k: string, v: string) => {
      storageMap.set(k, v);
    },
    removeItem: (k: string) => {
      storageMap.delete(k);
    },
  };
  const win = {
    location: { search: '' },
    localStorage: storage,
    matchMedia: () => ({
      matches: false,
      media: '',
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'localStorage', {
    value: storage,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'HTMLElement', {
    value: FakeDomElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'Element', {
    value: FakeDomElement,
    configurable: true,
    writable: true,
  });
  return host;
}

afterEach(() => {
  for (const [key, desc] of savedGlobals.entries()) {
    if (desc === undefined) {
      delete (globalThis as Record<string, unknown>)[key];
    } else {
      Object.defineProperty(globalThis, key, desc);
    }
  }
  savedGlobals.clear();
  vi.restoreAllMocks();
});

function createBootedScene(): SceneInternals {
  const host = installHeadlessGlobals();
  const scene = new ExploreScene({
    uiContainer: host as unknown as HTMLElement,
  }) as unknown as SceneInternals;
  scene.create();
  return scene;
}

function makeUnit(overrides: Partial<UnitView> = {}): UnitView {
  return {
    instanceId: 'a0',
    speciesId: 'echo_eave',
    name: '檐鸣兽',
    clan: 'echo',
    element: 'metal',
    side: 'ally',
    row: 'front',
    hp: 90,
    maxHp: 100,
    shield: 0,
    weakness: 0,
    hostility: 0,
    charge: 0,
    maxCharge: null,
    spd: 12,
    affixes: [],
    statuses: [],
    isActive: true,
    isBoss: false,
    ...overrides,
  };
}

function makeBossStage(overrides: Partial<BossStageHudView> = {}): BossStageHudView {
  return {
    archetypeId: 'f3_abyss',
    bossName: '蚀渊兽',
    bossTitle: '沉渊古主',
    clan: 'corrode',
    element: 'water',
    hp: 240,
    maxHp: 300,
    shield: 0,
    phase: 1,
    maxPhases: 2,
    phaseTitle: '水瘴涌渊',
    phaseThresholdsBp: [5500],
    weakness: 0,
    enrageStacks: 0,
    effectiveHostility: 25,
    statuses: [],
    charge: null,
    intentSummary: null,
    ...overrides,
  };
}

function makeBattleView(overrides: Partial<BattleView> = {}): BattleView {
  return {
    turn: 2,
    isBoss: false,
    allies: [
      makeUnit({
        instanceId: 'a0',
        speciesId: 'echo_eave',
        name: '檐鸣兽',
        clan: 'echo',
        element: 'metal',
        side: 'ally',
        row: 'front',
        isActive: true,
      }),
      makeUnit({
        instanceId: 'a1',
        speciesId: 'ember_candle',
        name: '烛烬兽',
        clan: 'ember',
        element: 'fire',
        side: 'ally',
        row: 'back',
        isActive: false,
      }),
    ],
    foes: [
      makeUnit({
        instanceId: 'f0',
        speciesId: 'corrode_moss',
        name: '苔蚀兽',
        clan: 'corrode',
        element: 'wood',
        side: 'foe',
        row: 'front',
        isActive: true,
      }),
    ],
    activeSkills: [],
    binding: null,
    recentEvents: [],
    ...overrides,
  };
}

function makeBossBattleView(overrides: Partial<BattleView> = {}): BattleView {
  return makeBattleView({
    isBoss: true,
    foes: [
      makeUnit({
        instanceId: 'boss_0',
        speciesId: 'corrode_abyss',
        name: '蚀渊兽',
        clan: 'corrode',
        element: 'water',
        side: 'foe',
        row: 'front',
        hp: 220,
        maxHp: 300,
        isActive: true,
        isBoss: true,
      }),
    ],
    bossStage: makeBossStage(),
    ...overrides,
  });
}

function makeRunBase(seed: number): RunState {
  return createRun(seed, {
    starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'ember_candle' }],
    content: CONTENT_PACK,
  });
}

// =============================================================================
// 0. R3 Finding #4 — Zero-Alloc scratchAudioMixer in createLiveViewModelSource
// =============================================================================

describe('Wave 2A [0] — R3 Finding #4: zero-alloc scratchAudioMixer reuse', () => {
  it('mutates and returns the exact same scratchAudioMixer object reference across steady snapshots while propagating volume updates', () => {
    const scene = createBootedScene();
    try {
      const scratchRef = scene.scratchAudioMixer;
      expect(scratchRef).toEqual({
        masterVolume: DEFAULT_AUDIO_PREFERENCES.masterVolume,
        sfxVolume: DEFAULT_AUDIO_PREFERENCES.sfxVolume,
        ambienceVolume: DEFAULT_AUDIO_PREFERENCES.ambienceVolume,
      });

      const snap1 = scene.vmSource.getSnapshot();
      const snap2 = scene.vmSource.getSnapshot();
      expect(snap2).toBe(snap1);
      expect(scene.scratchAudioMixer).toBe(scratchRef);
      expect(snap1.audioMixer).toEqual({
        masterVolume: DEFAULT_AUDIO_PREFERENCES.masterVolume,
        sfxVolume: DEFAULT_AUDIO_PREFERENCES.sfxVolume,
        ambienceVolume: DEFAULT_AUDIO_PREFERENCES.ambienceVolume,
      });

      scene.audio.setMasterVolume(0.65);
      scene.audio.setSfxVolume(0.4);
      scene.audio.setAmbienceVolume(0.8);

      const snap3 = scene.vmSource.getSnapshot();
      const snap4 = scene.vmSource.getSnapshot();
      expect(snap3).not.toBe(snap1);
      expect(snap4).toBe(snap3);
      expect(scene.scratchAudioMixer).toBe(scratchRef);
      expect(scratchRef.masterVolume).toBeCloseTo(0.65, 6);
      expect(scratchRef.sfxVolume).toBeCloseTo(0.4, 6);
      expect(scratchRef.ambienceVolume).toBeCloseTo(0.8, 6);
      expect(snap3.audioMixer).toEqual<AudioMixerView>({
        masterVolume: 0.65,
        sfxVolume: 0.4,
        ambienceVolume: 0.8,
      });

      // Partial audio stub without volume getters still falls back cleanly on same scratch ref
      const origAudio = scene.audio;
      scene.audio = {} as unknown as NightcodexAudio;
      try {
        const snapFallback = scene.vmSource.getSnapshot();
        expect(scene.scratchAudioMixer).toBe(scratchRef);
        expect(snapFallback.audioMixer).toEqual({
          masterVolume: DEFAULT_AUDIO_PREFERENCES.masterVolume,
          sfxVolume: DEFAULT_AUDIO_PREFERENCES.sfxVolume,
          ambienceVolume: DEFAULT_AUDIO_PREFERENCES.ambienceVolume,
        });
      } finally {
        scene.audio = origAudio;
      }
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 1. Hook 1 — phase_changed (victory / gameover) + Floor-5 boss_defeated
// =============================================================================

describe('Wave 2A [1] — Hook 1: phase_changed & Floor-5 boss_defeated climax audio', () => {
  it('layers playVictoryFanfare({ isFinalBoss: true, delaySec }) alongside unlock-chime on Floor-5 boss_defeated and deduplicates same-step victory phase_changed', () => {
    const scene = createBootedScene();
    try {
      const cueSpy = vi.spyOn(scene.audio, 'playCue');
      const victorySpy = vi.spyOn(scene.audio, 'playVictoryFanfare');
      const defeatSpy = vi.spyOn(scene.audio, 'playDefeatStinger');
      const runBase = makeRunBase(2101);

      const bossBattle = makeBossBattleView({
        recentEvents: [
          {
            id: 'sim_10_0',
            kind: 'hit',
            sourceId: 'boss_0',
            targetId: 'a0',
            value: 10,
            effectiveness: 'neutral',
            label: '10',
          },
          {
            id: 'sim_10_1',
            kind: 'hit',
            sourceId: 'a0',
            targetId: 'boss_0',
            value: 60,
            effectiveness: 'advantage',
            label: '60',
          },
        ],
      });
      scene.battleOutroView = bossBattle;
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 10,
          floor: 5,
          maxFloors: 5,
          phase: 'victory',
          battle: null,
          lastEvents: [
            {
              type: 'attack_resolved',
              actorUid: 'boss_0',
              targetUid: 'a0',
              skillId: 'corrode_spores',
              damage: 10,
              relation: 'neutral',
              isCrit: false,
              blockedByShield: 0,
            },
            {
              type: 'attack_resolved',
              actorUid: 'a0',
              targetUid: 'boss_0',
              skillId: 'echo_bell',
              damage: 60,
              relation: 'advantage',
              isCrit: false,
              blockedByShield: 0,
            },
            { type: 'unit_fainted', uid: 'boss_0', side: 'enemy' },
            {
              type: 'boss_defeated',
              bossUid: 'boss_0',
              archetypeId: 'f5_abyss_fume',
              floor: 5,
              finalPhase: 3,
              outcome: 'slain',
              partyHealAmount: 0,
              relicRewardGranted: false,
            },
            { type: 'phase_changed', from: 'battle', to: 'victory' },
          ],
        },
        { ...scene.currentVm, phase: 'victory', battle: null },
        bossBattle,
      );

      // Existing unlock-chime spy contract remains verbatim
      expect(cueSpy).toHaveBeenCalledWith('unlock-chime', { delaySec: 0.235 });
      // Layered final-boss victory fanfare fires ONCE even with phase_changed('victory') in same step
      expect(victorySpy).toHaveBeenCalledTimes(1);
      expect(victorySpy).toHaveBeenCalledWith({ isFinalBoss: true, delaySec: 0.235 });
      expect(defeatSpy).not.toHaveBeenCalled();

      // Floor-3 boss_defeated MUST NOT fire playVictoryFanfare (keeps unlock-chime only)
      cueSpy.mockClear();
      victorySpy.mockClear();
      scene.battleOutroView = bossBattle;
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 11,
          floor: 3,
          maxFloors: 5,
          phase: 'explore',
          battle: null,
          lastEvents: [
            {
              type: 'boss_defeated',
              bossUid: 'boss_0',
              archetypeId: 'f3_abyss',
              floor: 3,
              finalPhase: 2,
              outcome: 'slain',
              partyHealAmount: 24,
              relicRewardGranted: false,
            },
          ],
        },
        { ...scene.currentVm, phase: 'explore', battle: null },
        bossBattle,
      );

      expect(cueSpy).toHaveBeenCalledWith('unlock-chime');
      expect(victorySpy).not.toHaveBeenCalled();
    } finally {
      scene.dispose();
    }
  });

  it('plays standard playVictoryFanfare() on standalone victory phase_changed and playDefeatStinger with synced delaySec on gameover without polluting playCue', () => {
    const scene = createBootedScene();
    try {
      const cueSpy = vi.spyOn(scene.audio, 'playCue');
      const victorySpy = vi.spyOn(scene.audio, 'playVictoryFanfare');
      const defeatSpy = vi.spyOn(scene.audio, 'playDefeatStinger');
      const runBase = makeRunBase(2102);

      // (a) Standalone explore -> victory (with duplicate phase_changed deduped to once)
      scene.battleOutroView = null;
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 20,
          floor: 5,
          maxFloors: 5,
          phase: 'victory',
          battle: null,
          lastEvents: [
            { type: 'phase_changed', from: 'explore', to: 'victory' },
            { type: 'phase_changed', from: 'explore', to: 'victory' },
          ],
        },
        { ...scene.currentVm, phase: 'victory', battle: null },
        null,
      );
      expect(victorySpy).toHaveBeenCalledTimes(1);
      expect(victorySpy.mock.calls[0]?.[0]).toBeUndefined();
      expect(defeatSpy).not.toHaveBeenCalled();

      // (b) Immediate gameover without battle delay -> playDefeatStinger(undefined), zero playCue noise
      cueSpy.mockClear();
      victorySpy.mockClear();
      defeatSpy.mockClear();
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 21,
          phase: 'gameover',
          battle: null,
          lastEvents: [
            { type: 'phase_changed', from: 'explore', to: 'gameover' },
            { type: 'phase_changed', from: 'explore', to: 'gameover' },
          ],
        },
        { ...scene.currentVm, phase: 'gameover', battle: null },
        null,
      );
      expect(defeatSpy).toHaveBeenCalledTimes(1);
      expect(defeatSpy).toHaveBeenCalledWith(undefined);
      expect(cueSpy).not.toHaveBeenCalled();

      // (c) Battle gameover after beat-1 lethal blow -> playDefeatStinger({ delaySec: 0.235 }), zero boss-gong/unit-swap
      cueSpy.mockClear();
      defeatSpy.mockClear();
      const lethalBattle = makeBattleView({
        recentEvents: [
          {
            id: 'sim_22_0',
            kind: 'hit',
            sourceId: 'a0',
            targetId: 'f0',
            value: 12,
            effectiveness: 'neutral',
            label: '12',
          },
          {
            id: 'sim_22_1',
            kind: 'hit',
            sourceId: 'f0',
            targetId: 'a0',
            value: 95,
            effectiveness: 'neutral',
            label: '95',
          },
        ],
      });
      scene.battleOutroView = lethalBattle;
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 22,
          phase: 'gameover',
          battle: null,
          lastEvents: [
            {
              type: 'attack_resolved',
              actorUid: 'a0',
              targetUid: 'f0',
              skillId: 'echo_bell',
              damage: 12,
              relation: 'neutral',
              isCrit: false,
              blockedByShield: 0,
            },
            {
              type: 'attack_resolved',
              actorUid: 'f0',
              targetUid: 'a0',
              skillId: 'corrode_spores',
              damage: 95,
              relation: 'neutral',
              isCrit: false,
              blockedByShield: 0,
            },
            { type: 'unit_fainted', uid: 'a0', side: 'player' },
            { type: 'phase_changed', from: 'battle', to: 'gameover' },
          ],
        },
        { ...scene.currentVm, phase: 'gameover', battle: null },
        lethalBattle,
      );
      expect(defeatSpy).toHaveBeenCalledTimes(1);
      expect(defeatSpy).toHaveBeenCalledWith({ delaySec: 0.235 });
      const cuesPlayed = cueSpy.mock.calls.map(([cue]) => cue);
      expect(cuesPlayed).not.toContain('boss-gong');
      expect(cuesPlayed).not.toContain('unit-swap');
      expect(cuesPlayed).not.toContain('unlock-chime');
    } finally {
      scene.dispose();
    }
  });

  it('prevents double playVictoryFanfare when Floor-5 boss_defeated + phase_changed(victory) is deferred during battleEntrance, and fires immediate playDefeatStinger on live battle->gameover (R5-B Fresh #3)', () => {
    const scene = createBootedScene();
    try {
      const victorySpy = vi.spyOn(scene.audio, 'playVictoryFanfare');
      const defeatSpy = vi.spyOn(scene.audio, 'playDefeatStinger');
      const cueSpy = vi.spyOn(scene.audio, 'playCue');
      const runBase = makeRunBase(2103);

      // (1) Deferred Floor-5 boss_defeated + phase_changed(to: 'victory') during active battleEntrance
      const bossBattle = makeBossBattleView({
        recentEvents: [
          {
            id: 'sim_15_0',
            kind: 'hit',
            sourceId: 'boss_0',
            targetId: 'a0',
            value: 10,
            effectiveness: 'neutral',
            label: '10',
          },
          {
            id: 'sim_15_1',
            kind: 'hit',
            sourceId: 'a0',
            targetId: 'boss_0',
            value: 80,
            effectiveness: 'advantage',
            label: '80',
          },
        ],
      });
      scene.battleEntrance.start({
        isBoss: true,
        reducedMotion: false,
        enemyWorldPos: { x: 5, y: 5 },
        playerWorldPos: { x: 4, y: 5 },
        seed: 2103,
      });
      expect(scene.battleEntrance.isActive()).toBe(true);
      expect(scene.battleEntrance.getSnapshot().phase).not.toBe('arrive');

      // R6 #2: realistic final-boss victory sets phase='victory', battle=null (with battleOutroView carrying the lethal turn's recentEvents)
      // while battleEntrance is still active. triggerFeedbackForStep must NOT defer into a dead pendingBattleStartFeedback!
      const victoryVm: UiViewModel = { ...scene.currentVm, phase: 'victory', battle: null };
      scene.currentVm = victoryVm;
      scene.battleOutroView = bossBattle;
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 15,
          floor: 5,
          maxFloors: 5,
          phase: 'victory',
          battle: null,
          lastEvents: [
            {
              type: 'attack_resolved',
              actorUid: 'boss_0',
              targetUid: 'a0',
              skillId: 'corrode_spores',
              damage: 10,
              relation: 'neutral',
              isCrit: false,
              blockedByShield: 0,
            },
            {
              type: 'attack_resolved',
              actorUid: 'a0',
              targetUid: 'boss_0',
              skillId: 'echo_bell',
              damage: 80,
              relation: 'advantage',
              isCrit: false,
              blockedByShield: 0,
            },
            { type: 'unit_fainted', uid: 'boss_0', side: 'enemy' },
            {
              type: 'boss_defeated',
              bossUid: 'boss_0',
              archetypeId: 'f5_abyss_fume',
              floor: 5,
              finalPhase: 3,
              outcome: 'slain',
              partyHealAmount: 0,
              relicRewardGranted: false,
            },
            { type: 'phase_changed', from: 'battle', to: 'victory' },
          ],
        },
        victoryVm,
        bossBattle,
      );

      // Fires playVictoryFanfare ONCE with isFinalBoss: true immediately (not dropped!)
      expect(victorySpy).toHaveBeenCalledTimes(1);
      expect(victorySpy).toHaveBeenCalledWith({ isFinalBoss: true, delaySec: 0.235 });
      expect(defeatSpy).not.toHaveBeenCalled();

      // Subsequent flushPendingBattleStartFeedback must be a safe no-op (zero duplicate fanfare)
      scene.flushPendingBattleStartFeedback();
      expect(victorySpy).toHaveBeenCalledTimes(1);

      // (1b) 2aa77424 #2: when pendingBattleStartFeedback already holds an EARLIER step and refuses overwrite,
      //      deferred Floor-5 boss_defeated + phase_changed(victory) must NOT suppress victory fanfare to 0 calls!
      victorySpy.mockClear();
      scene.battleEntrance.start({
        isBoss: true,
        reducedMotion: false,
        enemyWorldPos: { x: 5, y: 5 },
        playerWorldPos: { x: 4, y: 5 },
        seed: 2104,
      });
      // Step A populates pendingBattleStartFeedback first (non-victory boss intro/hit step)
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 150,
          floor: 5,
          maxFloors: 5,
          phase: 'battle',
          lastEvents: [
            {
              type: 'attack_resolved',
              actorUid: 'boss_0',
              targetUid: 'a0',
              skillId: 'corrode_spores',
              damage: 10,
              relation: 'neutral',
              isCrit: false,
              blockedByShield: 0,
            },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: bossBattle },
        bossBattle,
      );
      // Step B arrives with boss_defeated + phase_changed(victory) while feedbackBattle is null (cannot overwrite slot)
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 151,
          floor: 5,
          maxFloors: 5,
          phase: 'victory',
          battle: null,
          lastEvents: [
            {
              type: 'boss_defeated',
              bossUid: 'boss_0',
              archetypeId: 'f5_abyss_fume',
              floor: 5,
              finalPhase: 3,
              outcome: 'slain',
              partyHealAmount: 0,
              relicRewardGranted: false,
            },
            { type: 'phase_changed', from: 'battle', to: 'victory' },
          ],
        },
        { ...scene.currentVm, phase: 'victory', battle: null },
        bossBattle,
      );
      expect(victorySpy).toHaveBeenCalledTimes(1);
      scene.flushPendingBattleStartFeedback();
      expect(victorySpy).toHaveBeenCalledTimes(1);

      // (2) Live battle -> gameover (vm.battle === null, battleOutroView === null) fires playDefeatStinger once immediately (undefined / 0ms)
      scene.battleEntrance.reset();
      victorySpy.mockClear();
      defeatSpy.mockClear();
      cueSpy.mockClear();
      const prevBattle = makeBattleView();
      scene.battleOutroView = null;
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 16,
          phase: 'gameover',
          battle: null,
          lastEvents: [
            {
              type: 'attack_resolved',
              actorUid: 'f0',
              targetUid: 'a0',
              skillId: 'corrode_spores',
              damage: 99,
              relation: 'neutral',
              isCrit: false,
              blockedByShield: 0,
            },
            { type: 'unit_fainted', uid: 'a0', side: 'player' },
            { type: 'phase_changed', from: 'battle', to: 'gameover' },
          ],
        },
        { ...scene.currentVm, phase: 'gameover', battle: null },
        prevBattle,
      );

      expect(defeatSpy).toHaveBeenCalledTimes(1);
      expect(defeatSpy).toHaveBeenCalledWith(undefined);
      expect(victorySpy).not.toHaveBeenCalled();
      expect(cueSpy).toHaveBeenCalledWith('unit-defeat');
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 2. Hook 2 — Non-Boss Positive Shield Delta (playShieldGainSfx)
// =============================================================================

describe('Wave 2A [2] — Hook 2: non-boss positive shield delta -> playShieldGainSfx', () => {
  it('fires playShieldGainSfx on pure shield skills with empty recentEvents without tripping beginTurnStep, clearPendingBossCeremonies, or playedBattleAudio', () => {
    const scene = createBootedScene();
    try {
      const shieldSpy = vi.spyOn(scene.audio, 'playShieldGainSfx');
      const cueSpy = vi.spyOn(scene.audio, 'playCue');
      const beginTurnSpy = vi.spyOn(scene.vfx, 'beginTurnStep');
      const clearBossSpy = vi.spyOn(scene, 'clearPendingBossCeremonies');
      const runBase = makeRunBase(2201);

      const prevBattle = makeBattleView({
        allies: [
          makeUnit({ instanceId: 'a0', element: 'earth', shield: 0 }),
          makeUnit({ instanceId: 'a1', element: 'fire', row: 'back', isActive: false, shield: 0 }),
        ],
        recentEvents: [],
      });
      const nextBattle = makeBattleView({
        allies: [
          makeUnit({ instanceId: 'a0', element: 'earth', shield: 18 }),
          makeUnit({ instanceId: 'a1', element: 'fire', row: 'back', isActive: false, shield: 12 }),
        ],
        recentEvents: [],
      });

      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 30,
          phase: 'battle',
          lastEvents: [{ type: 'active_switched', fromIndex: 0, toIndex: 1 }],
        },
        { ...scene.currentVm, phase: 'battle', battle: nextBattle },
        prevBattle,
      );

      // Fires at most ONCE even though both a0 and a1 gained shield
      expect(shieldSpy).toHaveBeenCalledTimes(1);
      expect(shieldSpy).toHaveBeenCalledWith({ element: 'earth' });
      // Pure silent utility shield-gain synthesizes 盾+N callout (calling beginTurnStep once to prune stale turn VFX)
      // while still strictly keeping clearPendingBossCeremonies uncalled and playedBattleAudio=false:
      expect(beginTurnSpy).toHaveBeenCalledTimes(1);
      expect(clearBossSpy).not.toHaveBeenCalled();
      // playedBattleAudio stayed false, so active_switched unit-swap still played
      expect(cueSpy).toHaveBeenCalledWith('unit-swap', { element: 'fire' });
    } finally {
      scene.dispose();
    }
  });

  it('tracks beat-delayed actor motionDelayMs (sourceId and swap targetId) and excludes Turn-0, summoned adds, bosses, non-positive deltas, and gameover', () => {
    const scene = createBootedScene();
    try {
      const shieldSpy = vi.spyOn(scene.audio, 'playShieldGainSfx');
      const runBase = makeRunBase(2202);

      // (a) Beat-1 enemy attack+shield skill -> delaySec: 0.2 from sourceId 'f0'
      const prevBeat1 = makeBattleView({
        foes: [makeUnit({ instanceId: 'f0', side: 'foe', element: 'wood', shield: 0 })],
      });
      const nextBeat1 = makeBattleView({
        foes: [makeUnit({ instanceId: 'f0', side: 'foe', element: 'wood', shield: 14 })],
        recentEvents: [
          {
            id: 'sim_31_0',
            kind: 'hit',
            sourceId: 'a0',
            targetId: 'f0',
            value: 10,
            effectiveness: 'neutral',
            label: '10',
          },
          {
            id: 'sim_31_1',
            kind: 'hit',
            sourceId: 'f0',
            targetId: 'a0',
            value: 8,
            effectiveness: 'neutral',
            label: '8',
          },
        ],
      });
      scene.triggerFeedbackForStep(
        { ...runBase, tick: 31, phase: 'battle', lastEvents: [] },
        { ...scene.currentVm, phase: 'battle', battle: nextBeat1 },
        prevBeat1,
      );
      expect(shieldSpy).toHaveBeenCalledTimes(1);
      expect(shieldSpy).toHaveBeenCalledWith({ element: 'wood', delaySec: 0.2 });

      // (b) Beat-1 swap-triggered shield -> tracks battleEv.targetId ('a1') delaySec: 0.2
      shieldSpy.mockClear();
      const prevSwap = makeBattleView({
        allies: [
          makeUnit({ instanceId: 'a0', element: 'metal', shield: 0, isActive: true, row: 'front' }),
          makeUnit({ instanceId: 'a1', element: 'fire', shield: 0, isActive: false, row: 'back' }),
        ],
      });
      const nextSwap = makeBattleView({
        allies: [
          makeUnit({ instanceId: 'a1', element: 'fire', shield: 16, isActive: true, row: 'front' }),
          makeUnit({ instanceId: 'a0', element: 'metal', shield: 0, isActive: false, row: 'back' }),
        ],
        recentEvents: [
          {
            id: 'sim_32_0',
            kind: 'hit',
            sourceId: 'f0',
            targetId: 'a0',
            value: 8,
            effectiveness: 'neutral',
            label: '8',
          },
          {
            id: 'sim_32_1',
            kind: 'swap',
            sourceId: 'a0',
            targetId: 'a1',
            value: null,
            effectiveness: null,
            label: '换阵',
          },
        ],
      });
      scene.triggerFeedbackForStep(
        { ...runBase, tick: 32, phase: 'battle', lastEvents: [] },
        { ...scene.currentVm, phase: 'battle', battle: nextSwap },
        prevSwap,
      );
      expect(shieldSpy).toHaveBeenCalledTimes(1);
      expect(shieldSpy).toHaveBeenCalledWith({ element: 'fire', delaySec: 0.2 });

      // (c) Turn-0 battle start (prevBattleView === null) -> excluded
      shieldSpy.mockClear();
      scene.triggerFeedbackForStep(
        { ...runBase, tick: 33, phase: 'battle', lastEvents: [] },
        { ...scene.currentVm, phase: 'battle', battle: nextBeat1 },
        null,
      );
      expect(shieldSpy).not.toHaveBeenCalled();

      // (d) Summoned mid-battle add with shield (not in prevBattleView) -> excluded
      shieldSpy.mockClear();
      const nextWithSummon = makeBattleView({
        foes: [
          makeUnit({ instanceId: 'f0', side: 'foe', element: 'wood', shield: 0 }),
          makeUnit({
            instanceId: 'summon_1',
            side: 'foe',
            row: 'back',
            isActive: false,
            element: 'earth',
            shield: 20,
          }),
        ],
      });
      scene.triggerFeedbackForStep(
        { ...runBase, tick: 34, phase: 'battle', lastEvents: [] },
        { ...scene.currentVm, phase: 'battle', battle: nextWithSummon },
        prevBeat1,
      );
      expect(shieldSpy).not.toHaveBeenCalled();

      // (e) Boss shield gain excluded via isBoss flag AND via boss_charge_started / boss_phase_changed
      shieldSpy.mockClear();
      const prevBoss = makeBossBattleView({
        foes: [
          makeUnit({
            instanceId: 'boss_0',
            side: 'foe',
            element: 'water',
            shield: 0,
            isBoss: true,
          }),
        ],
      });
      const nextBoss = makeBossBattleView({
        foes: [
          makeUnit({
            instanceId: 'boss_0',
            side: 'foe',
            element: 'water',
            shield: 48,
            isBoss: true,
          }),
        ],
      });
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 35,
          phase: 'battle',
          lastEvents: [
            {
              type: 'boss_charge_started',
              bossUid: 'boss_0',
              ultimateId: 'abyss_deluge',
              element: 'water',
              remainingTurns: 1,
              shieldGained: 48,
              interruptKinds: ['shield_break'],
            },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: nextBoss },
        prevBoss,
      );
      expect(shieldSpy).not.toHaveBeenCalled();

      // Boss excluded via boss_phase_changed even if UnitView lacked isBoss flag
      shieldSpy.mockClear();
      const prevUnmarkedBoss = makeBattleView({
        foes: [makeUnit({ instanceId: 'boss_unmarked', side: 'foe', element: 'fire', shield: 0 })],
      });
      const nextUnmarkedBoss = makeBattleView({
        foes: [makeUnit({ instanceId: 'boss_unmarked', side: 'foe', element: 'fire', shield: 40 })],
      });
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 36,
          phase: 'battle',
          lastEvents: [
            {
              type: 'boss_phase_changed',
              bossUid: 'boss_unmarked',
              archetypeId: 'f3_kiln',
              fromPhase: 1,
              toPhase: 2,
              shieldGained: 40,
              spdDelta: 5,
            },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: nextUnmarkedBoss },
        prevUnmarkedBoss,
      );
      expect(shieldSpy).not.toHaveBeenCalled();

      // (f) Decreased shield and gameover phase -> excluded
      shieldSpy.mockClear();
      scene.triggerFeedbackForStep(
        { ...runBase, tick: 37, phase: 'battle', lastEvents: [] },
        { ...scene.currentVm, phase: 'battle', battle: prevBeat1 },
        nextBeat1,
      );
      expect(shieldSpy).not.toHaveBeenCalled();

      scene.triggerFeedbackForStep(
        { ...runBase, tick: 38, phase: 'gameover', lastEvents: [] },
        { ...scene.currentVm, phase: 'gameover', battle: nextBeat1 },
        prevBeat1,
      );
      expect(shieldSpy).not.toHaveBeenCalled();
    } finally {
      scene.dispose();
    }
  });

  it('delays Beat-1 pure shield gains past Beat-0/1 motion and emits dual ally+foe shield chimes while deduplicating multiple allies to 1 (R5-B Fresh #5)', () => {
    const scene = createBootedScene();
    try {
      const shieldSpy = vi.spyOn(scene.audio, 'playShieldGainSfx');
      const runBase = makeRunBase(2203);

      // (1a) Beat-0 ally swap+hit (0ms) followed by Beat-1 foe pure shield skill (f0 not in recentEvents) -> Beat-1 0.2s delay
      const prevPureFoeShield = makeBattleView({
        allies: [
          makeUnit({ instanceId: 'a0', element: 'metal', shield: 0, isActive: true, row: 'front' }),
          makeUnit({ instanceId: 'a1', element: 'fire', shield: 0, isActive: false, row: 'back' }),
        ],
        foes: [makeUnit({ instanceId: 'f0', side: 'foe', element: 'wood', shield: 0 })],
      });
      const nextPureFoeShield = makeBattleView({
        allies: [
          makeUnit({ instanceId: 'a1', element: 'fire', shield: 0, isActive: true, row: 'front' }),
          makeUnit({ instanceId: 'a0', element: 'metal', shield: 0, isActive: false, row: 'back' }),
        ],
        foes: [makeUnit({ instanceId: 'f0', side: 'foe', element: 'wood', shield: 18 })],
        recentEvents: [
          {
            id: 'sim_39_0',
            kind: 'swap',
            sourceId: 'a0',
            targetId: 'a1',
            value: null,
            effectiveness: null,
            label: '换阵',
          },
          {
            id: 'sim_39_1',
            kind: 'hit',
            sourceId: 'a1',
            targetId: 'f0',
            value: 14,
            effectiveness: 'neutral',
            label: '14',
          },
        ],
      });
      scene.triggerFeedbackForStep(
        { ...runBase, tick: 39, phase: 'battle', lastEvents: [] },
        { ...scene.currentVm, phase: 'battle', battle: nextPureFoeShield },
        prevPureFoeShield,
      );
      expect(shieldSpy).toHaveBeenCalledTimes(1);
      const firstCall = shieldSpy.mock.calls[0]?.[0];
      expect(firstCall?.element).toBe('wood');
      expect(firstCall?.delaySec).toBeCloseTo(0.2, 5);

      // (1b) Beat-0 ally hit (0ms) + Beat-1 second ally assist (200ms) followed by foe pure shield -> maxStepMotionDelayMs + 45 = 0.245s
      shieldSpy.mockClear();
      const nextAfterTwoBeats = makeBattleView({
        allies: [
          makeUnit({ instanceId: 'a0', element: 'metal', shield: 0, isActive: true, row: 'front' }),
          makeUnit({ instanceId: 'a1', element: 'fire', shield: 0, isActive: false, row: 'back' }),
        ],
        foes: [makeUnit({ instanceId: 'f0', side: 'foe', element: 'wood', shield: 18 })],
        recentEvents: [
          {
            id: 'sim_39b_0',
            kind: 'hit',
            sourceId: 'a0',
            targetId: 'f0',
            value: 10,
            effectiveness: 'neutral',
            label: '10',
          },
          {
            id: 'sim_39b_1',
            kind: 'hit',
            sourceId: 'a1',
            targetId: 'f0',
            value: 14,
            effectiveness: 'neutral',
            label: '14',
          },
        ],
      });
      scene.triggerFeedbackForStep(
        { ...runBase, tick: 40, phase: 'battle', lastEvents: [] },
        { ...scene.currentVm, phase: 'battle', battle: nextAfterTwoBeats },
        prevPureFoeShield,
      );
      expect(shieldSpy).toHaveBeenCalledTimes(1);
      expect(shieldSpy.mock.calls[0]?.[0]).toEqual({ element: 'wood', delaySec: 0.245 });

      // (2) Same-turn dual shield gain: 2 allies (a0 + a1) AND 1 foe (f0) all gain shield -> 2 chimes (1 ally + 1 foe)
      shieldSpy.mockClear();
      const prevDual = makeBattleView({
        allies: [
          makeUnit({ instanceId: 'a0', element: 'earth', shield: 0 }),
          makeUnit({ instanceId: 'a1', element: 'fire', row: 'back', isActive: false, shield: 0 }),
        ],
        foes: [
          makeUnit({ instanceId: 'f0', side: 'foe', element: 'wood', shield: 0 }),
          makeUnit({ instanceId: 'f1', side: 'foe', element: 'water', row: 'back', isActive: false, shield: 0 }),
        ],
      });
      const nextDual = makeBattleView({
        allies: [
          makeUnit({ instanceId: 'a0', element: 'earth', shield: 12 }),
          makeUnit({ instanceId: 'a1', element: 'fire', row: 'back', isActive: false, shield: 10 }),
        ],
        foes: [
          makeUnit({ instanceId: 'f0', side: 'foe', element: 'wood', shield: 15 }),
          makeUnit({ instanceId: 'f1', side: 'foe', element: 'water', row: 'back', isActive: false, shield: 8 }),
        ],
        recentEvents: [],
      });
      scene.triggerFeedbackForStep(
        { ...runBase, tick: 40, phase: 'battle', lastEvents: [] },
        { ...scene.currentVm, phase: 'battle', battle: nextDual },
        prevDual,
      );
      // 2 allies deduplicate to 1 ally chime; 2 foes deduplicate to 1 foe chime -> 2 total
      expect(shieldSpy).toHaveBeenCalledTimes(2);
      expect(shieldSpy).toHaveBeenNthCalledWith(1, { element: 'earth' });
      expect(shieldSpy).toHaveBeenNthCalledWith(2, { element: 'wood' });
    } finally {
      scene.dispose();
    }
  });

  it('R7 #5 (P2): plays Beat-0 faster-ally pure shield chime at 0ms before slower foe Beat-1 attack(s) while keeping Beat-1 pure shield delayed', () => {
    const scene = createBootedScene();
    try {
      const shieldSpy = vi.spyOn(scene.audio, 'playShieldGainSfx');
      const runBase = makeRunBase(2205);

      // (a) Beat-0 faster ally pure shield (a0 spd 15) + Beat-1 slower foe attack (f0 spd 8) -> ally shield plays at 0ms (no delaySec)
      const prevFasterAlly = makeBattleView({
        allies: [makeUnit({ instanceId: 'a0', element: 'earth', spd: 15, shield: 0, isActive: true })],
        foes: [makeUnit({ instanceId: 'f0', side: 'foe', element: 'wood', spd: 8, shield: 0 })],
      });
      const nextFasterAlly = makeBattleView({
        allies: [makeUnit({ instanceId: 'a0', element: 'earth', spd: 15, shield: 18, isActive: true })],
        foes: [makeUnit({ instanceId: 'f0', side: 'foe', element: 'wood', spd: 8, shield: 0 })],
        recentEvents: [
          {
            id: 'sim_50_0',
            kind: 'hit',
            sourceId: 'f0',
            targetId: 'a0',
            value: 6,
            effectiveness: 'neutral',
            label: '6',
          },
        ],
      });
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 50,
          phase: 'battle',
          lastEvents: [
            {
              type: 'attack_resolved',
              actorUid: 'f0',
              targetUid: 'a0',
              skillId: 'corrode_spores',
              damage: 0,
              relation: 'neutral',
              isCrit: false,
              blockedByShield: 6,
            },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: nextFasterAlly },
        prevFasterAlly,
      );
      expect(shieldSpy).toHaveBeenCalledTimes(1);
      expect(shieldSpy).toHaveBeenCalledWith({ element: 'earth' });

      // (b) Beat-0 faster ally pure shield (a0 spd 15) + TWO slower foes attacking (f0 spd 9 at 0ms, f1 spd 8 at 200ms) -> still 0ms (not 245ms)
      shieldSpy.mockClear();
      const prevTwoSlowerFoes = makeBattleView({
        allies: [makeUnit({ instanceId: 'a0', element: 'earth', spd: 15, shield: 0, isActive: true })],
        foes: [
          makeUnit({ instanceId: 'f0', side: 'foe', element: 'wood', spd: 9, shield: 0 }),
          makeUnit({ instanceId: 'f1', side: 'foe', element: 'water', spd: 8, row: 'back', isActive: false, shield: 0 }),
        ],
      });
      const nextTwoSlowerFoes = makeBattleView({
        allies: [makeUnit({ instanceId: 'a0', element: 'earth', spd: 15, shield: 12, isActive: true })],
        foes: [
          makeUnit({ instanceId: 'f0', side: 'foe', element: 'wood', spd: 9, shield: 0 }),
          makeUnit({ instanceId: 'f1', side: 'foe', element: 'water', spd: 8, row: 'back', isActive: false, shield: 0 }),
        ],
        recentEvents: [
          {
            id: 'sim_51_0',
            kind: 'hit',
            sourceId: 'f0',
            targetId: 'a0',
            value: 5,
            effectiveness: 'neutral',
            label: '5',
          },
          {
            id: 'sim_51_1',
            kind: 'hit',
            sourceId: 'f1',
            targetId: 'a0',
            value: 5,
            effectiveness: 'neutral',
            label: '5',
          },
        ],
      });
      scene.triggerFeedbackForStep(
        { ...runBase, tick: 51, phase: 'battle', lastEvents: [] },
        { ...scene.currentVm, phase: 'battle', battle: nextTwoSlowerFoes },
        prevTwoSlowerFoes,
      );
      expect(shieldSpy).toHaveBeenCalledTimes(1);
      expect(shieldSpy).toHaveBeenCalledWith({ element: 'earth' });

      // (c) Speed tie (a0 spd 12 vs f0 spd 12, player wins tie): Beat-0 ally pure shield + Beat-1 foe attack -> 0ms
      shieldSpy.mockClear();
      const prevTieAlly = makeBattleView({
        allies: [makeUnit({ instanceId: 'a0', element: 'earth', spd: 12, shield: 0, isActive: true })],
        foes: [makeUnit({ instanceId: 'f0', side: 'foe', element: 'wood', spd: 12, shield: 0 })],
      });
      const nextTieAlly = makeBattleView({
        allies: [makeUnit({ instanceId: 'a0', element: 'earth', spd: 12, shield: 18, isActive: true })],
        foes: [makeUnit({ instanceId: 'f0', side: 'foe', element: 'wood', spd: 12, shield: 0 })],
        recentEvents: [
          {
            id: 'sim_52_0',
            kind: 'hit',
            sourceId: 'f0',
            targetId: 'a0',
            value: 8,
            effectiveness: 'neutral',
            label: '8',
          },
        ],
      });
      scene.triggerFeedbackForStep(
        { ...runBase, tick: 52, phase: 'battle', lastEvents: [] },
        { ...scene.currentVm, phase: 'battle', battle: nextTieAlly },
        prevTieAlly,
      );
      expect(shieldSpy).toHaveBeenCalledTimes(1);
      expect(shieldSpy).toHaveBeenCalledWith({ element: 'earth' });

      // (d) Beat-0 faster foe attack (f0 spd 16) + Beat-1 slower ally pure shield (a0 spd 9) -> delayed to 0.2s
      shieldSpy.mockClear();
      const prevFasterFoe = makeBattleView({
        allies: [makeUnit({ instanceId: 'a0', element: 'earth', spd: 9, shield: 0, isActive: true })],
        foes: [makeUnit({ instanceId: 'f0', side: 'foe', element: 'wood', spd: 16, shield: 0 })],
      });
      const nextFasterFoe = makeBattleView({
        allies: [makeUnit({ instanceId: 'a0', element: 'earth', spd: 9, shield: 18, isActive: true })],
        foes: [makeUnit({ instanceId: 'f0', side: 'foe', element: 'wood', spd: 16, shield: 0 })],
        recentEvents: [
          {
            id: 'sim_53_0',
            kind: 'hit',
            sourceId: 'f0',
            targetId: 'a0',
            value: 10,
            effectiveness: 'neutral',
            label: '10',
          },
        ],
      });
      scene.triggerFeedbackForStep(
        { ...runBase, tick: 53, phase: 'battle', lastEvents: [] },
        { ...scene.currentVm, phase: 'battle', battle: nextFasterFoe },
        prevFasterFoe,
      );
      expect(shieldSpy).toHaveBeenCalledTimes(1);
      expect(shieldSpy).toHaveBeenCalledWith({ element: 'earth', delaySec: 0.2 });

      // (e) Omitted unit spd fallback: lastEvents attack_resolved with blockedByShield > 0 when prevShield === 0 proves Beat-0 ally shield -> 0ms
      shieldSpy.mockClear();
      const prevNoSpd = makeBattleView({
        allies: [makeUnit({ instanceId: 'a0', element: 'earth', spd: undefined, shield: 0, isActive: true })],
        foes: [makeUnit({ instanceId: 'f0', side: 'foe', element: 'wood', spd: undefined, shield: 0 })],
      });
      const nextNoSpd = makeBattleView({
        allies: [makeUnit({ instanceId: 'a0', element: 'earth', spd: undefined, shield: 14, isActive: true })],
        foes: [makeUnit({ instanceId: 'f0', side: 'foe', element: 'wood', spd: undefined, shield: 0 })],
        recentEvents: [
          {
            id: 'sim_54_0',
            kind: 'hit',
            sourceId: 'f0',
            targetId: 'a0',
            value: 0,
            effectiveness: 'neutral',
            label: '0',
          },
        ],
      });
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 54,
          phase: 'battle',
          lastEvents: [
            {
              type: 'attack_resolved',
              actorUid: 'f0',
              targetUid: 'a0',
              skillId: 'corrode_spores',
              damage: 0,
              relation: 'neutral',
              isCrit: false,
              blockedByShield: 8,
            },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: nextNoSpd },
        prevNoSpd,
      );
      expect(shieldSpy).toHaveBeenCalledTimes(1);
      expect(shieldSpy).toHaveBeenCalledWith({ element: 'earth' });
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 3. Hook 3 — ember Self-Buff (playBuffGainSfx) vs Debuffs & Deferred Flush
// =============================================================================

describe('Wave 2A [3] — Hook 3: ember buff -> playBuffGainSfx, dedup independence & deferred wave flush', () => {
  it('routes ember status_applied to playBuffGainSfx without suppressing same-beat vulnerable/seal debuffs, deduplicates duplicate ember, and keeps all debuffs on playBattleEvent', () => {
    const scene = createBootedScene();
    try {
      const buffSpy = vi.spyOn(scene.audio, 'playBuffGainSfx');
      const battleEvSpy = vi.spyOn(scene.audio, 'playBattleEvent');
      const vfxSpy = vi.spyOn(scene.vfx, 'trigger');
      const runBase = makeRunBase(2301);

      const simEvents: SimEvent[] = [
        { type: 'status_applied', targetUid: 'f0', statusId: 'vulnerable', stacks: 1 },
        { type: 'status_applied', targetUid: 'a1', statusId: 'ember', stacks: 1 },
        { type: 'status_applied', targetUid: 'a1', statusId: 'ember', stacks: 1 },
        { type: 'status_applied', targetUid: 'f0', statusId: 'seal', stacks: 1 },
      ];
      const recentEvents: BattleEventView[] = [
        {
          id: 'sim_40_0',
          kind: 'weakness_add',
          sourceId: null,
          targetId: 'f0',
          value: 1,
          effectiveness: null,
          label: '易伤 +1',
        },
        {
          id: 'sim_40_1',
          kind: 'weakness_add',
          sourceId: null,
          targetId: 'a1',
          value: 1,
          effectiveness: null,
          label: '烬 +1',
        },
        {
          id: 'sim_40_2',
          kind: 'weakness_add',
          sourceId: null,
          targetId: 'a1',
          value: 1,
          effectiveness: null,
          label: '烬 +1',
        },
        {
          id: 'sim_40_3',
          kind: 'weakness_add',
          sourceId: null,
          targetId: 'f0',
          value: 1,
          effectiveness: null,
          label: '印 +1',
        },
      ];
      const battle = makeBattleView({ recentEvents });
      scene.triggerFeedbackForStep(
        { ...runBase, tick: 40, phase: 'battle', lastEvents: simEvents },
        { ...scene.currentVm, phase: 'battle', battle },
        battle,
      );

      // Duplicate ember on same beat deduplicated to ONCE, routed to playBuffGainSfx with fire element
      expect(buffSpy).toHaveBeenCalledTimes(1);
      expect(buffSpy).toHaveBeenCalledWith({ statusId: 'ember', element: 'fire' });

      // Both vulnerable ('易伤 +1') and seal ('印 +1') stayed on playBattleEvent (never swallowed by ember!)
      const battleEvLabels = battleEvSpy.mock.calls.map(([ev]) => (ev as BattleEventView).label);
      expect(battleEvLabels).toEqual(['易伤 +1', '印 +1']);

      // VFX still triggered for all 4 events including ember
      expect(vfxSpy).toHaveBeenCalledTimes(4);

      // Debuff verification: charge_lock, weakness, corrode, and label-only '烬 +2' fallback
      buffSpy.mockClear();
      battleEvSpy.mockClear();
      const debuffBattle = makeBattleView({
        recentEvents: [
          {
            id: 'sim_41_0',
            kind: 'weakness_add',
            sourceId: null,
            targetId: 'f0',
            value: 1,
            effectiveness: null,
            label: '封能 +1',
          },
          {
            id: 'sim_41_1',
            kind: 'weakness_add',
            sourceId: null,
            targetId: 'f0',
            value: 1,
            effectiveness: null,
            label: '蚀 +1',
          },
          {
            id: 'synthetic_ember_only',
            kind: 'weakness_add',
            sourceId: null,
            targetId: 'a1',
            value: 2,
            effectiveness: null,
            label: ' 烬 +2',
          },
        ],
      });
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 41,
          phase: 'battle',
          lastEvents: [
            { type: 'status_applied', targetUid: 'f0', statusId: 'charge_lock', stacks: 1 },
            { type: 'status_applied', targetUid: 'f0', statusId: 'corrode', stacks: 1 },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: debuffBattle },
        debuffBattle,
      );
      expect(buffSpy).toHaveBeenCalledTimes(1);
      expect(buffSpy).toHaveBeenCalledWith({ statusId: 'ember', element: 'fire' });
      expect(battleEvSpy).toHaveBeenCalledTimes(1);
      expect((battleEvSpy.mock.calls[0]?.[0] as BattleEventView).label).toBe('封能 +1');
    } finally {
      scene.dispose();
    }
  });

  it('[TOP1-1] separates echo ("鸣") into its own beat-dedup key so same-beat 鸣+封能 (echo_reverberate/echo_halt) both play while AoE duplicate 鸣 deduplicates to 1 and 封能+蚀 stays locked at 1', () => {
    const scene = createBootedScene();
    try {
      const battleEvSpy = vi.spyOn(scene.audio, 'playBattleEvent');
      const runBase = makeRunBase(2302);
      const echoAndLockBattle = makeBattleView({
        recentEvents: [
          {
            id: 'sim_42_0',
            kind: 'weakness_add',
            sourceId: null,
            targetId: 'f0',
            value: 2,
            effectiveness: null,
            label: '鸣 +2',
          },
          {
            id: 'sim_42_1',
            kind: 'weakness_add',
            sourceId: null,
            targetId: 'f1',
            value: 1,
            effectiveness: null,
            label: '鸣 +1',
          },
          {
            id: 'sim_42_2',
            kind: 'weakness_add',
            sourceId: null,
            targetId: 'f0',
            value: 2,
            effectiveness: null,
            label: '封能 +2',
          },
        ],
      });
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 42,
          phase: 'battle',
          lastEvents: [
            { type: 'status_applied', targetUid: 'f0', statusId: 'echo', stacks: 2 },
            { type: 'status_applied', targetUid: 'f1', statusId: 'echo', stacks: 1 },
            { type: 'status_applied', targetUid: 'f0', statusId: 'charge_lock', stacks: 2 },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: echoAndLockBattle },
        echoAndLockBattle,
      );
      const labels = battleEvSpy.mock.calls.map(([ev]) => (ev as BattleEventView).label);
      expect(
        labels,
        'TOP1-1: AoE duplicate 鸣 deduplicates to 1, and 鸣 +2 must NOT swallow same-beat 封能 +2',
      ).toEqual(['鸣 +2', '封能 +2']);
    } finally {
      scene.dispose();
    }
  });

  it('queues ember buff into deferred beat audio during AoE/multi-hit deferred beats and flushes via playBuffGainSfx', () => {
    const scene = createBootedScene();
    try {
      const callOrder: string[] = [];
      const buffSpy = vi.spyOn(scene.audio, 'playBuffGainSfx').mockImplementation(() => {
        callOrder.push('playBuffGainSfx');
        return true;
      });
      const elemSpy = vi.spyOn(scene.audio, 'playElementalCombatSfx').mockImplementation(() => {
        callOrder.push('playElementalCombatSfx');
        return true;
      });
      const battleEvSpy = vi.spyOn(scene.audio, 'playBattleEvent');
      const origFlush = scene.flushDeferredAoeWaveSfx.bind(scene);
      const flushSpy = vi.spyOn(scene, 'flushDeferredAoeWaveSfx').mockImplementation(() => {
        callOrder.push('flush:begin');
        origFlush();
        callOrder.push('flush:end');
      });
      const runBase = makeRunBase(2302);

      // Select a real AoE skill from CONTENT_PACK; in reducedStimulus calm mode, 2 AoE hits defer the beat
      const vfxCatalog = buildSkillVfxCatalog(CONTENT_PACK.skills);
      const aoeProfile = Array.from(vfxCatalog.values()).find((p) => p.isAoe);
      expect(aoeProfile).toBeDefined();
      const skillId = aoeProfile!.skillId;
      scene.reducedStimulus = true;

      const simEvents: SimEvent[] = [
        {
          type: 'attack_resolved',
          actorUid: 'a1',
          targetUid: 'f0',
          skillId,
          damage: 10,
          relation: 'neutral',
          isCrit: false,
          blockedByShield: 0,
        },
        {
          type: 'attack_resolved',
          actorUid: 'a1',
          targetUid: 'f1',
          skillId,
          damage: 14,
          relation: 'advantage',
          isCrit: false,
          blockedByShield: 0,
        },
        { type: 'status_applied', targetUid: 'a1', statusId: 'ember', stacks: 1 },
      ];
      const battle = makeBattleView({
        foes: [
          makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', element: 'wood' }),
          makeUnit({ instanceId: 'f1', side: 'foe', row: 'back', isActive: false, element: 'earth' }),
        ],
        recentEvents: [
          {
            id: 'sim_42_0',
            kind: 'hit',
            sourceId: 'a1',
            targetId: 'f0',
            value: 10,
            effectiveness: 'neutral',
            label: '10',
          },
          {
            id: 'sim_42_1',
            kind: 'hit',
            sourceId: 'a1',
            targetId: 'f1',
            value: 14,
            effectiveness: 'advantage',
            label: '14',
          },
          {
            id: 'sim_42_2',
            kind: 'weakness_add',
            sourceId: null,
            targetId: 'a1',
            value: 1,
            effectiveness: null,
            label: '烬 +1',
          },
        ],
      });
      scene.triggerFeedbackForStep(
        { ...runBase, tick: 42, phase: 'battle', lastEvents: simEvents },
        { ...scene.currentVm, phase: 'battle', battle },
        battle,
      );

      expect(flushSpy).toHaveBeenCalled();
      expect(elemSpy).toHaveBeenCalledTimes(1);
      expect(buffSpy).toHaveBeenCalledTimes(1);
      expect(buffSpy).toHaveBeenCalledWith({ statusId: 'ember', element: 'fire' });
      expect(battleEvSpy).not.toHaveBeenCalled();
      // Prove playBuffGainSfx was dispatched INSIDE flushDeferredAoeWaveSfx (after elemental priority 0)
      expect(callOrder).toEqual([
        'flush:begin',
        'playElementalCombatSfx',
        'playBuffGainSfx',
        'flush:end',
      ]);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 4. Hook 4 — Layered Boss Cues (Charge / Element Shift / Interrupt Payoff)
// =============================================================================

describe('Wave 2A [4] — Hook 4: layered boss charge, element shift & interrupt payoff cues', () => {
  it('layers playBossChargeSfx and playBossElementShiftSfx (using toElement) even when boss_phase_changed already played boss-gong', () => {
    const scene = createBootedScene();
    try {
      const cueSpy = vi.spyOn(scene.audio, 'playCue');
      const chargeSpy = vi.spyOn(scene.audio, 'playBossChargeSfx');
      const shiftSpy = vi.spyOn(scene.audio, 'playBossElementShiftSfx');
      const runBase = makeRunBase(2401);

      // (a) Combined boss_phase_changed + boss_element_shifted + boss_charge_started on Beat 1
      const beat1BossBattle = makeBossBattleView({
        recentEvents: [
          {
            id: 'sim_50_0',
            kind: 'hit',
            sourceId: 'boss_0',
            targetId: 'a0',
            value: 12,
            effectiveness: 'neutral',
            label: '12',
          },
          {
            id: 'sim_50_1',
            kind: 'hit',
            sourceId: 'a0',
            targetId: 'boss_0',
            value: 34,
            effectiveness: 'advantage',
            label: '34',
          },
        ],
      });
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 50,
          phase: 'battle',
          lastEvents: [
            {
              type: 'attack_resolved',
              actorUid: 'boss_0',
              targetUid: 'a0',
              skillId: 'corrode_spores',
              damage: 12,
              relation: 'neutral',
              isCrit: false,
              blockedByShield: 0,
            },
            {
              type: 'attack_resolved',
              actorUid: 'a0',
              targetUid: 'boss_0',
              skillId: 'echo_bell',
              damage: 34,
              relation: 'advantage',
              isCrit: false,
              blockedByShield: 0,
            },
            {
              type: 'boss_phase_changed',
              bossUid: 'boss_0',
              archetypeId: 'f5_abyss_fume',
              fromPhase: 1,
              toPhase: 2,
              shieldGained: 40,
              spdDelta: 6,
            },
            {
              type: 'boss_element_shifted',
              bossUid: 'boss_0',
              fromElement: 'water',
              toElement: 'wood',
              phase: 2,
            },
            {
              type: 'boss_charge_started',
              bossUid: 'boss_0',
              ultimateId: 'abyss_fume_cataclysm',
              element: 'wood',
              remainingTurns: 1,
              shieldGained: 52,
              interruptKinds: ['shield_break'],
            },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: beat1BossBattle },
        beat1BossBattle,
      );

      // Existing boss-gong fires ONCE (deduped across phase + shift + charge)
      const gongCalls = cueSpy.mock.calls.filter(([cue]) => cue === 'boss-gong');
      expect(gongCalls).toHaveLength(1);
      expect(gongCalls[0]?.[1]).toEqual({ delaySec: 0.2 });

      // Both layered boss cues STILL fire even though playedBossGong was already true!
      expect(shiftSpy).toHaveBeenCalledTimes(1);
      expect(shiftSpy).toHaveBeenCalledWith({ toElement: 'wood', delaySec: 0.2 });
      expect(chargeSpy).toHaveBeenCalledTimes(1);
      expect(chargeSpy).toHaveBeenCalledWith({ element: 'wood', delaySec: 0.2 });

      // (b) Standalone boss_charge_started with prototype-key element safely omits element
      cueSpy.mockClear();
      chargeSpy.mockClear();
      shiftSpy.mockClear();
      const beat0Battle = makeBossBattleView({ recentEvents: [] });
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 51,
          phase: 'battle',
          lastEvents: [
            {
              type: 'boss_charge_started',
              bossUid: 'boss_0',
              ultimateId: 'abyss_deluge',
              element: 'constructor' as unknown as 'water',
              remainingTurns: 1,
              shieldGained: 20,
              interruptKinds: ['shield_break'],
            },
            {
              type: 'boss_element_shifted',
              bossUid: 'boss_0',
              fromElement: 'water',
              toElement: '__proto__' as unknown as 'fire',
              phase: 2,
            },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: beat0Battle },
        beat0Battle,
      );
      expect(cueSpy).toHaveBeenCalledWith('boss-gong');
      expect(chargeSpy).toHaveBeenCalledTimes(1);
      expect(chargeSpy.mock.calls[0]?.[0]).toBeUndefined();
      expect(shiftSpy).toHaveBeenCalledTimes(1);
      expect(shiftSpy.mock.calls[0]?.[0]).toBeUndefined();
    } finally {
      scene.dispose();
    }
  });

  it('layers playBossInterruptPayoffSfx on BOTH shield-break interrupts (playedShieldBreakInStep=true) and weakness interrupts (playedShieldBreakInStep=false), while respecting gameover suppression', () => {
    const scene = createBootedScene();
    try {
      const cueSpy = vi.spyOn(scene.audio, 'playCue');
      const interruptSpy = vi.spyOn(scene.audio, 'playBossInterruptPayoffSfx');
      const chargeSpy = vi.spyOn(scene.audio, 'playBossChargeSfx');
      const shiftSpy = vi.spyOn(scene.audio, 'playBossElementShiftSfx');
      const runBase = makeRunBase(2402);

      // (a) Shield-break interrupt: recentEvents already emitted shield_break -> playedShieldBreakInStep=true
      const shieldBreakBattle = makeBossBattleView({
        recentEvents: [
          {
            id: 'sim_60_0',
            kind: 'hit',
            sourceId: 'boss_0',
            targetId: 'a0',
            value: 10,
            effectiveness: 'neutral',
            label: '10',
          },
          {
            id: 'sim_60_1',
            kind: 'hit',
            sourceId: 'a0',
            targetId: 'boss_0',
            value: 30,
            effectiveness: 'advantage',
            label: '30',
          },
          {
            id: 'sim_60_2',
            kind: 'shield_break',
            sourceId: null,
            targetId: 'boss_0',
            value: null,
            effectiveness: null,
            label: '破盾',
          },
        ],
      });
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 60,
          phase: 'battle',
          lastEvents: [
            {
              type: 'attack_resolved',
              actorUid: 'boss_0',
              targetUid: 'a0',
              skillId: 'corrode_spores',
              damage: 10,
              relation: 'neutral',
              isCrit: false,
              blockedByShield: 0,
            },
            {
              type: 'attack_resolved',
              actorUid: 'a0',
              targetUid: 'boss_0',
              skillId: 'echo_bell',
              damage: 30,
              relation: 'advantage',
              isCrit: false,
              blockedByShield: 0,
            },
            { type: 'shield_broken', targetUid: 'boss_0' },
            {
              type: 'boss_charge_interrupted',
              bossUid: 'boss_0',
              ultimateId: 'abyss_deluge',
              reason: 'shield_break',
              selfDamage: 18,
              weaknessApplied: 1,
              vulnerableApplied: 1,
            },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: shieldBreakBattle },
        shieldBreakBattle,
      );

      // shield-break cue came from playBattleEvent once (NOT duplicated in case 'boss_charge_interrupted')
      const shieldBreakCueCalls = cueSpy.mock.calls.filter(([cue]) => cue === 'shield-break');
      expect(shieldBreakCueCalls).toHaveLength(1);
      // playBossInterruptPayoffSfx STILL fired unconditionally with boss element & beat-1 delay!
      expect(interruptSpy).toHaveBeenCalledTimes(1);
      expect(interruptSpy).toHaveBeenCalledWith({ element: 'water', delaySec: 0.2 });

      // (b) Non-shield weakness interrupt (playedShieldBreakInStep=false) -> BOTH shield-break cue AND interrupt payoff fire!
      cueSpy.mockClear();
      interruptSpy.mockClear();
      const weaknessInterruptBattle = makeBossBattleView({
        foes: [
          makeUnit({
            instanceId: 'boss_0',
            side: 'foe',
            element: 'earth',
            isBoss: true,
          }),
        ],
        bossStage: makeBossStage({ archetypeId: 'f3_kiln', element: 'earth' }),
        recentEvents: [
          {
            id: 'sim_61_0',
            kind: 'weakness_add',
            sourceId: 'a0',
            targetId: 'boss_0',
            value: 2,
            effectiveness: null,
            label: '虚弱 +2',
          },
        ],
      });
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 61,
          phase: 'battle',
          lastEvents: [
            {
              type: 'boss_charge_interrupted',
              bossUid: 'boss_0',
              ultimateId: 'kiln_inferno',
              reason: 'min_weakness',
              selfDamage: 20,
              weaknessApplied: 0,
              vulnerableApplied: 2,
            },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: weaknessInterruptBattle },
        weaknessInterruptBattle,
      );
      expect(cueSpy).toHaveBeenCalledWith('shield-break', { element: 'earth' });
      expect(interruptSpy).toHaveBeenCalledTimes(1);
      expect(interruptSpy).toHaveBeenCalledWith({ element: 'earth' });

      // (c) Gameover suppresses all 3 layered boss cues
      interruptSpy.mockClear();
      chargeSpy.mockClear();
      shiftSpy.mockClear();
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 62,
          phase: 'gameover',
          battle: null,
          lastEvents: [
            {
              type: 'boss_charge_started',
              bossUid: 'boss_0',
              ultimateId: 'abyss_deluge',
              element: 'water',
              remainingTurns: 1,
              shieldGained: 20,
              interruptKinds: ['shield_break'],
            },
            {
              type: 'boss_element_shifted',
              bossUid: 'boss_0',
              fromElement: 'water',
              toElement: 'fire',
              phase: 2,
            },
            {
              type: 'boss_charge_interrupted',
              bossUid: 'boss_0',
              ultimateId: 'abyss_deluge',
              reason: 'shield_break',
              selfDamage: 12,
              weaknessApplied: 1,
              vulnerableApplied: 1,
            },
            { type: 'phase_changed', from: 'battle', to: 'gameover' },
          ],
        },
        { ...scene.currentVm, phase: 'gameover', battle: null },
        shieldBreakBattle,
      );
      expect(chargeSpy).not.toHaveBeenCalled();
      expect(shiftSpy).not.toHaveBeenCalled();
      expect(interruptSpy).not.toHaveBeenCalled();
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 5. Partial Audio Stubs & R74 Null/Malformed Input Resilience
// =============================================================================

describe('Wave 2A [5] — Partial audio stubs & R74 null/malformed input guards', () => {
  it('never throws when scene.audio is a minimal stub lacking all Wave 2A methods or when battle/event structures contain null/undefined fields', () => {
    const scene = createBootedScene();
    try {
      const origAudio = scene.audio;
      const runBase = makeRunBase(2501);
      scene.audio = {
        setReducedStimulus: () => {},
        playCue: () => true,
        playBattleEvent: () => true,
        playElementalCombatSfx: () => true,
        isMuted: () => false,
      } as unknown as NightcodexAudio;

      try {
        const prevBattle = makeBossBattleView({
          allies: [makeUnit({ instanceId: 'a0', element: 'metal', shield: 0 })],
        });
        const nextBattle = makeBossBattleView({
          allies: [makeUnit({ instanceId: 'a0', element: 'metal', shield: 15 })],
          recentEvents: [
            {
              id: 'sim_70_0',
              kind: 'weakness_add',
              sourceId: null,
              targetId: 'a0',
              value: 1,
              effectiveness: null,
              label: '烬 +1',
            },
          ],
        });

        expect(() => {
          scene.triggerFeedbackForStep(
            {
              ...runBase,
              tick: 70,
              floor: 5,
              maxFloors: 5,
              phase: 'battle',
              lastEvents: [
                { type: 'status_applied', targetUid: 'a0', statusId: 'ember', stacks: 1 },
                {
                  type: 'boss_charge_started',
                  bossUid: 'boss_0',
                  ultimateId: 'abyss_deluge',
                  element: 'water',
                  remainingTurns: 1,
                  shieldGained: 20,
                  interruptKinds: ['shield_break'],
                },
                {
                  type: 'boss_element_shifted',
                  bossUid: 'boss_0',
                  fromElement: 'water',
                  toElement: 'wood',
                  phase: 2,
                },
                {
                  type: 'boss_charge_interrupted',
                  bossUid: 'boss_0',
                  ultimateId: 'abyss_deluge',
                  reason: 'min_weakness',
                  selfDamage: 10,
                  weaknessApplied: 1,
                  vulnerableApplied: 1,
                },
                {
                  type: 'boss_defeated',
                  bossUid: 'boss_0',
                  archetypeId: 'f5_abyss_fume',
                  floor: 5,
                  finalPhase: 3,
                  outcome: 'slain',
                  partyHealAmount: 0,
                  relicRewardGranted: false,
                },
                { type: 'phase_changed', from: 'battle', to: 'victory' },
                { type: 'phase_changed', from: 'battle', to: 'gameover' },
              ],
            },
            { ...scene.currentVm, phase: 'battle', battle: nextBattle },
            prevBattle,
          );
        }).not.toThrow();

        // R74 malformed inputs: null recentEvents, null foe entry, non-string instanceId, NaN shield, undefined floor
        const malformedBattle = {
          ...makeBossBattleView(),
          allies: [
            null,
            {
              ...makeUnit({ instanceId: 'a_bad', shield: Number.NaN }),
              instanceId: undefined,
            },
            makeUnit({ instanceId: 'a_nan', shield: Number.NaN }),
          ],
          foes: [null],
          recentEvents: null,
        } as unknown as BattleView;

        expect(() => {
          scene.triggerFeedbackForStep(
            {
              ...runBase,
              tick: 71,
              phase: 'battle',
              lastEvents: [
                null,
                {
                  type: 'boss_defeated',
                  bossUid: 'boss_0',
                  archetypeId: 'f5_abyss_fume',
                  floor: undefined,
                  finalPhase: 2,
                  outcome: 'slain',
                  partyHealAmount: 10,
                  relicRewardGranted: false,
                },
                {
                  type: 'boss_charge_interrupted',
                  bossUid: 'boss_0',
                  ultimateId: 'abyss_deluge',
                  reason: 'shield_break',
                  selfDamage: 8,
                  weaknessApplied: 0,
                  vulnerableApplied: 1,
                },
              ] as unknown as readonly SimEvent[],
            },
            { ...scene.currentVm, phase: 'battle', battle: malformedBattle },
            undefined as unknown as BattleView | null,
          );
        }).not.toThrow();
      } finally {
        scene.audio = origAudio;
      }
    } finally {
      scene.dispose();
    }
  });

  it('never throws on completely empty {} scene.audio stub across combat triggerFeedbackForStep, teardownResources(false), and scene.dispose() without restoring origAudio (R5-B Fresh #2)', () => {
    const scene = createBootedScene();
    const runBase = makeRunBase(2502);
    // Replace audio with completely empty {} stub and NEVER restore origAudio
    scene.audio = {} as unknown as NightcodexAudio;

    const prevBattle = makeBossBattleView({
      allies: [makeUnit({ instanceId: 'a0', element: 'metal', shield: 0 })],
    });
    const nextBattle = makeBossBattleView({
      allies: [makeUnit({ instanceId: 'a0', element: 'metal', shield: 15 })],
      recentEvents: [
        {
          id: 'sim_72_0',
          kind: 'hit',
          sourceId: 'a0',
          targetId: 'boss_0',
          value: 20,
          effectiveness: 'advantage',
          label: '20',
        },
        {
          id: 'sim_72_1',
          kind: 'weakness_add',
          sourceId: 'a0',
          targetId: 'boss_0',
          value: 1,
          effectiveness: null,
          label: '弱点 +1',
        },
      ],
    });

    expect(() => {
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 72,
          floor: 5,
          maxFloors: 5,
          phase: 'battle',
          lastEvents: [
            {
              type: 'attack_resolved',
              actorUid: 'a0',
              targetUid: 'boss_0',
              skillId: 'echo_bell',
              damage: 20,
              relation: 'advantage',
              isCrit: false,
              blockedByShield: 0,
            },
            { type: 'unit_fainted', uid: 'boss_0', side: 'enemy' },
            {
              type: 'boss_phase_changed',
              bossUid: 'boss_0',
              archetypeId: 'f5_abyss_fume',
              fromPhase: 1,
              toPhase: 2,
              shieldGained: 20,
              spdDelta: 5,
            },
            {
              type: 'boss_charge_started',
              bossUid: 'boss_0',
              ultimateId: 'abyss_fume_cataclysm',
              element: 'water',
              remainingTurns: 1,
              shieldGained: 20,
              interruptKinds: ['shield_break'],
            },
            {
              type: 'boss_charge_interrupted',
              bossUid: 'boss_0',
              ultimateId: 'abyss_fume_cataclysm',
              reason: 'shield_break',
              selfDamage: 10,
              weaknessApplied: 1,
              vulnerableApplied: 1,
            },
            {
              type: 'boss_ultimate_unleashed',
              bossUid: 'boss_0',
              ultimateId: 'abyss_fume_cataclysm',
              element: 'water',
              totalDamage: 30,
              targetsHit: 1,
            },
            {
              type: 'boss_summoned',
              bossUid: 'boss_0',
              summonedUid: 'add_1',
              speciesId: 'corrode_moss',
              row: 'back',
              scaleBp: 10000,
            },
            {
              type: 'boss_element_shifted',
              bossUid: 'boss_0',
              fromElement: 'water',
              toElement: 'wood',
              phase: 2,
            },
            {
              type: 'boss_defeated',
              bossUid: 'boss_0',
              archetypeId: 'f5_abyss_fume',
              floor: 5,
              finalPhase: 3,
              outcome: 'slain',
              partyHealAmount: 0,
              relicRewardGranted: false,
            },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: nextBattle },
        prevBattle,
      );
    }).not.toThrow();

    expect(() => scene.teardownResources(false)).not.toThrow();
    expect(() => scene.dispose()).not.toThrow();
  });

  it('R6 #1 (P1 · AUD-F5) & R6 #7 (P3): live full->calm toggle reschedules cancelled delayed Wave 2A boss/final-victory cues at clamped calm delay without duplicates, and toggleMotionMode survives empty {} audio stub', () => {
    const scene = createBootedScene();
    try {
      const chargeSpy = vi.spyOn(scene.audio, 'playBossChargeSfx').mockReturnValue(true);
      const interruptSpy = vi.spyOn(scene.audio, 'playBossInterruptPayoffSfx').mockReturnValue(true);
      const shiftSpy = vi.spyOn(scene.audio, 'playBossElementShiftSfx').mockReturnValue(true);
      const ultElemSpy = vi.spyOn(scene.audio, 'playElementalCombatSfx').mockReturnValue(true);
      const victorySpy = vi.spyOn(scene.audio, 'playVictoryFanfare').mockReturnValue(true);
      const runBase = makeRunBase(4401);

      // 4-beat step guarantees maxStepMotionDelayMs / hitDelayMs / defeatDelayMs > 0.28s
      const multiBeatBattle = makeBattleView({
        foes: [
          makeUnit({
            instanceId: 'boss_0',
            speciesId: 'f5_abyss_fume',
            element: 'water',
            side: 'foe',
            hp: 40,
            maxHp: 200,
            isBoss: true,
          }),
        ],
        recentEvents: [
          { id: 'r6_1', kind: 'hit', sourceId: 'a0', targetId: 'boss_0', value: 10, effectiveness: 'neutral', label: '10' },
          { id: 'r6_2', kind: 'hit', sourceId: 'a1', targetId: 'boss_0', value: 15, effectiveness: 'neutral', label: '15' },
          { id: 'r6_3', kind: 'hit', sourceId: 'boss_0', targetId: 'a0', value: 10, effectiveness: 'neutral', label: '10' },
          { id: 'r6_4', kind: 'hit', sourceId: 'a0', targetId: 'boss_0', value: 25, effectiveness: 'advantage', label: '25' },
        ],
      });

      // Part A: delayed boss_charge_started + boss_charge_interrupted + boss_element_shifted + boss_ultimate_unleashed
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 80,
          floor: 5,
          maxFloors: 5,
          phase: 'battle',
          battle: null,
          lastEvents: [
            { type: 'attack_resolved', actorUid: 'boss_0', targetUid: 'a0', skillId: 'corrode_spores', damage: 10, relation: 'neutral', isCrit: false, blockedByShield: 0 },
            { type: 'attack_resolved', actorUid: 'a0', targetUid: 'boss_0', skillId: 'echo_bell', damage: 15, relation: 'neutral', isCrit: false, blockedByShield: 0 },
            { type: 'attack_resolved', actorUid: 'boss_0', targetUid: 'a0', skillId: 'abyss_fume_cataclysm', damage: 10, relation: 'neutral', isCrit: false, blockedByShield: 0 },
            { type: 'attack_resolved', actorUid: 'a0', targetUid: 'boss_0', skillId: 'echo_bell', damage: 25, relation: 'advantage', isCrit: false, blockedByShield: 0 },
            {
              type: 'boss_charge_started',
              bossUid: 'boss_0',
              ultimateId: 'abyss_fume_cataclysm',
              element: 'water',
              remainingTurns: 1,
              shieldGained: 20,
              interruptKinds: ['shield_break'],
            },
            {
              type: 'boss_charge_interrupted',
              bossUid: 'boss_0',
              ultimateId: 'abyss_fume_cataclysm',
              reason: 'shield_break',
              selfDamage: 12,
              weaknessApplied: 1,
              vulnerableApplied: 2,
            },
            {
              type: 'boss_ultimate_unleashed',
              bossUid: 'boss_0',
              ultimateId: 'abyss_fume_cataclysm',
              element: 'water',
              totalDamage: 10,
              targetsHit: 1,
            },
            {
              type: 'boss_element_shifted',
              bossUid: 'boss_0',
              fromElement: 'water',
              toElement: 'wood',
              phase: 2,
            },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: multiBeatBattle },
        multiBeatBattle,
      );

      // Clear initial full-motion scheduled calls, then toggle live full -> reduced
      chargeSpy.mockClear();
      interruptSpy.mockClear();
      shiftSpy.mockClear();
      ultElemSpy.mockClear();

      scene.storedMotionChoice = 'reduced';
      scene.syncMotionStimulusMode();

      expect(chargeSpy).toHaveBeenCalledTimes(1);
      expect(chargeSpy).toHaveBeenCalledWith({ element: 'water', delaySec: 0.16 });
      expect(interruptSpy).toHaveBeenCalledTimes(1);
      expect(interruptSpy).toHaveBeenCalledWith({ element: 'water', delaySec: 0.16 });
      expect(shiftSpy).toHaveBeenCalledTimes(1);
      expect(shiftSpy).toHaveBeenCalledWith({ toElement: 'wood', delaySec: 0.16 });
      expect(ultElemSpy).toHaveBeenCalledTimes(1);
      expect(ultElemSpy.mock.calls[0]![0]).toMatchObject({
        element: 'water',
        tier: 'ultimate',
        delaySec: 0.16,
      });

      // Repeated syncMotionStimulusMode() while already calm must NOT duplicate-replay
      chargeSpy.mockClear();
      interruptSpy.mockClear();
      shiftSpy.mockClear();
      ultElemSpy.mockClear();
      scene.syncMotionStimulusMode();
      expect(chargeSpy).not.toHaveBeenCalled();
      expect(interruptSpy).not.toHaveBeenCalled();
      expect(shiftSpy).not.toHaveBeenCalled();
      expect(ultElemSpy).not.toHaveBeenCalled();

      // Part B: Final-boss boss_defeated delayed playVictoryFanfare({ isFinalBoss: true }) reschedules cleanly on full -> reduced
      scene.storedMotionChoice = 'full';
      scene.syncMotionStimulusMode();
      scene.battleOutroView = multiBeatBattle;
      victorySpy.mockClear();
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 81,
          floor: 5,
          maxFloors: 5,
          phase: 'victory',
          battle: null,
          lastEvents: [
            { type: 'attack_resolved', actorUid: 'boss_0', targetUid: 'a0', skillId: 'corrode_spores', damage: 10, relation: 'neutral', isCrit: false, blockedByShield: 0 },
            { type: 'attack_resolved', actorUid: 'a0', targetUid: 'boss_0', skillId: 'echo_bell', damage: 15, relation: 'neutral', isCrit: false, blockedByShield: 0 },
            { type: 'attack_resolved', actorUid: 'boss_0', targetUid: 'a0', skillId: 'corrode_spores', damage: 10, relation: 'neutral', isCrit: false, blockedByShield: 0 },
            { type: 'attack_resolved', actorUid: 'a0', targetUid: 'boss_0', skillId: 'echo_bell', damage: 40, relation: 'advantage', isCrit: false, blockedByShield: 0 },
            { type: 'unit_fainted', uid: 'boss_0', side: 'enemy' },
            {
              type: 'boss_defeated',
              bossUid: 'boss_0',
              archetypeId: 'f5_abyss_fume',
              floor: 5,
              finalPhase: 3,
              outcome: 'slain',
              partyHealAmount: 0,
              relicRewardGranted: false,
            },
            { type: 'phase_changed', from: 'battle', to: 'victory' },
          ],
        },
        { ...scene.currentVm, phase: 'victory', battle: null },
        multiBeatBattle,
      );
      expect(victorySpy).toHaveBeenCalledTimes(1);
      expect((victorySpy.mock.calls[0]![0]?.delaySec ?? 0)).toBeGreaterThan(0.28);

      victorySpy.mockClear();
      scene.storedMotionChoice = 'reduced';
      scene.syncMotionStimulusMode();
      expect(victorySpy).toHaveBeenCalledTimes(1);
      expect(victorySpy).toHaveBeenCalledWith({ isFinalBoss: true, delaySec: 0.16 });

      // R6 #7: toggleMotionMode() with empty {} audio stub never throws
      scene.audio = {} as unknown as NightcodexAudio;
      expect(() => scene.toggleMotionMode()).not.toThrow();
    } finally {
      scene.dispose();
    }
  });

  it('28368ff6 P3 polish: clearPendingBossCeremonies unconditionally clears pendingDelayedBossAudio and already-calm syncMotionStimulusMode does not clamp remainingSec', () => {
    const scene = createBootedScene();
    try {
      const rescheduleSpy = vi.fn();
      // 1. Already calm (!enteredCalm) must NOT clamp pendingDelayedBossAudio[i].remainingSec
      scene.storedMotionChoice = 'reduced';
      scene.syncMotionStimulusMode();
      scene.pendingDelayedBossAudio.push({
        remainingSec: 0.5,
        rescheduleAudio: rescheduleSpy,
      });
      scene.syncMotionStimulusMode();
      expect(rescheduleSpy).not.toHaveBeenCalled();
      expect(scene.pendingDelayedBossAudio[0]?.remainingSec).toBeCloseTo(0.5, 5);

      // 2. clearPendingBossCeremonies({ preserveVictoryCeremonies: true }) still clears non-victory pendingDelayedBossAudio
      scene.clearPendingBossCeremonies({ preserveVictoryCeremonies: true });
      expect(scene.pendingDelayedBossAudio).toHaveLength(0);
    } finally {
      scene.dispose();
    }
  });

  it('R8 #1 (P1): Floor-5 boss_defeated and boss_charge_interrupted invoke 0.35 deep climax voice BEFORE 0.50 paired cue so AUD5-1 preserves full 0.35 deep ambience duck', () => {
    const scene = createBootedScene();
    try {
      const callOrder: string[] = [];
      vi.spyOn(scene.audio, 'playVictoryFanfare').mockImplementation(() => {
        callOrder.push('playVictoryFanfare');
        return true;
      });
      vi.spyOn(scene.audio, 'playBossInterruptPayoffSfx').mockImplementation(() => {
        callOrder.push('playBossInterruptPayoffSfx');
        return true;
      });
      vi.spyOn(scene.audio, 'playCue').mockImplementation((cue) => {
        callOrder.push(`playCue:${cue}`);
        return true;
      });
      const runBase = makeRunBase(8801);
      const bossBattle = makeBattleView({
        foes: [
          makeUnit({
            instanceId: 'boss_0',
            speciesId: 'f5_abyss_fume',
            element: 'water',
            side: 'foe',
            hp: 40,
            maxHp: 200,
            isBoss: true,
          }),
        ],
        recentEvents: [],
      });

      // 1. boss_charge_interrupted: playBossInterruptPayoffSfx (0.35 deep duck) MUST fire BEFORE playCue('shield-break') (0.50 duck)
      callOrder.length = 0;
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 90,
          floor: 5,
          maxFloors: 5,
          phase: 'battle',
          battle: null,
          lastEvents: [
            {
              type: 'boss_charge_interrupted',
              bossUid: 'boss_0',
              ultimateId: 'abyss_fume_cataclysm',
              reason: 'min_weakness',
              selfDamage: 12,
              weaknessApplied: 1,
              vulnerableApplied: 2,
            },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: bossBattle },
        bossBattle,
      );
      const payoffIdx = callOrder.indexOf('playBossInterruptPayoffSfx');
      const sbIdx = callOrder.indexOf('playCue:shield-break');
      expect(payoffIdx).toBeGreaterThanOrEqual(0);
      expect(sbIdx).toBeGreaterThanOrEqual(0);
      expect(payoffIdx).toBeLessThan(sbIdx);

      // 2. Floor-5 boss_defeated: playVictoryFanfare (0.35 deep duck) MUST fire BEFORE playCue('unlock-chime') (0.50 duck)
      callOrder.length = 0;
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 91,
          floor: 5,
          maxFloors: 5,
          phase: 'victory',
          battle: null,
          lastEvents: [
            {
              type: 'boss_defeated',
              bossUid: 'boss_0',
              archetypeId: 'f5_abyss_fume',
              floor: 5,
              finalPhase: 3,
              outcome: 'slain',
              partyHealAmount: 0,
              relicRewardGranted: false,
            },
            { type: 'phase_changed', from: 'battle', to: 'victory' },
          ],
        },
        { ...scene.currentVm, phase: 'victory', battle: null },
        bossBattle,
      );
      const fanfareIdx = callOrder.indexOf('playVictoryFanfare');
      const chimeIdx = callOrder.indexOf('playCue:unlock-chime');
      expect(fanfareIdx).toBeGreaterThanOrEqual(0);
      expect(chimeIdx).toBeGreaterThanOrEqual(0);
      expect(fanfareIdx).toBeLessThan(chimeIdx);
    } finally {
      scene.dispose();
    }
  });

  it('R9 #5 (P3): Tier-3 state.party.members speed fallback uses activeIndex lead speed for bench-ally shields so fast lead + slow bench ally still fires Beat-0 shield at 0ms', () => {
    const scene = createBootedScene();
    try {
      const shieldSpy = vi.spyOn(scene.audio, 'playShieldGainSfx').mockReturnValue(true);
      const runBase = makeRunBase(9501);
      const leadUnit = { ...runBase.party.members[0]!, uid: 'a0', spd: 18, statuses: [] };
      const benchUnit = { ...runBase.party.members[1]!, uid: 'a1', spd: 4, statuses: [] };
      const slowFoeState = {
        ...runBase.party.members[2]!,
        uid: 'f0',
        spd: 12,
        statuses: [],
      };

      // Strip turnOrder & spd from UnitViews so resolveUnitOrderRank MUST hit Tier-3 state.party.members / state.battle.enemies!
      const stripSpd = (u: UnitView): UnitView => {
        const copy = { ...u } as unknown as Record<string, unknown>;
        delete copy['spd'];
        return copy as unknown as UnitView;
      };
      const prevBattle = makeBattleView({
        turnOrder: undefined,
        allies: [
          stripSpd(makeUnit({ instanceId: 'a0', side: 'ally', row: 'front', isActive: true, shield: 0 })),
          stripSpd(makeUnit({ instanceId: 'a1', side: 'ally', row: 'back', isActive: false, element: 'earth', shield: 0 })),
        ],
        foes: [
          stripSpd(makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', isActive: true, shield: 0 })),
        ],
      });
      const nextBattle = makeBattleView({
        turnOrder: undefined,
        allies: [
          stripSpd(makeUnit({ instanceId: 'a0', side: 'ally', row: 'front', isActive: true, shield: 0 })),
          stripSpd(makeUnit({ instanceId: 'a1', side: 'ally', row: 'back', isActive: false, element: 'earth', shield: 16 })),
        ],
        foes: [
          stripSpd(makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', isActive: true, shield: 0 })),
        ],
        recentEvents: [
          { id: 'r9_5_foe_hit', kind: 'hit', sourceId: 'f0', targetId: 'a0', value: 10, effectiveness: 'neutral', label: '10' },
        ],
      });

      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 95,
          phase: 'battle',
          party: { ...runBase.party, activeIndex: 0, members: [leadUnit, benchUnit] },
          battle: {
            encounterId: 'enc_r9_5',
            awaitingAction: 'player',
            turn: 2,
            enemies: [slowFoeState as unknown as NonNullable<RunState['battle']>['enemies'][number]],
            enemyIntents: [],
            isBoss: false,
            enemyShieldBroken: false,
            enemyAdvantageHits: 0,
            enemyEnrageStacks: 0,
            skillCooldowns: {},
            pactAttempts: 0,
            maxPactAttempts: 3,
            pactTargetUid: 'f0',
            pactFactors: {
              weakness: 0,
              sameClanCount: 0,
              hostility: 0,
              chanceBp: 2500,
              breakdown: { baseBp: 2500, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 0 },
              bondCondition: null,
              conditionMet: true,
            },
            allowEvade: true,
          },
          lastEvents: [
            {
              type: 'attack_resolved',
              actorUid: 'f0',
              targetUid: 'a0',
              skillId: 'corrode_spores',
              damage: 10,
              relation: 'neutral',
              isCrit: false,
              blockedByShield: 0,
            },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: nextBattle },
        prevBattle,
      );

      // Lead a0 (spd 18) acted BEFORE foe f0 (spd 12) -> bench ally a1's Beat-0 shield MUST fire at 0ms (no delaySec)!
      expect(shieldSpy).toHaveBeenCalledTimes(1);
      expect(shieldSpy).toHaveBeenCalledWith({ element: 'earth' });
    } finally {
      scene.dispose();
    }
  });

  it('R9 #1 (P1 · F3 e2e): real NightcodexAudio deepens ambienceGain to base*0.35 through ExploreScene even when unit_fainted / bind_success / shield_break precede Floor-5 boss_defeated or boss_charge_interrupted', () => {
    const createTrackedAudio = (initialTimeSec: number) => {
      let currentTime = initialTimeSec;
      const gainNodes: Array<{
        gain: {
          value: number;
          ramps: Array<{ kind: 'set' | 'linear'; value: number; time: number }>;
        };
      }> = [];
      const makeParam = (initVal: number) => {
        const ramps: Array<{ kind: 'set' | 'linear'; value: number; time: number }> = [];
        return {
          value: initVal,
          ramps,
          setValueAtTime(v: number, t: number) {
            ramps.push({ kind: 'set', value: v, time: t });
            return this;
          },
          linearRampToValueAtTime(v: number, t: number) {
            ramps.push({ kind: 'linear', value: v, time: t });
            return this;
          },
          exponentialRampToValueAtTime(v: number, t: number) {
            ramps.push({ kind: 'linear', value: v, time: t });
            return this;
          },
          cancelScheduledValues(t: number) {
            for (let i = ramps.length - 1; i >= 0; i -= 1) {
              if (ramps[i]!.time >= t) ramps.splice(i, 1);
            }
            return this;
          },
        };
      };
      const fakeCtx = {
        state: 'running' as AudioContextState,
        sampleRate: 44100,
        get currentTime() {
          return currentTime;
        },
        destination: {},
        resume: () => Promise.resolve(),
        suspend: () => Promise.resolve(),
        close: () => Promise.resolve(),
        createGain: () => {
          const node = {
            gain: makeParam(1),
            connect() {
              return node;
            },
            disconnect() {},
          };
          gainNodes.push(node);
          return node;
        },
        createOscillator: () => {
          const node = {
            type: 'sine',
            frequency: makeParam(440),
            detune: makeParam(0),
            onended: null as (() => void) | null,
            connect() {
              return node;
            },
            disconnect() {},
            start() {},
            stop() {},
          };
          return node;
        },
        createBiquadFilter: () => {
          const node = {
            type: 'lowpass',
            frequency: makeParam(800),
            Q: makeParam(1),
            gain: makeParam(0),
            connect() {
              return node;
            },
            disconnect() {},
          };
          return node;
        },
        createBuffer: (_ch: number, len: number) => ({
          getChannelData: () => new Float32Array(len),
        }),
        createBufferSource: () => {
          const node = {
            buffer: null,
            loop: false,
            playbackRate: makeParam(1),
            onended: null as (() => void) | null,
            connect() {
              return node;
            },
            disconnect() {},
            start() {},
            stop() {},
          };
          return node;
        },
        createDynamicsCompressor: () => {
          const node = {
            threshold: makeParam(-14),
            knee: makeParam(18),
            ratio: makeParam(4),
            attack: makeParam(0.004),
            release: makeParam(0.14),
            connect() {
              return node;
            },
            disconnect() {},
          };
          return node;
        },
      };
      const audio = new NightcodexAudio({
        createContext: () => fakeCtx as unknown as AudioContext,
      });
      audio.unlock();
      // Bus creation order in ensureGraph: [0] sfxGain, [1] ambienceGain, [2] masterGain
      const ambienceGain = gainNodes[1]!;
      return {
        audio,
        ambienceGain,
        setTime(t: number) {
          currentTime = t;
        },
      };
    };

    const scene = createBootedScene();
    try {
      const tracked = createTrackedAudio(10.0);
      scene.audio.dispose();
      scene.audio = tracked.audio;

      const runBase = makeRunBase(9101);
      const bossBattle = makeBattleView({
        foes: [
          makeUnit({
            instanceId: 'boss_0',
            speciesId: 'f5_abyss_fume',
            element: 'water',
            side: 'foe',
            hp: 0,
            maxHp: 200,
            isBoss: true,
          }),
        ],
        recentEvents: [
          {
            id: 'r9_1_sb',
            kind: 'shield_break',
            sourceId: 'a0',
            targetId: 'boss_0',
            value: 0,
            effectiveness: 'advantage',
            label: '破盾',
          },
        ],
      });

      // 1. Shield-break + boss_charge_interrupted -> ambienceGain deepens all the way to 0.25 * 0.35 = 0.0875
      tracked.ambienceGain.gain.ramps.length = 0;
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 100,
          floor: 5,
          maxFloors: 5,
          phase: 'battle',
          battle: null,
          lastEvents: [
            {
              type: 'boss_charge_interrupted',
              bossUid: 'boss_0',
              ultimateId: 'abyss_fume_cataclysm',
              reason: 'shield_break',
              selfDamage: 12,
              weaknessApplied: 1,
              vulnerableApplied: 2,
            },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: bossBattle },
        bossBattle,
      );
      expect(
        tracked.ambienceGain.gain.ramps.some((r) => Math.abs(r.value - 0.25 * 0.35) < 1e-4),
      ).toBe(true);

      // 2. unit_fainted + Floor-5 boss_defeated (slain) -> ambienceGain deepens all the way to 0.25 * 0.35 = 0.0875
      tracked.setTime(14.0);
      tracked.ambienceGain.gain.ramps.length = 0;
      scene.battleOutroView = makeBattleView({
        foes: bossBattle.foes,
        recentEvents: [
          {
            id: 'r9_1_hit',
            kind: 'hit',
            sourceId: 'a0',
            targetId: 'boss_0',
            value: 99,
            effectiveness: 'advantage',
            label: '99',
          },
        ],
      });
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 101,
          floor: 5,
          maxFloors: 5,
          phase: 'victory',
          battle: null,
          lastEvents: [
            { type: 'unit_fainted', uid: 'boss_0', side: 'enemy' },
            {
              type: 'boss_defeated',
              bossUid: 'boss_0',
              archetypeId: 'f5_abyss_fume',
              floor: 5,
              finalPhase: 3,
              outcome: 'slain',
              partyHealAmount: 0,
              relicRewardGranted: false,
            },
            { type: 'phase_changed', from: 'battle', to: 'victory' },
          ],
        },
        { ...scene.currentVm, phase: 'victory', battle: null },
        bossBattle,
      );
      expect(
        tracked.ambienceGain.gain.ramps.some((r) => Math.abs(r.value - 0.25 * 0.35) < 1e-4),
      ).toBe(true);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// Feature C: Combat Evade / Miss Audio Wiring (playEvadeWhooshSfx)
// =============================================================================

describe('Feature C — Combat Evade / Miss Audio Wiring (playEvadeWhooshSfx)', () => {
  it('routes Beat-0 and Beat-1 miss events to playEvadeWhooshSfx with resolved element & beat-aligned delaySec without calling playBattleEvent', () => {
    const scene = createBootedScene();
    try {
      const evadeSpy = vi.spyOn(scene.audio, 'playEvadeWhooshSfx').mockReturnValue(true);
      const battleEvSpy = vi.spyOn(scene.audio, 'playBattleEvent').mockReturnValue(true);
      const elemSpy = vi.spyOn(scene.audio, 'playElementalCombatSfx').mockReturnValue(true);
      const vfxSpy = vi.spyOn(scene.vfx, 'trigger');
      const runBase = makeRunBase(14001);
      const catalog = buildSkillVfxCatalog(CONTENT_PACK.skills);
      const fireSkill = [...catalog.values()].find((p) => p.element === 'fire' && !p.isAoe);
      expect(fireSkill).toBeDefined();

      // 1. Beat-0 ally miss with fire skill -> playEvadeWhooshSfx({ element: 'fire' }), ZERO playBattleEvent, vfx still triggered
      const beat0MissBattle = makeBattleView({
        recentEvents: [
          {
            id: 'sim_20_0',
            kind: 'miss',
            sourceId: 'a0',
            targetId: 'f0',
            value: null,
            effectiveness: null,
            label: '未命中',
          },
        ],
      });
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 20,
          phase: 'battle',
          lastEvents: [
            {
              type: 'attack_missed',
              actorUid: 'a0',
              targetUid: 'f0',
              skillId: fireSkill!.skillId,
            },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: beat0MissBattle },
        beat0MissBattle,
      );
      expect(evadeSpy).toHaveBeenCalledTimes(1);
      expect(evadeSpy).toHaveBeenCalledWith({ element: 'fire' });
      expect(battleEvSpy).not.toHaveBeenCalled();
      expect(elemSpy).not.toHaveBeenCalled();
      expect(vfxSpy).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'sim_20_0', kind: 'miss' }),
        expect.objectContaining({ element: 'fire' }),
      );

      // 2. Beat-0 ally hit + Beat-1 foe counter-attack miss (wood foe) ->
      //    hit routes to playElementalCombatSfx, foe miss routes to playEvadeWhooshSfx({ element: 'wood', delaySec: 0.2 }), ZERO playBattleEvent
      evadeSpy.mockClear();
      battleEvSpy.mockClear();
      elemSpy.mockClear();
      vfxSpy.mockClear();
      const counterMissBattle = makeBattleView({
        recentEvents: [
          {
            id: 'sim_21_0',
            kind: 'hit',
            sourceId: 'a0',
            targetId: 'f0',
            value: 14,
            effectiveness: 'neutral',
            label: '14',
          },
          {
            id: 'sim_21_1',
            kind: 'miss',
            sourceId: 'f0',
            targetId: 'a0',
            value: null,
            effectiveness: null,
            label: '未命中',
          },
        ],
      });
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 21,
          phase: 'battle',
          lastEvents: [
            {
              type: 'attack_resolved',
              actorUid: 'a0',
              targetUid: 'f0',
              skillId: fireSkill!.skillId,
              damage: 14,
              relation: 'neutral',
              isCrit: false,
              blockedByShield: 0,
            },
            {
              type: 'attack_missed',
              actorUid: 'f0',
              targetUid: 'a0',
              skillId: 'unknown_basic',
            },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: counterMissBattle },
        counterMissBattle,
      );
      expect(elemSpy).toHaveBeenCalledTimes(1);
      expect(evadeSpy).toHaveBeenCalledTimes(1);
      expect(evadeSpy).toHaveBeenCalledWith({ element: 'wood', delaySec: 0.2 });
      expect(battleEvSpy).not.toHaveBeenCalled();

      // 3. Unknown source/target element miss calls playEvadeWhooshSfx() cleanly without element
      evadeSpy.mockClear();
      battleEvSpy.mockClear();
      const unlinkedMissBattle = makeBattleView({
        recentEvents: [
          {
            id: 'sim_22_0',
            kind: 'miss',
            sourceId: 'ghost_src',
            targetId: 'ghost_dst',
            value: null,
            effectiveness: null,
            label: '未命中',
          },
        ],
      });
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 22,
          phase: 'battle',
          lastEvents: [],
        },
        { ...scene.currentVm, phase: 'battle', battle: unlinkedMissBattle },
        unlinkedMissBattle,
      );
      expect(evadeSpy).toHaveBeenCalledTimes(1);
      expect(evadeSpy).toHaveBeenCalledWith();
      expect(battleEvSpy).not.toHaveBeenCalled();
    } finally {
      scene.dispose();
    }
  });

  it('defers and flushes miss playEvadeWhooshSfx cleanly in AoE/multi-hit beats, suppresses boss-ult child misses, and survives empty {} audio stubs', () => {
    const scene = createBootedScene();
    try {
      const runBase = makeRunBase(14002);
      const catalog = buildSkillVfxCatalog(CONTENT_PACK.skills);
      const multiHitAoeSkill = [...catalog.values()].find((p) => p.isAoe && p.isMultiHit);
      const aoeSkill = multiHitAoeSkill ?? [...catalog.values()].find((p) => p.isAoe);
      expect(aoeSkill).toBeDefined();

      // Ensure calm mode triggers deferred AoE beat queueing even if skill is single-hit AoE
      scene.reducedStimulus = true;
      const callOrder: string[] = [];
      const evadeSpy = vi
        .spyOn(scene.audio, 'playEvadeWhooshSfx')
        .mockImplementation((opts) => {
          callOrder.push(`evade:${opts?.element ?? 'none'}:${opts?.delaySec ?? 0}`);
          return true;
        });
      const elemSpy = vi
        .spyOn(scene.audio, 'playElementalCombatSfx')
        .mockImplementation((params) => {
          callOrder.push(`elem:${params.element}:${params.delaySec ?? 0}`);
          return true;
        });
      const battleEvSpy = vi.spyOn(scene.audio, 'playBattleEvent').mockReturnValue(true);

      const multiTargetBattle = makeBattleView({
        foes: [
          makeUnit({
            instanceId: 'f0',
            speciesId: 'corrode_moss',
            element: 'wood',
            side: 'foe',
            row: 'front',
            hp: 60,
            maxHp: 80,
          }),
          makeUnit({
            instanceId: 'f1',
            speciesId: 'corrode_salt',
            element: 'water',
            side: 'foe',
            row: 'back',
            hp: 80,
            maxHp: 80,
          }),
        ],
        recentEvents: [
          {
            id: 'sim_30_0',
            kind: 'hit',
            sourceId: 'a0',
            targetId: 'f0',
            value: 10,
            effectiveness: 'neutral',
            label: '10',
          },
          {
            id: 'sim_30_1',
            kind: 'crit',
            sourceId: 'a0',
            targetId: 'f0',
            value: 24,
            effectiveness: 'advantage',
            label: '24',
          },
          {
            id: 'sim_30_2',
            kind: 'miss',
            sourceId: 'a0',
            targetId: 'f1',
            value: null,
            effectiveness: null,
            label: '未命中',
          },
          {
            id: 'sim_30_3',
            kind: 'miss',
            sourceId: 'f1',
            targetId: 'a0',
            value: null,
            effectiveness: null,
            label: '未命中',
          },
        ],
      });

      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 30,
          phase: 'battle',
          lastEvents: [
            {
              type: 'attack_resolved',
              actorUid: 'a0',
              targetUid: 'f0',
              skillId: aoeSkill!.skillId,
              damage: 10,
              relation: 'neutral',
              isCrit: false,
              blockedByShield: 0,
            },
            {
              type: 'attack_resolved',
              actorUid: 'a0',
              targetUid: 'f0',
              skillId: aoeSkill!.skillId,
              damage: 24,
              relation: 'advantage',
              isCrit: true,
              blockedByShield: 0,
            },
            {
              type: 'attack_missed',
              actorUid: 'a0',
              targetUid: 'f1',
              skillId: aoeSkill!.skillId,
            },
            {
              type: 'attack_missed',
              actorUid: 'f1',
              targetUid: 'a0',
              skillId: 'unknown_counter',
            },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: multiTargetBattle },
        multiTargetBattle,
      );

      // Deferred Beat-0 AoE hit flushed BEFORE Beat-0 evade, and BOTH before Beat-1 counter evade (delaySec: 0.2)
      expect(elemSpy).toHaveBeenCalledTimes(1);
      expect(evadeSpy).toHaveBeenCalledTimes(2);
      expect(battleEvSpy).not.toHaveBeenCalled();
      expect(callOrder[0]).toMatch(/^elem:/);
      expect(callOrder[1]).toBe(`evade:${aoeSkill!.element}:0`);
      expect(callOrder[2]).toBe('evade:water:0.2');

      // Boss ultimate child attack_missed MUST be suppressed (no duplicate playEvadeWhooshSfx)
      evadeSpy.mockClear();
      elemSpy.mockClear();
      battleEvSpy.mockClear();
      const bossUltMissBattle = makeBattleView({
        foes: multiTargetBattle.foes,
        recentEvents: [
          {
            id: 'sim_31_0',
            kind: 'miss',
            sourceId: 'f0',
            targetId: 'a0',
            value: null,
            effectiveness: null,
            label: '未命中',
          },
        ],
      });
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 31,
          phase: 'battle',
          lastEvents: [
            {
              type: 'attack_missed',
              actorUid: 'f0',
              targetUid: 'a0',
              skillId: 'abyss_fume_cataclysm',
            },
            {
              type: 'boss_ultimate_unleashed',
              bossUid: 'f0',
              ultimateId: 'abyss_fume_cataclysm',
              element: 'water',
              totalDamage: 0,
              targetsHit: 0,
            },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: bossUltMissBattle },
        multiTargetBattle,
      );
      expect(evadeSpy).not.toHaveBeenCalled();
      expect(battleEvSpy).not.toHaveBeenCalled();
      expect(elemSpy).toHaveBeenCalledTimes(1);
      expect(elemSpy).toHaveBeenCalledWith(
        expect.objectContaining({ element: 'water', tier: 'ultimate' }),
      );

      // Empty {} stub on miss never throws
      scene.audio = {} as unknown as NightcodexAudio;
      expect(() => {
        scene.triggerFeedbackForStep(
          {
            ...runBase,
            tick: 32,
            phase: 'battle',
            lastEvents: [
              {
                type: 'attack_missed',
                actorUid: 'a0',
                targetUid: 'f0',
                skillId: aoeSkill!.skillId,
              },
            ],
          },
          { ...scene.currentVm, phase: 'battle', battle: multiTargetBattle },
          multiTargetBattle,
        );
      }).not.toThrow();
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// R100-Play-1 — ExploreScene boss_summoned Procedural Audio Layering & Calm Reschedule
// =============================================================================

describe('R100-Play-1 — ExploreScene boss_summoned procedural audio wiring (playBossSummonSfx)', () => {
  it('layers playBossSummonSfx alongside locked unit-swap on immediate & delayed boss_summoned, reschedules on live full->calm toggle, suppresses on gameover, and survives empty stubs', () => {
    const scene = createBootedScene();
    try {
      const cueSpy = vi.spyOn(scene.audio, 'playCue').mockReturnValue(true);
      const summonSpy = vi.spyOn(scene.audio, 'playBossSummonSfx').mockReturnValue(true);
      const runBase = makeRunBase(7201);

      const bossBattle = makeBattleView({
        foes: [
          makeUnit({
            instanceId: 'boss_0',
            speciesId: 'f5_abyss_fume',
            element: 'water',
            side: 'foe',
            hp: 120,
            maxHp: 200,
            isBoss: true,
          }),
        ],
        recentEvents: [],
      });

      // 1. Immediate Beat-0 boss_summoned (corrode_moss -> wood): BOTH unit-swap AND playBossSummonSfx({ element: 'wood' })
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 10,
          phase: 'battle',
          lastEvents: [
            {
              type: 'boss_summoned',
              bossUid: 'boss_0',
              summonedUid: 'add_0',
              speciesId: 'corrode_moss',
              row: 'back',
              scaleBp: 8000,
            },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: bossBattle },
        bossBattle,
      );
      expect(cueSpy).toHaveBeenCalledWith('unit-swap', { element: 'wood' });
      expect(summonSpy).toHaveBeenCalledTimes(1);
      expect(summonSpy).toHaveBeenCalledWith({ element: 'wood' });

      // 2. Immediate Beat-0 boss_summoned with unknown speciesId -> bare playCue('unit-swap') & bare playBossSummonSfx()
      cueSpy.mockClear();
      summonSpy.mockClear();
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 11,
          phase: 'battle',
          lastEvents: [
            {
              type: 'boss_summoned',
              bossUid: 'boss_0',
              summonedUid: 'add_unknown',
              speciesId: 'unknown_phantom_add',
              row: 'back',
              scaleBp: 8000,
            },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: bossBattle },
        bossBattle,
      );
      expect(cueSpy).toHaveBeenCalledWith('unit-swap');
      expect(summonSpy).toHaveBeenCalledTimes(1);
      expect(summonSpy).toHaveBeenCalledWith();

      // 3. Delayed multi-beat boss_summoned (> 0.28s) + live full->calm toggle reschedules BOTH playBossSummonSfx AND unit-swap
      cueSpy.mockClear();
      summonSpy.mockClear();
      const multiBeatBattle = makeBattleView({
        foes: bossBattle.foes,
        recentEvents: [
          { id: 'bs_1', kind: 'hit', sourceId: 'a0', targetId: 'boss_0', value: 10, effectiveness: 'neutral', label: '10' },
          { id: 'bs_2', kind: 'hit', sourceId: 'a1', targetId: 'boss_0', value: 12, effectiveness: 'neutral', label: '12' },
          { id: 'bs_3', kind: 'hit', sourceId: 'boss_0', targetId: 'a0', value: 10, effectiveness: 'neutral', label: '10' },
          { id: 'bs_4', kind: 'hit', sourceId: 'a0', targetId: 'boss_0', value: 18, effectiveness: 'advantage', label: '18' },
        ],
      });
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 12,
          phase: 'battle',
          lastEvents: [
            { type: 'attack_resolved', actorUid: 'a0', targetUid: 'boss_0', skillId: 'echo_bell', damage: 10, relation: 'neutral', isCrit: false, blockedByShield: 0 },
            { type: 'attack_resolved', actorUid: 'a1', targetUid: 'boss_0', skillId: 'echo_bell', damage: 12, relation: 'neutral', isCrit: false, blockedByShield: 0 },
            { type: 'attack_resolved', actorUid: 'boss_0', targetUid: 'a0', skillId: 'corrode_spores', damage: 10, relation: 'neutral', isCrit: false, blockedByShield: 0 },
            { type: 'attack_resolved', actorUid: 'a0', targetUid: 'boss_0', skillId: 'echo_bell', damage: 18, relation: 'advantage', isCrit: false, blockedByShield: 0 },
            {
              type: 'boss_summoned',
              bossUid: 'boss_0',
              summonedUid: 'add_delayed',
              speciesId: 'corrode_moss',
              row: 'back',
              scaleBp: 8000,
            },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: multiBeatBattle },
        bossBattle,
      );
      expect(summonSpy).toHaveBeenCalledTimes(1);
      const initialOpts = summonSpy.mock.calls[0]?.[0] as { element?: string; delaySec?: number } | undefined;
      expect(initialOpts?.element).toBe('wood');
      expect(initialOpts?.delaySec).toBeGreaterThan(0.28);

      // Flip full -> reduced mid-delay: must reschedule BOTH playBossSummonSfx and unit-swap at clamped 0.16s
      cueSpy.mockClear();
      summonSpy.mockClear();
      scene.storedMotionChoice = 'reduced';
      scene.syncMotionStimulusMode();
      expect(summonSpy).toHaveBeenCalledTimes(1);
      expect(summonSpy).toHaveBeenCalledWith({ element: 'wood', delaySec: 0.16 });
      expect(cueSpy).toHaveBeenCalledWith('unit-swap', { element: 'wood', delaySec: 0.16 });

      // Repeated syncMotionStimulusMode() while already calm must NOT duplicate-replay
      cueSpy.mockClear();
      summonSpy.mockClear();
      scene.syncMotionStimulusMode();
      expect(summonSpy).not.toHaveBeenCalled();
      expect(cueSpy).not.toHaveBeenCalled();

      // 4. Gameover suppresses playBossSummonSfx
      scene.storedMotionChoice = 'full';
      scene.syncMotionStimulusMode();
      cueSpy.mockClear();
      summonSpy.mockClear();
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 13,
          phase: 'gameover',
          lastEvents: [
            {
              type: 'boss_summoned',
              bossUid: 'boss_0',
              summonedUid: 'add_dead',
              speciesId: 'corrode_moss',
              row: 'back',
              scaleBp: 8000,
            },
          ],
        },
        { ...scene.currentVm, phase: 'gameover', battle: null },
        bossBattle,
      );
      expect(summonSpy).not.toHaveBeenCalled();

      // 5. Empty {} audio stub never throws
      scene.audio = {} as unknown as NightcodexAudio;
      expect(() => {
        scene.triggerFeedbackForStep(
          {
            ...runBase,
            tick: 14,
            phase: 'battle',
            lastEvents: [
              {
                type: 'boss_summoned',
                bossUid: 'boss_0',
                summonedUid: 'add_empty',
                speciesId: 'corrode_moss',
                row: 'back',
                scaleBp: 8000,
              },
            ],
          },
          { ...scene.currentVm, phase: 'battle', battle: bossBattle },
          bossBattle,
        );
      }).not.toThrow();
    } finally {
      scene.dispose();
    }
  });
});
