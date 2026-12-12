import { afterEach, describe, expect, it } from 'vitest';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import { mountHud } from '../src/ui/hud';
import type { RelicSynergyBadgeView, RelicSynergyTag } from '../src/ui/viewModel';

interface FakeListenerEntry {
  readonly type: string;
  readonly listener: (ev: unknown) => void;
}

class FakeClassList {
  private readonly tokens = new Set<string>();

  public add(...items: string[]): void {
    for (const item of items) {
      if (item.trim().length > 0) this.tokens.add(item.trim());
    }
  }

  public remove(...items: string[]): void {
    for (const item of items) {
      this.tokens.delete(item.trim());
    }
  }

  public toggle(token: string, force?: boolean): boolean {
    if (force === undefined) {
      if (this.tokens.has(token)) {
        this.tokens.delete(token);
        return false;
      }
      this.tokens.add(token);
      return true;
    }
    if (force) {
      this.tokens.add(token);
      return true;
    }
    this.tokens.delete(token);
    return false;
  }

  public contains(token: string): boolean {
    return this.tokens.has(token);
  }

  public setFromString(raw: string): void {
    this.tokens.clear();
    for (const part of raw.split(/\s+/)) {
      if (part.length > 0) this.tokens.add(part);
    }
  }

  public toString(): string {
    return [...this.tokens].join(' ');
  }
}

class FakeElement {
  public readonly tagName: string;
  public readonly classList = new FakeClassList();
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners: FakeListenerEntry[] = [];
  public parentNode: FakeElement | null = null;
  public hidden = false;
  public disabled = false;
  public type = '';
  public title = '';
  public textContent = '';
  public width = 0;
  public height = 0;
  public scrollLeft = 0;
  public layoutReadCount = 0;
  public simulatedClientWidth = 0;
  public simulatedContentWidth = 0;
  public simulateOverflowPaddingPx = 0;

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }

  public get clientWidth(): number {
    this.layoutReadCount += 1;
    return this.simulatedClientWidth;
  }

  public get scrollWidth(): number {
    this.layoutReadCount += 1;
    const pad = this.classList.contains('nc-synergy-strip--overflow')
      ? this.simulateOverflowPaddingPx
      : 0;
    return Math.max(this.simulatedClientWidth, this.simulatedContentWidth + pad);
  }

  public get lastElementChild(): FakeElement | null {
    return this.children.length > 0 ? this.children[this.children.length - 1]! : null;
  }

  public getBoundingClientRect(): { left: number; top: number; right: number; width: number; height: number } {
    this.layoutReadCount += 1;
    if (this.parentNode && this.parentNode.simulatedContentWidth > 0 && this.parentNode.lastElementChild === this) {
      const right = this.parentNode.simulatedContentWidth - this.parentNode.scrollLeft;
      return { left: Math.max(0, right - 60), top: 0, right, width: 60, height: 22 };
    }
    return {
      left: 0,
      top: 0,
      right: this.simulatedClientWidth,
      width: this.simulatedClientWidth,
      height: 30,
    };
  }

  public get className(): string {
    return this.classList.toString();
  }

  public set className(value: string) {
    this.classList.setFromString(value);
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  public appendChild(child: FakeElement): FakeElement {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public remove(): void {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx >= 0) this.parentNode.children.splice(idx, 1);
    this.parentNode = null;
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }

  public addEventListener(type: string, listener: (ev: unknown) => void): void {
    this.listeners.push({ type, listener });
  }

  public removeEventListener(type: string, listener: (ev: unknown) => void): void {
    const idx = this.listeners.findIndex((e) => e.type === type && e.listener === listener);
    if (idx >= 0) this.listeners.splice(idx, 1);
  }

  public dispatchEvent(type: string, ev: unknown = {}): void {
    for (const entry of [...this.listeners]) {
      if (entry.type === type) entry.listener(ev);
    }
  }

  public getContext(): Record<string, unknown> {
    return {
      save() {},
      restore() {},
      scale() {},
      clearRect() {},
      fillRect() {},
      strokeRect() {},
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      arc() {},
      ellipse() {},
      rect() {},
      quadraticCurveTo() {},
      bezierCurveTo() {},
      fill() {},
      stroke() {},
      clip() {},
      translate() {},
      rotate() {},
      setTransform() {},
      setLineDash() {},
      drawImage() {},
      fillText() {},
      strokeText() {},
      measureText: () => ({ width: 8 }),
      createLinearGradient: () => ({ addColorStop() {} }),
      createRadialGradient: () => ({ addColorStop() {} }),
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      globalAlpha: 1,
      font: '',
      textAlign: 'left',
      textBaseline: 'alphabetic',
    };
  }

  public findByClass(token: string): FakeElement | null {
    if (this.classList.contains(token)) return this;
    for (const c of this.children) {
      const found = c.findByClass(token);
      if (found) return found;
    }
    return null;
  }
}

