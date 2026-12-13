import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { findForbiddenTerm } from '../src/data/index';
import { mountAltarOfferModal, type AltarOfferModalView } from '../src/ui/altarOfferModal';
import { mountCodexModal } from '../src/ui/codexModal';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';

/**
 * R69-B8E (Push #25) — Strict RED -> GREEN Regression Suite:
 * 1. `@mon-core [R123-Play-3][P1]`: Eliminate contradiction between "保底留 1 气血" and blocked
 *    "无法献血立契" in `src/ui/altarOfferModal.ts` while preserving 100% backward compatibility
 *    when `offerBlockedReason` is null/empty.
 * 2. `16781 R124 Top-1 [P1]`: Upgrade Codex detail active scroll cue to 52px opaque-bottom curtain
 *    (lower 26px solid `rgba(11, 15, 26, 0.98)`) + `DETAIL_ACTIVE_VEIL_HEIGHT_PX = 52` + 720p
 *    `.nc-detail-section--skills + .nc-detail-section--lore` margin-top push below fold.
 * 3. `16781 R124 Top-5 [P3]`: De-noise unlocked-but-unselected BaseCamp loadout chips from
 *    high-chroma teal to calm solid indigo-slate (`rgba(124, 146, 190, 0.72)` / `#131B2D`) with
 *    WCAG AA contrast and crisp 3-state differentiation (selected amber / unlocked slate / locked dashed).
 * 4. `16781 R124 Top-4 [P2]` (CSS): Relax cramped `0 2px` / `gap: 2px` explore minimap bottom
 *    status badges (`.nc-minimap-panel > .nc-floor-telemetry` & `> .nc-floor-chip`) with zero
 *    overflow across 1920x1080, 1280x720, and 1024x640.
 */

type Listener = (event: unknown) => void;

class FakeClassList {
  private readonly el: FakeElement;
  constructor(el: FakeElement) {
    this.el = el;
  }
  private tokens(): string[] {
    return this.el.className
      .split(/\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
  }
  private write(list: string[]): void {
    this.el.className = list.join(' ');
  }
  add(...names: string[]): void {
    const set = new Set(this.tokens());
    for (const n of names) if (n) set.add(n);
    this.write([...set]);
  }
  remove(...names: string[]): void {
    const rm = new Set(names);
    this.write(this.tokens().filter((t) => !rm.has(t)));
  }
  contains(name: string): boolean {
    return this.tokens().includes(name);
  }
  toggle(name: string, force?: boolean): boolean {
    const has = this.contains(name);
    const next = force ?? !has;
    if (next && !has) this.add(name);
    else if (!next && has) this.remove(name);
    return next;
  }
}

class FakeElement {
  public readonly nodeType = 1;
  public readonly tagName: string;
  public readonly ownerDocument: FakeDocument;
  public id = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public tabIndex = -1;
  public title = '';
  public type = '';
  public value = '';
  public width = 0;
  public height = 0;
  public scrollHeight = 400;
  public clientHeight = 300;
  public scrollTop = 0;
  public isConnected = true;
  public parentNode: FakeElement | null = null;
  public parentElement: FakeElement | null = null;
  public readonly children: FakeElement[] = [];
  public readonly attributes = new Map<string, string>();
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly style: Record<string, string> = {};
  public readonly classList: FakeClassList;
  private readonly listeners = new Map<string, Listener[]>();
  private _text = '';

  constructor(tagName: string, ownerDocument: FakeDocument) {
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = ownerDocument;
    this.classList = new FakeClassList(this);
  }

  get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }

  set textContent(val: string) {
    this._text = val ?? '';
    for (const c of this.children) {
      c.parentNode = null;
      c.parentElement = null;
      c.isConnected = false;
    }
    this.children.length = 0;
  }

