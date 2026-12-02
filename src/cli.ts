#!/usr/bin/env node
import { Command } from 'commander';
import { existsSync, readFileSync, statSync, writeFileSync } from 'fs';
import { basename, dirname, join, resolve } from 'path';
import { homedir } from 'os';

import { buildStrategyIndex, mergeDeepExtractionIntoIndex } from './extractor/extract';
import { runDeepExtraction } from './extractor/deep-extract';
import {
  generateStrategiesMarkdown,
  writeStrategiesFile,
  writeStrategyIndex,
  generatePerformanceReport,
  renderPerformanceReport,
} from './injector/inject';
import { generateMetacognitiveMarkdown } from './injector/metacognitive-inject';
import type { DecisionGraph, StrategyIndex } from './types/decision-graph';
import { loadProcmemConfig } from './lib/config';
import { normalizeProjectPath } from './lib/claude-project';
import { withWriteLock } from './lib/files';
import { scanHistory } from './lib/history';
import { configureHooks } from './hooks/settings';
import {
  filterGraphsByProject,
  legacyIndexPath,
  projectStateDir,
  loadGraphs,
  loadStrategyIndex,
  projectIndexPath,
  saveGraphs,
  saveStrategyIndex,
  mergeGraphs,
} from './lib/data-store';
import {
  loadMetacognitiveStore,
  saveMetacognitiveStore,
  emptyMetacognitiveStore,
} from './lib/metacognitive-store';
import { partitionCohorts } from './lib/report-cohorts';
import { projectSessionCounts } from './lib/project-list';
import { readStdinSync, runStopHook } from './stop-hook';
import { runPromptHook } from './hooks/prompt-hook';
import { enrolledDataDir, projectEnrollment, readRecalls, setEnrollment } from './lib/project-memory';
import { registerMemoryCommands } from './commands/memory';
import { sessionLimit, terminalText } from './commands/output';
import { observationCount } from './lib/recall';
import { registerDemo } from './commands/demo';
import { registerBacktest } from './commands/backtest';
import { registerPlaybook } from './commands/playbook';
import { registerDoctor } from './commands/doctor';
import { generateAuditReport, renderAuditReport } from './audit/claude-code-audit';
import { buildCognitiveFingerprint } from './fingerprint/fingerprint';
import { generateReflection, generateBatchReflections } from './metacognition/reflection';
import { buildTemporalProfile } from './temporal/temporal';
import { buildTransferIndex } from './transfer/transfer';
import { predictStrategies, selectStrategiesForInjection } from './predictor/predictor';
import { classifySessionIntent } from './classifier/classifier';
// Consciousness layer
import { buildNarrativeIdentity } from './consciousness/narrative-identity';
import { buildEpistemicMap } from './consciousness/epistemic-map';
import { buildUserModel } from './consciousness/user-model';
import { runPreMortem } from './consciousness/pre-mortem';
import { consolidate } from './consciousness/dream-consolidator';
import { generateSomaticMarkers, fireSomaticMarkers } from './consciousness/somatic-markers';
import { buildPhenomenologicalState } from './consciousness/phenomenology';
import {
  loadConsciousnessStore,
  saveConsciousnessStore,
  emptyConsciousnessStore,
} from './lib/consciousness-store';

/** Package root (parent of `dist/` when running compiled `dist/cli.js`). */
function packageRoot(): string {
  return join(__dirname, '..');
}

function readPackageVersion(): string {
  try {
    const raw = readFileSync(join(packageRoot(), 'package.json'), 'utf-8');
    const v = (JSON.parse(raw) as { version?: string }).version;
    return v || '0.0.0';
  } catch {
    return '0.0.0';
  }
}

function builtCliPath(): string {
  return join(packageRoot(), 'dist', 'cli.js');
}

function requireBuiltCli(): void {
  if (!existsSync(builtCliPath())) {
    program.error('Built CLI missing. Run `npm run build` before installing hooks.');
  }
  const temporaryInstall = /[/\\]_npx[/\\][a-f0-9]+[/\\]node_modules[/\\]claude-conscious[/\\]/i.test(builtCliPath());
  if (temporaryInstall) {
    program.error('Install with `npm install -g claude-conscious` before enabling hooks. Use `init --no-hook` for manual learning with npx.');
  }
}

function requireDirectory(path: string, label: string): void {
  if (!existsSync(path) || !statSync(path).isDirectory()) {
    program.error(`${label} is not an existing directory: ${path}`);
  }
}

function strategyProjectKey(opts: { strategyProject?: string; projectRoot?: string }): string | undefined {
  if (opts.strategyProject) return resolve(opts.strategyProject);
  if (opts.projectRoot) return resolve(opts.projectRoot);
  return undefined;
}

/** -r must be a directory; users often paste a path that ends in CLAUDE_STRATEGIES.md from docs. */
function exitIfProjectRootArgLooksLikeMarkdownFile(resolvedRoot: string): void {
  const base = basename(resolvedRoot);
  if (!base.endsWith('.md')) return;
  console.error('  ✗ --project-root (-r) must be a repository folder, not a path to a .md file.');
  console.error(`    You passed a path ending in "${base}".`);
  console.error(`    Example: engram inject -r "${dirname(resolvedRoot)}"`);
  console.error('    engram creates CLAUDE_STRATEGIES.md inside the folder you give.');
  process.exit(1);
}

// ─── CLI Setup ───────────────────────────────────────────────────────────────

const program = new Command();

program
  .name('engram')
  .description('Local Claude Code memory that learns from past detours')
  .version(readPackageVersion())
  .addHelpText('after', '\nTry it offline:       engram demo\nCheck your history:   engram backtest --scan\nPreview repo setup:   engram init --dry-run');

registerDemo(program);
registerMemoryCommands(program);
registerBacktest(program);
registerPlaybook(program);

// ─── init (one-command setup) ─────────────────────────────────────────────────

