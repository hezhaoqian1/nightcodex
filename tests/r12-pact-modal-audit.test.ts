import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  mountPactReplaceModal,
  type PactReplaceRequest,
} from '../src/ui/pactReplaceModal';
import type { UnitView } from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless DOM Stub for Pact Replace Modal Tests
// =============================================================================

class StubNode {
  public parentNode: StubNode | null = null;
  public isConnected = true;
}

class StubElement extends StubNode {
  public readonly tagName: string;
  public id = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public title = '';
  public type = '';
  public tabIndex = 0;
  public width = 0;
  public height = 0;
  private _textContent = '';
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly style: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: StubElement[] = [];
  public readonly listeners: Array<{ type: string; listener: (event: unknown) => void }> = [];
  public readonly classList = {
    add: (...tokens: string[]): void => {
      for (const t of tokens) this.classList.toggle(t, true);
    },
    remove: (...tokens: string[]): void => {
      for (const t of tokens) this.classList.toggle(t, false);
    },
    toggle: (token: string, force?: boolean): boolean => {
      const tokens = this.className.split(/\s+/).filter(Boolean);
      const has = tokens.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) tokens.push(token);
      if (!want && has) tokens.splice(tokens.indexOf(token), 1);
      this.className = tokens.join(' ');
      return want;
    },
    contains: (token: string): boolean => this.className.split(/\s+/).filter(Boolean).includes(token),
  };

  constructor(tagName: string) {
    super();
    this.tagName = tagName.toUpperCase();
  }

  public get textContent(): string {
    if (this.children.length === 0) {
      return this._textContent;
    }
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(val: string) {
    this._textContent = val;
    for (const c of this.children) {
      c.parentNode = null;
    }
    this.children.length = 0;
  }

  public appendChild(child: StubElement): StubElement {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public remove(): void {
    if (this.parentNode instanceof StubElement) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
    this.isConnected = false;
  }

  public replaceChildren(...nodes: StubElement[]): void {
    for (const c of this.children) {
      c.parentNode = null;
    }
    this.children.length = 0;
    for (const n of nodes) {
      this.appendChild(n);
    }
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public contains(target: unknown): boolean {
    if (target === this) return true;
    for (const child of this.children) {
      if (child.contains(target)) return true;
    }
    return false;
  }

  public addEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.push({ type, listener });
  }

  public removeEventListener(type: string, listener: (event: unknown) => void): void {
    const idx = this.listeners.findIndex((e) => e.type === type && e.listener === listener);
    if (idx >= 0) this.listeners.splice(idx, 1);
  }

  public focus(): void {
    const doc = (globalThis as { document?: { activeElement?: unknown } }).document;
    if (doc) doc.activeElement = this;
  }

  public blur(): void {
    const doc = (globalThis as { document?: { activeElement?: unknown } }).document;
    if (doc && doc.activeElement === this) doc.activeElement = null;
  }

  public getContext(): null {
    return null;
  }

  public findAll(predicate: (el: StubElement) => boolean): StubElement[] {
    const out: StubElement[] = [];
    const visit = (node: StubElement): void => {
      if (predicate(node)) out.push(node);
      for (const child of node.children) visit(child);
    };
    visit(this);
    return out;
  }

  public findByClass(token: string): StubElement | null {
    return this.findAll((el) => el.classList.contains(token))[0] ?? null;
  }
}

class StubButtonElement extends StubElement {
  constructor() {
    super('button');
  }
}

const DOM_GLOBALS = [
  'document',
  'window',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
] as const;

interface DomHarness {
  readonly host: StubElement;
  restore(): void;
}

function installDomHarness(): DomHarness {
  const prevDescriptors = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_GLOBALS) {
    prevDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const host = new StubElement('div');
  const doc = {
    body: host,
    activeElement: null as unknown,
    createElement(tag: string): StubElement {
      return tag.toLowerCase() === 'button' ? new StubButtonElement() : new StubElement(tag);
    },
    addEventListener(): void {},
    removeEventListener(): void {},
  };

  const win = {
    devicePixelRatio: 1,
    addEventListener(): void {},
    removeEventListener(): void {},
  };

  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Node', { value: StubNode, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: StubElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: StubElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', {
    value: StubButtonElement,
    configurable: true,
    writable: true,
  });

  return {
    host,
    restore() {
      for (const key of DOM_GLOBALS) {
        const desc = prevDescriptors.get(key);
        if (desc === undefined) {
          delete (globalThis as Record<string, unknown>)[key];
        } else {
          Object.defineProperty(globalThis, key, desc);
        }
      }
    },
  };
}