const DOM_KEYS = [
  'window',
  'document',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
  'HTMLCanvasElement',
] as const;

interface InstalledEnv {
  readonly host: FakeElement;
  readonly pendingRafs: Map<number, FrameRequestCallback>;
  readonly cancelledRafIds: number[];
  dispatchResize(): void;
  flushAllRafs(): number;
  restore(): void;
}

let activeEnv: InstalledEnv | null = null;

function installEnv(): InstalledEnv {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_KEYS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const host = new FakeElement('div');
  const pendingRafs = new Map<number, FrameRequestCallback>();
  const cancelledRafIds: number[] = [];
  const winListeners: FakeListenerEntry[] = [];
  let nextRafId = 1;

  const doc = {
    activeElement: null as FakeElement | null,
    createElement: (tag: string) => new FakeElement(tag),
    addEventListener() {},
    removeEventListener() {},
  };

  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener(type: string, listener: (ev: unknown) => void) {
      winListeners.push({ type, listener });
    },
    removeEventListener(type: string, listener: (ev: unknown) => void) {
      const idx = winListeners.findIndex((e) => e.type === type && e.listener === listener);
      if (idx >= 0) winListeners.splice(idx, 1);
    },
    matchMedia: () => ({ matches: false }),
    requestAnimationFrame(cb: FrameRequestCallback): number {
      const id = nextRafId++;
      pendingRafs.set(id, cb);
      return id;
    },
    cancelAnimationFrame(id: number): void {
      if (pendingRafs.delete(id)) cancelledRafIds.push(id);
    },
  };

  Object.defineProperty(globalThis, 'Node', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLCanvasElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });

  return {
    host,
    pendingRafs,
    cancelledRafIds,
    dispatchResize() {
      for (const e of [...winListeners]) {
        if (e.type === 'resize') e.listener({});
      }
    },
    flushAllRafs() {
      let ran = 0;
      while (pendingRafs.size > 0 && ran < 20) {
        const entries = [...pendingRafs.entries()];
        pendingRafs.clear();
        for (const [, cb] of entries) {
          cb(16.7 * (ran + 1));
          ran += 1;
        }
      }
      return ran;
    },
    restore() {
      for (const key of DOM_KEYS) {
        const desc = saved.get(key);
        if (desc) Object.defineProperty(globalThis, key, desc);
        else delete (globalThis as Record<string, unknown>)[key];
      }
    },
  };
}

function makeSynergies(count: number): RelicSynergyBadgeView[] {
  const tags: readonly RelicSynergyTag[] = ['corrode', 'seal', 'echo', 'ember', 'bond', 'sustain'];
  const labels = ['蚀渊', '刻印', '幽鸣', '残薪', '灵契', '续命'];
  return Array.from({ length: count }, (_, i) => ({
    tag: tags[i % tags.length]!,
    label: labels[i % labels.length]!,
    count: 2,
    tier: 1 as const,
    nextThreshold: 3 as const,
    pillLabel: `✦ ${labels[i % labels.length]!} 2件`,
    activeBonusSummary: '测试 +5%',
    nextBonusSummary: null,
    tooltip: '测试共鸣',
  }));
}