program
  .command('init')
  .description('Analyze project history, build strategies, and install Claude Code hooks')
  .option('-r, --project-root <path>', 'Project directory to initialize', '.')
  .option('-l, --limit <n>', 'Max sessions to scan per Claude project directory', sessionLimit, 50)
  .option('--all-projects', 'Build a shared index from all project histories')
  .option('--no-hook', 'Build memory without enabling Claude Code hooks')
  .option('--write', 'Export CLAUDE_STRATEGIES.md and the strategy index into the repository')
  .option('--awaken', 'Export the full briefing when at least five sessions are available')
  .option('--dry-run', 'Preview setup without writing files or installing hooks')
  .action(async (opts) => {
    const projectRoot = normalizeProjectPath(opts.projectRoot);
    requireDirectory(projectRoot, 'Project root');
    const cfg = loadProcmemConfig(projectRoot);
    const registryDir = loadProcmemConfig(null).dataDir;
    const hookConfig = { claudeDir: cfg.claudeDir, registryDir, cliPath: builtCliPath() };
    const hooks = opts.hook && !opts.allProjects;
    if (hooks) {
      if (!opts.dryRun) requireBuiltCli();
      configureHooks({ ...hookConfig, inspect: true });
      enrolledDataDir(registryDir, projectRoot);
    } else if (!opts.allProjects) {
      cfg.dataDir = projectEnrollment(registryDir, projectRoot)?.dataDir ?? cfg.dataDir;
    }

    const project = opts.allProjects ? undefined : projectRoot;
    const projectsDir = join(cfg.claudeDir, 'projects');
    const scan = existsSync(projectsDir)
      ? scanHistory({ claudeDir: cfg.claudeDir, limit: opts.limit, repo: project })
      : { graphs: [], scanned: 0, skipped: 0 };
    const initialize = () => {
      const graphs = mergeGraphs(loadGraphs(cfg.dataDir), scan.graphs);
      const scoped = project ? filterGraphsByProject(graphs, project) : graphs;

      console.log(`Engram setup for ${project ?? 'all projects'}`);
      console.log(`  History: ${scan.graphs.length} matched, ${scan.skipped} unreadable or empty, ${scoped.length} stored after merge`);
      if (!scoped.length) {
        console.log(`  No sessions yet. Run Claude Code in ${projectRoot} to collect history.`);
      } else {
        const existing = loadStrategyIndex(cfg.dataDir, project);
        const index = buildStrategyIndex(scoped, project ?? 'default', existing ?? undefined);
        console.log(`  Learned: ${index.strategies.length} strategies from ${scoped.length} sessions`);
        if (!index.strategies.length) {
          console.log('  Recurring strategies appear when two or more sessions show the same pattern.');
        }
        if (opts.dryRun && !opts.write && !opts.awaken) {
          for (const strategy of index.strategies.slice(0, 3)) {
            console.log(`  • ${terminalText(strategy.content.split('\n', 1)[0])} (${observationCount(strategy)} referenced sessions)`);
          }
        }
        if (!opts.dryRun) {
          if (scan.graphs.length) saveGraphs(cfg.dataDir, graphs);
          saveStrategyIndex(cfg.dataDir, index, project);
        }

        if (index.strategies.length > 0 && (opts.write || opts.awaken)) {
          let markdown: string;
          if (opts.awaken && scoped.length >= 5) {
            const stateDir = projectStateDir(cfg.dataDir, project);
            const graphs = scoped;
            const fp = buildCognitiveFingerprint(graphs);
            const refs = generateBatchReflections(graphs);
            const tp = buildTemporalProfile(graphs);
            const intent = classifySessionIntent(graphs[graphs.length - 1]);

            let conStore = loadConsciousnessStore(stateDir) || emptyConsciousnessStore();
            conStore.identity = buildNarrativeIdentity(graphs, fp, refs, tp, conStore.identity);
            conStore.epistemicMap = buildEpistemicMap(graphs, conStore.epistemicMap);
            conStore.userModel = buildUserModel(graphs, conStore.userModel);
            conStore.somaticMarkers = generateSomaticMarkers(graphs, conStore.somaticMarkers);
            conStore.phenomenology = buildPhenomenologicalState(graphs, conStore.phenomenology);
            if (!opts.dryRun) saveConsciousnessStore(stateDir, conStore);

            const preMortem = runPreMortem(intent, fp, graphs, conStore.epistemicMap);
            const firedMarkers = fireSomaticMarkers(conStore.somaticMarkers, intent, []);
            const predictions = predictStrategies(index, {
              intent, fingerprint: fp, activeFiles: [], recentErrors: [],
              timeOfDay: getTimeOfDay(), sessionNumberToday: 1,
            });
            const selected = selectStrategiesForInjection(index, predictions, { includeHighRisk: true });

            markdown = generateMetacognitiveMarkdown({
              index, fingerprint: fp, recentReflections: refs, temporalProfile: tp,
              predictions, selectedStrategies: selected,
              preMortem, firedSomaticMarkers: firedMarkers,
              epistemicMap: conStore.epistemicMap, userModel: conStore.userModel,
              identity: conStore.identity, phenomenology: conStore.phenomenology,
            });
          } else {
            markdown = generateStrategiesMarkdown(index);
          }
          if (opts.dryRun) {
            console.log(markdown);
          } else {
            const dest = join(projectRoot, 'CLAUDE_STRATEGIES.md');
            writeFileSync(dest, markdown, 'utf-8');
            writeStrategyIndex(projectRoot, index);
            console.log(`  Wrote ${dest}`);
          }
        } else if (opts.awaken && scoped.length < 5) {
          console.log('  Full briefing needs at least five sessions.');
        }
      }
    };
    if (opts.dryRun) initialize();
    else await withWriteLock(cfg.dataDir, initialize);

    if (opts.dryRun) {
      console.log(hooks ? '  Preview only. Run `engram init` to enable recall for this repo.' : '  Preview only.');
    } else {
      if (hooks) {
        await withWriteLock(registryDir, () => {
          configureHooks(hookConfig);
          setEnrollment(registryDir, projectRoot, cfg.dataDir);
        });
        console.log('  Automatic recall and learning enabled for this repo.');
      }
      console.log(project ? '  Next: engram memory or engram recall "<your next task>"' : '  Next: engram inject --dry-run');
    }
  });

// ─── Claude Code hook entry points ───────────────────────────────────────────

program
  .command('hook-run', { hidden: true })
  .option('--registry-dir <path>', 'Engram hook registry directory')
  .option('--data-dir <path>', 'Legacy hook registry directory')
  .action(async opts => {
    const registry = opts.registryDir ?? opts.dataDir ?? loadProcmemConfig(null).dataDir;
    await runStopHook(readStdinSync(), registry);
  });

program
  .command('hook-prompt', { hidden: true })
  .option('--registry-dir <path>', 'Engram hook registry directory')
  .action(async opts => {
    const context = await runPromptHook(readStdinSync(), opts.registryDir ?? loadProcmemConfig(null).dataDir);
    if (context) {
      console.log(JSON.stringify({
        hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: context },
      }));
    }
  });

// Legacy settings can call this until `engram init` migrates them.
program.command('hook-start', { hidden: true }).option('--data-dir <path>').action(() => {});

// ─── analyze ─────────────────────────────────────────────────────────────────

program
  .command('analyze')
  .description('Parse Claude Code transcripts into decision graphs')
  .option('-p, --project <path>', 'Specific Claude transcript directory (~/.claude/projects/...)')
  .option('-P, --repo <path>', 'Only import sessions from this working directory')
  .option('-l, --limit <n>', 'Max sessions to scan per Claude project directory', sessionLimit, 50)
  .option('--claude-dir <path>', 'Claude Code directory (overrides config)')
  .action(async (opts) => {
    const cfg = loadProcmemConfig();
    const claudeDir = resolve(opts.claudeDir ?? cfg.claudeDir);
    const repo = opts.repo ? resolve(opts.repo) : undefined;
    const transcriptDir = opts.project ? resolve(opts.project) : undefined;
    requireDirectory(transcriptDir ?? join(claudeDir, 'projects'), 'Claude transcript directory');
    const scan = scanHistory({ claudeDir, limit: opts.limit, repo, transcriptDir });
    if (!scan.graphs.length) {
      program.error(`No usable sessions matched${repo ? ` ${repo}` : ''} (${scan.scanned} scanned, ${scan.skipped} skipped).`);
    }
    const graphs = await withWriteLock(cfg.dataDir, () => {
      const merged = mergeGraphs(loadGraphs(cfg.dataDir), scan.graphs);
      saveGraphs(cfg.dataDir, merged);
      return merged;
    });
    console.log(`Merged ${scan.graphs.length} of ${scan.scanned} scanned sessions (${scan.skipped} unreadable or empty).`);
    printGraphStats(repo ? filterGraphsByProject(graphs, repo) : transcriptDir ? scan.graphs : graphs);
  });

// ─── projects ────────────────────────────────────────────────────────────────

program
  .command('projects')
  .description('List graph.project paths in decision-graphs.json (for extract -P / inject -P)')
  .action(() => {
    const cfg = loadProcmemConfig();
    const graphs = loadGraphs(cfg.dataDir);

    console.log('');
    console.log('  ◆ Procedural Memory — Projects in graph store');
    console.log('  ─────────────────────────────────────────────');
    console.log('');

    if (graphs.length === 0) {
      console.error('  ✗ No decision graphs. Run `engram analyze` first.');
      process.exit(1);
    }

    const rows = projectSessionCounts(graphs);
    console.log('  Use a real path below with -P (copy/paste exactly). Do not use /path/to/... placeholders.');
    console.log('');
    console.log('  sessions\tgraph.project');
    for (const { project, sessions } of rows) {
      console.log(`  ${sessions}\t${project}`);
    }
    console.log('');
    console.log('  Examples:');
    console.log('    engram extract -P "/Users/you/your-repo"');
    console.log('    engram inject -r "/Users/you/your-repo" -P "/Users/you/your-repo"');
    console.log('  Legacy (all projects in one index): engram extract then');
    console.log('    engram inject -r "/Users/you/your-repo"   ← folder only; strategies file is created inside.');
    console.log('');
  });

// ─── extract ─────────────────────────────────────────────────────────────────

