import type { Strategy } from '../types/decision-graph';

const MAX_STRATEGIES = 3;
const MAX_CONTEXT_CHARS = 2400;
const genericTerms = new Set([
  'about', 'add', 'check', 'code', 'fix', 'update', 'change', 'look', 'work', 'file', 'files', 'codebase',
  'bug', 'error', 'issue', 'help', 'please', 'this', 'that', 'with', 'from', 'into', 'when', 'the', 'and',
  'src', 'app', 'lib', 'test', 'tests', 'spec', 'index', 'main', 'module', 'package', 'component', 'service',
  'config', 'util', 'script', 'route', 'controller', 'handler', 'function', 'implementation',
]);

export interface RecallMatch {
  strategy: Strategy;
  reason: string;
  evidenceSessions: number;
}

export function observationCount(strategy: Strategy): number {
  return new Set(strategy.supportingEvidence.map(entry => entry.sessionId).filter(Boolean)).size;
}

export function canRecall(strategy: Strategy): boolean {
  return /^(detour|checkpoint)-[a-f0-9]{12}$/.test(strategy.id)
    && strategy.tags.includes('auto-extracted') && observationCount(strategy) >= 2;
}

function terms(value: string): string[] {
  return (value.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [])
    .filter(term => !genericTerms.has(term))
    .map(term => term.length > 4 && /[^s]s$/.test(term) && !term.endsWith('us') ? term.slice(0, -1) : term);
}

function pathsInPrompt(prompt: string): Set<string> {
  const paths = prompt.toLowerCase().replace(/\\/g, '/').match(/[\p{L}\p{N}_.-]+(?:\/[\p{L}\p{N}_.-]+)+/gu) ?? [];
  const suffixes = new Set<string>();
  for (const path of paths) {
    const parts = path.split('/');
    for (let i = 0; i < parts.length - 1; i++) suffixes.add(parts.slice(i).join('/'));
  }
  return suffixes;
}

export function matchStrategies(strategies: Strategy[], prompt: string, excluded: ReadonlySet<string>): RecallMatch[] {
  const query = prompt.slice(0, 16_000);
  const mentionedPaths = pathsInPrompt(query);
  const queryTerms = new Set(terms(query));

  const matches = strategies.flatMap(strategy => {
    if (excluded.has(strategy.id) || !Number.isFinite(strategy.confidence) || strategy.confidence < 0.3
        || !canRecall(strategy) || !strategy.content.trim()) return [];

    const { filePatterns, moduleAreas, promptKeywords } = strategy.triggerPattern;
    const fileMatch = filePatterns.find(file => mentionedPaths.has(file.toLowerCase()));
    const directoryMatch = moduleAreas.find(directory => directory.includes('/') && (
      mentionedPaths.has(directory.toLowerCase())
      || [...mentionedPaths].some(path => path.startsWith(directory.toLowerCase() + '/'))
    ));
    const keywords = [...new Set([
      ...filePatterns.flatMap(file => terms(file.replace(/\.[^.\/]+$/, '').replace(/([a-z])([A-Z])/g, '$1 $2'))),
      ...moduleAreas.flatMap(terms),
      ...promptKeywords.flatMap(terms),
    ])].filter(term => queryTerms.has(term)).sort();
    if (!fileMatch && !directoryMatch && !keywords.length) return [];

    return [{
      strategy,
      reason: fileMatch ? `file ${fileMatch}`
        : directoryMatch ? `directory ${directoryMatch}` : `terms ${keywords.join(', ')}`,
      score: (fileMatch ? 100 : directoryMatch ? 60 : 0) + 10 * Math.min(4, keywords.length) + strategy.confidence,
      evidenceSessions: observationCount(strategy),
    }];
  });
  matches.sort((a, b) => b.score - a.score || a.strategy.id.localeCompare(b.strategy.id));
  return matches.map(({ strategy, reason, evidenceSessions }) => ({ strategy, reason, evidenceSessions }));
}

export function renderRecall(matches: RecallMatch[]): { context: string; included: RecallMatch[] } {
  let context = 'Engram project memory. These suggestions come from earlier sessions. Check them against the current code.';
  const included: RecallMatch[] = [];
  for (const match of matches) {
    const { strategy, evidenceSessions } = match;
    const entry = `\n\n[${strategy.id}] ${evidenceSessions} observed sessions\n${strategy.content.trim()}`;
    if (context.length + entry.length > MAX_CONTEXT_CHARS) continue;
    context += entry;
    included.push(match);
    if (included.length === MAX_STRATEGIES) break;
  }
  return { context: included.length ? context : '', included };
}
