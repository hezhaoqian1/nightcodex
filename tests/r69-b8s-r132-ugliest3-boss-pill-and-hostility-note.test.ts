import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { drawBossHudBar, type BossStageHudView } from '../src/render/bossStage';
import { PALETTE } from '../src/render/palette';
import { mountAltarOfferModal } from '../src/ui/altarOfferModal';
import { mountHud } from '../src/ui/hud';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { AltarOfferView, UiViewModel } from '../src/ui/viewModel';

type ListenerFn = (ev: unknown) => void;

class FakeClassList {
  private readonly set = new Set<string>();
  add(...tokens: string[]): void {
    for (const t of tokens) if (t) this.set.add(t);
  }
  remove(...tokens: string[]): void {
    for (const t of tokens) this.set.delete(t);
  }
  toggle(token: string, force?: boolean): boolean {
    if (force === undefined) {
      if (this.set.has(token)) {
        this.set.delete(token);
        return false;
      }
      this.set.add(token);
      return true;
    }
    if (force) {
      this.set.add(token);
      return true;
    }
    this.set.delete(token);
    return false;
  }
  contains(token: string): boolean {
    return this.set.has(token);
  }
  get value(): string {
    return Array.from(this.set).join(' ');
  }
  set value(v: string) {
    this.set.clear();
    for (const part of String(v).split(/\s+/)) if (part) this.set.add(part);
  }
}

class FakeEl {
  readonly tagName: string;
  readonly ownerDocument: FakeDoc;
  readonly classList = new FakeClassList();
  readonly children: FakeEl[] = [];
  readonly dataset: Record<string, string> = {};
  readonly style: Record<string, string> = {};
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, ListenerFn[]>();
  parentNode: FakeEl | null = null;
  parentElement: FakeEl | null = null;
  id = '';
  hidden = false;
  disabled = false;
  tabIndex = 0;
  title = '';
  type = '';
  value = '';
  scrollTop = 0;
  scrollLeft = 0;
  scrollHeight = 120;
  clientHeight = 120;
  scrollWidth = 200;
  clientWidth = 200;
  private _text = '';

  constructor(tag: string, doc: FakeDoc) {
    this.tagName = tag.toUpperCase();
    this.ownerDocument = doc;
  }