program
  .command('extract')
  .description('Extract strategies from analyzed decision graphs')
  .option('--min-confidence <n>', 'Minimum confidence threshold', '0.3')
  .option(
    '--project-name <name>',
    'Label stored in the strategy index (default index only)',
    'default'
  )
  .option(
    '-P, --strategy-project <path>',
    'Only use graphs for this repo path; save per-project index (~/.procedural-memory/indices/)'
  )
  .option('--deep', 'After heuristics, call Claude API for deeper patterns (needs ANTHROPIC_API_KEY)')
  .option('--deep-model <id>', 'Anthropic model id for --deep (overrides config deepModel)')
  .action(async (opts) => {
    const stratProject = opts.strategyProject ? normalizeProjectPath(opts.strategyProject) : undefined;
    const cfg = loadProcmemConfig(stratProject);
    const enrollment = stratProject ? projectEnrollment(loadProcmemConfig(null).dataDir, stratProject) : undefined;
    const dataDir = enrollment?.dataDir ?? cfg.dataDir;
    const minConfidence = Number(opts.minConfidence);
    if (!opts.minConfidence.trim() || !Number.isFinite(minConfidence) || minConfidence < 0 || minConfidence > 1) {
      program.error('--min-confidence must be a number between 0 and 1.');
    }

    console.log('');
    console.log('  ◆ Procedural Memory — Strategy Extraction');
    console.log('  ──────────────────────────────────────────');
    console.log('');

    const readScope = () => {
      const graphs = loadGraphs(dataDir);
      return stratProject ? filterGraphsByProject(graphs, stratProject) : graphs;
    };
    const graphs = readScope();
    if (graphs.length === 0) {
      program.error(stratProject ? `No sessions for ${stratProject}. Run \`engram analyze --repo\` with this path.`
        : 'No decision graphs found. Run `engram analyze` first.');
    }

    console.log(`  Analyzing ${graphs.length} decision graph(s)...`);

    const projectLabel = stratProject || opts.projectName;
    let deep: Awaited<ReturnType<typeof runDeepExtraction>> | undefined;

    if (opts.deep) {
      const deepModel =
        (opts.deepModel as string | undefined) ||
        cfg.deepModel ||
        'claude-sonnet-4-20250514';
      console.log('  Running deep extraction (Claude API)...');
      try {
        deep = await runDeepExtraction(graphs, { model: deepModel });
        if (deep.insights.length > 0) {
          console.log(`  LLM insights (${deep.insights.length}):`);
          for (const line of deep.insights.slice(0, 5)) {
            console.log(`    • ${line.slice(0, 100)}${line.length > 100 ? '…' : ''}`);
          }
        }
      } catch (e) {
        console.error(`  ✗ Deep extraction failed: ${e instanceof Error ? e.message : e}`);
        process.exit(1);
      }
    }

    const index = await withWriteLock(dataDir, () => {
      const existingIndex = loadStrategyIndex(dataDir, stratProject);
      let updated = buildStrategyIndex(readScope(), projectLabel, existingIndex ?? undefined);
      if (deep) updated = mergeDeepExtractionIntoIndex(updated, deep);
      updated.strategies = updated.strategies.filter(strategy => strategy.confidence >= minConfidence);
      saveStrategyIndex(dataDir, updated, stratProject);
      return updated;
    });

    const outPath = stratProject ? projectIndexPath(dataDir, stratProject) : legacyIndexPath(dataDir);

    console.log('');
    console.log('  ✓ Strategy Index Built');
    console.log(`    Strategies:     ${index.strategies.length}`);
    console.log(`    Anti-patterns:  ${index.antiPatterns.length}`);
    console.log(`    Optimal paths:  ${index.optimalPaths.length}`);
    console.log(`    Sessions:       ${index.sessionsAnalyzed}`);
    console.log(`    Output:         ${outPath}`);
    console.log('');

    if (index.strategies.length > 0) {
      console.log('  Top strategies:');
      for (const s of index.strategies.slice(0, 5)) {
        const conf = Math.round(s.confidence * 100);
        const area = s.triggerPattern.moduleAreas[0] || 'general';
        console.log(`    [${conf}%] ${area} — ${s.content.split('\n')[0].slice(0, 60)}...`);
      }
      console.log('');
    }

    if (index.antiPatterns.length > 0) {
      console.log('  Top anti-patterns:');
      for (const ap of index.antiPatterns.slice(0, 3)) {
        console.log(`    [${ap.occurrences.length}x] ${ap.triggerDescription.slice(0, 60)}...`);
        console.log(`         → avg ${ap.avgWastedSteps} wasted steps`);
      }
      console.log('');
    }

    if (index.optimalPaths.length > 0) {
      const avgEfficiency =
        index.optimalPaths.reduce((s, p) => s + p.efficiency, 0) / index.optimalPaths.length;
      console.log(
        `  Path efficiency: ${Math.round(avgEfficiency * 100)}% avg (${index.optimalPaths.length} sessions had >30% waste)`
      );
      console.log('');
    }

    if (!stratProject) {
      console.log('  Next: engram inject -r "/absolute/path/to/repo"');
      console.log('        (-r = folder where you keep CLAUDE.md; do not pass a .md file path.)');
      console.log('');
    }
  });

// ─── inject ──────────────────────────────────────────────────────────────────

program
  .command('inject')
  .description('Generate CLAUDE_STRATEGIES.md in your project root')
  .option(
    '-r, --project-root <path>',
    'Repo root directory (folder with CLAUDE.md). NOT the path to CLAUDE_STRATEGIES.md',
    '.'
  )
  .option(
    '-P, --strategy-project <path>',
    'Load per-project index for this path (defaults to same as --project-root when set)'
  )
  .option('--dry-run', 'Print output without writing file')
  .action((opts) => {
    const cfg = loadProcmemConfig();
    const dataDir = cfg.dataDir;

    console.log('');
    console.log('  ◆ Procedural Memory — Strategy Injection');
    console.log('  ─────────────────────────────────────────');
    console.log('');

    const projectRoot = resolve(opts.projectRoot);
    exitIfProjectRootArgLooksLikeMarkdownFile(projectRoot);
    if (!existsSync(projectRoot) || !statSync(projectRoot).isDirectory()) {
      console.error(`  ✗ Project root is not an existing directory: ${projectRoot}`);
      console.error('    Pass the repo folder only (same idea as `cd` into the project).');
      console.error('    Run `engram projects` for -P paths; legacy index: inject -r "/Users/you/MyRepo".');
      process.exit(1);
    }

    const key = strategyProjectKey({
      strategyProject: opts.strategyProject,
      projectRoot: opts.projectRoot,
    });

    let index: StrategyIndex | null = null;
    if (opts.strategyProject) {
      index = loadStrategyIndex(dataDir, resolve(opts.strategyProject));
    } else {
      index = loadStrategyIndex(dataDir, key) || loadStrategyIndex(dataDir, undefined);
    }

    if (!index) {
      console.error('  ✗ No strategy index found. Run `engram extract` first.');
      process.exit(1);
    }

    if (index.strategies.length === 0) {
      console.log('  ⚠ No strategies above confidence threshold.');
      console.log('    More sessions needed to build reliable heuristics.');
      process.exit(0);
    }

    const markdown = generateStrategiesMarkdown(index);

    if (opts.dryRun) {
      console.log(markdown);
      return;
    }

    const mdPath = writeStrategiesFile(projectRoot, index);
    const jsonPath = writeStrategyIndex(projectRoot, index);

    const approxTokens = Math.round(markdown.length / 4);

    console.log(`  ✓ Written ${index.strategies.length} strategies`);
    console.log(`    ${mdPath}`);
    console.log(`    ${jsonPath}`);
    console.log(`    ~${approxTokens} tokens`);
    console.log('');
    console.log('  To load this file directly, add @CLAUDE_STRATEGIES.md to your CLAUDE.md.');
  });

// ─── report ──────────────────────────────────────────────────────────────────

