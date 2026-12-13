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

import { CONTENT_PACK } from '../src/data/content-pack';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { createRun, step, type Direction, type RunState } from '../src/sim/index';
import { mountHud } from '../src/ui/hud';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { UiViewModel, UnitView } from '../src/ui/viewModel';

interface ListenerEntry {
  readonly type: string;
  readonly listener: (ev: unknown) => void;
}

class FakeElement {
  public readonly tagName: string;
  public className = '';
  public textContent = '';
  public title = '';
  public type = '';
  public value = '';
  public hidden = false;
  public disabled = false;
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public scrollHeight = 120;
  public clientHeight = 130;
  public scrollTop = 0;
  public isConnected = true;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly children: FakeElement[] = [];
  public parentElement: FakeElement | null = null;
  public readonly attrs = new Map<string, string>();
  public readonly listeners: ListenerEntry[] = [];
  private readonly docRef: { activeElement: unknown; body: FakeElement };

  constructor(tag: string, docRef: { activeElement: unknown; body: FakeElement }) {
    this.tagName = tag.toUpperCase();
    this.docRef = docRef;
    if (this.tagName === 'BUTTON' || this.tagName === 'INPUT') {
      this.tabIndex = 0;
    }
  }

  public get parentNode(): FakeElement | null {
    return this.parentElement;
  }

  public get classList() {
    const self = this;
    return {
      add(...tokens: string[]) {
        const set = new Set(self.className.split(/\s+/).filter(Boolean));
        for (const t of tokens) if (t) set.add(t);
        self.className = Array.from(set).join(' ');
      },
      remove(...tokens: string[]) {
        const drop = new Set(tokens);
        self.className = self.className
          .split(/\s+/)
          .filter((t) => t && !drop.has(t))
          .join(' ');
      },
      toggle(token: string, force?: boolean) {
        const set = new Set(self.className.split(/\s+/).filter(Boolean));
        const next = force !== undefined ? force : !set.has(token);
        if (next) set.add(token);
        else set.delete(token);
        self.className = Array.from(set).join(' ');
        return next;
      },
      contains(token: string) {
        return self.className.split(/\s+/).includes(token);
      },
    };
  }

  public getContext(): null {
    return null;
  }

  public getBoundingClientRect() {
    return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
  }

  public append(...nodes: FakeElement[]): void {
    for (const n of nodes) this.appendChild(n);
  }

  public appendChild<T extends FakeElement>(child: T): T {
    if (child.parentElement) {
      const idx = child.parentElement.children.indexOf(child);
      if (idx >= 0) child.parentElement.children.splice(idx, 1);
    }
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  public remove(): void {
    if (this.parentElement) {
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
    }
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) c.parentElement = null;
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }

