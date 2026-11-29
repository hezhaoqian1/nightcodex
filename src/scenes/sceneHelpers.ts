/**
 * Pure, Phaser-free presentation helpers shared by ExploreScene and headless tests.
 * Strictly read-only presentation logic: zero gameplay math, RNG, or state mutation.
 */

import { BATTLE_STAGE_SLOTS, VIEWPORT, type Point2D } from '../render/coords';
import type { RunState } from '../sim/index';
import type { OnboardingHintView, UiViewModel } from '../ui/viewModel';

export interface SimpleRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface StageBoxRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface StageRedrawDecisionInput {
  readonly stageDirty: boolean;
  readonly hasActiveVfx: boolean;
  readonly codexOpen: boolean;
  readonly settlementOpen: boolean;
  readonly reducedMotion: boolean;
  readonly frameAccumSec: number;
  readonly intervalSec: number;
}

/**
 * Decides whether ExploreScene should redraw its 1280x720 stage canvas on an update tick.
 * Always redraws when dirty or VFX are active, but pauses continuous 24 FPS idle redraws
 * when an opaque modal covers the stage or `prefers-reduced-motion` is enabled.
 */
export function shouldIdleRedrawStage(input: StageRedrawDecisionInput): boolean {
  if (input.stageDirty || input.hasActiveVfx) {
    return true;
  }
  if (input.codexOpen || input.settlementOpen || input.reducedMotion) {
    return false;
  }
  return input.frameAccumSec >= input.intervalSec;
}

/**
 * Projects the center of a DOM element's viewport bounding rect into logical canvas
 * coordinates (1280x720) so VFX targets like `bind_success` land accurately at
 * 1024x640, 1280x720, and 1920x1080 alike.
 */
export function projectDomRectToCanvas(
  domRect: SimpleRect | null | undefined,
  canvasRect: SimpleRect | null | undefined,
  viewport: { readonly width: number; readonly height: number } = VIEWPORT,
  fallback: Point2D = { x: 1096, y: 24 },
): Point2D {
  if (
    !domRect ||
    !canvasRect ||
    !Number.isFinite(canvasRect.width) ||
    !Number.isFinite(canvasRect.height) ||
    canvasRect.width <= 0 ||
    canvasRect.height <= 0 ||
    domRect.width <= 0 ||
    domRect.height <= 0
  ) {
    return fallback;
  }
  const cx = domRect.left + domRect.width * 0.5;
  const cy = domRect.top + domRect.height * 0.5;
  const normX = (cx - canvasRect.left) / canvasRect.width;
  const normY = (cy - canvasRect.top) / canvasRect.height;
  return {
    x: Math.max(24, Math.min(viewport.width - 24, Math.round(normX * viewport.width))),
    y: Math.max(12, Math.min(viewport.height - 24, Math.round(normY * viewport.height))),
  };
}

/**
 * Single source of truth for back-foe mini-plate screen geometry shared between
 * Canvas drawing and pointer hit-testing (zero hit/visual drift).
 */
export function computeBackFoeMiniPlateRect(
  pos: Point2D,
  pillW: number,
  pillH: number,
  backSpriteSize = 84,
): StageBoxRect {
  const safeW = Math.max(120, Math.min(200, Math.ceil(pillW)));
  const safeH = Math.max(22, Math.ceil(pillH));
  const minX = BATTLE_STAGE_SLOTS.foeFront.x + 80;
  const maxX = VIEWPORT.width - VIEWPORT.safePadding - safeW;
  const x = Math.max(minX, Math.min(maxX, Math.round(pos.x - safeW * 0.5)));
  const y = Math.round(pos.y + backSpriteSize * 0.5 + 8);
  return { x, y, width: safeW, height: safeH };
}

/**
 * Determines whether a brand-new player should see a minimal first-minute explore
 * or first-battle guidance hint. Retires permanently once the player has attempted
 * a pact, won a battle, expanded their codex, or played any prior run.
 */
export function resolveExploreOnboardingHint(
  state: RunState,
  snapshot: UiViewModel,
  metaRunsAttempted: number,
  dismissed: boolean,
): OnboardingHintView | null {
  if (dismissed) {
    return null;
  }
  if (
    state.codex.pactedSpeciesCount > state.party.members.length ||
    state.stats.battlesWon > 0 ||
    state.stats.pactsSucceeded > 0 ||
    state.stats.pactsAttempted > 0 ||
    metaRunsAttempted > 0
  ) {
    return null;
  }

  if (state.phase === 'explore' && state.floor === 1 && state.stats.stepsTaken <= 6) {
    return {
      mode: 'explore',
      stepTag: '初入夜墟 · 1/2',
      text: '按 WASD / 方向键提灯探路，靠近游荡异兽开战；踩上石阶按 [E] 下探，右上 [C] 查兽谱',
      highlightAction: null,
    };
  }

  if (state.phase === 'battle' && state.battle !== null) {
    const primaryFoe = state.battle.enemies.find((e) => e.hp > 0);
    if (
      primaryFoe !== undefined &&
      primaryFoe.hp === primaryFoe.maxHp &&
      primaryFoe.weakness === 0
    ) {
      return {
        mode: 'battle_attack',
        stepTag: '首战指引 · 2/2',
        text: '先按 [J] 出招压制（双敌按 [Tab] 切目标）；等敌兽血量压低或叠出虚弱后，按 [P] 结契入谱！',
        highlightAction: 'skill0',
      };
    }
    if (snapshot.battle?.binding?.conditionMet === false) {
      return {
        mode: 'battle_attack',
        stepTag: '首战指引 · 2/2',
        text: '此兽有稀有结契条件：先按 [J]/[K] 达成左侧条件并叠虚弱，再按 [P] 结契。',
        highlightAction: 'skill0',
      };
    }
    return {
      mode: 'battle_pact',
      stepTag: '结契时机 · 2/2',
      text: '敌兽已现破绽！按 [P] 尝试结契入谱（左方金条即真实成功率，结契后永久保留）。',
      highlightAction: 'pact',
    };
  }

  return null;
}
