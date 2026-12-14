import { afterEach, describe, expect, it } from 'vitest';

import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  disposeTileCaches,
  drawDungeonViewport,
  type CourtyardHearthRenderItem,
  type DungeonRenderView,
} from '../src/render/tiles';
import {
  buildStageDungeonView,
  resolveExploreLatestEventLine,
} from '../src/scenes/exploreSceneHelpers';
import {
  advanceCourtyardHearths,
  COURTYARD_HEARTH_EMBER_RADIUS,
  COURTYARD_HEARTH_KINDLED_RADIUS,
  COURTYARD_HEARTH_KINDLED_TURNS,
  createCourtyardHearths,
  kindleCourtyardHearth,
  type CourtyardHearthNode,
} from '../src/sim/dungeon';
import { createRun, type FloorThemeRuntimeState, type RunState, type SimEvent } from '../src/sim/index';
import {
  createLiveViewModelSource,
  projectRunStateToViewModel,
} from '../src/ui/liveAdapter';
import type { DungeonView } from '../src/ui/viewModel';

interface FloorThemeWithHearths extends FloorThemeRuntimeState {
  readonly courtyardHearths?: readonly CourtyardHearthNode[];
}

function create1FThemedRunWithHearths(seed: number): {
  readonly baseState: RunState;
  readonly hearths: readonly CourtyardHearthNode[];
  readonly stateWithHearths: RunState;
} {
  const baseState = createRun(seed, {
    starterParty: [{ speciesId: 'echo_eave' }],
    content: CONTENT_PACK,
    maxFloors: 5,
    floorThemeMode: true,
  });
  const hearths = createCourtyardHearths(baseState.dungeon);
  expect(hearths.length).toBeGreaterThanOrEqual(2);
  const nextTheme: FloorThemeWithHearths = {
    ruleId: 'standard_lantern',
    turn: baseState.floorTheme?.turn ?? 0,
    courtyardHearths: hearths,
  };
  const stateWithHearths: RunState = {
    ...baseState,
    floorTheme: nextTheme,
  };
  return { baseState, hearths, stateWithHearths };
}

function createStubCanvasCtx(): {
  readonly ctx: CanvasRenderingContext2D;
  readonly drawCalls: () => number;
  readonly saveDepth: () => number;
} {
  let calls = 0;
  let depth = 0;
  const noop = (): void => {};
  const countDraw = (): void => {
    calls += 1;
  };
  const stub = {
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    font: '12px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save: () => {
      depth += 1;
    },
    restore: () => {
      depth -= 1;
    },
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
    translate: noop,
    scale: noop,
    rotate: noop,
    setTransform: noop,
    setLineDash: noop,
    getLineDash: () => [],
    clearRect: noop,
    fillRect: countDraw,
    strokeRect: countDraw,
    fill: countDraw,
    stroke: countDraw,
    fillText: countDraw,
    strokeText: countDraw,
    drawImage: countDraw,
    createRadialGradient: () => ({ addColorStop: noop }),
    createLinearGradient: () => ({ addColorStop: noop }),
  };
  return {
    ctx: stub as unknown as CanvasRenderingContext2D,
    drawCalls: () => calls,
    saveDepth: () => depth,
  };
}

