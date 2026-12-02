import { Command, Option } from 'commander';
import { existsSync } from 'fs';
import { join } from 'path';
import { backtestRecall } from '../lib/backtest';
import { normalizeProjectPath } from '../lib/claude-project';
import { loadProcmemConfig } from '../lib/config';
import { filterGraphsByProject, loadGraphs } from '../lib/data-store';
import { scanHistory } from '../lib/history';
import { projectStorage } from '../lib/project-memory';
import { backtestSample, demoProject } from './demo';
import { sessionLimit, strong, terminalText } from './output';

export function registerBacktest(program: Command): void {
  program.command('backtest')
    .description('Test whether historical recall points to files edited on later tasks')
    .option('-r, --repo <path>', 'Repository whose stored sessions to test', '.')
    .option('-l, --limit <n>', 'Latest sessions to consider for scoring', sessionLimit, 30)
    .option('--sample', 'Run on nine built-in synthetic sessions')
    .option('--scan', 'Read recent Claude Code transcripts without setting up Engram')
    .option('--details', 'Show local session IDs, matched strategies, and paths')
    .addOption(new Option('--format <type>', 'Output format').choices(['text', 'json', 'markdown']).default('text'))
    .action(opts => {
      if (opts.details && opts.format === 'markdown') {
        program.error('Markdown is aggregate-only. Use --format text or json with --details.');
      }
      if (opts.sample && opts.scan) program.error('Choose --sample or --scan.');

      const source = opts.sample ? 'synthetic sample' : opts.scan ? 'Claude Code transcripts' : 'local history';
      let scan: ReturnType<typeof scanHistory> | undefined;
      let result;
      if (opts.sample) {
        result = backtestRecall(backtestSample(), demoProject, opts.limit);
      } else if (opts.scan) {
        const project = normalizeProjectPath(opts.repo);
        const { claudeDir } = loadProcmemConfig(project);
        scan = existsSync(join(claudeDir, 'projects'))
          ? scanHistory({ claudeDir, repo: project, limit: Math.max(opts.limit + 2, 50), projectDirectoryOnly: true })
          : { graphs: [], scanned: 0, skipped: 0 };
        result = backtestRecall(scan.graphs, project, opts.limit);
      } else {
        const { project, dataDir } = projectStorage(opts.repo);
        result = backtestRecall(filterGraphsByProject(loadGraphs(dataDir), project), project, opts.limit);
      }
      const { summary, cases } = result;
      const title = `Engram backtest · ${source}`;
      const heldOut = `${summary.scored} scored · ${summary.warmup} warm-up · ${summary.unscorable} without a scorable first task`;
      const method = 'Each trial learns from sessions ending before it began. Scores measure overlap with later edit targets.';
      if (opts.format === 'json') {
        console.log(JSON.stringify({
          source, method, ...summary,
          ...(scan ? { transcriptsRead: scan.scanned, transcriptsSkipped: scan.skipped } : {}),
          ...(opts.details ? { cases } : {}),
        }, null, 2));
        return;
      }

      const rows = [
        `Recall fired on ${summary.withRecall}/${summary.scored} scored tasks`,
        `Opening prompt named a later edit target on ${summary.promptHits}/${summary.scored}`,
        `Memory suggested a later edit target on ${summary.recallHits}/${summary.scored}`,
        `Memory found a later edit target on ${summary.newHits}/${summary.scored} tasks where the prompt named none`,
      ];
      if (summary.withRecall) rows.push(`Memory missed all later edit targets on ${summary.recallMisses}/${summary.withRecall} tasks with recall`);
      const scope = `${summary.considered} of ${summary.sessions} sessions considered${summary.undated ? ` · ${summary.undated} excluded for missing or invalid dates` : ''}`;
      if (opts.format === 'markdown') {
        const results = summary.scored ? rows.map(row => '- ' + row).join('\n') : 'No tasks were scored.';
        console.log(`## ${title}\n\n${scope}\n\n${heldOut}\n\n${results}\n\n${method}`);
        return;
      }
      console.log(`${strong(title)}\n${scope}\n${heldOut}\n`);
      if (summary.scored) {
        for (const row of rows) console.log('  ' + row);
      } else {
        const next = opts.sample ? 'Increase --limit to include more sample tasks.'
          : opts.scan ? 'Run Claude Code from this repo to gather sessions with edit calls, then retry.'
            : 'Run `engram backtest --scan` to read Claude Code history directly.';
        console.log(next);
      }
      console.log(`\n${method}`);
      if (opts.details && cases.length) {
        console.log(`\n${strong('Local task details')}`);
        for (const result of cases) {
          console.log(`  ${terminalText(result.sessionId)} · trained on ${result.trainingSessions} earlier sessions`);
          console.log(`    Later edits    ${terminalText(result.laterEditPaths.join(', '))}`);
          console.log(`    Strategies     ${result.recalledIds.join(', ') || 'none'}`);
          console.log(`    Memory hits    ${terminalText(result.recallHits.join(', ')) || 'none'}`);
          if (result.addedPaths.length) console.log(`    New paths      ${terminalText(result.addedPaths.join(', '))}`);
        }
      }
    });
}
