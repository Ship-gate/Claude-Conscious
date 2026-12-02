import { existsSync, readFileSync } from 'fs';
import { isAbsolute } from 'path';
import { buildStrategyIndex } from './extractor/extract';
import { parseHistorySession } from './parser/parse';
import { withWriteLock } from './lib/files';
import { enrolledDataDir } from './lib/project-memory';
import {
  filterGraphsByProject, loadGraphs, loadStrategyIndex, mergeGraphs, pathsLikelySame, saveGraphs, saveStrategyIndex,
} from './lib/data-store';

export async function runStopHook(input: string, registryDir: string): Promise<void> {
  let payload: { transcript_path?: string; cwd?: string } | null;
  try {
    payload = JSON.parse(input);
  } catch {
    return;
  }

  if (typeof payload?.cwd !== 'string' || !isAbsolute(payload.cwd)
    || typeof payload.transcript_path !== 'string' || !isAbsolute(payload.transcript_path)) return;
  const dataDir = enrolledDataDir(registryDir, payload.cwd);
  if (!dataDir || !existsSync(payload.transcript_path)) return;

  const graph = parseHistorySession(payload.transcript_path, payload.cwd);
  if (!graph.sessionId || !graph.nodes.length || !pathsLikelySame(graph.project, payload.cwd)) return;

  await withWriteLock(dataDir, () => {
    const existing = loadGraphs(dataDir);
    const previous = existing.find(entry => entry.sessionId === graph.sessionId);
    const existingIndex = loadStrategyIndex(dataDir, graph.project);
    const graphs = mergeGraphs(existing, [graph]);
    const index = buildStrategyIndex(filterGraphsByProject(graphs, graph.project), graph.project, existingIndex ?? undefined);
    if (graphs.find(entry => entry.sessionId === graph.sessionId) !== previous) saveGraphs(dataDir, graphs);
    saveStrategyIndex(dataDir, index, graph.project);
  });
}

export function readStdinSync(): string {
  try {
    return readFileSync(0, 'utf-8');
  } catch {
    return '';
  }
}
