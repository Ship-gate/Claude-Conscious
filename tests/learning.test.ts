import { describe, expect, it } from 'vitest';
import { join } from 'path';
import { parseSession } from '../src/parser/parse';
import { buildStrategyIndex, extractConvergencePatterns } from '../src/extractor/extract';
import { matchStrategies, renderRecall } from '../src/lib/recall';
import type { DecisionGraph } from '../src/types/decision-graph';

const root = '/example/learning-test';
const now = new Date('2026-01-08T01:00:00Z');

function graph(id: string, endTime: string, project = root): DecisionGraph {
  const fixture = parseSession(join(__dirname, 'fixtures', 'sample-session.jsonl'), project);
  return {
    ...fixture, sessionId: id, endTime,
    nodes: fixture.nodes.map(node => ({
      ...node,
      filesTouched: node.filesTouched.map(file => `${project}/${file}`),
      filesEdited: node.filesEdited?.map(file => `${project}/${file}`),
    })),
  };
}

describe('learning from distinct sessions', () => {
  it('uses stable IDs and dated evidence without compounding on rebuilds', () => {
    const first = graph('first', '2026-01-06T00:00:00Z');
    const second = graph('second', '2026-01-07T00:00:00Z');
    const original = buildStrategyIndex([first, second], root, undefined, now);
    const rebuilt = buildStrategyIndex([second, first, second], root, original, now);
    const before = original.strategies.find(strategy => strategy.id.startsWith('detour-'));
    const after = rebuilt.strategies.find(strategy => strategy.id.startsWith('detour-'));
    expect(before).toBeDefined();
    expect(after).toEqual(before);
    expect(after?.supportingEvidence.map(entry => [entry.sessionId, entry.timestamp])).toEqual([
      ['second', '2026-01-07T00:00:00.000Z'], ['first', '2026-01-06T00:00:00.000Z'],
    ]);
    expect(after?.content).not.toContain(root);
    expect(buildStrategyIndex([first, first], root, undefined, now).strategies).toHaveLength(0);
  });

  it('uses the true directory session denominator', () => {
    const sessions = [
      ['src/ui/modal.ts', 'src/ui/dialog.ts'],
      ['src/ui/modal.ts', 'src/ui/notice.ts'],
      ['src/ui/dialog.ts', 'src/ui/notice.ts'],
    ].map((files, i) => {
      const record = graph(`s${i}`, '2026-01-07T00:00:00Z');
      record.metrics.filesModifiedAsResolution = files;
      record.metrics.filesInvestigatedNotResolution = [];
      return record;
    });
    const [pattern] = extractConvergencePatterns(sessions);
    expect(pattern.sessionCount).toBe(3);
    expect(pattern.frequentFiles.map(file => file.frequency)).toEqual([2 / 3, 2 / 3, 2 / 3]);
  });

  it('drops out-of-repo paths and avoids irrelevant or repetitive context', () => {
    const sessions = [graph('first', '2026-01-06T00:00:00Z'), graph('second', '2026-01-07T00:00:00Z')];
    for (const record of sessions) {
      record.nodes.forEach(node => node.filesTouched.push('/other/repo/src/outside/secret.ts'));
    }
    const index = buildStrategyIndex(sessions, root, undefined, now);
    const matches = matchStrategies(index.strategies, 'Fix src/middleware/auth.ts', new Set());
    expect(matches.length).toBeGreaterThan(0);
    expect(matches[0].reason).toBe('file src/middleware/auth.ts');
    expect(renderRecall(matches).context).not.toContain('outside');
    expect(matchStrategies(index.strategies, 'Fix the installation docs', new Set())).toHaveLength(0);
    const long = { ...matches[0], strategy: { ...matches[0].strategy, content: 'x'.repeat(12_000) } };
    expect(renderRecall([long, ...matches]).included).toEqual(matches.slice(0, 3));
  });
});
