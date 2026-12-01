import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { createRun, type RunState, type SimEvent } from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

function readWorkspaceFile(relPath: string): string {
  return fs.readFileSync(path.resolve(import.meta.dirname, '..', relPath), 'utf8');
}

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function extractBalancedBlock(css: string, headerPattern: RegExp): string {
  const m = headerPattern.exec(css);
  if (!m) return '';
  const openBrace = css.indexOf('{', m.index);
  if (openBrace < 0) return '';
  let depth = 0;
  for (let i = openBrace; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(openBrace + 1, i);
    }
  }
  return '';
}

function extractAllRuleBlocks(scopeCss: string, exactSelector: string): string[] {
  const escaped = exactSelector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?:^|[}\\n])\\s*${escaped}\\s*\\{([^}]*)\\}`, 'g');
  const out: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(scopeCss)) !== null) {
    out.push(match[1] ?? '');
  }
  return out;
}

describe('R58 Audit 857adec9 & 16781 Minimap Single-Row Regression Fixes (RED -> GREEN)', () => {
  it('[P2-1] gates sanctuary, vault, altar, elite_trial, trap_triggered & matching action_ignored whispers strictly on mode === true', () => {
    const base = createRun(20261202, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
    });

    const cases: ReadonlyArray<{
      readonly label: string;
      readonly modeKey:
        | 'sanctuaryMode'
        | 'vaultMode'
        | 'altarMode'
        | 'eliteTrialMode'
        | 'trapMode';
      readonly event: SimEvent;
    }> = [
      {
        label: 'sanctuary_entered',
        modeKey: 'sanctuaryMode',
        event: { type: 'sanctuary_entered', sanctuaryId: 's1', pos: { x: 2, y: 2 } },
      },
      {
        label: 'sanctuary_resolved',
        modeKey: 'sanctuaryMode',
        event: {
          type: 'sanctuary_resolved',
          sanctuaryId: 's1',
          choice: 'leave',
          hostilityDelta: 0,
        },
      },
      {
        label: 'vault_entered',
        modeKey: 'vaultMode',
        event: { type: 'vault_entered', vaultId: 'v1', pos: { x: 3, y: 2 }, alertRadius: 4 },
      },
      {
        label: 'vault_resolved',
        modeKey: 'vaultMode',
        event: {
          type: 'vault_resolved',
          vaultId: 'v1',
          choice: 'leave',
          hostilityDelta: 0,
          alertedEncounterIds: [],
        },
      },
      {
        label: 'altar_entered',
        modeKey: 'altarMode',
        event: {
          type: 'altar_entered',
          altarId: 'a1',
          kind: 'vitality_pact',
          pos: { x: 3, y: 2 },
          hpCostPct: 20,
        },
      },
      {
        label: 'altar_resolved',
        modeKey: 'altarMode',
        event: {
          type: 'altar_resolved',
          altarId: 'a1',
          kind: 'vitality_pact',
          choice: 'leave',
          effect: 'left',
          hpSacrificed: 0,
        },
      },
      {
        label: 'elite_trial_entered',
        modeKey: 'eliteTrialMode',
        event: {
          type: 'elite_trial_entered',
          eliteTrialId: 'e1',
          kind: 'iron_gauntlet',
          rewardKind: 'rare_relic',
          pos: { x: 4, y: 2 },
        },
      },
      {
        label: 'elite_trial_resolved',
        modeKey: 'eliteTrialMode',
        event: {
          type: 'elite_trial_resolved',
          eliteTrialId: 'e1',
          kind: 'iron_gauntlet',
          rewardKind: 'rare_relic',
          choice: 'leave',
        },
      },
      {
        label: 'trap_triggered',
        modeKey: 'trapMode',
        event: {
          type: 'trap_triggered',
          trapId: 't1',
          kind: 'spike_plate',
          pos: { x: 2, y: 3 },
          actorUid: base.party.members[0]!.uid,
          damage: 8,
          chargeGained: 1,
          hostilityDelta: 4,
        },
      },
      {
        label: 'action_ignored sanctuary_choice_pending',
        modeKey: 'sanctuaryMode',
        event: { type: 'action_ignored', inputType: 'wait', reason: 'sanctuary_choice_pending' },
      },
      {
        label: 'action_ignored vault_choice_pending',
        modeKey: 'vaultMode',
        event: { type: 'action_ignored', inputType: 'wait', reason: 'vault_choice_pending' },
      },
      {
        label: 'action_ignored altar_choice_pending',
        modeKey: 'altarMode',
        event: { type: 'action_ignored', inputType: 'wait', reason: 'altar_choice_pending' },
      },
      {
        label: 'action_ignored pending_elite_trial_choice',
        modeKey: 'eliteTrialMode',
        event: { type: 'action_ignored', inputType: 'wait', reason: 'pending_elite_trial_choice' },
      },
      {
        label: 'action_ignored cannot_flee_elite_trial',
        modeKey: 'eliteTrialMode',
        event: { type: 'action_ignored', inputType: 'flee', reason: 'cannot_flee_elite_trial' },
      },
    ];

    for (const tc of cases) {
      // 1. Mode omitted (undefined) -> MUST suppress ghost whisper (null)
      const omittedState: RunState = { ...base, tick: 7, lastEvents: [tc.event] };
      const omittedVm = projectRunStateToViewModel(omittedState, { content: CONTENT_PACK });
      expect(omittedVm.latestEventLine, `${tc.label} leaked when mode omitted`).toBeNull();

      // 2. Mode explicitly false -> MUST suppress ghost whisper (null)
      const disabledState: RunState = {
        ...base,
        tick: 7,
        [tc.modeKey]: false,
        lastEvents: [tc.event],
      };
      const disabledVm = projectRunStateToViewModel(disabledState, { content: CONTENT_PACK });
      expect(disabledVm.latestEventLine, `${tc.label} leaked when mode false`).toBeNull();

      // 3. Mode explicitly true -> MUST emit real whisper
      const enabledState: RunState = {
        ...base,
        tick: 7,
        [tc.modeKey]: true,
        lastEvents: [tc.event],
      };
      const enabledVm = projectRunStateToViewModel(enabledState, { content: CONTENT_PACK });
      expect(enabledVm.latestEventLine, `${tc.label} missing when mode true`).toBeTruthy();
    }
  });

  it('[P2-2] resets .nc-altar-option > .nc-altar-downside margin-bottom: 0 inside @supports (grid-template-rows: subgrid) so row 4 stretches flush', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));
    const subgridBlock = extractBalancedBlock(
      css,
      /@supports\s*\(\s*grid-template-rows:\s*subgrid\s*\)/,
    );
    expect(subgridBlock.length).toBeGreaterThan(0);
    expect(subgridBlock).toMatch(
      /\.nc-altar-option\s*>\s*\.nc-altar-downside\s*\{[^}]*margin-bottom:\s*0\b/,
    );
  });

  it('[P2-3 & 16781 Minimap Single-Row] keeps default 4 Floor-1 chips on 1 row at 720p & 1080p and prevents 720p open explore .nc-relic-popover overlap', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));

    // 1. At @media (max-height: 780px): telemetry margin-top <= 2px, compact chip padding keeps 4 Floor-1 chips on 1 row,
    //    and open explore .nc-relic-popover max-height <= 196px clears 7-8 chips without vertical overlap
    const block780 = extractBalancedBlock(css, /@media\s*\(\s*max-height:\s*780px\s*\)/);
    expect(block780.length).toBeGreaterThan(0);

    const tel780Rules = extractAllRuleBlocks(block780, '.nc-floor-telemetry');
    const lastTel780 = tel780Rules[tel780Rules.length - 1] ?? '';
    const gap780 = Number.parseInt(/gap:\s*(\d+)px/.exec(lastTel780)?.[1] ?? '99', 10);
    const marginTop780 = Number.parseInt(/margin-top:\s*(\d+)px/.exec(lastTel780)?.[1] ?? '99', 10);
    expect(gap780).toBeLessThanOrEqual(2);
    expect(marginTop780).toBeLessThanOrEqual(2);

    const chip780Rules = extractAllRuleBlocks(block780, '.nc-floor-telemetry > .nc-floor-chip');
    const lastChip780 = chip780Rules[chip780Rules.length - 1] ?? '';
    const padMatch780 = /padding:\s*(\d+)(?:px)?\s+(\d+)px/.exec(lastChip780);
    expect(padMatch780).not.toBeNull();
    const padV780 = Number.parseInt(padMatch780![1]!, 10);
    const padH780 = Number.parseInt(padMatch780![2]!, 10);
    expect(padV780).toBe(0);
    expect(padH780).toBeLessThanOrEqual(2);
    expect(lastChip780).toMatch(/letter-spacing:\s*-0\.03em/);

    // Geometry proof at 1280x720 (inner width 190px): 探索11% + 异兽4 + 石阶·未寻 + 夜灯 <= 190px on 1 single row!
    const chrome720 = padH780 * 2 + 2;
    const row720 =
      (2 * 12 + 3 * 7.5 + chrome720) +
      (2 * 12 + 1 * 7.5 + chrome720) +
      (4 * 12 + 10 + chrome720) +
      (2 * 12 + chrome720) +
      3 * gap780;
    expect(row720).toBeLessThanOrEqual(190);

    const popRules780 = extractAllRuleBlocks(
      block780,
      '.nc-binding-bar[hidden] + .nc-bottom-dock .nc-relic-popover',
    );
    const lastPop780 = popRules780[popRules780.length - 1] ?? '';
    const popMaxH780 = Number.parseInt(/max-height:\s*(\d+)px/.exec(lastPop780)?.[1] ?? '999', 10);
    expect(popMaxH780).toBeLessThanOrEqual(196);

    // 2. At @media (min-width: 1680px) and (min-height: 940px): 4 default Floor-1 chips fit on 1 row inside 214px inner width
    const block1080 = extractBalancedBlock(
      css,
      /@media\s*\(\s*min-width:\s*1680px\s*\)\s*and\s*\(\s*min-height:\s*940px\s*\)/,
    );
    const chip1080Rules = extractAllRuleBlocks(block1080, '.nc-floor-telemetry > .nc-floor-chip');
    const lastChip1080 = chip1080Rules[chip1080Rules.length - 1] ?? '';
    const padMatch1080 = /padding:\s*(\d+)px\s+(\d+)px/.exec(lastChip1080);
    expect(padMatch1080).not.toBeNull();
    const padH1080 = Number.parseInt(padMatch1080![2]!, 10);
    expect(padH1080).toBeLessThanOrEqual(4);

    // Geometry proof at 1920x1080 (inner width 214px): 探索11% + 异兽4 + 石阶·未寻 + 夜灯 <= 214px on 1 row!
    const chrome1080 = padH1080 * 2 + 2;
    const row1080 =
      (2 * 12 + 3 * 7.5 + chrome1080) +
      (2 * 12 + 1 * 7.5 + chrome1080) +
      (4 * 12 + 10 + chrome1080) +
      (2 * 12 + chrome1080) +
      3 * 3;
    expect(row1080).toBeLessThanOrEqual(214);

    // Geometry proof at 1280x720: 3-row dense telemetry (292 + 3*20 + 2*3 + 2 + 4 = 364px) clears 196px popover top (720 - 12 - 116 - 5 - 196 = 391px)!
    const minimapBottom720 = 292 + 3 * 20 + 2 * 3 + marginTop780 + 4;
    const popoverTop720 = 720 - 12 - 116 - 5 - popMaxH780;
    expect(popoverTop720 - minimapBottom720).toBeGreaterThanOrEqual(16);
  });
});