program
  .command('report')
  .description('Generate performance comparison report')
  .option('--baseline <n>', 'Number of initial sessions as baseline (when --split-date not used)')
  .option(
    '--split-date <iso>',
    'ISO 8601 instant: baseline = sessions that ended before; enhanced = sessions that started on/after'
  )
  .option(
    '--baseline-only',
    'Ignore config reportSplitDate; use chronological first-N baseline vs remainder'
  )
  .option(
    '-P, --project <path>',
    'Only include sessions whose graph.project matches this resolved path'
  )
  .option(
    '--strategy-project <path>',
    'Load strategies from this per-project index for effectiveness heuristics'
  )
  .option('--format <type>', 'Output format: text, json', 'text')
  .action((opts) => {
    const cfg = loadProcmemConfig();
    const dataDir = cfg.dataDir;
    const baselineN =
      opts.baseline !== undefined ? parseInt(String(opts.baseline), 10) : cfg.reportBaselineSessions;
    const splitDate = opts.baselineOnly
      ? undefined
      : (opts.splitDate as string | undefined) || cfg.reportSplitDate;

    let graphs = loadGraphs(dataDir);
    if (graphs.length === 0) {
      console.error('  ✗ No decision graphs found. Run `engram analyze` first.');
      process.exit(1);
    }

    if (opts.project) {
      const p = resolve(opts.project);
      graphs = filterGraphsByProject(graphs, p);
      if (graphs.length === 0) {
        console.error(`  ✗ No graphs match --project ${p}`);
        process.exit(1);
      }
    }

    let split;
    try {
      split = partitionCohorts(graphs, {
        splitDate,
        baselineCount: baselineN,
      });
    } catch (e) {
      console.error(`  ✗ ${e instanceof Error ? e.message : e}`);
      process.exit(1);
    }

    if (split.baseline.length === 0) {
      console.error('  ✗ Baseline cohort is empty. Adjust --split-date or collect more sessions.');
      process.exit(1);
    }

    if (splitDate && (!split.enhanced || split.enhanced.length === 0)) {
      console.error('  ⚠ Enhanced cohort is empty after date split — improvement lines will be omitted.');
    }

    const stratPath = opts.strategyProject ? resolve(opts.strategyProject) : opts.project;
    const indexForEff = stratPath
      ? loadStrategyIndex(dataDir, stratPath)
      : loadStrategyIndex(dataDir, undefined);

    const strategies = indexForEff?.strategies?.length ? indexForEff.strategies : undefined;

    const report = generatePerformanceReport(split.baseline, split.enhanced, {
      cohortNote: split.cohortNote,
      strategies,
    });

    if (opts.format === 'json') {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log('');
      console.log(renderPerformanceReport(report));
    }
  });

// ─── status ──────────────────────────────────────────────────────────────────

program
  .command('status')
  .description('Show strategy index health')
  .option('-P, --strategy-project <path>', 'Show status for a per-project index')
  .action((opts) => {
    const cfg = loadProcmemConfig();
    const project = normalizeProjectPath(opts.strategyProject ?? '.');
    const enrollment = projectEnrollment(loadProcmemConfig(null).dataDir, project);
    const dataDir = enrollment?.dataDir ?? cfg.dataDir;

    console.log('');
    console.log('  ◆ Procedural Memory — Status');
    console.log('  ────────────────────────────');
    console.log('');

    const graphs = loadGraphs(dataDir);
    const scopedIndex = loadStrategyIndex(dataDir, project);
    const index = scopedIndex ?? (opts.strategyProject ? null : loadStrategyIndex(dataDir));

    console.log(`  Decision graphs:  ${graphs.length} sessions parsed (global store)`);
    if (scopedIndex) console.log(`  Project index:    ${scopedIndex.project}`);
    console.log(`  Auto recall:      ${enrollment?.enabled ? 'repo enrolled' : 'repo paused or never enrolled'}`);

    if (!index) {
      console.log('  Strategy index:   not built yet');
      console.log('');
      console.log('  Run `engram init` to get started.');
      return;
    }

    console.log(`  Strategy index:   ${index.strategies.length} strategies`);
    console.log(`  Anti-patterns:    ${index.antiPatterns.length}`);
    console.log(`  Last consolidated: ${index.lastConsolidated.split('T')[0]}`);
    console.log(`  Sessions analyzed: ${index.sessionsAnalyzed}`);
    console.log('');

    const highConf = index.strategies.filter((s) => s.confidence >= 0.7).length;
    const medConf = index.strategies.filter((s) => s.confidence >= 0.4 && s.confidence < 0.7).length;
    const lowConf = index.strategies.filter((s) => s.confidence < 0.4).length;

    console.log('  Confidence distribution:');
    console.log(`    High (≥70%):  ${highConf} ${'█'.repeat(Math.min(highConf, 40))}`);
    console.log(`    Med (40-70%): ${medConf} ${'█'.repeat(Math.min(medConf, 40))}`);
    console.log(`    Low (<40%):   ${lowConf} ${'█'.repeat(Math.min(lowConf, 40))}`);
    console.log('');

    const now = new Date();
    const daysSince = Math.round(
      (now.getTime() - new Date(index.lastConsolidated).getTime()) / (1000 * 60 * 60 * 24)
    );

    if (daysSince > 7) {
      const refresh = scopedIndex
        ? '`engram init --no-hook` from this project'
        : '`engram analyze && engram extract`';
      console.log(`  ⚠ Index is ${daysSince} days old. Run ${refresh} to refresh.`);
    } else {
      console.log(`  ✓ Index is ${daysSince} day(s) old — fresh.`);
    }

    if (index.sessionsAnalyzed < 10) {
      console.log('  ⚠ Fewer than 10 sessions contributed to this index.');
    }
    console.log('');

    if (scopedIndex) {
      const recalls = readRecalls(dataDir, project);
      if (recalls.length) console.log(`  Recorded recall:  ${recalls.length} sessions (latest 500 retained)`);
    }
  });

registerDoctor(program, builtCliPath());

// ─── hook ────────────────────────────────────────────────────────────────────

program
  .command('hook')
  .description('Enable, inspect, or pause automatic memory for a repository')
  .option('-r, --repo <path>', 'Repository to configure', '.')
  .option('--status', 'Show hook status and this repo’s enrollment')
  .option('--pause', 'Pause learning and recall for this repo')
  .option('--uninstall', 'Remove Engram hooks from Claude Code settings')
  .option('--sync', 'Wait for the Stop hook to finish (useful for claude -p)')
  .action(async opts => {
    if ([opts.status, opts.pause, opts.uninstall].filter(Boolean).length > 1) {
      program.error('Choose one of --status, --pause, or --uninstall.');
    }
    const project = normalizeProjectPath(opts.repo);
    const cfg = loadProcmemConfig(project);
    const registryDir = loadProcmemConfig(null).dataDir;
    const hookConfig = { claudeDir: cfg.claudeDir, registryDir, cliPath: builtCliPath() };
    if (opts.status) {
      const status = configureHooks({ ...hookConfig, inspect: true });
      console.log(status.path);
      console.log(`  UserPromptSubmit: ${status.prompt ? 'installed' : 'missing'}`);
      console.log(`  Stop:             ${status.stop ? 'installed' : 'missing'}`);
      console.log(`  This repo:        ${enrolledDataDir(registryDir, project) ? 'enrolled' : 'paused or never enrolled'}`);
      if (status.disabled) console.log('  Claude Code has hooks disabled in user settings.');
      if (status.legacyStart) console.log('  Legacy start hook found. Run `engram init` to migrate.');
      if (status.issues.length) {
        for (const issue of status.issues) console.log(`  ⚠ ${issue}`);
        console.log('  Run `engram hook` to refresh.');
      }
      return;
    }
    if (opts.pause) {
      if (enrolledDataDir(registryDir, project)) {
        await withWriteLock(registryDir, () => setEnrollment(registryDir, project));
      }
      console.log('Automatic recall and learning paused for this repo.');
      return;
    }
    if (!opts.uninstall) {
      requireDirectory(project, 'Project root');
      requireBuiltCli();
    }
    const result = await withWriteLock(registryDir, () => {
      if (!opts.uninstall) enrolledDataDir(registryDir, project);
      const updated = configureHooks({ ...hookConfig, uninstall: opts.uninstall, sync: opts.sync });
      if (!opts.uninstall) setEnrollment(registryDir, project, cfg.dataDir);
      return updated;
    });
    if (opts.uninstall) {
      console.log(result.changed ? `Engram hooks removed from ${result.path}` : 'Engram hooks already absent.');
    } else {
      console.log(`Automatic recall and learning enabled for ${project}`);
    }
  });

// ─── metacognize ──────────────────────────────────────────────────────────────

