/**
 * Strict RED -> GREEN reproduction suite for SpotCheck Strict Auditor (`18ca21e0`)
 * real findings on commits `5c3f20b..47d64e6`:
 * - Finding #2 [P1]: `.nc-chronicle-import-replace-btn` resting state Protanopia contrast >= 4.5:1
 * - Finding #3 [P1]: `.nc-chronicle-card` uses container-relative `calc(100% - ...)` (not `100vh`) & fits 720p/640p without nested double scrollbars
 * - Finding #4 [P1]: Prototype-key (`toString`/`constructor`) & non-array resilience in `shrineOfferModal.ts`, `baseCampView.ts`, `chronicleModal.ts`
 * - Finding #5 [P2]: Altar upside/downside equal flex rail alignment in `styles.css`
 * - Finding #6 [P2]: `chronicleModal.update({ isPreview })` status sync + `.nc-btn*:hover:not(:disabled)` prevents disabled hover bleed
 */

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { createDefaultMetaProgress } from '../src/save/storage';
import { buildBaseCampView } from '../src/ui/baseCampView';
import { mountChronicleModal } from '../src/ui/chronicleModal';
import { mountShrineOfferModal } from '../src/ui/shrineOfferModal';
import type { MetaChronicleSummary } from '../src/save/chronicle';
import type { SpeciesDef } from '../src/sim/index';

type Rgb = readonly [number, number, number];

function readWorkspaceFile(rel: string): string {
  return fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');
}

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function parseHexColor(hex: string): Rgb {
  const clean = hex.trim().replace(/^#/, '');
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

function resolveCssHexVar(css: string, varName: string): Rgb {
  const m = new RegExp(`${escapeRegExp(varName)}\\s*:\\s*(#[0-9a-fA-F]{6})`).exec(css);
  if (!m) throw new Error(`Missing CSS var ${varName}`);
  return parseHexColor(m[1]!);
}

function resolveCssColorDecl(css: string, raw: string, backdrop: Rgb): Rgb {
  const t = raw.trim();
  const vm = /^var\(\s*(--nc-[a-z0-9-]+)\s*\)$/i.exec(t);
  if (vm) return resolveCssHexVar(css, vm[1]!);
  const rm = /^rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d*(?:\.\d+)?)\s*\)$/i.exec(t);
  if (rm) {
    const a = Number.parseFloat(rm[4]!);
    return [
      Math.round(Number(rm[1]) * a + backdrop[0] * (1 - a)),
      Math.round(Number(rm[2]) * a + backdrop[1] * (1 - a)),
      Math.round(Number(rm[3]) * a + backdrop[2] * (1 - a)),
    ];
  }
  return parseHexColor(t);
}

