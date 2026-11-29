/**
 * Codex (兽谱) Modal Overlay for Nightcodex (夜谱).
 *
 * Strictly presentation-only:
 * - Consumes immutable `CodexView` snapshots; zero game logic, zero state mutation.
 * - Maintains purely visual UI filter & selection state (clan, element, status, selectedSpeciesId).
 * - Renders live procedural Canvas2D creatures (64px cards + 128px detail portrait) and
 *   1-bit-legible clan/element emblems.
 */

import { SPRITE_SIZES } from '../render/coords';
import { drawCreature } from '../render/creatures';
import { drawClanEmblem, drawElementEmblem } from '../render/emblems';
import {
  CLAN_LABELS,
  ELEMENT_LABELS,
  type ClanId,
  type ElementId,
} from '../render/palette';
import type { AffixView, CodexEntryView, CodexView } from './viewModel';

export interface CodexModalController {
  open(codex: CodexView): void;
  update(codex: CodexView): void;
  close(): void;
  isOpen(): boolean;
  destroy(): void;
}

type ClanFilter = 'all' | ClanId;
type ElementFilter = 'all' | ElementId;
type StatusFilter = 'all' | 'bound' | 'unbound';

const CLAN_FILTER_OPTIONS: readonly { readonly value: ClanFilter; readonly label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'corrode', label: '蚀渊' },
  { value: 'seal', label: '刻印' },
  { value: 'echo', label: '幽鸣' },
  { value: 'ember', label: '残薪' },
];

const ELEMENT_FILTER_OPTIONS: readonly { readonly value: ElementFilter; readonly label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'metal', label: '金' },
  { value: 'wood', label: '木' },
  { value: 'water', label: '水' },
  { value: 'fire', label: '火' },
  { value: 'earth', label: '土' },
];

const STATUS_FILTER_OPTIONS: readonly { readonly value: StatusFilter; readonly label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'bound', label: '已结契' },
  { value: 'unbound', label: '未结契' },
];

const POLARITY_LABELS: Readonly<Record<AffixView['polarity'], string>> = {
  positive: '▲ 增益',
  tradeoff: '◆ 权衡',
  cursed: '▼ 异变',
};

function createEl<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (className) {
    el.className = className;
  }
  if (text !== undefined) {
    el.textContent = text;
  }
  return el;
}

function getHiDpiRatio(): number {
  const raw = typeof window !== 'undefined' ? window.devicePixelRatio : 1;
  if (!Number.isFinite(raw) || raw <= 0) {
    return 1;
  }
  return Math.min(raw, 2);
}

function prepareCanvas(
  canvas: HTMLCanvasElement,
  cssSize: number,
): CanvasRenderingContext2D | null {
  const dpr = getHiDpiRatio();
  const target = Math.max(1, Math.round(cssSize * dpr));

  if (canvas.width !== target) {
    canvas.width = target;
  }
  if (canvas.height !== target) {
    canvas.height = target;
  }
  canvas.style.width = `${cssSize}px`;
  canvas.style.height = `${cssSize}px`;

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return null;
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssSize, cssSize);
  return ctx;
}

function clampPct(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.max(0, Math.min(100, value));
}

