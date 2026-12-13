import { describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { drawBossHudBar, type BossStageHudView } from '../src/render/bossStage';
import * as paletteModule from '../src/render/palette';
import { PALETTE } from '../src/render/palette';
import {
  createRun,
  step,
  type BattleState,
  type BossChargeState,
  type BossInterruptKind,
  type CreatureInstance,
  type RunState,
  type SimEvent,
  type StarterCreatureSpec,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

const ENG_STAT_ABBREV_RE = new RegExp(
  `\\b(?:${['H' + 'P', 'A' + 'T' + 'K', 'D' + 'E' + 'F', 'S' + 'P' + 'D', 'R' + 'N' + 'G', 'D' + 'P' + 'S', 'E' + 'O' + 'T'].join('|')})\\b`,
);
const OLD_FRACTION_WEAK_RE = /再施弱(?:触发|即破)[(（]已\d+\/\d+[)）]/;

function assertCleanPlayerCopy(text: string, label: string): void {
  expect(findForbiddenTerm(text), `${label}: forbidden term`).toBeNull();
  expect(text, `${label}: English stat abbrev`).not.toMatch(ENG_STAT_ABBREV_RE);
  expect(text, `${label}: confusing cur/req weakness fraction`).not.toMatch(OLD_FRACTION_WEAK_RE);
  expect(text, `${label}: leaked undefined`).not.toContain('undefined');
  expect(text, `${label}: leaked NaN`).not.toContain('NaN');
}

function enterFirstBattle(
  seed = 23101,
  starterParty: readonly StarterCreatureSpec[] = [
    { speciesId: 'ember_candle' },
    { speciesId: 'corrode_moss' },
    { speciesId: 'echo_eave' },
  ],
): RunState {
  let state = createRun(seed, {
    starterParty,
    maxFloors: 5,
    content: CONTENT_PACK,
  });
  const d = state.dungeon;
  const enc = d.encounters.find((e) => !e.resolved);
  if (!enc) throw new Error('Expected at least one unresolved encounter');
  const dirs = [
    { dir: 'right' as const, dx: 1, dy: 0 },
    { dir: 'left' as const, dx: -1, dy: 0 },
    { dir: 'down' as const, dx: 0, dy: 1 },
    { dir: 'up' as const, dx: 0, dy: -1 },
  ];
  const q: Array<{ x: number; y: number; path: Array<'up' | 'down' | 'left' | 'right'> }> = [
    { x: d.playerPos.x, y: d.playerPos.y, path: [] },
  ];
  const seen = new Set<string>([`${d.playerPos.x},${d.playerPos.y}`]);
  let route: Array<'up' | 'down' | 'left' | 'right'> = [];
  while (q.length > 0) {
    const cur = q.shift()!;
    if (cur.x === enc.pos.x && cur.y === enc.pos.y) {
      route = cur.path;
      break;
    }
    for (const stepDir of dirs) {
      const nx = cur.x + stepDir.dx;
      const ny = cur.y + stepDir.dy;
      const key = `${nx},${ny}`;
      if (
        nx >= 0 &&
        ny >= 0 &&
        nx < d.width &&
        ny < d.height &&
        d.tiles[ny * d.width + nx] !== 'wall' &&
        !seen.has(key)
      ) {
        seen.add(key);
        q.push({ x: nx, y: ny, path: [...cur.path, stepDir.dir] });
      }
    }
  }
  for (const dir of route) {
    const next = step(state, { type: 'move', dir }, CONTENT_PACK);
    if (next.phase === 'battle') return next;
    state = next;
  }
  throw new Error('Failed to enter battle');
}

function makeCreature(
  speciesId: string,
  uid: string,
  row: 'front' | 'back',
  overrides?: Partial<CreatureInstance>,
): CreatureInstance {
  const sp = CONTENT_PACK.species.find((s) => s.id === speciesId);
  if (!sp) throw new Error(`Unknown species: ${speciesId}`);
  return {
    uid,
    speciesId: sp.id,
    element: sp.element,
    clan: sp.clan,
    row,
    level: 5,
    hp: sp.baseStats.maxHp,
    maxHp: sp.baseStats.maxHp,
    shield: sp.startingShield ?? 0,
    atk: sp.baseStats.atk,
    def: sp.baseStats.def,
    spd: sp.baseStats.spd,
    charge: 2,
    maxCharge: 4,
    weakness: 0,
    hostility: sp.baseHostility,
    skillIds: [...sp.skillIds],
    affixes: [],
    statuses: [],
    powerScaleBp: 10000,
    ...overrides,
  };
}

function buildChargingBossState(opts: {
  readonly bossWeakness: number;
  readonly interruptKinds?: readonly BossInterruptKind[];
  readonly interruptMinWeakness?: number;
  readonly hasLivingAdd?: boolean;
  readonly nonFirstBoss?: boolean;
  readonly addWeakness?: number;
  readonly emitChargeStartedEvent?: boolean;
  readonly eventBossUid?: string;
  readonly nullChargeState?: boolean;
}): RunState {
  const base = enterFirstBattle(23107);
  const boss = makeCreature('corrode_fume', 'foe_boss_fume', 'front', {
    element: 'fire',
    hp: 150,
    maxHp: 300,
    shield: 20,
    weakness: opts.bossWeakness,
  });
  const add = makeCreature('corrode_thorn', 'foe_add_1', 'back', {
    element: 'wood',
    hp: opts.hasLivingAdd === false ? 0 : 60,
    maxHp: 60,
    shield: 0,
    weakness: opts.addWeakness ?? 0,
  });
  const interruptKinds: readonly BossInterruptKind[] = opts.interruptKinds ?? [
    'clear_adds',
    'min_weakness',
    'charge_lock',
  ];
  const charge: BossChargeState = {
    ultimateId: 'fume_blight',
    element: 'fire',
    targetRow: 'all',
    basePower: 280,
    pierceShield: false,
    remainingTurns: 2,
    totalTurns: 2,
    interruptKinds: [...interruptKinds],
    ...(opts.interruptMinWeakness !== undefined
      ? { interruptMinWeakness: opts.interruptMinWeakness }
      : {}),
    backlashDamageBp: 1400,
    backlashWeakness: 2,
    backlashVulnerable: 2,
  };
  const enemies = opts.nonFirstBoss === true ? [add, boss] : [boss, add];
  const battle: BattleState = {
    ...base.battle!,
    isBoss: true,
    enemies,
    pactTargetUid: boss.uid,
    bossState: {
      archetypeId: 'f3_fume',
      bossUid: boss.uid,
      phase: 2,
      maxPhases: 2,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 0,
      summonCount: 1,
      charge: opts.nullChargeState === true ? null : charge,
    },
  };
  const lastEvents: readonly SimEvent[] =
    opts.emitChargeStartedEvent === true
      ? [
          {
            type: 'boss_charge_started',
            bossUid: opts.eventBossUid ?? boss.uid,
            ultimateId: charge.ultimateId,
            element: charge.element,
            remainingTurns: charge.remainingTurns,
            shieldGained: 20,
            interruptKinds: [...interruptKinds],
          },
        ]
      : [];
  return {
    ...base,
    floor: 3,
    tick: 42,
    battle,
    lastEvents,
  };
}

interface RecordedText {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly maxWidth?: number;
  readonly font: string;
}

interface RecordingCanvas {
  readonly ctx: CanvasRenderingContext2D;
  readonly texts: readonly RecordedText[];
  readonly nonFinite: readonly string[];
  measureCalls: number;
  saveDepth: number;
  maxShadowBlur: number;
  readonly measureWidth: (text: string) => number;
}

function createRecordingCanvas(): RecordingCanvas {
  const texts: RecordedText[] = [];
  const nonFinite: string[] = [];
  let tx = 0;
  let ty = 0;
  let font = '12px sans-serif';
  let shadowBlur = 0;
  const stack: Array<{ tx: number; ty: number; font: string; shadowBlur: number }> = [];

  const checkFinite = (label: string, ...vals: number[]): void => {
    for (const v of vals) {
      if (!Number.isFinite(v)) nonFinite.push(`${label}:${String(v)}`);
    }
  };

  const measureWidth = (text: string): number => {
    let width = 0;
    for (let i = 0; i < text.length; i += 1) {
      width += text.charCodeAt(i) > 0x2e7f ? 12 : 7.2;
    }
    return Math.ceil(width);
  };

  const rec: RecordingCanvas = {
    ctx: null as unknown as CanvasRenderingContext2D,
    texts,
    nonFinite,
    measureCalls: 0,
    saveDepth: 0,
    maxShadowBlur: 0,
    measureWidth,
  };

  const noop = (): void => {};
  const grad = { addColorStop: noop };

  const raw = {
    get font() {
      return font;
    },
    set font(v: string) {
      font = v;
    },
    textAlign: 'left',
    textBaseline: 'middle',
    lineWidth: 1,
    lineJoin: 'miter',
    lineCap: 'butt',
    miterLimit: 10,
    globalAlpha: 1,
    fillStyle: PALETTE.inkDeep,
    strokeStyle: PALETTE.inkDeep,
    get shadowBlur() {
      return shadowBlur;
    },
    set shadowBlur(v: number) {
      shadowBlur = v;
      if (v > rec.maxShadowBlur) rec.maxShadowBlur = v;
    },
    shadowColor: 'transparent',
    save: () => {
      rec.saveDepth += 1;
      stack.push({ tx, ty, font, shadowBlur });
    },
    restore: () => {
      rec.saveDepth -= 1;
      const prev = stack.pop();
      if (prev) {
        tx = prev.tx;
        ty = prev.ty;
        font = prev.font;
        shadowBlur = prev.shadowBlur;
      }
    },
    translate: (dx: number, dy: number) => {
      checkFinite('translate', dx, dy);
      tx += dx;
      ty += dy;
    },
    scale: (sx: number, sy: number) => checkFinite('scale', sx, sy),
    rotate: (a: number) => checkFinite('rotate', a),
    beginPath: noop,
    closePath: noop,
    moveTo: (x: number, y: number) => checkFinite('moveTo', x, y),
    lineTo: (x: number, y: number) => checkFinite('lineTo', x, y),
    rect: (x: number, y: number, w: number, h: number) => checkFinite('rect', x, y, w, h),
    roundRect: (x: number, y: number, w: number, h: number) => checkFinite('roundRect', x, y, w, h),
    clip: noop,
    fill: noop,
    stroke: noop,
    fillRect: (x: number, y: number, w: number, h: number) => checkFinite('fillRect', x, y, w, h),
    strokeRect: (x: number, y: number, w: number, h: number) => checkFinite('strokeRect', x, y, w, h),
    setLineDash: noop,
    strokeText: noop,
    drawImage: noop,
    clearRect: noop,
    setTransform: noop,
    createLinearGradient: () => grad,
    createRadialGradient: () => grad,
    bezierCurveTo: noop,
    quadraticCurveTo: noop,
    arc: noop,
    ellipse: noop,
    measureText: (text: string) => {
      rec.measureCalls += 1;
      return { width: measureWidth(text) };
    },
    fillText: (text: string, x: number, y: number, maxWidth?: number) => {
      checkFinite('fillText', x, y);
      if (maxWidth !== undefined) checkFinite('fillText.maxWidth', maxWidth);
      texts.push({ text, x: x + tx, y: y + ty, maxWidth, font });
    },
  };

  (rec as { ctx: CanvasRenderingContext2D }).ctx = raw as unknown as CanvasRenderingContext2D;
  return rec;
}

function makeHudView(overrides: Partial<BossStageHudView> = {}): BossStageHudView {
  return {
    archetypeId: 'f3_fume',
    bossName: '瘴蚀兽',
    bossTitle: '赤瘴荆坛',
    clan: 'corrode',
    element: 'fire',
    hp: 150,
    maxHp: 300,
    shield: 20,
    phase: 2,
    maxPhases: 2,
    phaseTitle: '赤瘴覆坛',
    phaseThresholdsBp: [5000],
    weakness: 5,
    enrageStacks: 0,
    effectiveHostility: 30,
    intentSummary: '蓄力中',
    statuses: [],
    isSelectedTarget: true,
    hasLivingAdds: true,
    charge: {
      ultimateId: 'fume_blight',
      ultimateName: '焦瘴覆阵',
      element: 'fire',
      remainingTurns: 2,
      interruptLabel: '打断：蓄力期再施弱即破(已有5层)',
      targetSummary: '全阵',
      targetRow: 'all',
      estimatedPower: 52,
      pierceShield: false,
    },
    ...overrides,
  };
}

function assertCanvasClean(rec: RecordingCanvas): void {
  expect(rec.saveDepth).toBe(0);
  expect(rec.maxShadowBlur).toBe(0);
  expect(rec.nonFinite).toEqual([]);
}

describe('Commit 23A ([R100-Play-3][P2]): bossStage.charge.interruptLabel upgrades met min_weakness to 蓄力期再施弱即破(已有N层)', () => {
  it('rewrites 施弱至≥req to 蓄力期再施弱即破(已有N层) iff min_weakness is active and curWeak >= requiredWeakness, eliminating 已5/2 fraction', () => {
    // 1. Below threshold -> preserves 施弱至≥2
    const vmUnder0 = projectRunStateToViewModel(
      buildChargingBossState({ bossWeakness: 0, interruptMinWeakness: 2 }),
      { content: CONTENT_PACK },
    );
    expect(vmUnder0.battle?.bossStage?.charge?.interruptLabel).toBe(
      '任一打断：清除护卫 或 施弱至≥2 或 施加封能',
    );
    const vmUnder1 = projectRunStateToViewModel(
      buildChargingBossState({ bossWeakness: 1, interruptMinWeakness: 2 }),
      { content: CONTENT_PACK },
    );
    expect(vmUnder1.battle?.bossStage?.charge?.interruptLabel).toBe(
      '任一打断：清除护卫 或 施弱至≥2 或 施加封能',
    );

    // 2. Exact threshold (cur=2, req=2)
    const vmMet2 = projectRunStateToViewModel(
      buildChargingBossState({ bossWeakness: 2, interruptMinWeakness: 2 }),
      { content: CONTENT_PACK },
    );
    const label2 = vmMet2.battle?.bossStage?.charge?.interruptLabel ?? '';
    expect(label2).toBe('任一打断：清除护卫 或 蓄力期再施弱即破(已有2层) 或 施加封能');
    assertCleanPlayerCopy(label2, 'chargeInterruptLabel cur=2 req=2');

    // 3. Above threshold (cur=5, req=2): eliminates confusing 已5/2!
    const vmMet5 = projectRunStateToViewModel(
      buildChargingBossState({ bossWeakness: 5, interruptMinWeakness: 2 }),
      { content: CONTENT_PACK },
    );
    const label5 = vmMet5.battle?.bossStage?.charge?.interruptLabel ?? '';
    expect(label5).toBe('任一打断：清除护卫 或 蓄力期再施弱即破(已有5层) 或 施加封能');
    expect(label5).not.toContain('已5/2');
    assertCleanPlayerCopy(label5, 'chargeInterruptLabel cur=5 req=2');

    // 4. Single-route min_weakness, default/NaN/clamped thresholds
    const vmSingle5 = projectRunStateToViewModel(
      buildChargingBossState({
        bossWeakness: 5,
        interruptKinds: ['min_weakness'],
        interruptMinWeakness: undefined,
      }),
      { content: CONTENT_PACK },
    );
    expect(vmSingle5.battle?.bossStage?.charge?.interruptLabel).toBe('打断：蓄力期再施弱即破(已有5层)');

    const vmReq3Under = projectRunStateToViewModel(
      buildChargingBossState({
        bossWeakness: 2,
        interruptKinds: ['min_weakness'],
        interruptMinWeakness: 3,
      }),
      { content: CONTENT_PACK },
    );
    expect(vmReq3Under.battle?.bossStage?.charge?.interruptLabel).toBe('打断：施弱至≥3');

    const vmReq3Met = projectRunStateToViewModel(
      buildChargingBossState({
        bossWeakness: 3,
        interruptKinds: ['min_weakness'],
        interruptMinWeakness: 3,
      }),
      { content: CONTENT_PACK },
    );
    expect(vmReq3Met.battle?.bossStage?.charge?.interruptLabel).toBe('打断：蓄力期再施弱即破(已有3层)');

    const vmClampUnder = projectRunStateToViewModel(
      buildChargingBossState({
        bossWeakness: 4,
        interruptKinds: ['min_weakness'],
        interruptMinWeakness: 99,
      }),
      { content: CONTENT_PACK },
    );
    expect(vmClampUnder.battle?.bossStage?.charge?.interruptLabel).toBe('打断：施弱至≥5');

    const vmClampMet = projectRunStateToViewModel(
      buildChargingBossState({
        bossWeakness: 5,
        interruptKinds: ['min_weakness'],
        interruptMinWeakness: 99,
      }),
      { content: CONTENT_PACK },
    );
    expect(vmClampMet.battle?.bossStage?.charge?.interruptLabel).toBe('打断：蓄力期再施弱即破(已有5层)');

    // 5. Non-min_weakness routes stay untouched even with bossWeakness=5
    const vmNoWeak = projectRunStateToViewModel(
      buildChargingBossState({
        bossWeakness: 5,
        interruptKinds: ['shield_break', 'charge_lock'],
        interruptMinWeakness: 2,
      }),
      { content: CONTENT_PACK },
    );
    expect(vmNoWeak.battle?.bossStage?.charge?.interruptLabel).toBe('任一打断：击破护盾 或 施加封能');

    // 6. Dead adds stripped + non-first bossUid reads boss's weakness (not add's)
    const vmNonFirst = projectRunStateToViewModel(
      buildChargingBossState({
        bossWeakness: 5,
        addWeakness: 0,
        nonFirstBoss: true,
        hasLivingAdd: false,
        interruptMinWeakness: 2,
      }),
      { content: CONTENT_PACK },
    );
    expect(vmNonFirst.battle?.bossStage?.charge?.interruptLabel).toBe(
      '任一打断：蓄力期再施弱即破(已有5层) 或 施加封能',
    );
  });
});

describe('Commit 23A (R16 #3 [P2]): boss_charge_started whisper upgrades met min_weakness to 蓄力期再施弱即破(已有N层)', () => {
  it('aligns boss_charge_started whisper with chargeInterruptLabel for curWeak >= requiredWeakness and preserves 施弱至≥req when below threshold', () => {
    // 1. curWeak=5 >= req=2 -> whisper says 蓄力期再施弱即破(已有5层)
    const stateMet5 = buildChargingBossState({
      bossWeakness: 5,
      interruptMinWeakness: 2,
      emitChargeStartedEvent: true,
    });
    const vmMet5 = projectRunStateToViewModel(stateMet5, { content: CONTENT_PACK });
    const whisperMet5 = vmMet5.latestEventLine ?? '';
    expect(whisperMet5).toContain('任一打断：清除护卫 或 蓄力期再施弱即破(已有5层) 或 施加封能');
    expect(whisperMet5).not.toContain('施弱至≥2');
    expect(whisperMet5).not.toContain('已5/2');
    assertCleanPlayerCopy(whisperMet5, 'boss_charge_started whisper cur=5 req=2');
    expect(whisperMet5).toContain(vmMet5.battle!.bossStage!.charge!.interruptLabel);

    // 2. curWeak=1 < req=2 -> whisper preserves 施弱至≥2
    const stateUnder1 = buildChargingBossState({
      bossWeakness: 1,
      interruptMinWeakness: 2,
      emitChargeStartedEvent: true,
    });
    const vmUnder1 = projectRunStateToViewModel(stateUnder1, { content: CONTENT_PACK });
    const whisperUnder1 = vmUnder1.latestEventLine ?? '';
    expect(whisperUnder1).toContain('任一打断：清除护卫 或 施弱至≥2 或 施加封能');
    expect(whisperUnder1).not.toContain('蓄力期再施弱即破');
    assertCleanPlayerCopy(whisperUnder1, 'boss_charge_started whisper cur=1 req=2');

    // 3. Custom requiredWeakness = 3
    const vmReq3Under = projectRunStateToViewModel(
      buildChargingBossState({
        bossWeakness: 2,
        interruptKinds: ['min_weakness'],
        interruptMinWeakness: 3,
        emitChargeStartedEvent: true,
      }),
      { content: CONTENT_PACK },
    );
    expect(vmReq3Under.latestEventLine).toContain('打断：施弱至≥3');

    const vmReq3Met = projectRunStateToViewModel(
      buildChargingBossState({
        bossWeakness: 3,
        interruptKinds: ['min_weakness'],
        interruptMinWeakness: 3,
        emitChargeStartedEvent: true,
      }),
      { content: CONTENT_PACK },
    );
    expect(vmReq3Met.latestEventLine).toContain('打断：蓄力期再施弱即破(已有3层)');
    assertCleanPlayerCopy(vmReq3Met.latestEventLine ?? '', 'boss_charge_started whisper cur=3 req=3');
  });

  it('safely looks up non-first bossUid via ev.bossUid / bossState.bossUid without reading an add weakness', () => {
    // Non-first boss with weakness=4, enemies[0] is add with weakness=0
    const vmBossAtIdx1 = projectRunStateToViewModel(
      buildChargingBossState({
        bossWeakness: 4,
        addWeakness: 0,
        nonFirstBoss: true,
        emitChargeStartedEvent: true,
      }),
      { content: CONTENT_PACK },
    );
    expect(vmBossAtIdx1.latestEventLine).toContain('蓄力期再施弱即破(已有4层)');
    assertCleanPlayerCopy(vmBossAtIdx1.latestEventLine ?? '', 'non-first bossUid cur=4');

    // Empty ev.bossUid falls back safely to bossState.bossUid (still enemies[1])
    const vmFallbackUid = projectRunStateToViewModel(
      buildChargingBossState({
        bossWeakness: 4,
        addWeakness: 0,
        nonFirstBoss: true,
        emitChargeStartedEvent: true,
        eventBossUid: '',
      }),
      { content: CONTENT_PACK },
    );
    expect(vmFallbackUid.latestEventLine).toContain('蓄力期再施弱即破(已有4层)');

    // Converse: add at enemies[0] has weakness=5, boss at enemies[1] has weakness=1 -> MUST stay 施弱至≥2
    const vmAddPolluted = projectRunStateToViewModel(
      buildChargingBossState({
        bossWeakness: 1,
        addWeakness: 5,
        nonFirstBoss: true,
        emitChargeStartedEvent: true,
      }),
      { content: CONTENT_PACK },
    );
    expect(vmAddPolluted.latestEventLine).toContain('施弱至≥2');
    expect(vmAddPolluted.latestEventLine).not.toContain('蓄力期再施弱即破');

    // Null charge on bossState still defaults minWeakness to 2 consistently
    const vmNullCharge = projectRunStateToViewModel(
      buildChargingBossState({
        bossWeakness: 3,
        nonFirstBoss: true,
        emitChargeStartedEvent: true,
        nullChargeState: true,
      }),
      { content: CONTENT_PACK },
    );
    expect(vmNullCharge.latestEventLine).toContain('蓄力期再施弱即破(已有3层)');
  });
});

describe('Commit 23A (@mon-ui [10:15]): bossStage.ts 3-tier pill compaction for 蓄力期再施弱即破(已有N层) with zero-GC steady state', () => {
  it('steps down single-route 蓄力期再施弱即破(已有5层) cleanly across 1280px -> 1024px (Stage-1 再施弱即破) -> 640px/crowded (Stage-2 再施弱)', () => {
    const withAlphaSpy = vi.spyOn(paletteModule, 'withAlpha');
    try {
      for (const rawLabel of [
        '打断：蓄力期再施弱即破(已有5层)',
        '打断：蓄力期再施弱即破（已有5层）',
      ] as const) {
        const singleView = makeHudView({
          charge: {
            ultimateId: 'fume_blight',
            ultimateName: '焦瘴覆阵',
            element: 'fire',
            remainingTurns: 2,
            interruptLabel: rawLabel,
            targetSummary: '全阵',
            targetRow: 'all',
            estimatedPower: 52,
            pierceShield: false,
          },
        });

        // 1. Desktop 1280px spacious: preserves full copy
        const rec1280 = createRecordingCanvas();
        drawBossHudBar(rec1280.ctx, singleView, 0.5, false, 1280);
        const pill1280 = rec1280.texts.find((t) => t.text.startsWith('打断：'));
        expect(pill1280).toBeDefined();
        expect(pill1280!.text).toBe(rawLabel);
        expect(rec1280.measureWidth(pill1280!.text)).toBeLessThanOrEqual(pill1280!.maxWidth!);
        assertCanvasClean(rec1280);

        // 2. Laptop 1024px spacious: Tier-0 collides with headline, steps down cleanly to Tier-1 再施弱即破(已有5层) BEFORE ultra-compact!
        const rec1024 = createRecordingCanvas();
        drawBossHudBar(rec1024.ctx, singleView, 0.5, false, 1024);
        const pill1024 = rec1024.texts.find((t) => t.text.startsWith('打断：'));
        expect(pill1024).toBeDefined();
        expect(pill1024!.text).toBe('打断：再施弱即破(已有5层)');
        expect(rec1024.measureWidth(pill1024!.text)).toBeLessThanOrEqual(pill1024!.maxWidth!);
        assertCanvasClean(rec1024);

        // 3. Narrow 640px: degrades to Tier-2 打断：再施弱
        const rec640 = createRecordingCanvas();
        drawBossHudBar(rec640.ctx, singleView, 0.5, false, 640);
        const pill640 = rec640.texts.find((t) => t.text.startsWith('打断：'));
        expect(pill640).toBeDefined();
        expect(pill640!.text).toBe('打断：再施弱');
        expect(rec640.measureWidth(pill640!.text)).toBeLessThanOrEqual(pill640!.maxWidth!);
        assertCanvasClean(rec640);

        // Zero-GC steady state: frames 2..6 incur zero additional measureText calls
        const warmCalls = rec640.measureCalls;
        for (let f = 2; f <= 6; f += 1) {
          drawBossHudBar(rec640.ctx, singleView, 0.5 + f * 0.016, false, 640);
        }
        expect(rec640.measureCalls).toBe(warmCalls);

        // 4. Crowded 1024px (穿盾 + 后排狙击): degrades to Tier-2 打断：再施弱
        const crowdedSingle = makeHudView({
          archetypeId: 'f5_abyss_fume',
          bossTitle: '双瘴渊主 · 瘴蚀兽',
          element: 'wood',
          phase: 3,
          maxPhases: 3,
          charge: {
            ultimateId: 'abyss_fume_cataclysm',
            ultimateName: '破晓毒渊',
            element: 'wood',
            remainingTurns: 2,
            interruptLabel: rawLabel,
            targetSummary: '后排',
            targetRow: 'back',
            estimatedPower: 92,
            pierceShield: true,
          },
        });
        const recCrowded = createRecordingCanvas();
        drawBossHudBar(recCrowded.ctx, crowdedSingle, 0.5, false, 1024);
        const crowdedPill = recCrowded.texts.find((t) => t.text.startsWith('打断：'));
        expect(crowdedPill).toBeDefined();
        expect(crowdedPill!.text).toBe('打断：再施弱');
        expect(recCrowded.measureWidth(crowdedPill!.text)).toBeLessThanOrEqual(crowdedPill!.maxWidth!);
        assertCanvasClean(recCrowded);
      }

      // 5. Dead-adds stripped into single-route still supports 3-tier step-down
      const strippedSingle = makeHudView({
        hasLivingAdds: false,
        charge: {
          ultimateId: 'fume_blight',
          ultimateName: '焦瘴覆阵',
          element: 'fire',
          remainingTurns: 2,
          interruptLabel: '任一打断：清除护卫 或 蓄力期再施弱即破(已有3层)',
          targetSummary: '全阵',
          targetRow: 'all',
          estimatedPower: 52,
          pierceShield: false,
        },
      });
      const recStrip1024 = createRecordingCanvas();
      drawBossHudBar(recStrip1024.ctx, strippedSingle, 0.5, false, 1024);
      const stripPill1024 = recStrip1024.texts.find((t) => t.text.startsWith('打断：'));
      expect(stripPill1024?.text).toBe('打断：再施弱即破(已有3层)');
      assertCanvasClean(recStrip1024);

      expect(withAlphaSpy).toHaveBeenCalledTimes(0);
    } finally {
      withAlphaSpy.mockRestore();
    }
  });

  it('compacts multi-route 蓄力期再施弱即破(已有5层) to 任一断：水克/再施弱即破(已有5层)/封能 at 1280px and 任一断：水克/再施弱/封能 on crowded 1024px / narrow 640px', () => {
    const withAlphaSpy = vi.spyOn(paletteModule, 'withAlpha');
    try {
      const multi1280View = makeHudView({
        archetypeId: 'f5_abyss_fume',
        bossTitle: '双瘴渊主 · 瘴蚀兽',
        phase: 2,
        maxPhases: 3,
        charge: {
          ultimateId: 'abyss_fume_cataclysm',
          ultimateName: '冥渊覆潮',
          element: 'fire',
          remainingTurns: 2,
          interruptLabel: '任一打断：水行命中 或 蓄力期再施弱即破(已有5层) 或 施加封能',
          targetSummary: '全阵',
          targetRow: 'all',
          estimatedPower: 52,
          pierceShield: false,
        },
      });

      // Desktop 1280px: Stage-1 compact keeps 再施弱即破(已有5层)
      const rec1280 = createRecordingCanvas();
      drawBossHudBar(rec1280.ctx, multi1280View, 0.5, false, 1280);
      const pill1280 = rec1280.texts.find((t) => t.text.startsWith('任一断：'));
      expect(pill1280).toBeDefined();
      expect(pill1280!.text).toBe('任一断：水克/再施弱即破(已有5层)/封能');
      expect(rec1280.measureWidth(pill1280!.text)).toBeLessThanOrEqual(pill1280!.maxWidth!);
      assertCanvasClean(rec1280);

      // Steady state: zero extra measureText calls
      const warm1280 = rec1280.measureCalls;
      for (let f = 2; f <= 5; f += 1) {
        drawBossHudBar(rec1280.ctx, multi1280View, 0.5 + f * 0.016, false, 1280);
      }
      expect(rec1280.measureCalls).toBe(warm1280);

      // Crowded 1024px: Stage-2 ultra-compact
      const crowdedMulti = makeHudView({
        archetypeId: 'f5_abyss_fume',
        bossTitle: '双瘴渊主 · 瘴蚀兽',
        phase: 2,
        maxPhases: 3,
        charge: {
          ultimateId: 'abyss_fume_cataclysm',
          ultimateName: '冥渊覆潮',
          element: 'fire',
          remainingTurns: 2,
          interruptLabel: '任一打断：水行命中 或 蓄力期再施弱即破(已有5层) 或 施加封能',
          targetSummary: '后排',
          targetRow: 'back',
          estimatedPower: 92,
          pierceShield: true,
        },
      });
      const rec1024 = createRecordingCanvas();
      drawBossHudBar(rec1024.ctx, crowdedMulti, 0.5, false, 1024);
      const pill1024 = rec1024.texts.find((t) => t.text.startsWith('任一断：'));
      expect(pill1024).toBeDefined();
      expect(pill1024!.text).toBe('任一断：水克/再施弱/封能');
      expect(rec1024.measureWidth(pill1024!.text)).toBeLessThanOrEqual(pill1024!.maxWidth!);
      assertCanvasClean(rec1024);

      // Narrow 640px: Stage-2 ultra-compact (shortest 3-route pill, fits within readable canvas maxWidth scale >= 0.78)
      const rec640 = createRecordingCanvas();
      drawBossHudBar(rec640.ctx, multi1280View, 0.5, false, 640);
      const pill640 = rec640.texts.find((t) => t.text.startsWith('任一断：'));
      expect(pill640).toBeDefined();
      expect(pill640!.text).toBe('任一断：水克/再施弱/封能');
      expect(pill640!.maxWidth!).toBeGreaterThanOrEqual(rec640.measureWidth(pill640!.text) * 0.78);
      assertCanvasClean(rec640);

      expect(withAlphaSpy).toHaveBeenCalledTimes(0);
    } finally {
      withAlphaSpy.mockRestore();
    }
  });
});
