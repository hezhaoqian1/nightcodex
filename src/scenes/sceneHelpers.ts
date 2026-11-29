/**
 * Pure, Phaser-free presentation helpers shared by ExploreScene and headless tests.
 * Strictly read-only presentation logic: zero gameplay math, RNG, or state mutation.
 */

import { BATTLE_STAGE_SLOTS, VIEWPORT, type Point2D } from '../render/coords';
import { PALETTE } from '../render/palette';
import type {
  BattleState,
  ContentPack,
  CreatureInstance,
  Rarity,
  RunState,
  SkillDef,
} from '../sim/index';
import type { OnboardingHintView, SkillSlotView, UiViewModel, UnitView } from '../ui/viewModel';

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

export type MotionMode = 'full' | 'reduced';

export const MOTION_MODE_STORAGE_KEY = 'nightcodex.ui.motionMode.v1';

/**
 * Reads the persisted user animation preference (`'full'` | `'reduced'`),
 * returning `null` when unset or inaccessible (e.g., sandboxed iframe SecurityError).
 */
export function loadStoredMotionMode(): MotionMode | null {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    const storage = window.localStorage;
    if (!storage) {
      return null;
    }
    const raw = storage.getItem(MOTION_MODE_STORAGE_KEY);
    if (raw === 'full' || raw === 'reduced') {
      return raw;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Persists the user animation preference (`'full'` | `'reduced'`) to localStorage.
 */
export function saveStoredMotionMode(mode: MotionMode): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    const storage = window.localStorage;
    if (!storage) {
      return;
    }
    storage.setItem(MOTION_MODE_STORAGE_KEY, mode);
  } catch {
    // Ignore storage quota / privacy mode / SecurityError failures
  }
}

/**
 * Resolves the effective animation stimulus mode (`'full'` | `'reduced'`).
 * - Explicit user selection in localStorage always takes precedence (so RDP users can opt back into `'full'`).
 * - When unset (`null`), defaults to `'full'`, falling back to `'reduced'` stimulus only when OS
 *   `prefers-reduced-motion: reduce` is enabled.
 * - Spatial/positional continuity (walk glide, roamer glide, battle lunge/recoil/faint) is NEVER disabled.
 */
export function resolveEffectiveMotionMode(
  storedChoice: MotionMode | null,
  osPrefersReducedMotion: boolean,
): MotionMode {
  if (storedChoice !== null) {
    return storedChoice;
  }
  return osPrefersReducedMotion ? 'reduced' : 'full';
}

export function resolveReducedStimulus(
  storedChoice: MotionMode | null,
  osPrefersReducedMotion: boolean,
): boolean {
  return resolveEffectiveMotionMode(storedChoice, osPrefersReducedMotion) === 'reduced';
}

/**
 * Safely invokes `window.matchMedia(query)`, returning `null` if unavailable,
 * nullish, malformed, or throwing (e.g., restricted iframes / embedded WebViews).
 */
export function safeMatchMedia(query: string): MediaQueryList | null {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    if (typeof window.matchMedia !== 'function') {
      return null;
    }
    const mql = window.matchMedia(query);
    if (mql === null || mql === undefined || typeof mql.matches !== 'boolean') {
      return null;
    }
    return mql;
  } catch {
    return null;
  }
}

export function detectOsReducedMotion(): boolean {
  return safeMatchMedia('(prefers-reduced-motion: reduce)')?.matches === true;
}

export interface StageRedrawDecisionInput {
  readonly stageDirty: boolean;
  readonly hasActiveVfx: boolean;
  readonly codexOpen: boolean;
  readonly settlementOpen: boolean;
  readonly shrineOfferOpen?: boolean;
  readonly pactReplaceOpen?: boolean;
  readonly reducedMotion: boolean;
  readonly frameAccumSec: number;
  readonly intervalSec: number;
  readonly vfxIntervalSec?: number;
}

// Slight tolerance below 16.67ms (1/64s = 15.625ms) absorbs standard 60Hz VSync jitter
// (16.4-16.66ms) without dropping frames while still pacing 120Hz/144Hz panels to 60 FPS.
const DEFAULT_VFX_INTERVAL_SEC = 1 / 64;

/**
 * Decides whether ExploreScene should redraw its 1280x720 stage canvas on an update tick.
 * Always redraws immediately when dirty; caps active VFX redraws at 60 FPS so 120-144Hz
 * displays do not upload full textures on every vsync; pauses idle redraws when an opaque
 * modal covers the stage or `prefers-reduced-motion` is enabled.
 */
