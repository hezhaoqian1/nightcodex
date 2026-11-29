import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { createRun, stateHash, step, type RunState } from '../src/sim/index';
import { drawDungeonViewport, disposeTileCaches } from '../src/render/tiles';
import {
  META_STORAGE_KEY,
  RUN_STORAGE_KEY,
  loadMetaSave,
  loadRunSave,
  saveMetaProgress,
  saveRunState,
  type StorageLike,
} from '../src/save/storage';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import { resolveExploreOnboardingHint } from '../src/scenes/sceneHelpers';
import { mountHud } from '../src/ui/hud';

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
  };
}

function writeTamperedRun(storage: StorageLike, state: RunState): void {
  const payload = {
    schemaVersion: 1,
    savedAt: 1_700_000_000_000,
    stateHash: stateHash(state),
    state,
  };
  storage.setItem(RUN_STORAGE_KEY, JSON.stringify(payload));
}

function stepIntoFirstBattle(
  seed: number,
  starterParty: readonly { readonly speciesId: string }[],
  targetEncounterPredicate?: (enc: RunState['dungeon']['encounters'][number]) => boolean,
): RunState {
  let state = createRun(seed, { starterParty, content: CONTENT_PACK });
  const { width, height, tiles } = state.dungeon;
  const targetEnc =
    (targetEncounterPredicate
      ? state.dungeon.encounters.find((e) => !e.resolved && targetEncounterPredicate(e))
      : undefined) ?? state.dungeon.encounters.find((e) => !e.resolved);
  if (!targetEnc) {
    throw new Error('No unresolved encounter on floor 1');
  }
  for (let i = 0; i < 120 && state.phase === 'explore'; i += 1) {
    const start = state.dungeon.playerPos;
    const matchedEnc = state.dungeon.encounters.find((e) => e.id === targetEnc.id && !e.resolved);
    const goal: { readonly x: number; readonly y: number } = matchedEnc ? matchedEnc.pos : targetEnc.pos;
    const sIdx = start.y * width + start.x;
    const gIdx = goal.y * width + goal.x;
    const prev = new Int32Array(width * height).fill(-1);
    const vis = new Uint8Array(width * height);
    const q = [sIdx];
    vis[sIdx] = 1;
    let head = 0;
    while (head < q.length) {
      const cur = q[head++]!;
      if (cur === gIdx) break;
      const cx = cur % width;
      const cy = Math.floor(cur / width);
      for (const [dx, dy] of [
        [0, -1],
        [1, 0],
        [0, 1],
        [-1, 0],
      ] as const) {
        const nx = cx + dx;
        const ny = cy + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const ni = ny * width + nx;
        if (vis[ni] || tiles[ni] === 'wall') continue;
        vis[ni] = 1;
        prev[ni] = cur;
        q.push(ni);
      }
    }
    let stepIdx = gIdx;
    while (prev[stepIdx] !== sIdx && prev[stepIdx] !== -1) {
      stepIdx = prev[stepIdx]!;
    }
    const nx = stepIdx % width;
    const ny = Math.floor(stepIdx / width);
    const dir =
      nx > start.x ? 'right' : nx < start.x ? 'left' : ny > start.y ? 'down' : ('up' as const);
    state = step(state, { type: 'move', dir }, CONTENT_PACK);
  }
  if (state.phase !== 'battle' || !state.battle) {
    throw new Error(`Expected battle phase, got ${state.phase}`);
  }
  return state;
}

class FakeEl {
  public readonly tagName: string;
  public readonly children: FakeEl[] = [];
  public parentNode: FakeEl | null = null;
  public parentElement: FakeEl | null = null;
  public readonly dataset: Record<string, string> = {};
  public readonly style: Record<string, string> = {};
  public textContent = '';
  public title = '';
  public hidden = false;
  public disabled = false;
  public tabIndex = 0;
  public width = 0;
  public height = 0;
  public readonly attrs = new Map<string, string>();
  public readonly listeners = new Map<string, Array<(ev: unknown) => void>>();
  private readonly classes = new Set<string>();

  get className(): string {
    return [...this.classes].join(' ');
  }
  set className(value: string) {
    this.classes.clear();
    for (const tok of String(value).split(/\s+/)) {
      if (tok) this.classes.add(tok);
    }
  }

