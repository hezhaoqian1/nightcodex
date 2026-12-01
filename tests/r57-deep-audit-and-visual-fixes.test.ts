import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scene: class MockScene {},
    Input: { Keyboard: { KeyCodes: {} } },
  },
}));
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { createRun, type RunState } from '../src/sim/index';
import { mountBaseCampOverlay } from '../src/ui/baseCampOverlay';
import { createPreviewBaseCampView, type BaseCampView } from '../src/ui/baseCampView';
import { mountCodexModal } from '../src/ui/codexModal';
import { mountHud } from '../src/ui/hud';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import { mountPactReplaceModal } from '../src/ui/pactReplaceModal';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { CodexView, UiViewModel } from '../src/ui/viewModel';
import { formatSecretRoomWhisper } from '../src/scenes/ExploreScene';

function readWorkspaceFile(relPath: string): string {
  return fs.readFileSync(path.resolve(import.meta.dirname, '..', relPath), 'utf8');
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function extractBalancedMediaBody(css: string, headerPattern: RegExp): string | null {
  const m = headerPattern.exec(css);
  if (!m) return null;
  const openBrace = css.indexOf('{', m.index);
  if (openBrace < 0) return null;
  let depth = 0;
  for (let i = openBrace; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(openBrace + 1, i);
    }
  }
  return null;
}

class FakeClassList {
  private readonly tokens = new Set<string>();
  constructor(private readonly el: FakeElement) {}
  syncFromClassName(raw: string): void {
    this.tokens.clear();
    for (const part of raw.split(/\s+/)) {
      if (part) this.tokens.add(part);
    }
  }
  add(...names: string[]): void {
    for (const n of names) if (n) this.tokens.add(n);
    this.el._rawClassName = Array.from(this.tokens).join(' ');
  }
  remove(...names: string[]): void {
    for (const n of names) this.tokens.delete(n);
    this.el._rawClassName = Array.from(this.tokens).join(' ');
  }
  toggle(name: string, force?: boolean): boolean {
    const shouldAdd = force === undefined ? !this.tokens.has(name) : force;
    if (shouldAdd) this.tokens.add(name);
    else this.tokens.delete(name);
    this.el._rawClassName = Array.from(this.tokens).join(' ');
    return shouldAdd;
  }
  contains(name: string): boolean {
    return this.tokens.has(name);
  }
}