export function shouldIdleRedrawStage(input: StageRedrawDecisionInput): boolean {
  if (input.stageDirty) {
    return true;
  }
  if (
    input.codexOpen ||
    input.settlementOpen ||
    input.shrineOfferOpen === true ||
    input.pactReplaceOpen === true
  ) {
    return false;
  }
  if (input.hasActiveVfx) {
    const vfxCap = input.vfxIntervalSec ?? DEFAULT_VFX_INTERVAL_SEC;
    return input.frameAccumSec >= vfxCap;
  }
  if (input.reducedMotion) {
    return false;
  }
  return input.frameAccumSec >= input.intervalSec;
}

const STAGE_PREVENT_DEFAULT_CODES: ReadonlySet<string> = new Set([
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Space',
]);

export interface StageKeyDefaultContext {
  readonly codexOpen: boolean;
  readonly settlementOpen: boolean;
  readonly shrineOfferOpen?: boolean;
  readonly pactReplaceOpen?: boolean;
  readonly isInteractiveTarget: boolean;
}

/**
 * Decides whether ExploreScene should call `preventDefault()` on a stage keydown event.
 * Preserves native Spacebar activation for focused `<button>` / dialog controls when Codex,
 * Shrine Offer, Settlement, or Pact Replacement overlays are open while still preventing unintended page scroll elsewhere.
 */
export function shouldPreventStageKeyDefault(
  code: string,
  ctx: StageKeyDefaultContext,
): boolean {
  if (!STAGE_PREVENT_DEFAULT_CODES.has(code)) {
    return false;
  }
  if (
    code === 'Space' &&
    (ctx.codexOpen ||
      ctx.settlementOpen ||
      ctx.shrineOfferOpen === true ||
      ctx.pactReplaceOpen === true) &&
    ctx.isInteractiveTarget
  ) {
    return false;
  }
  if (
    ctx.codexOpen &&
    ctx.isInteractiveTarget &&
    (code === 'ArrowUp' || code === 'ArrowDown' || code === 'ArrowLeft' || code === 'ArrowRight')
  ) {
    return false;
  }
  return true;
}

/**
 * Computes Y top coordinate for an explore encounter status pill (`追击 · 距1` / `镇守`).
 * Flips above the encounter tile when the player stands immediately south so the pill
 * never collides with the player lantern-bearer token.
 */