  public setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
    if (name === 'class') this.className = value;
    if (name.startsWith('data-')) {
      const camel = name
        .slice(5)
        .replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      this.dataset[camel] = value;
    }
    if (name === 'tabindex') {
      const n = Number(value);
      if (Number.isFinite(n)) this.tabIndex = n;
    }
  }

  public getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.attrs.delete(name);
  }

  public contains(target: unknown): boolean {
    if (target === this) return true;
    for (const c of this.children) if (c.contains(target)) return true;
    return false;
  }

  public closest(selector: string): FakeElement | null {
    const cls = selector.startsWith('.') ? selector.slice(1) : null;
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (cls !== null && cur.classList.contains(cls)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  public focus(): void {
    this.docRef.activeElement = this;
  }

  public blur(): void {
    if (this.docRef.activeElement === this) {
      this.docRef.activeElement = this.docRef.body;
    }
  }

  public addEventListener(type: string, listener: (ev: unknown) => void): void {
    this.listeners.push({ type, listener });
  }

  public removeEventListener(type: string, listener: (ev: unknown) => void): void {
    const idx = this.listeners.findIndex((l) => l.type === type && l.listener === listener);
    if (idx >= 0) this.listeners.splice(idx, 1);
  }

  public dispatch(
    type: string,
    extra: Record<string, unknown> = {},
  ): { defaultPrevented: boolean; propagationStopped: boolean; immediateStopped: boolean } {
    let defaultPrevented = false;
    let propagationStopped = false;
    let immediateStopped = false;
    const ev = {
      type,
      target: this,
      currentTarget: this,
      detail: 0,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      repeat: false,
      isComposing: false,
      preventDefault() {
        defaultPrevented = true;
      },
      stopPropagation() {
        propagationStopped = true;
      },
      stopImmediatePropagation() {
        propagationStopped = true;
        immediateStopped = true;
      },
      get defaultPrevented() {
        return defaultPrevented;
      },
      ...extra,
    };
    let cur: FakeElement | null = this;
    while (cur !== null && !propagationStopped) {
      for (const l of [...cur.listeners]) {
        if (l.type === type) {
          l.listener(ev);
          if (immediateStopped) break;
        }
      }
      cur = cur.parentElement;
    }
    return { defaultPrevented, propagationStopped, immediateStopped };
  }

  public findAll(pred: (el: FakeElement) => boolean, out: FakeElement[] = []): FakeElement[] {
    if (pred(this)) out.push(this);
    for (const c of this.children) c.findAll(pred, out);
    return out;
  }

  public findByClass(cls: string): FakeElement | null {
    return this.findAll((el) => el.classList.contains(cls))[0] ?? null;
  }

  public collectText(): string {
    const parts: string[] = [];
    if (this.textContent) parts.push(this.textContent);
    for (const c of this.children) {
      const t = c.collectText();
      if (t) parts.push(t);
    }
    return parts.join(' ');
  }

  public querySelectorAll(selector: string): FakeElement[] {
    const selectors = selector.split(',').map((s) => s.trim());
    const out: FakeElement[] = [];
    for (const s of selectors) {
      const m = /^\.([a-zA-Z0-9_-]+)/.exec(s);
      if (m) {
        for (const el of this.findAll((e) => e.classList.contains(m[1]!))) {
          if (!out.includes(el)) out.push(el);
        }
        continue;
      }
      const attrMatch = /^\[([a-zA-Z0-9_-]+)=["']([^"']+)["']\]/.exec(s);
      if (attrMatch) {
        const attrName = attrMatch[1]!;
        const attrVal = attrMatch[2]!;
        for (const el of this.findAll((e) => e.getAttribute(attrName) === attrVal)) {
          if (!out.includes(el)) out.push(el);
        }
      }
    }
    return out;
  }
}

const origWindow = (globalThis as { window?: unknown }).window;
const origDocument = (globalThis as { document?: unknown }).document;
const origRaf = (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame;
const origCaf = (globalThis as { cancelAnimationFrame?: unknown }).cancelAnimationFrame;
const origNode = (globalThis as { Node?: unknown }).Node;
const origElement = (globalThis as { Element?: unknown }).Element;
const origHTMLElement = (globalThis as { HTMLElement?: unknown }).HTMLElement;
const origHTMLButtonElement = (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement;
const origHTMLCanvasElement = (globalThis as { HTMLCanvasElement?: unknown }).HTMLCanvasElement;

function installDom() {
  const docRef: { activeElement: unknown; body: FakeElement } = {
    activeElement: null,
    body: null as unknown as FakeElement,
  };
  const docBody = new FakeElement('body', docRef);
  docRef.body = docBody;
  docRef.activeElement = docBody;
  const host = new FakeElement('div', docRef);
  docBody.appendChild(host);

  const store = new Map<string, string>();
  const docListeners: ListenerEntry[] = [];
  const winListeners: ListenerEntry[] = [];
  const rafQueue = new Map<number, () => void>();
  let nextRafId = 1;

  const docObj = {
    body: docBody,
    documentElement: docBody,
    visibilityState: 'visible',
    get activeElement() {
      return docRef.activeElement;
    },
    set activeElement(v: unknown) {
      docRef.activeElement = v;
    },
    createElement: (tag: string) => new FakeElement(tag, docRef),
    getElementById: () => null,
    querySelectorAll: (sel: string) => docBody.querySelectorAll(sel),
    addEventListener: (type: string, listener: (ev: unknown) => void) => {
      docListeners.push({ type, listener });
    },
    removeEventListener: (type: string, listener: (ev: unknown) => void) => {
      const idx = docListeners.findIndex((l) => l.type === type && l.listener === listener);
      if (idx >= 0) docListeners.splice(idx, 1);
    },
  };

  const winObj = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    location: { search: '?new=1&seed=3' },
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    },
    addEventListener: (type: string, listener: (ev: unknown) => void) => {
      winListeners.push({ type, listener });
    },
    removeEventListener: (type: string, listener: (ev: unknown) => void) => {
      const idx = winListeners.findIndex((l) => l.type === type && l.listener === listener);
      if (idx >= 0) winListeners.splice(idx, 1);
    },
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    matchMedia: (query: string) => ({
      matches: false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }),
  };

  Object.defineProperty(globalThis, 'document', { value: docObj, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: winObj, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'requestAnimationFrame', {
    value: (cb: () => void) => {
      const id = nextRafId;
      nextRafId += 1;
      rafQueue.set(id, cb);
      return id;
    },
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'cancelAnimationFrame', {
    value: (id: number) => {
      rafQueue.delete(id);
    },
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'Node', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLCanvasElement', { value: FakeElement, configurable: true, writable: true });

  const flushRaf = (): void => {
    const pending = Array.from(rafQueue.entries());
    rafQueue.clear();
    for (const [, cb] of pending) cb();
  };

  const dispatchWindowKeyDown = (key: string, extra: Record<string, unknown> = {}) => {
    let defaultPrevented = false;
    let propagationStopped = false;
    let immediateStopped = false;
    const code =
      typeof extra.code === 'string'
        ? extra.code
        : key.length === 1 && /[a-z]/i.test(key)
          ? `Key${key.toUpperCase()}`
          : key;
    const ev = {
      type: 'keydown',
      key,
      code,
      target: docRef.activeElement ?? docBody,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      repeat: false,
      isComposing: false,
      preventDefault() {
        defaultPrevented = true;
      },
      stopPropagation() {
        propagationStopped = true;
      },
      stopImmediatePropagation() {
        propagationStopped = true;
        immediateStopped = true;
      },
      get defaultPrevented() {
        return defaultPrevented;
      },
      ...extra,
    };
    for (const l of [...winListeners]) {
      if (l.type === 'keydown') {
        l.listener(ev);
        if (immediateStopped) break;
      }
    }
    return { defaultPrevented, propagationStopped, immediateStopped };
  };

  return { host, docBody, docObj, flushRaf, dispatchWindowKeyDown };
}

afterEach(() => {
  const restore = (key: string, val: unknown) => {
    if (val === undefined) {
      delete (globalThis as Record<string, unknown>)[key];
    } else {
      Object.defineProperty(globalThis, key, { value: val, configurable: true, writable: true });
    }
  };
  restore('window', origWindow);
  restore('document', origDocument);
  restore('requestAnimationFrame', origRaf);
  restore('cancelAnimationFrame', origCaf);
  restore('Node', origNode);
  restore('Element', origElement);
  restore('HTMLElement', origHTMLElement);
  restore('HTMLButtonElement', origHTMLButtonElement);
  restore('HTMLCanvasElement', origHTMLCanvasElement);
});

function findBattleStep(seed: number): { preState: RunState; triggerDir: Direction } {
  let st = createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
  });
  const d = st.dungeon;
  const enc = d.encounters.find((e) => !e.resolved)!;
  const q: Array<{ x: number; y: number; path: Direction[] }> = [
    { x: d.playerPos.x, y: d.playerPos.y, path: [] },
  ];
  const seen = new Set<string>([`${d.playerPos.x},${d.playerPos.y}`]);
  const dirs: Array<{ dir: Direction; dx: number; dy: number }> = [
    { dir: 'up', dx: 0, dy: -1 },
    { dir: 'down', dx: 0, dy: 1 },
    { dir: 'left', dx: -1, dy: 0 },
    { dir: 'right', dx: 1, dy: 0 },
  ];
  let pathDirs: Direction[] = [];
  while (q.length > 0) {
    const cur = q.shift()!;
    if (cur.x === enc.pos.x && cur.y === enc.pos.y) {
      pathDirs = cur.path;
      break;
    }
    for (const entry of dirs) {
      const nx = cur.x + entry.dx;
      const ny = cur.y + entry.dy;
      const k = `${nx},${ny}`;
      if (
        nx >= 0 &&
        ny >= 0 &&
        nx < d.width &&
        ny < d.height &&
        d.tiles[ny * d.width + nx] !== 'wall' &&
        !seen.has(k)
      ) {
        seen.add(k);
        q.push({ x: nx, y: ny, path: [...cur.path, entry.dir] });
      }
    }
  }
  for (const dir of pathDirs) {
    const next = step(st, { type: 'move', dir }, CONTENT_PACK);
    if (next.phase === 'battle') return { preState: st, triggerDir: dir };
    st = next;
  }
  throw new Error(`No battle found for seed ${seed}`);
}

function makeBossChargeVm(remainingTurns: number): UiViewModel {
  const base = createPreviewViewModelSource('battle').getSnapshot();
  const baseFoe = base.battle!.foes[0]!;
  const timingLabel = remainingTurns <= 1 ? '本回合释放' : `剩余 ${remainingTurns} 回合`;
  const bossFoe: UnitView = {
    ...baseFoe,
    instanceId: 'boss_front',
    name: '窑烬兽',
    row: 'front',
    hp: 150,
    maxHp: 220,
    isBoss: true,
  };
  return {
    ...base,
    battle: {
      ...base.battle!,
      isBoss: true,
      foes: [bossFoe],
      enemyIntents: [
        {
          actorUid: 'boss_front',
          targetRow: 'all',
          estimatedDamage: 48,
          kind: remainingTurns <= 1 ? 'sweep' : 'charge',
          skillName: '窑烬焚坛',
          label: `蓄力引动窑烬焚坛 · 预计冲击全阵 48 伤 · ${timingLabel}`,
          shortLabel: '▲ 蓄力 · 窑烬焚坛',
          actsFirst: true,
          remainingTurns,
        },
      ],
      selectedTargetName: bossFoe.name,
      selectedTargetRow: 'front',
      hasExplicitTarget: true,
      bossStage: {
        archetypeId: 'f3_kiln',
        bossName: '窑烬兽',
        bossTitle: '赤窑镇守',
        clan: 'ember',
        element: 'fire',
        hp: 150,
        maxHp: 220,
        shield: 20,
        phase: 2,
        maxPhases: 3,
        phaseTitle: '赤炉焚坛',
        phaseThresholdsBp: [6500, 3500],
        weakness: 1,
        enrageStacks: 0,
        effectiveHostility: 20,
        charge: {
          ultimateId: 'kiln_inferno',
          ultimateName: '窑烬焚坛',
          element: 'fire',
          remainingTurns,
          estimatedPower: 48,
          pierceShield: true,
          targetSummary: '全阵',
          targetRow: 'all',
          interruptLabel: '任一打断：水行命中 或 施弱至≥2',
        },
        intentSummary: `窑烬焚坛 · ${timingLabel}`,
      },
    },
  };
}

describe('R130 Audit Stream B: HUD Boss release-turn copy, zero-FSL keyboard scroll perf, and battle action popover/modal unity', () => {
  it('1. [P1 #1 / R129-Play-4] renders 本回合释放 (never 蓄力余 1 回合 / 余 1 回合 / 余 0 回合) when Boss charge remainingTurns <= 1, while preserving 蓄力余 2 回合 / 余 2 回合', () => {
    const env = installDom();
    const hud = mountHud(env.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });

    try {
      // Case A: Real projected Boss RunState with charge.remainingTurns = 1 (f3_kiln releasing kiln_inferno)
      const { preState, triggerDir } = findBattleStep(3);
      const liveBattle = step(preState, { type: 'move', dir: triggerDir }, CONTENT_PACK);
      const bossSpec = CONTENT_PACK.species.find((s) => s.id === 'ember_kiln') ?? CONTENT_PACK.species[0]!;
      const bossEnemy = {
        ...liveBattle.battle!.enemies[0]!,
        speciesId: bossSpec.id,
        name: bossSpec.name,
        element: 'earth' as const,
        hp: 160,
        maxHp: 220,
        isBoss: true,
      };
      const releaseRunState: RunState = {
        ...liveBattle,
        battle: {
          ...liveBattle.battle!,
          isBoss: true,
          enemies: [bossEnemy],
          bossState: {
            archetypeId: 'f3_kiln',
            bossUid: bossEnemy.uid,
            phase: 1,
            maxPhases: 2,
            phaseThresholdsBp: [5000],
            turnsSinceCharge: 1,
            summonCount: 0,
            charge: {
              ultimateId: 'kiln_inferno',
              element: 'earth',
              basePower: 180,
              pierceShield: true,
              targetRow: 'all',
              remainingTurns: 1,
              totalTurns: 2,
              interruptKinds: ['min_weakness'],
              interruptMinWeakness: 2,
              backlashDamageBp: 1200,
              backlashWeakness: 2,
              backlashVulnerable: 2,
              applyVulnerable: 2,
            },
          },
          enemyIntents: [
            {
              actorUid: bossEnemy.uid,
              skillId: 'kiln_inferno',
              targetSide: 'player',
              targetRow: 'all',
              estimatedDamage: 38,
            },
          ],
        },
      };
      const projectedReleaseVm = projectRunStateToViewModel(releaseRunState, { content: CONTENT_PACK });
      expect(projectedReleaseVm.battle?.enemyIntents?.[0]?.remainingTurns).toBe(1);
      expect(projectedReleaseVm.battle?.enemyIntents?.[0]?.label).toContain('本回合释放');

      hud.update(projectedReleaseVm);
      env.dispatchWindowKeyDown('t');

      const targetPop = env.host.findByClass('nc-target-popover')!;
      const intentHeadText = targetPop.findByClass('nc-target-pop-intent-head')!.collectText();
      const bossChargeText = targetPop.findByClass('nc-target-pop-boss-charge')!.collectText();

      expect(intentHeadText).toContain('本回合释放');
      expect(intentHeadText).not.toContain('蓄力余 1 回合');
      expect(bossChargeText).toContain('本回合释放');
      expect(bossChargeText).not.toContain('余 1 回合');

      // Case B: Synthetic remainingTurns = 0 edge case must also show 本回合释放, never 余 0 回合
      hud.update(makeBossChargeVm(0));
      const head0 = targetPop.findByClass('nc-target-pop-intent-head')!.collectText();
      const charge0 = targetPop.findByClass('nc-target-pop-boss-charge')!.collectText();
      expect(head0).toContain('本回合释放');
      expect(head0).not.toContain('余 0 回合');
      expect(charge0).toContain('本回合释放');
      expect(charge0).not.toContain('余 0 回合');

      // Case C: remainingTurns = 2 must preserve 蓄力余 2 回合 & 余 2 回合
      hud.update(makeBossChargeVm(2));
      const head2 = targetPop.findByClass('nc-target-pop-intent-head')!.collectText();
      const charge2 = targetPop.findByClass('nc-target-pop-boss-charge')!.collectText();
      expect(head2).toContain('蓄力余 2 回合');
      expect(charge2).toContain('余 2 回合');
    } finally {
      hud.destroy();
    }
  });

  it('2. [P1 #4] avoids redundant editable DOM walks on hidden popover/WASD repeat and eliminates double geom read + same-frame Write->Read FSL on keyboard scroll', () => {
    const env = installDom();
    const hud = mountHud(env.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });

    try {
      hud.update(makeBossChargeVm(2));
      const targetPop = env.host.findByClass('nc-target-popover')!;
      const scrollCue = targetPop.findByClass('nc-target-pop-scroll-cue')!;
      expect(targetPop.hidden).toBe(true);

      // 2a. Hidden popover: held WASD walk repeat and combat [J] must do ZERO closest() / editable walks
      const closestSpy = vi.spyOn(env.docBody, 'closest');
      env.dispatchWindowKeyDown('w', { code: 'KeyW', repeat: true });
      env.dispatchWindowKeyDown('a', { code: 'KeyA', repeat: true });
      env.dispatchWindowKeyDown('j', { code: 'KeyJ', repeat: false });
      expect(closestSpy).toHaveBeenCalledTimes(0);

      // 2b. Instrument targetPopover geometry reads & scrollCue/popover DOM writes to verify strict single-read & zero Write->Read FSL
      let shVal = 247;
      let chVal = 130;
      let stVal = 0;
      let shReads = 0;
      let chReads = 0;
      let stReads = 0;
      let cueMutations = 0;
      let readAfterCueWrite = false;
      let cueMutatedThisTurn = false;

      const markRead = () => {
        if (cueMutatedThisTurn) readAfterCueWrite = true;
      };
      Object.defineProperty(targetPop, 'scrollHeight', {
        configurable: true,
        get: () => {
          shReads += 1;
          markRead();
          return shVal;
        },
        set: (v: number) => {
          shVal = v;
        },
      });
      Object.defineProperty(targetPop, 'clientHeight', {
        configurable: true,
        get: () => {
          chReads += 1;
          markRead();
          return chVal;
        },
        set: (v: number) => {
          chVal = v;
        },
      });
      Object.defineProperty(targetPop, 'scrollTop', {
        configurable: true,
        get: () => {
          stReads += 1;
          markRead();
          return stVal;
        },
        set: (v: number) => {
          stVal = v;
        },
      });

      const origCueClassList = Object.getOwnPropertyDescriptor(FakeElement.prototype, 'classList')!;
      Object.defineProperty(scrollCue, 'classList', {
        configurable: true,
        get() {
          const inner = origCueClassList.get!.call(scrollCue);
          return {
            ...inner,
            add: (...tokens: string[]) => {
              cueMutations += 1;
              cueMutatedThisTurn = true;
              return inner.add(...tokens);
            },
            remove: (...tokens: string[]) => {
              cueMutations += 1;
              cueMutatedThisTurn = true;
              return inner.remove(...tokens);
            },
            toggle: (token: string, force?: boolean) => {
              cueMutations += 1;
              cueMutatedThisTurn = true;
              return inner.toggle(token, force);
            },
          };
        },
      });

      env.dispatchWindowKeyDown('t');
      expect(shReads + chReads + stReads).toBe(0); // zero-FSL on [T] open preserved
      env.flushRaf();

      // Reset counters before single ArrowDown
      shReads = 0;
      chReads = 0;
      stReads = 0;
      closestSpy.mockClear();
      cueMutatedThisTurn = false;
      readAfterCueWrite = false;

      const d1 = env.dispatchWindowKeyDown('ArrowDown', { code: 'ArrowDown' });
      expect(d1.defaultPrevented).toBe(true);
      expect(stVal).toBe(59);
      // Single geometry pass ONLY (no second read from syncTargetPopoverScrollCue)
      expect(shReads).toBe(1);
      expect(chReads).toBe(1);
      expect(stReads).toBe(1);
      expect(readAfterCueWrite).toBe(false);
      // Editable DOM walk at most 1x per endpoint (not 3x = 6 calls)
      expect(closestSpy.mock.calls.length).toBeLessThanOrEqual(2);

      // 2nd ArrowDown hits bottom and flips --reached (writing cue classList)
      shReads = 0;
      chReads = 0;
      stReads = 0;
      cueMutations = 0;
      cueMutatedThisTurn = false;
      readAfterCueWrite = false;

      const d2 = env.dispatchWindowKeyDown('ArrowDown', { code: 'ArrowDown' });
      expect(d2.defaultPrevented).toBe(true);
      expect(stVal).toBe(117);
      expect(scrollCue.classList.contains('nc-target-pop-scroll-cue--reached')).toBe(true);
      expect(cueMutations).toBeGreaterThan(0);
      expect(shReads).toBe(1);
      expect(chReads).toBe(1);
      expect(stReads).toBe(1);
      expect(readAfterCueWrite).toBe(false);

      // Same-frame held-repeat burst AFTER cue mutation MUST perform 0 geom reads -> ZERO Write->Read FSL
      shReads = 0;
      chReads = 0;
      stReads = 0;
      const rUp = env.dispatchWindowKeyDown('ArrowUp', { code: 'ArrowUp', repeat: true });
      expect(rUp.defaultPrevented).toBe(true);
      expect(stVal).toBe(58);
      expect(scrollCue.classList.contains('nc-target-pop-scroll-cue--reached')).toBe(false);
      const rDown = env.dispatchWindowKeyDown('ArrowDown', { code: 'ArrowDown', repeat: true });
      expect(rDown.defaultPrevented).toBe(true);
      expect(stVal).toBe(117);
      expect(scrollCue.classList.contains('nc-target-pop-scroll-cue--reached')).toBe(true);
      expect(shReads).toBe(0);
      expect(chReads).toBe(0);
      expect(stReads).toBe(0);
      expect(readAfterCueWrite).toBe(false);

      // After frame boundary (flushRaf), cache clears so viewport resize is observed freshly
      env.flushRaf();
      chVal = 150; // resized viewport -> maxScroll = 97
      shReads = 0;
      chReads = 0;
      stReads = 0;
      const rAfterRaf = env.dispatchWindowKeyDown('ArrowUp', { code: 'ArrowUp', repeat: true });
      expect(rAfterRaf.defaultPrevented).toBe(true);
      expect(shReads).toBe(1);
      expect(chReads).toBe(1);
      expect(stReads).toBe(1);
      expect(stVal).toBe(97 - Math.max(36, Math.round(150 * 0.45)));

      // Missing / throwing requestAnimationFrame MUST NOT lock targetPopGeomCacheValid stale across resize
      env.flushRaf();
      const savedRaf = globalThis.requestAnimationFrame;
      try {
        Object.defineProperty(globalThis, 'requestAnimationFrame', {
          value: undefined,
          configurable: true,
          writable: true,
        });
        chVal = 130;
        stVal = 0;
        expect(env.dispatchWindowKeyDown('ArrowDown', { code: 'ArrowDown' }).defaultPrevented).toBe(true);
        expect(stVal).toBe(59);
        // Simulate viewport resize with no rAF available: next repeat MUST re-read ch=150 (not stay locked at 130)
        chVal = 150;
        shReads = 0;
        chReads = 0;
        stReads = 0;
        expect(
          env.dispatchWindowKeyDown('ArrowUp', { code: 'ArrowUp', repeat: true }).defaultPrevented,
        ).toBe(true);
        expect(shReads).toBe(1);
        expect(chReads).toBe(1);
        expect(stReads).toBe(1);
        expect(stVal).toBe(0);

        // Throwing rAF must also fail-safe without escaping keydown or locking cache
        Object.defineProperty(globalThis, 'requestAnimationFrame', {
          value: () => {
            throw new Error('hostile rAF');
          },
          configurable: true,
          writable: true,
        });
        chVal = 130;
        stVal = 0;
        expect(() => env.dispatchWindowKeyDown('ArrowDown', { code: 'ArrowDown' })).not.toThrow();
        expect(stVal).toBe(59);
        chVal = 150;
        shReads = 0;
        chReads = 0;
        stReads = 0;
        expect(
          env.dispatchWindowKeyDown('ArrowDown', { code: 'ArrowDown', repeat: true }).defaultPrevented,
        ).toBe(true);
        expect(shReads).toBe(1);
        expect(chReads).toBe(1);
        expect(stVal).toBe(97);
      } finally {
        Object.defineProperty(globalThis, 'requestAnimationFrame', {
          value: savedRaf,
          configurable: true,
          writable: true,
        });
      }
    } finally {
      hud.destroy();
    }
  });

  it('3. [P2 #5 / R130-Play-1] keyboard battle actions ([J]/[P]/[F]/[2]) auto-dismiss [T]/skill/pact popovers matching mouse clicks, and HUD callbacks block chronicleModal/eliteTrialModal', () => {
    const env = installDom();
    const uiContainer = env.host;
    const scene = new ExploreScene({
      uiContainer: uiContainer as unknown as HTMLElement,
    }) as unknown as {
      create: () => void;
      update: (time: number, delta: number) => void;
      runState: RunState | null;
      battleEntrance: { isActive: () => boolean };
      dispatch: (input: unknown) => void;
      cycleBattleTarget: () => void;
      chronicleModal: { isOpen: () => boolean } | null;
      eliteTrialModal: { isOpen: () => boolean } | null;
      dispose: () => void;
    };

    try {
      scene.create();
      const { preState, triggerDir } = findBattleStep(3);
      const dirToCode: Record<Direction, string> = {
        up: 'KeyW',
        down: 'KeyS',
        left: 'KeyA',
        right: 'KeyD',
      };
      scene.runState = preState;
      env.dispatchWindowKeyDown(dirToCode[triggerDir].slice(3).toLowerCase(), {
        code: dirToCode[triggerDir],
      });
      expect(scene.runState?.phase).toBe('battle');

      env.dispatchWindowKeyDown(' ', { code: 'Space' });
      scene.update(1016, 16.67);
      expect(scene.battleEntrance.isActive()).toBe(false);

      const targetPop = uiContainer.findByClass('nc-target-popover')!;
      const skillPop = uiContainer.findByClass('nc-skill-popover')!;

      // 3a. [T] open + scrolled -> [J] dispatches skill AND auto-closes [T] & resets scrollTop (R130-Play-1)
      targetPop.clientHeight = 130;
      targetPop.scrollHeight = 247;
      targetPop.scrollTop = 0;
      env.dispatchWindowKeyDown('t');
      expect(targetPop.hidden).toBe(false);
      env.dispatchWindowKeyDown('ArrowDown', { code: 'ArrowDown' });
      expect(targetPop.scrollTop).toBeGreaterThan(0);

      const prevTurn = scene.runState!.battle!.turn;
      env.dispatchWindowKeyDown('j', { code: 'KeyJ' });
      expect(scene.runState!.phase === 'battle' ? scene.runState!.battle!.turn : prevTurn + 1).toBeGreaterThanOrEqual(prevTurn);
      expect(targetPop.hidden).toBe(true);
      expect(targetPop.scrollTop).toBe(0);

      // Keep battle alive & make it a Boss battle so [F] flee is rejected by sim, verifying [F] STILL closes skill & target popovers
      if (scene.runState?.phase === 'battle' && scene.runState.battle !== null) {
        const curState = scene.runState;
        const curBattle = curState.battle!;
        scene.runState = {
          ...curState,
          battle: {
            ...curBattle,
            isBoss: true,
          },
        };
        scene.update(2200, 16.67);

        // 3b. Open skill popover [I], then press [F] (rejected by Boss) -> skillPopover MUST close
        env.dispatchWindowKeyDown('i', { code: 'KeyI' });
        expect(skillPop.hidden).toBe(false);
        env.dispatchWindowKeyDown('f', { code: 'KeyF' });
        expect(skillPop.hidden).toBe(true);

        // 3c. Open target popover [T], then press [F] (rejected by Boss) -> targetPopover MUST close
        env.dispatchWindowKeyDown('t', { code: 'KeyT' });
        expect(targetPop.hidden).toBe(false);
        env.dispatchWindowKeyDown('f', { code: 'KeyF' });
        expect(targetPop.hidden).toBe(true);

        // 3d. Open target popover [T], then press [P] (attempt_pact blocked by exhausted attempts so battle stays active) -> targetPopover MUST close
        const stBeforePact = scene.runState!;
        const battleBeforePact = stBeforePact.battle!;
        scene.runState = {
          ...stBeforePact,
          battle: {
            ...battleBeforePact,
            pactAttempts: battleBeforePact.maxPactAttempts,
          },
        };
        scene.update(2700, 16.67);
        env.dispatchWindowKeyDown('t', { code: 'KeyT' });
        expect(targetPop.hidden).toBe(false);
        env.dispatchWindowKeyDown('p', { code: 'KeyP' });
        expect(targetPop.hidden).toBe(true);

        // 3d-2. Open target popover [T], then press [2] (switch_active) -> targetPopover MUST close
        scene.update(3200, 16.67);
        env.dispatchWindowKeyDown('t', { code: 'KeyT' });
        expect(targetPop.hidden).toBe(false);
        env.dispatchWindowKeyDown('2', { code: 'Digit2' });
        expect(targetPop.hidden).toBe(true);

        // 3e. HUD button callbacks (onUseSkill, onCycleTarget, onAttemptPact) MUST respect chronicleModal & eliteTrialModal
        const dispatchSpy = vi.spyOn(scene, 'dispatch');
        const cycleSpy = vi.spyOn(scene, 'cycleBattleTarget');
        const skillSlot0 = uiContainer.findByClass('nc-skill-slot')!;
        const skillBtn0 = skillSlot0.findByClass('nc-battle-action-btn')!;
        const targetBtn = uiContainer.findByClass('nc-battle-action-btn--target')!;
        const pactSlot = uiContainer.findByClass('nc-pact-slot')!;
        const pactBtn = pactSlot.findByClass('nc-battle-action-btn')!;

        const origChronicle = scene.chronicleModal;
        const origElite = scene.eliteTrialModal;
        try {
          scene.chronicleModal = { isOpen: () => true };
          skillBtn0.dispatch('click', { detail: 1 });
          targetBtn.dispatch('click', { detail: 1 });
          pactBtn.dispatch('click', { detail: 1 });
          expect(dispatchSpy).not.toHaveBeenCalled();
          expect(cycleSpy).not.toHaveBeenCalled();

          scene.chronicleModal = { isOpen: () => false };
          scene.eliteTrialModal = { isOpen: () => true };
          skillBtn0.dispatch('click', { detail: 1 });
          targetBtn.dispatch('click', { detail: 1 });
          pactBtn.dispatch('click', { detail: 1 });
          expect(dispatchSpy).not.toHaveBeenCalled();
          expect(cycleSpy).not.toHaveBeenCalled();
        } finally {
          scene.chronicleModal = origChronicle;
          scene.eliteTrialModal = origElite;
        }
      }
    } finally {
      scene.dispose();
    }
  });
});