function lin(c255: number): number {
  const s = c255 / 255;
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function delin(l: number): number {
  const c = Math.max(0, Math.min(1, l));
  const s = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  return Math.round(Math.max(0, Math.min(1, s)) * 255);
}

function luminance([r, g, b]: Rgb): number {
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrastRatio(a: Rgb, b: Rgb): number {
  const l1 = luminance(a);
  const l2 = luminance(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function simProtanopia([r, g, b]: Rgb): Rgb {
  const rl = lin(r);
  const gl = lin(g);
  const bl = lin(b);
  return [
    delin(0.152286 * rl + 1.052583 * gl - 0.204868 * bl),
    delin(0.114503 * rl + 0.786281 * gl + 0.099216 * bl),
    delin(-0.003882 * rl - 0.048116 * gl + 1.051998 * bl),
  ];
}

function simDeuteranopia([r, g, b]: Rgb): Rgb {
  const rl = lin(r);
  const gl = lin(g);
  const bl = lin(b);
  return [
    delin(0.367322 * rl + 0.860646 * gl - 0.227968 * bl),
    delin(0.280085 * rl + 0.672501 * gl + 0.047413 * bl),
    delin(-0.01182 * rl + 0.04294 * gl + 0.968881 * bl),
  ];
}

function extractMediaBlock(css: string, headerRe: RegExp): string {
  const globalRe = new RegExp(headerRe.source, headerRe.flags.includes('g') ? headerRe.flags : `${headerRe.flags}g`);
  const blocks: string[] = [];
  for (const m of css.matchAll(globalRe)) {
    const idx = css.indexOf('{', m.index ?? 0);
    if (idx < 0) continue;
    let depth = 0;
    for (let i = idx; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') {
        depth -= 1;
        if (depth === 0) {
          blocks.push(css.slice(idx + 1, i));
          break;
        }
      }
    }
  }
  return blocks.join('\n');
}

class FakeEl {
  public readonly tagName: string;
  public className = '';
  public hidden = false;
  public disabled = false;
  public type = '';
  public id = '';
  public title = '';
  public value = '';
  public placeholder = '';
  public rows = 0;
  public tabIndex = 0;
  public readonly dataset: Record<string, string> = {};
  public readonly style: Record<string, string> = {};
  public readonly children: FakeEl[] = [];
  public parentElement: FakeEl | null = null;
  public readonly attrs = new Map<string, string>();
  public readonly listeners = new Map<string, ((ev: unknown) => void)[]>();
  public readonly classList = {
    add: (...cls: string[]) => {
      const set = new Set(this.className.split(/\s+/).filter(Boolean));
      for (const c of cls) set.add(c);
      this.className = [...set].join(' ');
    },
    remove: (...cls: string[]) => {
      const set = new Set(this.className.split(/\s+/).filter(Boolean));
      for (const c of cls) set.delete(c);
      this.className = [...set].join(' ');
    },
    contains: (c: string) => this.className.split(/\s+/).includes(c),
    toggle: (c: string, force?: boolean) => {
      const has = this.className.split(/\s+/).includes(c);
      const next = force !== undefined ? Boolean(force) : !has;
      if (next) this.classList.add(c);
      else this.classList.remove(c);
      return next;
    },
  };
  private _text = '';

  public constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }

  public get textContent(): string {
    return this.children.length > 0
      ? this.children.map((c) => c.textContent).join('')
      : this._text;
  }

  public set textContent(v: string) {
    this.children.length = 0;
    this._text = String(v ?? '');
  }

  public appendChild(child: FakeEl): FakeEl {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  public replaceChildren(...nodes: FakeEl[]): void {
    this.children.length = 0;
    this._text = '';
    for (const n of nodes) this.appendChild(n);
  }

  public remove(): void {
    if (!this.parentElement) return;
    const i = this.parentElement.children.indexOf(this);
    if (i >= 0) this.parentElement.children.splice(i, 1);
    this.parentElement = null;
  }

  public setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
    if (k === 'id') this.id = v;
  }

  public getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }

  public addEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }

  public removeEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type);
    if (!arr) return;
    const idx = arr.indexOf(fn);
    if (idx >= 0) arr.splice(idx, 1);
  }

  public contains(target: unknown): boolean {
    if (target === this) return true;
    return this.children.some((c) => c.contains(target));
  }

  public focus(): void {}
  public blur(): void {}

  public findByClass(cls: string): FakeEl | null {
    if (this.classList.contains(cls)) return this;
    for (const c of this.children) {
      const hit = c.findByClass(cls);
      if (hit) return hit;
    }
    return null;
  }
}

let restoreDom: (() => void) | null = null;

function installFakeDom(): FakeEl {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const host = new FakeEl('div');
  const winListeners = new Map<string, ((ev: unknown) => void)[]>();
  const fakeDoc = {
    activeElement: null as unknown,
    body: host,
    createElement: (tag: string) => new FakeEl(tag),
    querySelectorAll: () => [],
  };
  const fakeWin = {
    addEventListener: (t: string, fn: (ev: unknown) => void) => {
      const arr = winListeners.get(t) ?? [];
      arr.push(fn);
      winListeners.set(t, arr);
    },
    removeEventListener: (t: string, fn: (ev: unknown) => void) => {
      const arr = winListeners.get(t);
      if (!arr) return;
      const i = arr.indexOf(fn);
      if (i >= 0) arr.splice(i, 1);
    },
  };
  (globalThis as Record<string, unknown>).document = fakeDoc;
  (globalThis as Record<string, unknown>).window = fakeWin;
  restoreDom = () => {
    (globalThis as Record<string, unknown>).document = prevDoc;
    (globalThis as Record<string, unknown>).window = prevWin;
    restoreDom = null;
  };
  return host;
}

afterEach(() => {
  restoreDom?.();
});