  get className(): string {
    return this.classList.value;
  }
  set className(v: string) {
    this.classList.value = v;
  }
  get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this.children.map((c) => c.textContent).join('');
  }
  set textContent(v: string | null) {
    this.children.length = 0;
    this._text = v ?? '';
  }
  get isConnected(): boolean {
    let cur: FakeEl | null = this;
    while (cur) {
      if (cur === this.ownerDocument.body) return true;
      cur = cur.parentElement;
    }
    return false;
  }
  get firstChild(): FakeEl | null {
    return this.children[0] ?? null;
  }
  get lastChild(): FakeEl | null {
    return this.children[this.children.length - 1] ?? null;
  }
  get nextSibling(): FakeEl | null {
    if (!this.parentElement) return null;
    const idx = this.parentElement.children.indexOf(this);
    return idx >= 0 && idx + 1 < this.parentElement.children.length
      ? this.parentElement.children[idx + 1]!
      : null;
  }
  get childNodes(): FakeEl[] {
    return this.children;
  }
  get attributes(): { readonly length: number; readonly [i: number]: { name: string; value: string } } {
    const entries: Array<{ name: string; value: string }> = [];
    for (const [name, value] of this.attrs.entries()) entries.push({ name, value });
    return entries as unknown as {
      readonly length: number;
      readonly [i: number]: { name: string; value: string };
    };
  }
  appendChild(child: FakeEl): FakeEl {
    if (child.parentElement) child.parentElement.removeChild(child);
    child.parentElement = this;
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  removeChild(child: FakeEl): FakeEl {
    const idx = this.children.indexOf(child);
    if (idx >= 0) this.children.splice(idx, 1);
    child.parentElement = null;
    child.parentNode = null;
    return child;
  }
  insertBefore(child: FakeEl, ref: FakeEl | null): FakeEl {
    if (!ref) return this.appendChild(child);
    if (child.parentElement) child.parentElement.removeChild(child);
    const idx = this.children.indexOf(ref);
    if (idx < 0) return this.appendChild(child);
    child.parentElement = this;
    child.parentNode = this;
    this.children.splice(idx, 0, child);
    return child;
  }
  replaceChildren(...nodes: Array<FakeEl | string>): void {
    for (const c of this.children) {
      c.parentElement = null;
      c.parentNode = null;
    }
    this.children.length = 0;
    this._text = '';
    for (const n of nodes) {
      if (typeof n === 'string') this._text += n;
      else this.appendChild(n);
    }
  }
  remove(): void {
    this.parentElement?.removeChild(this);
  }
  setAttribute(name: string, val: string): void {
    this.attrs.set(name, String(val));
    if (name === 'id') this.id = String(val);
    if (name === 'class') this.className = String(val);
    if (name === 'hidden') this.hidden = true;
    if (name === 'title') this.title = String(val);
    if (name.startsWith('data-')) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      this.dataset[camel] = String(val);
    }
  }
  getAttribute(name: string): string | null {
    if (name === 'id' && this.id) return this.id;
    if (name === 'class') return this.className;
    if (name === 'hidden') return this.hidden ? '' : null;
    return this.attrs.get(name) ?? null;
  }
  removeAttribute(name: string): void {
    this.attrs.delete(name);
    if (name === 'hidden') this.hidden = false;
  }
  hasAttribute(name: string): boolean {
    if (name === 'hidden') return this.hidden;
    return this.attrs.has(name);
  }
  addEventListener(type: string, fn: ListenerFn): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }
  removeEventListener(type: string, fn: ListenerFn): void {
    const arr = this.listeners.get(type);
    if (!arr) return;
    const idx = arr.indexOf(fn);
    if (idx >= 0) arr.splice(idx, 1);
  }
  focus(): void {
    this.ownerDocument.activeElement = this;
  }
  blur(): void {
    if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = null;
  }
  contains(node: FakeEl | null): boolean {
    let cur = node;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }
  closest(selector: string): FakeEl | null {
    const cls = selector.startsWith('.') ? selector.slice(1) : null;
    let cur: FakeEl | null = this;
    while (cur) {
      if (cls && cur.classList.contains(cls)) return cur;
      if (selector === '[role="dialog"]' && cur.getAttribute('role') === 'dialog') return cur;
      cur = cur.parentElement;
    }
    return null;
  }
  getBoundingClientRect(): { left: number; top: number; right: number; bottom: number; width: number; height: number } {
    return { left: 0, top: 0, right: this.clientWidth, bottom: this.clientHeight, width: this.clientWidth, height: this.clientHeight };
  }
  getContext(): null {
    return null;
  }
  querySelector(selector: string): FakeEl | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
  querySelectorAll(selector: string): FakeEl[] {
    const out: FakeEl[] = [];
    const cls = selector.startsWith('.') ? selector.slice(1) : null;
    const walk = (el: FakeEl): void => {
      for (const ch of el.children) {
        if (
          (cls && ch.classList.contains(cls)) ||
          (selector === '[role="dialog"]' && ch.getAttribute('role') === 'dialog')
        ) {
          out.push(ch);
        }
        walk(ch);
      }
    };
    walk(this);
    return out;
  }
  findByClass(cls: string): FakeEl | null {
    if (this.classList.contains(cls)) return this;
    for (const c of this.children) {
      const hit = c.findByClass(cls);
      if (hit) return hit;
    }
    return null;
  }
  findAllByClass(cls: string): FakeEl[] {
    const out: FakeEl[] = [];
    if (this.classList.contains(cls)) out.push(this);
    for (const c of this.children) out.push(...c.findAllByClass(cls));
    return out;
  }
}

class FakeDoc {
  readonly documentElement: FakeEl;
  readonly body: FakeEl;
  activeElement: FakeEl | null = null;
  private readonly listeners = new Map<string, ListenerFn[]>();

  constructor() {
    this.documentElement = new FakeEl('html', this);
    this.body = new FakeEl('body', this);
    this.documentElement.appendChild(this.body);
  }
  createElement(tag: string): FakeEl {
    return new FakeEl(tag, this);
  }
  createElementNS(_ns: string, tag: string): FakeEl {
    return new FakeEl(tag, this);
  }
  createTextNode(text: string): FakeEl {
    const el = new FakeEl('#text', this);
    el.textContent = text;
    return el;
  }
  addEventListener(type: string, fn: ListenerFn): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }
  removeEventListener(type: string, fn: ListenerFn): void {
    const arr = this.listeners.get(type);
    if (!arr) return;
    const idx = arr.indexOf(fn);
    if (idx >= 0) arr.splice(idx, 1);
  }
  querySelectorAll(selector: string): FakeEl[] {
    return this.body.querySelectorAll(selector);
  }
  querySelector(selector: string): FakeEl | null {
    return this.body.querySelector(selector);
  }
}

interface FakeEnv {
  doc: FakeDoc;
  host: FakeEl;
  dispatchWindowKeyDown(ev: { key: string; code?: string; repeat?: boolean }): { defaultPrevented: boolean };
  restore(): void;
}

