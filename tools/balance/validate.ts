import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { CODEX_DATASET, validateDataset, type ValidationResult } from '../../src/data/index';

export function formatValidationReport(result: ValidationResult): string {
  const lines: string[] = [];
  const { summary } = result;
  lines.push('=== Nightcodex Codex Dataset Validation Report ===');
  lines.push(`Status: ${result.ok ? 'PASS' : 'FAIL'}`);
  lines.push(
    `Counts: species=${summary.speciesCount}, skills=${summary.skillCount}, relics=${summary.relicCount}, affixes=${summary.affixCount}, encounters=${summary.encounterCount}, maxFloor=${summary.maxFloor}`,
  );
  lines.push(`Issues: errors=${summary.errorCount}, warnings=${summary.warningCount}`);

  if (result.errors.length > 0) {
    lines.push('');
    lines.push('--- Errors ---');
    for (const issue of result.errors) {
      lines.push(`[ERROR] (${issue.code}) ${issue.path}: ${issue.message}`);
    }
  }

  if (result.warnings.length > 0) {
    lines.push('');
    lines.push('--- Warnings ---');
    for (const issue of result.warnings) {
      lines.push(`[WARN] (${issue.code}) ${issue.path}: ${issue.message}`);
    }
  }

  return lines.join('\n');
}

export function runValidationCli(): number {
  const result = validateDataset(CODEX_DATASET);
  console.log(formatValidationReport(result));
  return result.ok ? 0 : 1;
}

const entryArg = process.argv[1];
const isMain =
  entryArg !== undefined && import.meta.url === pathToFileURL(resolve(entryArg)).href;

if (isMain) {
  process.exitCode = runValidationCli();
}