afterEach(() => {
  activeEnv?.restore();
  activeEnv = null;
});

describe('[Audit #1] HUD synergy strip overflow hysteresis & synchronous layout reflow fixes', () => {
  it('clears .nc-synergy-strip--overflow without stuck-overflow band when content shrinks or viewport widens under 20px overflow padding, and avoids scroll-edge jump', () => {
    activeEnv = installEnv();
    const hud = mountHud(activeEnv.host as unknown as HTMLElement);
    try {
      const baseVm = createPreviewViewModelSource('battle').getSnapshot();
      const strip = activeEnv.host.findByClass('nc-synergy-strip')!;
      strip.simulateOverflowPaddingPx = 20;

      // 1. Start overflowing: 6 synergies, contentWidth = 440 > clientWidth = 300
      strip.simulatedClientWidth = 300;
      strip.simulatedContentWidth = 440;
      strip.scrollLeft = 0;
      hud.update({ ...baseVm, relicSynergies: makeSynergies(6) }, { isPreview: false });
      activeEnv.flushAllRafs();
      expect(strip.classList.contains('nc-synergy-strip--overflow')).toBe(true);

      // 2. Scroll to right edge of actual content (scrollLeft = 140 => 440 - 300 - 140 = 0):
      //    Must turn OFF --overflow right at scrollLeft=140 (so removing 20px padding leaves maxScroll=140 with 0px jump!)
      strip.scrollLeft = 140;
      strip.dispatchEvent('scroll');
      expect(strip.classList.contains('nc-synergy-strip--overflow')).toBe(false);

      // 3. Scroll left 3px (scrollLeft = 137 => 440 - 300 - 137 = 3 > 2): turns ON and stays stable on re-check
      strip.scrollLeft = 137;
      strip.dispatchEvent('scroll');
      expect(strip.classList.contains('nc-synergy-strip--overflow')).toBe(true);
      strip.dispatchEvent('scroll');
      expect(strip.classList.contains('nc-synergy-strip--overflow')).toBe(true);

      // 4. Shrink synergies from 6 -> 4 so contentWidth = 290 <= clientWidth = 300 (with stale 20px padding scrollWidth = 310!):
      //    Must NOT stay stuck ON across the [clientW - 20, clientW - 2] band!
      strip.scrollLeft = 0;
      strip.simulatedContentWidth = 290;
      hud.update({ ...baseVm, relicSynergies: makeSynergies(4) }, { isPreview: false });
      activeEnv.flushAllRafs();
      expect(strip.classList.contains('nc-synergy-strip--overflow')).toBe(false);

      // 5. Re-enter overflow and widen viewport so content fits (clientW = 445 > contentW = 440, scrollW with pad = 460)
      strip.simulatedClientWidth = 300;
      strip.simulatedContentWidth = 440;
      hud.update({ ...baseVm, relicSynergies: makeSynergies(6) }, { isPreview: false });
      activeEnv.flushAllRafs();
      expect(strip.classList.contains('nc-synergy-strip--overflow')).toBe(true);

      strip.simulatedClientWidth = 445;
      activeEnv.dispatchResize();
      activeEnv.flushAllRafs();
      expect(strip.classList.contains('nc-synergy-strip--overflow')).toBe(false);
    } finally {
      hud.destroy();
    }
  });

  it('defers post-replaceChildren and window.resize synergy overflow reads to coalesced rAF (0 sync forced layout) and cancels pending rAF on destroy()', () => {
    activeEnv = installEnv();
    const hud = mountHud(activeEnv.host as unknown as HTMLElement);
    try {
      const baseVm = createPreviewViewModelSource('battle').getSnapshot();
      const strip = activeEnv.host.findByClass('nc-synergy-strip')!;
      strip.simulateOverflowPaddingPx = 20;
      strip.simulatedClientWidth = 300;
      strip.simulatedContentWidth = 440;
      strip.layoutReadCount = 0;

      // hud.update mutates DOM via replaceChildren(...pills); MUST NOT read clientWidth/scrollWidth synchronously!
      hud.update({ ...baseVm, relicSynergies: makeSynergies(6) }, { isPreview: false });
      expect(strip.layoutReadCount).toBe(0);
      expect(activeEnv.pendingRafs.size).toBeGreaterThan(0);

      activeEnv.flushAllRafs();
      expect(strip.layoutReadCount).toBeGreaterThan(0);
      expect(strip.classList.contains('nc-synergy-strip--overflow')).toBe(true);

      // Burst of 5 window resize events -> 0 synchronous layout reads and coalesced into 1 rAF
      strip.layoutReadCount = 0;
      strip.simulatedClientWidth = 500;
      for (let i = 0; i < 5; i += 1) {
        activeEnv.dispatchResize();
      }
      expect(strip.layoutReadCount).toBe(0);
      expect(activeEnv.pendingRafs.size).toBe(1);

      activeEnv.flushAllRafs();
      expect(strip.classList.contains('nc-synergy-strip--overflow')).toBe(false);

      // Scheduling a new overflow check and calling destroy() cancels pending rAF cleanly
      strip.simulatedClientWidth = 300;
      hud.update({ ...baseVm, relicSynergies: makeSynergies(5) }, { isPreview: false });
      expect(activeEnv.pendingRafs.size).toBeGreaterThan(0);
    } finally {
      hud.destroy();
    }
    expect(activeEnv.pendingRafs.size).toBe(0);
    expect(activeEnv.cancelledRafIds.length).toBeGreaterThan(0);
  });

  it('guards against synchronous rAF without wedging pendingSynergyOverflowRafId and updates battle-phase synergy overflow on resize when minimap is hidden', () => {
    activeEnv = installEnv();
    // Override rAF to execute synchronously
    let syncRafCount = 0;
    (globalThis.window as unknown as { requestAnimationFrame: (cb: FrameRequestCallback) => number }).requestAnimationFrame = (
      cb: FrameRequestCallback,
    ): number => {
      syncRafCount += 1;
      cb(16.7 * syncRafCount);
      return syncRafCount;
    };
    const hud = mountHud(activeEnv.host as unknown as HTMLElement);
    try {
      const battleVm = createPreviewViewModelSource('battle').getSnapshot();
      const strip = activeEnv.host.findByClass('nc-synergy-strip')!;
      const minimapPanel = activeEnv.host.findByClass('nc-minimap-panel')!;
      strip.simulateOverflowPaddingPx = 20;
      strip.simulatedClientWidth = 300;
      strip.simulatedContentWidth = 440;

      // Update #1 (battle phase -> minimap hidden, sync rAF executes immediately)
      hud.update({ ...battleVm, relicSynergies: makeSynergies(6) }, { isPreview: false });
      expect(minimapPanel.hidden).toBe(true);
      expect(strip.classList.contains('nc-synergy-strip--overflow')).toBe(true);

      // Update #2 MUST NOT be wedged by stale pendingSynergyOverflowRafId
      strip.simulatedContentWidth = 280;
      hud.update({ ...battleVm, relicSynergies: makeSynergies(4) }, { isPreview: false });
      expect(strip.classList.contains('nc-synergy-strip--overflow')).toBe(false);

      // Battle-phase resize when minimap is hidden still triggers synergy overflow check
      strip.simulatedContentWidth = 440;
      activeEnv.dispatchResize();
      expect(strip.classList.contains('nc-synergy-strip--overflow')).toBe(true);
    } finally {
      hud.destroy();
    }
  });

  it('uses lastElementChild rect geometry so Firefox/Safari scrollWidth (excluding flex padding-right) does not prematurely clear --overflow', () => {
    activeEnv = installEnv();
    const hud = mountHud(activeEnv.host as unknown as HTMLElement);
    try {
      const baseVm = createPreviewViewModelSource('battle').getSnapshot();
      const strip = activeEnv.host.findByClass('nc-synergy-strip')!;
      // Firefox/Safari behavior: scrollWidth does NOT include container padding-right (0px added)
      strip.simulateOverflowPaddingPx = 0;
      strip.simulatedClientWidth = 300;
      strip.simulatedContentWidth = 315; // 15px real overflow (< 20px padding!)
      strip.scrollLeft = 0;

      hud.update({ ...baseVm, relicSynergies: makeSynergies(5) }, { isPreview: false });
      activeEnv.flushAllRafs();
      expect(strip.classList.contains('nc-synergy-strip--overflow')).toBe(true);

      // Re-checking on scroll/resize MUST keep --overflow ON even though scrollWidth - 20 < clientWidth
      strip.dispatchEvent('scroll');
      expect(strip.classList.contains('nc-synergy-strip--overflow')).toBe(true);

      // Scrolling to the true right edge of the last pill (15px) clears --overflow cleanly
      strip.scrollLeft = 15;
      strip.dispatchEvent('scroll');
      expect(strip.classList.contains('nc-synergy-strip--overflow')).toBe(false);
    } finally {
      hud.destroy();
    }
  });

  it('coalesces same-frame hud.update() and window.resize into 1 rAF (both orders) with zero duplicate layout reads', () => {
    activeEnv = installEnv();
    const hud = mountHud(activeEnv.host as unknown as HTMLElement);
    try {
      const baseVm = createPreviewViewModelSource('battle').getSnapshot();
      const strip = activeEnv.host.findByClass('nc-synergy-strip')!;
      strip.simulatedClientWidth = 300;
      strip.simulatedContentWidth = 440;
      strip.layoutReadCount = 0;

      // Order A: hud.update() schedules overflow rAF, then window.resize fires in the same frame
      hud.update({ ...baseVm, relicSynergies: makeSynergies(6) }, { isPreview: false });
      expect(activeEnv.pendingRafs.size).toBe(1);
      activeEnv.dispatchResize();
      expect(activeEnv.pendingRafs.size).toBe(1);
      expect(strip.layoutReadCount).toBe(0);

      activeEnv.flushAllRafs();
      expect(strip.layoutReadCount).toBe(1);
      expect(strip.classList.contains('nc-synergy-strip--overflow')).toBe(true);

      // Order B: window.resize schedules resize rAF first, then hud.update() updates synergies in the same frame
      strip.layoutReadCount = 0;
      strip.simulatedContentWidth = 280;
      activeEnv.dispatchResize();
      expect(activeEnv.pendingRafs.size).toBe(1);
      hud.update({ ...baseVm, relicSynergies: makeSynergies(4) }, { isPreview: false });
      expect(activeEnv.pendingRafs.size).toBe(1);
      expect(strip.layoutReadCount).toBe(0);

      activeEnv.flushAllRafs();
      expect(strip.layoutReadCount).toBe(1);
      expect(strip.classList.contains('nc-synergy-strip--overflow')).toBe(false);
    } finally {
      hud.destroy();
    }
  });

  it('cancels pending overflow rAF immediately when synergies drop to 0, handles scrollWidth-only & 0x0 headless fallbacks, and stays inert after destroy()', () => {
    activeEnv = installEnv();
    const hud = mountHud(activeEnv.host as unknown as HTMLElement);
    const strip = activeEnv.host.findByClass('nc-synergy-strip')!;
    try {
      const baseVm = createPreviewViewModelSource('battle').getSnapshot();
      strip.simulateOverflowPaddingPx = 20;
      strip.simulatedClientWidth = 300;
      strip.simulatedContentWidth = 440;

      // Set overflow ON, schedule another pending rAF, then drop synergies to 0 before flush
      hud.update({ ...baseVm, relicSynergies: makeSynergies(6) }, { isPreview: false });
      activeEnv.flushAllRafs();
      expect(strip.classList.contains('nc-synergy-strip--overflow')).toBe(true);

      hud.update({ ...baseVm, relicSynergies: makeSynergies(5) }, { isPreview: false });
      expect(activeEnv.pendingRafs.size).toBe(1);
      const cancelledBefore = activeEnv.cancelledRafIds.length;
      hud.update({ ...baseVm, relicSynergies: [] }, { isPreview: false });
      expect(activeEnv.pendingRafs.size).toBe(0);
      expect(activeEnv.cancelledRafIds.length).toBeGreaterThan(cancelledBefore);
      expect(strip.classList.contains('nc-synergy-strip--overflow')).toBe(false);

      // Hidden strip with >=5 synergies must NOT turn --overflow ON via 0x0 headless fallback
      hud.update({ ...baseVm, relicSynergies: makeSynergies(6) }, { isPreview: false });
      strip.hidden = true;
      activeEnv.flushAllRafs();
      expect(strip.classList.contains('nc-synergy-strip--overflow')).toBe(false);
      strip.hidden = false;

      // Fallback path when getBoundingClientRect returns 0x0 (scrollWidth-only mock & headless unmeasured)
      const origRect = strip.getBoundingClientRect.bind(strip);
      strip.getBoundingClientRect = () => {
        strip.layoutReadCount += 1;
        return { left: 0, top: 0, right: 0, width: 0, height: 0 };
      };
      // (a) scrollWidth-only fallback under post-R75-3 constant-padding CSS (no overflow padding-right mutation):
      //     (2, 22]px overflow stays stably ON across repeated syncs and clears cleanly when content fits
      strip.simulateOverflowPaddingPx = 0;
      strip.simulatedClientWidth = 300;
      strip.simulatedContentWidth = 315;
      strip.scrollLeft = 0;
      hud.update({ ...baseVm, relicSynergies: makeSynergies(5) }, { isPreview: false });
      activeEnv.flushAllRafs();
      expect(strip.classList.contains('nc-synergy-strip--overflow')).toBe(true);
      strip.dispatchEvent('scroll');
      expect(strip.classList.contains('nc-synergy-strip--overflow')).toBe(true);
      activeEnv.dispatchResize();
      activeEnv.flushAllRafs();
      expect(strip.classList.contains('nc-synergy-strip--overflow')).toBe(true);

      strip.simulatedContentWidth = 440;
      hud.update({ ...baseVm, relicSynergies: makeSynergies(6) }, { isPreview: false });
      activeEnv.flushAllRafs();
      expect(strip.classList.contains('nc-synergy-strip--overflow')).toBe(true);

      strip.simulatedContentWidth = 290;
      hud.update({ ...baseVm, relicSynergies: makeSynergies(4) }, { isPreview: false });
      activeEnv.flushAllRafs();
      expect(strip.classList.contains('nc-synergy-strip--overflow')).toBe(false);

      // (b) 0x0 unmeasured headless fallback (clientW=0, scrollW=0) turns ON for >=5 synergies
      strip.simulatedClientWidth = 0;
      strip.simulatedContentWidth = 0;
      hud.update({ ...baseVm, relicSynergies: makeSynergies(5) }, { isPreview: false });
      activeEnv.flushAllRafs();
      expect(strip.classList.contains('nc-synergy-strip--overflow')).toBe(true);

      strip.getBoundingClientRect = origRect;
    } finally {
      hud.destroy();
    }

    // Post-destroy(): HUD root is detached, and scroll & resize on the detached strip do 0 layout reads and keep --overflow OFF
    expect(activeEnv.host.findByClass('nc-synergy-strip')).toBeNull();
    strip.layoutReadCount = 0;
    strip.dispatchEvent('scroll');
    activeEnv.dispatchResize();
    activeEnv.flushAllRafs();
    expect(strip.layoutReadCount).toBe(0);
    expect(strip.classList.contains('nc-synergy-strip--overflow')).toBe(false);
  });
});