function installFakeEnv(): FakeEnv {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const prevRaf = (globalThis as Record<string, unknown>).requestAnimationFrame;
  const prevCaf = (globalThis as Record<string, unknown>).cancelAnimationFrame;

  const doc = new FakeDoc();
  const host = doc.createElement('div');
  doc.body.appendChild(host);
  const winListeners = new Map<string, ListenerFn[]>();
  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    document: doc,
    addEventListener(type: string, fn: ListenerFn) {
      const arr = winListeners.get(type) ?? [];
      arr.push(fn);
      winListeners.set(type, arr);
    },
    removeEventListener(type: string, fn: ListenerFn) {
      const arr = winListeners.get(type);
      if (!arr) return;
      const idx = arr.indexOf(fn);
      if (idx >= 0) arr.splice(idx, 1);
    },
    getComputedStyle() {
      return { display: 'block', visibility: 'visible', opacity: '1' };
    },
    requestAnimationFrame: undefined as unknown,
    cancelAnimationFrame: undefined as unknown,
  };
  (globalThis as Record<string, unknown>).requestAnimationFrame = undefined;
  (globalThis as Record<string, unknown>).cancelAnimationFrame = undefined;
  (globalThis as Record<string, unknown>).document = doc;
  (globalThis as Record<string, unknown>).window = win;

  return {
    doc,
    host,
    dispatchWindowKeyDown(ev) {
      let defaultPrevented = false;
      const payload = {
        type: 'keydown',
        key: ev.key,
        code: ev.code ?? ev.key,
        repeat: Boolean(ev.repeat),
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        target: doc.body,
        preventDefault() {
          defaultPrevented = true;
        },
        stopPropagation() {},
      };
      for (const fn of [...(winListeners.get('keydown') ?? [])]) fn(payload);
      return { defaultPrevented };
    },
    restore() {
      (globalThis as Record<string, unknown>).document = prevDoc;
      (globalThis as Record<string, unknown>).window = prevWin;
      (globalThis as Record<string, unknown>).requestAnimationFrame = prevRaf;
      (globalThis as Record<string, unknown>).cancelAnimationFrame = prevCaf;
    },
  };
}