class FakeElement {
  readonly tagName: string;
  readonly children: FakeElement[] = [];
  parentNode: FakeElement | null = null;
  readonly attributes = new Map<string, string>();
  readonly dataset: Record<string, string> = {};
  readonly style: Record<string, string> = {};
  readonly listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  readonly classList: FakeClassList;
  _rawClassName = '';
  _textContent = '';
  hidden = false;
  disabled = false;
  title = '';
  type = '';
  value = '';
  tabIndex = 0;
  scrollTop = 0;
  scrollHeight = 0;
  clientHeight = 0;
  width = 0;
  height = 0;
  rect: { top: number; bottom: number; left: number; right: number; width: number; height: number } = {
    top: 0,
    bottom: 0,
    left: 0,
    right: 0,
    width: 0,
    height: 0,
  };

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
    this.classList = new FakeClassList(this);
  }

  get className(): string {
    return this._rawClassName;
  }
  set className(val: string) {
    this._rawClassName = String(val ?? '');
    this.classList.syncFromClassName(this._rawClassName);
  }

  get textContent(): string {
    if (this.children.length === 0) return this._textContent;
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }
  set textContent(val: string) {
    this._textContent = String(val ?? '');
    this.children.length = 0;
  }

  appendChild(child: FakeElement): FakeElement {
    if (child.parentNode) {
      const idx = child.parentNode.children.indexOf(child);
      if (idx >= 0) child.parentNode.children.splice(idx, 1);
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  removeChild(child: FakeElement): FakeElement {
    const idx = this.children.indexOf(child);
    if (idx >= 0) this.children.splice(idx, 1);
    child.parentNode = null;
    return child;
  }

  remove(): void {
    if (this.parentNode) this.parentNode.removeChild(this);
  }

  replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    this._textContent = '';
    for (const n of nodes) this.appendChild(n);
  }

  setAttribute(k: string, v: string): void {
    this.attributes.set(k, String(v));
  }
  getAttribute(k: string): string | null {
    return this.attributes.get(k) ?? null;
  }
  removeAttribute(k: string): void {
    this.attributes.delete(k);
  }

  addEventListener(type: string, fn: (...args: unknown[]) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }
  removeEventListener(type: string, fn: (...args: unknown[]) => void): void {
    this.listeners.get(type)?.delete(fn);
  }

  contains(other: unknown): boolean {
    if (other === this) return true;
    for (const c of this.children) {
      if (c.contains(other)) return true;
    }
    return false;
  }

  focus(): void {}
  getBoundingClientRect() {
    return { ...this.rect };
  }

  getContext(_type: string) {
    return {
      save() {},
      restore() {},
      scale() {},
      setTransform() {},
      translate() {},
      rotate() {},
      clearRect() {},
      fillRect() {},
      strokeRect() {},
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      arc() {},
      ellipse() {},
      quadraticCurveTo() {},
      bezierCurveTo() {},
      roundRect() {},
      clip() {},
      rect() {},
      createLinearGradient: () => ({ addColorStop() {} }),
      createRadialGradient: () => ({ addColorStop() {} }),
      fill() {},
      stroke() {},
      setLineDash() {},
      fillText() {},
      measureText: (t: string) => ({ width: t.length * 8 }),
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      globalAlpha: 1,
      font: '',
      textAlign: 'left',
      textBaseline: 'alphabetic',
    };
  }

  findByClass(cls: string): FakeElement | null {
    if (this.classList.contains(cls)) return this;
    for (const c of this.children) {
      const hit = c.findByClass(cls);
      if (hit) return hit;
    }
    return null;
  }

  findAllByClass(cls: string, acc: FakeElement[] = []): FakeElement[] {
    if (this.classList.contains(cls)) acc.push(this);
    for (const c of this.children) c.findAllByClass(cls, acc);
    return acc;
  }

  querySelectorAll(selector: string): FakeElement[] {
    if (selector.startsWith('.')) {
      return this.findAllByClass(selector.slice(1));
    }
    return [];
  }
}

interface InstalledDom {
  host: FakeElement;
  winListeners: Map<string, Set<(...args: unknown[]) => void>>;
  triggerResize: () => void;
  restore: () => void;
}

let activeDom: InstalledDom | null = null;