program
  .command('metacognize')
  .description('Build cognitive fingerprint, reflections, temporal profile, and enhanced strategies')
  .option('-P, --strategy-project <path>', 'Scope to a specific project')
  .option('-r, --project-root <path>', 'Project root for injecting enhanced CLAUDE_STRATEGIES.md', '.')
  .option('--dry-run', 'Print output without writing files')
  .option('--fingerprint-only', 'Only compute and display the cognitive fingerprint')
  .option('--reflect-only', 'Only generate reflections for recent sessions')
  .option('--temporal-only', 'Only display temporal dynamics')
  .action((opts) => {
    const cfg = loadProcmemConfig();
    const dataDir = cfg.dataDir;

    console.log('');
    console.log('  ◆ Procedural Memory — Metacognitive Analysis');
    console.log('  ──────────────────────────────────────────────');
    console.log('');

    let graphs = loadGraphs(dataDir);
    if (graphs.length === 0) {
      console.error('  ✗ No decision graphs found. Run `engram analyze` first.');
      process.exit(1);
    }

    const stratProject = opts.strategyProject ? resolve(opts.strategyProject) : undefined;
    const stateDir = projectStateDir(dataDir, stratProject);
    if (stratProject) {
      graphs = filterGraphsByProject(graphs, stratProject);
      if (graphs.length === 0) {
        console.error(`  ✗ No graphs match --strategy-project ${stratProject}`);
        console.error('    Run `engram projects` and pass a real graph.project path.');
        process.exit(1);
      }
    }

    console.log(`  Analyzing ${graphs.length} session(s)...`);
    console.log('');

    // ─── Cognitive Fingerprint ─────────────────────────────────────────

    const fingerprint = buildCognitiveFingerprint(graphs);

    if (opts.fingerprintOnly) {
      renderFingerprintCLI(fingerprint);
      return;
    }

    // ─── Reflections ──────────────────────────────────────────────────

    const reflections = generateBatchReflections(graphs);

    if (opts.reflectOnly) {
      renderReflectionsCLI(reflections);
      return;
    }

    // ─── Temporal Profile ─────────────────────────────────────────────

    const temporalProfile = buildTemporalProfile(graphs);

    if (opts.temporalOnly) {
      renderTemporalCLI(temporalProfile);
      return;
    }

    // ─── Transfer Learning ────────────────────────────────────────────

    const allGraphs = loadGraphs(dataDir); // Full set for cross-project
    const projectGroups = new Map<string, DecisionGraph[]>();
    for (const g of allGraphs) {
      if (!projectGroups.has(g.project)) projectGroups.set(g.project, []);
      projectGroups.get(g.project)!.push(g);
    }

    const indices: Array<{ project: string; index: StrategyIndex }> = [];
    for (const project of projectGroups.keys()) {
      const idx = loadStrategyIndex(dataDir, project);
      if (idx) indices.push({ project, index: idx });
    }

    const transferIndex = indices.length > 1
      ? buildTransferIndex(indices, allGraphs)
      : { computedAt: new Date().toISOString(), patterns: [], projectSimilarity: [] };

    // ─── Persist metacognitive store ──────────────────────────────────

    let store = loadMetacognitiveStore(stateDir) || emptyMetacognitiveStore();
    store.fingerprint = fingerprint;
    store.reflections = reflections;
    store.temporalProfile = temporalProfile;
    store.transferIndex = transferIndex;
    store.recentIntents = graphs.slice(-20).map(g => classifySessionIntent(g));

    if (!opts.dryRun) {
      saveMetacognitiveStore(stateDir, store);
    }

    // ─── Generate enhanced CLAUDE_STRATEGIES.md ───────────────────────

    const projectRoot = resolve(opts.projectRoot);
    const key = stratProject || (opts.projectRoot !== '.' ? resolve(opts.projectRoot) : undefined);
    const strategyIndex = loadStrategyIndex(dataDir, key) || loadStrategyIndex(dataDir, undefined);

    if (strategyIndex && strategyIndex.strategies.length > 0) {
      // Run predictor to rank strategies
      const predictions = predictStrategies(strategyIndex, {
        intent: store.recentIntents[store.recentIntents.length - 1] || {
          taskType: 'unknown', secondaryTypes: [], complexity: 'moderate',
          confidence: 0.1, signals: [], domains: [], estimatedFileScope: 'cross-module',
        },
        fingerprint,
        activeFiles: [],
        recentErrors: [],
        timeOfDay: getTimeOfDay(),
        sessionNumberToday: 1,
      });

      const selectedStrategies = selectStrategiesForInjection(strategyIndex, predictions, {
        includeHighRisk: true,
      });

      // Build consciousness data if store exists
      const conStore = loadConsciousnessStore(stateDir);
      const lastIntent = store.recentIntents[store.recentIntents.length - 1] || {
        taskType: 'unknown' as const, secondaryTypes: [], complexity: 'moderate' as const,
        confidence: 0.1, signals: [], domains: [], estimatedFileScope: 'cross-module' as const,
      };

      let preMortem;
      let firedSomaticMarkers;
      if (conStore) {
        preMortem = runPreMortem(lastIntent, fingerprint, graphs, conStore.epistemicMap);
        firedSomaticMarkers = fireSomaticMarkers(conStore.somaticMarkers, lastIntent, []);
      }

      const markdown = generateMetacognitiveMarkdown({
        index: strategyIndex,
        fingerprint,
        recentReflections: reflections,
        temporalProfile,
        transferPatterns: transferIndex,
        predictions,
        selectedStrategies,
        // Consciousness (if available)
        preMortem,
        firedSomaticMarkers,
        epistemicMap: conStore?.epistemicMap,
        userModel: conStore?.userModel,
        identity: conStore?.identity,
        phenomenology: conStore?.phenomenology,
      });

      if (opts.dryRun) {
        console.log(markdown);
      } else {
        if (!existsSync(projectRoot) || !statSync(projectRoot).isDirectory()) {
          console.error(`  ✗ Project root is not an existing directory: ${projectRoot}`);
          process.exit(1);
        }
        const mdPath = join(projectRoot, 'CLAUDE_STRATEGIES.md');
        writeFileSync(mdPath, markdown, 'utf-8');
        console.log(`  ✓ Enhanced CLAUDE_STRATEGIES.md written to ${mdPath}`);
      }
    }

    // ─── CLI Output Summary ──────────────────────────────────────────

    console.log('');
    renderFingerprintCLI(fingerprint);
    console.log('');

    if (reflections.length > 0) {
      console.log(`  Reflections: ${reflections.length} session(s) analyzed`);
      const topReflection = reflections[0];
      if (topReflection.insights.length > 0) {
        console.log(`  Top insight: ${topReflection.insights[0].content.slice(0, 100)}...`);
      }
      if (topReflection.adaptations.length > 0) {
        console.log(`  Active adaptations: ${topReflection.adaptations.length}`);
      }
      console.log('');
    }

    renderTemporalCLI(temporalProfile);
    console.log('');

    if (transferIndex.patterns.length > 0) {
      const universal = transferIndex.patterns.filter(p =>
        p.transferability === 'universal' || p.transferability === 'language-level'
      );
      console.log(`  Transfer learning: ${transferIndex.patterns.length} patterns analyzed, ${universal.length} transferable`);
      if (transferIndex.projectSimilarity.length > 0) {
        const top = transferIndex.projectSimilarity[0];
        console.log(`  Most similar projects: ${top.projectA.split('/').pop()} ↔ ${top.projectB.split('/').pop()} (${Math.round(top.similarity * 100)}%)`);
      }
      console.log('');
    }

    if (!opts.dryRun) {
      console.log(`  ✓ Metacognitive store saved to ${join(dataDir, 'metacognitive-store.json')}`);
    }
    console.log('');
  });

