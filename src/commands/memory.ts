import { Command, InvalidArgumentError, Option } from 'commander';
import { filterGraphsByProject, loadGraphs, loadStrategyIndex, pathsLikelySame, projectStateDir } from '../lib/data-store';
import { withWriteLock } from '../lib/files';
import { projectStorage, mutedStrategies, readRecalls, setStrategyMuted } from '../lib/project-memory';
import { canRecall, matchStrategies, observationCount, renderRecall } from '../lib/recall';
import type { Strategy } from '../types/decision-graph';
import { terminalText, strong } from './output';

export function scopedMemory(repo: string) {
  const { project, dataDir } = projectStorage(repo);
  const index = loadStrategyIndex(dataDir, project);
  return { project, dataDir, strategies: index && pathsLikelySame(index.project, project) ? index.strategies : [] };
}

function strategySummary(strategy: Strategy, muted: Set<string>) {
  return {
    id: strategy.id,
    title: strategy.content.split('\n', 1)[0],
    confidence: strategy.confidence,
    evidenceSessions: observationCount(strategy),
    eligible: canRecall(strategy) && strategy.confidence >= 0.3 && !muted.has(strategy.id),
    muted: muted.has(strategy.id),
  };
}

function daysInRecap(value: string): number {
  const days = Number(value);
  if (!/^\d+$/.test(value) || days < 1 || days > 3650) {
    throw new InvalidArgumentError('Expected a whole number from 1 to 3650.');
  }
  return days;
}

function count(value: number): number {
  return Number.isSafeInteger(value) && value > 0 ? value : 0;
}