function installFakeDom(): InstalledDom {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const prevNode = (globalThis as Record<string, unknown>).Node;
  const prevHtmlEl = (globalThis as Record<string, unknown>).HTMLElement;
  const prevBtn = (globalThis as Record<string, unknown>).HTMLButtonElement;
  const prevRaf = (globalThis as Record<string, unknown>).requestAnimationFrame;
  const prevCaf = (globalThis as Record<string, unknown>).cancelAnimationFrame;

  const host = new FakeElement('div');
  const winListeners = new Map<string, Set<(...args: unknown[]) => void>>();

  const fakeDoc = {
    createElement: (tag: string) => new FakeElement(tag),
    body: host,
    activeElement: null,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const fakeWin = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener: (type: string, fn: (...args: unknown[]) => void) => {
      let set = winListeners.get(type);
      if (!set) {
        set = new Set();
        winListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener: (type: string, fn: (...args: unknown[]) => void) => {
      winListeners.get(type)?.delete(fn);
    },
    requestAnimationFrame: (cb: () => void) => {
      cb();
      return 1;
    },
    cancelAnimationFrame: () => {},
  };

  (globalThis as Record<string, unknown>).document = fakeDoc;
  (globalThis as Record<string, unknown>).window = fakeWin;
  (globalThis as Record<string, unknown>).Node = FakeElement;
  (globalThis as Record<string, unknown>).HTMLElement = FakeElement;
  (globalThis as Record<string, unknown>).HTMLButtonElement = FakeElement;
  (globalThis as Record<string, unknown>).requestAnimationFrame = fakeWin.requestAnimationFrame;
  (globalThis as Record<string, unknown>).cancelAnimationFrame = fakeWin.cancelAnimationFrame;

  return {
    host,
    winListeners,
    triggerResize: () => {
      for (const fn of winListeners.get('resize') ?? []) fn();
    },
    restore: () => {
      (globalThis as Record<string, unknown>).document = prevDoc;
      (globalThis as Record<string, unknown>).window = prevWin;
      (globalThis as Record<string, unknown>).Node = prevNode;
      (globalThis as Record<string, unknown>).HTMLElement = prevHtmlEl;
      (globalThis as Record<string, unknown>).HTMLButtonElement = prevBtn;
      (globalThis as Record<string, unknown>).requestAnimationFrame = prevRaf;
      (globalThis as Record<string, unknown>).cancelAnimationFrame = prevCaf;
    },
  };
}

afterEach(() => {
  activeDom?.restore();
  activeDom = null;
});

describe('R57 Deep Audit (26a7c132) & Live 16781 Visual Honesty Fixes (RED -> GREEN)', () => {
  it('[P1-1] unifies secret-room whisper truth: includes 充能 +1, eliminates English HP, preserves 圣泉/暗阁/隐秘神龛/古卷秘室, and removes ExploreScene override that masks corrode_tide_surge', () => {
    const sampleRelic = CONTENT_PACK.relics[0]!;

    // 1. shrine_alcove with positive heal MUST report Chinese 全队回血 +24 AND 充能 +1 (zero English 'HP')
    const shrineLine = formatSecretRoomWhisper(
      [
        {
          type: 'secret_room_claimed',
          secretRoomId: 'sr_shrine',
          kind: 'shrine_alcove',
          pos: { x: 6, y: 2 },
          healAmount: 24,
          hostilityDelta: -15,
        },
      ],
      18,
    );
    expect(shrineLine).not.toBeNull();
    expect(shrineLine).toContain('圣泉');
    expect(shrineLine).toContain('隐秘神龛');
    expect(shrineLine).toContain('全队回血 +24');
    expect(shrineLine).toContain('本层敌意 -15');
    expect(shrineLine).toContain('充能 +1');
    expect(shrineLine).not.toMatch(/\bHP\b/);
    expect(findForbiddenTerm(shrineLine ?? '')).toBeNull();

    // 2. lore_vault with unowned relic MUST still include 充能 +1 (sim always grants +1 charge)
    const loreLine = formatSecretRoomWhisper(
      [
        {
          type: 'secret_room_claimed',
          secretRoomId: 'sr_lore',
          kind: 'lore_vault',
          pos: { x: 6, y: 2 },
          relicId: sampleRelic.id,
          hostilityDelta: -10,
        },
      ],
      20,
    );
    expect(loreLine).not.toBeNull();
    expect(loreLine).toContain('暗阁');
    expect(loreLine).toContain('古卷秘室');
    expect(loreLine).toContain(sampleRelic.name);
    expect(loreLine).toContain('本层敌意 -10');
    expect(loreLine).toContain('充能 +1');
    expect(findForbiddenTerm(loreLine ?? '')).toBeNull();

    // 3. Same-step [secret_room_revealed, corrode_tide_surge]: liveAdapter surfaces trailing corrode_tide_surge
    //    AND ExploreScene.readSnapshot() MUST NOT shadow snapshot.latestEventLine with formatSecretRoomWhisper!
    const base = createRun(20261202, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      secretRoomMode: true,
      floorThemeMode: true,
    });
    const tideState: RunState = {
      ...base,
      tick: 25,
      lastEvents: [
        {
          type: 'secret_room_revealed',
          secretRoomId: 'sr_f4',
          kind: 'relic_cache',
          crackedWallPos: { x: 4, y: 2 },
          pos: { x: 6, y: 2 },
        },
        {
          type: 'corrode_tide_surge',
          pos: { x: 3, y: 2 },
          actorUid: base.party.members[0]!.uid,
          damage: 6,
          floorTurn: 4,
        },
      ],
    };
    const vm = projectRunStateToViewModel(tideState, { content: CONTENT_PACK });
    expect(vm.latestEventLine).toContain('蚀潮涌漫');

    const sceneSrc = readWorkspaceFile('src/scenes/ExploreScene.ts');
    const readSnapStart = sceneSrc.indexOf('private readSnapshot(');
    const readSnapEnd = sceneSrc.indexOf('private getRunPreRunBaseline(', readSnapStart);
    expect(readSnapStart).toBeGreaterThan(-1);
    expect(readSnapEnd).toBeGreaterThan(readSnapStart);
    const readSnapBody = sceneSrc.slice(readSnapStart, readSnapEnd);
    expect(readSnapBody).not.toContain('formatSecretRoomWhisper(');
  });

  it('[P1-2] subtracts var(--nc-safe-pad) from .nc-hud--explore-coach-open .nc-whisper-bar so 1680..1855px never overlaps the 760px explore coach', () => {
    const css = stripCssComments(readWorkspaceFile('src/ui/styles.css'));
    const mqBody = extractBalancedMediaBody(
      css,
      /@media\s*\(\s*min-width:\s*1440px\s*\)\s*and\s*\(\s*min-height:\s*900px\s*\)/,
    );
    expect(mqBody).not.toBeNull();
    expect(mqBody!).toMatch(
      /\.nc-hud--explore-coach-open\s+\.nc-whisper-bar\s*\{[^}]*max-width:\s*min\(\s*500px\s*,\s*calc\(\s*50%\s*-\s*var\(--nc-safe-pad\)\s*-\s*394px\s*\)\s*\)/,
    );

    // Geometry proof across 1440, 1680, 1728, 1800, 1920, 2560
    const checkClearance = (vw: number, safePad: number) => {
      const whisperMaxW = Math.min(500, vw * 0.5 - safePad - 394);
      const whisperRight = safePad + whisperMaxW;
      const coachLeft = vw * 0.5 - 380;
      return coachLeft - whisperRight;
    };
    expect(checkClearance(1440, 16)).toBeGreaterThanOrEqual(14);
    expect(checkClearance(1680, 48)).toBeGreaterThanOrEqual(14);
    expect(checkClearance(1728, 48)).toBeGreaterThanOrEqual(14);
    expect(checkClearance(1800, 48)).toBeGreaterThanOrEqual(14);
    expect(checkClearance(1920, 48)).toBeGreaterThanOrEqual(32);
    expect(checkClearance(2560, 160)).toBeGreaterThanOrEqual(240);
  });

  it('[P2-3] guards 720p desktop blocked skill popover rule with (min-height: 681px) so 1280x660 short-wide viewports never detach diagonally', () => {
    const css = stripCssComments(readWorkspaceFile('src/ui/styles.css'));
    const mqBody = extractBalancedMediaBody(
      css,
      /@media\s*\(\s*min-width:\s*1221px\s*\)\s*and\s*\(\s*min-height:\s*681px\s*\)\s*and\s*\(\s*max-height:\s*780px\s*\)/,
    );
    expect(mqBody).not.toBeNull();
    expect(mqBody!).toMatch(
      /\.nc-skill-popover\.nc-skill-popover--has-impact\.nc-skill-popover--blocked\s*\{[^}]*left:\s*calc\(100%\s*\+\s*8px\)[^}]*width:\s*min\(464px,\s*calc\(100vw\s*-\s*814px\)\)/,
    );
    expect(css).not.toMatch(/@media\s*\(\s*min-width:\s*1221px\s*\)\s*and\s*\(\s*max-height:\s*780px\s*\)/);
  });

  it('[P2-4] secret-room telemetry chip tooltip truthfully describes breaking/interacting with cracked walls before stepping in', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    const baseVm = createPreviewViewModelSource().getSnapshot();
    const vm: UiViewModel = {
      ...baseVm,
      dungeon: {
        ...baseVm.dungeon,
        floorTelemetry: {
          exploredPct: 25,
          remainingRoamers: 3,
          discoveredUnclaimedRelics: 0,
          discoveredUnclaimedSanctuaries: 0,
          secretRoomUnclaimed: 1,
          stairsStatus: 'undiscovered',
          stairsLabel: '石阶·未寻',
        },
      },
    };
    hud.update(vm);
    const chip = activeDom.host.findByClass('nc-floor-chip--secret-room');
    expect(chip).not.toBeNull();
    expect(chip!.title).toContain('撞破');
    expect(chip!.title).toContain('[E]');
    expect(findForbiddenTerm(chip!.title)).toBeNull();
    hud.destroy();
  });

  it('[P2-5] includes 已力竭 in fainted slot aria-label inside pactReplaceModal for screen-reader parity', () => {
    activeDom = installFakeDom();
    const modal = mountPactReplaceModal(activeDom.host as unknown as HTMLElement, {
      onSelectSlot: () => {},
      onCancel: () => {},
    });
    const snapParty = createPreviewViewModelSource().getSnapshot().party;
    expect(snapParty.length).toBeGreaterThanOrEqual(3);
    modal.open({
      targetIndex: 0,
      targetSpeciesId: 'seal_inscribe',
      targetName: '铭印兽',
      targetClan: 'seal',
      targetElement: 'earth',
      chancePct: 68,
      recommendedSlotIndex: 1,
      slots: [
        {
          slotIndex: 0,
          isLivingActive: true,
          isRecommended: false,
          unit: { ...snapParty[0]!, hp: 70, maxHp: 80, isActive: true },
        },
        {
          slotIndex: 1,
          isLivingActive: false,
          isRecommended: true,
          unit: { ...snapParty[1]!, hp: 0, maxHp: 84, isActive: false },
        },
        {
          slotIndex: 2,
          isLivingActive: false,
          isRecommended: false,
          unit: { ...snapParty[2]!, hp: 0, maxHp: 88, isActive: false },
        },
      ],
    });

    const slotBtns = activeDom.host.findAllByClass('nc-pact-replace-slot');
    expect(slotBtns).toHaveLength(3);
    expect(slotBtns[1]!.getAttribute('aria-label')).toContain('已力竭');
    expect(slotBtns[2]!.getAttribute('aria-label')).toContain('已力竭');
    expect(slotBtns[0]!.getAttribute('aria-label')).not.toContain('已力竭');
    modal.destroy();
  });

  it('[16781 Visual #1] Base Camp omits 可下滑 when starting-relic chips fit without scrolling (1080p) and styles dark thin scrollbars when scrolling (720p)', () => {
    const css = stripCssComments(readWorkspaceFile('src/ui/styles.css'));
    expect(css).toMatch(/\.nc-basecamp-loadout-chips\s*\{[^}]*scrollbar-width:\s*thin/);
    expect(css).toMatch(/\.nc-basecamp-loadout-chips::-webkit-scrollbar\b/);

    activeDom = installFakeDom();
    const preview = createPreviewBaseCampView();
    const overlay = mountBaseCampOverlay(activeDom.host as unknown as HTMLElement, {
      onToggleStarter: () => {},
      onPromoteLead: () => {},
      onResetDefaultSquad: () => {},
      onSelectDifficulty: () => {},
      onSelectStartingRelic: () => {},
      onStartRun: () => {},
      onOpenCodex: () => {},
      onOpenChronicle: () => {},
    });
    overlay.update(preview as BaseCampView, { isPreview: false });

    const chips = activeDom.host.findAllByClass('nc-basecamp-loadout-chips').at(-1)!;
    const relicLabel = activeDom.host
      .findAllByClass('nc-basecamp-loadout-label')
      .find((el) => el.textContent.startsWith('开局遗物'))!;
    expect(chips).toBeDefined();
    expect(relicLabel).toBeDefined();

    // Simulate 1920x1080: all 10 chips fit without scrolling (scrollHeight === clientHeight === 96)
    chips.scrollHeight = 96;
    chips.clientHeight = 96;
    activeDom.triggerResize();
    expect(relicLabel.textContent).not.toContain('可下滑');

    // Simulate 1280x720: chips overflow container (scrollHeight 124 > clientHeight 68)
    chips.scrollHeight = 124;
    chips.clientHeight = 68;
    activeDom.triggerResize();
    expect(relicLabel.textContent).toContain('可下滑');

    // [ReAudit P2-1] Selecting a starting relic at 1080p rebuilds loadout without rebuilding roster:
    // queueRosterScrollCue() MUST still fire so syncLoadoutRelicScrollHint strips 可下滑 without a manual resize!
    // Wire FakeElement prototype default for newly created chips containers to simulate 1080p non-overflow (96/96)
    const origCreateElement = (globalThis.document as unknown as { createElement: (tag: string) => FakeElement }).createElement;
    (globalThis.document as unknown as { createElement: (tag: string) => FakeElement }).createElement = (tag: string) => {
      const el = origCreateElement(tag);
      el.scrollHeight = 96;
      el.clientHeight = 96;
      return el;
    };
    try {
      const unlockedRelic = preview.startingRelicOptions?.find((r) => r.unlocked);
      const selectedView: BaseCampView = {
        ...preview,
        selectedStartingRelicId: unlockedRelic?.id ?? null,
        startingRelicOptions: (preview.startingRelicOptions ?? []).map((r) => ({
          ...r,
          selected: r.id === unlockedRelic?.id,
        })),
      };
      overlay.update(selectedView, { isPreview: false });
      const rebuiltLabel = activeDom.host
        .findAllByClass('nc-basecamp-loadout-label')
        .find((el) => el.textContent.startsWith('开局遗物'))!;
      expect(rebuiltLabel).toBeDefined();
      expect(rebuiltLabel.textContent).not.toContain('可下滑');

      // [ReAudit P2-2] Clearing to empty loadout or update(null) MUST clear detached refs so resize never mutates detached label
      rebuiltLabel.textContent = 'DETACHED_SENTINEL';
      overlay.update(
        { ...selectedView, startingRelicOptions: [], difficultyOptions: [] },
        { isPreview: false },
      );
      activeDom.triggerResize();
      expect(rebuiltLabel.textContent).toBe('DETACHED_SENTINEL');

      // Re-populate then update(null) -> detached label stays untouched on resize
      overlay.update(selectedView, { isPreview: false });
      const labelBeforeNull = activeDom.host
        .findAllByClass('nc-basecamp-loadout-label')
        .find((el) => el.textContent.startsWith('开局遗物'))!;
      labelBeforeNull.textContent = 'DETACHED_NULL_SENTINEL';
      overlay.update(null);
      activeDom.triggerResize();
      expect(labelBeforeNull.textContent).toBe('DETACHED_NULL_SENTINEL');
    } finally {
      (globalThis.document as unknown as { createElement: (tag: string) => FakeElement }).createElement = origCreateElement;
    }

    overlay.destroy();
  });

  it('[16781 Visual #2] Codex detail scroll cue switches to ↓ 下滑查看兽谱纪要 when all skill cards are already visible in viewport (1080p)', () => {
    activeDom = installFakeDom();
    const snap = createPreviewViewModelSource().getSnapshot();
    const codex = mountCodexModal(activeDom.host as unknown as HTMLElement, () => {});
    codex.open(snap.codex as CodexView);

    const detailPane = activeDom.host.findByClass('nc-codex-detail-pane')!;
    const scrollCue = activeDom.host.findByClass('nc-codex-scroll-cue')!;
    const skillCards = detailPane.findAllByClass('nc-codex-skill-card');
    expect(skillCards.length).toBeGreaterThanOrEqual(3);

    // 1920x1080: detailPane overflows slightly (lore below fold), while ALL skill cards fit inside detailPane.bottom
    detailPane.scrollHeight = 810;
    detailPane.clientHeight = 760;
    detailPane.scrollTop = 0;
    detailPane.rect = { top: 100, bottom: 860, left: 1000, right: 1400, width: 400, height: 760 };
    skillCards.forEach((c, idx) => {
      c.rect = { top: 520 + idx * 80, bottom: 590 + idx * 80, left: 1012, right: 1388, width: 376, height: 70 };
    });
    activeDom.triggerResize();
    expect(scrollCue.hidden).toBe(false);
    expect(scrollCue.textContent).toBe('↓ 下滑查看兽谱纪要');

    // 1280x720: last skill card extends below detailPane.bottom -> stays ↓ 下滑查看更多技能
    detailPane.clientHeight = 520;
    detailPane.rect = { top: 100, bottom: 620, left: 880, right: 1240, width: 360, height: 520 };
    skillCards[skillCards.length - 1]!.rect = {
      top: 590,
      bottom: 660,
      left: 892,
      right: 1228,
      width: 336,
      height: 70,
    };
    activeDom.triggerResize();
    expect(scrollCue.hidden).toBe(false);
    expect(scrollCue.textContent).toBe('↓ 下滑查看更多技能');

    codex.destroy();
  });
});
