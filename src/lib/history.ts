import { statSync } from 'fs';
import { basename, join } from 'path';
import { discoverProjects, discoverSessions, parseHistorySession } from '../parser/parse';
import type { DecisionGraph } from '../types/decision-graph';
import { decodeClaudeProjectSlug } from './claude-project';
import { pathsLikelySame } from './data-store';

export function scanHistory(options: {
  claudeDir: string;
  limit: number;
  repo?: string;
  transcriptDir?: string;
  projectDirectoryOnly?: boolean;
}): { graphs: DecisionGraph[]; scanned: number; skipped: number } {
  const { claudeDir, limit, repo, transcriptDir, projectDirectoryOnly } = options;
  const slug = repo?.replace(/[^a-zA-Z0-9]/g, '-');
  const selected = slug ? { name: decodeClaudeProjectSlug(slug), path: join(claudeDir, 'projects', slug) } : undefined;
  let projects;
  if (transcriptDir) {
    projects = [{ path: transcriptDir, name: decodeClaudeProjectSlug(basename(transcriptDir)) }];
  } else if (selected && statSync(selected.path, { throwIfNoEntry: false })?.isDirectory()) {
    projects = [selected];
  } else {
    projects = projectDirectoryOnly ? [] : discoverProjects(claudeDir);
  }

  const graphs: DecisionGraph[] = [];
  let scanned = 0;
  let skipped = 0;
  for (const project of projects) {
    for (const file of discoverSessions(project.path).slice(0, limit)) {
      scanned++;
      try {
        const graph = parseHistorySession(file, project.name);
        if (!graph.sessionId || graph.nodes.length === 0) {
          skipped++;
        } else if (!repo || pathsLikelySame(graph.project, repo)) {
          graphs.push(graph);
        }
      } catch {
        skipped++;
      }
    }
  }
  return { graphs, scanned, skipped };
}
