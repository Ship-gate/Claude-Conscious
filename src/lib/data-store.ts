/**
 * ~/.procedural-memory persistence: merged decision graphs + per-project strategy indices.
 */

import { createHash } from 'crypto';
import { existsSync, readFileSync } from 'fs';
import { join, resolve } from 'path';
import type { DecisionGraph, StrategyIndex } from '../types/decision-graph';
import { normalizeProjectPath } from './claude-project';
import { writeJsonAtomic } from './files';

export function projectStorageKey(projectPath: string): string {
  const normalized = projectPath.trim();
  return createHash('sha256').update(normalized).digest('hex').slice(0, 24);
}

export function graphsPath(dataDir: string): string {
  return join(dataDir, 'decision-graphs.json');
}

export function legacyIndexPath(dataDir: string): string {
  return join(dataDir, 'strategy-index.json');
}

export function projectIndexPath(dataDir: string, projectPath: string): string {
  return join(dataDir, 'indices', `${projectStorageKey(normalizeProjectPath(projectPath))}.json`);
}

export function projectStateDir(dataDir: string, projectPath?: string): string {
  return projectPath ? join(dataDir, 'projects', projectStorageKey(normalizeProjectPath(projectPath))) : dataDir;
}

export function loadGraphs(dataDir: string): DecisionGraph[] {
  const p = graphsPath(dataDir);
  try {
    const graphs: unknown = JSON.parse(readFileSync(p, 'utf-8'));
    if (!Array.isArray(graphs)) throw new Error('expected an array of decision graphs');
    return graphs as DecisionGraph[];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw new Error(`Could not read ${p}: ${(error as Error).message}`);
  }
}

export function saveGraphs(dataDir: string, graphs: DecisionGraph[]): void {
  writeJsonAtomic(graphsPath(dataDir), graphs);
}

export function mergeGraphs(graphs: DecisionGraph[], incoming: DecisionGraph[]): DecisionGraph[] {
  const bySession = new Map(graphs.map(graph => [graph.sessionId, graph]));
  for (const graph of incoming) {
    const previous = bySession.get(graph.sessionId);
    if (!previous || previous.endTime < graph.endTime ||
        (previous.endTime === graph.endTime && previous.nodes.length <= graph.nodes.length)) {
      bySession.set(graph.sessionId, graph);
    }
  }
  return [...bySession.values()];
}

export function loadStrategyIndex(dataDir: string, projectPath?: string): StrategyIndex | null {
  if (projectPath) {
    for (const path of new Set([normalizeProjectPath(projectPath), resolve(projectPath)])) {
      try {
        const file = join(dataDir, 'indices', `${projectStorageKey(path)}.json`);
        return JSON.parse(readFileSync(file, 'utf-8')) as StrategyIndex;
      } catch {
        continue;
      }
    }
    return null;
  }
  const leg = legacyIndexPath(dataDir);
  if (!existsSync(leg)) return null;
  try {
    return JSON.parse(readFileSync(leg, 'utf-8')) as StrategyIndex;
  } catch {
    return null;
  }
}

export function saveStrategyIndex(dataDir: string, index: StrategyIndex, projectPath?: string): void {
  const path = projectPath ? projectIndexPath(dataDir, projectPath) : legacyIndexPath(dataDir);
  writeJsonAtomic(path, index);
}

/** Normalize for comparing graph.project to CLI --project */
export function pathsLikelySame(a: string, b: string): boolean {
  return normalizeProjectPath(a) === normalizeProjectPath(b);
}

export function filterGraphsByProject(graphs: DecisionGraph[], projectPath: string): DecisionGraph[] {
  const project = normalizeProjectPath(projectPath);
  return graphs.filter(graph => graph.project === project || normalizeProjectPath(graph.project) === project);
}
