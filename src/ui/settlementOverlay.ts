/**
 * Accessible Post-Run Settlement Overlay (胜利 / 陨落结算台) for Nightcodex (夜谱).
 *
 * Strictly presentation-only:
 * - Consumes immutable `SettlementView` and `CodexView` snapshots; zero game logic or mutation.
 * - Shows concrete run telemetry, newly bound beasts (with live 32px procedural sprites),
 *   permanent Codex carryover & next-run global resonance bonus, and one-click replay / Codex entry.
 */

import { SPRITE_SIZES } from '../render/coords';
import { drawCreature } from '../render/creatures';
import { CLAN_LABELS, ELEMENT_LABELS } from '../render/palette';
import type { CodexView, SettlementView } from './viewModel';

export interface SettlementOverlayHandlers {
  readonly onRestartRun?: () => void;
  readonly onOpenCodex?: () => void;
}

export interface SettlementOverlayController {
  update(settlement: SettlementView | null, codex: CodexView, isPreview?: boolean): void;
  isOpen(): boolean;
  destroy(): void;
}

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

function safeInt(value: number, min = 0, fallback = min): number {
  if (!Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(min, Math.round(value));
}

function clampPct(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.max(0, Math.min(100, value));
}

function getHiDpiRatio(): number {
  const raw = typeof window !== 'undefined' ? window.devicePixelRatio : 1;
  if (!Number.isFinite(raw) || raw <= 0) {
    return 1;
  }
  return Math.min(raw, 2);
}

function drawMiniSprite(
  canvas: HTMLCanvasElement,
  speciesId: string,
  clan: SettlementView['newlyBoundBeasts'] extends readonly (infer T)[] | undefined
    ? T extends { clan: infer C }
      ? C
      : never
    : never,
  element: SettlementView['newlyBoundBeasts'] extends readonly (infer T)[] | undefined
    ? T extends { element: infer E }
      ? E
      : never
    : never,
): void {
  const cssSize = SPRITE_SIZES.icon;
  const dpr = getHiDpiRatio();
  const target = Math.max(1, Math.round(cssSize * dpr));
  canvas.width = target;
  canvas.height = target;
  canvas.style.width = `${cssSize}px`;
  canvas.style.height = `${cssSize}px`;

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return;
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssSize, cssSize);
  drawCreature(
    ctx,
    {
      speciesId,
      clan,
      element,
      facing: 'right',
    },
    cssSize / 2,
    cssSize / 2,
    cssSize,
    0,
  );
}

let nextSettlementTitleId = 1;