export function computeEncounterStatusPillY(
  encPos: Point2D,
  playerPos: Point2D,
  encCenterY: number,
  tileSize: number,
  pillH = 20,
): number {
  const playerDirectlySouth =
    playerPos.y > encPos.y &&
    playerPos.y - encPos.y <= 1 &&
    Math.abs(playerPos.x - encPos.x) <= 1;
  if (playerDirectlySouth) {
    return encCenterY - tileSize * 0.5 - pillH - 4;
  }
  return encCenterY + tileSize * 0.5 + 4;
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

export interface WeaknessBenchAllyHint {
  readonly slotNumber: number;
  readonly name: string;
  readonly skillName: string;
}

interface ResolvedWeaknessSkill {
  readonly skillId: string;
  readonly skillName: string;
  readonly keyHint: string;
  readonly castable: boolean;
}

const ACTIVE_SKILL_KEY_HINTS = ['J', 'K', 'L'] as const;

function skillDefAppliesWeakness(skill: SkillDef | undefined): boolean {
  if (!skill) {
    return false;
  }
  if (skill.effect === 'apply_weakness') {
    return true;
  }
  if (
    typeof skill.weaknessStacks === 'number' &&
    Number.isFinite(skill.weaknessStacks) &&
    skill.weaknessStacks > 0
  ) {
    return true;
  }
  if (Array.isArray(skill.effects)) {
    for (const eff of skill.effects) {
      if (eff.kind === 'apply_status' && eff.statusId === 'weakness' && eff.stacks > 0) {
        return true;
      }
      if (eff.kind === 'detonate_status' && eff.bonusEffect === 'weakness') {
        return true;
      }
    }
  }
  return false;
}

function buildSkillLookup(content?: ContentPack): ReadonlyMap<string, SkillDef> | null {
  if (!content || !Array.isArray(content.skills)) {
    return null;
  }
  const map = new Map<string, SkillDef>();
  for (const skill of content.skills) {
    map.set(skill.id, skill);
  }
  return map;
}

function readStatusStacks(unit: CreatureInstance | undefined, statusId: string): number {
  if (!unit || !Array.isArray(unit.statuses)) {
    return 0;
  }
  let total = 0;
  for (const st of unit.statuses) {
    if (st && st.id === statusId && Number.isFinite(st.stacks) && st.stacks > 0) {
      total += Math.floor(st.stacks);
    }
  }
  return total;
}

function isSkillDefCastableNow(
  unit: CreatureInstance,
  skill: SkillDef,
  battle: BattleState | null,
  primaryFoe: CreatureInstance | undefined,
): boolean {
  if (skill.trigger !== 'active') {
    return false;
  }
  const cdKey = `${unit.uid}:${skill.id}`;
  const rawCd =
    battle?.skillCooldowns !== undefined &&
    Object.prototype.hasOwnProperty.call(battle.skillCooldowns, cdKey)
      ? (battle.skillCooldowns[cdKey] ?? 0)
      : 0;
  if (Number.isFinite(rawCd) && rawCd > 0) {
    return false;
  }

  const cost = skill.cost;
  const amount =
    cost !== undefined && Number.isFinite(cost.amount) && cost.amount > 0
      ? Math.floor(cost.amount)
      : 0;
  if (amount <= 0) {
    return true;
  }
  switch (cost.type) {
    case 'none':
    case 'cooldown':
      return true;
    case 'charge':
      return unit.charge >= amount;
    case 'hp_pct': {
      const clampedBp = Math.min(10000, amount);
      const hpCost = Math.max(1, Math.floor((unit.maxHp * clampedBp) / 10000));
      return unit.hp > hpCost;
    }
    case 'stacks': {
      const statusId = cost.statusId?.trim() ?? '';
      if (statusId.length > 0 && cost.from !== undefined) {
        const holder = cost.from === 'self' ? unit : primaryFoe;
        return readStatusStacks(holder, statusId) >= amount;
      }
      return unit.charge >= amount;
    }
    default:
      return true;
  }
}

function resolvePrimaryLivingFoe(battle: BattleState | null): CreatureInstance | undefined {
  if (!battle || !Array.isArray(battle.enemies)) {
    return undefined;
  }
  if (battle.pactTargetUid !== null) {
    const targeted = battle.enemies.find((e) => e.uid === battle.pactTargetUid && e.hp > 0);
    if (targeted) {
      return targeted;
    }
  }
  return battle.enemies.find((e) => e.hp > 0);
}

function findPartyUnitView(
  snapshot: UiViewModel,
  unit: CreatureInstance,
  slotIndex: number,
): UnitView | undefined {
  const allies = snapshot.battle?.allies ?? snapshot.party;
  if (!Array.isArray(allies) || allies.length === 0) {
    return undefined;
  }
  return allies.find((u) => u.instanceId === unit.uid) ?? allies[slotIndex];
}

function resolveActiveWeaknessSkillsForUnit(
  unit: CreatureInstance | undefined,
  unitView: UnitView | undefined,
  battle: BattleState | null,
  primaryFoe: CreatureInstance | undefined,
  skillById: ReadonlyMap<string, SkillDef> | null,
): readonly ResolvedWeaknessSkill[] {
  if (!unit) {
    return [];
  }

  const slotViewById = new Map<string, SkillSlotView>();
  if (Array.isArray(unitView?.skills)) {
    for (const slot of unitView.skills) {
      slotViewById.set(slot.id, slot);
    }
  }

  const resolved: ResolvedWeaknessSkill[] = [];
  if (skillById !== null) {
    const skillIds = Array.isArray(unit.skillIds) ? unit.skillIds : [];
    let activeSlotIdx = 0;
    for (const skillId of skillIds) {
      const def = skillById.get(skillId);
      if (def !== undefined && def.trigger !== 'active') {
        continue;
      }
      const keyHint =
        slotViewById.get(skillId)?.keyHint ??
        ACTIVE_SKILL_KEY_HINTS[activeSlotIdx] ??
        String(activeSlotIdx + 1);
      activeSlotIdx += 1;

      const appliesWeakness = skillId === 'probe_weakness' || skillDefAppliesWeakness(def);
      if (!appliesWeakness) {
        continue;
      }

      const slotView = slotViewById.get(skillId);
      const skillName =
        slotView?.name ?? def?.name ?? (skillId === 'probe_weakness' ? '探破虚实' : skillId);
      const castable =
        typeof slotView?.castable === 'boolean'
          ? slotView.castable
          : def !== undefined
            ? isSkillDefCastableNow(unit, def, battle, primaryFoe)
            : true;
      resolved.push({ skillId, skillName, keyHint, castable });
    }
    return resolved;
  }

  // Fallback when ContentPack is omitted: inspect projected SkillSlotView metadata.
  if (Array.isArray(unitView?.skills) && unitView.skills.length > 0) {
    for (const slot of unitView.skills) {
      const looksLikeWeakness =
        slot.id === 'probe_weakness' ||
        (typeof slot.description === 'string' && slot.description.includes('虚弱'));
      if (!looksLikeWeakness) {
        continue;
      }
      resolved.push({
        skillId: slot.id,
        skillName: slot.name,
        keyHint: slot.keyHint,
        castable: slot.castable !== false,
      });
    }
    return resolved;
  }

  if (Array.isArray(unit.skillIds) && unit.skillIds.includes('probe_weakness')) {
    const idx = unit.skillIds.indexOf('probe_weakness');
    resolved.push({
      skillId: 'probe_weakness',
      skillName: '探破虚实',
      keyHint: ACTIVE_SKILL_KEY_HINTS[idx] ?? 'K',
      castable: true,
    });
  }
  return resolved;
}

/**
 * Pure helper detecting whether a creature possesses any weakness-applying skill
 * (`apply_status` with `statusId: 'weakness'`, `detonate_status` with `bonusEffect: 'weakness'`,
 * or legacy `weaknessStacks > 0` / `effect === 'apply_weakness'`).
 */
export function unitHasWeaknessSkill(
  unit: CreatureInstance | null | undefined,
  content?: ContentPack,
): boolean {
  if (!unit || !Array.isArray(unit.skillIds) || unit.skillIds.length === 0) {
    return false;
  }
  const skillById = buildSkillLookup(content);
  for (const skillId of unit.skillIds) {
    if (skillId === 'probe_weakness') {
      return true;
    }
    if (skillById !== null && skillDefAppliesWeakness(skillById.get(skillId))) {
      return true;
    }
  }
  return false;
}

/**
 * Pure helper that checks whether the active ally currently lacks an immediately usable
 * weakness-applying skill and, if so, finds the first living bench ally that can apply
 * weakness (preferring bench allies with an immediately castable active weakness skill).
 */
export function findWeaknessBenchAlly(
  state: RunState,
  snapshot: UiViewModel,
  content?: ContentPack,
): WeaknessBenchAllyHint | null {
  const members = state.party?.members;
  if (!Array.isArray(members) || members.length === 0) {
    return null;
  }

  const activeIndex = state.party.activeIndex;
  const activeMember = members[activeIndex];
  const primaryFoe = resolvePrimaryLivingFoe(state.battle);
  const skillById = buildSkillLookup(content);

  const activeView =
    activeMember !== undefined ? findPartyUnitView(snapshot, activeMember, activeIndex) : undefined;
  const activeWeaknessSkills = resolveActiveWeaknessSkillsForUnit(
    activeMember,
    activeView,
    state.battle,
    primaryFoe,
    skillById,
  );
  if (activeWeaknessSkills.some((sk) => sk.castable)) {
    return null;
  }

  let fallbackBench: WeaknessBenchAllyHint | null = null;
  for (let idx = 0; idx < members.length; idx += 1) {
    if (idx === activeIndex) {
      continue;
    }
    const member = members[idx];
    if (!member || !Number.isFinite(member.hp) || member.hp <= 0) {
      continue;
    }
    const memberView = findPartyUnitView(snapshot, member, idx);
    const benchWeaknessSkills = resolveActiveWeaknessSkillsForUnit(
      member,
      memberView,
      state.battle,
      primaryFoe,
      skillById,
    );
    if (benchWeaknessSkills.length === 0) {
      continue;
    }

    const displayName =
      memberView?.name ??
      content?.species.find((s) => s.id === member.speciesId)?.name ??
      member.speciesId;
    const castableSkill = benchWeaknessSkills.find((sk) => sk.castable);
    if (castableSkill !== undefined) {
      return {
        slotNumber: idx + 1,
        name: displayName,
        skillName: castableSkill.skillName,
      };
    }

    if (fallbackBench === null && activeWeaknessSkills.length === 0) {
      fallbackBench = {
        slotNumber: idx + 1,
        name: displayName,
        skillName: benchWeaknessSkills[0]!.skillName,
      };
    }
  }

  return fallbackBench;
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
  content?: ContentPack,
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
    const primaryFoe = resolvePrimaryLivingFoe(state.battle);
    if (primaryFoe === undefined) {
      return null;
    }

    if (snapshot.battle?.binding?.conditionMet === false) {
      return {
        mode: 'battle_attack',
        stepTag: '首战指引 · 2/2',
        text: '此兽有稀有结契条件：先达成左侧条件并用挂弱技叠高虚弱（每层 +8%），再按 [P] 结契。',
        highlightAction: 'skill0',
      };
    }

    const chancePct = snapshot.battle?.binding?.chancePct ?? 0;
    const isUntouched = primaryFoe.hp === primaryFoe.maxHp;

    if (primaryFoe.weakness === 0 && (isUntouched || chancePct < 40)) {
      const bench = findWeaknessBenchAlly(state, snapshot, content);
      const members = state.party?.members ?? [];
      const activeMember = members[state.party.activeIndex];
      const activeView =
        activeMember !== undefined
          ? findPartyUnitView(snapshot, activeMember, state.party.activeIndex)
          : undefined;
      const skillById = buildSkillLookup(content);
      const activeWeaknessSkills = resolveActiveWeaknessSkillsForUnit(
        activeMember,
        activeView,
        state.battle,
        primaryFoe,
        skillById,
      );

      if (bench !== null) {
        const text = isUntouched
          ? `先按 [J] 出招（双敌按 [Tab] 切目标），或按 [${bench.slotNumber}] 切出「${bench.name}」施放「${bench.skillName}」叠高虚弱（每层 +8% 结契率），再按 [P] 结契！`
          : activeWeaknessSkills.length === 0
            ? `当前主战无挂弱技：按 [${bench.slotNumber}] 切出「${bench.name}」施放「${bench.skillName}」叠高虚弱（每层 +8% 结契率），再按 [P] 结契！`
            : `当前主战暂无可用挂弱技：按 [${bench.slotNumber}] 切出「${bench.name}」施放「${bench.skillName}」叠高虚弱（每层 +8% 结契率），再按 [P] 结契！`;
        return {
          mode: 'battle_attack',
          stepTag: '首战指引 · 2/2',
          text,
          highlightAction: 'skill0',
        };
      }

      const activeCastable = activeWeaknessSkills.find((sk) => sk.castable);
      if (activeCastable !== undefined) {
        const text = isUntouched
          ? `先按 [${activeCastable.keyHint}] 施放「${activeCastable.skillName}」叠高虚弱（双敌按 [Tab] 切目标，每层 +8% 结契率），再按 [P] 结契！`
          : `按 [${activeCastable.keyHint}] 施放「${activeCastable.skillName}」叠高虚弱（每层 +8% 结契率），再按 [P] 结契！`;
        return {
          mode: 'battle_attack',
          stepTag: '首战指引 · 2/2',
          text,
          highlightAction: 'skill0',
        };
      }

      const activeGated = activeWeaknessSkills[0];
      if (activeGated !== undefined) {
        const text = isUntouched
          ? `先按 [J] 出招蓄能（双敌按 [Tab] 切目标），蓄满后施放「${activeGated.skillName}」或借遗物叠高虚弱（每层 +8% 结契率），再按 [P] 结契！`
          : `敌兽尚无虚弱：先按 [J] 蓄能施放「${activeGated.skillName}」或借遗物叠高虚弱（每层 +8% 结契率），再按 [P] 结契！`;
        return {
          mode: 'battle_attack',
          stepTag: '首战指引 · 2/2',
          text,
          highlightAction: 'skill0',
        };
      }

      return {
        mode: 'battle_attack',
        stepTag: '首战指引 · 2/2',
        text: isUntouched
          ? '先按 [J] 出招压制（双敌按 [Tab] 切目标）；借助挂弱技或破盾遗物叠高虚弱（每层 +8% 结契率）后，再按 [P] 结契入谱！'
          : '敌兽尚无虚弱（结契率偏低）：先借挂弱技或破盾遗物叠高虚弱（每层 +8% 结契率），再按 [P] 结契入谱！',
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

/**
 * Smooth easeOutQuint interpolation for single-tile dungeon step glides.
 * Instantly snaps to `to` when `reducedMotion` is enabled or elapsed >= duration.
 */
export function interpolateStepGlide(
  from: Point2D,
  to: Point2D,
  elapsedSec: number,
  durationSec: number,
  reducedMotion: boolean,
  mode: 'ease' | 'linear' = 'ease',
): Point2D {
  if (
    reducedMotion ||
    !Number.isFinite(elapsedSec) ||
    !Number.isFinite(durationSec) ||
    durationSec <= 0 ||
    elapsedSec >= durationSec
  ) {
    return to;
  }
  const t = Math.max(0, Math.min(1, elapsedSec / durationSec));
  if (mode === 'linear') {
    return {
      x: from.x + (to.x - from.x) * t,
      y: from.y + (to.y - from.y) * t,
    };
  }
  const inv = 1 - t;
  const inv2 = inv * inv;
  const eased = 1 - inv2 * inv2 * inv;
  return {
    x: from.x + (to.x - from.x) * eased,
    y: from.y + (to.y - from.y) * eased,
  };
}

/**
 * Computes a short damped tactile bump offset (px) when bumping into a dungeon wall.
 * Returns `{ x: 0, y: 0 }` when `reducedMotion` is enabled or elapsed is out of bounds.
 */
export function computeWallBumpOffset(
  dirX: number,
  dirY: number,
  elapsedSec: number,
  durationSec: number,
  reducedMotion: boolean,
  amplitudePx = 6,
): Point2D {
  if (
    reducedMotion ||
    !Number.isFinite(dirX) ||
    !Number.isFinite(dirY) ||
    !Number.isFinite(elapsedSec) ||
    !Number.isFinite(durationSec) ||
    durationSec <= 0 ||
    elapsedSec <= 0 ||
    elapsedSec >= durationSec
  ) {
    return { x: 0, y: 0 };
  }
  const t = Math.max(0, Math.min(1, elapsedSec / durationSec));
  const env = Math.sin(t * Math.PI) * (1 - t * 0.3);
  const mag = amplitudePx * env;
  return {
    x: dirX * mag,
    y: dirY * mag,
  };
}

/**
 * Exponentially eases a trailing damage bar down toward `target` HP after hits.
 * Snaps immediately on heals, target changes, or when `reducedMotion` is enabled.
 */
export function stepTrailingBarValue(
  displayed: number,
  target: number,
  dtSec: number,
  reducedMotion: boolean,
): number {
  const safeTarget = Number.isFinite(target) ? Math.max(0, target) : 0;
  if (
    reducedMotion ||
    !Number.isFinite(displayed) ||
    displayed <= safeTarget ||
    !Number.isFinite(dtSec) ||
    dtSec <= 0
  ) {
    return safeTarget;
  }
  const factor = 1 - Math.exp(-dtSec * 10.5);
  const next = displayed + (safeTarget - displayed) * factor;
  return Math.abs(next - safeTarget) < 0.35 ? safeTarget : next;
}

/**
 * Resolves the `targetIndex` sent in a `use_skill` input.
 * When the player has NOT manually tabbed/clicked a target and casts a `rowTarget === 'back'`
 * skill, omits `targetIndex` (`undefined`) so `src/sim` automatically snipes the back foe.
 */
export function resolveSkillDispatchTargetIndex(input: {
  readonly skillRowTarget?: 'front' | 'back';
  readonly selectedTargetIndex: number;
  readonly hasManualTargetSelection: boolean;
}): number | undefined {
  if (!input.hasManualTargetSelection && input.skillRowTarget === 'back') {
    return undefined;
  }
  return input.selectedTargetIndex;
}

const BATTLE_OUTRO_BLOCKED_KEY_CODES: ReadonlySet<string> = new Set([
  'Space',
  'Enter',
  'KeyJ',
  'KeyK',
  'KeyL',
  'KeyP',
  'KeyF',
  'Tab',
  'KeyQ',
]);

/**
 * Identifies battle-overlapping keys that must be swallowed while the post-battle
 * victory/pact outro is active so rapid taps on a killing blow never cancel the outro
 * or leak explore `wait`/`interact`/`flee` commands into `step()`.
 */
export function isBattleOutroBlockedKey(code: string): boolean {
  return BATTLE_OUTRO_BLOCKED_KEY_CODES.has(code);
}

export interface PactReplaceTriggerInput {
  readonly isPreview: boolean;
  readonly phase: RunState['phase'];
  readonly partySize: number;
  readonly partyMaxSize?: number;
  readonly hasLivingActiveMember: boolean;
  readonly hasLivingEnemy: boolean;
  readonly pactConditionMet: boolean;
  readonly pactAttempts: number;
  readonly maxPactAttempts: number;
}

/**
 * Determines whether pressing `[P]` / clicking `[P] 结契` should open the full-party
 * replacement slot picker modal instead of dispatching `attempt_pact` immediately.
 */
export function shouldOpenPactReplaceModal(input: PactReplaceTriggerInput): boolean {
  const cap = input.partyMaxSize ?? 3;
  return (
    !input.isPreview &&
    input.phase === 'battle' &&
    input.partySize >= cap &&
    input.hasLivingActiveMember &&
    input.hasLivingEnemy &&
    input.pactConditionMet &&
    input.pactAttempts < input.maxPactAttempts
  );
}

export interface PactReplaceSlotCandidate {
  readonly speciesId: string;
  readonly hp: number;
  readonly maxHp: number;
}

function resolveRarityRank(rarity: Rarity | undefined): number {
  if (rarity === 'boss') return 4;
  if (rarity === 'rare') return 3;
  if (rarity === 'uncommon') return 2;
  return 1;
}

/**
 * Read-only presentation mirror of the engine's default full-party replacement slot priority:
 * first fainted slot, else weakest bench slot (lowest rarity, then lowest HP ratio, then higher slot index).
 * Never recommends a living active combatant.
 */
export function resolveRecommendedPactReplaceSlot(
  members: readonly PactReplaceSlotCandidate[],
  activeIndex: number,
  rarityBySpecies?: ReadonlyMap<string, Rarity>,
): number {
  const firstFaintedIdx = members.findIndex((member) => member.hp <= 0);
  if (firstFaintedIdx !== -1) {
    return firstFaintedIdx;
  }

  let weakestBenchIdx = -1;
  let weakestRank = Number.MAX_SAFE_INTEGER;
  let weakestHpRatioBp = Number.MAX_SAFE_INTEGER;

  for (let idx = 0; idx < members.length; idx += 1) {
    if (idx === activeIndex) {
      continue;
    }
    const member = members[idx];
    if (member === undefined) {
      continue;
    }
    const rank = resolveRarityRank(rarityBySpecies?.get(member.speciesId));
    const safeMaxHp = Math.max(1, Math.floor(member.maxHp));
    const safeHp = Math.max(0, Math.floor(member.hp));
    const hpRatioBp = Math.floor((safeHp * 10000) / safeMaxHp);

    const isLowerPriority =
      weakestBenchIdx === -1 ||
      rank < weakestRank ||
      (rank === weakestRank && hpRatioBp < weakestHpRatioBp) ||
      (rank === weakestRank && hpRatioBp === weakestHpRatioBp && idx > weakestBenchIdx);
    if (isLowerPriority) {
      weakestBenchIdx = idx;
      weakestRank = rank;
      weakestHpRatioBp = hpRatioBp;
    }
  }

  return weakestBenchIdx;
}

export interface BackRowSnipeTargetInput {
  readonly enemies: ReadonlyArray<{ readonly hp: number; readonly row: 'front' | 'back' }>;
  readonly primarySkillRowTarget?: 'front' | 'back' | undefined;
  readonly hasManualTargetSelection: boolean;
  readonly selectedTargetIndex?: number;
}

/**
 * Returns the back-row enemy index automatically targeted by the active creature's default `[J]`
 * skill ONLY when `!hasManualTargetSelection`, `enemies.length >= 2`, at least two enemies are
 * living with a living back-row enemy, and the primary `[J]` skill has `rowTarget === 'back'`.
 * Returns `null` when manually targeted, front-row/neutral `[J]`, solo enemy, or back enemy fainted.
 */
export function resolveBackRowSnipeTargetIndex(
  input: BackRowSnipeTargetInput,
): number | null {
  if (input.hasManualTargetSelection || input.primarySkillRowTarget !== 'back') {
    return null;
  }
  if (input.enemies.length < 2) {
    return null;
  }
  let livingCount = 0;
  let backIdx = -1;
  for (let i = 0; i < input.enemies.length; i += 1) {
    const foe = input.enemies[i];
    if (foe !== undefined && foe.hp > 0) {
      livingCount += 1;
      if (backIdx === -1 && foe.row === 'back') {
        backIdx = i;
      }
    }
  }
  if (livingCount < 2 || backIdx === -1) {
    return null;
  }
  if (input.selectedTargetIndex !== undefined && backIdx === input.selectedTargetIndex) {
    return null;
  }
  return backIdx;
}

export interface BackFoeMiniToken {
  readonly text: string;
  readonly color: string;
}

/**
 * Builds the compact status/bond token row for a back-row foe mini-plate (max 3 slots,
 * with `+N` overflow). Prepends `bondStatusBadge` so X-P2-1 per-enemy bond progress stays
 * visible ahead of secondary statuses and skips redundant `弱N` when already shown by `弱x/y`.
 */
export function buildBackFoeMiniTokens(
  foe: Pick<UnitView, 'weakness' | 'statuses' | 'bondStatusBadge'>,
): readonly BackFoeMiniToken[] {
  const allTokens: BackFoeMiniToken[] = [];
  const bondBadge = foe.bondStatusBadge;
  const bondLabel =
    bondBadge && bondBadge.label.trim().length > 0 ? bondBadge.label.trim() : null;
  if (bondLabel !== null && bondBadge) {
    allTokens.push({
      text: bondLabel,
      color: bondBadge.met ? PALETTE.allyTeal : PALETTE.amberPrimary,
    });
  }

  const safeWeak = Number.isFinite(foe.weakness) ? Math.max(0, Math.floor(foe.weakness)) : 0;
  if (safeWeak > 0 && !(bondLabel !== null && bondLabel.startsWith('弱'))) {
    allTokens.push({ text: `弱${safeWeak}`, color: PALETTE.weaknessViolet });
  }

  for (const st of foe.statuses ?? []) {
    if (
      st.shortLabel.trim().length === 0 ||
      !Number.isFinite(st.stacks) ||
      Math.floor(st.stacks) <= 0
    ) {
      continue;
    }
    const stStacks = Math.floor(st.stacks);
    const stSuffix = st.id === 'seal' && stStacks >= 3 ? '↓' : '';
    allTokens.push({
      text: `${st.shortLabel.trim()}${stStacks}${stSuffix}`,
      color:
        st.tone === 'corrode'
          ? PALETTE.clanCorrode
          : st.tone === 'seal'
            ? PALETTE.amberBright
            : st.tone === 'echo'
              ? PALETTE.clanEcho
              : st.tone === 'ember'
                ? PALETTE.clanEmber
                : PALETTE.dangerCoral,
    });
  }

  if (allTokens.length > 3) {
    return [
      ...allTokens.slice(0, 2),
      { text: `+${allTokens.length - 2}`, color: PALETTE.textSecondary },
    ];
  }
  return allTokens;
}

/**
 * Fits already-capped back-row mini-plate tokens into `maxWidth` pixels, replacing any
 * overflowing trailing tokens with an explicit `+N` indicator rather than dropping them silently.
 */
export function fitBackFoeMiniTokens(
  tokens: readonly BackFoeMiniToken[],
  widths: readonly number[],
  maxWidth: number,
  gapPx: number,
  overflowBadgeWidthPx = 24,
): readonly BackFoeMiniToken[] {
  if (tokens.length <= 1 || !Number.isFinite(maxWidth) || maxWidth <= 0) {
    return tokens;
  }
  const totalW =
    widths.reduce((sum, w) => sum + (Number.isFinite(w) ? Math.max(0, w) : 0), 0) +
    gapPx * Math.max(0, tokens.length - 1);
  if (totalW <= maxWidth) {
    return tokens;
  }

  // Keep as many leading tokens as fit alongside a trailing `+N` overflow badge (always keep token 0).
  const kept: BackFoeMiniToken[] = [];
  let usedW = 0;
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (!tok) continue;
    const w = Number.isFinite(widths[i]) ? Math.max(0, widths[i]!) : 0;
    const remainingAfter = tokens.length - 1 - i;
    const neededWithOverflow =
      usedW + (kept.length > 0 ? gapPx : 0) + w + (remainingAfter > 0 ? gapPx + overflowBadgeWidthPx : 0);
    if (i === 0 || neededWithOverflow <= maxWidth) {
      usedW += (kept.length > 0 ? gapPx : 0) + w;
      kept.push(tok);
    } else {
      break;
    }
  }

  const droppedCount = tokens.length - kept.length;
  if (droppedCount <= 0) {
    return kept;
  }
  // If the last token was already `+K`, merge counts cleanly into `+(K + droppedCount - 1)`
  const lastRaw = tokens[tokens.length - 1];
  const existingPlus = lastRaw && /^\+(\d+)$/.exec(lastRaw.text);
  const totalOverflow = existingPlus ? Number(existingPlus[1]) + (droppedCount - 1) : droppedCount;
  return [...kept, { text: `+${totalOverflow}`, color: PALETTE.textSecondary }];
}

/**
 * Terminal resting pose for defeated units matching the end of `defeat_fade` in `vfx.ts`,
 * preventing fallen combatants from popping back upright after the collapse tween completes.
 */
export const FAINTED_RESTING_POSE = Object.freeze({
  offsetY: 27,
  scaleX: 0.86,
  scaleY: 0.68,
  alpha: 0.22,
});

/**
 * Aligns battle SFX cue delay (seconds) with staggered `motionDelayMs`, adding a small
 * 55ms intra-beat micro-stagger only for repeated `hit-light` cues within the same beat.
 */
export function computeBattleAudioDelaySec(
  motionDelayMs: number,
  mappedCue: string | null,
  hitLightIntraBeatIdx: number,
): number | undefined {
  const baseSec =
    Number.isFinite(motionDelayMs) && motionDelayMs > 0 ? motionDelayMs / 1000 : 0;
  const microSec =
    mappedCue === 'hit-light' && hitLightIntraBeatIdx > 0
      ? Math.min(0.33, hitLightIntraBeatIdx * 0.055)
      : 0;
  const totalSec = baseSec + microSec;
  return totalSec > 0 ? totalSec : undefined;
}
