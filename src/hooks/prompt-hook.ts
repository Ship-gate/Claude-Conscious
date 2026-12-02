import { isAbsolute } from 'path';
import { normalizeProjectPath } from '../lib/claude-project';
import { withWriteLock } from '../lib/files';
import { loadStrategyIndex, pathsLikelySame, projectStateDir } from '../lib/data-store';
import { enrolledDataDir, mutedStrategies, readRecalls, saveRecalls, sessionRecallKey } from '../lib/project-memory';
import { matchStrategies, renderRecall } from '../lib/recall';

export async function runPromptHook(input: string, registryDir: string): Promise<string> {
  let payload: { cwd?: string; prompt?: string; session_id?: string } | null;
  try {
    payload = JSON.parse(input);
  } catch {
    return '';
  }
  if (typeof payload?.cwd !== 'string' || !isAbsolute(payload.cwd)
    || typeof payload.prompt !== 'string' || typeof payload.session_id !== 'string' || !payload.session_id) return '';

  const project = normalizeProjectPath(payload.cwd);
  const dataDir = enrolledDataDir(registryDir, project);
  if (!dataDir) return '';
  const index = loadStrategyIndex(dataDir, project);
  if (!index || !pathsLikelySame(index.project, project)) return '';

  const prompt = payload.prompt;
  const sessionKey = sessionRecallKey(payload.session_id);
  const matches = matchStrategies(index.strategies, prompt, mutedStrategies(dataDir, project));
  if (!matches.length) return '';

  return withWriteLock(projectStateDir(dataDir, project), () => {
    const recalls = readRecalls(dataDir, project);
    const prior = recalls.find(recall => recall.sessionKey === sessionKey);
    const excluded = new Set([...mutedStrategies(dataDir, project), ...prior?.strategies ?? []]);
    const { context, included } = renderRecall(matches.filter(match => !excluded.has(match.strategy.id)));
    if (!included.length) return '';

    saveRecalls(dataDir, project, [
      ...recalls.filter(recall => recall.sessionKey !== sessionKey),
      {
        sessionKey,
        date: new Date().toISOString(),
        strategies: [...prior?.strategies ?? [], ...included.map(match => match.strategy.id)],
      },
    ]);
    return context;
  });
}