  appendChild<T extends FakeElement>(child: T): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    child.parentElement = this;
    child.isConnected = this.isConnected;
    this.children.push(child);
    return child;
  }

  removeChild(child: FakeElement): FakeElement {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
      child.parentElement = null;
      child.isConnected = false;
    }
    return child;
  }

  replaceChildren(...nodes: FakeElement[]): void {
    this._text = '';
    for (const c of this.children) {
      c.parentNode = null;
      c.parentElement = null;
      c.isConnected = false;
    }
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }

  remove(): void {
    if (this.parentNode) this.parentNode.removeChild(this);
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
    if (name === 'id') this.id = String(value);
  }

  getAttribute(name: string): string | null {
    return this.attributes.has(name) ? this.attributes.get(name)! : null;
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name) || (name === 'hidden' && this.hidden);
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  contains(other: unknown): boolean {
    let cur = other as FakeElement | null;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  addEventListener(type: string, fn: Listener): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, fn: Listener): void {
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }

  focus(): void {
    this.ownerDocument.activeElement = this;
  }

  blur(): void {
    if (this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = this.ownerDocument.body;
    }
  }

  click(): void {
    if (this.disabled) return;
    const list = [...(this.listeners.get('click') ?? [])];
    for (const fn of list) fn({ target: this, preventDefault() {}, stopPropagation() {} });
  }

  getContext(_kind: string): Record<string, unknown> {
    return {
      setTransform() {},
      clearRect() {},
      save() {},
      restore() {},
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      arc() {},
      ellipse() {},
      rect() {},
      fill() {},
      stroke() {},
      fillRect() {},
      strokeRect() {},
      fillText() {},
      strokeText() {},
      quadraticCurveTo() {},
      bezierCurveTo() {},
      translate() {},
      rotate() {},
      scale() {},
      clip() {},
      setLineDash() {},
      createLinearGradient() {
        return { addColorStop() {} };
      },
      createRadialGradient() {
        return { addColorStop() {} };
      },
      measureText() {
        return { width: 10 };
      },
    };
  }

  getBoundingClientRect(): DOMRect {
    return {
      left: 0,
      top: 0,
      right: 120,
      bottom: 40,
      width: 120,
      height: 40,
      x: 0,
      y: 0,
      toJSON() {
        return {};
      },
    };
  }

  matches(selector: string): boolean {
    const trimmed = selector.trim();
    if (trimmed === '[role="dialog"]') return this.getAttribute('role') === 'dialog';
    if (trimmed === '[hidden]') return this.hidden;
    if (trimmed.startsWith('.')) return this.classList.contains(trimmed.slice(1));
    return this.tagName === trimmed.toUpperCase();
  }

  closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      for (const c of node.children) {
        if (c.matches(selector)) out.push(c);
        visit(c);
      }
    };
    visit(this);
    return out;
  }

  findByClass(cls: string): FakeElement | null {
    if (this.classList.contains(cls)) return this;
    for (const c of this.children) {
      const hit = c.findByClass(cls);
      if (hit) return hit;
    }
    return null;
  }

  findAllByClass(cls: string): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      if (node.classList.contains(cls)) out.push(node);
      for (const c of node.children) visit(c);
    };
    visit(this);
    return out;
  }
}

class FakeDocument {
  public readonly nodeType = 9;
  public readonly documentElement: FakeElement;
  public readonly body: FakeElement;
  public activeElement: FakeElement | null = null;
  private readonly listeners = new Map<string, Listener[]>();

  constructor() {
    this.documentElement = new FakeElement('html', this);
    this.body = new FakeElement('body', this);
    this.documentElement.appendChild(this.body);
    this.activeElement = this.body;
  }

  createElement(tag: string): FakeElement {
    return new FakeElement(tag, this);
  }

  addEventListener(type: string, fn: Listener): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, fn: Listener): void {
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }

  querySelectorAll(selector: string): FakeElement[] {
    return this.documentElement.querySelectorAll(selector);
  }
}

interface InstalledEnv {
  readonly doc: FakeDocument;
  readonly host: FakeElement;
  readonly restore: () => void;
}

const DOM_KEYS = ['document', 'window', 'Node', 'Element', 'HTMLElement', 'HTMLButtonElement'] as const;