describe('R144 1F Courtyard Hearths (残灯石炉) UI + ExploreScene passthrough', () => {
  afterEach(() => {
    disposeTileCaches();
  });

  it('a. projects 1F courtyardHearths (dim / kindled / embers) into vm.dungeon.courtyardHearths, updates 1F HUD chip only once active, and omits on legacy 1F and 2F-5F', () => {
    const { baseState, hearths, stateWithHearths } = create1FThemedRunWithHearths(20261441);

    // 1. Legacy 1F (no courtyardHearths field on floorTheme) omits courtyardHearths and preserves exact '夜灯' chip
    const legacyVm = projectRunStateToViewModel(baseState, { content: CONTENT_PACK });
    expect('courtyardHearths' in legacyVm.dungeon).toBe(false);
    expect(legacyVm.dungeon.floorTheme).toEqual({
      ruleId: 'standard_lantern',
      turn: 0,
      chipLabel: '夜灯',
      title: '残庭夜灯',
      detail: '残灯外庭：常规提灯视野，稳定探明四邻',
      tone: 'neutral',
    });

    // 2. Non-themed run omits courtyardHearths even if floorTheme carries hearths
    const optOutState: RunState = {
      ...stateWithHearths,
      floorThemeMode: false,
    };
    const optOutVm = projectRunStateToViewModel(optOutState, { content: CONTENT_PACK });
    expect('courtyardHearths' in optOutVm.dungeon).toBe(false);

    // 3. 1F Turn-0 all-'dim' hearths project cleanly while preserving Turn-0 '夜灯' HUD chip compatibility
    const dimVm = projectRunStateToViewModel(stateWithHearths, { content: CONTENT_PACK });
    expect(dimVm.dungeon.courtyardHearths).toBeDefined();
    expect(dimVm.dungeon.courtyardHearths).toEqual(
      hearths.map((h) => ({
        id: h.id,
        x: h.pos.x,
        y: h.pos.y,
        state: 'dim',
        turnsRemaining: 0,
        kindledRadius: COURTYARD_HEARTH_KINDLED_RADIUS,
        emberRadius: COURTYARD_HEARTH_EMBER_RADIUS,
      })),
    );
    expect(dimVm.dungeon.floorTheme?.chipLabel).toBe('夜灯');
    expect(dimVm.dungeon.floorTheme?.tone).toBe('neutral');

    // 4. Kindle hearth[0] via real engine -> state transitions to 'kindled' (8 turns)
    const h0 = hearths[0]!;
    const kindledRes = kindleCourtyardHearth(baseState.dungeon, hearths, h0.pos);
    expect(kindledRes.kindledId).toBe(h0.id);
    const kindledState: RunState = {
      ...stateWithHearths,
      dungeon: kindledRes.floor,
      floorTheme: {
        ruleId: 'standard_lantern',
        turn: 1,
        courtyardHearths: kindledRes.hearths,
      } as FloorThemeWithHearths,
    };
    const kindledVm = projectRunStateToViewModel(kindledState, { content: CONTENT_PACK });
    const projectedKindled = kindledVm.dungeon.courtyardHearths?.find((item) => item.id === h0.id);
    expect(projectedKindled).toEqual({
      id: h0.id,
      x: h0.pos.x,
      y: h0.pos.y,
      state: 'kindled',
      turnsRemaining: COURTYARD_HEARTH_KINDLED_TURNS,
      kindledRadius: COURTYARD_HEARTH_KINDLED_RADIUS,
      emberRadius: COURTYARD_HEARTH_EMBER_RADIUS,
    });
    expect(kindledVm.dungeon.floorTheme?.ruleId).toBe('standard_lantern');
    expect(kindledVm.dungeon.floorTheme?.chipLabel).toContain(`${COURTYARD_HEARTH_KINDLED_TURNS}步`);
    expect(kindledVm.dungeon.floorTheme?.tone).toBe('lantern');
    expect(kindledVm.dungeon.floorTheme?.chipLabel).not.toContain('★');
    expect(kindledVm.dungeon.floorTheme?.detail).not.toContain('★');
    expect(findForbiddenTerm(kindledVm.dungeon.floorTheme!.chipLabel)).toBeNull();
    expect(findForbiddenTerm(kindledVm.dungeon.floorTheme!.detail)).toBeNull();

    // 5. Advance 8 turns -> hearth[0] banks into permanent 'embers' (0 turns remaining)
    let bankedHearths = kindledRes.hearths;
    for (let i = 0; i < COURTYARD_HEARTH_KINDLED_TURNS; i += 1) {
      bankedHearths = advanceCourtyardHearths(bankedHearths);
    }
    const embersState: RunState = {
      ...kindledState,
      floorTheme: {
        ruleId: 'standard_lantern',
        turn: 9,
        courtyardHearths: bankedHearths,
      } as FloorThemeWithHearths,
    };
    const embersVm = projectRunStateToViewModel(embersState, { content: CONTENT_PACK });
    const projectedEmbers = embersVm.dungeon.courtyardHearths?.find((item) => item.id === h0.id);
    expect(projectedEmbers).toEqual({
      id: h0.id,
      x: h0.pos.x,
      y: h0.pos.y,
      state: 'embers',
      turnsRemaining: 0,
      kindledRadius: COURTYARD_HEARTH_KINDLED_RADIUS,
      emberRadius: COURTYARD_HEARTH_EMBER_RADIUS,
    });
    expect(embersVm.dungeon.floorTheme?.chipLabel).toContain('余温1');
    expect(embersVm.dungeon.floorTheme?.chipLabel).not.toContain('★');
    expect(embersVm.dungeon.floorTheme?.detail).not.toContain('★');
    expect(findForbiddenTerm(embersVm.dungeon.floorTheme!.chipLabel)).toBeNull();
    expect(findForbiddenTerm(embersVm.dungeon.floorTheme!.detail)).toBeNull();

    // 6. Floors 2F–5F strictly omit courtyardHearths even if corrupted floorTheme contains them
    const non1FRules = [
      { floor: 2, ruleId: 'stele_mist' as const },
      { floor: 3, ruleId: 'patrol_lantern' as const },
      { floor: 4, ruleId: 'corrode_tide' as const },
      { floor: 5, ruleId: 'bell_echo' as const },
    ];
    for (const { floor, ruleId } of non1FRules) {
      const otherFloorState: RunState = {
        ...stateWithHearths,
        floor,
        floorTheme: {
          ruleId,
          turn: 2,
          courtyardHearths: kindledRes.hearths,
        } as FloorThemeWithHearths,
      };
      const otherVm = projectRunStateToViewModel(otherFloorState, { content: CONTENT_PACK });
      expect('courtyardHearths' in otherVm.dungeon).toBe(false);
    }

    // Even a corrupted 2F state spoofing ruleId 'standard_lantern' strictly omits courtyardHearths
    const spoofed2FState: RunState = {
      ...stateWithHearths,
      floor: 2,
      floorTheme: {
        ruleId: 'standard_lantern',
        turn: 2,
        courtyardHearths: kindledRes.hearths,
      } as FloorThemeWithHearths,
    };
    const spoofed2FVm = projectRunStateToViewModel(spoofed2FState, { content: CONTENT_PACK });
    expect('courtyardHearths' in spoofed2FVm.dungeon).toBe(false);
    const spoofed2FStage = buildStageDungeonView(spoofed2FVm.dungeon, spoofed2FState.floorTheme);
    expect('courtyardHearths' in spoofed2FStage).toBe(false);
  });

  it('b. buildStageDungeonView forwards courtyardHearths with exact tiles.ts shape and drawDungeonViewport emits non-zero hearth draw calls', () => {
    const { baseState, hearths } = create1FThemedRunWithHearths(20261442);
    const h0 = hearths[0]!;
    const h1 = hearths[1]!;

    // Kindle h0, then kindle h1 so h0 is 'embers' and h1 is 'kindled' (covers all 3 states if 3 hearths exist!)
    const firstKindle = kindleCourtyardHearth(baseState.dungeon, hearths, h0.pos);
    const secondKindle = kindleCourtyardHearth(firstKindle.floor, firstKindle.hearths, h1.pos);

    // Reveal full floor visibility centered near h1 so both Pass 2c stone plinths and Pass 3 amber light pools draw on screen
    const fullyVisibleFloor = {
      ...secondKindle.floor,
      playerPos: { x: h1.pos.x, y: h1.pos.y },
      visible: secondKindle.floor.tiles.map(() => true),
      explored: secondKindle.floor.tiles.map(() => true),
    };
    const floorThemeWithHearths: FloorThemeWithHearths = {
      ruleId: 'standard_lantern',
      turn: 2,
      courtyardHearths: secondKindle.hearths,
    };
    const liveState: RunState = {
      ...baseState,
      dungeon: fullyVisibleFloor,
      floorTheme: floorThemeWithHearths,
    };

    const vm = projectRunStateToViewModel(liveState, { content: CONTENT_PACK });

    // Both direct floorTheme path and DungeonView fallback path produce exact CourtyardHearthRenderItem shape
    const expectedRenderItems: readonly CourtyardHearthRenderItem[] = secondKindle.hearths.map((h) => ({
      x: h.pos.x,
      y: h.pos.y,
      state: h.state,
      turnsRemaining: h.state === 'kindled' ? h.turnsRemaining : 0,
      kindledRadius: h.kindledRadius,
      emberRadius: h.emberRadius,
    }));

    const stageFromFloorTheme: DungeonRenderView = buildStageDungeonView(
      vm.dungeon,
      liveState.floorTheme,
      liveState.dungeon.secretRooms,
    );
    expect(stageFromFloorTheme.courtyardHearths).toEqual(expectedRenderItems);
    for (const item of stageFromFloorTheme.courtyardHearths!) {
      expect(Object.keys(item).sort()).toEqual([
        'emberRadius',
        'kindledRadius',
        'state',
        'turnsRemaining',
        'x',
        'y',
      ]);
    }

    const stageFromFallback: DungeonRenderView = buildStageDungeonView(vm.dungeon);
    expect(stageFromFallback.courtyardHearths).toEqual(expectedRenderItems);

    // Legacy 1F omits courtyardHearths cleanly on DungeonRenderView
    const plainVm = projectRunStateToViewModel(
      { ...baseState, dungeon: fullyVisibleFloor },
      { content: CONTENT_PACK },
    );
    const plainStage = buildStageDungeonView(plainVm.dungeon, baseState.floorTheme);
    expect('courtyardHearths' in plainStage).toBe(false);

    // Smoke render through tiles.ts drawDungeonViewport: WITH hearths emits strictly more draw calls than WITHOUT hearths!
    const plainCanvas = createStubCanvasCtx();
    drawDungeonViewport(plainCanvas.ctx, plainStage, 1280, 720, 1.25);
    expect(plainCanvas.saveDepth()).toBe(0);

    disposeTileCaches();
    const hearthCanvas = createStubCanvasCtx();
    drawDungeonViewport(hearthCanvas.ctx, stageFromFloorTheme, 1280, 720, 1.25);
    expect(hearthCanvas.saveDepth()).toBe(0);
    expect(hearthCanvas.drawCalls()).toBeGreaterThan(plainCanvas.drawCalls());
  });

  it('c. courtyard_hearth_kindled projects a clean non-empty atmospheric whisper without NaN/undefined/forbidden terms', () => {
    const { stateWithHearths, hearths } = create1FThemedRunWithHearths(20261443);
    const h0 = hearths[0]!;

    const makeKindledEventState = (eventPayload: Record<string, unknown>, floorThemeMode = true): RunState => ({
      ...stateWithHearths,
      tick: 7,
      floorThemeMode,
      lastEvents: [
        { type: 'moved', floor: 1, dir: 'right', from: { x: h0.pos.x - 1, y: h0.pos.y }, to: h0.pos },
        eventPayload as unknown as SimEvent,
      ],
    });

    // Standard kindling event wins headline priority over 'moved'
    const stdState = makeKindledEventState({
      type: 'courtyard_hearth_kindled',
      hearthId: h0.id,
      pos: h0.pos,
      kindledRadius: COURTYARD_HEARTH_KINDLED_RADIUS,
      emberRadius: COURTYARD_HEARTH_EMBER_RADIUS,
      durationTurns: COURTYARD_HEARTH_KINDLED_TURNS,
      floorTurn: 1,
    });
    const stdVm = projectRunStateToViewModel(stdState, { content: CONTENT_PACK });
    expect(stdVm.latestEventLine).toBeTruthy();
    expect(stdVm.latestEventLine).toContain('残灯石炉');
    expect(stdVm.latestEventLine).toContain(`${COURTYARD_HEARTH_KINDLED_TURNS}步`);
    expect(stdVm.latestEventLine).not.toMatch(/NaN|undefined|null|★/);
    expect(findForbiddenTerm(stdVm.latestEventLine!)).toBeNull();

    // Preserved by ExploreScene's resolveExploreLatestEventLine
    expect(resolveExploreLatestEventLine(stdState, stdVm.latestEventLine)).toBe(stdVm.latestEventLine);

    // Relay variant (banking previous hearth into embers)
    const relayState = makeKindledEventState({
      type: 'courtyard_hearth_kindled',
      hearthId: hearths[1]!.id,
      bankedHearthId: h0.id,
      kindledRadius: 5,
      durationTurns: 8,
    });
    const relayVm = projectRunStateToViewModel(relayState, { content: CONTENT_PACK });
    expect(relayVm.latestEventLine).toContain('残灯石炉');
    expect(relayVm.latestEventLine).toContain('余温');
    expect(relayVm.latestEventLine).not.toMatch(/NaN|undefined|null|★/);
    expect(findForbiddenTerm(relayVm.latestEventLine!)).toBeNull();

    // Cracked-wall discovery variant
    const secretState = makeKindledEventState({
      type: 'courtyard_hearth_kindled',
      hearthId: h0.id,
      revealedCrackedWallIds: ['sr_1'],
      kindledRadius: 5,
      durationTurns: 8,
    });
    const secretVm = projectRunStateToViewModel(secretState, { content: CONTENT_PACK });
    expect(secretVm.latestEventLine).toContain('残灯石炉');
    expect(secretVm.latestEventLine).not.toMatch(/NaN|undefined|null|★/);
    expect(findForbiddenTerm(secretVm.latestEventLine!)).toBeNull();

    // Corrupted/NaN/throwing fields on event payload sanitize cleanly without leaking NaN/undefined
    const corruptedEv: Record<string, unknown> = {
      type: 'courtyard_hearth_kindled',
      durationTurns: Number.NaN,
      kindledRadius: Number.POSITIVE_INFINITY,
    };
    Object.defineProperty(corruptedEv, 'bankedHearthId', {
      enumerable: true,
      get() {
        throw new Error('hostile getter');
      },
    });
    const corruptedVm = projectRunStateToViewModel(makeKindledEventState(corruptedEv), {
      content: CONTENT_PACK,
    });
    expect(corruptedVm.latestEventLine).toBeTruthy();
    expect(corruptedVm.latestEventLine).toContain('残灯石炉');
    expect(corruptedVm.latestEventLine).not.toMatch(/NaN|undefined|Infinity|★/);

    // Opt-out (floorThemeMode: false) suppresses hearth whisper
    const optOutVm = projectRunStateToViewModel(
      makeKindledEventState(
        {
          type: 'courtyard_hearth_kindled',
          hearthId: h0.id,
          kindledRadius: 5,
          durationTurns: 8,
        },
        false,
      ),
      { content: CONTENT_PACK },
    );
    expect(optOutVm.latestEventLine ?? '').not.toContain('残灯石炉');
  });

  it('d. fails closed with strict single-read hardening against sparse/null/corrupted entries, flipping/throwing getters, non-finite values, and 100_000_000 sparse arrays', () => {
    const { baseState } = create1FThemedRunWithHearths(20261444);

    // 1. Non-array courtyardHearths
    for (const badValue of [{}, 42, 'bad', null, true]) {
      const badState: RunState = {
        ...baseState,
        floorTheme: {
          ruleId: 'standard_lantern',
          turn: 0,
          courtyardHearths: badValue,
        } as unknown as FloorThemeRuntimeState,
      };
      const vm = projectRunStateToViewModel(badState, { content: CONTENT_PACK });
      expect('courtyardHearths' in vm.dungeon).toBe(false);
      const stage = buildStageDungeonView(vm.dungeon, badState.floorTheme);
      expect('courtyardHearths' in stage).toBe(false);
    }

    // 2. Huge sparse array (length = 100_000_000) finishes instantaneously without hang or throw
    const sparseHuge: unknown[] = [];
    sparseHuge[0] = {
      id: 'sparse_ok',
      pos: { x: 1, y: 1 },
      roomId: 0,
      state: 'kindled',
      turnsRemaining: 6,
      kindledRadius: 5,
      emberRadius: 2,
    };
    sparseHuge.length = 100_000_000;
    const hugeState: RunState = {
      ...baseState,
      floorTheme: {
        ruleId: 'standard_lantern',
        turn: 1,
        courtyardHearths: sparseHuge,
      } as unknown as FloorThemeRuntimeState,
    };
    const t0 = performance.now();
    const hugeVm = projectRunStateToViewModel(hugeState, { content: CONTENT_PACK });
    const hugeStage = buildStageDungeonView(hugeVm.dungeon, hugeState.floorTheme);
    const elapsedMs = performance.now() - t0;
    expect(elapsedMs).toBeLessThan(200);
    expect(hugeVm.dungeon.courtyardHearths).toEqual([
      {
        id: 'sparse_ok',
        x: 1,
        y: 1,
        state: 'kindled',
        turnsRemaining: 6,
        kindledRadius: 5,
        emberRadius: 2,
      },
    ]);
    expect(hugeStage.courtyardHearths).toEqual([
      {
        x: 1,
        y: 1,
        state: 'kindled',
        turnsRemaining: 6,
        kindledRadius: 5,
        emberRadius: 2,
      },
    ]);

    // 3. Pure empty huge sparse array (no entries in 0..15) omits courtyardHearths without hang
    const allHoleHuge = new Array<unknown>(100_000_000);
    const holeState: RunState = {
      ...baseState,
      floorTheme: {
        ruleId: 'standard_lantern',
        turn: 0,
        courtyardHearths: allHoleHuge,
      } as unknown as FloorThemeRuntimeState,
    };
    const holeVm = projectRunStateToViewModel(holeState, { content: CONTENT_PACK });
    expect('courtyardHearths' in holeVm.dungeon).toBe(false);
    const holeStage = buildStageDungeonView(holeVm.dungeon, holeState.floorTheme);
    expect('courtyardHearths' in holeStage).toBe(false);

    // 4. Flipping & throwing getters: strictly <= 1x read per property in BOTH liveAdapter and exploreSceneHelpers!
    let liveArrayReads = 0;
    let liveStateReads = 0;
    let livePosReads = 0;
    const flippingEntryForLive: Record<string, unknown> = {
      id: 'flip_1',
      turnsRemaining: 5,
      kindledRadius: 5,
      emberRadius: 2,
    };
    Object.defineProperty(flippingEntryForLive, 'state', {
      enumerable: true,
      get() {
        liveStateReads += 1;
        return liveStateReads === 1 ? 'kindled' : 'corrupted_second_read';
      },
    });
    Object.defineProperty(flippingEntryForLive, 'pos', {
      enumerable: true,
      get() {
        livePosReads += 1;
        if (livePosReads > 1) throw new Error('second read forbidden');
        return { x: 2, y: 2 };
      },
    });
    const throwingEntry: Record<string, unknown> = { id: 'boom' };
    Object.defineProperty(throwingEntry, 'state', {
      enumerable: true,
      get() {
        throw new Error('throwing state getter');
      },
    });

    const mixedCorruptedEntries: unknown[] = [
      null,
      undefined,
      'primitive',
      [],
      throwingEntry,
      { id: 'bad_coord_nan', pos: { x: Number.NaN, y: 1 }, state: 'dim', turnsRemaining: 0, kindledRadius: 5, emberRadius: 2 },
      { id: 'bad_coord_inf', pos: { x: 1, y: Number.POSITIVE_INFINITY }, state: 'dim', turnsRemaining: 0, kindledRadius: 5, emberRadius: 2 },
      { id: 'bad_coord_oob', pos: { x: 9999, y: 1 }, state: 'dim', turnsRemaining: 0, kindledRadius: 5, emberRadius: 2 },
      { id: 'bad_state', pos: { x: 1, y: 1 }, state: 'burning', turnsRemaining: 5, kindledRadius: 5, emberRadius: 2 },
      {
        id: 'sanitized_radii',
        pos: { x: 3, y: 3 },
        state: 'kindled',
        turnsRemaining: Number.NaN,
        kindledRadius: Number.POSITIVE_INFINITY,
        emberRadius: -4,
      },
      flippingEntryForLive,
    ];

    const hostileFloorTheme: Record<string, unknown> = {
      ruleId: 'standard_lantern',
      turn: 3,
    };
    Object.defineProperty(hostileFloorTheme, 'courtyardHearths', {
      enumerable: true,
      get() {
        liveArrayReads += 1;
        if (liveArrayReads > 1) throw new Error('courtyardHearths read twice!');
        return mixedCorruptedEntries;
      },
    });
    const hostileState: RunState = {
      ...baseState,
      floorTheme: hostileFloorTheme as unknown as FloorThemeRuntimeState,
    };
    const hardenedVm = projectRunStateToViewModel(hostileState, { content: CONTENT_PACK });
    expect(liveArrayReads).toBe(1);
    expect(liveStateReads).toBe(1);
    expect(livePosReads).toBe(1);
    expect(hardenedVm.dungeon.courtyardHearths).toEqual([
      {
        id: 'sanitized_radii',
        x: 3,
        y: 3,
        state: 'embers',
        turnsRemaining: 0,
        kindledRadius: COURTYARD_HEARTH_KINDLED_RADIUS,
        emberRadius: COURTYARD_HEARTH_EMBER_RADIUS,
      },
      {
        id: 'flip_1',
        x: 2,
        y: 2,
        state: 'kindled',
        turnsRemaining: 5,
        kindledRadius: 5,
        emberRadius: 2,
      },
    ]);

    // 5. Throwing courtyardHearths getter fails closed without throwing in BOTH liveAdapter and buildStageDungeonView
    const throwingTheme: Record<string, unknown> = { ruleId: 'standard_lantern', turn: 0 };
    Object.defineProperty(throwingTheme, 'courtyardHearths', {
      enumerable: true,
      get() {
        throw new Error('boom');
      },
    });
    const throwingState: RunState = {
      ...baseState,
      floorTheme: throwingTheme as unknown as FloorThemeRuntimeState,
    };
    expect(() => projectRunStateToViewModel(throwingState, { content: CONTENT_PACK })).not.toThrow();
    const throwingVm = projectRunStateToViewModel(throwingState, { content: CONTENT_PACK });
    expect('courtyardHearths' in throwingVm.dungeon).toBe(false);
    expect(() => buildStageDungeonView(throwingVm.dungeon, throwingState.floorTheme)).not.toThrow();
    expect('courtyardHearths' in buildStageDungeonView(throwingVm.dungeon, throwingState.floorTheme)).toBe(false);

    // 6. Single-read flipping getter in buildStageDungeonView (both floorTheme path and DungeonView fallback path)
    let sceneArrayReads = 0;
    let sceneStateReads = 0;
    const flippingSceneNode: Record<string, unknown> = {
      id: 'scene_flip',
      pos: { x: 2, y: 2 },
      turnsRemaining: 4,
      kindledRadius: 5,
      emberRadius: 2,
    };
    Object.defineProperty(flippingSceneNode, 'state', {
      enumerable: true,
      get() {
        sceneStateReads += 1;
        return sceneStateReads === 1 ? 'kindled' : 'dim';
      },
    });
    const sceneHostileTheme: Record<string, unknown> = { ruleId: 'standard_lantern', turn: 1 };
    Object.defineProperty(sceneHostileTheme, 'courtyardHearths', {
      enumerable: true,
      get() {
        sceneArrayReads += 1;
        if (sceneArrayReads > 1) throw new Error('scene double read');
        return [null, throwingEntry, flippingSceneNode];
      },
    });
    const sceneRes = buildStageDungeonView(
      hardenedVm.dungeon,
      sceneHostileTheme as unknown as FloorThemeRuntimeState,
    );
    expect(sceneArrayReads).toBe(1);
    expect(sceneStateReads).toBe(1);
    expect(sceneRes.courtyardHearths).toEqual([
      {
        x: 2,
        y: 2,
        state: 'kindled',
        turnsRemaining: 4,
        kindledRadius: 5,
        emberRadius: 2,
      },
    ]);

    // Fallback path with throwing dungeon.courtyardHearths getter
    const hostileDungeonView = { ...hardenedVm.dungeon } as Record<string, unknown>;
    Object.defineProperty(hostileDungeonView, 'courtyardHearths', {
      enumerable: true,
      get() {
        throw new Error('fallback boom');
      },
    });
    expect(() => buildStageDungeonView(hostileDungeonView as unknown as DungeonView)).not.toThrow();
    expect('courtyardHearths' in buildStageDungeonView(hostileDungeonView as unknown as DungeonView)).toBe(false);
  });

  it('e. createLiveViewModelSource cached projection stays 100% deep-equal to fresh projectRunStateToViewModel across dim -> kindled -> embers transitions', () => {
    const { baseState, hearths, stateWithHearths } = create1FThemedRunWithHearths(20261445);
    const h0 = hearths[0]!;

    let currentState: RunState = stateWithHearths;
    const source = createLiveViewModelSource(() => currentState, { content: CONTENT_PACK });

    // Phase 1: dim
    const liveDim = source.getSnapshot();
    const freshDim = projectRunStateToViewModel(currentState, { content: CONTENT_PACK });
    expect(liveDim).toEqual(freshDim);
    expect(liveDim.dungeon.courtyardHearths?.find((h) => h.id === h0.id)?.state).toBe('dim');

    // Phase 2: kindled (same dungeon ref or updated dungeon, new floorTheme ref)
    const kindledRes = kindleCourtyardHearth(baseState.dungeon, hearths, h0.pos);
    currentState = {
      ...currentState,
      tick: currentState.tick + 1,
      dungeon: kindledRes.floor,
      floorTheme: {
        ruleId: 'standard_lantern',
        turn: 1,
        courtyardHearths: kindledRes.hearths,
      } as FloorThemeWithHearths,
      lastEvents: [
        {
          type: 'courtyard_hearth_kindled',
          hearthId: h0.id,
          pos: h0.pos,
          kindledRadius: COURTYARD_HEARTH_KINDLED_RADIUS,
          emberRadius: COURTYARD_HEARTH_EMBER_RADIUS,
          durationTurns: COURTYARD_HEARTH_KINDLED_TURNS,
          floorTurn: 1,
        } as unknown as SimEvent,
      ],
    };
    const liveKindled = source.getSnapshot();
    const freshKindled = projectRunStateToViewModel(currentState, { content: CONTENT_PACK });
    expect(liveKindled).toEqual(freshKindled);
    expect(liveKindled.dungeon.courtyardHearths?.find((h) => h.id === h0.id)).toMatchObject({
      state: 'kindled',
      turnsRemaining: COURTYARD_HEARTH_KINDLED_TURNS,
    });
    expect(liveKindled.latestEventLine).toContain('残灯石炉');

    // Phase 3: tick down remaining turns -> banked into 'embers' (after > hold steps, full parity holds!)
    let nextHearths = kindledRes.hearths;
    for (let stepIdx = 1; stepIdx <= COURTYARD_HEARTH_KINDLED_TURNS; stepIdx += 1) {
      nextHearths = advanceCourtyardHearths(nextHearths);
      currentState = {
        ...currentState,
        tick: currentState.tick + 1,
        stats: {
          ...currentState.stats,
          stepsTaken: currentState.stats.stepsTaken + 1,
        },
        floorTheme: {
          ruleId: 'standard_lantern',
          turn: 1 + stepIdx,
          courtyardHearths: nextHearths,
        } as FloorThemeWithHearths,
        lastEvents: [{ type: 'waited', tick: currentState.tick + 1 }],
      };
      const snap = source.getSnapshot();
      const fresh = projectRunStateToViewModel(currentState, { content: CONTENT_PACK });
      expect(snap.dungeon).toEqual(fresh.dungeon);
      if (stepIdx > 2) {
        // After the 2-step explore whisper hold expires, full UiViewModel deep-equals fresh projection!
        expect(snap).toEqual(fresh);
      }
    }

    const finalLive = source.getSnapshot();
    const finalFresh = projectRunStateToViewModel(currentState, { content: CONTENT_PACK });
    expect(finalLive).toEqual(finalFresh);
    expect(finalLive.dungeon.courtyardHearths?.find((h) => h.id === h0.id)).toMatchObject({
      state: 'embers',
      turnsRemaining: 0,
    });
  });
});
