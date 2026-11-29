/**
 * Standalone Accessible Shrine 3-Choose-1 Relic Modal (祭坛遗物三选一 + 跳过权) for Nightcodex (夜谱).
 *
 * Strictly presentation-only:
 * - Consumes immutable `ShrineOfferView | null` snapshots; zero game logic or state mutation.
 * - Renders 1–3 side-by-side Eastern dark-jade/gold cards showing shortcut badge, category label,
 *   relic name, explicit upside (`▲ 增益`) & downside (`▼ 代价`), plus a clear skip control.
 * - Cleans up every DOM node and event listener deterministically in `destroy()`.
 */

import type { RelicCategory } from '../sim/index';
import type { ShrineOfferView } from './viewModel';

export interface ShrineOfferModalCallbacks {
  readonly onPick: (index: number) => void;
  readonly onSkip: () => void;
}

export interface ShrineOfferModalController {
  update(offer: ShrineOfferView | null): void;
  isOpen(): boolean;
  destroy(): void;
}

const RELIC_CATEGORY_LABELS: Readonly<Record<RelicCategory, string>> = {
  combat: '战斗遗物',
  dungeon: '地牢遗物',
  pact: '结契遗物',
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

let nextShrineModalTitleId = 1;

export function mountShrineOfferModal(
  container: HTMLElement,
  callbacks: ShrineOfferModalCallbacks,
): ShrineOfferModalController {
  let destroyed = false;
  let openState = false;
  let lastRenderSignature: string | null = null;
  let cardListenerCleanups: (() => void)[] = [];
  let previouslyFocused: HTMLElement | null = null;

  const restoreFocus = (): void => {
    const target = previouslyFocused;
    previouslyFocused = null;
    if (target !== null && (target.isConnected === undefined || target.isConnected)) {
      target.focus?.();
    }
  };

  const clearCardListeners = (): void => {
    for (const cleanup of cardListenerCleanups) {
      cleanup();
    }
    cardListenerCleanups = [];
  };

  const backdrop = createEl('div', 'nc-shrine-backdrop');
  backdrop.hidden = true;

  const titleId = `nc-shrine-title-${nextShrineModalTitleId++}`;
  const dialog = createEl('section', 'nc-shrine-modal nc-panel-frame');
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', titleId);

  const header = createEl('header', 'nc-shrine-header');
  const badge = createEl('span', 'nc-shrine-badge', '祭坛启封 · 择一留用');
  const titleEl = createEl('h2', 'nc-shrine-title', '古坛遗物三选一');
  titleEl.id = titleId;
  const subtitleEl = createEl(
    'p',
    'nc-shrine-subtitle',
    '每件遗物皆含增益与代价，择一纳入行囊，或直接跳过以保稳妥。',
  );
  header.appendChild(badge);
  header.appendChild(titleEl);
  header.appendChild(subtitleEl);
  dialog.appendChild(header);

  const cardsRow = createEl('div', 'nc-shrine-cards');
  dialog.appendChild(cardsRow);

  const footer = createEl('footer', 'nc-shrine-actions');
  const skipBtn = createEl(
    'button',
    'nc-btn nc-shrine-skip-btn',
    '[0] / [S] / [Esc] 暂不取用（跳过）',
  );
  skipBtn.type = 'button';
  footer.appendChild(skipBtn);
  dialog.appendChild(footer);

  backdrop.appendChild(dialog);

  const onSkipClick = (): void => {
    if (destroyed || !openState) {
      return;
    }
    skipBtn.blur();
    callbacks.onSkip();
  };

  skipBtn.addEventListener('click', onSkipClick);
  container.appendChild(backdrop);

  function update(offer: ShrineOfferView | null): void {
    if (destroyed) {
      return;
    }
    const wasOpen = openState;
    if (offer === null || offer.options.length === 0) {
      if (openState || lastRenderSignature !== null) {
        clearCardListeners();
        cardsRow.replaceChildren();
      }
      openState = false;
      backdrop.hidden = true;
      lastRenderSignature = null;
      if (wasOpen) {
        restoreFocus();
      }
      return;
    }

    const options = offer.options.slice(0, 3);
    const signature = JSON.stringify([
      offer.shrineId,
      options.map((opt) => [opt.id, opt.name, opt.category, opt.upside, opt.downside]),
    ]);

    if (!wasOpen && typeof document !== 'undefined') {
      const active = document.activeElement;
      previouslyFocused = active instanceof HTMLElement ? active : null;
    }

    openState = true;
    backdrop.hidden = false;

    if (signature === lastRenderSignature) {
      return;
    }
    lastRenderSignature = signature;

    titleEl.textContent = options.length >= 3 ? '古坛遗物三选一' : '古坛遗物择取';
    cardsRow.dataset.count = String(options.length);

    clearCardListeners();
    cardsRow.replaceChildren();

    let firstCard: HTMLButtonElement | null = null;
    for (let i = 0; i < options.length; i += 1) {
      const relic = options[i];
      if (relic === undefined) {
        continue;
      }
      const optionIndex = i;
      const categoryLabel = RELIC_CATEGORY_LABELS[relic.category] ?? '战斗遗物';

      const card = createEl('button', `nc-shrine-card nc-shrine-card--${relic.category}`);
      card.type = 'button';
      card.dataset.optionIndex = String(optionIndex);
      card.dataset.relicId = relic.id;
      if (firstCard === null) {
        firstCard = card;
      }

      const cardHead = createEl('div', 'nc-shrine-card-head');
      cardHead.appendChild(createEl('span', 'nc-shrine-key nc-num', `[${optionIndex + 1}]`));
      cardHead.appendChild(
        createEl('span', `nc-shrine-cat nc-shrine-cat--${relic.category}`, categoryLabel),
      );
      card.appendChild(cardHead);

      card.appendChild(createEl('div', 'nc-shrine-name', relic.name));

      const effectsBox = createEl('div', 'nc-shrine-effects');

      const upsideBox = createEl('div', 'nc-shrine-effect nc-shrine-effect--upside');
      upsideBox.appendChild(
        createEl('span', 'nc-shrine-effect-tag nc-shrine-effect-tag--upside', '▲ 增益'),
      );
      upsideBox.appendChild(createEl('p', 'nc-shrine-effect-text', relic.upside));
      effectsBox.appendChild(upsideBox);

      const downsideBox = createEl('div', 'nc-shrine-effect nc-shrine-effect--downside');
      downsideBox.appendChild(
        createEl('span', 'nc-shrine-effect-tag nc-shrine-effect-tag--downside', '▼ 代价'),
      );
      downsideBox.appendChild(createEl('p', 'nc-shrine-effect-text', relic.downside));
      effectsBox.appendChild(downsideBox);

      card.appendChild(effectsBox);

      card.appendChild(
        createEl('div', 'nc-shrine-card-cta nc-num', `按 [${optionIndex + 1}] 或点击取用`),
      );

      const handlePick = (): void => {
        if (destroyed || !openState) {
          return;
        }
        card.blur();
        callbacks.onPick(optionIndex);
      };
      card.addEventListener('click', handlePick);
      cardListenerCleanups.push(() => {
        card.removeEventListener('click', handlePick);
      });

      cardsRow.appendChild(card);
    }

    if (!wasOpen) {
      firstCard?.focus?.();
    }
  }

  function isOpen(): boolean {
    return openState && !destroyed;
  }

  function destroy(): void {
    if (destroyed) {
      return;
    }
    const wasOpen = openState;
    destroyed = true;
    openState = false;
    lastRenderSignature = null;
    clearCardListeners();
    skipBtn.removeEventListener('click', onSkipClick);
    backdrop.remove();
    if (wasOpen) {
      restoreFocus();
    }
  }

  return { update, isOpen, destroy };
}