function readRepoFile(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), 'utf8');
}
function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}
function extractMediaBlocks(css: string, mediaPattern: RegExp): Array<{ header: string; body: string }> {
  const out: Array<{ header: string; body: string }> = [];
  let idx = 0;
  while (idx < css.length) {
    const at = css.indexOf('@media', idx);
    if (at < 0) break;
    const open = css.indexOf('{', at);
    if (open < 0) break;
    const header = css.slice(at, open).trim();
    let depth = 1;
    let pos = open + 1;
    while (pos < css.length && depth > 0) {
      if (css[pos] === '{') depth += 1;
      else if (css[pos] === '}') depth -= 1;
      pos += 1;
    }
    const body = css.slice(open + 1, pos - 1);
    if (mediaPattern.test(header)) out.push({ header, body });
    idx = pos;
  }
  return out;
}
function extractAllExactRuleBlocks(css: string, selector: string): string[] {
  const results: string[] = [];
  const normTarget = selector.trim().replace(/\s+/g, ' ');
  let idx = 0;
  while (idx < css.length) {
    const open = css.indexOf('{', idx);
    if (open < 0) break;
    const header = css.slice(idx, open).trim();
    let depth = 1;
    let pos = open + 1;
    while (pos < css.length && depth > 0) {
      if (css[pos] === '{') depth += 1;
      else if (css[pos] === '}') depth -= 1;
      pos += 1;
    }
    const body = css.slice(open + 1, pos - 1);
    if (!header.startsWith('@')) {
      const sels = header.split(',').map((s) => s.trim().replace(/\s+/g, ' '));
      if (sels.includes(normTarget)) results.push(body);
    }
    idx = pos;
  }
  return results;
}
function lin(c: number): number {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}
function lum(rgb: readonly [number, number, number]): number {
  return 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
}
function cr(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  const l1 = lum(a);
  const l2 = lum(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}
function over(
  fg: readonly [number, number, number],
  alpha: number,
  bg: readonly [number, number, number],
): readonly [number, number, number] {
  return [
    fg[0] * alpha + bg[0] * (1 - alpha),
    fg[1] * alpha + bg[1] * (1 - alpha),
    fg[2] * alpha + bg[2] * (1 - alpha),
  ];
}
function mulCvd(rgb: readonly [number, number, number], m: readonly number[]): readonly [number, number, number] {
  return [
    Math.max(0, Math.min(255, rgb[0] * m[0]! + rgb[1] * m[1]! + rgb[2] * m[2]!)),
    Math.max(0, Math.min(255, rgb[0] * m[3]! + rgb[1] * m[4]! + rgb[2] * m[5]!)),
    Math.max(0, Math.min(255, rgb[0] * m[6]! + rgb[1] * m[7]! + rgb[2] * m[8]!)),
  ];
}
const CVD_MATRICES: readonly (readonly number[])[] = [
  // Linear Vienot 1999
  [0.152286, 1.052583, -0.204868, 0.114503, 0.786281, 0.099216, -0.003882, -0.048116, 1.051998],
  [0.367322, 0.860646, -0.227968, 0.280085, 0.672501, 0.047413, -0.01182, 0.04294, 0.968881],
  [1.255528, -0.076749, -0.178779, -0.078411, 0.930809, 0.147602, 0.004733, 0.691367, 0.3039],
  // sRGB Vienot 1999
  [0.567, 0.433, 0, 0.558, 0.442, 0, 0, 0.242, 0.758],
  [0.625, 0.375, 0, 0.7, 0.3, 0, 0, 0.3, 0.7],
  [0.95, 0.05, 0, 0, 0.433, 0.567, 0, 0.475, 0.525],
];
function minContrastAllVisionBoth(
  fg: readonly [number, number, number],
  bg: readonly [number, number, number],
): number {
  let worst = cr(fg, bg);
  for (const m of CVD_MATRICES) worst = Math.min(worst, cr(mulCvd(fg, m), mulCvd(bg, m)));
  return worst;
}

let activeEnv: FakeEnv | null = null;
afterEach(() => {
  activeEnv?.restore();
  activeEnv = null;
});

// =============================================================================
// 1. 16781 R132 Ugliest #1: 09b-boss-target-popover (Final-Phase Pairing + Compact Charge)
// =============================================================================

describe('[R69-B8S #1] 16781 R132 Ugliest #1 (09b-boss-target-popover): final-phase horizontal pairing & deduplicated charge label', () => {
  it('compacts nc-target-pop-boss-charge when intentHead already displays the same ultimateName (single-read safe, preserving timing tokens) and keeps full label when different', () => {
    activeEnv = installFakeEnv();
    const hud = mountHud(activeEnv.host as unknown as HTMLElement);
    try {
      const base = createPreviewViewModelSource('battle').getSnapshot();
      const baseFoe = base.battle!.foes[0]!;
      const bossFoe = { ...baseFoe, instanceId: 'boss_f3', name: '焦瘴古兽', isBoss: true };
      const chargeReads = { obj: 0, rem: 0, ult: 0, target: 0, pierce: 0, interrupt: 0 };
      const hostileCharge = {
        ultimateId: 'f3_abyss_ult',
        get remainingTurns(): number {
          chargeReads.rem += 1;
          if (chargeReads.rem > 2) throw new Error('TOCTOU re-read of charge.remainingTurns');
          return 2;
        },
        get ultimateName(): string {
          chargeReads.ult += 1;
          if (chargeReads.ult > 2) throw new Error('TOCTOU re-read of charge.ultimateName');
          return '焦瘴覆阵';
        },
        get targetSummary(): string {
          chargeReads.target += 1;
          if (chargeReads.target > 2) throw new Error('TOCTOU re-read of charge.targetSummary');
          return '全体';
        },
        get pierceShield(): boolean {
          chargeReads.pierce += 1;
          if (chargeReads.pierce > 2) throw new Error('TOCTOU re-read of charge.pierceShield');
          return true;
        },
        get interruptLabel(): string {
          chargeReads.interrupt += 1;
          if (chargeReads.interrupt > 2) throw new Error('TOCTOU re-read of charge.interruptLabel');
          return '再施弱即破';
        },
        element: 'fire' as const,
      };
      const hostileBossStage = {
        archetypeId: 'f3_abyss' as const,
        bossName: '焦瘴古兽',
        bossTitle: '镇渊瘴兽',
        clan: 'corrode' as const,
        element: 'fire' as const,
        hp: 98,
        maxHp: 220,
        shield: 0,
        phase: 2 as const,
        maxPhases: 2 as const,
        phaseTitle: '焦瘴合围',
        phaseThresholdsBp: [5000],
        weakness: 1,
        enrageStacks: 0,
        effectiveHostility: 4,
        statuses: [],
        isSelectedTarget: true,
        hasLivingAdds: false,
        get charge() {
          chargeReads.obj += 1;
          if (chargeReads.obj > 2) throw new Error('TOCTOU re-read of bossStage.charge');
          return hostileCharge;
        },
        intentSummary: '蓄力中',
      };

      const matchingVm: UiViewModel = {
        ...base,
        battle: {
          ...base.battle!,
          foes: [bossFoe],
          enemyIntents: [
            {
              actorUid: bossFoe.instanceId,
              targetRow: 'all',
              estimatedDamage: 34,
              kind: 'sweep',
              skillName: '焦瘴覆阵',
              label: '群攻穿盾 · 预计 34 伤 (后排60%) · 剩余 2 回合',
              shortLabel: '▲ 穿盾群攻 34伤',
              remainingTurns: 2,
            },
          ],
          bossStage: hostileBossStage,
        },
      };

      hud.update(matchingVm);
      activeEnv.dispatchWindowKeyDown({ key: 't', code: 'KeyT' });
      const chargeEl = activeEnv.host.findByClass('nc-target-pop-boss-charge')!;
      expect(chargeEl).not.toBeNull();
      // Deduplicates skill name when intentHead already shows 「焦瘴覆阵」, while keeping timing & pierce intact
      expect(chargeEl.textContent).toBe('绝技 · 余 2 回合 · 全体（穿盾）');
      expect(chargeEl.textContent).not.toContain('蓄力绝技「焦瘴覆阵」');
      expect(chargeReads.obj).toBeLessThanOrEqual(2);
      expect(chargeReads.rem).toBeLessThanOrEqual(2);
      expect(chargeReads.ult).toBeLessThanOrEqual(2);
      expect(chargeReads.target).toBeLessThanOrEqual(2);
      expect(chargeReads.pierce).toBeLessThanOrEqual(2);
      expect(chargeReads.interrupt).toBeLessThanOrEqual(2);

      // When intent skill differs from charge ultimateName, keep full explicit ultimate name
      hud.update({
        ...matchingVm,
        battle: {
          ...matchingVm.battle!,
          enemyIntents: [
            {
              actorUid: bossFoe.instanceId,
              targetRow: 'front',
              estimatedDamage: 14,
              kind: 'attack',
              skillName: '赤爪撕击',
              label: '单攻前排 · 预计 14 伤',
              shortLabel: '▲ 前排 14伤',
            },
          ],
          bossStage: {
            archetypeId: 'f3_abyss',
            bossName: '焦瘴古兽',
            bossTitle: '镇渊瘴兽',
            clan: 'corrode',
            element: 'fire',
            hp: 98,
            maxHp: 220,
            shield: 0,
            phase: 2,
            maxPhases: 2,
            phaseTitle: '焦瘴合围',
            phaseThresholdsBp: [5000],
            weakness: 1,
            enrageStacks: 0,
            effectiveHostility: 4,
            statuses: [],
            isSelectedTarget: true,
            hasLivingAdds: false,
            intentSummary: '蓄力中',
            charge: {
              ultimateId: 'f3_abyss_ult',
              remainingTurns: 1,
              ultimateName: '焦瘴覆阵',
              targetSummary: '全体',
              pierceShield: true,
              element: 'fire',
              interruptLabel: '再施弱即破',
            },
          },
        },
      });
      const fullChargeEl = activeEnv.host.findByClass('nc-target-pop-boss-charge')!;
      expect(fullChargeEl.textContent).toBe('蓄力绝技「焦瘴覆阵」· 本回合释放 · 目标 全体（穿盾）');
    } finally {
      hud.destroy();
    }
  });

  it('pairs .nc-target-pop-boss-phase + .nc-target-pop-boss-charge on 1 row in final phase while preserving full-width P1 charge rule', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const p1Charge =
      extractAllExactRuleBlocks(css, '.nc-target-popover > .nc-target-pop-boss > .nc-target-pop-boss-charge').at(-1) ??
      '';
    expect(p1Charge).toMatch(/flex:\s*1\s+0\s+100%/);

    const finalPhasePair =
      extractAllExactRuleBlocks(
        css,
        '.nc-target-popover > .nc-target-pop-boss > .nc-target-pop-boss-phase + .nc-target-pop-boss-charge',
      ).at(-1) ?? '';
    expect(finalPhasePair).toMatch(/flex:\s*0\s+1\s+auto/);
  });
});

