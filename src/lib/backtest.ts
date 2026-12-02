import { posix } from 'path';
import { buildStrategyIndex, editPaths, projectFiles } from '../extractor/extract';
import type { DecisionGraph, DecisionNode } from '../types/decision-graph';
import { mergeGraphs } from './data-store';
import { matchStrategies, renderRecall } from './recall';

interface CaseResult {
  sessionId: string;
  trainingSessions: number;
  recalledIds: string[];
  laterEditPaths: string[];
  promptHits: string[];
  recallHits: string[];
  addedPaths: string[];
}

function isTaskBoundary(node: DecisionNode): boolean {
  return node.type === 'user_request' || node.type === 'escalation';
}

/** Use opening text and edit calls up to the next task, including redirects. */
function firstTask(graph: DecisionGraph) {
  const start = graph.nodes.findIndex(isTaskBoundary);
  if (start === -1 || !graph.nodes[start].reasoning.trim()) return null;
  const prompt = graph.nodes[start].reasoning;
  const subsequent = graph.nodes.slice(start + 1);
  const nextTask = subsequent.findIndex(isTaskBoundary);
  const editNodes = nextTask === -1 ? subsequent : subsequent.slice(0, nextTask);
  const editTargets = projectFiles(editNodes.flatMap(editPaths), graph.project).sort();
  return editTargets.length ? { prompt, editTargets } : null;
}

/** Prompt-only baseline credits exact paths and bare filenames, without querying memory. */
function namedFiles(prompt: string, files: string[]): string[] {
  const text = prompt.toLowerCase().replace(/\\/g, '/');
  const tokens = text.match(/[\p{L}\p{N}_.-]+(?:\/[\p{L}\p{N}_.-]+)*/gu) ?? [];
  const quotedPaths = [...text.matchAll(/[`"']([^\n`"']+)[`"']/g)]
    .map(match => match[1]).filter(value => value.includes('/'));
  const refs = [...tokens.map(token => token.replace(/\.+$/, '')), ...quotedPaths];
  return files.filter(file => {
    const path = file.toLowerCase();
    return refs.some(ref => ref.includes('/')
      ? ref === path || ref.endsWith('/' + path)
      : ref === posix.basename(path));
  });
}

/** Rebuild memory at each historical cutoff, independent of the live index and current mutes. */
export function backtestRecall(graphs: DecisionGraph[], project: string, limit: number) {
  const sessions = mergeGraphs([], graphs.filter(graph => graph.sessionId));
  const dated = sessions.flatMap(graph => {
    let start = Date.parse(graph.startTime);
    let end = Date.parse(graph.endTime);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return [];

    // An out-of-order message must not enter the training set ahead of its timestamp.
    for (const node of graph.nodes) {
      const time = Date.parse(node.timestamp);
      if (!Number.isFinite(time)) continue;
      start = Math.min(start, time);
      end = Math.max(end, time);
    }
    return [{ graph, start, end }];
  });
  const targets = [...dated].sort((a, b) => a.start - b.start || a.graph.sessionId.localeCompare(b.graph.sessionId))
    .slice(-limit);
  const byEnd = [...dated].sort((a, b) => a.end - b.end || a.graph.sessionId.localeCompare(b.graph.sessionId));
  const earlier: DecisionGraph[] = [];
  let warmup = 0;
  let unscorable = 0;
  const cases: CaseResult[] = [];
  for (const { graph, start } of targets) {
    while (earlier.length < byEnd.length && byEnd[earlier.length].end < start) {
      earlier.push(byEnd[earlier.length].graph);
    }
    if (earlier.length < 2) {
      warmup++;
      continue;
    }
    const task = firstTask(graph);
    if (!task) {
      unscorable++;
      continue;
    }

    const index = buildStrategyIndex(earlier, project, undefined, new Date(start));
    const { included } = renderRecall(matchStrategies(index.strategies, task.prompt, new Set()));
    const suggestions = new Set(included.flatMap(match => match.strategy.suggestedFiles ?? []));
    const promptHits = namedFiles(task.prompt, task.editTargets);
    const recallHits = task.editTargets.filter(file => suggestions.has(file));
    cases.push({
      sessionId: graph.sessionId,
      trainingSessions: earlier.length,
      recalledIds: included.map(match => match.strategy.id),
      laterEditPaths: task.editTargets,
      promptHits,
      recallHits,
      addedPaths: recallHits.filter(file => !promptHits.includes(file)),
    });
  }

  return {
    summary: {
      sessions: sessions.length,
      undated: sessions.length - dated.length,
      considered: targets.length,
      warmup,
      unscorable,
      scored: cases.length,
      withRecall: cases.filter(result => result.recalledIds.length).length,
      promptHits: cases.filter(result => result.promptHits.length).length,
      recallHits: cases.filter(result => result.recallHits.length).length,
      withUnmentionedHit: cases.filter(result => result.addedPaths.length).length,
      newHits: cases.filter(result => !result.promptHits.length && result.recallHits.length).length,
      recallMisses: cases.filter(result => result.recalledIds.length && !result.recallHits.length).length,
    },
    cases,
  };
}
