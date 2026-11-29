import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { createRun, step, type CreatureInstance, type RunState } from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import {
  disposeTileCaches,
  drawDungeonViewport,
  type DungeonRenderCell,
  type DungeonRenderView,
} from '../src/render/tiles';
import { mountCodexModal } from '../src/ui/codexModal';
import type { CodexView } from '../src/ui/viewModel';

// ============================================================================
// Helper: Enter a real battle cleanly via step()
// ============================================================================
function startRealBattle(
  seed: number,
  starterParty: readonly { readonly speciesId: string }[],
): RunState {
  let state = createRun(seed, { starterParty, content: CONTENT_PACK });
  const dirs = [
    { dir: 'up' as const, dx: 0, dy: -1 },
    { dir: 'down' as const, dx: 0, dy: 1 },
    { dir: 'left' as const, dx: -1, dy: 0 },
    { dir: 'right' as const, dx: 1, dy: 0 },
  ];
  for (let steps = 0; steps < 80 && state.phase !== 'battle'; steps += 1) {
    const { width, height, tiles, playerPos, encounters } = state.dungeon;
    const targets = new Set(
      encounters.filter((e) => !e.resolved).map((e) => `${e.pos.x},${e.pos.y}`),
    );
    const visited = new Set<string>([`${playerPos.x},${playerPos.y}`]);
    const queue: Array<{
      x: number;
      y: number;
      firstDir: 'up' | 'down' | 'left' | 'right' | null;
    }> = [{ x: playerPos.x, y: playerPos.y, firstDir: null }];
    let chosenDir: 'up' | 'down' | 'left' | 'right' | null = null;
    while (queue.length > 0 && chosenDir === null) {
      const cur = queue.shift()!;
      for (const d of dirs) {
        const nx = cur.x + d.dx;
        const ny = cur.y + d.dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const key = `${nx},${ny}`;
        if (visited.has(key) || tiles[ny * width + nx] === 'wall') continue;
        visited.add(key);
        const firstDir = cur.firstDir ?? d.dir;
        if (targets.has(key)) {
          chosenDir = firstDir;
          break;
        }
        queue.push({ x: nx, y: ny, firstDir });
      }
    }
    if (chosenDir === null) break;
    state = step(state, { type: 'move', dir: chosenDir }, CONTENT_PACK);
  }
  if (state.phase !== 'battle' || !state.battle) {
    throw new Error('Failed to enter battle');
  }
  return state;
}