// =============================================================================
// CSS & WCAG 2.1 Contrast Helpers
// =============================================================================

function readStylesCss(): string {
  return fs.readFileSync(path.resolve(__dirname, '../src/ui/styles.css'), 'utf8');
}

function extractRuleBlock(css: string, selector: string): string {
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
  const m = new RegExp(`(?:^|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(stripped);
  return m?.[1] ?? '';
}

function extractMediaBlock(css: string, mediaHeaderRegex: RegExp): string {
  const match = mediaHeaderRegex.exec(css);
  if (!match || match.index === undefined) return '';
  const openBraceIdx = css.indexOf('{', match.index);
  if (openBraceIdx < 0) return '';
  let depth = 0;
  for (let i = openBraceIdx; i < css.length; i += 1) {
    const ch = css[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(openBraceIdx + 1, i);
    }
  }
  return '';
}

function resolveCssHexVar(css: string, varName: string): [number, number, number] {
  const escaped = varName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`${escaped}:\\s*#([0-9a-fA-F]{6})`).exec(css);
  if (!m?.[1]) {
    throw new Error(`Missing hex CSS variable ${varName}`);
  }
  const hex = m[1];
  return [
    Number.parseInt(hex.slice(0, 2), 16),
    Number.parseInt(hex.slice(2, 4), 16),
    Number.parseInt(hex.slice(4, 6), 16),
  ];
}

function compositeRgba(
  fg: readonly [number, number, number],
  alpha: number,
  bg: readonly [number, number, number],
): [number, number, number] {
  return [
    Math.round(fg[0] * alpha + bg[0] * (1 - alpha)),
    Math.round(fg[1] * alpha + bg[1] * (1 - alpha)),
    Math.round(fg[2] * alpha + bg[2] * (1 - alpha)),
  ];
}

function relativeLuminance([r, g, b]: readonly [number, number, number]): number {
  const linearize = (ch: number): number => {
    const s = ch / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b);
}

function contrastRatio(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function makeUnit(
  overrides: Partial<UnitView> & { readonly speciesId: string; readonly name: string },
): UnitView {
  return {
    instanceId: overrides.instanceId ?? `uid_${overrides.speciesId}`,
    speciesId: overrides.speciesId,
    name: overrides.name,
    clan: overrides.clan ?? 'echo',
    element: overrides.element ?? 'water',
    side: overrides.side ?? 'ally',
    row: overrides.row ?? 'front',
    isActive: overrides.isActive ?? false,
    isBoss: overrides.isBoss ?? false,
    hp: overrides.hp ?? 40,
    maxHp: overrides.maxHp ?? 60,
    shield: overrides.shield ?? 0,
    weakness: overrides.weakness ?? 0,
    hostility: overrides.hostility ?? 0,
    charge: overrides.charge ?? 0,
    maxCharge: overrides.maxCharge ?? 4,
    affixes: overrides.affixes ?? [],
  };
}

let activeHarness: DomHarness | null = null;
afterEach(() => {
  activeHarness?.restore();
  activeHarness = null;
});

// =============================================================================
// R12 Pact Modal A11y, Colorblind Safety & Screenshot Polish Audit
// =============================================================================

describe('R12 Pact Replace Modal A11y & Screenshot Polish Audit', () => {
  it('R12 P1-1: removes opacity dimming on locked slot, upgrades locked/sprite/bar borders to --nc-border-strong (WCAG AA), and deepens modal scrim', () => {
    const css = readStylesCss();

    // 1. Locked slot must NOT use opacity dimming; must use dashed --nc-border-strong & rgba(14, 20, 34, 0.88)
    const disabledSlot = extractRuleBlock(
      css,
      '.nc-pact-replace-slot--disabled, .nc-pact-replace-slot:disabled',
    );
    expect(disabledSlot.length).toBeGreaterThan(0);
    expect(disabledSlot).not.toMatch(/\bopacity\s*:/);
    expect(disabledSlot).toMatch(/border-style:\s*dashed/);
    expect(disabledSlot).toMatch(/border-color:\s*var\(--nc-border-strong\)/);
    expect(disabledSlot).toMatch(/background:\s*rgba\(\s*14\s*,\s*20\s*,\s*34\s*,\s*0\.88\s*\)/);

    // 2. Sprite frame, HP track, and locked badge must upgrade from --nc-border-subtle to --nc-border-strong
    const spriteBlock = extractRuleBlock(css, '.nc-pact-replace-sprite');
    const barTrackBlock = extractRuleBlock(css, '.nc-pact-replace-bar-track');
    const lockedBadgeBlock = extractRuleBlock(css, '.nc-pact-replace-badge--locked');

    expect(spriteBlock).toContain('var(--nc-border-strong)');
    expect(spriteBlock).not.toContain('var(--nc-border-subtle)');

    expect(barTrackBlock).toContain('var(--nc-border-strong)');
    expect(barTrackBlock).not.toContain('var(--nc-border-subtle)');

    expect(lockedBadgeBlock).toContain('var(--nc-border-strong)');
    expect(lockedBadgeBlock).not.toContain('var(--nc-border-subtle)');
    expect(lockedBadgeBlock).toMatch(/border-style:\s*dashed|border:\s*1px\s+dashed/);

    // 3. Deepened backdrop scrim + blur matching settlement/codex overlays
    const backdropBlock = extractRuleBlock(css, '.nc-pact-replace-backdrop');
    expect(backdropBlock).toMatch(/background:\s*rgba\(\s*5\s*,\s*8\s*,\s*16\s*,\s*0\.88\s*\)/);
    expect(backdropBlock).toMatch(/backdrop-filter:\s*blur\(\s*4px\s*\)/);

    // 4. Verify WCAG 2.1 AA contrast math on locked card surface (no opacity attenuation)
    const cardBg = resolveCssHexVar(css, '--nc-bg-indigo');
    const lockedSlotBg = compositeRgba([14, 20, 34], 0.88, cardBg);
    const borderStrong = resolveCssHexVar(css, '--nc-border-strong');
    const textPrimary = resolveCssHexVar(css, '--nc-text-primary');
    const textSecondary = resolveCssHexVar(css, '--nc-text-secondary');
    const textMuted = resolveCssHexVar(css, '--nc-text-muted');

    expect(contrastRatio(borderStrong, lockedSlotBg)).toBeGreaterThanOrEqual(3.0);
    expect(contrastRatio(textPrimary, lockedSlotBg)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(textSecondary, lockedSlotBg)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(textMuted, lockedSlotBg)).toBeGreaterThanOrEqual(4.5);
  });

  it('R12 P1-2: adds .nc-pact-replace-slot:focus-visible to shared amber focus ring, removes outline: none, and sets --nc-ink-deep backing on fainted badge (>= 7.4:1)', () => {
    const css = readStylesCss();

    // Shared high-contrast keyboard focus rule includes .nc-pact-replace-slot:focus-visible
    const sharedFocusMatch =
      /([^{}]*\.nc-btn:focus-visible[^{}]*)\{([^}]*outline:\s*2px\s+solid\s+var\(--nc-amber-bright\)[^}]*outline-offset:\s*2px[^}]*)\}/.exec(
        css,
      );
    expect(sharedFocusMatch).not.toBeNull();
    expect(sharedFocusMatch?.[1] ?? '').toContain('.nc-pact-replace-slot:focus-visible');

    // Interactive hover/focus-visible rule must NOT suppress outline with outline: none
    const slotHoverFocus = extractRuleBlock(
      css,
      '.nc-pact-replace-slot:hover:not(:disabled), .nc-pact-replace-slot:focus-visible:not(:disabled)',
    );
    expect(slotHoverFocus.length).toBeGreaterThan(0);
    expect(slotHoverFocus).toMatch(/border-color:\s*var\(--nc-amber-bright\)/);
    expect(slotHoverFocus).not.toMatch(/outline\s*:\s*none/);

    // Fainted badge uses solid var(--nc-ink-deep) backing for 7.43:1 contrast with --nc-danger-coral
    const faintedBadge = extractRuleBlock(css, '.nc-pact-replace-badge--fainted');
    expect(faintedBadge).toMatch(/background:\s*var\(--nc-ink-deep\)/);
    expect(faintedBadge).toMatch(/color:\s*var\(--nc-danger-coral\)/);

    const inkDeep = resolveCssHexVar(css, '--nc-ink-deep');
    const dangerCoral = resolveCssHexVar(css, '--nc-danger-coral');
    expect(contrastRatio(dangerCoral, inkDeep)).toBeGreaterThanOrEqual(7.0);
  });

  it('R12 P2-3: renders ▲/◆/▼ polarity glyphs and rich affix tooltips in pactReplaceModal.ts and enforces dotted tradeoff / dashed coral cursed styles', () => {
    activeHarness = installDomHarness();
    const modal = mountPactReplaceModal(activeHarness.host as unknown as HTMLElement, {
      onSelectSlot: vi.fn(),
    });

    const request: PactReplaceRequest = {
      targetIndex: 0,
      targetName: '碑印兽',
      targetSpeciesId: 'seal_stele',
      targetClan: 'seal',
      targetElement: 'earth',
      chancePct: 82,
      recommendedSlotIndex: 2,
      slots: [
        {
          slotIndex: 0,
          unit: makeUnit({
            speciesId: 'echo_eave',
            name: '檐铃枭',
            isActive: true,
            hp: 48,
            maxHp: 56,
            affixes: [
              { id: 'afx_agile', name: '疾行', summary: '速度提升', polarity: 'positive' },
              { id: 'afx_bare', name: '孤锋', summary: '', polarity: 'positive' },
            ],
          }),
          isLivingActive: true,
          isRecommended: false,
        },
        {
          slotIndex: 1,
          unit: makeUnit({
            speciesId: 'corrode_moss',
            name: '苔蚀兽',
            clan: 'corrode',
            element: 'wood',
            row: 'back',
            hp: 42,
            maxHp: 60,
            affixes: [
              { id: 'afx_thorns', name: '棘皮', summary: '受击反伤', polarity: 'tradeoff' },
              { id: 'afx_crack', name: '裂锋', summary: '受击伤害 +12%', polarity: 'cursed' },
            ],
          }),
          isLivingActive: false,
          isRecommended: false,
        },
        {
          slotIndex: 2,
          unit: makeUnit({
            speciesId: 'ember_candle',
            name: '残烛灵',
            clan: 'ember',
            element: 'fire',
            row: 'back',
            hp: 0,
            maxHp: 60,
            affixes: [],
          }),
          isLivingActive: false,
          isRecommended: true,
        },
      ],
    };

    modal.open(request);

    const posChips = activeHarness.host.findAll((el) =>
      el.classList.contains('nc-pact-replace-affix--positive'),
    );
    const tradeChip = activeHarness.host.findByClass('nc-pact-replace-affix--tradeoff');
    const cursedChip = activeHarness.host.findByClass('nc-pact-replace-affix--cursed');

    expect(posChips).toHaveLength(2);
    expect(posChips[0]!.textContent).toBe('▲疾行');
    expect(posChips[0]!.title).toBe('疾行：速度提升');
    // Empty summary falls back cleanly to affix name without trailing colon
    expect(posChips[1]!.textContent).toBe('▲孤锋');
    expect(posChips[1]!.title).toBe('孤锋');

    expect(tradeChip).not.toBeNull();
    expect(tradeChip!.textContent).toBe('◆棘皮');
    expect(tradeChip!.title).toBe('棘皮：受击反伤');

    expect(cursedChip).not.toBeNull();
    expect(cursedChip!.textContent).toBe('▼裂锋');
    expect(cursedChip!.title).toBe('裂锋：受击伤害 +12%');

    // Fainted slot preserves 已力竭 readout
    const slotButtons = activeHarness.host.findAll((el) =>
      el.classList.contains('nc-pact-replace-slot'),
    );
    expect(slotButtons[2]!.textContent).toContain('已力竭 0/60');

    modal.destroy();

    // CSS non-color border styles & cursed coral parity with .nc-affix-chip--cursed
    const css = readStylesCss();
    const tradeBlock = extractRuleBlock(css, '.nc-pact-replace-affix--tradeoff');
    const cursedBlock = extractRuleBlock(css, '.nc-pact-replace-affix--cursed');

    expect(tradeBlock).toMatch(/border-style:\s*dotted/);
    expect(cursedBlock).toMatch(/border-style:\s*dashed/);
    expect(cursedBlock).toMatch(/border-color:\s*var\(--nc-danger-coral\)/);
    expect(cursedBlock).toMatch(/color:\s*var\(--nc-danger-coral\)/);
    expect(cursedBlock).not.toContain('--nc-weakness-violet');
  });

  it('R12 P2-4: upgrades recommended slot inset ring from --nc-amber-muted to Protanopia-safe --nc-amber-primary', () => {
    const css = readStylesCss();
    const recBlock = extractRuleBlock(css, '.nc-pact-replace-slot--recommended');
    expect(recBlock.length).toBeGreaterThan(0);
    expect(recBlock).toMatch(/box-shadow:\s*inset\s+0\s+0\s+0\s+1px\s+var\(--nc-amber-primary\)/);
    expect(recBlock).not.toContain('--nc-amber-muted');
  });

  it('R12 Screenshot Polish: keeps rare multi-floor Codex card tags single-line aligned at 720p (>= 12px) and replaces dead overflow-y: auto on .nc-skill-popover with overflow: hidden', () => {
    const css = readStylesCss();

    // 1. Codex card footer & meta single-line alignment without shrinking fonts < 12px
    const cardMetaBlock = extractRuleBlock(css, '.nc-codex-card-meta');
    const cardFootBlock = extractRuleBlock(css, '.nc-codex-card-foot');
    const cardRoleBlock = extractRuleBlock(css, '.nc-codex-card-role');
    const cardFloorBlock = extractRuleBlock(css, '.nc-codex-card-floor');

    expect(cardMetaBlock).toMatch(/white-space:\s*nowrap/);
    expect(cardFootBlock).toMatch(/flex-wrap:\s*nowrap/);
    expect(cardFootBlock).toMatch(/gap:\s*2px/);
    expect(cardRoleBlock).toMatch(/white-space:\s*nowrap/);
    expect(cardRoleBlock).toMatch(/padding:\s*1px\s+2px/);
    expect(cardRoleBlock).toMatch(/font-size:\s*var\(--nc-fs-xs\)/);
    expect(cardFloorBlock).toMatch(/white-space:\s*nowrap/);
    expect(cardFloorBlock).toMatch(/flex-shrink:\s*0/);
    expect(cardFloorBlock).toMatch(/padding:\s*1px\s+2px/);
    expect(cardFloorBlock).toMatch(/font-size:\s*var\(--nc-fs-xs\)/);
    expect(cardFloorBlock).toMatch(/font-variant-numeric:\s*tabular-nums/);
    expect(cardFloorBlock).toContain('var(--nc-border-strong)');

    // 2. Base .nc-skill-popover uses overflow: hidden (never dead overflow-y: auto on pointer-events: none)
    //    while preserving max-height: 126px (base) and max-height: 106px (720p)
    const skillPopoverBlock = extractRuleBlock(css, '.nc-skill-popover');
    expect(skillPopoverBlock).toMatch(/pointer-events:\s*none/);
    expect(skillPopoverBlock).toMatch(/max-height:\s*126px/);
    expect(skillPopoverBlock).toMatch(/padding:\s*6px\s+10px/);
    expect(skillPopoverBlock).toMatch(/overflow:\s*hidden/);
    expect(skillPopoverBlock).not.toMatch(/overflow-y:\s*auto/);

    const block780 = extractMediaBlock(css, /@media\s*\(\s*max-height:\s*780px\s*\)/);
    expect(block780).toMatch(/\.nc-skill-popover\s*\{[^}]*max-height:\s*106px/);
    expect(block780).toMatch(/\.nc-skill-popover\s*\{[^}]*overflow:\s*hidden/);

    // 3. Minimum font floor >= 12px remains intact across stylesheet
    const strippedCss = css.replace(/\/\*[\s\S]*?\*\//g, '');
    for (const match of strippedCss.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/gi)) {
      expect(Number.parseFloat(match[1] ?? '0')).toBeGreaterThanOrEqual(12);
    }
  });
});
