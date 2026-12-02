/**
 * Round 8 Regression Guards for `dev-qa @ d3256e5`:
 * - Guard #1 (`dev-boss @ 103ba52 / 9a77b05`): `f3_kiln` earth->fire shift, pierce-shield channel, interrupts & save roundtrip
 * - Guard #2 (`mon-core @ 4bcabe6`): `relicSynergyMode` 2/3-piece eval, passives propagation (R35 P1) & zero-RNG opt-in
 * - Guard #3 (`mon-core @ 2710f6f`): `eliteTrialMode` zero-RNG opt-in, accept/leave, rewards & save anti-tamper
 * - Guard #4 (`dev-ui @ debab53` R52): `altarOfferModal` mounted DOM, `AltarOfferView`, whisper hide & `?altar=1`
 * - Guard #5 (`dev-fx @ 0db6446`, `dev-content @ 88662fd`, `dev-world @ 50a51d2`): audio anti-stack, element guard, Boss HUD VFX & 0-charge skills
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: { Scene: class { constructor(_cfg?: unknown) {} }, Scenes: { Events: { SHUTDOWN: 'shutdown', DESTROY: 'destroy' } } },
}));

import { isValidElementId as isValidAudioElementId } from '../../src/audio/elementSfx';
import { NightcodexAudio } from '../../src/audio/synth';
import { CONTENT_PACK } from '../../src/data/content-pack';
import { BATTLE_STAGE_SLOTS, VIEWPORT } from '../../src/render/coords';
import type { ElementId } from '../../src/render/palette';
import { BattleVfxDirector } from '../../src/render/vfx';
import { isValidElementId as isValidVfxElementId } from '../../src/render/vfxElements';
import { RUN_STORAGE_KEY, SAVE_SCHEMA_VERSION, loadRunSave, saveRunState, type StorageLike } from '../../src/save/storage';
import { parseAltarModeQuery } from '../../src/scenes/ExploreScene';
import { resolveEliteTrialVictoryRewards } from '../../src/sim/battle/combat';
import { triggerUnitPassives, type PassiveExecutionState } from '../../src/sim/battle/passives';
import { evaluateRelicSynergies } from '../../src/sim/battle/relicSynergy';
import { resolveWuXingRelation } from '../../src/sim/battle/wuxing';
import {
  advanceBossTurnEnd, applyBossPhaseTransitionIfNeeded, createInitialBossBattleState,
  evaluateBossChargeInterrupt, getBossArchetypeSpec, resolveBossUltimateExecution,
} from '../../src/sim/boss/index';
import {
  createRun, stateHash, step, type CreatureInstance, type Direction, type EncounterNode,
  type Point, type RelicInstance, type RunState, type SimEvent, type StarterCreatureSpec,
} from '../../src/sim/index';
import { mountAltarOfferModal } from '../../src/ui/altarOfferModal';
import { mountHud } from '../../src/ui/hud';
import { projectRunStateToViewModel } from '../../src/ui/liveAdapter';
import type { BattleEventView } from '../../src/ui/viewModel';

const STARTERS: readonly StarterCreatureSpec[] = [{ speciesId: 'corrode_moss' }, { speciesId: 'echo_well' }, { speciesId: 'seal_stele' }];
const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 }, { dir: 'down', dx: 0, dy: 1 }, { dir: 'left', dx: -1, dy: 0 }, { dir: 'right', dx: 1, dy: 0 },
];
const noop = () => {};

function createMemoryStorage(): StorageLike {
  const store = new Map<string, string>();
  return { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => { store.set(k, v); }, removeItem: (k) => { store.delete(k); } };
}

function loadResignedTamperedRun(tampered: unknown): ReturnType<typeof loadRunSave> {
  const storage = createMemoryStorage();
  storage.setItem(RUN_STORAGE_KEY, JSON.stringify({
    schemaVersion: SAVE_SCHEMA_VERSION, savedAt: 1_796_200_000_000, stateHash: stateHash(tampered as RunState), state: tampered,
  }));
  return loadRunSave(storage);
}

function makeUnit(speciesId: string, overrides: Partial<CreatureInstance> = {}): CreatureInstance {
  const sp = CONTENT_PACK.species.find((s) => s.id === speciesId);
  if (!sp) throw new Error(`Unknown speciesId: ${speciesId}`);
  return {
    uid: overrides.uid ?? `u_${speciesId}`, speciesId: sp.id, element: overrides.element ?? sp.element,
    clan: overrides.clan ?? sp.clan, row: overrides.row ?? 'front', level: overrides.level ?? 1,
    hp: overrides.hp ?? sp.baseStats.maxHp, maxHp: overrides.maxHp ?? sp.baseStats.maxHp,
    shield: overrides.shield ?? 0, atk: overrides.atk ?? sp.baseStats.atk,
    def: overrides.def ?? sp.baseStats.def, spd: overrides.spd ?? sp.baseStats.spd,
    charge: overrides.charge ?? 1, maxCharge: overrides.maxCharge ?? 4,
    weakness: overrides.weakness ?? 0, hostility: overrides.hostility ?? sp.baseHostility,
    skillIds: overrides.skillIds ?? [...sp.skillIds], affixes: overrides.affixes ?? [], statuses: overrides.statuses ?? [],
  };
}

const makeRelic = (id: string, active = true): RelicInstance => ({ id, active, charges: 0, maxCharges: null, triggeredCount: 0 });

function stepOntoTile(state: RunState, target: Point, ignorePosKey?: string): RunState {
  const { width, height, tiles, encounters, shrines, sanctuaries, vaults, altars, eliteTrials } = state.dungeon;
  const blocked = new Set<string>([
    ...encounters.filter((e) => !e.resolved).map((e) => `${e.pos.x},${e.pos.y}`),
    ...shrines.filter((s) => !s.claimed).map((s) => `${s.pos.x},${s.pos.y}`),
    ...(sanctuaries ?? []).filter((s) => !s.used).map((s) => `${s.pos.x},${s.pos.y}`),
    ...(vaults ?? []).filter((v) => !v.opened).map((v) => `${v.pos.x},${v.pos.y}`),
    ...(altars ?? []).filter((a) => !a.used).map((a) => `${a.pos.x},${a.pos.y}`),
    ...(eliteTrials ?? []).filter((t) => !t.resolved).map((t) => `${t.pos.x},${t.pos.y}`),
  ]);
  if (ignorePosKey) blocked.delete(ignorePosKey);
  for (const { dir, dx, dy } of DIRS) {
    const nx = target.x - dx, ny = target.y - dy;
    if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
    if (tiles[ny * width + nx] === 'wall' || blocked.has(`${nx},${ny}`)) continue;
    const idx = ny * width + nx, visible = [...state.dungeon.visible], explored = [...state.dungeon.explored];
    visible[idx] = true;
    explored[idx] = true;
    return step({ ...state, dungeon: { ...state.dungeon, playerPos: { x: nx, y: ny }, visible, explored } }, { type: 'move', dir }, CONTENT_PACK);
  }
  throw new Error(`No open walkable neighbor for (${target.x},${target.y})`);
}

function findFloor3KilnBattle(): RunState {
  for (let seed = 1; seed <= 300; seed += 1) {
    let st = createRun(seed, { starterParty: STARTERS, maxFloors: 5, content: CONTENT_PACK });
    for (let f = 1; f < 3; f += 1) {
      st = step({
        ...st,
        dungeon: {
          ...st.dungeon, playerPos: st.dungeon.stairsPos, stairsUnlocked: true,
          encounters: st.dungeon.encounters.map((e) => (e.tier === 'boss' ? { ...e, resolved: true } : e)),
        },
      }, { type: 'interact' }, CONTENT_PACK);
    }
    const boss = st.dungeon.encounters.find((e) => e.tier === 'boss' && !e.resolved && e.speciesId === 'ember_kiln');
    if (boss) {
      const entered = stepOntoTile(st, boss.pos, `${boss.pos.x},${boss.pos.y}`);
      if (entered.phase === 'battle' && entered.battle?.encounterId === boss.id) return entered;
    }
  }
  throw new Error('Could not find Floor 3 ember_kiln boss battle within seeds 1..300');
}

const NOOP_CTX = {
  fillStyle: '', strokeStyle: '', lineWidth: 1, globalAlpha: 1, shadowBlur: 0,
  font: '12px sans-serif', textAlign: 'left', textBaseline: 'alphabetic', lineCap: 'butt', lineJoin: 'miter', miterLimit: 10,
  setTransform: noop, clearRect: noop, fillRect: noop, strokeRect: noop, beginPath: noop, closePath: noop,
  moveTo: noop, lineTo: noop, quadraticCurveTo: noop, bezierCurveTo: noop, arc: noop, ellipse: noop, rect: noop,
  clip: noop, fill: noop, stroke: noop, fillText: noop, strokeText: noop, measureText: (t: string) => ({ width: t.length * 8 }),
  setLineDash: noop, getLineDash: () => [], save: noop, restore: noop, translate: noop, scale: noop, rotate: noop,
  createLinearGradient: () => ({ addColorStop: noop }), createRadialGradient: () => ({ addColorStop: noop }),
} as unknown as CanvasRenderingContext2D;

class FakeEl {
  public readonly tagName: string;
  public id = ''; public className = ''; public hidden = false; public disabled = false;
  public type = ''; public title = ''; public tabIndex = 0; public width = 0; public height = 0;
  public parentNode: FakeEl | null = null;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly attrs = new Map<string, string>();
  public readonly children: FakeEl[] = [];
  public readonly listeners = new Map<string, Set<(ev: unknown) => void>>();
  private _text = '';
  public readonly classList = {
    add: (...t: string[]): void => t.forEach((x) => this.classList.toggle(x, true)),
    remove: (...t: string[]): void => t.forEach((x) => this.classList.toggle(x, false)),
    contains: (t: string): boolean => this.className.split(/\s+/).filter(Boolean).includes(t),
    toggle: (t: string, force?: boolean): boolean => {
      const list = this.className.split(/\s+/).filter(Boolean);
      const has = list.includes(t), want = force === undefined ? !has : force;
      if (want && !has) list.push(t);
      if (!want && has) list.splice(list.indexOf(t), 1);
      this.className = list.join(' ');
      return want;
    },
  };
  constructor(tag: string) { this.tagName = tag.toUpperCase(); }
  public get parentElement(): FakeEl | null { return this.parentNode; }
  public get textContent(): string { return this.children.length === 0 ? this._text : this._text + this.children.map((c) => c.textContent).join(''); }
  public set textContent(v: string) { this._text = v; for (const c of this.children) c.parentNode = null; this.children.length = 0; }
  public appendChild<T extends FakeEl>(c: T): T { c.remove(); c.parentNode = this; this.children.push(c); return c; }
  public replaceChildren(...nodes: FakeEl[]): void { this.textContent = ''; for (const n of nodes) this.appendChild(n); }
  public remove(): void {
    if (!this.parentNode) return;
    const i = this.parentNode.children.indexOf(this);
    if (i >= 0) this.parentNode.children.splice(i, 1);
    this.parentNode = null;
  }
  public setAttribute(k: string, v: string): void { this.attrs.set(k, String(v)); if (k === 'id') this.id = String(v); }
  public getAttribute(k: string): string | null { return this.attrs.get(k) ?? null; }
  public removeAttribute(k: string): void { this.attrs.delete(k); }
  public addEventListener(t: string, fn: (ev: unknown) => void): void { if (!this.listeners.has(t)) this.listeners.set(t, new Set()); this.listeners.get(t)!.add(fn); }
  public removeEventListener(t: string, fn: (ev: unknown) => void): void { this.listeners.get(t)?.delete(fn); }
  public blur = noop;
  public focus = noop;
  public contains(o: FakeEl | null): boolean { for (let c = o; c !== null; c = c.parentNode) if (c === this) return true; return false; }
  public closest(sel: string): FakeEl | null {
    for (let c: FakeEl | null = this; c !== null; c = c.parentNode) {
      if ((sel === '[hidden]' && c.hidden) || (sel === '[role="dialog"]' && c.attrs.get('role') === 'dialog')) return c;
    }
    return null;
  }
  public querySelectorAll(sel: string): FakeEl[] { return sel === '[role="dialog"]' ? this.findAll((e) => e.attrs.get('role') === 'dialog') : []; }
  public getContext(t: string): CanvasRenderingContext2D | null { return this.tagName === 'CANVAS' && t === '2d' ? NOOP_CTX : null; }
  public findAll(pred: (el: FakeEl) => boolean): FakeEl[] {
    const out: FakeEl[] = pred(this) ? [this] : [];
    for (const c of this.children) out.push(...c.findAll(pred));
    return out;
  }
  public findByClass(token: string): FakeEl | null { return this.findAll((e) => e.classList.contains(token))[0] ?? null; }
}

let activeDomRestore: (() => void) | null = null;

function installFakeDom() {
  const saved = {
    window: Object.getOwnPropertyDescriptor(globalThis, 'window'),
    document: Object.getOwnPropertyDescriptor(globalThis, 'document'),
    HTMLElement: Object.getOwnPropertyDescriptor(globalThis, 'HTMLElement'),
    Element: Object.getOwnPropertyDescriptor(globalThis, 'Element'),
  };
  const winListeners = new Map<string, Set<(ev: unknown) => void>>();
  const host = new FakeEl('div');
  const fakeDoc = { activeElement: null, createElement: (t: string) => new FakeEl(t), addEventListener: noop, removeEventListener: noop };
  const fakeWin = {
    innerWidth: 1280, innerHeight: 720, devicePixelRatio: 1, matchMedia: () => ({ matches: false }),
    addEventListener: (t: string, fn: (ev: unknown) => void) => { if (!winListeners.has(t)) winListeners.set(t, new Set()); winListeners.get(t)!.add(fn); },
    removeEventListener: (t: string, fn: (ev: unknown) => void) => { winListeners.get(t)?.delete(fn); },
  };
  Object.defineProperty(globalThis, 'document', { value: fakeDoc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: fakeWin, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeEl, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeEl, configurable: true, writable: true });
  const restore = () => {
    for (const [k, d] of Object.entries(saved)) {
      if (d === undefined) Reflect.deleteProperty(globalThis, k);
      else Object.defineProperty(globalThis, k, d);
    }
    if (activeDomRestore === restore) activeDomRestore = null;
  };
  activeDomRestore = restore;
  const dispatchKeyDown = (init: { key: string; code: string; repeat?: boolean }) => {
    const ev = {
      key: init.key, code: init.code, repeat: Boolean(init.repeat),
      ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, isComposing: false, target: null, defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; }, stopPropagation: noop, stopImmediatePropagation: noop,
    };
    for (const fn of [...(winListeners.get('keydown') ?? [])]) fn(ev);
    return { defaultPrevented: ev.defaultPrevented };
  };
  return { host, dispatchKeyDown, restore };
}

function createMockAudioCtx(initialTime = 3.0) {
  const oscStarts: number[] = [];
  let nodeCount = 0;
  const param = (v: number) => ({
    value: v, setValueAtTime(n: number) { this.value = n; return this; }, linearRampToValueAtTime(n: number) { this.value = n; return this; },
    exponentialRampToValueAtTime(n: number) { this.value = n; return this; }, cancelAndHoldAtTime() { return this; }, cancelScheduledValues() { return this; },
  });
  const base = () => { nodeCount += 1; return { connect: <T>(d: T): T => d, disconnect: noop }; };
  const raw = {
    state: 'running' as AudioContextState, currentTime: initialTime, sampleRate: 44100, destination: base(),
    resume: () => Promise.resolve(), close: () => { raw.state = 'closed'; return Promise.resolve(); },
    createGain: () => ({ ...base(), gain: param(1) }),
    createDynamicsCompressor: () => ({ ...base(), threshold: param(-24), knee: param(30), ratio: param(12), attack: param(0.003), release: param(0.25) }),
    createBiquadFilter: () => ({ ...base(), type: 'lowpass' as BiquadFilterType, frequency: param(350), Q: param(1) }),
    createOscillator: () => ({ ...base(), type: 'sine' as OscillatorType, frequency: param(440), onended: null as unknown, start(w = 0) { oscStarts.push(w); }, stop: noop }),
    createBuffer: (ch: number, len: number, sr: number) => { const chs = Array.from({ length: ch }, () => new Float32Array(len)); return { duration: len / sr, getChannelData: (i: number) => chs[i]! }; },
    createBufferSource: () => ({ ...base(), buffer: null as unknown, loop: false, onended: null as unknown, start: noop, stop: noop }),
  };
  return { ctx: raw as unknown as AudioContext, oscStarts, getNodeCount: () => nodeCount };
}

interface CalloutBox { readonly text: string; readonly left: number; readonly top: number; readonly right: number; readonly bottom: number; }

function createCalloutCanvasSpy() {
  const boxes: CalloutBox[] = [];
  const stack: Array<{ tx: number; ty: number; sx: number; sy: number; font: string }> = [];
  let cur = { tx: 0, ty: 0, sx: 1, sy: 1, font: '700 22px sans-serif' };
  const spy = {
    ...NOOP_CTX,
    get font() { return cur.font; }, set font(v: string) { cur.font = String(v); }, measureText: undefined,
    save() { stack.push({ ...cur }); },
    restore() { cur = stack.pop() ?? { tx: 0, ty: 0, sx: 1, sy: 1, font: '700 22px sans-serif' }; },
    translate(x: number, y: number) { cur.tx += x * cur.sx; cur.ty += y * cur.sy; },
    scale(x: number, y: number) { cur.sx *= x; cur.sy *= y; },
    fillText(text: string, lx: number, ly: number) {
      const m = /(\d+(?:\.\d+)?)px/.exec(cur.font);
      const fs = m ? Number(m[1]) : 16;
      let u = 0;
      for (let i = 0; i < text.length; i += 1) u += text.charCodeAt(i) > 0x2e7f ? 1.0 : 0.62;
      const hw = (Math.abs(lx) + u * fs * 0.5) * cur.sx, hh = fs * 0.5 * cur.sy;
      boxes.push({ text, left: cur.tx - hw, right: cur.tx + hw, top: cur.ty + ly * cur.sy - hh, bottom: cur.ty + ly * cur.sy + hh });
    },
  };
  return { ctx: spy as unknown as CanvasRenderingContext2D, boxes };
}

afterEach(() => { activeDomRestore?.(); });

// Guard #1 (dev-boss @ 103ba52 / 9a77b05): f3_kiln mechanics & save roundtrip
describe('Guard #1: f3_kiln earth->fire shift, pierce-shield channel, interrupts & save roundtrip', () => {
  it('verifies pierce-shield kiln_inferno, all 3 interrupt rules (incl. min_weakness controls), and P1->P2 shift', () => {
    const kiln = makeUnit('ember_kiln', { uid: 'boss_kiln_1', element: 'earth', hp: 120, maxHp: 120, shield: 0 });
    const initBoss = createInitialBossBattleState(3, 'enc_f3_boss_kiln', kiln)!;
    expect(initBoss).toMatchObject({ archetypeId: 'f3_kiln', phase: 1, maxPhases: 2 });

    const started = advanceBossTurnEnd({ bossState: initBoss, enemies: [kiln], battleTurn: 1 });
    expect(started.bossState.charge).toMatchObject({ ultimateId: 'kiln_inferno', element: 'earth', pierceShield: true, remainingTurns: 2, interruptMinWeakness: 2 });

    const ready = advanceBossTurnEnd({ bossState: started.bossState, enemies: started.enemies, battleTurn: 2 });
    const ally = makeUnit('seal_stele', { uid: 'ally_1', hp: 90, maxHp: 90, shield: 30 });
    const ult = resolveBossUltimateExecution({ bossState: ready.bossState, enemies: ready.enemies, partyMembers: [ally], activeIndex: 0, defenseBp: 10000 });
    expect(ult.damageTaken).toBeGreaterThan(0);
    expect(ult.partyMembers[0]!.hp).toBeLessThan(90);
    expect(ult.partyMembers[0]!.shield).toBe(30);
    expect(ult.events.some((e) => e.type === 'attack_resolved' && e.blockedByShield === 0)).toBe(true);
    expect(ult.events.some((e) => e.type === 'boss_ultimate_unleashed' && e.element === 'earth')).toBe(true);

    const backlash = Math.floor((kiln.maxHp * 800) / 10000);
    expect(resolveWuXingRelation('wood', 'earth')).toBe('advantage');
    const cP1 = evaluateBossChargeInterrupt({ bossState: started.bossState, enemies: [kiln], bossShieldBrokenThisAction: false, counterElementHitThisAction: true });
    expect(cP1.interrupted).toBe(true);
    expect(cP1.events[0]).toMatchObject({ type: 'boss_charge_interrupted', reason: 'counter_element', selfDamage: backlash });

    const w1 = evaluateBossChargeInterrupt({ bossState: started.bossState, enemies: [{ ...kiln, weakness: 1 }], bossShieldBrokenThisAction: false, counterElementHitThisAction: false, weaknessAppliedThisAction: true });
    expect(w1.interrupted).toBe(false);
    expect(w1.bossState.charge).not.toBeNull();
    const w2 = evaluateBossChargeInterrupt({ bossState: started.bossState, enemies: [{ ...kiln, weakness: 2 }], bossShieldBrokenThisAction: false, counterElementHitThisAction: false, weaknessAppliedThisAction: true });
    expect(w2.interrupted).toBe(true);
    expect(w2.events[0]).toMatchObject({ type: 'boss_charge_interrupted', reason: 'min_weakness', selfDamage: backlash });

    const locked = evaluateBossChargeInterrupt({ bossState: started.bossState, enemies: [{ ...kiln, statuses: [{ id: 'charge_lock', stacks: 1, duration: 1 }] }], bossShieldBrokenThisAction: false, counterElementHitThisAction: false, chargeLockAppliedThisAction: true });
    expect(locked.interrupted).toBe(true);
    expect(locked.events[0]).toMatchObject({ type: 'boss_charge_interrupted', reason: 'charge_lock', selfDamage: backlash });

    const shifted = applyBossPhaseTransitionIfNeeded({ bossState: started.bossState, enemies: [{ ...kiln, hp: Math.floor(kiln.maxHp / 2), shield: 0 }], floor: 3, content: CONTENT_PACK, nextUidSeed: () => 0x12345678 });
    const expectedKilnP2Shield = getBossArchetypeSpec('f3_kiln')!.phaseTransitions[0]!.shieldGain;
    expect(expectedKilnP2Shield).toBeGreaterThan(0);
    expect(shifted.transitioned).toBe(true);
    expect(shifted.bossState.phase).toBe(2);
    expect(shifted.enemies[0]!.element).toBe('fire');
    expect(shifted.enemies[0]!.shield).toBe(expectedKilnP2Shield);
    expect(shifted.enemies[0]!.statuses.find((s) => s.id === 'ember')?.stacks).toBe(2);
    expect(shifted.bossState.charge?.element).toBe('fire');
    expect(shifted.events).toContainEqual({ type: 'boss_element_shifted', bossUid: kiln.uid, fromElement: 'earth', toElement: 'fire', phase: 2 });

    expect(resolveWuXingRelation('water', 'fire')).toBe('advantage');
    expect(resolveWuXingRelation('wood', 'fire')).toBe('neutral');
    expect(resolveWuXingRelation('metal', 'fire')).toBe('disadvantage');
    const cP2Wood = evaluateBossChargeInterrupt({
      bossState: shifted.bossState,
      enemies: shifted.enemies,
      bossShieldBrokenThisAction: false,
      counterElementHitThisAction: resolveWuXingRelation('wood', shifted.bossState.charge!.element) === 'advantage',
    });
    expect(cP2Wood.interrupted).toBe(false);
    const cP2 = evaluateBossChargeInterrupt({
      bossState: shifted.bossState,
      enemies: shifted.enemies,
      bossShieldBrokenThisAction: false,
      counterElementHitThisAction: resolveWuXingRelation('water', shifted.bossState.charge!.element) === 'advantage',
    });
    expect(cP2.interrupted).toBe(true);
    expect(cP2.events[0]).toMatchObject({ type: 'boss_charge_interrupted', reason: 'counter_element', selfDamage: backlash });
  });

  it('roundtrips shifted P2 f3_kiln bossState via saveRunState->loadRunSave and rejects phase/element tampering', () => {
    const battle = findFloor3KilnBattle();
    const boss = battle.battle!.enemies[0]!;
    const thresholdHp = Math.floor((boss.maxHp * 5000) / 10000);
    const p2State = step({
      ...battle,
      battle: { ...battle.battle!, enemies: [{ ...boss, hp: thresholdHp + 1, shield: 0 }, ...battle.battle!.enemies.slice(1)] },
    }, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    expect(p2State.phase).toBe('battle');
    expect(p2State.battle!.bossState!.phase).toBe(2);
    expect(p2State.battle!.enemies[0]!.element).toBe('fire');

    const storage = createMemoryStorage();
    expect(saveRunState(p2State, storage).ok).toBe(true);
    const loaded = loadRunSave(storage);
    expect(loaded.status).toBe('ok');
    if (loaded.status === 'ok') {
      expect(loaded.data.state.battle?.bossState).toEqual(p2State.battle!.bossState);
      expect(loaded.data.state.battle?.enemies[0]?.element).toBe('fire');
    }

    expect(loadResignedTamperedRun({ ...p2State, battle: { ...p2State.battle!, enemies: [{ ...p2State.battle!.enemies[0]!, element: 'earth' }, ...p2State.battle!.enemies.slice(1)] } }).status).toBe('corrupted');
    expect(loadResignedTamperedRun({ ...p2State, battle: { ...p2State.battle!, bossState: { ...p2State.battle!.bossState!, phase: 1, charge: null } } }).status).toBe('corrupted');
  });
});

// Guard #2 (mon-core @ 4bcabe6): relicSynergyMode eval, passives & zero-RNG
describe('Guard #2: relicSynergyMode 2/3-piece eval, passives propagation (R35 P1) & zero-RNG opt-in', () => {
  const EMBER_R1 = 'relic_moss_gourd', EMBER_R2 = 'relic_blood_wick_bowl', EMBER_R3 = 'relic_ember_tassel';

  it('ignores duplicate/inactive relics, scales ember 2pc->3pc monotonically, and boosts triggerUnitPassives damage', () => {
    const ignored = evaluateRelicSynergies([makeRelic(EMBER_R1, true), makeRelic(EMBER_R1, true), makeRelic(EMBER_R2, false)], CONTENT_PACK);
    expect(ignored.counts.ember).toBe(1);
    expect(ignored.activeTiers).toEqual([]);
    expect(ignored.bonuses).toMatchObject({ offenseBp: 0, selfHpCostDeltaBp: 0 });

    const twoPc = evaluateRelicSynergies([makeRelic(EMBER_R1), makeRelic(EMBER_R2)], CONTENT_PACK);
    expect(twoPc.activeTiers).toEqual([{ tag: 'ember', count: 2, activeTier: 1, nextThreshold: 3 }]);
    expect(twoPc.bonuses).toMatchObject({ offenseBp: 600, selfHpCostDeltaBp: -1500 });

    const threePc = evaluateRelicSynergies([makeRelic(EMBER_R1), makeRelic(EMBER_R2), makeRelic(EMBER_R3)], CONTENT_PACK);
    expect(threePc.activeTiers).toEqual([{ tag: 'ember', count: 3, activeTier: 2, nextThreshold: null }]);
    expect(threePc.bonuses).toMatchObject({ offenseBp: 1200, selfHpCostDeltaBp: -2500 });

    const mkPassive = (relicSynergyMode?: boolean): PassiveExecutionState => ({
      partyMembers: [makeUnit('echo_eave', { uid: 'p0', atk: 50 })], activeIndex: 0,
      enemies: [makeUnit('corrode_moss', { uid: 'e0', element: 'wood', def: 4, hp: 200, maxHp: 200 })],
      enemyShieldBroken: false, enemyAdvantageHits: 0, damageDealt: 0, damageTaken: 0,
      creaturesLost: 0, activeFainted: false, events: [], onHitTriggeredUids: new Set(),
      relics: [makeRelic(EMBER_R1), makeRelic(EMBER_R2)],
      ...(relicSynergyMode === true ? { relicSynergyMode: true } : {}),
    });
    const noSyn = triggerUnitPassives({ state: mkPassive(), ownerSide: 'player', ownerIndex: 0, trigger: 'on_turn_end', depth: 0, content: CONTENT_PACK });
    const withSyn = triggerUnitPassives({ state: mkPassive(true), ownerSide: 'player', ownerIndex: 0, trigger: 'on_turn_end', depth: 0, content: CONTENT_PACK });
    expect(noSyn.damageDealt).toBeGreaterThan(0);
    expect(withSyn.damageDealt).toBeGreaterThan(noSyn.damageDealt);
  });

  it('preserves identical rngState in createRun with vs without relicSynergyMode: true', () => {
    const base = createRun(4242, { starterParty: STARTERS, startingRelicIds: [EMBER_R1, EMBER_R2], maxFloors: 5, content: CONTENT_PACK });
    const opted = createRun(4242, { starterParty: STARTERS, startingRelicIds: [EMBER_R1, EMBER_R2], maxFloors: 5, content: CONTENT_PACK, relicSynergyMode: true });
    expect(opted.rngState).toEqual(base.rngState);
    expect(opted.dungeon.tiles).toEqual(base.dungeon.tiles);
    expect(opted.relicSynergyMode).toBe(true);
    expect('relicSynergyMode' in base).toBe(false);
  });
});

// Guard #3 (mon-core @ 2710f6f): eliteTrialMode lifecycle, rewards & anti-tamper
describe('Guard #3: eliteTrialMode zero-RNG opt-in, accept/leave, rewards & save anti-tamper', () => {
  function findEliteTrialSeed() {
    for (let seed = 1; seed <= 80; seed += 1) {
      const opted = createRun(seed, { starterParty: STARTERS, maxFloors: 5, content: CONTENT_PACK, eliteTrialMode: true });
      if ((opted.dungeon.eliteTrials?.length ?? 0) > 0) {
        return { seed, opted, base: createRun(seed, { starterParty: STARTERS, maxFloors: 5, content: CONTENT_PACK }) };
      }
    }
    throw new Error('Could not find seed with Floor 1 eliteTrial node');
  }

  it('preserves zero-RNG layout parity (incl. Step 9.6 encounter eviction across seeds), supports leave/accept flow, and resolves both reward kinds deterministically', () => {
    const assertEvictionAwareEncounterParity = (
      base: RunState,
      opted: RunState,
    ): boolean => {
      expect(opted.rngState).toEqual(base.rngState);
      expect(opted.dungeon.tiles).toEqual(base.dungeon.tiles);
      expect(base.dungeon.eliteTrials).toBeUndefined();
      const eliteRooms = opted.dungeon.rooms.filter((r) => r.kind === 'elite');
      const inEliteRoom = (p: { x: number; y: number }): boolean =>
        eliteRooms.some(
          (r) => p.x >= r.x && p.x < r.x + r.width && p.y >= r.y && p.y < r.y + r.height,
        );
      expect(opted.dungeon.encounters.length).toBe(base.dungeon.encounters.length);
      let hadEviction = false;
      for (let i = 0; i < base.dungeon.encounters.length; i += 1) {
        const bEnc = base.dungeon.encounters[i]!;
        const oEnc = opted.dungeon.encounters[i]!;
        expect(oEnc.id).toBe(bEnc.id);
        expect(oEnc.speciesId).toBe(bEnc.speciesId);
        expect(oEnc.tier).toBe(bEnc.tier);
        expect(oEnc.aggroRadius).toBe(bEnc.aggroRadius);
        expect(oEnc.aiState).toBe(bEnc.aiState);
        expect(oEnc.resolved).toBe(bEnc.resolved);
        const wasResident = !bEnc.resolved && bEnc.tier !== 'boss' && inEliteRoom(bEnc.pos);
        if (wasResident) {
          hadEviction = true;
        } else {
          expect(oEnc.pos).toEqual(bEnc.pos);
        }
        if (!oEnc.resolved && oEnc.tier !== 'boss') {
          expect(inEliteRoom(oEnc.pos)).toBe(false);
        }
      }
      return hadEviction;
    };

    // Exercise seeds 1..20 so both non-evicted and Step 9.6 evicted elite trial rooms (`4249534`) are strictly verified
    let relocatedSeedsChecked = 0;
    for (let s = 1; s <= 20; s += 1) {
      const optS = createRun(s, { starterParty: STARTERS, maxFloors: 5, content: CONTENT_PACK, eliteTrialMode: true });
      if ((optS.dungeon.eliteTrials?.length ?? 0) === 0) continue;
      const baseS = createRun(s, { starterParty: STARTERS, maxFloors: 5, content: CONTENT_PACK });
      if (assertEvictionAwareEncounterParity(baseS, optS)) {
        relocatedSeedsChecked += 1;
      }
    }
    expect(relocatedSeedsChecked).toBeGreaterThan(0);

    const { seed, base, opted } = findEliteTrialSeed();
    assertEvictionAwareEncounterParity(base, opted);

    const trial = opted.dungeon.eliteTrials![0]!;
    const entered = stepOntoTile(opted, trial.pos, `${trial.pos.x},${trial.pos.y}`);
    expect(entered.pendingEliteTrialId).toBe(trial.id);

    const left = step(entered, { type: 'choose_elite_trial', choice: 'leave' }, CONTENT_PACK);
    expect(left.pendingEliteTrialId).toBeUndefined();
    expect(left.dungeon.eliteTrials!.find((t) => t.id === trial.id)?.resolved).toBe(false);

    const accepted = step(step(left, { type: 'interact' }, CONTENT_PACK), { type: 'choose_elite_trial', choice: 'accept' }, CONTENT_PACK);
    expect(accepted.phase).toBe('battle');
    expect(accepted.battle).toMatchObject({ eliteTrialId: trial.id, eliteTrialKind: trial.kind, eliteTrialRewardKind: trial.rewardKind });
    expect(accepted.battle!.enemies.length).toBe(2);

    const damagedParty = { ...accepted.party, members: accepted.party.members.map((m) => ({ ...m, hp: Math.max(1, Math.floor(m.maxHp / 2)) })) };
    const bondEvents: SimEvent[] = [];
    const bondRes = resolveEliteTrialVictoryRewards({
      battle: { eliteTrialId: trial.id, eliteTrialKind: trial.kind, eliteTrialRewardKind: 'high_bond_sigil' },
      seed, floor: accepted.floor, floorHostility: 25, dungeon: accepted.dungeon, party: damagedParty,
      relics: [], events: bondEvents, content: CONTENT_PACK, floorThemeMode: false,
    });
    expect(bondRes.party.members[0]!.hp).toBeGreaterThan(damagedParty.members[0]!.hp);
    expect(bondRes.floorHostility).toBe(10);
    expect(bondRes.dungeon.eliteTrials!.find((t) => t.id === trial.id)?.resolved).toBe(true);
    expect(bondEvents).toContainEqual(expect.objectContaining({ type: 'elite_trial_resolved', rewardKind: 'high_bond_sigil', hostilityDelta: -15 }));

    const runRare = () => resolveEliteTrialVictoryRewards({
      battle: { eliteTrialId: trial.id, eliteTrialKind: trial.kind, eliteTrialRewardKind: 'rare_relic' },
      seed, floor: accepted.floor, floorHostility: 10, dungeon: accepted.dungeon, party: accepted.party,
      relics: [], events: [], content: CONTENT_PACK, floorThemeMode: false,
    });
    const r1 = runRare(), r2 = runRare();
    expect(r1.relics.length).toBe(1);
    expect(r1.relics[0]!.id).toBe(r2.relics[0]!.id);
    const awarded = CONTENT_PACK.relics.find((r) => r.id === r1.relics[0]!.id);
    expect(awarded?.rarity === 'rare' || awarded?.rarity === 'boss').toBe(true);
  });

  it('rejects re-signed tampered pendingEliteTrialId or eliteTrials when eliteTrialMode !== true', () => {
    const { base, opted } = findEliteTrialSeed();
    const trial = opted.dungeon.eliteTrials![0]!;
    const pendingOptIn = stepOntoTile(opted, trial.pos, `${trial.pos.x},${trial.pos.y}`);
    const storage = createMemoryStorage();
    expect(saveRunState(pendingOptIn, storage).ok).toBe(true);
    expect(loadRunSave(storage).status).toBe('ok');
    expect(loadResignedTamperedRun({ ...base, pendingEliteTrialId: trial.id }).status).toBe('corrupted');
    expect(loadResignedTamperedRun({ ...base, dungeon: { ...base.dungeon, eliteTrials: [trial] } }).status).toBe('corrupted');
  });
});

// Guard #4 (dev-ui @ debab53 R52): altarOfferModal, AltarOfferView & ?altar=1
describe('Guard #4: altarOfferModal mounted DOM, AltarOfferView, whisper hide & ?altar=1', () => {
  function findAltarRun(): RunState {
    for (let seed = 1; seed <= 80; seed += 1) {
      const run = createRun(seed, { starterParty: [{ speciesId: 'corrode_moss' }, { speciesId: 'echo_well' }], maxFloors: 5, content: CONTENT_PACK, altarMode: true });
      if ((run.dungeon.altars?.length ?? 0) > 0) return run;
    }
    throw new Error('Could not find seed with Floor 1 altar node');
  }

  it('parses ?altar=1 query and projects AltarOfferView min-1-HP clamp + floorTelemetry.altarUnspent', () => {
    expect(parseAltarModeQuery('?altar=1')).toBe(true);
    expect(parseAltarModeQuery('?altar=0')).toBe(false);
    expect(parseAltarModeQuery('')).toBe(false);

    const run = findAltarRun();
    const altar = run.dungeon.altars![0]!;
    const lowHpRun: RunState = { ...run, party: { ...run.party, members: [{ ...run.party.members[0]!, hp: 2 }, run.party.members[1]!] } };
    const vm = projectRunStateToViewModel(stepOntoTile(lowHpRun, altar.pos, `${altar.pos.x},${altar.pos.y}`), { content: CONTENT_PACK });
    expect(vm.altarOffer).toMatchObject({ altarId: altar.id, anyClampedToOneHp: true });
    expect(vm.altarOffer!.memberPreviews.length).toBe(2);
    expect(vm.altarOffer!.memberPreviews[0]).toMatchObject({ hpLoss: 1, hpAfter: 1 });
    expect(vm.altarOffer!.memberPreviews[1]!.hpAfter).toBeGreaterThan(1);
    expect(vm.dungeon.floorTelemetry?.altarUnspent).toBe(1);
  });

  it('mounts altarOfferModal shortcuts (swallowing repeats), hides .nc-whisper-bar when open, and renders 血契N chip', () => {
    const { host, dispatchKeyDown } = installFakeDom();
    const run = findAltarRun();
    const altar = run.dungeon.altars![0]!;
    const pending = stepOntoTile(run, altar.pos, `${altar.pos.x},${altar.pos.y}`);
    const openVm = projectRunStateToViewModel(pending, { content: CONTENT_PACK });
    const closedVm = projectRunStateToViewModel(step(pending, { type: 'choose_altar', choice: 'leave' }, CONTENT_PACK), { content: CONTENT_PACK });

    const choices: Array<'offer' | 'leave'> = [];
    const modal = mountAltarOfferModal(host as unknown as HTMLElement, { onChoose: (c) => choices.push(c) });
    const backdrop = host.findByClass('nc-altar-backdrop')!;
    expect(backdrop.hidden).toBe(true);
    modal.update(openVm.altarOffer!);
    expect(backdrop.hidden).toBe(false);

    dispatchKeyDown({ key: '1', code: 'Digit1' });
    expect(dispatchKeyDown({ key: '1', code: 'Digit1', repeat: true }).defaultPrevented).toBe(true);
    dispatchKeyDown({ key: '2', code: 'Digit2' });
    dispatchKeyDown({ key: '0', code: 'Digit0' });
    dispatchKeyDown({ key: 'S', code: 'KeyS' });
    dispatchKeyDown({ key: 'Escape', code: 'Escape' });
    expect(dispatchKeyDown({ key: 'Escape', code: 'Escape', repeat: true }).defaultPrevented).toBe(true);
    expect(choices).toEqual(['offer', 'leave', 'leave', 'leave', 'leave']);
    modal.update(null);
    expect(backdrop.hidden).toBe(true);
    modal.destroy();

    const hudHost = new FakeEl('div');
    const hud = mountHud(hudHost as unknown as HTMLElement);
    hud.update(closedVm);
    expect(hudHost.findByClass('nc-whisper-bar')!.hidden).toBe(false);
    expect(hudHost.findByClass('nc-floor-chip--altar')?.textContent).toBe('血契1');
    hud.update(openVm);
    expect(hudHost.findByClass('nc-whisper-bar')!.hidden).toBe(true);
    expect(hudHost.findByClass('nc-floor-chip--altar')?.textContent).toBe('血契1');
    hud.destroy();
  });
});

// Guard #5 (dev-fx @ 0db6446, dev-content @ 88662fd, dev-world @ 50a51d2)
describe('Guard #5: audio bidirectional anti-stack, element guards, Boss HUD VFX clearance & zero-charge ember skills', () => {
  it('enforces bidirectional Math.abs cue anti-stack stagger/cap and rejects prototype/invalid elements', () => {
    for (const bad of ['__proto__', 'constructor', 'shadow'] as const) {
      expect(isValidAudioElementId(bad)).toBe(false);
      expect(isValidVfxElementId(bad)).toBe(false);
    }
    for (const good of ['metal', 'wood', 'water', 'fire', 'earth'] as const) {
      expect(isValidAudioElementId(good)).toBe(true);
      expect(isValidVfxElementId(good)).toBe(true);
    }

    const mock = createMockAudioCtx(3.0);
    const audio = new NightcodexAudio({ createContext: () => mock.ctx });
    expect(audio.unlock()).toBe(true);

    expect(audio.playCue('boss-gong', { delaySec: 0.08 })).toBe(true);
    const n1 = mock.oscStarts.length;
    expect(mock.oscStarts[n1 - 1]).toBeCloseTo(3.08, 6);
    expect(audio.playCue('boss-gong', { delaySec: 0.07 })).toBe(true);
    expect(mock.oscStarts[n1]!).toBeGreaterThanOrEqual(3.08 + 0.045 - 1e-6);
    const beforeCap = mock.oscStarts.length;
    expect(audio.playCue('boss-gong', { delaySec: 0.06 })).toBe(false);
    expect(mock.oscStarts.length).toBe(beforeCap);

    const nodesBefore = mock.getNodeCount();
    for (const bad of ['__proto__', 'constructor', 'shadow'] as const) {
      expect(audio.playElementalCombatSfx({ element: bad as unknown as ElementId })).toBe(false);
    }
    expect(mock.getNodeCount()).toBe(nodesBefore);
    expect(audio.playElementalCombatSfx({ element: 'fire' })).toBe(true);
    expect(mock.getNodeCount()).toBeGreaterThan(nodesBefore);
    audio.dispose();
  });

  it('keeps drawn BattleVfxDirector callout bounds clear of Boss HUD rect (x:234..946, y:96..192) when setBossHudActive(true)', () => {
    const overlapsBossHud = (b: CalloutBox) => b.right > 234 && b.left < 946 && b.bottom > 96 && b.top < 192;
    const mkEvt = (id: string, kind: BattleEventView['kind'], value: number | null, label = ''): BattleEventView => ({
      id, kind, sourceId: 'u_ally', targetId: 'u_boss', value, effectiveness: kind === 'crit' ? 'advantage' : 'neutral', label,
    });

    const ctrlVfx = new BattleVfxDirector();
    ctrlVfx.trigger(mkEvt('ctrl_1', 'hit', 24), { sourcePos: BATTLE_STAGE_SLOTS.foeFront, targetPos: { x: 430, y: 205 }, element: 'fire' });
    const ctrlSpy = createCalloutCanvasSpy();
    ctrlVfx.draw(ctrlSpy.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(ctrlSpy.boxes.some(overlapsBossHud)).toBe(true);

    const vfx = new BattleVfxDirector();
    vfx.setBossHudActive(true);
    vfx.trigger(mkEvt('b1', 'hit', 24), { sourcePos: BATTLE_STAGE_SLOTS.foeFront, targetPos: { x: 430, y: 205 }, element: 'fire' });
    vfx.trigger(mkEvt('b2', 'crit', 52), { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'water' });
    vfx.trigger(mkEvt('b3', 'shield_break', null, '破盾'), { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: { x: 780, y: 210 }, element: 'wood' });
    vfx.trigger(mkEvt('b4', 'weakness_add', 2, '弱+2'), { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'earth' });
    const bossSpy = createCalloutCanvasSpy();
    for (const dt of [0, 55, 55, 110, 160]) {
      if (dt > 0) vfx.update(dt);
      vfx.draw(bossSpy.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    }
    expect(bossSpy.boxes.length).toBeGreaterThanOrEqual(4);
    expect(bossSpy.boxes.filter(overlapsBossHud)).toEqual([]);
  });

  it('maps ember_knead & ember_snuff to chargeGain: 0 in CONTENT_PACK.skills and grants +0 charge via live step()', () => {
    expect(CONTENT_PACK.skills.find((s) => s.id === 'ember_knead')).toMatchObject({ cost: { type: 'none' }, chargeGain: 0 });
    expect(CONTENT_PACK.skills.find((s) => s.id === 'ember_snuff')).toMatchObject({ cost: { type: 'none' }, chargeGain: 0 });

    const hasChargeLockSkill = (spId: string) =>
      CONTENT_PACK.species.find((s) => s.id === spId)?.skillIds.some((sk) =>
        CONTENT_PACK.skills.find((d) => d.id === sk)?.effects?.some((ef) => ef.kind === 'apply_status' && ef.statusId === 'charge_lock'),
      ) === true;

    const castZeroCharge = (speciesId: string, skillId: string) => {
      const run = createRun(77, { starterParty: [{ speciesId }, { speciesId: 'seal_stele' }], maxFloors: 5, content: CONTENT_PACK });
      const enc: EncounterNode =
        run.dungeon.encounters.find((e) => !e.resolved && e.tier === 'common' && !hasChargeLockSkill(e.speciesId)) ??
        run.dungeon.encounters.find((e) => !e.resolved && e.tier === 'common')!;
      const battle = stepOntoTile(run, enc.pos, `${enc.pos.x},${enc.pos.y}`);
      const before = battle.party.members[0]!;
      expect(before.skillIds[0]).toBe(skillId);
      expect(before.charge).toBeLessThan(before.maxCharge);

      const after = step(battle, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
      expect(after.lastEvents.some((e) => e.type === 'attack_resolved' && e.skillId === skillId)).toBe(true);
      const afterCaster = after.party.members[0]!;
      expect(afterCaster.hp).toBeGreaterThan(0);
      expect(afterCaster.statuses.some((s) => s.id === 'charge_lock')).toBe(false);
      expect(afterCaster.charge).toBe(before.charge);
    };

    castZeroCharge('ember_clay', 'ember_knead');
    castZeroCharge('ember_lamp', 'ember_snuff');
  });
});
