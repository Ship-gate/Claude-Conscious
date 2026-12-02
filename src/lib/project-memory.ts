import { readFileSync } from 'fs';
import { isAbsolute, join } from 'path';
import { createHash } from 'crypto';
import { normalizeProjectPath } from './claude-project';
import { loadProcmemConfig } from './config';
import { projectStateDir } from './data-store';
import { writeJsonAtomic } from './files';

interface Enrollment {
  project: string;
  dataDir: string;
  enabled: boolean;
}

interface SessionRecall {
  sessionKey: string;
  date: string;
  strategies: string[];
}

function readLocalJson<T>(path: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return fallback;
    throw new Error(`Could not read ${path}. Check the JSON file before retrying.`);
  }
}

function registryPath(registryDir: string): string {
  return join(registryDir, 'hook-projects.json');
}

function enrolledProjects(registryDir: string): Enrollment[] {
  const path = registryPath(registryDir);
  const projects = readLocalJson<Enrollment[]>(path, []);
  if (!Array.isArray(projects) || projects.some(entry => !entry
      || typeof entry.project !== 'string' || !isAbsolute(entry.project)
      || typeof entry.dataDir !== 'string' || !isAbsolute(entry.dataDir) || typeof entry.enabled !== 'boolean')) {
    throw new Error(`Invalid project list in ${path}.`);
  }
  return projects;
}

export function projectEnrollment(registryDir: string, project: string): Enrollment | undefined {
  return enrolledProjects(registryDir).find(entry => entry.project === normalizeProjectPath(project));
}

export function enrolledDataDir(registryDir: string, project: string): string | undefined {
  const enrollment = projectEnrollment(registryDir, project);
  return enrollment?.enabled ? enrollment.dataDir : undefined;
}

export function projectStorage(repo: string): { project: string; dataDir: string } {
  const project = normalizeProjectPath(repo);
  const registryDir = loadProcmemConfig(null).dataDir;
  const dataDir = projectEnrollment(registryDir, project)?.dataDir ?? loadProcmemConfig(project).dataDir;
  return { project, dataDir };
}

/** Caller holds the registry directory write lock. */
export function setEnrollment(registryDir: string, project: string, dataDir?: string): boolean {
  const normalized = normalizeProjectPath(project);
  const projects = enrolledProjects(registryDir);
  const prior = projects.find(entry => entry.project === normalized);
  const next = dataDir ? { project: normalized, dataDir, enabled: true }
    : prior && { ...prior, enabled: false };
  if (!next || (prior?.dataDir === next.dataDir && prior.enabled === next.enabled)) return false;
  const updated = projects.filter(entry => entry.project !== normalized);
  updated.push(next);
  writeJsonAtomic(registryPath(registryDir), updated);
  return true;
}

function preferencesPath(dataDir: string, project: string): string {
  return join(projectStateDir(dataDir, project), 'muted-strategies.json');
}

export function mutedStrategies(dataDir: string, project: string): Set<string> {
  const path = preferencesPath(dataDir, project);
  const ids = readLocalJson<string[]>(path, []);
  if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string')) {
    throw new Error(`Invalid strategy list in ${path}.`);
  }
  return new Set(ids);
}

/** Caller holds the project directory write lock. */
export function setStrategyMuted(dataDir: string, project: string, id: string, muted: boolean): void {
  const ids = mutedStrategies(dataDir, project);
  if (ids.has(id) === muted) return;
  if (muted) ids.add(id);
  else ids.delete(id);
  writeJsonAtomic(preferencesPath(dataDir, project), [...ids].sort());
}

export function sessionRecallKey(sessionId: string): string {
  return createHash('sha256').update(sessionId).digest('hex');
}

function recallPath(dataDir: string, project: string): string {
  return join(projectStateDir(dataDir, project), 'recalls.json');
}

export function readRecalls(dataDir: string, project: string): SessionRecall[] {
  const path = recallPath(dataDir, project);
  const recalls = readLocalJson<SessionRecall[]>(path, []);
  if (!Array.isArray(recalls) || recalls.some(entry => !entry || typeof entry.sessionKey !== 'string'
      || typeof entry.date !== 'string' || !Array.isArray(entry.strategies))) {
    throw new Error(`Invalid recall history in ${path}.`);
  }
  return recalls;
}

/** Caller holds the project directory write lock. */
export function saveRecalls(dataDir: string, project: string, recalls: SessionRecall[]): void {
  writeJsonAtomic(recallPath(dataDir, project), recalls.slice(-500));
}
