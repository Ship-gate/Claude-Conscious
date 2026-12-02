/**
 * Strategy Extractor
 * ==================
 * Takes N DecisionGraphs and extracts procedural heuristics.
 *
 * Two extraction modes:
 * 1. Heuristic extraction — fast, regex/stats-based, no API calls
 * 2. LLM-powered extraction — uses Claude to find deeper patterns
 *
 * The heuristic mode runs first and catches the obvious patterns.
 * LLM mode runs on top for nuanced cross-session pattern detection.
 */

import { createHash } from 'crypto';
import { posix } from 'path';
import {
  type DecisionGraph,
  type DecisionNode,
  type Strategy,
  type AntiPattern,
  type OptimalPath,
  type StrategyIndex,
} from '../types/decision-graph';

// ─── Heuristic Pattern Extraction (no LLM needed) ───────────────────────────

/**
 * Extract anti-patterns: sequences where the agent took a wrong path,
 * got corrected (by user or self), and then found the right answer.
 */
export function extractAntiPatterns(graphs: DecisionGraph[]): AntiPattern[] {
  const patterns = new Map<string, { before: string[]; after: string[]; occurrences: AntiPattern['occurrences'] }>();

  for (const graph of graphs) {
    const { nodes } = graph;
    const seen = new Set<string>();
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      if (node.type !== 'correction' && node.type !== 'backtrack') continue;

      const beforeNodes: DecisionNode[] = [];
      for (let j = i - 1; j >= Math.max(0, i - 5); j--) {
        if (nodes[j].type === 'user_request' || nodes[j].type === 'correction' || nodes[j].type === 'backtrack') break;
        beforeNodes.push(nodes[j]);
      }
      const afterNodes: DecisionNode[] = [];
      for (let j = i + 1; j < Math.min(nodes.length, i + 11); j++) {
        if (['user_request', 'correction', 'escalation'].includes(nodes[j].type)) break;
        afterNodes.push(nodes[j]);
      }
      const after = projectFiles(afterNodes.flatMap(editPaths), graph.project).sort();
      const before = projectFiles(beforeNodes.flatMap(n => n.filesTouched), graph.project)
        .filter(file => !after.includes(file)).sort();

      if (!before.length || !after.length) continue;
      const key = stableId('detour', [before, after]);
      if (seen.has(key)) continue;
      seen.add(key);

      const pattern = patterns.get(key) ?? { before, after, occurrences: [] };
      if (pattern.occurrences.some(evidence => evidence.sessionId === graph.sessionId)) continue;
      pattern.occurrences.push({
        sessionId: graph.sessionId,
        wastedSteps: beforeNodes.filter(n => n.type === 'action').length,
        correctionSource: node.type === 'correction' ? 'user' : 'self',
      });
      patterns.set(key, pattern);
    }
  }

  return [...patterns.entries()].filter(([, data]) => data.occurrences.length >= 2).map(([id, data]) => {
    const average = data.occurrences.reduce((sum, evidence) => sum + evidence.wastedSteps, 0) / data.occurrences.length;
    return {
      id,
      triggerDescription: `Investigated first: ${data.before.join(', ')}`,
      incorrectApproach: `First investigated ${data.before.join(', ')}`,
      correctApproach: `Later targeted edits in ${data.after.join(', ')}`,
      avgWastedSteps: Math.round(average * 10) / 10,
      occurrences: data.occurrences,
      derivedStrategyId: id,
    };
  }).sort((a, b) => b.occurrences.length - a.occurrences.length || a.id.localeCompare(b.id));
}

export function editPaths(node: DecisionNode): string[] {
  if (node.filesEdited) return node.filesEdited;
  const tool = node.toolCall;
  // The original graph format only retained the first tool in a message.
  if (!tool || !['Write', 'Edit', 'MultiEdit'].includes(tool.name)) return [];
  const path = tool.input.file_path ?? tool.input.path;
  return typeof path === 'string' ? [path] : [];
}