describe('SpotCheck Strict Audit (`18ca21e0`) Reproduction & Regression Suite', () => {
  it('[Finding #2 P1] resting .nc-chronicle-import-replace-btn achieves >= 4.5:1 text contrast across Normal, Protanopia & Deuteranopia', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));
    const panelBg = resolveCssHexVar(css, '--nc-bg-panel');
    const elevatedBg = resolveCssHexVar(css, '--nc-bg-elevated');

    const matches = [...css.matchAll(/\.nc-chronicle-import-replace-btn\s*\{([^}]*)\}/g)];
    const combinedBody = matches.map((m) => m[1] ?? '').join('\n');
    const bgMatch = /background(?:-color)?:\s*([^;]+);/.exec(combinedBody);
    const colorMatch = /(?:^|[;\s])color:\s*([^;]+);/.exec(combinedBody);

    expect(colorMatch).not.toBeNull();
    // Explicit dark surface required so resting coral text exceeds >= 5.0:1 under Protanopia (Machado & Vienot)
    expect(bgMatch).not.toBeNull();
    const bg = bgMatch ? resolveCssColorDecl(css, bgMatch[1]!, panelBg) : elevatedBg;
    const fg = resolveCssColorDecl(css, colorMatch![1]!, bg);

    expect(contrastRatio(fg, bg)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(simProtanopia(fg), simProtanopia(bg))).toBeGreaterThanOrEqual(5.0);
    expect(contrastRatio(simDeuteranopia(fg), simDeuteranopia(bg))).toBeGreaterThanOrEqual(4.5);
  });

  it('[Finding #3 P1] .nc-chronicle-card uses container-relative calc(100% - ...) instead of 100vh and prevents 720p/640p nested double scrollbars', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));
    const cardBodies = [...css.matchAll(/\.nc-chronicle-card\s*\{([^}]*)\}/g)].map((m) => m[1] ?? '');
    const combinedCard = cardBodies.join('\n');

    expect(combinedCard).not.toMatch(/100vh/);
    expect(combinedCard).toMatch(/max-height:\s*calc\(\s*100%\s*-\s*20px\s*\)/);

    const media780 = extractMediaBlock(css, /@media\s*\(\s*max-height:\s*780px\s*\)/);
    const card780 = /\.nc-chronicle-card\s*\{([^}]*)\}/.exec(media780)?.[1] ?? '';
    expect(card780).toMatch(/max-height:\s*calc\(\s*100%\s*-\s*10px\s*\)/);
    const ledger780 = /\.nc-chronicle-ledger\s*\{([^}]*)\}/.exec(media780)?.[1] ?? '';
    expect(ledger780).toMatch(/max-height:\s*132px/);
    const input780 = /\.nc-chronicle-backup-input\s*\{([^}]*)\}/.exec(media780)?.[1] ?? '';
    expect(input780).toMatch(/(?:^|[;\s])height:\s*48px/);

    const media680 = extractMediaBlock(
      css,
      /@media\s*\(\s*max-width:\s*1120px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)/,
    );
    const card680 = /\.nc-chronicle-card\s*\{([^}]*)\}/.exec(media680)?.[1] ?? '';
    expect(card680).toMatch(/max-height:\s*calc\(\s*100%\s*-\s*6px\s*\)/);
    const ledger680 = /\.nc-chronicle-ledger\s*\{([^}]*)\}/.exec(media680)?.[1] ?? '';
    expect(ledger680).toMatch(/max-height:\s*108px/);
  });

  it('[Finding #4 P1] guards prototype keys in shrineOfferModal & baseCampView and non-array inputs in chronicleModal', () => {
    const host = installFakeDom();

    // 4A: shrineOfferModal RELIC_CATEGORY_LABELS prototype key ('constructor' / 'toString')
    const shrine = mountShrineOfferModal(host as unknown as HTMLElement, {
      onPick: () => {},
      onSkip: () => {},
    });
    shrine.update({
      shrineId: 'shrine_proto',
      options: [
        {
          id: 'relic_proto',
          name: '试作铜匣',
          category: 'constructor' as unknown as 'combat',
          upside: '全队攻击 +5%',
          downside: '敌意 +3',
          charges: null,
          active: true,
        },
      ],
    });
    const catEl = host.findByClass('nc-shrine-cat');
    expect(catEl?.textContent).toBe('战斗遗物');
    expect(catEl?.textContent).not.toContain('function');
    shrine.destroy();

    // 4B: baseCampView ROLE_SUFFIX_LABELS prototype key ('foo_toString')
    const baseSpecies = CONTENT_PACK.species[0]!;
    const mutatedSpecies: SpeciesDef = {
      ...baseSpecies,
      title: '无点号测试兽',
      silhouetteId: 'foo_toString',
      preferredRow: 'front',
    };
    const meta = createDefaultMetaProgress(CONTENT_PACK);
    const view = buildBaseCampView({
      content: {
        ...CONTENT_PACK,
        species: [mutatedSpecies, ...CONTENT_PACK.species.slice(1)],
      },
      meta,
      selectedStarterIds: [mutatedSpecies.id],
      unlockedStarterIds: [mutatedSpecies.id],
    });
    const starterEntry = view.starters.find((r) => r.speciesId === mutatedSpecies.id);
    expect(starterEntry?.roleLabel).toBe('前排');
    expect(typeof starterEntry?.roleLabel).toBe('string');

    // 4C: chronicleModal non-array difficulties / recentRuns / partySpeciesIds
    const chron = mountChronicleModal(host as unknown as HTMLElement, {});
    expect(() =>
      chron.open({
        totalRuns: 1,
        totalVictories: 0,
        winRateBp: 0,
        bestFloor: 2,
        bestWinStreak: 0,
        currentBestStreak: 0,
        fastestVictoryTurns: null,
        clearedDifficultyCount: 0,
        totalDifficultyCount: 3,
        difficulties: null as unknown as MetaChronicleSummary['difficulties'],
        recentRuns: [
          {
            runNumber: 1,
            seed: 42,
            difficulty: 'standard',
            outcome: 'defeat',
            maxFloor: 2,
            turns: 14,
            defeatedCount: 2,
            bondedCount: 0,
            partySpeciesIds: null as unknown as readonly string[],
            relicIds: [],
          },
        ],
      }),
    ).not.toThrow();
    expect(() =>
      chron.update({
        totalRuns: 0,
        totalVictories: 0,
        winRateBp: 0,
        bestFloor: 0,
        bestWinStreak: 0,
        currentBestStreak: 0,
        fastestVictoryTurns: null,
        clearedDifficultyCount: 0,
        totalDifficultyCount: 3,
        difficulties: undefined as unknown as MetaChronicleSummary['difficulties'],
        recentRuns: null as unknown as MetaChronicleSummary['recentRuns'],
      }),
    ).not.toThrow();
    chron.destroy();
  });

  it('[Finding #5 P2] aligns .nc-altar-upside and .nc-altar-downside with equal flex proportions so left/right Altar rails do not stagger', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));
    const upsideBody = /\.nc-altar-upside\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    const pairedBody =
      /\.nc-altar-option\s*>\s*\.nc-altar-upside,\s*\.nc-altar-option\s*>\s*\.nc-altar-downside\s*\{([^}]*)\}/.exec(
        css,
      )?.[1] ?? '';
    expect(upsideBody).toMatch(/flex:\s*1\s+1\s+0/);
    expect(pairedBody).toMatch(/flex:\s*1\s+1\s+0/);
  });

  it('[Finding #6 P2] updates chronicleModal backupStatus cleanly when isPreview toggles via update() and prevents hover highlight on disabled .nc-btn*', () => {
    const host = installFakeDom();
    const chron = mountChronicleModal(host as unknown as HTMLElement, {});
    const summary: MetaChronicleSummary = {
      totalRuns: 0,
      totalVictories: 0,
      winRateBp: 0,
      bestFloor: 0,
      bestWinStreak: 0,
      currentBestStreak: 0,
      fastestVictoryTurns: null,
      clearedDifficultyCount: 0,
      totalDifficultyCount: 3,
      difficulties: [],
      recentRuns: [],
    };
    chron.open(summary, { isPreview: false });
    const statusEl = host.findByClass('nc-chronicle-backup-status')!;
    const noticeEl = host.findByClass('nc-chronicle-preview-notice')!;
    expect(noticeEl.hidden).toBe(true);
    expect(statusEl.hidden).toBe(false);
    expect(statusEl.textContent).toContain('NC1');

    // Switch to preview via update(): previewNotice shows, idle backupStatus hides without stale live text
    chron.update(summary, { isPreview: true });
    expect(noticeEl.hidden).toBe(false);
    expect(statusEl.hidden).toBe(true);

    // Switch back to live via update(): previewNotice hides, backupStatus restores live idle hint
    chron.update(summary, { isPreview: false });
    expect(noticeEl.hidden).toBe(true);
    expect(statusEl.hidden).toBe(false);
    expect(statusEl.textContent).toContain('NC1');
    chron.destroy();

    // CSS disabled hover bleed prevention on .nc-btn, .nc-btn--amber, .nc-btn--active
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));
    expect(css).not.toMatch(/\.nc-btn:hover\s*\{/);
    expect(css).not.toMatch(/\.nc-btn--amber:hover\s*\{/);
    expect(css).not.toMatch(/\.nc-btn--active:hover\s*\{/);
    expect(css).toContain('.nc-btn:hover:not(:disabled)');
    expect(css).toContain('.nc-btn--amber:hover:not(:disabled)');
    expect(css).toContain('.nc-btn--active:hover:not(:disabled)');
  });
});