  public readonly classList = {
    add: (...tokens: string[]) => {
      for (const t of tokens) if (t) this.classes.add(t);
    },
    remove: (...tokens: string[]) => {
      for (const t of tokens) this.classes.delete(t);
    },
    toggle: (token: string, force?: boolean) => {
      const next = force !== undefined ? force : !this.classes.has(token);
      if (next) this.classes.add(token);
      else this.classes.delete(token);
      return next;
    },
    contains: (token: string) => this.classes.has(token),
  };

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }
  appendChild(child: FakeEl): FakeEl {
    child.parentNode = this;
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  replaceChildren(...nodes: FakeEl[]): void {
    for (const c of this.children) {
      c.parentNode = null;
      c.parentElement = null;
    }
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }
  remove(): void {
    if (this.parentNode) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
      this.parentElement = null;
    }
  }
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  removeAttribute(k: string): void {
    this.attrs.delete(k);
  }
  focus(): void {}
  blur(): void {}
  getContext(): Record<string, unknown> {
    const noop = () => {};
    return {
      save: noop,
      restore: noop,
      setTransform: noop,
      translate: noop,
      scale: noop,
      rotate: noop,
      clearRect: noop,
      fillRect: noop,
      strokeRect: noop,
      rect: noop,
      roundRect: noop,
      beginPath: noop,
      closePath: noop,
      moveTo: noop,
      lineTo: noop,
      arc: noop,
      ellipse: noop,
      quadraticCurveTo: noop,
      bezierCurveTo: noop,
      fill: noop,
      stroke: noop,
      clip: noop,
      drawImage: noop,
      fillText: noop,
      strokeText: noop,
      measureText: () => ({ width: 32 }),
      setLineDash: noop,
      createRadialGradient: () => ({ addColorStop: noop }),
      createLinearGradient: () => ({ addColorStop: noop }),
    };
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, width: 120, height: 32, right: 120, bottom: 32 };
  }
  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }
  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type);
    if (!arr) return;
    const idx = arr.indexOf(fn);
    if (idx >= 0) arr.splice(idx, 1);
  }
  findAll(pred: (el: FakeEl) => boolean, out: FakeEl[] = []): FakeEl[] {
    if (pred(this)) out.push(this);
    for (const c of this.children) c.findAll(pred, out);
    return out;
  }
}

function createCountingCanvas2d() {
  let linearGrads = 0;
  let radialGrads = 0;
  let strokes = 0;
  const noop = () => {};
  const ctx = {
    save: noop,
    restore: noop,
    translate: noop,
    scale: noop,
    rotate: noop,
    clearRect: noop,
    fillRect: noop,
    strokeRect: noop,
    rect: noop,
    roundRect: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    arc: noop,
    ellipse: noop,
    quadraticCurveTo: noop,
    bezierCurveTo: noop,
    fill: noop,
    stroke: () => {
      strokes += 1;
    },
    clip: noop,
    drawImage: noop,
    fillText: noop,
    strokeText: noop,
    measureText: () => ({ width: 24 }),
    setLineDash: noop,
    createLinearGradient: () => {
      linearGrads += 1;
      return { addColorStop: noop };
    },
    createRadialGradient: () => {
      radialGrads += 1;
      return { addColorStop: noop };
    },
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    font: '12px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
  };
  return {
    ctx: ctx as unknown as CanvasRenderingContext2D,
    getCounts: () => ({ linearGrads, radialGrads, strokes }),
    reset: () => {
      linearGrads = 0;
      radialGrads = 0;
      strokes = 0;
    },
  };
}