export function registerMemoryCommands(program: Command): void {
  program.command('recall <task>')
    .description('Preview the strategies Claude would receive for a task')
    .option('-r, --repo <path>', 'Repository to inspect', '.')
    .addOption(new Option('--format <type>', 'Output format').choices(['text', 'json', 'context']).default('text'))
    .action((task: string, opts) => {
      const { project, dataDir, strategies } = scopedMemory(opts.repo);
      const { context, included } = renderRecall(matchStrategies(strategies, task, mutedStrategies(dataDir, project)));
      if (opts.format === 'json') {
        console.log(JSON.stringify({ matches: included.map(({ strategy, reason, evidenceSessions }) => ({
          id: strategy.id, reason, evidenceSessions, content: strategy.content, suggestedFiles: strategy.suggestedFiles,
        })), context }, null, 2));
      } else if (opts.format === 'context') {
        if (context) console.log(context);
      } else if (!included.length) {
        console.log(strategies.length ? 'No strategies matched this task.'
          : 'No project strategies yet. Run `engram init --dry-run` from this repo.');
      } else {
        console.log(strong(`Engram recall  ·  ${included.length} ${included.length === 1 ? 'strategy' : 'strategies'}`));
        for (const { strategy, reason, evidenceSessions } of included) {
          console.log(`\n  ${strong(terminalText(strategy.content.split('\n', 1)[0]))}`);
          console.log(`  Matched ${terminalText(reason)} · ${evidenceSessions} observed sessions`);
          console.log(`  Inspect  engram memory ${terminalText(strategy.id)}`);
        }
      }
    });

  program.command('memory [id]')
    .description('List learned strategies, examine evidence, or mute a strategy')
    .option('-r, --repo <path>', 'Repository to inspect', '.')
    .addOption(new Option('--format <type>', 'Output format').choices(['text', 'json']).default('text'))
    .option('--mute', 'Exclude this strategy from future recall')
    .option('--unmute', 'Restore this strategy to future recall')
    .action(async (id: string | undefined, opts) => {
      if ((opts.mute && opts.unmute) || (!id && (opts.mute || opts.unmute))) {
        program.error('Pass a strategy ID and choose one of --mute or --unmute.');
      }
      const { project, dataDir, strategies } = scopedMemory(opts.repo);
      const strategy = id ? strategies.find(item => item.id === id) : undefined;
      if (id && !strategy) program.error('Strategy not found. Run `engram memory` for this repo’s IDs.');

      if (strategy && (opts.mute || opts.unmute)) {
        await withWriteLock(projectStateDir(dataDir, project),
          () => setStrategyMuted(dataDir, project, strategy.id, Boolean(opts.mute)));
      }

      const muted = mutedStrategies(dataDir, project);
      if (strategy) {
        const summary = strategySummary(strategy, muted);
        const evidence = [...new Map(strategy.supportingEvidence
          .filter(entry => entry.sessionId).map(entry => [entry.sessionId, entry])).values()];
        if (opts.format === 'json') {
          console.log(JSON.stringify({ ...summary, content: strategy.content, suggestedFiles: strategy.suggestedFiles, evidence }, null, 2));
          return;
        }
        console.log(strong(terminalText(strategy.id)));
        console.log(terminalText(strategy.content));
        console.log(`\n${summary.evidenceSessions} referenced sessions · ${summary.muted ? 'muted'
          : summary.eligible ? 'eligible for recall' : 'available for manual inspection'}`);
        for (const entry of evidence.slice(0, 10)) {
          console.log(`  ${terminalText(entry.timestamp.slice(0, 10) || 'undated')}  ${terminalText(entry.sessionId)}  ${terminalText(entry.summary)}`);
        }
        if (evidence.length > 10) console.log('  Use --format json for all references.');
      } else if (opts.format === 'json') {
        console.log(JSON.stringify(strategies.map(item => strategySummary(item, muted)), null, 2));
      } else if (strategies.length === 0) {
        console.log('No project strategies yet. Run `engram init --dry-run` from this repo.');
      } else {
        console.log(strong(`Engram memory  ·  ${strategies.length} ${strategies.length === 1 ? 'strategy' : 'strategies'}`));
        for (const item of strategies) {
          const summary = strategySummary(item, muted);
          const status = summary.muted ? 'muted' : summary.eligible ? 'active' : 'manual';
          console.log(`\n  ${terminalText(summary.id)}  ·  ${summary.evidenceSessions} sessions  ·  ${status}`);
          console.log(`  ${terminalText(summary.title)}`);
        }
      }
    });

  program.command('recap')
    .description('Summarize project activity and export a shareable recap')
    .option('-r, --repo <path>', 'Repository to summarize', '.')
    .option('--days <n>', 'Number of days to summarize', daysInRecap, 7)
    .option('--share', 'Print Markdown containing aggregate counts only')
    .action(opts => {
      const { project, dataDir, strategies } = scopedMemory(opts.repo);
      const now = Date.now();
      const withinWindow = (date: string) => {
        const time = Date.parse(date);
        return time >= now - opts.days * 86_400_000 && time <= now;
      };
      const graphs = filterGraphsByProject(loadGraphs(dataDir), project).filter(graph => withinWindow(graph.endTime));
      const muted = mutedStrategies(dataDir, project);
      const recalls = readRecalls(dataDir, project).filter(entry => withinWindow(entry.date));
      const corrections = graphs.reduce((sum, graph) => sum + count(graph.metrics.userCorrectionCount), 0);
      const backtracks = graphs.reduce((sum, graph) => sum + count(graph.metrics.backtrackCount), 0);
      const active = strategies.filter(item => strategySummary(item, muted).eligible).length;
      const rows = [
        `Sessions analyzed · ${graphs.length}`,
        `User corrections observed · ${corrections}`,
        `Assistant backtracks observed · ${backtracks}`,
        `Sessions with recorded recall · ${recalls.length}`,
        `Strategies available for recall now · ${active}`,
      ];
      const title = `Engram recap  ·  last ${opts.days} ${opts.days === 1 ? 'day' : 'days'}`;
      if (opts.share) {
        console.log(`## ${title}\n\n${rows.map(row => '- ' + row).join('\n')}`);
      } else {
        console.log(strong(title));
        for (const row of rows) console.log('  ' + row);
        console.log('\nPrint the shareable Markdown with `engram recap --share`.');
      }
    });
}