export function mountSettlementOverlay(
  container: HTMLElement,
  handlers?: SettlementOverlayHandlers,
): SettlementOverlayController {
  let destroyed = false;
  let openState = false;
  let lastRenderSignature: string | null = null;

  const backdrop = createEl('div', 'nc-settlement-backdrop');
  backdrop.hidden = true;

  const titleId = `nc-settlement-title-${nextSettlementTitleId++}`;
  const card = createEl('section', 'nc-settlement-card nc-panel-frame');
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-modal', 'true');
  card.setAttribute('aria-labelledby', titleId);
  card.tabIndex = -1;

  // Header
  const header = createEl('header', 'nc-settlement-header');
  const badge = createEl('span', 'nc-settlement-badge', '夜行止步');
  const titleEl = createEl('h2', 'nc-settlement-title', '');
  titleEl.id = titleId;
  const subtitleEl = createEl('p', 'nc-settlement-subtitle', '');
  header.appendChild(badge);
  header.appendChild(titleEl);
  header.appendChild(subtitleEl);
  card.appendChild(header);

  // 3-column metrics
  const metricsRow = createEl('div', 'nc-settlement-metrics');

  const floorCard = createEl('div', 'nc-settlement-metric');
  floorCard.appendChild(createEl('span', 'nc-settlement-metric-label', '本局深入'));
  const floorVal = createEl('strong', 'nc-settlement-metric-val nc-num', '第 1/5 层');
  const floorSub = createEl('span', 'nc-settlement-metric-sub nc-num', '');
  floorCard.appendChild(floorVal);
  floorCard.appendChild(floorSub);

  const pactCard = createEl('div', 'nc-settlement-metric');
  pactCard.appendChild(createEl('span', 'nc-settlement-metric-label', '本局结契与收获'));
  const pactVal = createEl('strong', 'nc-settlement-metric-val nc-num', '0/0');
  const pactSub = createEl('span', 'nc-settlement-metric-sub nc-num', '');
  pactCard.appendChild(pactVal);
  pactCard.appendChild(pactSub);

  const powerCard = createEl('div', 'nc-settlement-metric nc-settlement-metric--highlight');
  powerCard.appendChild(createEl('span', 'nc-settlement-metric-label', '下局永久变强'));
  const powerVal = createEl('strong', 'nc-settlement-metric-val nc-settlement-metric-val--amber nc-num', '共鸣 +0%');
  const powerDeltaChip = createEl('span', 'nc-settlement-delta-chip nc-num', '');
  const powerBarTrack = createEl('div', 'nc-settlement-bar-track');
  const powerBarFill = createEl('div', 'nc-settlement-bar-fill');
  powerBarTrack.appendChild(powerBarFill);
  const powerSub = createEl('span', 'nc-settlement-metric-sub nc-num', '');
  powerCard.appendChild(powerVal);
  powerCard.appendChild(powerBarTrack);
  powerCard.appendChild(powerSub);

  metricsRow.appendChild(floorCard);
  metricsRow.appendChild(pactCard);
  metricsRow.appendChild(powerCard);
  card.appendChild(metricsRow);

  // Explicit "What changes next run" permanent growth & carryover box
  const growthBox = createEl('div', 'nc-settlement-growth-box');
  const growthTitle = createEl('div', 'nc-settlement-growth-title', '下一局你会强在哪 · 永久继承');
  const growthList = createEl('ul', 'nc-settlement-growth-list');
  growthBox.appendChild(growthTitle);
  growthBox.appendChild(growthList);
  card.appendChild(growthBox);

  // Newly bound showcase
  const boundSection = createEl('div', 'nc-settlement-bound-box');
  const boundHead = createEl('div', 'nc-settlement-bound-title', '本局新入谱之兽（已永久保留）');
  const boundList = createEl('div', 'nc-settlement-bound-list');
  boundSection.appendChild(boundHead);
  boundSection.appendChild(boundList);
  card.appendChild(boundSection);

  // Next-run target hook
  const nextHook = createEl('div', 'nc-settlement-next-hook');
  nextHook.hidden = true;
  card.appendChild(nextHook);

  // Action footer
  const footer = createEl('div', 'nc-settlement-actions');
  const restartBtn = createEl('button', 'nc-btn nc-btn--active nc-settlement-cta', '[R] 携兽谱再潜一夜');
  restartBtn.type = 'button';
  const codexBtn = createEl('button', 'nc-btn nc-btn--amber', '[C] 翻阅兽谱 · 查尚缺与出没层');
  codexBtn.type = 'button';
  footer.appendChild(restartBtn);
  footer.appendChild(codexBtn);
  card.appendChild(footer);

  backdrop.appendChild(card);

  const onRestartClick = (): void => {
    restartBtn.blur();
    handlers?.onRestartRun?.();
  };

  const onCodexClick = (): void => {
    codexBtn.blur();
    handlers?.onOpenCodex?.();
  };

  const onWindowKeyDown = (event: KeyboardEvent): void => {
    if (!openState || destroyed || backdrop.hidden || event.key !== 'Tab') {
      return;
    }
    const active = typeof document !== 'undefined' ? (document.activeElement ?? null) : null;
    if (active !== null && typeof (active as Element).closest === 'function') {
      const activeDialog = (active as Element).closest('[role="dialog"]');
      if (activeDialog !== null && activeDialog !== card) {
        return;
      }
    }
    if (typeof container.querySelectorAll === 'function') {
      const dialogs = container.querySelectorAll('[role="dialog"]');
      for (let i = 0; i < dialogs.length; i += 1) {
        const dlg = dialogs[i] as HTMLElement | undefined;
        if (!dlg || dlg === card) {
          continue;
        }
        const hiddenAncestor =
          typeof dlg.closest === 'function' ? dlg.closest('[hidden]') : null;
        if (!dlg.hidden && hiddenAncestor === null) {
          return;
        }
      }
    }
    const focusables: HTMLButtonElement[] = [];
    if (!restartBtn.hidden && !restartBtn.disabled) {
      focusables.push(restartBtn);
    }
    if (!codexBtn.hidden && !codexBtn.disabled) {
      focusables.push(codexBtn);
    }
    if (focusables.length === 0) {
      event.preventDefault?.();
      card.focus?.();
      return;
    }
    const first = focusables[0]!;
    const last = focusables[focusables.length - 1]!;
    const activeIndex = focusables.indexOf(active as HTMLButtonElement);
    const insideModal = activeIndex >= 0 || active === card;
    if (event.shiftKey) {
      if (!insideModal || active === first || active === card) {
        event.preventDefault?.();
        last.focus?.();
      }
    } else if (!insideModal || active === last) {
      event.preventDefault?.();
      first.focus?.();
    }
  };

  const hasWindowListeners =
    typeof window !== 'undefined' && typeof window.addEventListener === 'function';
  if (hasWindowListeners) {
    window.addEventListener('keydown', onWindowKeyDown, true);
  }

  restartBtn.addEventListener('click', onRestartClick);
  codexBtn.addEventListener('click', onCodexClick);
  container.appendChild(backdrop);

  const boundCanvases: HTMLCanvasElement[] = [];

  function clearBoundList(): void {
    for (const canvas of boundCanvases) {
      canvas.width = 0;
      canvas.height = 0;
    }
    boundCanvases.length = 0;
    boundList.replaceChildren();
  }

  function update(settlement: SettlementView | null, codex: CodexView, isPreview = false): void {
    if (destroyed) {
      return;
    }
    const wasOpen = openState;
    if (settlement === null) {
      openState = false;
      backdrop.hidden = true;
      lastRenderSignature = null;
      clearBoundList();
      return;
    }

    openState = true;
    backdrop.hidden = false;

    const isVictory = settlement.outcome === 'victory';
    const floorReached = safeInt(settlement.floorReached, 1);
    const maxFloor = safeInt(settlement.maxFloor ?? 5, floorReached);
    const turns = safeInt(settlement.turnsElapsed, 0);
    const battlesWon = safeInt(settlement.battlesWon ?? 0, 0);
    const pactsSucc = safeInt(settlement.pactsSucceeded ?? 0, 0);
    const pactsAtt = safeInt(settlement.pactsAttempted ?? 0, 0);
    const relics = safeInt(settlement.relicsCollected, 0);

    const boundCount = safeInt(settlement.codexBoundCount ?? codex.boundSpeciesCount, 0);
    const totalSpecies = Math.max(1, safeInt(settlement.codexTotalSpecies ?? codex.totalSpecies, 1));
    const missingCount = Math.max(0, totalSpecies - boundCount);
    const completionPct = clampPct(Math.round((boundCount / totalSpecies) * 100));
    const rawBonusPct = settlement.nextRunBonusPct ?? codex.globalBonusPct ?? 0;
    const safeBonusPct = Number.isFinite(rawBonusPct) && rawBonusPct > 0 ? Math.round(rawBonusPct * 10) / 10 : 0;
    const formattedBonusPct = Number.isInteger(safeBonusPct)
      ? String(safeBonusPct)
      : safeBonusPct.toFixed(1).replace(/\.0$/, '');
    const deathCause = settlement.deathCauseName?.trim() ?? '';
    const richBeasts = (settlement.newlyBoundBeasts ?? []).filter(
      (beast) => beast.name.trim().length > 0,
    );
    const fallbackNames = settlement.newlyBoundSpecies
      .map((name) => name.trim())
      .filter((name) => name.length > 0);
    const hintText = settlement.nextTargetHint ?? codex.nextTarget?.summary ?? '';
    const restartDisabled = isPreview || handlers?.onRestartRun === undefined;
    const codexHidden = handlers?.onOpenCodex === undefined;
    const newlyBoundCount = richBeasts.length > 0 ? richBeasts.length : fallbackNames.length;
    const prevBoundCount = safeInt(
      settlement.previousCodexBoundCount ?? Math.max(0, boundCount - newlyBoundCount),
      0,
    );
    const bonusLabel =
      settlement.nextRunBonusLabel?.trim() ||
      (safeBonusPct > 0 ? `+${formattedBonusPct}%` : '+0%');
    const deltaLabel = settlement.runBonusDeltaLabel?.trim() || '';
    const milestoneLabel = settlement.nextMilestoneLabel?.trim() || '';
    const carryoverLines = (settlement.carryoverBullets ?? []).slice(0, 3);

    const signature = JSON.stringify([
      isVictory ? 'V' : 'D',
      floorReached,
      maxFloor,
      turns,
      battlesWon,
      pactsSucc,
      pactsAtt,
      relics,
      boundCount,
      prevBoundCount,
      totalSpecies,
      safeBonusPct,
      bonusLabel,
      deltaLabel,
      milestoneLabel,
      carryoverLines,
      deathCause,
      hintText,
      restartDisabled,
      codexHidden,
      isPreview,
      richBeasts.length,
      richBeasts.slice(0, 6).map((b) => [b.speciesId, b.name, b.clan, b.element]),
      fallbackNames.length,
      fallbackNames.slice(0, 6),
    ]);

    if (signature === lastRenderSignature) {
      return;
    }
    lastRenderSignature = signature;

    card.className = isVictory
      ? 'nc-settlement-card nc-settlement-card--victory nc-panel-frame'
      : 'nc-settlement-card nc-settlement-card--defeat nc-panel-frame';

    badge.className = isVictory
      ? 'nc-settlement-badge nc-settlement-badge--victory'
      : 'nc-settlement-badge nc-settlement-badge--defeat';
    badge.textContent = isVictory ? '★ 凯旋归夜' : '夜行止步';

    titleEl.textContent = isVictory
      ? `夜墟深坛已净 · 踏破第 ${floorReached} 层`
      : `止步第 ${floorReached}/${maxFloor} 层${deathCause.length > 0 ? ` · 败于「${deathCause}」` : ''}`;

    subtitleEl.textContent = isVictory
      ? '所有兽谱收录与全局共鸣已永久刻录，可继续下潜补齐余下异兽。'
      : '你的兽谱收录与全局共鸣已永久保留——下一夜开局即继承全部共鸣加成。';

    floorVal.textContent = `第 ${floorReached}/${maxFloor} 层`;
    floorSub.textContent = `行走 ${turns} 步 · 胜 ${battlesWon} 战`;

    pactVal.textContent = `结契 ${pactsSucc}/${pactsAtt}`;
    pactSub.textContent = `新入谱 ${newlyBoundCount} 种 · 遗物 ${relics} 件`;

    if (deltaLabel.length > 0) {
      powerVal.textContent = `共鸣 ${bonusLabel} `;
      powerDeltaChip.textContent = `(${deltaLabel})`;
      powerVal.appendChild(powerDeltaChip);
    } else {
      powerVal.textContent = `共鸣 ${bonusLabel}`;
    }
    powerBarFill.style.width = `${completionPct}%`;
    powerSub.textContent =
      newlyBoundCount > 0
        ? `兽谱 ${prevBoundCount}/${totalSpecies} → ${boundCount}/${totalSpecies}（+${newlyBoundCount}）`
        : missingCount > 0
          ? `兽谱 ${boundCount}/${totalSpecies}（${completionPct}%）· 尚缺 ${missingCount} 种`
          : `全谱 ${boundCount}/${totalSpecies} 已圆满收录！`;

    // Render explicit "What changes next run" bullets
    const bullets =
      settlement.carryoverBullets && settlement.carryoverBullets.length > 0
        ? settlement.carryoverBullets
        : [
            newlyBoundCount > 0
              ? `兽谱进度永久继承：${prevBoundCount}/${totalSpecies} → ${boundCount}/${totalSpecies}（本局新增 +${newlyBoundCount} 种）`
              : `兽谱进度永久保留：${boundCount}/${totalSpecies} 种，重开直接继承`,
            `下局全局共鸣：${bonusLabel}${deltaLabel.length > 0 ? `（本局 ${deltaLabel}）` : ''}${settlement.nextMilestoneLabel ? ` · ${settlement.nextMilestoneLabel}` : ''}`,
          ];
    growthList.replaceChildren();
    for (const line of bullets.slice(0, 3)) {
      const trimmed = line.trim();
      if (trimmed.length > 0) {
        growthList.appendChild(createEl('li', 'nc-settlement-growth-item', trimmed));
      }
    }
    growthBox.hidden = growthList.children.length === 0;

    // Newly bound beasts list
    clearBoundList();
    if (richBeasts.length > 0) {
      boundHead.textContent = `本局新入谱之兽（+${richBeasts.length} 种，永久保留）`;
      for (const beast of richBeasts.slice(0, 6)) {
        const chip = createEl('div', 'nc-settlement-beast-chip');
        const sprite = createEl('canvas', 'nc-canvas-icon');
        drawMiniSprite(sprite, beast.speciesId, beast.clan, beast.element);
        boundCanvases.push(sprite);
        const info = createEl('div', 'nc-settlement-beast-info');
        info.appendChild(createEl('span', 'nc-settlement-beast-name', beast.name.trim()));
        info.appendChild(
          createEl(
            'span',
            'nc-settlement-beast-meta',
            `${CLAN_LABELS[beast.clan].short} · ${ELEMENT_LABELS[beast.element]}行`,
          ),
        );
        chip.appendChild(sprite);
        chip.appendChild(info);
        boundList.appendChild(chip);
      }
      if (richBeasts.length > 6) {
        boundList.appendChild(
          createEl(
            'span',
            'nc-settlement-beast-pill nc-num',
            `+ 其余 ${richBeasts.length - 6} 种`,
          ),
        );
      }
    } else if (fallbackNames.length > 0) {
      boundHead.textContent = `本局新入谱之兽（+${fallbackNames.length} 种，永久保留）`;
      for (const name of fallbackNames.slice(0, 6)) {
        boundList.appendChild(createEl('span', 'nc-settlement-beast-pill', name));
      }
      if (fallbackNames.length > 6) {
        boundList.appendChild(
          createEl(
            'span',
            'nc-settlement-beast-pill nc-num',
            `+ 其余 ${fallbackNames.length - 6} 种`,
          ),
        );
      }
    } else {
      boundHead.textContent = '本局尚未新契夜兽';
      boundList.appendChild(
        createEl(
          'p',
          'nc-settlement-bound-empty',
          '战斗中按 [1]/[2]/[3] 切出挂弱夜兽（如苔蚀兽）或借破盾遗物叠高「虚弱」（每层 +8%），再按 [P] 结契即可永久录进兽谱并提升后续每局全局共鸣。',
        ),
      );
    }

    if (hintText.trim().length > 0) {
      nextHook.hidden = false;
      nextHook.textContent = `◎ 下一夜追寻建议：${hintText}`;
    } else {
      nextHook.hidden = true;
    }

    restartBtn.disabled = restartDisabled;
    restartBtn.textContent = isPreview ? '预览模式结算展示' : '[R] 携兽谱再潜一夜';
    codexBtn.hidden = codexHidden;

    if (!wasOpen && openState) {
      if (!restartBtn.disabled) {
        restartBtn.focus?.();
      } else if (!codexBtn.hidden) {
        codexBtn.focus?.();
      } else {
        card.focus?.();
      }
    }
  }

  function isOpen(): boolean {
    return openState && !destroyed;
  }

  function destroy(): void {
    if (destroyed) {
      return;
    }
    destroyed = true;
    openState = false;
    if (
      hasWindowListeners &&
      typeof window !== 'undefined' &&
      typeof window.removeEventListener === 'function'
    ) {
      window.removeEventListener('keydown', onWindowKeyDown, true);
    }
    restartBtn.removeEventListener('click', onRestartClick);
    codexBtn.removeEventListener('click', onCodexClick);
    clearBoundList();
    backdrop.remove();
  }

  return { update, isOpen, destroy };
}
