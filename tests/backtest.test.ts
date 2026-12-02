import { describe, expect, it } from 'vitest';
import { backtestSample, demoProject } from '../src/commands/demo';
import { backtestRecall } from '../src/lib/backtest';

describe('chronological recall', () => {
  it('separates extra hits, already named files, silent cases, and misses', () => {
    const { summary } = backtestRecall(backtestSample().reverse(), demoProject, 30);

    expect(summary).toMatchObject({
      sessions: 9, considered: 9, undated: 0, warmup: 2, unscorable: 0,
      scored: 7, withRecall: 4, promptHits: 3, recallHits: 3, newHits: 2, recallMisses: 1,
    });
  });

  it('excludes concurrent, equal-time, and future sessions even with a misleading end timestamp', () => {
    const [first, unrelated, second, , task] = backtestSample();
    const overlapping = {
      ...second,
      nodes: second.nodes.map((node, index) => index === second.nodes.length - 1
        ? { ...node, timestamp: task.startTime } : node),
    };
    const future = {
      ...second,
      sessionId: 'future',
      startTime: task.endTime,
      endTime: new Date(Date.parse(task.endTime) + 60_000).toISOString(),
      nodes: second.nodes.map(node => ({ ...node, timestamp: task.endTime })),
    };
    const { cases } = backtestRecall([future, task, first, overlapping, unrelated], demoProject, 30);
    const testedTask = cases.find(result => result.sessionId === task.sessionId);
    expect(testedTask).toMatchObject({ trainingSessions: 2, recalledIds: [], recallHits: [] });

    const complete = backtestRecall([first, unrelated, second, task], demoProject, 1);
    expect(complete.cases).toMatchObject([{ trainingSessions: 3, recallHits: ['src/cart/discounts.ts'] }]);
  });

  it('credits an exact bare filename and ignores edits from a subsequent task', () => {
    const [first, unrelated, second, , task] = backtestSample();
    task.nodes[0].reasoning = 'Can you fix discounts.ts?';
    expect(backtestRecall([first, unrelated, second, task], demoProject, 1).summary)
      .toMatchObject({ promptHits: 1, recallHits: 1, newHits: 0 });
    task.nodes[0].reasoning = 'Compare discount logic with src/archive/discounts.ts.';
    expect(backtestRecall([first, unrelated, second, task], demoProject, 1).summary)
      .toMatchObject({ promptHits: 0, recallHits: 1, newHits: 1 });

    const laterTask = { ...task.nodes[0], id: 'followup', reasoning: 'Now adjust discounts.' };
    const legacyReadPath = `${demoProject}/src/catalog/legacy-price.ts`;
    task.nodes.splice(1, 0, { ...task.nodes[1], filesEdited: [legacyReadPath] }, laterTask);
    const result = backtestRecall([first, unrelated, second, task], demoProject, 1);
    expect(result.cases).toMatchObject([{
      laterEditPaths: ['src/catalog/legacy-price.ts'], recalledIds: ['detour-8f42e503b858'], recallHits: [],
    }]);
  });
});