// =============================================================================
// 2. 16781 R132 Ugliest #2: 02-base-camp@720p Flex-Shrinking Single-Banner Relics
// =============================================================================

describe('[R69-B8S #2] 16781 R132 Ugliest #2 (02-base-camp@720p): flex-shrinking single-banner relics tray up to 114px', () => {
  it('enables flex-shrink min-height:0 on 720p single-banner loadout tray & lifts chips max-height to 114px without touching r69-b8n 88px baseline', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const desk720 = extractMediaBlocks(
      css,
      /@media\s*\(\s*min-width:\s*1121px\s*\)\s*and\s*\(\s*max-width:\s*1600px\s*\)\s*and\s*\(\s*min-height:\s*681px\s*\)\s*and\s*\(\s*max-height:\s*780px\s*\)/,
    )
      .map((b) => b.body)
      .join('\n');

    const sectionSel =
      '.nc-basecamp-shell > .nc-basecamp-harvest:not([hidden]) ~ .nc-basecamp-first-guide[hidden] ~ .nc-basecamp-body > .nc-basecamp-squad-col > .nc-basecamp-loadout-section';
    const relicsSel = `${sectionSel} > .nc-basecamp-loadout-group--relics`;
    const chipsSel = `${relicsSel} > .nc-basecamp-loadout-chips`;
    const detailSel = `${sectionSel} > .nc-basecamp-loadout-detail`;

    const secRule = extractAllExactRuleBlocks(desk720, sectionSel).at(-1) ?? '';
    const relRule = extractAllExactRuleBlocks(desk720, relicsSel).at(-1) ?? '';
    const chipsRule = extractAllExactRuleBlocks(desk720, chipsSel).at(-1) ?? '';
    const detailRule = extractAllExactRuleBlocks(desk720, detailSel).at(-1) ?? '';

    // [R142-1][P1] + [R142-R2-1][P1]: Section keeps overflow:hidden & min-height:167px (<= 209px@1121x681), group--relics clamps at min-height:66px (1 border + 3 pad + 15 label + 2 gap + 44 chips + 1px subpixel margin -> 0px overlap with detail), chips absorb squeeze 100:1 first down to 44px, and detail stays internally scrollable (min-height:48px; overflow-y:auto) so sticky embark-bar can NEVER hide ▼ 代价
    expect(secRule).toMatch(/flex:\s*0\s+1\s+auto/);
    expect(secRule).toMatch(/min-height:\s*167px/);
    expect(secRule).toMatch(/overflow:\s*hidden/);
    expect(relRule).toMatch(/flex:\s*0\s+100\s+auto/);
    expect(relRule).toMatch(/min-height:\s*66px/);
    expect(chipsRule).toMatch(/flex:\s*0\s+100\s+auto/);
    expect(chipsRule).toMatch(/min-height:\s*44px/);
    expect(chipsRule).toMatch(/max-height:\s*114px/);
    expect(detailRule).toMatch(/flex:\s*0\s+1\s+auto/);
    expect(detailRule).toMatch(/min-height:\s*48px/);
    expect(detailRule).toMatch(/overflow-y:\s*auto/);
  });
});