function safeInt(value: number, min = 0, fallback = min): number {
  if (!Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(min, Math.round(value));
}

let nextCodexInstanceId = 1;

function getFocusableElements(root: HTMLElement): HTMLElement[] {
  const nodes = root.querySelectorAll<HTMLElement>(
    'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
  );
  const result: HTMLElement[] = [];
  for (const el of nodes) {
    if (!el.hidden && el.getClientRects().length > 0) {
      result.push(el);
    }
  }
  return result;
}

function rarityLabel(rarity: CodexEntryView['rarity']): string | null {
  if (rarity === 'boss') {
    return '首领';
  }
  if (rarity === 'rare') {
    return '稀有';
  }
  return null;
}

function drawEntryCreature(
  canvas: HTMLCanvasElement,
  entry: CodexEntryView,
  size: number,
): void {
  const ctx = prepareCanvas(canvas, size);
  if (!ctx) {
    return;
  }
  drawCreature(
    ctx,
    {
      speciesId: entry.speciesId,
      clan: entry.clan,
      element: entry.element,
      affixes: entry.discovered ? entry.signatureAffixes.map((a) => a.id) : [],
      isBoss: entry.rarity === 'boss',
      undiscovered: !entry.discovered,
      facing: 'right',
    },
    size / 2,
    size / 2,
    size,
    0,
  );
}

/**
 * Mounts the Codex (兽谱) modal overlay into `container` (initially closed).
 */
export function mountCodexModal(
  container: HTMLElement,
  onClose?: () => void,
): CodexModalController {
  let destroyed = false;
  let openState = false;
  let currentCodex: CodexView | null = null;
  let lastCodexSignature = '';
  let clanFilter: ClanFilter = 'all';
  let elementFilter: ElementFilter = 'all';
  let statusFilter: StatusFilter = 'all';
  let selectedSpeciesId: string | null = null;
  let previouslyFocused: HTMLElement | null = null;

  // =========================================================================
  // Modal Skeleton
  // =========================================================================
  const backdrop = createEl('div', 'nc-codex-backdrop');
  backdrop.hidden = true;

  const titleId = `nc-codex-title-${nextCodexInstanceId++}`;

  const modal = createEl('div', 'nc-codex-modal');
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  modal.setAttribute('aria-labelledby', titleId);
  modal.tabIndex = -1;

  // Header
  const header = createEl('header', 'nc-codex-header');

  const titleGroup = createEl('div', 'nc-codex-title-group');
  const titleEl = createEl('h2', 'nc-codex-title', '夜谱 · 兽谱');
  titleEl.id = titleId;

  const countsWrap = createEl('div', 'nc-codex-counts nc-num');
  const boundCountSpan = createEl('span', undefined, '已结契 ');
  const boundCountStrong = createEl('strong', undefined, '0/0');
  boundCountSpan.appendChild(boundCountStrong);

  const missingSpan = createEl('span', undefined, '尚缺 ');
  const missingStrong = createEl('strong', 'nc-codex-missing-num', '0');
  missingSpan.appendChild(missingStrong);

  const discoveredSpan = createEl('span', undefined, '曾遭遇 ');
  const discoveredStrong = createEl('strong', undefined, '0');
  discoveredSpan.appendChild(discoveredStrong);

  countsWrap.appendChild(boundCountSpan);
  countsWrap.appendChild(missingSpan);
  countsWrap.appendChild(discoveredSpan);

  titleGroup.appendChild(titleEl);
  titleGroup.appendChild(countsWrap);

  const progressWrap = createEl('div', 'nc-codex-progress-wrap');
  const progressInfo = createEl('div', 'nc-codex-progress-info');
  const bonusEl = createEl('div', 'nc-codex-bonus', '');
  const progressTrack = createEl('div', 'nc-codex-progress-track');
  progressTrack.setAttribute('role', 'progressbar');
  progressTrack.setAttribute('aria-valuemin', '0');
  progressTrack.setAttribute('aria-valuemax', '100');
  progressTrack.setAttribute('aria-valuenow', '0');
  const progressFill = createEl('div', 'nc-codex-progress-fill');
  progressTrack.appendChild(progressFill);

  progressInfo.appendChild(bonusEl);
  progressInfo.appendChild(progressTrack);

  const progressPctEl = createEl('span', 'nc-num', '0%');
  progressPctEl.style.fontWeight = '700';
  progressPctEl.style.color = 'var(--nc-amber-bright)';
  progressWrap.appendChild(progressInfo);
  progressWrap.appendChild(progressPctEl);

  const closeBtn = createEl('button', 'nc-btn', '× 关闭');
  closeBtn.type = 'button';
  closeBtn.setAttribute('aria-label', '关闭兽谱');

  header.appendChild(titleGroup);
  header.appendChild(progressWrap);
  header.appendChild(closeBtn);
  modal.appendChild(header);

  // Actionable Guide Bar: immediately answers "what's next and which floor?"
  const guideBar = createEl('div', 'nc-codex-guide-bar');
  const guideText = createEl('span', 'nc-codex-guide-text', '');
  const guideActions = createEl('div', 'nc-codex-guide-actions');
  const guideLocateBtn = createEl('button', 'nc-btn nc-codex-guide-btn nc-btn--amber', '定位下一只 →');
  guideLocateBtn.type = 'button';
  const guideMissingBtn = createEl('button', 'nc-btn nc-codex-guide-btn', '只看尚缺');
  guideMissingBtn.type = 'button';
  guideMissingBtn.setAttribute('aria-pressed', 'false');
  guideActions.appendChild(guideLocateBtn);
  guideActions.appendChild(guideMissingBtn);
  guideBar.appendChild(guideText);
  guideBar.appendChild(guideActions);
  modal.appendChild(guideBar);

  // Filter Bar
  const filterBar = createEl('nav', 'nc-codex-filters');
  filterBar.setAttribute('aria-label', '兽谱筛选');

  const clanChipButtons: HTMLButtonElement[] = [];
  const elementChipButtons: HTMLButtonElement[] = [];
  const statusChipButtons: HTMLButtonElement[] = [];

  function buildFilterGroup<T extends string>(
    groupLabel: string,
    options: readonly { readonly value: T; readonly label: string }[],
    kind: 'clan' | 'element' | 'status',
    targetList: HTMLButtonElement[],
  ): HTMLDivElement {
    const group = createEl('div', 'nc-filter-group');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', `${groupLabel}筛选`);
    const labelEl = createEl('span', 'nc-filter-label', `${groupLabel}：`);
    group.appendChild(labelEl);

    for (const opt of options) {
      const btn = createEl('button', 'nc-filter-chip', opt.label);
      btn.type = 'button';
      btn.dataset.filterKind = kind;
      btn.dataset.filterValue = opt.value;
      btn.setAttribute('aria-pressed', String(opt.value === 'all'));
      if (opt.value === 'all') {
        btn.classList.add('nc-filter-chip--active');
      }
      targetList.push(btn);
      group.appendChild(btn);
    }
    return group;
  }

  filterBar.appendChild(buildFilterGroup('族系', CLAN_FILTER_OPTIONS, 'clan', clanChipButtons));
  filterBar.appendChild(buildFilterGroup('五行', ELEMENT_FILTER_OPTIONS, 'element', elementChipButtons));
  filterBar.appendChild(buildFilterGroup('收录', STATUS_FILTER_OPTIONS, 'status', statusChipButtons));
  modal.appendChild(filterBar);

  // Body Split: Left Scrollable Grid + Right Detail Inspector
  const body = createEl('div', 'nc-codex-body');

  const gridPane = createEl('div', 'nc-codex-grid-pane');
  const gridContainer = createEl('div', 'nc-codex-grid');
  gridContainer.setAttribute('role', 'region');
  gridContainer.setAttribute('aria-label', '兽谱名录');
  gridPane.appendChild(gridContainer);

  const detailPane = createEl('aside', 'nc-codex-detail-pane');
  detailPane.setAttribute('aria-label', '兽影详情');

  body.appendChild(gridPane);
  body.appendChild(detailPane);
  modal.appendChild(body);
  backdrop.appendChild(modal);

  // =========================================================================
  // Pure View Filtering & Rendering
  // =========================================================================
  function getFilteredEntries(entries: readonly CodexEntryView[]): readonly CodexEntryView[] {
    return entries.filter((entry) => {
      if (clanFilter !== 'all' && entry.clan !== clanFilter) {
        return false;
      }
      if (elementFilter !== 'all' && entry.element !== elementFilter) {
        return false;
      }
      if (statusFilter === 'bound' && entry.boundCount <= 0) {
        return false;
      }
      if (statusFilter === 'unbound' && entry.boundCount > 0) {
        return false;
      }
      return true;
    });
  }

  function syncFilterChipStates(): void {
    for (const btn of clanChipButtons) {
      const active = btn.dataset.filterValue === clanFilter;
      btn.classList.toggle('nc-filter-chip--active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
    for (const btn of elementChipButtons) {
      const active = btn.dataset.filterValue === elementFilter;
      btn.classList.toggle('nc-filter-chip--active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
    for (const btn of statusChipButtons) {
      const active = btn.dataset.filterValue === statusFilter;
      btn.classList.toggle('nc-filter-chip--active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
  }

  function renderDetailPanel(entry: CodexEntryView | null): void {
    detailPane.replaceChildren();

    if (!entry) {
      const empty = createEl('div', 'nc-codex-empty', '未选中兽影，请调整筛选条件。');
      detailPane.appendChild(empty);
      return;
    }

    const displayName = entry.discovered ? entry.name : '未知之兽';
    const clanMeta = CLAN_LABELS[entry.clan];
    const elementText = ELEMENT_LABELS[entry.element];

    // Hero block: 128x128 procedural Canvas portrait
    const hero = createEl('div', 'nc-detail-hero');
    const portraitFrame = createEl('div', 'nc-detail-portrait-frame');
    const portraitCanvas = createEl('canvas', 'nc-canvas-icon');
    drawEntryCreature(portraitCanvas, entry, SPRITE_SIZES.portrait);
    portraitFrame.appendChild(portraitCanvas);
    hero.appendChild(portraitFrame);

    const titleRow = createEl('div', 'nc-detail-title-row');
    const nameHeading = createEl('h3', 'nc-detail-name', displayName);
    titleRow.appendChild(nameHeading);

    const rLabel = rarityLabel(entry.rarity);
    if (rLabel) {
      const rSeal = createEl(
        'span',
        `nc-codex-card-rarity nc-codex-card-rarity--${entry.rarity}`,
        rLabel,
      );
      rSeal.style.position = 'static';
      titleRow.appendChild(rSeal);
    }
    hero.appendChild(titleRow);

    // Clan + Element + Bound badges
    const badges = createEl('div', 'nc-detail-badges');

    const clanPill = createEl('span', 'nc-detail-pill');
    const clanCanvas = createEl('canvas', 'nc-canvas-icon');
    const clanCtx = prepareCanvas(clanCanvas, SPRITE_SIZES.emblemSmall);
    if (clanCtx) {
      drawClanEmblem(
        clanCtx,
        entry.clan,
        SPRITE_SIZES.emblemSmall / 2,
        SPRITE_SIZES.emblemSmall / 2,
        SPRITE_SIZES.emblemSmall,
        { monochrome: !entry.discovered },
      );
    }
    clanPill.appendChild(clanCanvas);
    clanPill.appendChild(createEl('span', undefined, clanMeta.name));

    const elPill = createEl('span', 'nc-detail-pill');
    const elCanvas = createEl('canvas', 'nc-canvas-icon');
    const elCtx = prepareCanvas(elCanvas, SPRITE_SIZES.emblemSmall);
    if (elCtx) {
      drawElementEmblem(
        elCtx,
        entry.element,
        SPRITE_SIZES.emblemSmall / 2,
        SPRITE_SIZES.emblemSmall / 2,
        SPRITE_SIZES.emblemSmall,
        { monochrome: !entry.discovered },
      );
    }
    elPill.appendChild(elCanvas);
    elPill.appendChild(createEl('span', undefined, `五行 · ${elementText}`));

    const boundCount = safeInt(entry.boundCount, 0);
    const boundPill = createEl(
      'span',
      boundCount > 0 ? 'nc-detail-pill nc-detail-pill--bound nc-num' : 'nc-detail-pill nc-num',
      boundCount > 0 ? `✓ 已结契 ×${boundCount}` : entry.discovered ? '曾遇 · 未结契' : '尚未遭遇',
    );

    badges.appendChild(clanPill);
    badges.appendChild(elPill);
    if (entry.habitatLabel) {
      const floorPill = createEl(
        'span',
        'nc-detail-pill nc-detail-pill--floor nc-num',
        `出没 · ${entry.habitatLabel}`,
      );
      badges.appendChild(floorPill);
    }
    badges.appendChild(boundPill);
    hero.appendChild(badges);

    const motifLine = createEl('p', 'nc-detail-motif', `族系母题：${clanMeta.motif}`);
    hero.appendChild(motifLine);

    detailPane.appendChild(hero);

    // Clear acquisition guidance box: tells the player where & how to get this beast
    const habitatDesc = entry.habitatLabel ?? '深层夜墟';
    const acqBox = createEl(
      'section',
      boundCount > 0 ? 'nc-codex-acq-box nc-codex-acq-box--bound' : 'nc-codex-acq-box',
    );
    acqBox.appendChild(
      createEl(
        'h4',
        'nc-detail-section-title',
        boundCount > 0 ? '收录状态 · 已入谱' : '结契指引 · 如何入谱',
      ),
    );
    const acqText =
      boundCount > 0
        ? `已永久收录（出没于${habitatDesc}，累计结契 ${boundCount} 次），持续为后续每局提供兽谱全局共鸣加成。`
        : entry.discovered
          ? `出没于${habitatDesc}；${entry.bondHint ? `需先满足「${entry.bondHint}」，` : ''}战斗中压低血量或叠出虚弱后按 [P] 尝试结契。`
          : `建议深入${habitatDesc}探查，遭遇此族系异兽后即可解锁档案并按 [P] 尝试结契。`;
    acqBox.appendChild(createEl('p', 'nc-codex-acq-text', acqText));
    detailPane.appendChild(acqBox);

    // Lore section
    const loreSection = createEl('section', 'nc-detail-section');
    loreSection.appendChild(createEl('h4', 'nc-detail-section-title', '兽谱纪要'));
    const loreText = createEl(
      'p',
      'nc-detail-lore',
      entry.discovered
        ? entry.lore
        : '此兽尚隐于深层夜雾之中，遭遇后方可记录完整档案与特征词条。',
    );
    loreSection.appendChild(loreText);
    detailPane.appendChild(loreSection);

    // Signature Affixes section
    const affixSection = createEl('section', 'nc-detail-section');
    affixSection.appendChild(createEl('h4', 'nc-detail-section-title', '特征词条'));
    const affixList = createEl('div', 'nc-affix-list');

    if (!entry.discovered) {
      const hiddenAffix = createEl('div', 'nc-affix-card');
      hiddenAffix.appendChild(createEl('span', 'nc-affix-name', '未识词条'));
      hiddenAffix.appendChild(
        createEl('p', 'nc-affix-summary', '首次遭遇此兽后将揭示其代表性词条组合。'),
      );
      affixList.appendChild(hiddenAffix);
    } else if (entry.signatureAffixes.length === 0) {
      affixList.appendChild(createEl('p', 'nc-affix-summary', '暂无特征词条记录。'));
    } else {
      for (const affix of entry.signatureAffixes) {
        const card = createEl('div', `nc-affix-card nc-affix-card--${affix.polarity}`);
        const head = createEl('div', 'nc-affix-head');
        head.appendChild(createEl('span', 'nc-affix-name', affix.name));
        head.appendChild(
          createEl(
            'span',
            `nc-affix-polarity nc-affix-polarity--${affix.polarity}`,
            POLARITY_LABELS[affix.polarity],
          ),
        );
        card.appendChild(head);
        card.appendChild(createEl('p', 'nc-affix-summary', affix.summary));
        affixList.appendChild(card);
      }
    }

    affixSection.appendChild(affixList);
    detailPane.appendChild(affixSection);

    // Rare / Boss Binding Condition Hint
    if (entry.bondHint) {
      const hintBox = createEl('section', 'nc-bond-hint-box');
      hintBox.appendChild(createEl('h4', 'nc-detail-section-title', '结契条件'));
      hintBox.appendChild(createEl('p', 'nc-bond-hint-text', entry.bondHint));
      detailPane.appendChild(hintBox);
    }
  }

  function syncSelectedCardInPlace(): void {
    if (!currentCodex) {
      return;
    }
    const filtered = getFilteredEntries(currentCodex.entries);
    const selectedEntry =
      filtered.find((e) => e.speciesId === selectedSpeciesId) ?? filtered[0] ?? null;
    selectedSpeciesId = selectedEntry ? selectedEntry.speciesId : null;

    for (const child of Array.from(gridContainer.children)) {
      if (child instanceof HTMLButtonElement && child.dataset.speciesId) {
        const isSelected = selectedSpeciesId !== null && child.dataset.speciesId === selectedSpeciesId;
        child.classList.toggle('nc-codex-card--selected', isSelected);
        child.setAttribute('aria-pressed', String(isSelected));
        if (isSelected) {
          child.setAttribute('aria-current', 'true');
        } else {
          child.removeAttribute('aria-current');
        }
      }
    }

    renderDetailPanel(selectedEntry);
  }

  function renderCodexView(): void {
    if (!currentCodex) {
      return;
    }

    const activeCardSpeciesId =
      document.activeElement instanceof HTMLButtonElement &&
      gridContainer.contains(document.activeElement)
        ? (document.activeElement.dataset.speciesId ?? null)
        : null;

    // Header telemetry
    const boundSpeciesCount = safeInt(currentCodex.boundSpeciesCount, 0);
    const totalSpecies = safeInt(currentCodex.totalSpecies, 0);
    const missingCount = Math.max(0, totalSpecies - boundSpeciesCount);
    const discoveredCount = safeInt(currentCodex.discoveredCount, 0);
    boundCountStrong.textContent = `${boundSpeciesCount}/${totalSpecies}`;
    missingStrong.textContent = String(missingCount);
    discoveredStrong.textContent = String(discoveredCount);
    const pct = clampPct(safeInt(currentCodex.completionPct, 0));
    progressPctEl.textContent = `${pct}%`;
    progressTrack.setAttribute('aria-valuenow', String(pct));
    progressFill.style.width = `${pct}%`;
    bonusEl.textContent = currentCodex.globalBonusSummary;
    bonusEl.title = currentCodex.globalBonusSummary;

    // Guide bar: next unbound target & floor
    const nextTarget = currentCodex.nextTarget ?? null;
    if (nextTarget !== null) {
      guideText.textContent = `◎ 下一只待契：${nextTarget.summary}`;
      guideLocateBtn.hidden = false;
      guideLocateBtn.textContent = `定位（${nextTarget.floorLabel}）→`;
    } else if (missingCount === 0 && totalSpecies > 0) {
      guideText.textContent = `✓ 全谱 ${boundSpeciesCount}/${totalSpecies} 已圆满收录，全局共鸣已达满阶！`;
      guideLocateBtn.hidden = true;
    } else {
      guideText.textContent = `已结契 ${boundSpeciesCount} 种，尚缺 ${missingCount} 种待探索。`;
      guideLocateBtn.hidden = true;
    }

    const showingUnboundOnly = statusFilter === 'unbound';
    guideMissingBtn.hidden = missingCount === 0;
    guideMissingBtn.textContent = showingUnboundOnly
      ? '显示全部'
      : `只看尚缺 (${missingCount})`;
    guideMissingBtn.setAttribute('aria-pressed', String(showingUnboundOnly));
    guideMissingBtn.className = showingUnboundOnly
      ? 'nc-btn nc-codex-guide-btn nc-btn--active'
      : 'nc-btn nc-codex-guide-btn';

    syncFilterChipStates();

    const filtered = getFilteredEntries(currentCodex.entries);

    // Keep current selection if still visible; otherwise default to first visible entry
    const selectedEntry =
      filtered.find((e) => e.speciesId === selectedSpeciesId) ?? filtered[0] ?? null;
    selectedSpeciesId = selectedEntry ? selectedEntry.speciesId : null;

    gridContainer.replaceChildren();

    if (filtered.length === 0) {
      const empty = createEl('div', 'nc-codex-empty', '当前筛选条件下暂无符合的兽影。');
      empty.style.gridColumn = '1 / -1';
      gridContainer.appendChild(empty);
      renderDetailPanel(null);
      return;
    }

    let cardToRefocus: HTMLButtonElement | null = null;

    for (const entry of filtered) {
      const isSelected = selectedEntry !== null && entry.speciesId === selectedEntry.speciesId;
      const boundCount = safeInt(entry.boundCount, 0);
      const cardClasses = [
        'nc-codex-card',
        isSelected ? 'nc-codex-card--selected' : '',
        boundCount > 0 ? 'nc-codex-card--bound' : '',
        entry.discovered ? '' : 'nc-codex-card--undiscovered',
      ]
        .filter(Boolean)
        .join(' ');

      const card = createEl('button', cardClasses);
      card.type = 'button';
      card.dataset.speciesId = entry.speciesId;
      card.setAttribute('aria-pressed', String(isSelected));
      if (isSelected) {
        card.setAttribute('aria-current', 'true');
      }

      const displayName = entry.discovered ? entry.name : '未知之兽';
      const ariaParts = [
        displayName,
        CLAN_LABELS[entry.clan].name,
        `${ELEMENT_LABELS[entry.element]}行`,
        entry.habitatLabel?.trim() ?? '',
        boundCount > 0 ? `已结契 ${boundCount} 次` : entry.discovered ? '曾遭遇未结契' : '尚未遭遇',
      ].filter((part) => part.length > 0);
      card.setAttribute('aria-label', ariaParts.join('，'));

      // Rarity seal
      const rLabel = rarityLabel(entry.rarity);
      if (rLabel) {
        card.appendChild(
          createEl(
            'span',
            `nc-codex-card-rarity nc-codex-card-rarity--${entry.rarity}`,
            rLabel,
          ),
        );
      }

      // Clear status badge: ✓ 已契 / 曾遇 / 未遇
      const boundPill = createEl(
        'span',
        boundCount > 0
          ? 'nc-codex-card-bound nc-codex-card-bound--ok nc-num'
          : entry.discovered
            ? 'nc-codex-card-bound nc-codex-card-bound--seen nc-num'
            : 'nc-codex-card-bound nc-codex-card-bound--none nc-num',
        boundCount > 0 ? '✓ 已契' : entry.discovered ? '曾遇' : '未遇',
      );
      card.appendChild(boundPill);

      // 64x64 procedural Canvas creature preview
      const stage = createEl('div', 'nc-codex-card-stage');
      const creatureCanvas = createEl('canvas', 'nc-canvas-icon');
      drawEntryCreature(creatureCanvas, entry, SPRITE_SIZES.card);
      stage.appendChild(creatureCanvas);
      card.appendChild(stage);

      // Name
      card.appendChild(createEl('span', 'nc-codex-card-name', displayName));

      // 16px Clan & Element emblems
      const metaRow = createEl('div', 'nc-codex-card-meta');

      const clanTag = createEl('span', 'nc-emblem-tag');
      const clanCanvas = createEl('canvas', 'nc-canvas-icon');
      const clanCtx = prepareCanvas(clanCanvas, SPRITE_SIZES.emblemSmall);
      if (clanCtx) {
        drawClanEmblem(
          clanCtx,
          entry.clan,
          SPRITE_SIZES.emblemSmall / 2,
          SPRITE_SIZES.emblemSmall / 2,
          SPRITE_SIZES.emblemSmall,
          { monochrome: !entry.discovered },
        );
      }
      clanTag.appendChild(clanCanvas);
      clanTag.appendChild(createEl('span', undefined, CLAN_LABELS[entry.clan].short));

      const elTag = createEl('span', 'nc-emblem-tag');
      const elCanvas = createEl('canvas', 'nc-canvas-icon');
      const elCtx = prepareCanvas(elCanvas, SPRITE_SIZES.emblemSmall);
      if (elCtx) {
        drawElementEmblem(
          elCtx,
          entry.element,
          SPRITE_SIZES.emblemSmall / 2,
          SPRITE_SIZES.emblemSmall / 2,
          SPRITE_SIZES.emblemSmall,
          { monochrome: !entry.discovered },
        );
      }
      elTag.appendChild(elCanvas);
      elTag.appendChild(createEl('span', undefined, ELEMENT_LABELS[entry.element]));

      metaRow.appendChild(clanTag);
      metaRow.appendChild(elTag);
      card.appendChild(metaRow);

      if (entry.habitatLabel) {
        card.appendChild(createEl('span', 'nc-codex-card-floor nc-num', entry.habitatLabel));
      }

      gridContainer.appendChild(card);

      if (activeCardSpeciesId !== null && entry.speciesId === activeCardSpeciesId) {
        cardToRefocus = card;
      }
    }

    if (cardToRefocus) {
      cardToRefocus.focus();
    }

    renderDetailPanel(selectedEntry);
  }

  // =========================================================================
  // Event Delegation & Keyboard Handling
  // =========================================================================
  const onFilterClick = (event: MouseEvent): void => {
    if (!(event.target instanceof Element)) {
      return;
    }
    const btn = event.target.closest('button[data-filter-kind]');
    if (!(btn instanceof HTMLButtonElement)) {
      return;
    }
    const kind = btn.dataset.filterKind;
    const val = btn.dataset.filterValue;
    if (!kind || !val) {
      return;
    }

    if (kind === 'clan') {
      if (val === 'all' || val === 'corrode' || val === 'seal' || val === 'echo' || val === 'ember') {
        clanFilter = val;
      }
    } else if (kind === 'element') {
      if (
        val === 'all' ||
        val === 'metal' ||
        val === 'wood' ||
        val === 'water' ||
        val === 'fire' ||
        val === 'earth'
      ) {
        elementFilter = val;
      }
    } else if (kind === 'status') {
      if (val === 'all' || val === 'bound' || val === 'unbound') {
        statusFilter = val;
      }
    }

    renderCodexView();
  };

  const onGridClick = (event: MouseEvent): void => {
    if (!(event.target instanceof Element)) {
      return;
    }
    const card = event.target.closest('button[data-species-id]');
    if (!(card instanceof HTMLButtonElement)) {
      return;
    }
    const speciesId = card.dataset.speciesId ?? null;
    if (!speciesId || speciesId === selectedSpeciesId) {
      return;
    }
    selectedSpeciesId = speciesId;
    syncSelectedCardInPlace();
  };

  const onBackdropClick = (event: MouseEvent): void => {
    if (event.target === backdrop) {
      close();
    }
  };

  const onCloseBtnClick = (): void => {
    close();
  };

  const onGuideLocateClick = (): void => {
    const targetId = currentCodex?.nextTarget?.speciesId ?? null;
    if (!targetId) {
      return;
    }
    clanFilter = 'all';
    elementFilter = 'all';
    if (statusFilter === 'bound') {
      statusFilter = 'all';
    }
    selectedSpeciesId = targetId;
    renderCodexView();
    const targetCard = Array.from(gridContainer.children).find(
      (child): child is HTMLButtonElement =>
        child instanceof HTMLButtonElement && child.dataset.speciesId === targetId,
    );
    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    targetCard?.scrollIntoView?.({
      block: 'nearest',
      behavior: prefersReducedMotion ? 'auto' : 'smooth',
    });
  };

  const onGuideMissingClick = (): void => {
    statusFilter = statusFilter === 'unbound' ? 'all' : 'unbound';
    renderCodexView();
  };

  const onWindowKeyDown = (event: KeyboardEvent): void => {
    if (!openState || destroyed) {
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (event.key === 'Tab') {
      const focusables = getFocusableElements(modal);
      if (focusables.length === 0) {
        event.preventDefault();
        modal.focus();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (!first || !last) {
        return;
      }
      const active = document.activeElement;
      const insideModal = active instanceof Node && modal.contains(active);
      if (event.shiftKey) {
        if (!insideModal || active === first || active === modal) {
          event.preventDefault();
          last.focus();
        }
      } else if (!insideModal || active === last) {
        event.preventDefault();
        first.focus();
      }
    }
  };

  filterBar.addEventListener('click', onFilterClick);
  gridContainer.addEventListener('click', onGridClick);
  backdrop.addEventListener('click', onBackdropClick);
  closeBtn.addEventListener('click', onCloseBtnClick);
  guideLocateBtn.addEventListener('click', onGuideLocateClick);
  guideMissingBtn.addEventListener('click', onGuideMissingClick);
  window.addEventListener('keydown', onWindowKeyDown, true);

  container.appendChild(backdrop);

  // =========================================================================
  // Controller API
  // =========================================================================
  function computeCodexSignature(codex: CodexView): string {
    let sig = `${codex.boundSpeciesCount}/${codex.totalSpecies}:${codex.discoveredCount}:${codex.completionPct}:${codex.globalBonusSummary}:${codex.nextTarget?.speciesId ?? ''}:${codex.nextTarget?.floorLabel ?? ''}:${codex.nextTarget?.summary ?? ''}`;
    for (const e of codex.entries) {
      const affixIds = e.signatureAffixes.map((a) => a.id).join(',');
      sig += `|${e.speciesId}:${e.discovered ? '1' : '0'}:${e.boundCount}:${affixIds}`;
    }
    return sig;
  }

  function open(codex: CodexView): void {
    if (destroyed) {
      return;
    }
    const wasClosed = !openState;
    const nextSig = computeCodexSignature(codex);
    const codexChanged = nextSig !== lastCodexSignature;
    currentCodex = codex;
    if (wasClosed) {
      previouslyFocused =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      openState = true;
      backdrop.hidden = false;
    }
    if (wasClosed || codexChanged) {
      lastCodexSignature = nextSig;
      renderCodexView();
    }
    const focusInsideModal =
      document.activeElement instanceof Node && modal.contains(document.activeElement);
    if (wasClosed || !focusInsideModal) {
      closeBtn.focus();
    }
  }

  function update(codex: CodexView): void {
    if (destroyed) {
      return;
    }
    const nextSig = computeCodexSignature(codex);
    currentCodex = codex;
    if (openState && nextSig !== lastCodexSignature) {
      lastCodexSignature = nextSig;
      renderCodexView();
    }
  }

  function close(): void {
    if (destroyed || !openState) {
      return;
    }
    openState = false;
    backdrop.hidden = true;
    if (previouslyFocused && previouslyFocused.isConnected) {
      previouslyFocused.focus();
    }
    previouslyFocused = null;
    onClose?.();
  }

  function isOpen(): boolean {
    return openState;
  }

  function destroy(): void {
    if (destroyed) {
      return;
    }
    destroyed = true;
    openState = false;
    filterBar.removeEventListener('click', onFilterClick);
    gridContainer.removeEventListener('click', onGridClick);
    backdrop.removeEventListener('click', onBackdropClick);
    closeBtn.removeEventListener('click', onCloseBtnClick);
    guideLocateBtn.removeEventListener('click', onGuideLocateClick);
    guideMissingBtn.removeEventListener('click', onGuideMissingClick);
    window.removeEventListener('keydown', onWindowKeyDown, true);
    backdrop.remove();
  }

  return { open, update, close, isOpen, destroy };
}
