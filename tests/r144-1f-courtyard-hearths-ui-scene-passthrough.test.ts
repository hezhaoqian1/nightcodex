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

    // 1. Legacy pre-hearth 1F (no courtyardHearths field on floorTheme) omits courtyardHearths and preserves exact '夜灯' chip
    const legacyPreHearthState: RunState = {
      ...baseState,
      floorTheme: { ruleId: 'standard_lantern', turn: 0 },
    };
    const legacyVm = projectRunStateToViewModel(legacyPreHearthState, { content: CONTENT_PACK });
    expect('courtyardHearths' in legacyVm.dungeon).toBe(false);
    expect(legacyVm.dungeon.floorTheme).toEqual({
      ruleId: 'standard_lantern',
      turn: 0,
      chipLabel: '夜灯',
      title: '残庭夜灯',
      detail: '残灯外庭：常规提灯视野，稳定探明四邻',
      tone: 'neutral',
    });

    // 1b. Live createRun({ floorThemeMode: true }) natively spawns 2..3 real 'dim' hearths on Turn 0 while keeping exact '夜灯' chip
    const nativeVm = projectRunStateToViewModel(baseState, { content: CONTENT_PACK });
    expect(nativeVm.dungeon.courtyardHearths).toBeDefined();
    expect(nativeVm.dungeon.courtyardHearths!.length).toBeGreaterThanOrEqual(2);
    expect(nativeVm.dungeon.courtyardHearths!.length).toBeLessThanOrEqual(3);
    expect(nativeVm.dungeon.courtyardHearths!.every((h) => h.state === 'dim' && h.turnsRemaining === 0)).toBe(true);
    expect(nativeVm.dungeon.floorTheme).toEqual({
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

    // Legacy pre-hearth 1F omits courtyardHearths cleanly on DungeonRenderView
    const legacyPreHearthTheme: FloorThemeRuntimeState = { ruleId: 'standard_lantern', turn: 0 };
    const plainVm = projectRunStateToViewModel(
      { ...baseState, dungeon: fullyVisibleFloor, floorTheme: legacyPreHearthTheme },
      { content: CONTENT_PACK },
    );
    const plainStage = buildStageDungeonView(plainVm.dungeon, legacyPreHearthTheme);
    expect('courtyardHearths' in plainStage).toBe(false);

    // Live createRun({ floorThemeMode: true }) natively forwards its real Turn-0 'dim' hearths into buildStageDungeonView -> drawDungeonViewport
    const nativeVisibleState: RunState = {
      ...baseState,
      dungeon: {
        ...baseState.dungeon,
        playerPos: { x: h0.pos.x, y: h0.pos.y },
        visible: baseState.dungeon.tiles.map(() => true),
        explored: baseState.dungeon.tiles.map(() => true),
      },
    };
    const nativeVm = projectRunStateToViewModel(nativeVisibleState, { content: CONTENT_PACK });
    const nativeStage = buildStageDungeonView(
      nativeVm.dungeon,
      nativeVisibleState.floorTheme,
      nativeVisibleState.dungeon.secretRooms,
    );
    expect(nativeStage.courtyardHearths).toBeDefined();
    expect(nativeStage.courtyardHearths!.length).toBeGreaterThanOrEqual(2);
    expect(nativeStage.courtyardHearths!.length).toBeLessThanOrEqual(3);
    expect(nativeStage.courtyardHearths!.every((h) => h.state === 'dim' && h.turnsRemaining === 0)).toBe(true);

    // Smoke render through tiles.ts drawDungeonViewport: WITH hearths (both native dim & kindled/embers) emits strictly more draw calls than WITHOUT hearths!
    const plainCanvas = createStubCanvasCtx();
    drawDungeonViewport(plainCanvas.ctx, plainStage, 1280, 720, 1.25);
    expect(plainCanvas.saveDepth()).toBe(0);

    disposeTileCaches();
    const nativeCanvas = createStubCanvasCtx();
    drawDungeonViewport(nativeCanvas.ctx, nativeStage, 1280, 720, 1.25);
    expect(nativeCanvas.saveDepth()).toBe(0);
    expect(nativeCanvas.drawCalls()).toBeGreaterThan(0);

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

  it('f. [R2 P1-1] createLiveViewModelSource and projectRunStateToViewModel guard throwing floorTheme/floorThemeMode getters and read each <= 1x', () => {
    const { baseState, hearths, stateWithHearths } = create1FThemedRunWithHearths(20261446);

    // 1. Throwing state.floorTheme getter in createLiveViewModelSource must fail closed without throwing
    const throwingFloorThemeState = { ...baseState } as Record<string, unknown>;
    Object.defineProperty(throwingFloorThemeState, 'floorTheme', {
      enumerable: true,
      get() {
        throw new Error('hostile floorTheme getter');
      },
    });
    const throwingSource = createLiveViewModelSource(
      () => throwingFloorThemeState as unknown as RunState,
      { content: CONTENT_PACK },
    );
    expect(() => throwingSource.getSnapshot()).not.toThrow();
    const throwingSnap = throwingSource.getSnapshot();
    expect('floorTheme' in throwingSnap.dungeon).toBe(false);
    expect('courtyardHearths' in throwingSnap.dungeon).toBe(false);

    // 2. Throwing state.floorThemeMode getter in createLiveViewModelSource must fail closed without throwing
    const throwingModeState = { ...stateWithHearths } as Record<string, unknown>;
    Object.defineProperty(throwingModeState, 'floorThemeMode', {
      enumerable: true,
      get() {
        throw new Error('hostile floorThemeMode getter');
      },
    });
    const throwingModeSource = createLiveViewModelSource(
      () => throwingModeState as unknown as RunState,
      { content: CONTENT_PACK },
    );
    expect(() => throwingModeSource.getSnapshot()).not.toThrow();
    const throwingModeSnap = throwingModeSource.getSnapshot();
    expect('floorTheme' in throwingModeSnap.dungeon).toBe(false);
    expect('courtyardHearths' in throwingModeSnap.dungeon).toBe(false);

    // 3. Flipping/single-read state.floorThemeMode and state.floorTheme in createLiveViewModelSource
    let liveModeReads = 0;
    let liveThemeReads = 0;
    const singleReadLiveState = { ...stateWithHearths } as Record<string, unknown>;
    Object.defineProperty(singleReadLiveState, 'floorThemeMode', {
      enumerable: true,
      get() {
        liveModeReads += 1;
        return liveModeReads === 1 ? true : false;
      },
    });
    Object.defineProperty(singleReadLiveState, 'floorTheme', {
      enumerable: true,
      get() {
        liveThemeReads += 1;
        if (liveThemeReads > 1) {
          throw new Error('floorTheme read more than once in createLiveViewModelSource');
        }
        return stateWithHearths.floorTheme;
      },
    });
    const singleReadSource = createLiveViewModelSource(
      () => singleReadLiveState as unknown as RunState,
      { content: CONTENT_PACK },
    );
    const singleReadSnap = singleReadSource.getSnapshot();
    expect(liveModeReads).toBe(1);
    expect(liveThemeReads).toBe(1);
    expect(singleReadSnap.dungeon.floorTheme?.ruleId).toBe('standard_lantern');
    expect(singleReadSnap.dungeon.courtyardHearths?.length).toBe(hearths.length);

    // 4. Flipping/single-read state.floorThemeMode and state.floorTheme in projectRunStateToViewModel
    let directModeReads = 0;
    let directThemeReads = 0;
    const singleReadDirectState = { ...stateWithHearths } as Record<string, unknown>;
    Object.defineProperty(singleReadDirectState, 'floorThemeMode', {
      enumerable: true,
      get() {
        directModeReads += 1;
        return directModeReads === 1 ? true : false;
      },
    });
    Object.defineProperty(singleReadDirectState, 'floorTheme', {
      enumerable: true,
      get() {
        directThemeReads += 1;
        if (directThemeReads > 1) {
          throw new Error('floorTheme read more than once in projectRunStateToViewModel');
        }
        return stateWithHearths.floorTheme;
      },
    });
    const directVm = projectRunStateToViewModel(singleReadDirectState as unknown as RunState, {
      content: CONTENT_PACK,
    });
    expect(directModeReads).toBe(1);
    expect(directThemeReads).toBe(1);
    expect(directVm.dungeon.floorTheme?.ruleId).toBe('standard_lantern');
    expect(directVm.dungeon.courtyardHearths?.length).toBe(hearths.length);
  });

  it('g. [R2 P1-2] resolveCourtyardHearthRenderItems fails closed when dungeon dimensions are invalid', () => {
    const { stateWithHearths } = create1FThemedRunWithHearths(20261447);
    const validVm = projectRunStateToViewModel(stateWithHearths, { content: CONTENT_PACK });

    const invalidDimCases: readonly { readonly width: number; readonly height: number }[] = [
      { width: 0, height: 0 },
      { width: -5, height: 10 },
      { width: 10, height: 0 },
      { width: Number.NaN, height: 10 },
      { width: 10.5, height: 10 },
      { width: Number.POSITIVE_INFINITY, height: 10 },
    ];

    const hostileFloorTheme: FloorThemeWithHearths = {
      ruleId: 'standard_lantern',
      turn: 1,
      courtyardHearths: [
        {
          id: 'neg_oob',
          pos: { x: -99, y: -42 },
          roomId: 0,
          state: 'kindled',
          turnsRemaining: 5,
          kindledRadius: 5,
          emberRadius: 2,
        },
        {
          id: 'in_origin',
          pos: { x: 1, y: 1 },
          roomId: 1,
          state: 'dim',
          turnsRemaining: 0,
          kindledRadius: 5,
          emberRadius: 2,
        },
      ],
    };

    for (const dims of invalidDimCases) {
      const badDungeon: DungeonView = {
        ...validVm.dungeon,
        width: dims.width,
        height: dims.height,
        courtyardHearths: [
          {
            id: 'neg_oob_view',
            x: -99,
            y: -42,
            state: 'kindled',
            turnsRemaining: 5,
            kindledRadius: 5,
            emberRadius: 2,
          },
        ],
      };

      const stageFromTheme = buildStageDungeonView(badDungeon, hostileFloorTheme);
      expect('courtyardHearths' in stageFromTheme).toBe(false);

      const stageFromFallback = buildStageDungeonView(badDungeon);
      expect('courtyardHearths' in stageFromFallback).toBe(false);
    }
  });

  it('h. [R2 P1-3] buildStageDungeonView fallback path fails closed on throwing, revoked-Proxy, or malformed dungeon.floorTheme', () => {
    const { stateWithHearths } = create1FThemedRunWithHearths(20261448);
    const validVm = projectRunStateToViewModel(stateWithHearths, { content: CONTENT_PACK });
    expect(validVm.dungeon.courtyardHearths?.length).toBeGreaterThan(0);

    // 1. Throwing dungeon.floorTheme getter
    const throwingThemeDungeon = { ...validVm.dungeon } as Record<string, unknown>;
    Object.defineProperty(throwingThemeDungeon, 'floorTheme', {
      enumerable: true,
      get() {
        throw new Error('hostile dungeon.floorTheme getter');
      },
    });
    expect(() =>
      buildStageDungeonView(throwingThemeDungeon as unknown as DungeonView),
    ).not.toThrow();
    expect(
      'courtyardHearths' in buildStageDungeonView(throwingThemeDungeon as unknown as DungeonView),
    ).toBe(false);

    // 2. Revoked Proxy as dungeon.floorTheme
    const revocable = Proxy.revocable({ ruleId: 'stele_mist', turn: 1 }, {});
    revocable.revoke();
    const revokedThemeDungeon = {
      ...validVm.dungeon,
      floorTheme: revocable.proxy,
    } as unknown as DungeonView;
    expect(() => buildStageDungeonView(revokedThemeDungeon)).not.toThrow();
    expect('courtyardHearths' in buildStageDungeonView(revokedThemeDungeon)).toBe(false);

    // 3. Malformed non-object / missing-ruleId / throwing-ruleId dungeon.floorTheme
    const throwingRuleIdTheme: Record<string, unknown> = { turn: 0 };
    Object.defineProperty(throwingRuleIdTheme, 'ruleId', {
      enumerable: true,
      get() {
        throw new Error('hostile ruleId getter');
      },
    });
    for (const badTheme of [null, [], 123, 'standard_lantern', true, {}, throwingRuleIdTheme]) {
      const badThemeDungeon = {
        ...validVm.dungeon,
        floorTheme: badTheme,
      } as unknown as DungeonView;
      expect('courtyardHearths' in buildStageDungeonView(badThemeDungeon)).toBe(false);
    }

    // 4. Genuinely absent floorTheme (undefined) still allows valid 1F fallback
    const { floorTheme: _omitted, ...noThemeDungeon } = validVm.dungeon;
    const allowedStage = buildStageDungeonView(noThemeDungeon);
    expect(allowedStage.courtyardHearths?.length).toBe(validVm.dungeon.courtyardHearths!.length);
  });

  it('i. [R2 P1-4] buildStageDungeonView enforces strict floor === 1 gate and single-reads dungeon.floor safely', () => {
    const { stateWithHearths } = create1FThemedRunWithHearths(20261449);
    const validVm = projectRunStateToViewModel(stateWithHearths, { content: CONTENT_PACK });

    // 1. Non-number floor values ('2', '1', null, undefined, {}) must fail closed on BOTH paths
    for (const badFloor of ['2', '1', null, undefined, {}, Number.NaN]) {
      const badFloorDungeon = {
        ...validVm.dungeon,
        floor: badFloor,
      } as unknown as DungeonView;
      expect(
        'courtyardHearths' in buildStageDungeonView(badFloorDungeon, stateWithHearths.floorTheme),
      ).toBe(false);
      expect('courtyardHearths' in buildStageDungeonView(badFloorDungeon)).toBe(false);
    }

    // 2. Throwing dungeon.floor getter must not throw and must omit courtyardHearths
    const throwingFloorDungeon = { ...validVm.dungeon } as Record<string, unknown>;
    Object.defineProperty(throwingFloorDungeon, 'floor', {
      enumerable: true,
      get() {
        throw new Error('hostile dungeon.floor getter');
      },
    });
    expect(() =>
      buildStageDungeonView(
        throwingFloorDungeon as unknown as DungeonView,
        stateWithHearths.floorTheme,
      ),
    ).not.toThrow();
    const throwingStage = buildStageDungeonView(
      throwingFloorDungeon as unknown as DungeonView,
      stateWithHearths.floorTheme,
    );
    expect('courtyardHearths' in throwingStage).toBe(false);

    // 3. Flipping/counting dungeon.floor getter must be read strictly 1x
    let floorReads = 0;
    const flippingFloorDungeon = { ...validVm.dungeon } as Record<string, unknown>;
    Object.defineProperty(flippingFloorDungeon, 'floor', {
      enumerable: true,
      get() {
        floorReads += 1;
        return floorReads === 1 ? 1 : 2;
      },
    });
    const flippingStage = buildStageDungeonView(
      flippingFloorDungeon as unknown as DungeonView,
      stateWithHearths.floorTheme,
    );
    expect(floorReads).toBe(1);
    expect(flippingStage.floor).toBe(1);
    expect(flippingStage.courtyardHearths?.length).toBe(validVm.dungeon.courtyardHearths!.length);
  });

  it('j. [R2 P2-1] formatCourtyardHearthKindledWhisper single-reads revealedCrackedWallIds.length and whisper/priority paths single-read ev.type safely', () => {
    const { stateWithHearths, hearths } = create1FThemedRunWithHearths(20261450);
    const h0 = hearths[0]!;

    // 1. revealedCrackedWallIds.length read strictly <= 1x via Proxy array
    let crackedLengthReads = 0;
    const crackedProxy = new Proxy(['sr_1'], {
      get(target, prop, receiver) {
        if (prop === 'length') {
          crackedLengthReads += 1;
          if (crackedLengthReads > 1) {
            throw new Error('revealedCrackedWallIds.length read more than once');
          }
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const crackedState: RunState = {
      ...stateWithHearths,
      tick: 5,
      lastEvents: [
        {
          type: 'courtyard_hearth_kindled',
          hearthId: h0.id,
          pos: h0.pos,
          kindledRadius: 5,
          durationTurns: 8,
          revealedCrackedWallIds: crackedProxy,
        } as unknown as SimEvent,
      ],
    };
    const crackedVm = projectRunStateToViewModel(crackedState, { content: CONTENT_PACK });
    expect(crackedLengthReads).toBe(1);
    expect(crackedVm.latestEventLine).toContain('墙隙密道');

    // 2. Flipping ev.type getter ('courtyard_hearth_kindled' on 1st read, 'moved' on 2nd read) read strictly 1x in projectRunStateToViewModel
    let evTypeReads = 0;
    const flippingEv: Record<string, unknown> = {
      hearthId: h0.id,
      pos: h0.pos,
      kindledRadius: 5,
      durationTurns: 8,
    };
    Object.defineProperty(flippingEv, 'type', {
      enumerable: true,
      get() {
        evTypeReads += 1;
        return evTypeReads === 1 ? 'courtyard_hearth_kindled' : 'moved';
      },
    });
    const flippingEvState: RunState = {
      ...stateWithHearths,
      tick: 6,
      lastEvents: [flippingEv as unknown as SimEvent],
    };
    const flippingEvVm = projectRunStateToViewModel(flippingEvState, { content: CONTENT_PACK });
    expect(evTypeReads).toBe(1);
    expect(flippingEvVm.latestEventLine).toContain('残灯石炉');

    // 3. Throwing ev.type getter fails closed cleanly in both projectRunStateToViewModel and createLiveViewModelSource
    const throwingEv: Record<string, unknown> = { hearthId: h0.id };
    Object.defineProperty(throwingEv, 'type', {
      enumerable: true,
      get() {
        throw new Error('hostile ev.type getter');
      },
    });
    const throwingEvState: RunState = {
      ...stateWithHearths,
      tick: 7,
      lastEvents: [throwingEv as unknown as SimEvent],
    };
    expect(() => projectRunStateToViewModel(throwingEvState, { content: CONTENT_PACK })).not.toThrow();
    const throwingEvSource = createLiveViewModelSource(() => throwingEvState, {
      content: CONTENT_PACK,
    });
    expect(() => throwingEvSource.getSnapshot()).not.toThrow();
  });

  it('k. [R3 R2-P1-3] flipping ev.type on courtyard_hearth_kindled through createLiveViewModelSource reads ev.type 1x and holds whisper on next routine step', () => {
    const { stateWithHearths, hearths } = create1FThemedRunWithHearths(20261451);
    const h0 = hearths[0]!;

    let evTypeReads = 0;
    const flippingKindleEv: Record<string, unknown> = {
      hearthId: h0.id,
      pos: h0.pos,
      kindledRadius: 5,
      durationTurns: 8,
    };
    Object.defineProperty(flippingKindleEv, 'type', {
      enumerable: true,
      get() {
        evTypeReads += 1;
        return evTypeReads === 1 ? 'courtyard_hearth_kindled' : 'moved';
      },
    });

    let currentState: RunState = {
      ...stateWithHearths,
      tick: 2,
      stats: { ...stateWithHearths.stats, stepsTaken: 1 },
      lastEvents: [flippingKindleEv as unknown as SimEvent],
    };

    const source = createLiveViewModelSource(() => currentState, { content: CONTENT_PACK });
    const snap1 = source.getSnapshot();
    expect(evTypeReads).toBe(1);
    expect(snap1.latestEventLine).toContain('残灯石炉');

    // Next routine step: exploreWhisperHold MUST have recognized the single-read 'courtyard_hearth_kindled' and hold the whisper!
    currentState = {
      ...currentState,
      tick: 3,
      stats: { ...currentState.stats, stepsTaken: 2 },
      lastEvents: [
        {
          type: 'moved',
          floor: 1,
          dir: 'right',
          from: { x: h0.pos.x, y: h0.pos.y },
          to: { x: h0.pos.x + 1, y: h0.pos.y },
        },
      ],
    };
    const snap2 = source.getSnapshot();
    expect(snap2.latestEventLine).toBe(snap1.latestEventLine);
  });

  it('l. [R3 R2-P1-3] throwing ev.type while whisper hold is active and alongside encounter_moved never throws', () => {
    const { stateWithHearths, hearths } = create1FThemedRunWithHearths(20261452);
    const h0 = hearths[0]!;

    let currentState: RunState = {
      ...stateWithHearths,
      tick: 2,
      stats: { ...stateWithHearths.stats, stepsTaken: 1 },
      lastEvents: [
        {
          type: 'courtyard_hearth_kindled',
          hearthId: h0.id,
          pos: h0.pos,
          kindledRadius: 5,
          durationTurns: 8,
        } as unknown as SimEvent,
      ],
    };

    const source = createLiveViewModelSource(() => currentState, { content: CONTENT_PACK });
    const heldSnap = source.getSnapshot();
    expect(heldSnap.latestEventLine).toContain('残灯石炉');

    // Step 2: held !== null, hasSeededChasers === true -> routine move + throwing ev.type triggers hasUrgentVisibleChaseAlert!
    const throwingEv: Record<string, unknown> = { id: 'boom_ev' };
    Object.defineProperty(throwingEv, 'type', {
      enumerable: true,
      get() {
        throw new Error('hostile ev.type under hold');
      },
    });
    currentState = {
      ...currentState,
      tick: 3,
      stats: { ...currentState.stats, stepsTaken: 2 },
      lastEvents: [
        throwingEv as unknown as SimEvent,
        {
          type: 'moved',
          floor: 1,
          dir: 'right',
          from: { x: h0.pos.x, y: h0.pos.y },
          to: { x: h0.pos.x + 1, y: h0.pos.y },
        },
      ],
    };
    expect(() => source.getSnapshot()).not.toThrow();

    // Step 3: throwing ev.type alongside encounter_moved triggers formatCollapsedEncounterMovesWhisper!
    const encounterMoveState: RunState = {
      ...stateWithHearths,
      tick: 4,
      lastEvents: [
        throwingEv as unknown as SimEvent,
        {
          type: 'encounter_moved',
          encounterId: 'enc_test',
          speciesId: 'echo_eave',
          from: { x: h0.pos.x, y: h0.pos.y },
          to: { x: h0.pos.x, y: h0.pos.y },
          aiState: 'patrol',
        } as unknown as SimEvent,
      ],
    };
    expect(() =>
      projectRunStateToViewModel(encounterMoveState, { content: CONTENT_PACK }),
    ).not.toThrow();
  });

  it('m. [R3 R2-P1-2] flipping/throwing state.floorThemeMode with stele_brazier_ignited, corrode_tide_surge, and gameover courtyard_hearth_kindled reads <= 1x', () => {
    const { stateWithHearths, hearths } = create1FThemedRunWithHearths(20261453);
    const h0 = hearths[0]!;

    // 1. stele_brazier_ignited with flipping floorThemeMode (true -> false)
    let steleModeReads = 0;
    const steleState = {
      ...stateWithHearths,
      tick: 10,
      lastEvents: [
        {
          type: 'stele_brazier_ignited',
          brazierId: 'b0',
          pos: h0.pos,
          lightRadius: 6,
          durationTurns: 6,
          alertedEncounterIds: [],
          floorTurn: 1,
        },
      ],
    } as Record<string, unknown>;
    Object.defineProperty(steleState, 'floorThemeMode', {
      enumerable: true,
      get() {
        steleModeReads += 1;
        return steleModeReads === 1 ? true : false;
      },
    });
    const steleVm = projectRunStateToViewModel(steleState as unknown as RunState, {
      content: CONTENT_PACK,
    });
    expect(steleModeReads).toBe(1);
    expect(steleVm.latestEventLine).toContain('残碑引雾灯');

    // 2. corrode_tide_surge with flipping floorThemeMode (true -> false)
    let tideModeReads = 0;
    const tideState = {
      ...stateWithHearths,
      tick: 11,
      lastEvents: [
        {
          type: 'corrode_tide_surge',
          pos: h0.pos,
          actorUid: stateWithHearths.party.members[0]?.uid ?? null,
          damage: 2,
          floorTurn: 3,
        },
      ],
    } as Record<string, unknown>;
    Object.defineProperty(tideState, 'floorThemeMode', {
      enumerable: true,
      get() {
        tideModeReads += 1;
        return tideModeReads === 1 ? true : false;
      },
    });
    const tideVm = projectRunStateToViewModel(tideState as unknown as RunState, {
      content: CONTENT_PACK,
    });
    expect(tideModeReads).toBe(1);
    expect(tideVm.latestEventLine).toContain('蚀潮涌漫');

    // 3. gameover phase + courtyard_hearth_kindled with flipping floorThemeMode (true -> false)
    let gameoverModeReads = 0;
    const gameoverHearthState = {
      ...stateWithHearths,
      phase: 'gameover',
      tick: 12,
      lastEvents: [
        {
          type: 'courtyard_hearth_kindled',
          hearthId: h0.id,
          pos: h0.pos,
          kindledRadius: 5,
          durationTurns: 8,
        },
      ],
    } as Record<string, unknown>;
    Object.defineProperty(gameoverHearthState, 'floorThemeMode', {
      enumerable: true,
      get() {
        gameoverModeReads += 1;
        return gameoverModeReads === 1 ? true : false;
      },
    });
    const gameoverVm = projectRunStateToViewModel(gameoverHearthState as unknown as RunState, {
      content: CONTENT_PACK,
    });
    expect(gameoverModeReads).toBe(1);
    expect(gameoverVm.latestEventLine).toContain('残灯石炉');

    // 4. throwing floorThemeMode with stele_brazier_ignited / corrode_tide_surge / gameover never throws
    for (const ev of [
      {
        type: 'stele_brazier_ignited',
        brazierId: 'b0',
        pos: h0.pos,
        lightRadius: 6,
        durationTurns: 6,
        alertedEncounterIds: [],
        floorTurn: 1,
      },
      {
        type: 'corrode_tide_surge',
        pos: h0.pos,
        actorUid: null,
        damage: 1,
        floorTurn: 3,
      },
    ]) {
      const throwingState = {
        ...stateWithHearths,
        tick: 13,
        lastEvents: [ev],
      } as Record<string, unknown>;
      Object.defineProperty(throwingState, 'floorThemeMode', {
        enumerable: true,
        get() {
          throw new Error('hostile floorThemeMode');
        },
      });
      expect(() =>
        projectRunStateToViewModel(throwingState as unknown as RunState, {
          content: CONTENT_PACK,
        }),
      ).not.toThrow();
    }
  });

  it('n. [R3 R2-P1-1] SCRATCH_LAST_EVENT_TYPES is re-entrancy safe and huge sparse lastEvents (100_000_000) finishes in O(1) time', () => {
    const { stateWithHearths, hearths } = create1FThemedRunWithHearths(20261454);
    const h0 = hearths[0]!;

    // 1. Huge sparse lastEvents (length = 100_000_000) completes quickly without OOM or hang
    const sparseEvents: unknown[] = [];
    sparseEvents[0] = {
      type: 'courtyard_hearth_kindled',
      hearthId: h0.id,
      pos: h0.pos,
      kindledRadius: 5,
      durationTurns: 8,
    };
    sparseEvents.length = 100_000_000;
    const hugeEventsState: RunState = {
      ...stateWithHearths,
      tick: 8,
      lastEvents: sparseEvents as unknown as readonly SimEvent[],
    };
    const t0 = performance.now();
    const hugeVm = projectRunStateToViewModel(hugeEventsState, { content: CONTENT_PACK });
    const liveHugeSource = createLiveViewModelSource(() => hugeEventsState, {
      content: CONTENT_PACK,
    });
    const liveHugeVm = liveHugeSource.getSnapshot();
    const elapsedMs = performance.now() - t0;
    expect(elapsedMs).toBeLessThan(200);
    expect(hugeVm.latestEventLine).toContain('残灯石炉');
    expect(liveHugeVm.latestEventLine).toContain('残灯石炉');

    // 2. Re-entrancy: recursive projectRunStateToViewModel triggered from a getter inside outer lastEvents does NOT corrupt outer evTypes!
    const innerState: RunState = {
      ...stateWithHearths,
      tick: 99,
      lastEvents: [{ type: 'waited', tick: 99 }],
    };
    let innerLine: string | null = null;
    const reentrantTriggerEv: Record<string, unknown> = {
      type: 'courtyard_hearth_kindled',
      hearthId: h0.id,
      pos: h0.pos,
      kindledRadius: 5,
    };
    Object.defineProperty(reentrantTriggerEv, 'durationTurns', {
      enumerable: true,
      get() {
        if (innerLine === null) {
          innerLine = projectRunStateToViewModel(innerState, { content: CONTENT_PACK }).latestEventLine ?? '';
        }
        return 8;
      },
    });
    const outerState: RunState = {
      ...stateWithHearths,
      tick: 15,
      lastEvents: [
        { type: 'moved', floor: 1, dir: 'up', from: h0.pos, to: h0.pos },
        reentrantTriggerEv as unknown as SimEvent,
      ],
    };
    const outerVm = projectRunStateToViewModel(outerState, { content: CONTENT_PACK });
    expect(innerLine).toContain('原地敛息');
    expect(outerVm.latestEventLine).toContain('残灯石炉');
  });

  it('o. [R3 R2-P2-1] resolveExploreLatestEventLine single-reads flipping ev.type and survives throwing ev.type', () => {
    const { stateWithHearths, hearths } = create1FThemedRunWithHearths(20261455);
    const h0 = hearths[0]!;

    // 1. Flipping ev.type ('courtyard_hearth_kindled' on 1st read -> 'attack_resolved' on 2nd read) read strictly 1x
    let evTypeReads = 0;
    const flippingEv: Record<string, unknown> = { hearthId: h0.id, pos: h0.pos };
    Object.defineProperty(flippingEv, 'type', {
      enumerable: true,
      get() {
        evTypeReads += 1;
        return evTypeReads === 1 ? 'courtyard_hearth_kindled' : 'attack_resolved';
      },
    });
    const flippingState: RunState = {
      ...stateWithHearths,
      tick: 20,
      lastEvents: [flippingEv as unknown as SimEvent],
    };
    const rawLine = '#20 燃起残灯石炉（明照5格·8步）· 余温接力护灯照路';
    expect(resolveExploreLatestEventLine(flippingState, rawLine)).toBe(rawLine);
    expect(evTypeReads).toBe(1);

    // 2. Throwing ev.type never throws
    const throwingEv: Record<string, unknown> = {};
    Object.defineProperty(throwingEv, 'type', {
      enumerable: true,
      get() {
        throw new Error('hostile ev.type in resolveExploreLatestEventLine');
      },
    });
    const throwingState: RunState = {
      ...stateWithHearths,
      tick: 21,
      lastEvents: [throwingEv as unknown as SimEvent],
    };
    expect(() => resolveExploreLatestEventLine(throwingState, rawLine)).not.toThrow();
  });
});