function installFakeDom(): InstalledEnv {
  const prev = new Map<string, PropertyDescriptor | undefined>();
  for (const k of DOM_KEYS) prev.set(k, Object.getOwnPropertyDescriptor(globalThis, k));

  const doc = new FakeDocument();
  const host = doc.createElement('div');
  doc.body.appendChild(host);
  const winListeners = new Map<string, Listener[]>();
  const fakeWin = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener(type: string, fn: Listener) {
      const list = winListeners.get(type) ?? [];
      list.push(fn);
      winListeners.set(type, list);
    },
    removeEventListener(type: string, fn: Listener) {
      const list = winListeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    requestAnimationFrame(_cb: FrameRequestCallback): number {
      return 1;
    },
    cancelAnimationFrame(_id: number): void {},
    getComputedStyle(el: unknown): CSSStyleDeclaration {
      const fakeEl = el as FakeElement | null;
      return {
        display: fakeEl?.style.display || 'block',
        visibility: fakeEl?.style.visibility || 'visible',
        position: fakeEl?.style.position || 'fixed',
        zIndex: fakeEl?.style.zIndex || 'auto',
        paddingBottom: fakeEl?.style.paddingBottom || '',
      } as CSSStyleDeclaration;
    },
    matchMedia() {
      return { matches: false, addEventListener() {}, removeEventListener() {} };
    },
  };

  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: fakeWin, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Node', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeElement, configurable: true, writable: true });

  return {
    doc,
    host,
    restore() {
      for (const k of DOM_KEYS) {
        const d = prev.get(k);
        if (d === undefined) Reflect.deleteProperty(globalThis, k);
        else Object.defineProperty(globalThis, k, d);
      }
    },
  };
}

type Rgb = readonly [number, number, number];