// =============================================================================
// 3. 16781 R132 Ugliest #3: 13-altar-modal (Teal [2] Key, Single-Row 3 Pills, Flattened Boxes)
// =============================================================================

describe('[R69-B8S #3] 16781 R132 Ugliest #3 (13-altar-modal): jade [2] badge, 1-row 3-member strip & flattened nested boxes', () => {
  it('aligns [2] leave shortcut key to teal/jade, prevents 2+1 member wrap, and flattens nested downside sub-boxes with >=3.0:1 3-CVD contrast', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));

    const cardRule =
      extractAllExactRuleBlocks(css, '.nc-altar-card').find((b) => /(?:^|[;\s])width\s*:/.test(b)) ??
      '';
    expect(cardRule).toMatch(/width:\s*min\(\s*820px,\s*calc\(\s*100%\s*-\s*24px\s*\)\s*\)/);

    const leaveKey =
      extractAllExactRuleBlocks(css, '.nc-altar-option--leave .nc-altar-option-key').at(-1) ?? '';
    expect(leaveKey).toMatch(/border-color:\s*var\(--nc-ally-teal\)/);
    expect(leaveKey).toMatch(/color:\s*var\(--nc-jade-bright\)/);
    // Contrast verification across Normal + 6 CVD models: #7AD4C8 text & #68C3B7 (--nc-ally-teal) border over #0E1422 (--nc-ink-deep)
    expect(minContrastAllVisionBoth([122, 212, 200], [14, 20, 34])).toBeGreaterThanOrEqual(4.5);
    expect(minContrastAllVisionBoth([104, 195, 183], [14, 20, 34])).toBeGreaterThanOrEqual(3.0);

    const prefixFullRow =
      extractAllExactRuleBlocks(
        css,
        '.nc-altar-option--offer > .nc-altar-downside > .nc-altar-member-strip-row > .nc-altar-member-strip-prefix',
      ).at(-1) ?? '';
    expect(prefixFullRow).toMatch(/flex:\s*1\s+0\s+100%/);

    const tightToken =
      extractAllExactRuleBlocks(
        css,
        '.nc-altar-option--offer > .nc-altar-downside > .nc-altar-member-strip-row > .nc-altar-member-strip > .nc-altar-member-token',
      ).at(-1) ?? '';
    expect(tightToken).toMatch(/padding:\s*1px\s+5px/);
    expect(tightToken).toMatch(/gap:\s*2px/);

    const flatNet =
      extractAllExactRuleBlocks(
        css,
        '.nc-altar-option--offer > .nc-altar-downside > .nc-altar-net-preview',
      ).at(-1) ?? '';
    expect(flatNet).toMatch(/background:\s*transparent/);

    const flatLeaveNote =
      extractAllExactRuleBlocks(
        css,
        '.nc-altar-option--leave > .nc-altar-downside.nc-altar-downside--leave > .nc-altar-leave-note',
      ).at(-1) ?? '';
    expect(flatLeaveNote).toMatch(/background:\s*transparent/);
    expect(flatLeaveNote).toMatch(/border-top:\s*1px\s+solid\s+rgba\(\s*154,\s*176,\s*218,\s*0\.96\s*\)/);

    const leaveDownsideBg = over([16, 23, 40], 0.58, [25, 34, 56]);
    const subpixelDiv = over([154, 176, 218], 0.58 * 0.96, leaveDownsideBg);
    expect(minContrastAllVisionBoth(subpixelDiv, leaveDownsideBg)).toBeGreaterThanOrEqual(3.0);
  });
});

