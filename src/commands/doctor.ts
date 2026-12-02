import { Command, Option } from 'commander';
import { accessSync, constants, existsSync, statSync } from 'fs';
import { dirname, join } from 'path';
import { configureHooks } from '../hooks/settings';
import { normalizeProjectPath } from '../lib/claude-project';
import { loadProcmemConfig } from '../lib/config';
import { graphsPath } from '../lib/data-store';
import { projectEnrollment } from '../lib/project-memory';
import { strong } from './output';

type Check = { check: string; level: 'ok' | 'info' | 'warn' | 'error'; message: string };

function verifyWriteAccess(location: string): void {
  let directory = location;
  while (!existsSync(directory)) {
    const parent = dirname(directory);
    if (parent === directory) throw new Error('no accessible parent');
    directory = parent;
  }
  if (!statSync(directory).isDirectory()) throw new Error('path is not a directory');
  accessSync(directory, constants.W_OK | constants.X_OK);
}

export function registerDoctor(program: Command, cliPath: string): void {
  program.command('doctor')
    .description('Diagnose project storage and Claude Code hooks without changing files')
    .option('-r, --repo <path>', 'Repository to diagnose', '.')
    .option('--strict', 'Fail if the launcher or enrolled hooks need repair')
    .addOption(new Option('--format <type>', 'Output format').choices(['text', 'json']).default('text'))
    .action(opts => {
      const project = normalizeProjectPath(opts.repo);
      const config = loadProcmemConfig(project);
      const registryDir = loadProcmemConfig(null).dataDir;
      const checks: Check[] = [];
      const add = (check: string, level: Check['level'], message: string) => checks.push({ check, level, message });
      const strictLevel = opts.strict ? 'error' : 'warn';

      const nodeMajor = Number(process.versions.node.split('.')[0]);
      add('runtime', nodeMajor >= 20 ? 'ok' : 'error', nodeMajor >= 20
        ? `Node ${process.version}` : `Node.js 20+ required (found ${process.version})`);

      let dataDir = config.dataDir;
      let enrolled = false;
      try {
        const registration = projectEnrollment(registryDir, project);
        if (registration) dataDir = registration.dataDir;
        enrolled = Boolean(registration?.enabled);
        add('enrollment', enrolled ? 'ok' : 'info', enrolled ? 'This repo is enrolled for automatic memory'
          : registration ? 'Automatic memory is paused for this repo' : 'Automatic memory is off. Run `engram init` to enroll this repo.');
      } catch (error) {
        add('enrollment', strictLevel, (error as Error).message);
      }

      for (const [check, directory] of [['storage', dataDir], ['registry', registryDir]] as const) {
        if (check === 'registry' && directory === dataDir) continue;
        try {
          verifyWriteAccess(directory);
          add(check, 'ok', `Write access available for ${directory}`);
        } catch {
          add(check, 'error', `Cannot write to ${directory}`);
        }
      }

      add('launcher', existsSync(cliPath) ? 'ok' : strictLevel, existsSync(cliPath)
        ? 'Built CLI present' : 'Built CLI missing. Build from source or reinstall Engram.');

      const histories = join(config.claudeDir, 'projects');
      add('transcripts', existsSync(histories) ? 'ok' : 'info', existsSync(histories)
        ? `Claude Code history at ${histories}` : 'Claude Code history is empty. Try `engram demo` or start a Claude Code session.');

      try {
        const status = configureHooks({ claudeDir: config.claudeDir, registryDir, cliPath, inspect: true });
        if (status.disabled) {
          add('hooks', enrolled ? strictLevel : 'warn', 'Claude Code hooks are disabled in user settings');
        } else if (status.issues.length || status.legacyStart) {
          const message = status.issues.length ? status.issues.join('. ') : 'Legacy Engram startup hook found';
          add('hooks', enrolled ? strictLevel : 'warn', message + '. Run `engram hook` to refresh.');
        } else if (status.prompt && status.stop) {
          add('hooks', 'ok', `Engram UserPromptSubmit and Stop hooks installed in ${status.path}`);
        } else {
          add('hooks', enrolled ? strictLevel : 'info', 'Engram hook setup is incomplete. Run `engram hook` to install.');
        }
      } catch (error) {
        add('hooks', strictLevel, (error as Error).message);
      }

      const path = graphsPath(dataDir);
      add('history', existsSync(path) ? 'ok' : 'info', existsSync(path)
        ? `Engram session store at ${path}` : 'Engram session store is empty. Try `engram backtest --scan` for a preview.');

      const ok = checks.every(check => check.level !== 'error');
      if (opts.format === 'json') {
        console.log(JSON.stringify({ ok, project, checks }, null, 2));
      } else {
        const marks = { ok: '✓', info: '·', warn: '⚠', error: '✗' };
        console.log(strong('Engram doctor'));
        for (const check of checks) console.log(`  ${marks[check.level]} ${check.message}`);
      }
      if (!ok) process.exitCode = 1;
    });
}
