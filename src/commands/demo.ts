import { Command } from 'commander';
import { buildStrategyIndex } from '../extractor/extract';
import { matchStrategies, renderRecall } from '../lib/recall';
import { buildDecisionGraph } from '../parser/parse';
import type { TranscriptRecord, TranscriptRecordBase } from '../types/transcript';
import { strong } from './output';

export const demoProject = '/engram-demo/shop';
const sampleDate = new Date('2026-01-07T16:00:00Z');
const discount = {
  task: 'Fix rounding for discounts in src/cart/discounts.ts',
  first: 'src/catalog/legacy-price.ts',
  edited: 'src/cart/discounts.ts',
};
const shipment = {
  task: 'Fix shipment label rendering in src/shipping/labels.ts',
  first: 'src/orders/order-print.ts',
  edited: 'src/shipping/labels.ts',
};

function demoSession(story: { task: string; first?: string; edited: string }, sequence: number) {
  const base: TranscriptRecordBase = {
    parentUuid: null,
    isSidechain: false,
    cwd: demoProject,
    sessionId: `sample-${String(sequence).padStart(2, '0')}`,
    version: 'demo',
    uuid: '',
    timestamp: '',
  };
  const records: TranscriptRecord[] = [];
  const fields = () => ({
    ...base,
    uuid: `${base.sessionId}-${records.length}`,
    timestamp: new Date(sampleDate.getTime() - sequence * 3_600_000 + records.length * 10_000).toISOString(),
  });
  const say = (content: string) => {
    records.push({ ...fields(), type: 'user', message: { role: 'user', content } });
  };
  const use = (name: string, file: string) => {
    const meta = fields();
    records.push({
      ...meta, type: 'assistant', message: {
        id: meta.uuid, type: 'message', role: 'assistant', model: 'demo',
        content: [{ type: 'tool_use', id: meta.uuid, name, input: { file_path: `${demoProject}/${file}` } }],
      },
    });
  };
  say(story.task);
  if (story.first) {
    use('Read', story.first);
    say(`No, look at ${story.edited} instead.`);
  }
  use('Edit', story.edited);
  return buildDecisionGraph(records, demoProject);
}

export function backtestSample() {
  const stories = [
    discount, shipment, discount, shipment,
    { task: 'Fix rounding on stacked promo discounts', edited: discount.edited },
    { task: 'Fix label alignment in src/shipping/labels.ts', edited: shipment.edited },
    { task: 'Adjust shipping surcharges on account invoices', edited: 'src/account/billing.ts' },
    { task: 'Fix shipping labels when the address wraps', edited: shipment.edited },
    { task: 'Refresh the homepage hero', edited: 'src/site/home.ts' },
  ];
  return stories.map((story, i) => demoSession(story, stories.length - i));
}

export function registerDemo(program: Command): void {
  program.command('demo')
    .description('Try the learn → recall workflow with six sample sessions')
    .action(() => {
      const graphs = Array.from({ length: 6 }, (_, i) => demoSession(i < 3 ? discount : shipment, i + 1));
      const index = buildStrategyIndex(graphs, demoProject, undefined, sampleDate);
      const prompt = 'Fix rounding in src/cart/discounts.ts';
      const { included } = renderRecall(matchStrategies(index.strategies, prompt, new Set()));
      const unrelated = matchStrategies(index.strategies, 'Rewrite the installation docs', new Set());

      console.log(strong('ENGRAM  /  DEMO'));
      console.log(`${graphs.length} synthetic Claude Code sessions · local analysis\n`);
      console.log(strong('Learned'));
      for (const pattern of index.antiPatterns) {
        console.log(`  ${pattern.occurrences.length} sessions: ${pattern.incorrectApproach}`);
        console.log(`              ${pattern.correctApproach} after a redirect`);
      }
      console.log(`\n${strong('Next task')}  ${prompt}`);
      for (const { strategy, reason, evidenceSessions } of included) {
        console.log(`  ${strong(strategy.content.split('\n', 1)[0])}`);
        console.log(`  Matched ${reason} · ${evidenceSessions} observed sessions`);
      }
      console.log(`\nUnrelated task · ${unrelated.length} matches`);
      console.log('Try your own history with engram init --dry-run');
    });
}