// =============================================================================
// 4. 16781 R132 Top #5: 09-boss-battle@1080p drawPill 1.25px Border Stroke
// =============================================================================

describe('[R69-B8S #4] 16781 R132 Top #5 (09-boss-battle@1080p): drawPill 1.25px crisp border surviving 1.5x bilinear scaling', () => {
  it('strokes Boss HUD intent pill border at lineWidth >= 1.25 on .5 pixel centers', () => {
    const strokes: Array<{ strokeStyle: string; lineWidth: number; pts: Array<{ x: number; y: number }> }> = [];
    let curPts: Array<{ x: number; y: number }> = [];
    const ctxObj = {
      font: '12px sans-serif',
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      lineJoin: 'miter',
      lineCap: 'butt',
      miterLimit: 10,
      textAlign: 'left',
      textBaseline: 'alphabetic',
      globalAlpha: 1,
      save() {},
      restore() {},
      beginPath() {
        curPts = [];
      },
      moveTo(x: number, y: number) {
        curPts.push({ x, y });
      },
      lineTo(x: number, y: number) {
        curPts.push({ x, y });
      },
      closePath() {},
      rect() {},
      clip() {},
      arc() {},
      translate() {},
      scale() {},
      rotate() {},
      setLineDash() {},
      fill() {},
      stroke() {
        strokes.push({ strokeStyle: this.strokeStyle, lineWidth: this.lineWidth, pts: [...curPts] });
      },
      fillRect() {},
      strokeRect() {},
      fillText() {},
      strokeText() {},
      measureText(t: string) {
        return { width: t.length * 8 };
      },
    };
    const bossView: BossStageHudView = {
      archetypeId: 'f5_warden_brazier',
      bossName: '炉烬兽',
      bossTitle: '镇渊古炉 · 炉烬兽',
      clan: 'ember',
      element: 'metal',
      hp: 190,
      maxHp: 220,
      shield: 18,
      phase: 1,
      maxPhases: 3,
      phaseTitle: '铸铜镇殿',
      phaseThresholdsBp: [6500, 3000],
      weakness: 0,
      enrageStacks: 0,
      effectiveHostility: 2,
      statuses: [],
      isSelectedTarget: true,
      hasLivingAdds: true,
      charge: null,
      intentSummary: '单攻前排 · 16 伤',
    };

    drawBossHudBar(ctxObj as unknown as CanvasRenderingContext2D, bossView, 1.0, false, 1280);
    const pillStroke = strokes.find(
      (s) =>
        s.strokeStyle === PALETTE.borderStrong &&
        s.pts.length === 8 &&
        Math.max(...s.pts.map((p) => p.y)) - Math.min(...s.pts.map((p) => p.y)) <= 20,
    );
    expect(pillStroke).toBeDefined();
    expect(pillStroke!.lineWidth).toBeGreaterThanOrEqual(1.25);
  });
});

// =============================================================================
// 5. @mon-core [R140-Play-1]: Compact Hostility Conversion Note in [B] Popover
// =============================================================================

