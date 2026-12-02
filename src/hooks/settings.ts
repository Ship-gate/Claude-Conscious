import { readFileSync, statSync } from 'fs';
import { isAbsolute, join } from 'path';
import { normalizeProjectPath } from '../lib/claude-project';
import { writeJsonAtomic } from '../lib/files';

type Settings = Record<string, unknown>;
const events = { Stop: 'hook-run', UserPromptSubmit: 'hook-prompt', SessionStart: 'hook-start', Start: 'hook-start' } as const;
type Event = keyof typeof events;

function isObject(value: unknown): value is Settings {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readSettings(path: string): Settings {
  let content: string;
  try {
    content = readFileSync(path, 'utf-8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw new Error(`Could not read ${path}: ${(error as Error).message}`);
  }
  let settings: unknown;
  try {
    settings = JSON.parse(content);
  } catch {
    throw new Error(`Could not read ${path}: invalid JSON`);
  }
  if (!isObject(settings)) throw new Error(`Could not read ${path}: expected a JSON object`);
  if (settings.hooks !== undefined && !isObject(settings.hooks)) {
    throw new Error(`Could not read ${path}: expected hooks to be an object`);
  }
  return settings;
}

function isCliPath(value: string, cliPath: string): boolean {
  const path = value.replace(/\\/g, '/');
  return path === cliPath.replace(/\\/g, '/') || /(?:^|\/)claude-conscious\/dist\/cli\.js$/i.test(path);
}

function isEngramHandler(handler: unknown, subcommand: string, cliPath: string): boolean {
  if (!isObject(handler) || handler.type !== 'command' || typeof handler.command !== 'string') {
    return false;
  }
  const command = handler.command;
  if (Array.isArray(handler.args)) {
    return /(?:^|[/\\])node(?:\.exe)?$/i.test(command)
      && typeof handler.args[0] === 'string' && isCliPath(handler.args[0], cliPath)
      && handler.args[1] === subcommand && handler.args[2] === '--registry-dir';
  }
  if (command === `engram ${subcommand}` || command === `claude-conscious ${subcommand}`) {
    return true;
  }
  const match = /^(?:node|'.+[/\\]node(?:\.exe)?') (?:"([^"]+)"|'(.*)'|([^\s]+)) (hook-run|hook-start)(?: --data-dir .+)?$/.exec(command);
  if (match?.[4] !== subcommand) return false;
  const path = (match[1] || match[2] || match[3]).replace(/'\\''/g, "'");
  return isCliPath(path, cliPath);
}

function hookIssue(handler: Settings, cliPath: string, registryDir: string): string | undefined {
  const args = handler.args;
  const command = handler.command;
  if (!Array.isArray(args) || typeof args[0] !== 'string' || typeof command !== 'string'
      || !isAbsolute(command) || !isAbsolute(args[0])) {
    return 'uses an older launcher';
  }
  if (![command, args[0]].every(path => statSync(path, { throwIfNoEntry: false })?.isFile())) {
    return 'points to a missing Node or Engram executable';
  }
  if (normalizeProjectPath(args[0]) !== normalizeProjectPath(cliPath)) {
    return 'points to a different Engram installation';
  }
  if (args[3] !== registryDir || args.length !== 4) return 'uses a different Engram registry';
}

export function configureHooks(options: {
  claudeDir: string;
  registryDir: string;
  cliPath: string;
  uninstall?: boolean;
  sync?: boolean;
  inspect?: boolean;
}): { path: string; changed: boolean; stop: boolean; prompt: boolean; legacyStart: boolean; disabled: boolean; issues: string[] } {
  const { claudeDir, registryDir, cliPath, uninstall, sync, inspect } = options;
  const path = join(claudeDir, 'settings.json');
  const settings = readSettings(path);
  const hooks = { ...(settings.hooks as Settings | undefined) };
  const found = { Stop: false, UserPromptSubmit: false, SessionStart: false, Start: false };
  const issues: string[] = [];
  const disabled = settings.disableAllHooks === true;

  for (const event of Object.keys(events) as Event[]) {
    const groups = hooks[event];
    if (groups !== undefined && !Array.isArray(groups)) {
      throw new Error(`Could not update ${path}: expected hooks.${event} to be an array`);
    }
    let owned = 0;
    const preserved = (groups ?? []).flatMap(group => {
      if (!isObject(group) || !Array.isArray(group.hooks)) return [group];
      const handlers = group.hooks.filter(handler => {
        if (!isEngramHandler(handler, events[event], cliPath)) return true;
        owned++;
        if (inspect && (event === 'Stop' || event === 'UserPromptSubmit')) {
          const issue = hookIssue(handler as Settings, cliPath, registryDir);
          if (issue) issues.push(`${event} hook ${issue}`);
        }
        return false;
      });
      if (handlers.length === group.hooks.length) return [group];
      found[event] = true;
      return handlers.length > 0 ? [{ ...group, hooks: handlers }] : [];
    });
    if (inspect && owned > 1) issues.push(`${event} has duplicate Engram handlers`);

    if (!uninstall && !inspect && (event === 'Stop' || event === 'UserPromptSubmit')) {
      preserved.push({
        matcher: '',
        hooks: [{
          type: 'command',
          command: process.execPath,
          args: [cliPath, events[event], '--registry-dir', registryDir],
          ...(event === 'UserPromptSubmit' ? { timeout: 2 } : {}),
          ...(event === 'Stop' && !sync ? { async: true } : {}),
        }],
      });
    }

    if (preserved.length > 0) hooks[event] = preserved;
    else if (found[event]) delete hooks[event];
  }

  if (inspect) {
    return {
      path, changed: false, stop: found.Stop, prompt: found.UserPromptSubmit,
      legacyStart: found.SessionStart || found.Start,
      disabled, issues: [...new Set(issues)],
    };
  }

  const changed = JSON.stringify(hooks) !== JSON.stringify(settings.hooks ?? {});
  if (changed) writeJsonAtomic(path, { ...settings, hooks });
  return { path, changed, stop: !uninstall, prompt: !uninstall, legacyStart: false, disabled, issues: [] };
}