describe('R12 deep quality audit fixes (P1 switch EOT lethal blind spot, P2 tiles cache ref refresh, P2 codexModal closed reflow & rAF)', () => {
  // --------------------------------------------------------------------------
  // BUG #1 (P1): Bench switchForecast misses enemy stored pending_echo & bench corrode EOT
  // --------------------------------------------------------------------------
  it('R12-P1-1a: flags switch lethalRisk & damage when surviving enemy stored pending_echo discharges onto switched-in bench ally', () => {
    const base = startRealBattle(42, [
      { speciesId: 'seal_stele' },
      { speciesId: 'seal_vermilion' },
    ]);
    const active = base.party.members[0]!;
    const bench = base.party.members[1]!;
    const foe0 = base.battle!.enemies[0]!;

    // Scenario A: Faster enemy attacks outgoing active (0 direct damage to bench),
    // but holds stored pending_echo: 2 (e.g. from echo_chime on_enter).
    // Switching to 1-HP bench ally leaves bench in active slot at EOT -> echo_discharge KOs bench!
    const state: RunState = {
      ...base,
      party: {
        ...base.party,
        activeIndex: 0,
        members: [
          {
            ...active,
            hp: 90,
            maxHp: 90,
            shield: 0,
            spd: 5,
            row: 'front',
            statuses: [],
          },
          {
            ...bench,
            hp: 2,
            maxHp: 40,
            shield: 0,
            spd: 12,
            row: 'back',
            statuses: [],
          },
        ],
      },
      battle: {
        ...base.battle!,
        enemies: [
          {
            ...foe0,
            speciesId: 'echo_chime',
            hp: 50,
            maxHp: 50,
            shield: 0,
            spd: 25,
            row: 'front',
            statuses: [{ id: 'pending_echo', stacks: 2, duration: 1 }],
          },
        ],
        enemyIntents: [
          {
            actorUid: foe0.uid,
            skillId: 'uni_stone_step',
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: 8,
          },
        ],
        pactTargetUid: foe0.uid,
      },
    };

    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    const benchFc = vm.party[1]?.switchForecast;
    expect(benchFc).toBeDefined();
    expect(benchFc?.estimatedIncomingDamage).toBe(2);
    expect(benchFc?.estimatedNetDamage).toBe(2);
    expect(benchFc?.lethalRisk).toBe(true);
    expect(benchFc?.highRisk).toBe(true);
    expect(benchFc?.badgeLabel).toBe('危·致死');
    expect(benchFc?.badgeTone).toBe('lethal');
    expect(benchFc?.tooltip).toContain('余响');

    // Verify real sim execution agrees: switching in bench results in EOT echo_discharge KO!
    const after = step(state, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(after.party.members[1]?.hp).toBe(0);
    expect(
      after.lastEvents.some(
        (ev) => ev.type === 'unit_fainted' && ev.uid === bench.uid,
      ),
    ).toBe(true);

    // If enemy dies to its own corrode DoT before discharging pending_echo, bench takes 0 echo!
    const enemyDiesToCorrodeState: RunState = {
      ...state,
      battle: {
        ...state.battle!,
        enemies: [
          {
            ...state.battle!.enemies[0]!,
            hp: 3, // enemy corrode 1 stack -> 3 dmg -> faints before dischargePendingEcho
            shield: 0,
            statuses: [
              { id: 'corrode', stacks: 1, duration: 2 },
              { id: 'pending_echo', stacks: 10, duration: 1 },
            ],
          },
        ],
      },
    };
    const safeVm = projectRunStateToViewModel(enemyDiesToCorrodeState, { content: CONTENT_PACK });
    expect(safeVm.party[1]?.switchForecast?.estimatedIncomingDamage).toBe(0);
    expect(safeVm.party[1]?.switchForecast?.lethalRisk).toBe(false);
  });

  it('R12-P1-1b: combines post-switch direct strike + bench pre-existing corrode EOT (with shield absorption) to catch dual-blind-spot lethal switches', () => {
    const base = startRealBattle(42, [
      { speciesId: 'echo_eave' },
      { speciesId: 'seal_vermilion' },
    ]);
    const active = base.party.members[0]!;
    const bench = base.party.members[1]!;
    const foe0 = base.battle!.enemies[0]!;

    // Active (spd 30) switches to bench (hp 12, shield 0, corrode 4 -> EOT 9)
    // before slower foe (spd 10) strikes for 7 direct damage (neutral earth vs water -> 7).
    // Direct alone (7 < 12) isn't lethal; corrode alone (9 < 12) isn't lethal; combined (16 >= 12) IS lethal!
    const state: RunState = {
      ...base,
      party: {
        ...base.party,
        activeIndex: 0,
        members: [
          {
            ...active,
            element: 'earth',
            hp: 80,
            maxHp: 80,
            shield: 0,
            spd: 30,
            row: 'front',
            statuses: [],
          },
          {
            ...bench,
            element: 'earth',
            hp: 12,
            maxHp: 50,
            shield: 0,
            spd: 12,
            row: 'back',
            statuses: [{ id: 'corrode', stacks: 4, duration: 3 }],
          },
        ],
      },
      battle: {
        ...base.battle!,
        enemies: [
          {
            ...foe0,
            element: 'fire',
            hp: 60,
            maxHp: 60,
            shield: 0,
            spd: 10,
            row: 'front',
            statuses: [],
          },
        ],
        enemyIntents: [
          {
            actorUid: foe0.uid,
            skillId: 'uni_stone_step', // earth skill: neutral vs active (earth) and neutral vs bench (earth)
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: 7,
          },
        ],
        pactTargetUid: foe0.uid,
      },
    };

    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    const benchFc = vm.party[1]?.switchForecast;
    expect(benchFc).toBeDefined();
    // R13 P1-2C real step() parity: bench corrode 4 shreds DEF (10 -> 4), rescaling uni_stone_step 7 -> 8 (+ 9 EOT corrode = 17)
    expect(benchFc?.estimatedIncomingDamage).toBe(17);
    expect(benchFc?.estimatedNetDamage).toBe(17);
    expect(benchFc?.lethalRisk).toBe(true);
    expect(benchFc?.badgeLabel).toBe('危·致死');
    expect(benchFc?.badgeTone).toBe('lethal');
    expect(benchFc?.tooltip).toContain('侵蚀');

    // Shield absorbs across direct + corrode EOT: with shield 10 -> net = 17 - 10 = 7 < 12 (non-lethal!)
    const shieldedState: RunState = {
      ...state,
      party: {
        ...state.party,
        members: [
          state.party.members[0]!,
          { ...state.party.members[1]!, shield: 10 },
        ],
      },
    };
    const shieldedVm = projectRunStateToViewModel(shieldedState, { content: CONTENT_PACK });
    // R13 P1-2C real step() parity: 8 direct (corrode DEF shred) + 9 corrode = 17; shield 10 -> net 7
    expect(shieldedVm.party[1]?.switchForecast?.estimatedIncomingDamage).toBe(17);
    expect(shieldedVm.party[1]?.switchForecast?.estimatedNetDamage).toBe(7);
    expect(shieldedVm.party[1]?.switchForecast?.lethalRisk).toBe(false);

    // Forced switch (active already fainted) runs 0 turns -> no EOT tick -> damage stays 0
    const forcedState: RunState = {
      ...state,
      party: {
        ...state.party,
        members: [
          { ...state.party.members[0]!, hp: 0 },
          state.party.members[1]!,
        ],
      },
    };
    const forcedVm = projectRunStateToViewModel(forcedState, { content: CONTENT_PACK });
    expect(forcedVm.party[1]?.switchForecast?.isForcedSwitch).toBe(true);
    expect(forcedVm.party[1]?.switchForecast?.estimatedIncomingDamage).toBe(0);
    expect(forcedVm.party[1]?.switchForecast?.lethalRisk).toBe(false);

    // If a DIFFERENT bench ally auto-promotes when faster enemy KOs active,
    // enemy pending_echo hits that promoted ally (not bench[2]).
    const threeParty = startRealBattle(42, [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'seal_vermilion' },
    ]);
    const p0: CreatureInstance = {
      ...threeParty.party.members[0]!,
      hp: 5,
      maxHp: 80,
      shield: 0,
      spd: 5,
      row: 'front',
      statuses: [],
    };
    const p1: CreatureInstance = {
      ...threeParty.party.members[1]!,
      hp: 80,
      maxHp: 80,
      shield: 0,
      spd: 12,
      row: 'back',
      statuses: [],
    };
    const p2: CreatureInstance = {
      ...threeParty.party.members[2]!,
      hp: 2,
      maxHp: 50,
      shield: 0,
      spd: 12,
      row: 'back',
      statuses: [],
    };
    const f0 = threeParty.battle!.enemies[0]!;
    const otherAutoPromoState: RunState = {
      ...threeParty,
      party: { ...threeParty.party, activeIndex: 0, members: [p0, p1, p2] },
      battle: {
        ...threeParty.battle!,
        enemies: [
          {
            ...f0,
            hp: 50,
            maxHp: 50,
            shield: 0,
            spd: 30,
            row: 'front',
            statuses: [{ id: 'pending_echo', stacks: 5, duration: 1 }],
          },
        ],
        enemyIntents: [
          {
            actorUid: f0.uid,
            skillId: 'uni_stone_step',
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: 20, // KOs p0 -> p1 auto-promotes to active -> switch to p2 is skipped
          },
        ],
        pactTargetUid: f0.uid,
      },
    };
    const promoVm = projectRunStateToViewModel(otherAutoPromoState, { content: CONTENT_PACK });
    expect(promoVm.party[2]?.switchForecast?.estimatedIncomingDamage).toBe(0);
    expect(promoVm.party[2]?.switchForecast?.lethalRisk).toBe(false);
    // Meanwhile p1 (which DOES auto-promote to active) DOES receive pending_echo 5!
    expect(promoVm.party[1]?.switchForecast?.estimatedIncomingDamage).toBe(5);
  });

  // --------------------------------------------------------------------------
  // BUG #2 (P2): tiles.ts static cache hit must refresh cachedStaticDungeon.dungeon
  // --------------------------------------------------------------------------
  it('R12-P2-2: updates cachedStaticDungeon.dungeon on static-signature cache hit so repeated frames do O(1) zero cell scans', () => {
    const g = globalThis as Record<string, unknown>;
    const savedDoc = g.document;
    const makeMockCtx = (): CanvasRenderingContext2D => {
      const noop = () => {};
      return {
        save: noop,
        restore: noop,
        translate: noop,
        scale: noop,
        beginPath: noop,
        closePath: noop,
        moveTo: noop,
        lineTo: noop,
        arc: noop,
        ellipse: noop,
        quadraticCurveTo: noop,
        rect: noop,
        roundRect: noop,
        fill: noop,
        stroke: noop,
        fillRect: noop,
        strokeRect: noop,
        clearRect: noop,
        clip: noop,
        setLineDash: noop,
        drawImage: noop,
        createLinearGradient: () => ({ addColorStop: noop }) as unknown as CanvasGradient,
        createRadialGradient: () => ({ addColorStop: noop }) as unknown as CanvasGradient,
      } as unknown as CanvasRenderingContext2D;
    };

    g.document = {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => makeMockCtx(),
      }),
    };

    try {
      disposeTileCaches();
      const width = 20;
      const height = 16;
      const buildDungeon = (playerX: number): { view: DungeonRenderView; getReads: () => number; resetReads: () => void } => {
        const rawCells: DungeonRenderCell[] = [];
        for (let y = 0; y < height; y += 1) {
          for (let x = 0; x < width; x += 1) {
            const wall = x === 0 || y === 0 || x === width - 1 || y === height - 1;
            rawCells.push({
              x,
              y,
              walkable: !wall,
              fog: 'visible',
              marker: 'none',
              hasLantern: x === 5 && y === 5,
            });
          }
        }
        let reads = 0;
        const proxiedCells = new Proxy(rawCells, {
          get(target, prop, receiver) {
            if (typeof prop === 'string' && /^\d+$/.test(prop)) {
              reads += 1;
            }
            return Reflect.get(target, prop, receiver);
          },
        });
        return {
          view: {
            width,
            height,
            cells: proxiedCells,
            playerX,
            playerY: 5,
          },
          getReads: () => reads,
          resetReads: () => {
            reads = 0;
          },
        };
      };

      const ctx = makeMockCtx();
      const d1 = buildDungeon(4);
      const d2 = buildDungeon(5); // new ref, same static tiles/fog (player shifted 1 tile)

      // Frame 1: cold build on d1
      drawDungeonViewport(ctx, d1.view, 960, 640, 0.1);
      d1.resetReads();
      // Frame 2: same d1 ref -> O(1) hit, 0 cell reads
      drawDungeonViewport(ctx, d1.view, 960, 640, 0.2);
      expect(d1.getReads()).toBe(0);

      // Frame 3: new ref d2 with identical static content -> 1 signature scan (320 reads) & cache hit
      drawDungeonViewport(ctx, d2.view, 960, 640, 0.3);
      expect(d2.getReads()).toBe(width * height);
      d2.resetReads();

      // Frame 4 & 5: SAME d2 ref -> MUST be O(1) hit with 0 cell reads (previously scanned 320 cells every frame!)
      drawDungeonViewport(ctx, d2.view, 960, 640, 0.4);
      drawDungeonViewport(ctx, d2.view, 960, 640, 0.5);
      expect(d2.getReads()).toBe(0);
    } finally {
      disposeTileCaches();
      if (savedDoc === undefined) delete g.document;
      else g.document = savedDoc;
    }
  });

  // --------------------------------------------------------------------------
  // BUG #3 (P2): codexModal skips closed resize reflow, cancels rAF on close, passive scroll
  // --------------------------------------------------------------------------
  it('R12-P2-3: codexModal avoids hidden-pane layout reflow on resize, cancels pending rAF in close(), and binds passive scroll', () => {
    const g = globalThis as Record<string, unknown>;
    const saved = {
      document: g.document,
      window: g.window,
      HTMLElement: g.HTMLElement,
      HTMLButtonElement: g.HTMLButtonElement,
      HTMLInputElement: g.HTMLInputElement,
      Node: g.Node,
    };

    let layoutReads = 0;
    let nextRafId = 1;
    const pendingRafs = new Map<number, () => void>();
    const cancelledRafIds: number[] = [];
    const windowListeners = new Map<string, Set<(...args: unknown[]) => void>>();
    const scrollListenerOptions: unknown[] = [];

    class FakeNode {
      public readonly children: FakeNode[] = [];
      public parentNode: FakeNode | null = null;
      public isConnected = true;
      public contains(other: unknown): boolean {
        if (other === this) return true;
        return this.children.some((c) => c.contains(other));
      }
      public appendChild<T extends FakeNode>(child: T): T {
        child.parentNode = this;
        this.children.push(child);
        return child;
      }
      public replaceChildren(...nodes: FakeNode[]): void {
        this.children.length = 0;
        for (const n of nodes) this.appendChild(n);
      }
      public remove(): void {
        this.isConnected = false;
      }
    }

    class FakeElement extends FakeNode {
      public readonly tagName: string;
      public className = '';
      public textContent = '';
      public hidden = false;
      public type = '';
      public value = '';
      public placeholder = '';
      public title = '';
      public width = 0;
      public height = 0;
      public readonly dataset: Record<string, string> = {};
      public readonly style: Record<string, string> = {};
      public readonly attrs = new Map<string, string>();
      private readonly classes = new Set<string>();
      private readonly listeners = new Map<string, Set<(...args: unknown[]) => void>>();

      public constructor(tag: string) {
        super();
        this.tagName = tag.toUpperCase();
      }

      public readonly classList = {
        add: (...tokens: string[]) => {
          for (const t of tokens) if (t) this.classes.add(t);
        },
        remove: (...tokens: string[]) => {
          for (const t of tokens) this.classes.delete(t);
        },
        toggle: (token: string, force?: boolean) => {
          if (force === true) {
            this.classes.add(token);
            return true;
          }
          if (force === false) {
            this.classes.delete(token);
            return false;
          }
          if (this.classes.has(token)) {
            this.classes.delete(token);
            return false;
          }
          this.classes.add(token);
          return true;
        },
        contains: (token: string) => this.classes.has(token),
      };

      public get scrollHeight(): number {
        if (this.className.includes('nc-codex-detail-pane')) {
          layoutReads += 1;
        }
        return 600;
      }

      public get clientHeight(): number {
        if (this.className.includes('nc-codex-detail-pane')) {
          layoutReads += 1;
        }
        return 240;
      }

      public scrollTop = 0;

      public setAttribute(k: string, v: string): void {
        this.attrs.set(k, v);
      }
      public getAttribute(k: string): string | null {
        return this.attrs.get(k) ?? null;
      }
      public removeAttribute(k: string): void {
        this.attrs.delete(k);
      }
      public addEventListener(
        type: string,
        fn: (...args: unknown[]) => void,
        options?: unknown,
      ): void {
        if (type === 'scroll' && this.className.includes('nc-codex-detail-pane')) {
          scrollListenerOptions.push(options);
        }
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
      public focus(): void {}
      public blur(): void {}
      public scrollIntoView(): void {}
      public closest(): FakeElement | null {
        return null;
      }
      public getContext(): CanvasRenderingContext2D {
        const noop = () => {};
        return {
          setTransform: noop,
          resetTransform: noop,
          clearRect: noop,
          save: noop,
          restore: noop,
          translate: noop,
          scale: noop,
          rotate: noop,
          beginPath: noop,
          closePath: noop,
          moveTo: noop,
          lineTo: noop,
          arc: noop,
          ellipse: noop,
          quadraticCurveTo: noop,
          bezierCurveTo: noop,
          rect: noop,
          roundRect: noop,
          fill: noop,
          stroke: noop,
          fillRect: noop,
          strokeRect: noop,
          clip: noop,
          setLineDash: noop,
          drawImage: noop,
          createLinearGradient: () => ({ addColorStop: noop }) as unknown as CanvasGradient,
          createRadialGradient: () => ({ addColorStop: noop }) as unknown as CanvasGradient,
        } as unknown as CanvasRenderingContext2D;
      }
    }

    const host = new FakeElement('div');
    g.Node = FakeNode;
    g.HTMLElement = FakeElement;
    g.HTMLButtonElement = FakeElement;
    g.HTMLInputElement = FakeElement;
    g.document = {
      body: host,
      activeElement: null,
      createElement: (tag: string) => new FakeElement(tag),
    };
    g.window = {
      innerWidth: 1280,
      innerHeight: 720,
      devicePixelRatio: 1,
      requestAnimationFrame: (cb: () => void) => {
        const id = nextRafId++;
        pendingRafs.set(id, cb);
        return id;
      },
      cancelAnimationFrame: (id: number) => {
        cancelledRafIds.push(id);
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

    try {
      const codex: CodexView = {
        totalSpecies: 1,
        discoveredCount: 1,
        boundSpeciesCount: 1,
        completionPct: 100,
        globalBonusSummary: '全员 +2%',
        entries: [
          {
            speciesId: 'echo_eave',
            name: '檐鸣兽',
            clan: 'echo',
            element: 'metal',
            rarity: 'common',
            discovered: true,
            boundCount: 1,
            habitatLabel: '第 1 层',
            floors: [1],
            signatureAffixes: [],
            weaknessNote: '畏火',
            lore: '栖于残檐之下的鸣兽。',
            bondHint: '叠虚弱后按 [P] 结契。',
          },
        ],
      };

      const controller = mountCodexModal(host as unknown as HTMLElement, undefined, {
        persistSkipState: false,
      });

      // 1. Passive scroll listener verified
      expect(scrollListenerOptions.length).toBe(1);
      expect(scrollListenerOptions[0]).toEqual({ passive: true });

      // 2. Resizing window while modal is closed must cause 0 layout reads & 0 rAFs
      layoutReads = 0;
      for (const fn of windowListeners.get('resize') ?? []) {
        fn();
        fn();
      }
      expect(layoutReads).toBe(0);
      expect(pendingRafs.size).toBe(0);

      // 3. Open -> close before rAF fires: close() MUST cancel the queued rAF so nothing runs while closed
      controller.open(codex);
      expect(pendingRafs.size).toBe(1);
      layoutReads = 0;
      controller.close();
      expect(pendingRafs.size).toBe(0);
      expect(cancelledRafIds.length).toBeGreaterThanOrEqual(1);

      // 4. Resizing after close still performs 0 layout reads
      for (const fn of windowListeners.get('resize') ?? []) {
        fn();
      }
      expect(layoutReads).toBe(0);

      // 5. Destroy cleanly removes window resize listener
      controller.destroy();
      expect(windowListeners.get('resize')?.size ?? 0).toBe(0);
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete g[k];
        else g[k] = v;
      }
    }
  });
});
