import { mkdirSync, rmdirSync, writeFileSync } from 'fs';
import { join, resolve } from 'path';
import { Command } from 'commander';
import { stringify } from 'yaml';
import { projectFiles } from '../extractor/extract';
import { canRecall, observationCount } from '../lib/recall';
import type { Strategy } from '../types/decision-graph';
import { scopedMemory } from './memory';

function skillDraft(strategy: Strategy, project: string) {
  const name = `engram-${strategy.id}`;
  const cues = projectFiles(strategy.triggerPattern.filePatterns, project);
  // Indexes saved before suggestedFiles recorded the detour's targets in its first line.
  const legacyDetour = /^Check (.+) first\.$/.exec(strategy.content.split('\n', 1)[0]);
  const suggested = strategy.suggestedFiles ?? (strategy.id.startsWith('checkpoint-')
    ? cues : legacyDetour?.[1].split(', ') ?? []);
  const files = projectFiles(suggested, project).filter(file => cues.includes(file));
  if (!files.length) throw new Error('No repo-relative files to export. Refresh strategies with `engram init --no-hook`.');

  const topics = [...files, ...cues.filter(cue => !files.includes(cue))].slice(0, 4).join(', ').slice(0, 880);
  const frontmatter = stringify({
    name,
    description: `Guide investigation when a task involves ${topics}. Use the listed files as starting points for the current task.`,
  });
  const heading = strategy.id.startsWith('detour-') ? 'Start with the files that followed the redirect' : 'Inspect these related files together';
  const content = [
    '---',
    frontmatter.trimEnd(),
    '---',
    '',
    `# ${heading}`,
    '',
    `Draft based on patterns observed in ${observationCount(strategy)} sessions. Review it against the current project before sharing or installing it.`,
    '',
    '1. Confirm the behavior the task asks for.',
    '2. Inspect these files if they still apply to the task:',
    ...files.map(file => `   - \`${file}\``),
    '3. Verify changes with the project\'s relevant tests.',
    '',
  ].join('\n');
  return { name, content };
}

export function registerPlaybook(program: Command): void {
  program.command('playbook <id>')
    .description('Export a learned strategy as a reviewable Agent Skills draft')
    .option('-r, --repo <path>', 'Repository containing the strategy', '.')
    .option('-o, --out <dir>', 'Parent directory for the new skill folder')
    .action((id: string, opts) => {
      const { project, strategies } = scopedMemory(opts.repo);
      const strategy = strategies.find(item => item.id === id);
      if (!strategy) program.error('Strategy not found. Run `engram memory` to list strategies in this repo.');
      if (!canRecall(strategy)) program.error('Playbook export needs an automatically learned strategy with evidence from two sessions.');
      const { name, content } = skillDraft(strategy, project);
      if (!opts.out) {
        process.stdout.write(content);
        return;
      }

      const root = resolve(opts.out);
      const folder = join(root, name);
      mkdirSync(root, { recursive: true });
      try {
        mkdirSync(folder, { mode: 0o700 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
          program.error(`Skill folder already exists at ${folder}. Choose another output directory.`);
        }
        throw error;
      }
      const path = join(folder, 'SKILL.md');
      try {
        writeFileSync(path, content, { flag: 'wx', mode: 0o600 });
      } catch (error) {
        try { rmdirSync(folder); } catch { /* Keep files created by another process. */ }
        throw error;
      }
      console.log(`Skill draft written to ${path}`);
    });
}