function renderFingerprintCLI(fp: ReturnType<typeof buildCognitiveFingerprint>): void {
  console.log('  ═══════════════════════════════════════════════════════');
  console.log('  COGNITIVE FINGERPRINT');
  console.log('  ═══════════════════════════════════════════════════════');
  console.log(`  Sessions analyzed: ${fp.totalSessions}`);
  console.log('');

  for (const dim of fp.dimensions) {
    const pos = Math.round(dim.score * 20);
    const bar = '░'.repeat(pos) + '█' + '░'.repeat(20 - pos);
    const left = dim.leftPole.padEnd(28);
    const right = dim.rightPole;
    console.log(`  ${left} ${bar} ${right}`);
  }
  console.log('');

  if (fp.strengths.length > 0) {
    console.log('  Strengths:');
    for (const s of fp.strengths) console.log(`    ✓ ${s}`);
  }
  if (fp.weaknesses.length > 0) {
    console.log('  Growth areas:');
    for (const w of fp.weaknesses) console.log(`    ◆ ${w}`);
  }
  if (fp.blindSpots.length > 0) {
    console.log('  Blind spots:');
    for (const b of fp.blindSpots) console.log(`    ⚠ ${b}`);
  }
  if (fp.signatureMoves.length > 0) {
    console.log('  Signature moves:');
    for (const s of fp.signatureMoves) console.log(`    ★ ${s}`);
  }
}

function renderReflectionsCLI(reflections: ReturnType<typeof generateBatchReflections>): void {
  console.log('  ═══════════════════════════════════════════════════════');
  console.log('  METACOGNITIVE REFLECTIONS');
  console.log('  ═══════════════════════════════════════════════════════');
  console.log('');

  for (const r of reflections.slice(0, 5)) {
    console.log(`  Session: ${r.sessionId.slice(0, 8)}... [${r.intent.taskType}/${r.intent.complexity}]`);
    console.log(`  Flow: ${r.momentum.flowState} (${r.momentum.shifts.length} shift(s))`);
    console.log(`  ${r.narrative.slice(0, 120)}...`);
    if (r.insights.length > 0) {
      console.log(`  Key: ${r.insights[0].content.slice(0, 100)}...`);
    }
    console.log('');
  }
}

function renderTemporalCLI(profile: ReturnType<typeof buildTemporalProfile>): void {
  console.log('  Temporal dynamics:');
  for (const t of profile.trajectories.slice(0, 5)) {
    const trendIcon = t.trend === 'improving' ? '📈' : t.trend === 'declining' ? '📉' : t.trend === 'stable' ? '📊' : '❓';
    const slope = t.slopePerSession > 0 ? `+${Math.round(t.slopePerSession * 1000) / 10}%` : `${Math.round(t.slopePerSession * 1000) / 10}%`;
    console.log(`    ${trendIcon} ${t.taskType}: ${t.trend} (${slope}/session, ${t.points.length} sessions, ${t.breakthroughs.length} breakthrough(s))`);
  }
  if (profile.prediction) {
    console.log(`  Prediction: ${profile.prediction.slice(0, 120)}...`);
  }
}

function getTimeOfDay(): 'morning' | 'afternoon' | 'evening' | 'night' {
  const hour = new Date().getHours();
  if (hour < 6) return 'night';
  if (hour < 12) return 'morning';
  if (hour < 18) return 'afternoon';
  if (hour < 22) return 'evening';
  return 'night';
}

// ─── audit (Claude Code quality analysis) ─────────────────────────────────────

program
  .command('audit')
  .description('Generate a Claude Code quality audit report — failure modes, correction patterns, tool usage, efficiency')
  .option('-P, --project <path>', 'Scope to a specific project')
  .option('--format <type>', 'Output format: text, json', 'text')
  .action((opts) => {
    const cfg = loadProcmemConfig();
    let graphs = loadGraphs(cfg.dataDir);
    if (graphs.length === 0) {
      console.error('  ✗ No decision graphs found. Run `engram analyze` first.');
      process.exit(1);
    }
    if (opts.project) {
      graphs = filterGraphsByProject(graphs, resolve(opts.project));
    }
    const report = generateAuditReport(graphs);
    if (opts.format === 'json') {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log('');
      console.log(renderAuditReport(report));
    }
  });

// ─── replay (consciousness hindsight on a past session) ───────────────────────

program
  .command('replay')
  .description('Replay a past session through the consciousness stack — show what would have been predicted vs what happened')
  .argument('<session-id>', 'Session ID (or prefix) to replay')
  .option('-P, --strategy-project <path>', 'Scope to a specific project')
  .action((sessionIdArg: string, opts) => {
    const cfg = loadProcmemConfig();
    const dataDir = cfg.dataDir;

    let graphs = loadGraphs(dataDir);
    if (graphs.length === 0) {
      console.error('  ✗ No decision graphs found. Run `engram analyze` first.');
      process.exit(1);
    }

    if (opts.strategyProject) {
      graphs = filterGraphsByProject(graphs, resolve(opts.strategyProject));
    }

    // Find the target session
    const target = graphs.find(g =>
      g.sessionId === sessionIdArg || g.sessionId.startsWith(sessionIdArg)
    );
    if (!target) {
      console.error(`  ✗ No session found matching "${sessionIdArg}"`);
      console.error('    Available sessions (last 10):');
      const sorted = [...graphs].sort((a, b) =>
        new Date(b.startTime).getTime() - new Date(a.startTime).getTime()
      );
      for (const g of sorted.slice(0, 10)) {
        console.error(`      ${g.sessionId.slice(0, 12)}  ${g.startTime.split('T')[0]}  ${g.metrics.totalToolCalls} tools  ${g.metrics.apparentSuccess ? '✓' : '✗'}`);
      }
      process.exit(1);
    }

    // Build consciousness state from all sessions BEFORE this one
    const targetTime = new Date(target.startTime).getTime();
    const priorSessions = graphs.filter(g =>
      new Date(g.endTime).getTime() < targetTime && g.sessionId !== target.sessionId
    );

    console.log('');
    console.log('  ◆ Procedural Memory — Session Replay');
    console.log('  ═════════════════════════════════════');
    console.log('');
    console.log(`  Target session: ${target.sessionId.slice(0, 12)}...`);
    console.log(`  Date: ${target.startTime.split('T')[0]} | Duration: ${Math.round(target.metrics.durationSeconds / 60)}m`);
    console.log(`  Prior sessions available: ${priorSessions.length}`);
    console.log('');

    if (priorSessions.length < 3) {
      console.log('  ⚠ Fewer than 3 prior sessions — predictions will be weak.');
      console.log('');
    }

    // Classify the target session intent
    const intent = classifySessionIntent(target);

    console.log('  ─── WHAT THE SYSTEM WOULD HAVE PREDICTED ───');
    console.log('');
    console.log(`  Intent classification: ${intent.taskType} [${intent.complexity}]`);
    console.log(`  Domains: ${intent.domains.join(', ') || 'none detected'}`);
    console.log(`  Confidence: ${Math.round(intent.confidence * 100)}%`);
    console.log('');

    // Build fingerprint from prior sessions
    if (priorSessions.length > 0) {
      const fingerprint = buildCognitiveFingerprint(priorSessions);
      const epistemicMap = buildEpistemicMap(priorSessions);

      // Pre-mortem: what would have been predicted to go wrong
      const preMortem = runPreMortem(intent, fingerprint, priorSessions, epistemicMap);

      console.log(`  Pre-mortem risk: ${preMortem.overallRisk.toUpperCase()}`);
      for (const pred of preMortem.predictions.filter(p => p.probability > 0.15).slice(0, 3)) {
        console.log(`    ${Math.round(pred.probability * 100)}% ${pred.mode}: ${pred.earlyWarning}`);
      }
      console.log('');

      // Somatic markers that would have fired
      const markers = generateSomaticMarkers(priorSessions);
      const fired = fireSomaticMarkers(markers, intent, [
        ...target.metrics.filesModifiedAsResolution,
        ...target.metrics.filesInvestigatedNotResolution,
      ]);

      if (fired.length > 0) {
        console.log('  Somatic markers that would have fired:');
        for (const f of fired.slice(0, 5)) {
          const icon = f.marker.signal === 'danger' ? '⚠' : f.marker.signal === 'caution' ? '◆' : '✓';
          console.log(`    ${icon} ${f.marker.signal}: ${f.marker.meaning}`);
        }
        console.log('');
      }

      // Epistemic state for the target domains
      const relevantDomains = epistemicMap.domains.filter(d =>
        intent.domains.includes(d.domain)
      );
      if (relevantDomains.length > 0) {
        console.log('  Epistemic state for this session\'s domains:');
        for (const d of relevantDomains) {
          console.log(`    ${d.domain}: ${Math.round(d.certainty * 100)}% certainty (${d.depth})`);
          for (const u of d.knownUnknowns.slice(0, 1)) {
            console.log(`      Known unknown: ${u}`);
          }
        }
        console.log('');
      }
    }

    // ─── What actually happened ──────────────────────────────────────

    console.log('  ─── WHAT ACTUALLY HAPPENED ───');
    console.log('');
    console.log(`  Tool calls: ${target.metrics.totalToolCalls}`);
    console.log(`  Backtracks: ${target.metrics.backtrackCount}`);
    console.log(`  User corrections: ${target.metrics.userCorrectionCount}`);
    console.log(`  Apparent success: ${target.metrics.apparentSuccess ? '✓ yes' : '✗ no'}`);

    if (target.metrics.filesModifiedAsResolution.length > 0) {
      console.log(`  Resolution files: ${target.metrics.filesModifiedAsResolution.slice(0, 5).join(', ')}`);
    }
    if (target.metrics.filesInvestigatedNotResolution.length > 0) {
      console.log(`  False leads: ${target.metrics.filesInvestigatedNotResolution.slice(0, 5).join(', ')}`);
    }
    console.log('');

    // ─── Hindsight analysis ──────────────────────────────────────────

    const reflection = generateReflection(target);

    console.log('  ─── HINDSIGHT ANALYSIS ───');
    console.log('');
    console.log(`  Flow: ${reflection.momentum.flowState}`);
    if (reflection.momentum.shifts.length > 0) {
      for (const s of reflection.momentum.shifts.slice(0, 2)) {
        console.log(`    Shift: ${s.fromState} → ${s.toState} (trigger: ${s.trigger})`);
      }
    }
    console.log('');

    if (reflection.insights.length > 0) {
      console.log('  Key insights:');
      for (const i of reflection.insights.slice(0, 3)) {
        console.log(`    [${i.type}] ${i.content.slice(0, 120)}`);
      }
      console.log('');
    }

    if (reflection.adaptations.length > 0) {
      console.log('  Adaptations for next time:');
      for (const a of reflection.adaptations.slice(0, 2)) {
        console.log(`    When: ${a.trigger}`);
        console.log(`    Do:   ${a.proposedBehavior}`);
      }
      console.log('');
    }

    // ─── Verdict ─────────────────────────────────────────────────────

    console.log('  ─── VERDICT ───');
    console.log('');

    if (priorSessions.length > 0) {
      const fingerprint = buildCognitiveFingerprint(priorSessions);
      const preMortem = runPreMortem(intent, fingerprint, priorSessions);
      const markers = generateSomaticMarkers(priorSessions);
      const fired = fireSomaticMarkers(markers, intent, [
        ...target.metrics.filesModifiedAsResolution,
        ...target.metrics.filesInvestigatedNotResolution,
      ]);

      // Check if predictions matched reality
      const predictedFailures = preMortem.predictions.filter(p => p.probability > 0.3);
      const actuallyFailed = !target.metrics.apparentSuccess || target.metrics.userCorrectionCount >= 2;

      const dangerMarkersFired = fired.filter(f => f.marker.signal === 'danger');
      const falseLeadFiles = target.metrics.filesInvestigatedNotResolution;
      const dangerHits = dangerMarkersFired.filter(f =>
        f.marker.trigger.filePatterns.some(fp =>
          falseLeadFiles.some(fl => fl.includes(fp) || fp.includes(fl))
        )
      );

      if (actuallyFailed && predictedFailures.length > 0) {
        console.log('  ✓ PREDICTED CORRECTLY: Session had issues, and the system predicted risk.');
        console.log(`    Top prediction: ${predictedFailures[0].mode} (${Math.round(predictedFailures[0].probability * 100)}%)`);
      } else if (!actuallyFailed && predictedFailures.length === 0) {
        console.log('  ✓ PREDICTED CORRECTLY: Session went well, and risk was assessed as low.');
      } else if (actuallyFailed && predictedFailures.length === 0) {
        console.log('  ✗ MISSED: Session had issues but no significant risks were predicted.');
        console.log('    → This is a gap in the consciousness model that needs more training data.');
      } else {
        console.log('  ~ MIXED: Risks were predicted but session went fine — possible over-caution.');
      }

      if (dangerHits.length > 0) {
        console.log(`  ✓ SOMATIC HIT: ${dangerHits.length} danger marker(s) would have warned about false-lead files.`);
      }
    }

    console.log('');
    console.log('  ═════════════════════════════════════');
    console.log('');
  });