function parseHexColor(hex: string): Rgb {
  const clean = hex.trim().replace(/^#/, '');
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

function compositeRgbaOver(r: number, g: number, b: number, a: number, bg: Rgb): Rgb {
  return [
    Math.round(r * a + bg[0] * (1 - a)),
    Math.round(g * a + bg[1] * (1 - a)),
    Math.round(b * a + bg[2] * (1 - a)),
  ];
}

function relLum([r, g, b]: Rgb): number {
  const lin = (c: number): number => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrastRatio(a: Rgb, b: Rgb): number {
  const la = relLum(a);
  const lb = relLum(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.resolve(__dirname, '..', relPath), 'utf8');
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function extractMediaBlocks(css: string, headerRe: RegExp): Array<{ readonly index: number; readonly body: string }> {
  const out: Array<{ readonly index: number; readonly body: string }> = [];
  const re = new RegExp(headerRe.source, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(css)) !== null) {
    const open = css.indexOf('{', m.index + m[0].length);
    if (open < 0) continue;
    let depth = 0;
    for (let i = open; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') {
        depth -= 1;
        if (depth === 0) {
          out.push({ index: m.index, body: css.slice(open + 1, i) });
          break;
        }
      }
    }
  }
  return out;
}

function extractAllExactRuleBlocks(scopeCss: string, exactSelector: string): string[] {
  const escaped = exactSelector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?:^|[}\\n])\\s*${escaped}\\s*\\{([^}]*)\\}`, 'g');
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(scopeCss)) !== null) {
    out.push(m[1] ?? '');
  }
  return out;
}

let activeEnv: InstalledEnv | null = null;
afterEach(() => {
  activeEnv?.restore();
  activeEnv = null;
});

describe('[R69-B8E] Push #25 Zero-Conflict UI/Copy Fixes (Altar Blocked Copy, Codex 52px Veil, BaseCamp Chip Hierarchy, Minimap Chips)', () => {
  it('1. [@mon-core R123-Play-3][P1]: eliminates contradictory 保底留 1 气血 / (保底) / 含保底留 1 血 when altar offer is blocked while preserving 100% legacy copy when unblocked', () => {
    activeEnv = installFakeDom();
    const modal = mountAltarOfferModal(activeEnv.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });
    try {
      // Case 1A: Partial HP shortfall (need 54, can pay 52, member 3 short by 2 HP)
      const partialShortfallOffer: AltarOfferModalView = {
        altarId: 'altar_f2_shortfall',
        floor: 2,
        kind: 'vitality_pact',
        hpCostPct: 20,
        livingCount: 3,
        totalHpSacrificed: 52,
        totalHpHealed: 14,
        anyClampedToOneHp: true,
        memberPreviews: [
          { name: '檐鸣兽', currentHp: 78, maxHp: 78, hpLoss: 15, hpAfter: 63 },
          { name: '苔蚀兽', currentHp: 83, maxHp: 83, hpLoss: 16, hpAfter: 67 },
          { name: '烛烬兽', currentHp: 22, maxHp: 115, hpLoss: 21, hpAfter: 1 },
        ],
        blessingHeadline: '全队气血上限 +15%（保底 +4）· 攻击 +1',
        blessingDetail: '存活 3 兽永久上限合计 +40，即刻回血 +14，攻击各 +1（合计 +3）。',
        fallbackNote: null,
        offerBlockedReason: '气血不足全额血祭（需 54，可献 52），无法献血立契',
      };
      modal.update(partialShortfallOffer);

      const dialog = activeEnv.host.findByClass('nc-altar-card')!;
      const metaEl = activeEnv.host.findByClass('nc-altar-meta')!;
      const offerBtn = activeEnv.host.findByClass('nc-altar-option--offer')!;
      const costSummary = offerBtn.findByClass('nc-altar-cost-summary')!;
      const memberStrip = offerBtn.findByClass('nc-altar-member-strip')!;

      expect(offerBtn.disabled).toBe(true);
      expect(offerBtn.getAttribute('aria-disabled')).toBe('true');

      // Zero self-contradicting "保底留 1 气血不致死" / "触发 1 气血保底" / "(保底)" / "含保底留 1 血"
      expect(costSummary.textContent).not.toContain('保底留 1 气血不致死');
      expect(costSummary.textContent).not.toContain('已有夜兽触发 1 气血保底');
      expect(costSummary.textContent).toContain('全额需 54 气血');
      expect(costSummary.textContent).toContain('仅可献 52');
      expect(costSummary.textContent).toContain('不足全额血祭');

      expect(memberStrip.textContent).not.toContain('(保底)');
      expect(memberStrip.textContent).toBe('檐鸣兽 78→63 · 苔蚀兽 83→67 · 烛烬兽 22→1(缺2)');

      expect(metaEl.textContent).not.toContain('含保底留 1 血');
      expect(metaEl.textContent).toContain('· 气血不足全额血祭');
      expect(findForbiddenTerm(dialog.textContent)).toBeNull();

      // Case 1B: All-1-HP party blocked
      modal.update({
        ...partialShortfallOffer,
        altarId: 'altar_f2_one_hp',
        totalHpSacrificed: 0,
        memberPreviews: [
          { name: '檐鸣兽', currentHp: 1, maxHp: 40, hpLoss: 0, hpAfter: 1 },
          { name: '苔蚀兽', currentHp: 1, maxHp: 40, hpLoss: 0, hpAfter: 1 },
          { name: '烛烬兽', currentHp: 1, maxHp: 40, hpLoss: 0, hpAfter: 1 },
        ],
        offerBlockedReason: '全队仅余 1 气血，无法献血立契',
      });
      const oneHpCost = activeEnv.host.findByClass('nc-altar-option--offer')!.findByClass('nc-altar-cost-summary')!;
      const oneHpStrip = activeEnv.host.findByClass('nc-altar-option--offer')!.findByClass('nc-altar-member-strip')!;
      expect(oneHpCost.textContent).not.toContain('保底留 1 气血不致死');
      expect(oneHpCost.textContent).not.toContain('已有夜兽触发 1 气血保底');
      expect(oneHpCost.textContent).toContain('全额需 24 气血');
      expect(oneHpCost.textContent).toContain('仅可献 0');
      expect(oneHpStrip.textContent).not.toContain('(保底)');
      expect(oneHpStrip.textContent).toBe('檐鸣兽 1→1(缺8) · 苔蚀兽 1→1(缺8) · 烛烬兽 1→1(缺8)');
      expect(metaEl.textContent).not.toContain('含保底留 1 血');
      expect(metaEl.textContent).toContain('· 气血不足全额血祭');

      // Case 1C: Empty memberPreviews fallback while blocked
      modal.update({
        ...partialShortfallOffer,
        altarId: 'altar_f2_empty_previews',
        memberPreviews: [],
        totalHpSacrificed: 0,
        offerBlockedReason: '全队仅余 1 气血，无法献血立契',
      });
      const emptyCost = activeEnv.host.findByClass('nc-altar-option--offer')!.findByClass('nc-altar-cost-summary')!;
      expect(emptyCost.textContent).not.toContain('保底留 1 气血不致死');
      expect(emptyCost.textContent).toContain('不足全额血祭');
      expect(metaEl.textContent).not.toContain('含保底留 1 血');
      expect(metaEl.textContent).toContain('· 气血不足全额血祭');

      // Case 1D: Non-HP block (sight_pact already fully revealed) must neither claim 保底留 1 气血不致死 nor falsely claim 不足全额血祭
      modal.update({
        altarId: 'altar_f1_sight_max',
        floor: 1,
        kind: 'sight_pact',
        hpCostPct: 20,
        livingCount: 2,
        totalHpSacrificed: 31,
        anyClampedToOneHp: false,
        memberPreviews: [
          { name: '檐鸣兽', currentHp: 78, maxHp: 78, hpLoss: 15, hpAfter: 63 },
          { name: '苔蚀兽', currentHp: 83, maxHp: 83, hpLoss: 16, hpAfter: 67 },
        ],
        blessingHeadline: '本层视野已达上限（7）· 全层节点显形',
        blessingDetail: '立即刷新视野至 7 格，本层特殊节点已尽数探明。',
        fallbackNote: null,
        offerBlockedReason: '视野已达上限且全层已探明，无需献血',
      });
      const sightCost = activeEnv.host.findByClass('nc-altar-option--offer')!.findByClass('nc-altar-cost-summary')!;
      expect(sightCost.textContent).not.toContain('保底留 1 气血不致死');
      expect(sightCost.textContent).not.toContain('不足全额血祭');
      expect(sightCost.textContent).toContain('无需献血立契');
      expect(metaEl.textContent).not.toContain('含保底留 1 血');
      expect(metaEl.textContent).not.toContain('气血不足全额血祭');

      // Case 1E: Unblocked / legacy r52 fixture MUST remain 100% verbatim backward-compatible!
      modal.update({
        altarId: 'altar_f2_legacy_unblocked',
        floor: 2,
        kind: 'vitality_pact',
        hpCostPct: 20,
        livingCount: 3,
        totalHpSacrificed: 10,
        anyClampedToOneHp: true,
        memberPreviews: [
          { name: '檐鸣兽', currentHp: 7, maxHp: 30, hpLoss: 6, hpAfter: 1 },
          { name: '苔蚀兽', currentHp: 5, maxHp: 30, hpLoss: 4, hpAfter: 1 },
          { name: '烛烬兽', currentHp: 1, maxHp: 30, hpLoss: 0, hpAfter: 1 },
        ],
        blessingHeadline: '全队气血上限 +15%（保底 +4）· 攻击 +1',
        blessingDetail: '3 只存活夜兽共增最大气血 +14。',
        fallbackNote: null,
        offerBlockedReason: null,
      });
      const legacyOfferBtn = activeEnv.host.findByClass('nc-altar-option--offer')!;
      const legacyCost = legacyOfferBtn.findByClass('nc-altar-cost-summary')!;
      const legacyStrip = legacyOfferBtn.findByClass('nc-altar-member-strip')!;
      expect(legacyCost.textContent).toBe(
        '全队存活 3 兽各献最大气血 20%（共损 10 气血，保底留 1 气血不致死）；已有夜兽触发 1 气血保底。',
      );
      expect(legacyStrip.textContent).toBe('檐鸣兽 7→1 · 苔蚀兽 5→1(保底) · 烛烬兽 1→1(保底)');
      expect(metaEl.textContent).toBe('血祭比例 20% 最大气血 · 存活 3 兽 · 共损 10 气血 · 含保底留 1 血');
    } finally {
      modal.destroy();
    }
  });

  it('2. [16781 R124 Top-1][P1]: upgrades Codex detail active scroll cue to 52px opaque-bottom curtain + pushes 兽谱纪要 cleanly below 720p fold while preserving R69-B8C 40px baseline', () => {
    const codexSrc = readRepoFile('src/ui/codexModal.ts');
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));

    // codexModal.ts syncs active veil height to 52px while preserving R69-B7Y 34px/48px constants
    expect(codexSrc).toMatch(/DETAIL_ACTIVE_VEIL_HEIGHT_PX\s*=\s*52\b/);
    expect(codexSrc).toMatch(/DETAIL_ACTIVE_CUE_HEIGHT_PX\s*=\s*34\b/);
    expect(codexSrc).toMatch(/DETAIL_ACTIVE_BOTTOM_PAD_PX\s*=\s*48\b/);

    // Runtime DOM tags skills & lore sections so 720p CSS can push 兽谱纪要 cleanly below the fold
    activeEnv = installFakeDom();
    const modal = mountCodexModal(activeEnv.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    try {
      const codexSnap = createPreviewViewModelSource('dungeon').getSnapshot().codex;
      modal.open(codexSnap);
      const detailPane = activeEnv.host.findByClass('nc-codex-detail-pane')!;
      const skillsSection = detailPane.findByClass('nc-detail-section--skills');
      const loreSection = detailPane.findByClass('nc-detail-section--lore');
      expect(skillsSection).not.toBeNull();
      expect(skillsSection!.classList.contains('nc-detail-section')).toBe(true);
      expect(loreSection).not.toBeNull();
      expect(loreSection!.classList.contains('nc-detail-section')).toBe(true);
      expect(loreSection!.textContent).toContain('兽谱纪要');
    } finally {
      modal.destroy();
    }

    // Preserves R69-B8C 40px rule intact, then overrides via higher-specificity .nc-codex-modal ... 52px solid-bottom curtain
    const baselineSel = '.nc-codex-detail-wrap.nc-codex-detail-wrap--has-more-below > .nc-codex-scroll-cue';
    const upgradedSel = `.nc-codex-modal ${baselineSel}`;
    const baselineIdx = css.indexOf(baselineSel);
    const upgradedIdx = css.indexOf(upgradedSel);
    expect(baselineIdx).toBeGreaterThan(-1);
    expect(upgradedIdx, '52px solid-bottom curtain rule must cascade AFTER R69-B8C 40px baseline').toBeGreaterThan(baselineIdx);

    const upgradedRule = extractAllExactRuleBlocks(css, upgradedSel).at(-1) ?? '';
    expect(upgradedRule).toMatch(/height:\s*52px/);
    expect(upgradedRule).toMatch(/padding-top:\s*24px/);
    expect(upgradedRule).toMatch(/rgba\(\s*11,\s*15,\s*26,\s*0\.98\s*\)/);
    expect(css).not.toMatch(/\.nc-codex-detail-pane::after\b/);

    // Active detail pane clearance matches 52px curtain (>= 56px)
    const paneSel = '.nc-codex-modal .nc-codex-detail-wrap.nc-codex-detail-wrap--has-more-below > .nc-codex-detail-pane';
    const paneRule = extractAllExactRuleBlocks(css, paneSel).at(-1) ?? '';
    const padBottom = Number.parseInt(/padding-bottom:\s*(\d+)px/.exec(paneRule)?.[1] ?? '0', 10);
    expect(padBottom).toBeGreaterThanOrEqual(56);

    // <= 780px pushes 兽谱纪要 section cleanly below fold when following skills section
    const body780 = extractMediaBlocks(css, /@media\s*\(\s*max-height:\s*780px\s*\)/)
      .map((b) => b.body)
      .join('\n');
    const lorePushRule = extractAllExactRuleBlocks(
      body780,
      '.nc-codex-modal .nc-detail-section--skills + .nc-detail-section--lore',
    ).at(-1) ?? '';
    const marginTopPx = Number.parseInt(/margin-top:\s*(\d+)px/.exec(lorePushRule)?.[1] ?? '0', 10);
    expect(marginTopPx, '720p must push 兽谱纪要 section >= 16px below skills section so top strokes never peek above curtain').toBeGreaterThanOrEqual(16);
  });

  it('3. [16781 R124 Top-5][P3]: de-noises BaseCamp unlocked-unselected loadout chips to calm WCAG-AA indigo-slate while keeping amber selected & dashed locked states distinct', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));

    const legacyTealSel =
      '.nc-btn.nc-basecamp-loadout-chip:disabled:not(.nc-basecamp-loadout-chip--locked):not(.nc-basecamp-loadout-chip--selected)';
    const denoisedSel =
      '.nc-basecamp-loadout-chips > .nc-btn.nc-basecamp-loadout-chip:not(.nc-basecamp-loadout-chip--locked):not(.nc-basecamp-loadout-chip--selected)';
    const hoverSel =
      '.nc-basecamp-loadout-chips > .nc-btn.nc-basecamp-loadout-chip:hover:not(:disabled):not(.nc-basecamp-loadout-chip--locked):not(.nc-basecamp-loadout-chip--selected)';

    const legacyIdx = css.indexOf(legacyTealSel);
    const denoisedIdx = css.indexOf(denoisedSel);
    expect(legacyIdx).toBeGreaterThan(-1);
    expect(denoisedIdx, 'De-noised unlocked-unselected chip rule must cascade AFTER R69-B7U/B7W teal rules').toBeGreaterThan(legacyIdx);

    const denoisedRule = extractAllExactRuleBlocks(css, denoisedSel).at(-1) ?? '';
    expect(denoisedRule).toMatch(/border-style:\s*solid/);
    expect(denoisedRule).toMatch(/border-color:\s*rgba\(\s*124,\s*146,\s*190,\s*0\.72\s*\)/);
    expect(denoisedRule).toMatch(/background:\s*#131B2D/i);
    expect(denoisedRule).toMatch(/color:\s*var\(--nc-text-primary\)/);
    expect(denoisedRule).not.toContain('--nc-ally-teal');
    expect(denoisedRule).not.toContain('104, 195, 183');

    // Explicit hover feedback remains crisp and follows denoised rule
    const hoverIdx = css.indexOf(hoverSel);
    expect(hoverIdx).toBeGreaterThan(denoisedIdx);
    const hoverRule = extractAllExactRuleBlocks(css, hoverSel).at(-1) ?? '';
    expect(hoverRule).toMatch(/border-color:\s*var\(--nc-amber-primary\)/);

    // WCAG 2.1 AA contrast math: border >= 3.0:1 against both #0E1422 (--nc-ink-deep) and #131B2D; text >= 4.5:1
    const inkDeep = parseHexColor('#0E1422');
    const chipBg = parseHexColor('#131B2D');
    const textPrimary = parseHexColor('#EDE6D6');
    const borderOnInk = compositeRgbaOver(124, 146, 190, 0.72, inkDeep);
    const borderOnChip = compositeRgbaOver(124, 146, 190, 0.72, chipBg);
    expect(contrastRatio(borderOnInk, inkDeep)).toBeGreaterThanOrEqual(3.0);
    expect(contrastRatio(borderOnChip, chipBg)).toBeGreaterThanOrEqual(3.0);
    expect(contrastRatio(textPrimary, chipBg)).toBeGreaterThanOrEqual(4.5);

    // Locked dashed border (>= 0.75 alpha) & selected amber solid states remain preserved
    expect(css).toMatch(/\.nc-btn\.nc-basecamp-loadout-chip--locked[^{]*\{[^}]*border-color:\s*rgba\(101,\s*123,\s*168,\s*0\.78\)/);
    expect(css).toMatch(/\.nc-btn\.nc-basecamp-loadout-chip\.nc-basecamp-loadout-chip--selected[^{]*\{[^}]*border-color:\s*var\(--nc-amber-bright\)/);
  });

  it('4. [16781 R124 Top-4][P2]: relaxes cramped explore minimap bottom status chips to breathable padding & gap across 1080p, 1280x720 & 1024x640 with zero overflow', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));

    // A) Base desktop (1440x900 / 1920x1080)
    const baseTel = extractAllExactRuleBlocks(css, '.nc-minimap-panel > .nc-floor-telemetry').at(0) ?? '';
    const baseChip = extractAllExactRuleBlocks(css, '.nc-minimap-panel > .nc-floor-telemetry > .nc-floor-chip').at(0) ?? '';
    expect(baseTel).toMatch(/gap:\s*4px\s+6px/);
    expect(baseChip).toMatch(/padding:\s*2px\s+6px/);
    expect(baseChip).toMatch(/letter-spacing:\s*0/);

    // B) 1280x720 (@media max-height: 780px)
    const body780 = extractMediaBlocks(css, /@media\s*\(\s*max-height:\s*780px\s*\)/)
      .map((b) => b.body)
      .join('\n');
    const tel780 = extractAllExactRuleBlocks(body780, '.nc-minimap-panel > .nc-floor-telemetry').at(-1) ?? '';
    const chip780 = extractAllExactRuleBlocks(body780, '.nc-minimap-panel > .nc-floor-telemetry > .nc-floor-chip').at(-1) ?? '';
    const pad780 = /padding:\s*(\d+)px\s+(\d+)px/.exec(chip780);
    expect(tel780).toMatch(/gap:\s*4px\s+5px/);
    expect(pad780).not.toBeNull();
    expect(Number.parseInt(pad780![1]!, 10)).toBeGreaterThanOrEqual(2);
    expect(Number.parseInt(pad780![2]!, 10)).toBeGreaterThanOrEqual(5);
    expect(chip780).toMatch(/letter-spacing:\s*0/);

    // C) 1024x640 (@media max-width: 780px, max-height: 660px)
    const body660 = extractMediaBlocks(css, /@media\s*\(\s*max-width:\s*780px\s*\)\s*,\s*\(\s*max-height:\s*660px\s*\)/)
      .map((b) => b.body)
      .join('\n');
    const tel660 = extractAllExactRuleBlocks(body660, '.nc-minimap-panel > .nc-floor-telemetry').at(-1) ?? '';
    const chip660 = extractAllExactRuleBlocks(body660, '.nc-minimap-panel > .nc-floor-telemetry > .nc-floor-chip').at(-1) ?? '';
    const pad660 = /padding:\s*(\d+)px\s+(\d+)px/.exec(chip660);
    expect(tel660).toMatch(/gap:\s*3px\s+4px/);
    expect(pad660).not.toBeNull();
    expect(Number.parseInt(pad660![1]!, 10)).toBeGreaterThanOrEqual(1);
    expect(Number.parseInt(pad660![2]!, 10)).toBeGreaterThanOrEqual(5);
    expect(chip660).toMatch(/letter-spacing:\s*0/);

    // Geometry proof: longest single chip (`石阶·未寻` ~58px text) + chrome fits comfortably inside 162px (1024x640), 190px (1280x720), 214px (1920x1080)
    const longestChipText = 4 * 12 + 10; // 58px
    expect(longestChipText + Number.parseInt(pad660![2]!, 10) * 2 + 2).toBeLessThanOrEqual(162);
    expect(longestChipText + Number.parseInt(pad780![2]!, 10) * 2 + 2).toBeLessThanOrEqual(190);
    // 3 default Floor-1 chips on row 1 at 1280x720 (探索11% + 异兽4 + 石阶·未寻 + 2*5px gap) <= 190px
    const chrome720 = Number.parseInt(pad780![2]!, 10) * 2 + 2;
    const row1At720 = (2 * 12 + 3 * 7.5 + chrome720) + (2 * 12 + 1 * 7.5 + chrome720) + (longestChipText + chrome720) + 2 * 5;
    expect(row1At720).toBeLessThanOrEqual(190);
  });

  it('5. Hard redlines & source hygiene across touched files (zero any/innerHTML/blur/pure-hex/<12px/100vh/★/forbidden terms & balanced CSS braces)', () => {
    const cssRaw = readRepoFile('src/ui/styles.css');
    const css = stripCssComments(cssRaw);
    const altarSrc = readRepoFile('src/ui/altarOfferModal.ts');
    const codexSrc = readRepoFile('src/ui/codexModal.ts');
    const testSrc = readRepoFile('tests/r69-b8e-altar-codex-basecamp-polish.test.ts');

    // CSS brace balance & redlines
    let braceDepth = 0;
    for (let i = 0; i < css.length; i += 1) {
      if (css[i] === '{') braceDepth += 1;
      else if (css[i] === '}') braceDepth -= 1;
      expect(braceDepth, `Negative CSS brace depth at char ${i}`).toBeGreaterThanOrEqual(0);
    }
    expect(braceDepth, 'Unbalanced braces in src/ui/styles.css').toBe(0);
    expect(css).not.toMatch(/backdrop-filter:\s*blur\(/i);
    expect(css).not.toMatch(/(?:^|[^a-z-])filter:\s*blur\(/i);
    expect(css).not.toMatch(/\b100vh\b/i);
    expect(css).not.toContain('★');
    expect(css).not.toMatch(/#(?:000000|ffffff)\b/i);
    expect(findForbiddenTerm(css)).toBeNull();
    for (const m of css.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/gi)) {
      expect(Number.parseFloat(m[1] ?? '0')).toBeGreaterThanOrEqual(12);
    }

    // TS redlines across touched TS files
    for (const [label, src] of [
      ['src/ui/altarOfferModal.ts', altarSrc],
      ['src/ui/codexModal.ts', codexSrc],
    ] as const) {
      expect(findForbiddenTerm(src), `Forbidden term in ${label}`).toBeNull();
      expect(src, `Explicit any in ${label}`).not.toMatch(/:\s*any\b|\bas\s+any\b/);
      expect(src, `@ts-ignore in ${label}`).not.toContain('@ts-ignore');
      expect(src, `@ts-expect-error in ${label}`).not.toContain('@ts-expect-error');
      expect(src, `eslint-disable in ${label}`).not.toContain('eslint-disable');
      expect(src, `innerHTML in ${label}`).not.toContain('innerHTML');
      expect(src, `Math.random in ${label}`).not.toContain('Math.' + 'random');
      expect(src, `★ in ${label}`).not.toContain('★');
      expect(src, `Pure black hex in ${label}`).not.toMatch(/#000(?:000)?\b/i);
      expect(src, `Pure white hex in ${label}`).not.toMatch(/#FFF(?:FFF)?\b/i);
    }
    expect(altarSrc).not.toContain('JSON.stringify');
    expect(findForbiddenTerm(testSrc)).toBeNull();
  });
});