describe('R11 deep quality audit fixes (3x P1 + 1x P2)', () => {
  // ---------------------------------------------------------------------------
  // [R11-P1-1] Back-row snipe enemyIntents MUST use 100% rowWeightBp (not 60%)
  //            matching actual effects.ts execution and Track C switchForecast lethalRisk
  // ---------------------------------------------------------------------------
  it('[R11-P1-1] back-row snipe enemyIntents match actual full-damage execution (zero 40% under-estimate) and flag Track C lethalRisk', () => {
    const starterParty = [
      { speciesId: 'corrode_moss' },
      { speciesId: 'seal_jade' },
      { speciesId: 'ember_candle' },
    ];
    // Find a battle containing an enemy with a damaging rowTarget='back' skill (e.g., echo_eave / echo_bell)
    const backSnipeSpecies = new Set(
      CONTENT_PACK.species
        .filter((sp) =>
          sp.skillIds.some((sid) => {
            const sk = CONTENT_PACK.skills.find((s) => s.id === sid);
            return (
              sk?.trigger === 'active' &&
              sk.rowTarget === 'back' &&
              sk.effects?.some((eff) => eff.kind === 'damage')
            );
          }),
        )
        .map((sp) => sp.id),
    );

    let battle: RunState | null = null;
    for (const seed of [11, 17, 23, 42, 101, 20261128]) {
      const candidate = stepIntoFirstBattle(seed, starterParty, (e) =>
        backSnipeSpecies.has(e.speciesId),
      );
      const backIntent = candidate.battle!.enemyIntents.find(
        (intent) => intent.targetRow === 'back' && intent.estimatedDamage > 0,
      );
      if (backIntent) {
        battle = candidate;
        break;
      }
    }
    expect(battle).not.toBeNull();
    const backIntent = battle!.battle!.enemyIntents.find(
      (intent) => intent.targetRow === 'back' && intent.estimatedDamage > 0,
    )!;
    const sniper = battle!.battle!.enemies.find((e) => e.uid === backIntent.actorUid)!;
    expect(sniper).toBeDefined();

    // Isolate the single back-row sniper and set back-row seal_jade HP to 1 below actual damage (e.g. estimatedDamage)
    // First execute one turn to measure exact non-crit damage dealt by this back-row snipe intent!
    const singleSniperBattle: RunState = {
      ...battle!,
      battle: {
        ...battle!.battle!,
        enemies: [sniper],
        enemyIntents: [backIntent],
        pactTargetUid: sniper.uid,
      },
    };
    const afterWait = step(
      singleSniperBattle,
      { type: 'use_skill', skillIndex: 2, targetIndex: 0 }, // corrode_moss uni_moss_dew (0 dmg, keeps sniper alive)
      CONTENT_PACK,
    );
    const sniperHits = afterWait.lastEvents.filter(
      (ev) =>
        ev.type === 'attack_resolved' &&
        ev.actorUid === sniper.uid &&
        ev.skillId === backIntent.skillId,
    );
    const actualDamage = sniperHits.reduce(
      (sum, ev) =>
        sum +
        (ev.type === 'attack_resolved'
          ? ev.damage + (ev.blockedByShield ?? 0)
          : 0),
      0,
    );
    const anyCrit = sniperHits.some((ev) => ev.type === 'attack_resolved' && ev.isCrit === true);
    expect(actualDamage).toBeGreaterThan(0);

    // Core invariant: enemyIntent.estimatedDamage MUST match actual non-crit full damage (NOT 40%-penalized 60%!)
    if (!anyCrit) {
      expect(backIntent.estimatedDamage).toBe(actualDamage);
    } else {
      expect(backIntent.estimatedDamage).toBeGreaterThanOrEqual(Math.floor((actualDamage * 10) / 16));
    }

    // Cascading Track C invariant: if back-row ally HP <= actualDamage - 1 with 0 shield,
    // switchForecast MUST report lethalRisk: true!
    const lethalTestState: RunState = {
      ...singleSniperBattle,
      party: {
        ...singleSniperBattle.party,
        members: singleSniperBattle.party.members.map((m, idx) =>
          idx === 1 ? { ...m, hp: Math.max(1, actualDamage - 1), shield: 0 } : m,
        ),
      },
    };
    const vm = projectRunStateToViewModel(lethalTestState, { content: CONTENT_PACK });
    const benchForecast = vm.battle!.allies[1]?.switchForecast;
    expect(benchForecast).toBeDefined();
    expect(benchForecast!.estimatedIncomingDamage).toBeGreaterThanOrEqual(actualDamage);
    expect(benchForecast!.lethalRisk).toBe(true);
  });

  // ---------------------------------------------------------------------------
  // [R11-P1-2] Static dungeon rendering MUST NOT allocate 170+ linear gradients per explore step
  // ---------------------------------------------------------------------------
  it('[R11-P1-2] caches local tile linear gradients per context (0 per-step steady-state linear gradient churn across 5 explore moves)', () => {
    disposeTileCaches();
    let state = createRun(101, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
    });
    const spy = createCountingCanvas2d();

    // Warmup frame 0 caches the ~10-12 static local-origin gradients on ctx
    const vm0 = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    drawDungeonViewport(spy.ctx, vm0.dungeon, 1280, 720, 0);
    const warmupGrads = spy.getCounts().linearGrads;
    expect(warmupGrads).toBeLessThanOrEqual(20);

    // Reset counter and perform 5 distinct explore steps (each produces a fresh immutable state.dungeon!)
    spy.reset();
    let movesTaken = 0;
    for (const dir of ['right', 'left', 'down', 'up', 'right', 'down', 'left', 'up'] as const) {
      if (movesTaken >= 5) break;
      const next = step(state, { type: 'move', dir }, CONTENT_PACK);
      if (next.phase !== 'explore') continue;
      if (
        next.dungeon.playerPos.x !== state.dungeon.playerPos.x ||
        next.dungeon.playerPos.y !== state.dungeon.playerPos.y
      ) {
        state = next;
        movesTaken += 1;
        const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
        drawDungeonViewport(spy.ctx, vm.dungeon, 1280, 720, movesTaken * 0.135);
      }
    }
    expect(movesTaken).toBeGreaterThanOrEqual(3);
    // Steady-state across multiple explore steps MUST allocate near-zero new linear gradients (vs 171-224 PER STEP before fix!)
    expect(spy.getCounts().linearGrads).toBeLessThanOrEqual(8);
    disposeTileCaches();
  });

  // ---------------------------------------------------------------------------
  // [R11-P1-3] Hardened save validation rejects cross-side UID collisions, own __proto__ keys,
  //            pactAttempts > maxPactAttempts, broken row invariants, visible && !explored, and invalid meta counters
  // ---------------------------------------------------------------------------
  it('[R11-P1-3] rejects cross-side UID collision, own __proto__/constructor keys, pactAttempts overflow, broken rows, visible && !explored, and invalid meta counters', () => {
    const base = createRun(20261128, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      content: CONTENT_PACK,
    });
    const battle = stepIntoFirstBattle(20261128, [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ]);

    // 1. Cross-side UID collision (enemy[0].uid === party.members[0].uid) -> MUST reject!
    const collidedUid = battle.party.members[0]!.uid;
    const s1 = createMemoryStorage();
    writeTamperedRun(s1, {
      ...battle,
      battle: {
        ...battle.battle!,
        enemies: battle.battle!.enemies.map((e, i) => (i === 0 ? { ...e, uid: collidedUid } : e)),
        enemyIntents: battle.battle!.enemyIntents.map((intent, i) =>
          i === 0 ? { ...intent, actorUid: collidedUid } : intent,
        ),
        pactTargetUid: collidedUid,
      },
    });
    expect(loadRunSave(s1).status).toBe('corrupted');

    // 2. Own '__proto__' key in meta save JSON & run save JSON -> MUST reject!
    const s2m = createMemoryStorage();
    saveMetaProgress(
      {
        codex: base.codex,
        unlockedRelicIds: [],
        bestFloor: 1,
        runsCompleted: 0,
        runsAttempted: 1,
      },
      s2m,
    );
    const rawMeta = s2m.getItem(META_STORAGE_KEY)!;
    const injectedMeta = rawMeta.replace(
      '"codex":{',
      '"codex":{"__proto__":{"polluted":true},',
    );
    s2m.setItem(META_STORAGE_KEY, injectedMeta);
    expect(loadMetaSave(s2m).status).toBe('corrupted');

    const s2r = createMemoryStorage();
    saveRunState(base, s2r);
    const rawRun = s2r.getItem(RUN_STORAGE_KEY)!;
    s2r.setItem(
      RUN_STORAGE_KEY,
      rawRun.replace('"stats":{', '"stats":{"constructor":{"polluted":true},'),
    );
    expect(loadRunSave(s2r).status).toBe('corrupted');

    // 3. battle.pactAttempts > battle.maxPactAttempts -> MUST reject!
    const s3 = createMemoryStorage();
    writeTamperedRun(s3, {
      ...battle,
      battle: { ...battle.battle!, pactAttempts: 5, maxPactAttempts: 2 },
    });
    expect(loadRunSave(s3).status).toBe('corrupted');

    // 4a. Zero living front-row enemies in battle -> MUST reject!
    const s4a = createMemoryStorage();
    writeTamperedRun(s4a, {
      ...battle,
      battle: {
        ...battle.battle!,
        enemies: battle.battle!.enemies.map((e) => ({ ...e, row: 'back' as const })),
      },
    });
    expect(loadRunSave(s4a).status).toBe('corrupted');

    // 4b. Multiple front-row allies OR back-row active ally in explore -> MUST reject!
    const s4b = createMemoryStorage();
    writeTamperedRun(s4b, {
      ...base,
      party: {
        ...base.party,
        members: base.party.members.map((m) => ({ ...m, row: 'front' as const })),
      },
    });
    expect(loadRunSave(s4b).status).toBe('corrupted');

    const s4c = createMemoryStorage();
    writeTamperedRun(s4c, {
      ...base,
      party: {
        ...base.party,
        members: base.party.members.map((m, i) =>
          i === base.party.activeIndex ? { ...m, row: 'back' as const } : m,
        ),
      },
    });
    expect(loadRunSave(s4c).status).toBe('corrupted');

    // 5. visible[i] === true && explored[i] === false -> MUST reject!
    const s5 = createMemoryStorage();
    const badVisible = [...base.dungeon.visible];
    const badExplored = [...base.dungeon.explored];
    badVisible[0] = true;
    badExplored[0] = false;
    writeTamperedRun(s5, {
      ...base,
      dungeon: { ...base.dungeon, visible: badVisible, explored: badExplored },
    });
    expect(loadRunSave(s5).status).toBe('corrupted');

    // 6. Meta runsCompleted > runsAttempted OR unbounded bestFloor -> MUST reject!
    const s6a = createMemoryStorage();
    s6a.setItem(
      META_STORAGE_KEY,
      JSON.stringify({
        schemaVersion: 1,
        savedAt: 1_700_000_000_000,
        codex: base.codex,
        unlockedRelicIds: [],
        bestFloor: 2,
        runsCompleted: 5,
        runsAttempted: 1,
      }),
    );
    expect(loadMetaSave(s6a).status).toBe('corrupted');

    const s6b = createMemoryStorage();
    s6b.setItem(
      META_STORAGE_KEY,
      JSON.stringify({
        schemaVersion: 1,
        savedAt: 1_700_000_000_000,
        codex: base.codex,
        unlockedRelicIds: [],
        bestFloor: 999_999_999,
        runsCompleted: 0,
        runsAttempted: 1,
      }),
    );
    expect(loadMetaSave(s6b).status).toBe('corrupted');

    // Legitimate mid-run meta (bestFloor > 0 while runsAttempted === 0 before run ends) MUST STILL PASS!
    const s6ok = createMemoryStorage();
    s6ok.setItem(
      META_STORAGE_KEY,
      JSON.stringify({
        schemaVersion: 1,
        savedAt: 1_700_000_000_000,
        codex: base.codex,
        unlockedRelicIds: [],
        bestFloor: 3,
        runsCompleted: 0,
        runsAttempted: 0,
      }),
    );
    expect(loadMetaSave(s6ok).status).toBe('ok');
  });

  // ---------------------------------------------------------------------------
  // [R11-P2-4] Empty-party defensive guards in battle coach & HUD [P] pact button
  // ---------------------------------------------------------------------------
  it('[R11-P2-4] returns null battle onboarding hint and disables HUD [P] when party.members is empty', () => {
    const battle = stepIntoFirstBattle(20261128, [{ speciesId: 'echo_eave' }]);
    const emptyPartyBattle: RunState = {
      ...battle,
      party: { ...battle.party, activeIndex: 0, members: [] },
    };
    const vm = projectRunStateToViewModel(emptyPartyBattle, { content: CONTENT_PACK });

    // 1. Onboarding coach MUST NOT emit highlightAction: 'skill0' on empty party
    const hint = resolveExploreOnboardingHint(emptyPartyBattle, vm, 0, false, CONTENT_PACK);
    expect(hint).toBeNull();

    // 2. HUD MUST disable [P] when battle.allies is empty
    const origWindow = (globalThis as Record<string, unknown>).window;
    const origDocument = (globalThis as Record<string, unknown>).document;
    const fakeDoc = {
      activeElement: null as FakeEl | null,
      createElement: (tag: string) => new FakeEl(tag),
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    const fakeWin = {
      location: { search: '?fresh=1' },
      localStorage: createMemoryStorage(),
      innerWidth: 1280,
      innerHeight: 720,
      devicePixelRatio: 1,
      matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
      addEventListener: () => {},
      removeEventListener: () => {},
      requestAnimationFrame: () => 1,
      cancelAnimationFrame: () => {},
    };
    (globalThis as Record<string, unknown>).window = fakeWin;
    (globalThis as Record<string, unknown>).document = fakeDoc;
    const host = new FakeEl('div');
    const hud = mountHud(host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onAttemptPact: () => {},
    });
    try {
      hud.update(vm, { isPreview: false });
      const pactBtn = host.findAll((el) => el.className.includes('nc-battle-action-btn--pact'))[0];
      expect(pactBtn).toBeDefined();
      expect(pactBtn!.disabled).toBe(true);
    } finally {
      hud.destroy();
      (globalThis as Record<string, unknown>).window = origWindow;
      (globalThis as Record<string, unknown>).document = origDocument;
    }
  });
});