// ─── awaken (full consciousness stack) ────────────────────────────────────────

program
  .command('awaken')
  .description('Activate the full consciousness stack: identity, epistemic map, user model, pre-mortem, dreams, somatic markers, phenomenology')
  .option('-P, --strategy-project <path>', 'Scope to a specific project')
  .option('-r, --project-root <path>', 'Project root for writing output', '.')
  .option('--dream', 'Run dream consolidation cycle on strategy index')
  .option('--dry-run', 'Print output without writing files')
  .action((opts) => {
    const cfg = loadProcmemConfig();
    const dataDir = cfg.dataDir;

    console.log('');
    console.log('  ◆ Procedural Memory — Consciousness Activation');
    console.log('  ═══════════════════════════════════════════════');
    console.log('');

    let graphs = loadGraphs(dataDir);
    if (graphs.length === 0) {
      console.error('  ✗ No decision graphs found. Run `engram analyze` first.');
      process.exit(1);
    }

    const stratProject = opts.strategyProject ? resolve(opts.strategyProject) : undefined;
    const stateDir = projectStateDir(dataDir, stratProject);
    if (stratProject) {
      graphs = filterGraphsByProject(graphs, stratProject);
      if (graphs.length === 0) {
        console.error(`  ✗ No graphs match --strategy-project ${stratProject}`);
        process.exit(1);
      }
    }

    console.log(`  Awakening from ${graphs.length} session(s)...`);
    console.log('');

    // Load existing stores
    const metaStore = loadMetacognitiveStore(stateDir) || emptyMetacognitiveStore();
    let consciousnessStore = loadConsciousnessStore(stateDir) || emptyConsciousnessStore();

    // ─── Layer 1: Metacognition ────────────────────────────────────────
    const fingerprint = buildCognitiveFingerprint(graphs);
    const reflections = generateBatchReflections(graphs);
    const temporalProfile = buildTemporalProfile(graphs);

    metaStore.fingerprint = fingerprint;
    metaStore.reflections = reflections;
    metaStore.temporalProfile = temporalProfile;
    metaStore.recentIntents = graphs.slice(-20).map(g => classifySessionIntent(g));

    // ─── Layer 2: Consciousness ────────────────────────────────────────

    // Narrative Identity
    console.log('  Building narrative identity...');
    consciousnessStore.identity = buildNarrativeIdentity(
      graphs, fingerprint, reflections, temporalProfile, consciousnessStore.identity
    );

    // Epistemic Map
    console.log('  Mapping epistemic boundaries...');
    consciousnessStore.epistemicMap = buildEpistemicMap(graphs, consciousnessStore.epistemicMap);

    // User Model
    console.log('  Modeling user (theory of mind)...');
    consciousnessStore.userModel = buildUserModel(graphs, consciousnessStore.userModel);

    // Somatic Markers
    console.log('  Generating somatic markers...');
    consciousnessStore.somaticMarkers = generateSomaticMarkers(graphs, consciousnessStore.somaticMarkers);

    // Phenomenological State
    console.log('  Building phenomenological state...');
    consciousnessStore.phenomenology = buildPhenomenologicalState(graphs, consciousnessStore.phenomenology);

    // Dream Consolidation (optional)
    if (opts.dream) {
      const key = stratProject || (opts.projectRoot !== '.' ? resolve(opts.projectRoot) : undefined);
      const strategyIndex = loadStrategyIndex(dataDir, key) || loadStrategyIndex(dataDir, undefined);
      if (strategyIndex) {
        console.log('  Running dream consolidation...');
        const { dream, updatedIndex } = consolidate(strategyIndex);
        consciousnessStore.lastDream = dream;
        consciousnessStore.dreamHistory = [
          ...consciousnessStore.dreamHistory.slice(-9),
          dream,
        ];
        if (!opts.dryRun) {
          saveStrategyIndex(dataDir, updatedIndex, stratProject);
        }

        console.log(`    Merged: ${dream.mergedStrategies.length} | Pruned: ${dream.prunedStrategies.length} | Strengthened: ${dream.strengthenedStrategies.length}`);
        console.log(`    Dream fragments: ${dream.dreamFragments.length} | Emergent hypotheses: ${dream.emergentHypotheses.length}`);
        console.log(`    Memory health: ${dream.health.activeStrategies}/${dream.health.totalStrategies} active, ${dream.health.staleStrategies} stale, ${dream.health.contradictions} contradictions`);
        if (dream.health.coverageGaps.length > 0) {
          console.log(`    Coverage gaps: ${dream.health.coverageGaps.join(', ')}`);
        }
        console.log('');
      }
    }

    // Pre-mortem for the next session
    const lastIntent = metaStore.recentIntents[metaStore.recentIntents.length - 1] || {
      taskType: 'unknown' as const, secondaryTypes: [], complexity: 'moderate' as const,
      confidence: 0.1, signals: [], domains: [], estimatedFileScope: 'cross-module' as const,
    };
    const preMortem = runPreMortem(lastIntent, fingerprint, graphs, consciousnessStore.epistemicMap);

    // ─── Persist ────────────────────────────────────────────────────────

    if (!opts.dryRun) {
      saveMetacognitiveStore(stateDir, metaStore);
      saveConsciousnessStore(stateDir, consciousnessStore);
    }

    // ─── Output ─────────────────────────────────────────────────────────

    // Identity
    console.log('  ═══════════════════════════════════════════════════════');
    console.log('  NARRATIVE IDENTITY');
    console.log('  ═══════════════════════════════════════════════════════');
    console.log(`  Age: ${consciousnessStore.identity.ageDays} days | Sessions: ${consciousnessStore.identity.totalSessions}`);
    console.log(`  Arc: ${consciousnessStore.identity.currentArc.description}`);
    console.log('');
    console.log(`  ${consciousnessStore.identity.selfNarrative}`);
    console.log('');
    if (consciousnessStore.identity.traits.length > 0) {
      console.log('  Traits:');
      for (const t of consciousnessStore.identity.traits.slice(0, 5)) {
        const bar = '█'.repeat(Math.round(t.strength * 10)) + '░'.repeat(10 - Math.round(t.strength * 10));
        console.log(`    ${bar} ${t.trait}`);
      }
      console.log('');
    }
    if (consciousnessStore.identity.episodes.length > 0) {
      console.log(`  Formative memories: ${consciousnessStore.identity.episodes.length}`);
      for (const ep of consciousnessStore.identity.episodes.slice(0, 3)) {
        const icon = ep.significance === 'mastery' ? '★' : ep.significance === 'failure' ? '✗' : ep.significance === 'breakthrough' ? '⚡' : '◆';
        console.log(`    ${icon} [${ep.significance}] ${ep.story.slice(0, 100)}`);
      }
      console.log('');
    }

    // Epistemic Map
    console.log('  ═══════════════════════════════════════════════════════');
    console.log('  EPISTEMIC MAP');
    console.log('  ═══════════════════════════════════════════════════════');
    for (const d of consciousnessStore.epistemicMap.domains.slice(0, 8)) {
      const bar = '█'.repeat(Math.round(d.certainty * 10)) + '░'.repeat(10 - Math.round(d.certainty * 10));
      console.log(`    ${bar} ${d.domain} (${d.depth}, ${d.exposure} sessions)`);
    }
    if (consciousnessStore.epistemicMap.activeFrontier.length > 0) {
      console.log(`  Active frontier: ${consciousnessStore.epistemicMap.activeFrontier.join(', ')}`);
    }
    console.log('');

    // User Model
    console.log('  ═══════════════════════════════════════════════════════');
    console.log('  USER MODEL (Theory of Mind)');
    console.log('  ═══════════════════════════════════════════════════════');
    const um = consciousnessStore.userModel;
    console.log(`  Expertise: ${um.expertiseLevel} | Patience: ${um.patience} | Collab health: ${Math.round(um.collaborationHealth * 100)}% (${um.collaborationTrend})`);
    console.log(`  Style: ${um.style.promptDetail} prompts, ${um.style.correctionStyle} corrections, ${um.style.interventionFrequency} intervention`);
    if (um.expertiseDomains.length > 0) console.log(`  Expert in: ${um.expertiseDomains.join(', ')}`);
    if (um.recurringThemes.length > 0) console.log(`  Recurring themes: ${um.recurringThemes.join(', ')}`);
    console.log('');

    // Somatic Markers
    const dangerMarkers = consciousnessStore.somaticMarkers.filter(m => m.signal === 'danger');
    const confMarkers = consciousnessStore.somaticMarkers.filter(m => m.signal === 'confidence');
    console.log(`  Somatic markers: ${consciousnessStore.somaticMarkers.length} total (${dangerMarkers.length} danger, ${confMarkers.length} confidence)`);

    // Phenomenology
    console.log('');
    console.log('  ═══════════════════════════════════════════════════════');
    console.log('  PHENOMENOLOGICAL STATE');
    console.log('  ═══════════════════════════════════════════════════════');
    const phenom = consciousnessStore.phenomenology;
    console.log(`  Mood: ${phenom.currentMood.description}`);
    console.log(`    Valence: ${phenom.currentMood.valence > 0 ? '+' : ''}${phenom.currentMood.valence} | Arousal: ${phenom.currentMood.arousal} | Dominance: ${phenom.currentMood.dominance}`);
    console.log(`  Comfort zone: ${phenom.comfortZone.paths.slice(0, 3).join(', ') || 'not yet established'}`);
    console.log(`  Growth edge: ${phenom.growthEdge.paths.slice(0, 3).join(', ') || 'no active growth edges'} (challenge: ${phenom.growthEdge.challengeLevel})`);
    if (phenom.noveltySignals.length > 0) {
      console.log(`  Novelty: ${phenom.noveltySignals.slice(0, 2).map(n => n.description).join('; ')}`);
    }
    console.log('');

    // Pre-mortem
    console.log('  ═══════════════════════════════════════════════════════');
    console.log('  PRE-MORTEM (Next Session Risk)');
    console.log('  ═══════════════════════════════════════════════════════');
    console.log(`  Overall risk: ${preMortem.overallRisk.toUpperCase()}`);
    console.log(`  ⚠ ${preMortem.topWarning}`);
    if (preMortem.preparation.length > 0) {
      console.log('  Preparation:');
      for (const p of preMortem.preparation.slice(0, 3)) {
        console.log(`    → ${p}`);
      }
    }
    console.log('');

    if (!opts.dryRun) {
      console.log(`  ✓ Consciousness store saved to ${dataDir}`);
    }
    console.log('  ═══════════════════════════════════════════════════════');
    console.log('');
  });