/** Count files per distinct session within a directory. */
export function extractConvergencePatterns(
  graphs: DecisionGraph[]
): Array<{ module: string; frequentFiles: Array<{ file: string; frequency: number }>; sessionCount: number }> {
  const modules = new Map<string, Map<string, Set<string>>>();
  for (const graph of graphs) {
    const files = projectFiles([
      ...graph.metrics.filesModifiedAsResolution,
      ...graph.metrics.filesInvestigatedNotResolution,
    ], graph.project);
    for (const file of files) {
      const module = file.split('/').slice(0, 2).join('/');
      const directory = module === file ? posix.dirname(file) : module;
      const sessions = modules.get(directory) ?? new Map<string, Set<string>>();
      const touched = sessions.get(graph.sessionId) ?? new Set<string>();
      touched.add(file);
      sessions.set(graph.sessionId, touched);
      modules.set(directory, sessions);
    }
  }

  return [...modules.entries()].filter(([, sessions]) => sessions.size >= 2).map(([module, sessions]) => {
    const counts = new Map<string, number>();
    for (const files of sessions.values()) {
      for (const file of files) counts.set(file, (counts.get(file) ?? 0) + 1);
    }
    const frequentFiles = [...counts.entries()]
      .map(([file, count]) => ({ file, frequency: count / sessions.size }))
      .filter(file => file.frequency >= 0.5)
      .sort((a, b) => b.frequency - a.frequency || a.file.localeCompare(b.file));
    return { module, frequentFiles, sessionCount: sessions.size };
  });
}

/**
 * Reconstruct optimal paths: for each session, what's the minimum
 * number of steps if the agent knew the answer from the start?
 */
export function extractOptimalPaths(graphs: DecisionGraph[]): OptimalPath[] {
  return graphs
    .filter(g => g.metrics.totalToolCalls > 5) // Only analyze sessions with meaningful work
    .map(graph => {
      const { nodes, metrics } = graph;

      // Count "productive" actions: those touching files that ended up in resolution
      const productiveActions = nodes.filter(n =>
        n.type === 'action' &&
        n.filesTouched.some(f => metrics.filesModifiedAsResolution.includes(f))
      ).length;

      // Optimal path ≈ productive actions + 1 (for the initial read/investigation)
      const optimalSteps = Math.max(productiveActions, 1) + 1;
      const actualSteps = metrics.totalToolCalls;
      const efficiency = actualSteps > 0 ? optimalSteps / actualSteps : 1;

      // Find the "wrong turn" — first action that touches a false-lead file
      const wrongTurnNode = nodes.find(n =>
        n.type === 'action' &&
        n.filesTouched.some(f => metrics.filesInvestigatedNotResolution.includes(f)) &&
        !n.filesTouched.some(f => metrics.filesModifiedAsResolution.includes(f))
      );

      const keyInsight = wrongTurnNode
        ? `Agent investigated ${wrongTurnNode.filesTouched.join(', ')} but resolution was in ${metrics.filesModifiedAsResolution.join(', ')}`
        : `Session was relatively efficient`;

      return {
        sessionId: graph.sessionId,
        actualSteps,
        optimalSteps,
        efficiency: Math.round(efficiency * 100) / 100,
        keyInsight,
        wrongTurnNodeId: wrongTurnNode?.id,
        correctAlternative: `Should have gone directly to ${metrics.filesModifiedAsResolution.join(', ')}`,
      };
    })
    .filter(p => p.efficiency < 0.7); // Only keep sessions where significant waste occurred
}

/**
 * Convert anti-patterns and convergence patterns into actionable strategies.
 */