describe('[R69-B8S #5] @mon-core [R140-Play-1]: compact （每2点-1%） conversion note in [B] pact popover across all hostility source branches', () => {
  it('renders （每2点-1%） for combined, target-only, and floor-only hostility source details while preserving 单体 X + 本层 Y substring', () => {
    activeEnv = installFakeEnv();
    const hud = mountHud(activeEnv.host as unknown as HTMLElement);
    try {
      const base = createPreviewViewModelSource('battle').getSnapshot();
      const baseBinding = base.battle!.binding!;
      const baseBreakdown = baseBinding.breakdown!;

      // Combined: target + floor
      hud.update({
        ...base,
        battle: {
          ...base.battle!,
          binding: {
            ...baseBinding,
            breakdown: {
              ...baseBreakdown,
              targetHostility: 6,
              floorHostility: 4,
              hostilityPenaltyPct: 5,
            },
          },
        },
      });
      activeEnv.dispatchWindowKeyDown({ key: 'b', code: 'KeyB' });
      const pactPop = activeEnv.host.findByClass('nc-pact-popover')!;
      expect(pactPop.textContent).toContain('敌意来源：单体 6 + 本层 4（每2点-1%）');

      // Target-only
      hud.update({
        ...base,
        battle: {
          ...base.battle!,
          binding: {
            ...baseBinding,
            breakdown: {
              ...baseBreakdown,
              targetHostility: 8,
              floorHostility: undefined,
              hostilityPenaltyPct: 4,
            },
          },
        },
      });
      expect(pactPop.textContent).toContain('敌意来源：单体 8（每2点-1%）');

      // Floor-only
      hud.update({
        ...base,
        battle: {
          ...base.battle!,
          binding: {
            ...baseBinding,
            breakdown: {
              ...baseBreakdown,
              targetHostility: undefined,
              floorHostility: 10,
              hostilityPenaltyPct: 5,
            },
          },
        },
      });
      expect(pactPop.textContent).toContain('敌意来源：本层 10（每2点-1%）');
    } finally {
      hud.destroy();
    }
  });
});

// =============================================================================
// 6. [R142-2][P1]: Linear O(N) ALTAR_BLESSING_TOKEN_RE (zero \d+[^（）]* quadratic backtracking)
// =============================================================================

describe('[R69-B8S #6] [R142-2][P1]: ALTAR_BLESSING_TOKEN_RE strict O(N) on adversarial digit run without closing paren', () => {
  it('finishes 24k adversarial unclosed （合计000... payload in <15ms while preserving exact token highlighting', () => {
    const altarSrc = readRepoFile('src/ui/altarOfferModal.ts');
    expect(altarSrc).not.toMatch(/ALTAR_BLESSING_TOKEN_RE\s*=\s*[^;]*\\d\+[^;]*\[\^（）\]\*/);

    activeEnv = installFakeEnv();
    const modal = mountAltarOfferModal(activeEnv.host as unknown as HTMLElement, {
      onChoose: () => {},
    });
    try {
      const adversarial = `（合计${'0'.repeat(24000)}`;
      const t0 = performance.now();
      const offer: AltarOfferView = {
        altarId: 'altar_r142_redos',
        floor: 2,
        kind: 'vitality_pact',
        blessingHeadline: adversarial,
        blessingDetail: '全员气血 +24（合计 +72 气血）',
        hpCostPct: 20,
        totalHpSacrificed: 30,
        livingCount: 1,
        anyClampedToOneHp: false,
        memberPreviews: [{ name: '玄甲龟', currentHp: 100, maxHp: 100, hpLoss: 20, hpAfter: 80 }],
      };
      modal.update(offer);
      const elapsed = performance.now() - t0;
      expect(elapsed, `ALTAR_BLESSING_TOKEN_RE took ${elapsed.toFixed(1)}ms on 24k digits`).toBeLessThan(15);
      expect(activeEnv.host.findAllByClass('nc-nowrap-token').length).toBeGreaterThanOrEqual(2);
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 7. Strict Source & CSS Redlines
// =============================================================================

describe('[R69-B8S #7] Strict source & CSS redlines', () => {
  it('enforces balanced CSS braces, 780px < 660px cascade, and zero forbidden directives/patterns', () => {
    for (const rel of ['src/ui/hud.ts', 'src/render/bossStage.ts', 'src/ui/altarOfferModal.ts']) {
      const src = readRepoFile(rel);
      expect(src).not.toMatch(/@ts-ignore|@ts-expect-error|eslint-disable/);
      expect(src).not.toMatch(/\.innerHTML\s*=/);
      expect(src).not.toMatch(/\bMath\.random\s*\(/);
    }
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    let depth = 0;
    let minDepth = 0;
    for (const ch of css) {
      if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth < minDepth) minDepth = depth;
      }
    }
    expect(depth).toBe(0);
    expect(minDepth).toBe(0);
    expect(css).not.toMatch(/\b100vh\b/i);
    expect(css).not.toMatch(/backdrop-filter\s*:\s*[^;]*blur/i);
    expect(css).not.toMatch(/#000000\b|#ffffff\b/i);
    expect(css).not.toMatch(/★/);
    expect(css.indexOf('@media (max-height: 780px)')).toBeLessThan(
      css.indexOf('@media (max-height: 660px)'),
    );
  });
});