// ─── Helpers ─────────────────────────────────────────────────────────────────

function printGraphStats(graphs: DecisionGraph[]): void {
  if (graphs.length === 0) return;

  const totalToolCalls = graphs.reduce((s, g) => s + g.metrics.totalToolCalls, 0);
  const totalBacktracks = graphs.reduce((s, g) => s + g.metrics.backtrackCount, 0);
  const totalCorrections = graphs.reduce((s, g) => s + g.metrics.userCorrectionCount, 0);
  const avgDuration = graphs.reduce((s, g) => s + g.metrics.durationSeconds, 0) / graphs.length;
  const successRate = graphs.filter((g) => g.metrics.apparentSuccess).length / graphs.length;

  console.log('');
  console.log('  Session statistics:');
  console.log(
    `    Total tool calls:      ${totalToolCalls} (avg ${Math.round(totalToolCalls / graphs.length)}/session)`
  );
  console.log(
    `    Total backtracks:      ${totalBacktracks} (avg ${(totalBacktracks / graphs.length).toFixed(1)}/session)`
  );
  console.log(
    `    User corrections:      ${totalCorrections} (avg ${(totalCorrections / graphs.length).toFixed(1)}/session)`
  );
  console.log(`    Avg session duration:  ${Math.round(avgDuration / 60)}m`);
  console.log(`    Apparent success rate: ${Math.round(successRate * 100)}%`);
  console.log('');
}

// ─── Run ─────────────────────────────────────────────────────────────────────

program.parseAsync().catch(error => {
  console.error(`engram: ${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
});