export function synthesizeStrategies(
  antiPatterns: AntiPattern[],
  convergencePatterns: ReturnType<typeof extractConvergencePatterns>,
  graphs: DecisionGraph[]
): Strategy[] {
  const byId = new Map(graphs.map(graph => [graph.sessionId, graph]));
  const strategies: Strategy[] = [];

  for (const pattern of antiPatterns) {
    const files = pathsInDescription(pattern.incorrectApproach);
    const targets = pathsInDescription(pattern.correctApproach);
    const markers = [...new Set([...files, ...targets])];
    const evidence = uniqueEvidence(pattern.occurrences.map(entry => ({
      sessionId: entry.sessionId,
      timestamp: observationDate(byId.get(entry.sessionId)),
      outcome: 'confirmed',
      summary: `${entry.wastedSteps} actions before ${entry.correctionSource === 'user' ? 'a user correction' : 'a backtrack'}`,
    })));
    strategies.push({
      id: pattern.derivedStrategyId ?? stableId('detour', [pattern.incorrectApproach, pattern.correctApproach]),
      triggerPattern: {
        filePatterns: markers,
        errorPatterns: [],
        moduleAreas: [...new Set(markers.map(file => posix.dirname(file)))],
        promptKeywords: [],
      },
      content: [
        `Check ${targets.join(', ') || 'the later edit'} first.`,
        `${pattern.incorrectApproach}. ${pattern.correctApproach} after ${evidence.length} historical redirects.`,
      ].join('\n'),
      suggestedFiles: targets,
      scope: 'project',
      confidence: Math.min(0.95, 0.5 + evidence.length * 0.1),
      supportingEvidence: evidence,
      ...evidenceDates(evidence),
      decayRatePerDay: 0.002,
      injectionCount: 0,
      successCount: 0,
      tags: ['anti-pattern', 'auto-extracted'],
    });
  }

  for (const pattern of convergencePatterns) {
    const files = pattern.frequentFiles.slice(0, 5);
    if (files.length < 2) continue;
    const evidence = uniqueEvidence(graphs.filter(graph =>
      projectFiles([
        ...graph.metrics.filesModifiedAsResolution,
        ...graph.metrics.filesInvestigatedNotResolution,
      ], graph.project).some(file => file.startsWith(`${pattern.module}/`))
    ).map(graph => ({
      sessionId: graph.sessionId,
      timestamp: observationDate(graph),
      outcome: 'confirmed',
      summary: `Session touched ${pattern.module}`,
    })));

    strategies.push({
      id: stableId('checkpoint', pattern.module),
      triggerPattern: {
        filePatterns: files.map(file => file.file),
        errorPatterns: [],
        moduleAreas: [pattern.module],
        promptKeywords: [],
      },
      content: [
        `Check related files in ${pattern.module} together.`,
        ...files.map(({ file, frequency }) => `- ${file} (${Math.round(frequency * 100)}% of sessions in this directory)`),
      ].join('\n'),
      suggestedFiles: files.map(file => file.file),
      scope: 'project',
      confidence: Math.min(0.90, 0.4 + evidence.length * 0.05),
      supportingEvidence: evidence,
      ...evidenceDates(evidence),
      decayRatePerDay: 0.002,
      injectionCount: 0,
      successCount: 0,
      tags: ['convergence', 'module-checkpoint', 'auto-extracted'],
    });
  }
  return strategies;
}

function stableId(kind: string, key: unknown): string {
  return `${kind}-${createHash('sha256').update(JSON.stringify(key)).digest('hex').slice(0, 12)}`;
}

function observationDate(graph?: DecisionGraph): string {
  const time = Date.parse(graph?.endTime || graph?.startTime || '');
  return Number.isFinite(time) ? new Date(time).toISOString() : '';
}

function evidenceDates(evidence: Strategy['supportingEvidence']) {
  const dates = evidence.map(entry => entry.timestamp).filter(Boolean).sort();
  return { createdAt: dates[0] ?? '', lastValidated: dates.at(-1) ?? '' };
}

function uniqueEvidence(evidence: Strategy['supportingEvidence']): Strategy['supportingEvidence'] {
  return [...new Map(evidence.filter(entry => entry.sessionId).map(entry => [entry.sessionId, entry])).values()]
    .sort((a, b) => b.timestamp.localeCompare(a.timestamp) || a.sessionId.localeCompare(b.sessionId));
}

function pathsInDescription(text: string): string[] {
  return text.replace(/^(?:First investigated |Later targeted edits in |Agent investigated |Resolution files were: )/, '')
    .replace(/ but resolution was elsewhere$/, '').split(', ').filter(isUsefulPath);
}

export function projectFiles(files: string[], project: string): string[] {
  const root = project.replace(/\\/g, '/').replace(/\/$/, '');
  const absolute = /^(?:[a-z]:)?\//i;
  const caseInsensitive = /^[a-z]:\//i.test(root);
  const inside = (file: string) => caseInsensitive
    ? file.toLowerCase().startsWith(`${root.toLowerCase()}/`)
    : file.startsWith(`${root}/`);
  return [...new Set(files.map(file => {
    const path = posix.normalize(file.replace(/\\/g, '/'));
    if (!absolute.test(path)) return path;
    if (inside(path)) return path.slice(root.length + 1);
    return absolute.test(root) ? '' : normalizePath(path);
  }).filter(isUsefulPath))];
}

/**
 * Normalize a file path to project-relative form.
 * Strips absolute prefixes, home dirs, and common non-informative prefixes.
 */
