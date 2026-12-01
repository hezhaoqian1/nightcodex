import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { createRun } from '../src/sim/index';
import {
  BENCH_PROFILES,
  BOSS_CASES,
  formatBossBenchMarkdown,
  parseCliArgs,
  runBossBenchmark,
  summarizeBossBenchRows,
  type BenchProfileId,
  type BossCaseId,
} from '../tools/balance/boss-bench';

const HEX8_RE = /^[0-9a-f]{8}$/;

describe('Headless boss benchmark (tools/balance/boss-bench.ts)', { timeout: 20_000 }, () => {
  it('produces bit-identical reportHash and rowStateHash across repeated f3_abyss runs', () => {
    const reportA = runBossBenchmark({ runs: 2, seed: 20001, bossIds: ['f3_abyss'] });
    const reportB = runBossBenchmark({ runs: 2, seed: 20001, bossIds: ['f3_abyss'] });

    expect(reportA.reportHash).toMatch(HEX8_RE);
    expect(reportA.reportHash).toBe(reportB.reportHash);
    expect(reportA.rows).toEqual(reportB.rows);
    expect(reportA.summary).toEqual(reportB.summary);
    expect(reportA.rows).toHaveLength(BENCH_PROFILES.length);
    for (const row of reportA.rows) {
      expect(row.rowStateHash).toMatch(HEX8_RE);
      expect(row.wins + row.losses + row.timeouts).toBe(row.fights);
    }
    expect(summarizeBossBenchRows(reportA.rows)).toEqual(reportA.summary);
  });

  it('exercises f3_abyss, f3_kiln & f3_fume Phase 2, telegraphs/interrupts ultimates, and rewards counter play', () => {
    const report = runBossBenchmark({ runs: 2, seed: 20001, bossIds: ['f3_abyss', 'f3_kiln', 'f3_fume'] });
    const get = (bossId: BossCaseId, profile: BenchProfileId) =>
      report.rows.find((r) => r.bossId === bossId && r.profile === profile);
    const aBlind = get('f3_abyss', 'blind'), aTyp = get('f3_abyss', 'typical'), aCnt = get('f3_abyss', 'counter');
    const kBlind = get('f3_kiln', 'blind'), kTyp = get('f3_kiln', 'typical'), kCnt = get('f3_kiln', 'counter');
    const fBlind = get('f3_fume', 'blind'), fTyp = get('f3_fume', 'typical'), fCnt = get('f3_fume', 'counter');

    expect(aBlind && aTyp && aCnt && kBlind && kTyp && kCnt && fBlind && fTyp && fCnt).toBeTruthy();
    if (!aBlind || !aTyp || !aCnt || !kBlind || !kTyp || !kCnt || !fBlind || !fTyp || !fCnt) return;

    // f3_abyss: Phase 2 + genuine shield-break counterplay (honest blind/typical cannot sweep) & counter 100% win.
    expect(aCnt.phase2Rate).toBe(1);
    expect(aTyp.phase2Rate).toBe(1);
    expect(aCnt.ultimatesTelegraphed).toBeGreaterThan(0);
    expect(aCnt.ultimatesInterrupted).toBeGreaterThan(0);
    expect(aBlind.interruptRate).toBeLessThan(1);
    expect(aCnt.winRate).toBe(1);
    expect(aCnt.interruptRate).toBe(1);
    expect(aCnt.winRate).toBeGreaterThan(aBlind.winRate);
    expect(aCnt.winRate).toBeGreaterThan(aTyp.winRate);
    expect(aCnt.avgPartyFainted).toBeLessThan(aBlind.avgPartyFainted);

    // f3_kiln: honest blind & typical lose 0%, counter interrupts Phase 2 telegraph and wins 100%.
    expect(kCnt.phase2Rate).toBe(1);
    expect(kCnt.ultimatesTelegraphed).toBeGreaterThan(0);
    expect(kCnt.ultimatesInterrupted).toBeGreaterThan(0);
    expect(kTyp.ultimatesTelegraphed).toBeGreaterThan(0);
    expect(kTyp.ultimatesUnleashed).toBeGreaterThan(0);
    expect(kCnt.winRate).toBe(1);
    expect(kCnt.winRate).toBeGreaterThan(kBlind.winRate);
    expect(kCnt.winRate).toBeGreaterThan(kTyp.winRate);
    expect(kCnt.avgPartyFainted).toBeLessThan(kBlind.avgPartyFainted);

    // f3_fume: Phase 2 + backline snipe/AoE blight punish blind & typical (0% win), while counter interrupts 100% and wins 100%.
    expect(fCnt.phase2Rate).toBe(1);
    expect(fCnt.ultimatesTelegraphed).toBeGreaterThan(0);
    expect(fCnt.ultimatesInterrupted).toBeGreaterThan(0);
    expect(fCnt.ultimatesUnleashed).toBe(0);
    expect(fTyp.ultimatesUnleashed).toBeGreaterThan(0);
    expect(fCnt.winRate).toBe(1);
    expect(fCnt.winRate).toBeGreaterThan(fBlind.winRate);
    expect(fCnt.winRate).toBeGreaterThan(fTyp.winRate);
    expect(fCnt.avgPartyFainted).toBeLessThan(fBlind.avgPartyFainted);
    expect(fCnt.avgPartyDamage).toBeLessThan(fBlind.avgPartyDamage);

    // Also verify browser-default relicSynergyMode: true preserves 0% blind/typical vs 100% counter parity!
    const synReport = runBossBenchmark({
      runs: 2,
      seed: 20001,
      bossIds: ['f3_abyss', 'f3_kiln', 'f3_fume'],
      relicSynergyMode: true,
    });
    for (const bossId of ['f3_abyss', 'f3_kiln', 'f3_fume'] as const) {
      expect(synReport.rows.find((r) => r.bossId === bossId && r.profile === 'blind')?.winRate).toBe(0);
      expect(synReport.rows.find((r) => r.bossId === bossId && r.profile === 'typical')?.winRate).toBe(0);
      expect(synReport.rows.find((r) => r.bossId === bossId && r.profile === 'counter')?.winRate).toBe(1);
    }
  });

  it('renders a clean Markdown benchmark table via formatBossBenchMarkdown', () => {
    const report = runBossBenchmark({ runs: 2, seed: 20001, bossIds: ['f3_abyss'] });
    const md = formatBossBenchMarkdown(report);
    const lines = md.split('\n');

    expect(lines[0]).toContain('# Nightcodex Boss Benchmark');
    expect(lines[0]).toContain(`seed=20001`);
    expect(lines[0]).toContain(`runs=2`);
    expect(lines[0]).toContain(`hash=${report.reportHash}`);
    expect(md).toContain('| Boss | Floor | Profile | WinRate | W/L/T | AvgTurns | AvgDmg | AvgFaint | P2% | P3% | Ult(T/I/U) | IntRate |');
    expect(md).toContain('| --- | ---: | --- | ---: | :---: | ---: | ---: | ---: | ---: | ---: | :---: | ---: |');
    expect(md).toContain('| f3_abyss | F3 | blind |');
    expect(md).toContain('| f3_abyss | F3 | typical |');
    expect(md).toContain('| f3_abyss | F3 | counter |');
    expect(lines[lines.length - 1]).toMatch(/^Summary: fights=6 \(F5=0\), winRate=/);
  });

  it('applies every configured boss case counter party & relics cleanly through createRun and rejects invalid options', () => {
    const speciesIds = new Set(CONTENT_PACK.species.map((s) => s.id));
    for (const c of BOSS_CASES) {
      expect(speciesIds.has(c.leadSpeciesId)).toBe(true);
      for (const sp of c.counterParty) expect(speciesIds.has(sp)).toBe(true);
      const run = createRun(20001, {
        starterParty: c.counterParty.map((speciesId) => ({ speciesId })),
        startingRelicIds: c.counterRelics,
        content: CONTENT_PACK,
        maxFloors: 5,
      });
      expect(run.relics.map((r) => r.id)).toEqual([...c.counterRelics]);
    }

    // Floor 5 boss descent & summary.f5Fights coverage
    const f5 = runBossBenchmark({ runs: 1, seed: 20001, bossIds: ['f5_brazier'], profiles: ['typical'] });
    expect(f5.summary.f5Fights).toBe(1);
    expect(f5.rows[0]?.floor).toBe(5);
    expect(f5.rows[0]?.rowStateHash).toMatch(HEX8_RE);

    // Programmatic & CLI strict validation
    for (const bad of [
      { runs: 0 }, { runs: -1 }, { runs: 1.5 }, { runs: Number.NaN },
      { seed: -1 }, { seed: 4294967296 }, { seed: 4294967295, runs: 2 },
      { bossIds: [] }, { profiles: [] },
      { bossIds: ['f3_abyss', 'f3_abyss'] as BossCaseId[] },
      { profiles: ['counter', 'counter'] as BenchProfileId[] },
      { bossIds: ['nonexistent' as BossCaseId] },
      { bossIds: [], profiles: ['bad' as BenchProfileId] },
    ]) expect(() => runBossBenchmark(bad)).toThrow(RangeError);

    expect(parseCliArgs(['--runs=3', '--seed=42', '--boss=f3_abyss', '--profile=blind,counter', '--json']).options).toEqual({
      runs: 3, seed: 42, bossIds: ['f3_abyss'], profiles: ['blind', 'counter'],
    });
    for (const argv of [
      ['--runs=0'], ['--runs=abc'], ['--seed=4294967296'], ['--seed=4294967295', '--runs=2'],
      ['--boss=f3_abyss,,'], ['--boss=f3_abyss,f3_abyss'], ['--profile=counter,counter'], ['--unknown'],
    ]) expect(() => parseCliArgs(argv)).toThrow(RangeError);
  });
});