function normalizePath(filePath: string): string {
  let p = filePath;
  // Strip common absolute prefixes
  p = p.replace(/^\/Users\/[^/]+\//, '');
  p = p.replace(/^\/home\/[^/]+\//, '');
  p = p.replace(/^\/tmp\/[^/]+\//, '');
  p = p.replace(/^\/private\/var\/[^/]+\//, '');
  p = p.replace(/^~\//, '');
  // Strip Desktop/Documents/Projects prefixes to get to the repo root
  p = p.replace(/^(?:Desktop|Documents|Projects|repos|code)\/[^/]+\//, '');
  // If still absolute, take last 3 segments
  if (p.startsWith('/')) {
    const parts = p.split('/').filter(Boolean);
    p = parts.slice(-3).join('/');
  }
  return p;
}

/** Check if a path is meaningful for strategy content (not noise) */
function isUsefulPath(filePath: string): boolean {
  const p = normalizePath(filePath);
  // Filter out non-path strings (regex, globs with special chars)
  if (/[*|?{}()\\^$,`<>\x00-\x1f\x7f]/.test(p)) return false;
  // Filter out build artifacts, lock files, hidden dirs
  if (/(^|\/)(node_modules|dist|\.git|\.cache|\.next|\.turbo)\//.test(p)) return false;
  if (/(^|\/)\.(?!github\/)/.test(p)) return false;
  if (/[\p{Cf}]/u.test(p)) return false;
  // Must have at least one slash (a real path, not a bare filename)
  if (!p.includes('/')) return false;
  // Filter out paths that still look like user home dirs after normalization
  if (/^Users\/|^home\/|^private\//.test(p)) return false;
  // Must start with a project-like directory (src, packages, lib, app, etc.)
  // or a recognizable code path
  if (!/^(src|lib|app|packages|components|services|utils|middleware|routes|api|tests|scripts|config|public|assets|views|controllers|models|schemas|prisma|drizzle|supabase|docker|\.github|code-extension|vscode-extension)\//i.test(p)) {
    // Allow other paths if they have a recognizable code extension
    if (!/\.(ts|js|tsx|jsx|py|rs|go|java|rb|php|css|scss|html|json|yaml|yml|toml|sql|prisma|graphql|proto)$/.test(p)) {
      return false;
    }
  }
  return true;
}

// ─── Build Full Strategy Index ───────────────────────────────────────────────

/**
 * Run the complete extraction pipeline on a set of decision graphs.
 * This is the main entry point.
 */
export function buildStrategyIndex(
  graphs: DecisionGraph[],
  projectName: string,
  existingIndex?: StrategyIndex,
  now = new Date()
): StrategyIndex {
  const sessions = [...new Map(graphs.map(graph => [graph.sessionId, graph])).values()];
  const antiPatterns = extractAntiPatterns(sessions);
  const strategies = synthesizeStrategies(antiPatterns, extractConvergencePatterns(sessions), sessions);
  const existing = new Map(existingIndex?.strategies.map(strategy => [strategy.id, strategy]));
  for (const strategy of strategies) {
    const prior = existing.get(strategy.id);
    const observedAt = Date.parse(strategy.lastValidated);
    const daysOld = Number.isFinite(observedAt) ? Math.max(0, (now.getTime() - observedAt) / 86_400_000) : 0;
    strategy.confidence = Math.max(0.1, strategy.confidence - strategy.decayRatePerDay * daysOld);
    if (prior) {
      strategy.injectionCount = prior.injectionCount;
      strategy.successCount = prior.successCount;
    }
  }
  // The local corpus is the source of truth for heuristics. Rebuilding it cannot add evidence.
  const manual = (existingIndex?.strategies ?? []).filter(strategy => !strategy.tags.includes('auto-extracted'));
  return {
    project: projectName,
    lastConsolidated: now.toISOString(),
    sessionsAnalyzed: sessions.length,
    strategies: [...strategies, ...manual].sort((a, b) => b.confidence - a.confidence || a.id.localeCompare(b.id)),
    antiPatterns,
    optimalPaths: extractOptimalPaths(sessions),
    schemaVersion: 1,
  };
}

export function mergeDeepExtractionIntoIndex(
  index: StrategyIndex,
  deep: { strategies: Strategy[]; antiPatterns: AntiPattern[] }
): StrategyIndex {
  const strategies = new Map(index.strategies.map(strategy => [strategy.id, strategy]));
  for (const strategy of deep.strategies) {
    const id = strategy.tags.includes('llm-extracted') ? stableId('deep', strategy.content) : strategy.id;
    strategies.set(id, {
      ...strategy,
      id,
      supportingEvidence: uniqueEvidence(strategy.supportingEvidence),
    });
  }
  return {
    ...index,
    strategies: [...strategies.values()],
    antiPatterns: [...index.antiPatterns, ...deep.antiPatterns],
  };
}
