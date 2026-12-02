import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFile, spawnSync } from 'child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { promisify } from 'util';
import { parse } from 'yaml';
import { configureHooks } from '../src/hooks/settings';
import { projectIndexPath, projectStateDir } from '../src/lib/data-store';
import { setEnrollment } from '../src/lib/project-memory';

let sandbox: string;
let fixtureHome: string;
let repo: string;
let claudeDir: string;
let dataDir: string;

const packageDir = join(__dirname, '..');
const run = promisify(execFile);
const cliEntrypoint = [require.resolve('tsx/cli'), join(packageDir, 'src/cli.ts')];

function cliEnv() {
  return { ...process.env, HOME: fixtureHome, USERPROFILE: fixtureHome, CLAUDE_CONFIG_DIR: claudeDir };
}

function cli(args: string[], input?: object) {
  return spawnSync(process.execPath, [...cliEntrypoint, ...args], {
    cwd: repo,
    env: cliEnv(),
    input: input ? JSON.stringify(input) : undefined,
    encoding: 'utf8',
  });
}

beforeEach(() => {
  sandbox = realpathSync.native(mkdtempSync(join(tmpdir(), 'engram-cli-')));
  fixtureHome = join(sandbox, 'home');
  repo = join(sandbox, 'repo-with-dashes');
  claudeDir = join(fixtureHome, '.claude');
  dataDir = join(fixtureHome, '.claude-conscious');
  mkdirSync(repo);
  mkdirSync(claudeDir, { recursive: true });
});

afterEach(() => rmSync(sandbox, { recursive: true, force: true }));

describe('engram CLI', () => {
  it('previews and sets up only the selected repository, including slug collisions', () => {
    const transcriptDir = join(claudeDir, 'projects', repo.replace(/[^a-zA-Z0-9]/g, '-'));
    mkdirSync(transcriptDir, { recursive: true });
    const alias = join(sandbox, 'repo-alias');
    symlinkSync(repo, alias, 'junction');
    const collidingRepo = join(sandbox, 'repo', 'with-dashes');
    const ids = ['a1234567-1234-1234-1234-123456789abc', 'b1234567-1234-1234-1234-123456789abc'];
    for (const [i, cwd] of [alias, collidingRepo].entries()) {
      writeFileSync(join(transcriptDir, `${ids[i]}.jsonl`), JSON.stringify({
        type: 'user', cwd, sessionId: ids[i], timestamp: '2026-01-01T00:00:00.000Z',
        message: { content: 'Fix the login route' },
      }));
    }

    const preview = cli(['init', '--dry-run']);
    expect(preview.status, preview.stderr).toBe(0);
    expect(preview.stdout).toContain('1 matched');
    expect(existsSync(dataDir)).toBe(false);
    expect(existsSync(join(claudeDir, 'settings.json'))).toBe(false);
    expect(existsSync(join(repo, 'CLAUDE_STRATEGIES.md'))).toBe(false);

    const backtest = cli(['backtest', '--scan', '--format', 'json']);
    expect(backtest.status, backtest.stderr).toBe(0);
    expect(JSON.parse(backtest.stdout)).toMatchObject({
      source: 'Claude Code transcripts', sessions: 1, transcriptsRead: 2,
    });
    const missing = cli(['backtest', '--scan', '--repo', join(sandbox, 'elsewhere'), '--format', 'json']);
    expect(JSON.parse(missing.stdout)).toMatchObject({ sessions: 0, transcriptsRead: 0 });
    expect(existsSync(dataDir)).toBe(false);
    expect(existsSync(join(claudeDir, 'settings.json'))).toBe(false);

    const setup = cli(['init', '--no-hook']);
    expect(setup.status, setup.stderr).toBe(0);
    const stored = JSON.parse(readFileSync(join(dataDir, 'decision-graphs.json'), 'utf8'));
    expect(stored).toMatchObject([{ project: repo, sessionId: ids[0] }]);
    expect(existsSync(projectIndexPath(dataDir, repo))).toBe(true);
    expect(existsSync(projectIndexPath(dataDir, collidingRepo))).toBe(false);
    expect(existsSync(join(claudeDir, 'settings.json'))).toBe(false);

    const analyze = cli(['analyze', '--repo', repo, '--limit', '3']);
    expect(analyze.status, analyze.stderr).toBe(0);
    expect(analyze.stdout).toContain('Merged 1 of 2');
    expect(cli(['analyze', '--limit', '2x']).stderr).toContain('Expected a positive integer.');
  });

  it('matches preview to hook output, tracks recall without prompt text, and respects mute', () => {
    const path = projectIndexPath(dataDir, repo);
    mkdirSync(join(dataDir, 'indices'), { recursive: true });
    writeFileSync(join(repo, 'CLAUDE_STRATEGIES.md'), 'ARBITRARY REPO FILE');
    const id = 'detour-123456789abc';
    const evidence = ['private-session-1', 'private-session-2'].map(sessionId => ({
      sessionId, timestamp: '2026-01-01T00:00:00Z', outcome: 'confirmed', summary: 'Private file reference',
    }));
    writeFileSync(path, JSON.stringify({
      project: repo,
      strategies: [
        {
          id, confidence: 0.8, content: 'Check src/cart/discounts.ts first.',
          supportingEvidence: evidence, tags: ['auto-extracted'],
          triggerPattern: { filePatterns: ['src/cart/discounts.ts'], moduleAreas: ['src/cart'], promptKeywords: [] },
        },
      ],
    }));

    const prompt = 'Fix src/cart/discounts.ts PRIVATE_PROMPT';
    const payload = { cwd: repo, session_id: 'private-session-1', prompt };
    const promptHook = ['hook-prompt', '--registry-dir', dataDir];
    expect(cli(promptHook, payload).stdout).toBe('');
    setEnrollment(dataDir, repo, dataDir);

    const preview = cli(['recall', prompt, '--format', 'context']);
    expect(preview.status, preview.stderr).toBe(0);
    const result = cli(promptHook, payload);
    expect(result.status, result.stderr).toBe(0);
    const response = JSON.parse(result.stdout).hookSpecificOutput;
    expect(response.hookEventName).toBe('UserPromptSubmit');
    expect(response.additionalContext).toBe(preview.stdout.trimEnd());
    expect(response.additionalContext).toContain('Check src/cart/discounts.ts first.');
    expect(response.additionalContext).not.toMatch(/ARBITRARY REPO FILE|PRIVATE_PROMPT/);
    expect(cli(promptHook, payload).stdout).toBe('');
    expect(cli(promptHook, { ...payload, cwd: sandbox }).stdout).toBe('');
    expect(cli(promptHook, { ...payload, session_id: 'new-id', prompt: 'Fix the cartoon' }).stdout).toBe('');

    const inspect = JSON.parse(cli(['memory', id, '--format', 'json']).stdout);
    expect(inspect.evidence.map((entry: {sessionId: string}) => entry.sessionId)).toEqual(evidence.map(entry => entry.sessionId));
    expect(cli(['memory', id, '--mute']).stdout).toContain('muted');
    expect(cli(['recall', prompt, '--format', 'context']).stdout).toBe('');
    expect(cli(['memory', id, '--unmute']).stdout).toContain('eligible for recall');

    const recap = cli(['recap', '--share']);
    expect(recap.status, recap.stderr).toBe(0);
    expect(recap.stdout).toContain('Sessions with recorded recall · 1');
    expect(recap.stdout).not.toMatch(/repo-with-dashes|private-session|PRIVATE_PROMPT|discounts|Private file/);
    const log = readFileSync(join(projectStateDir(dataDir, repo), 'recalls.json'), 'utf8');
    expect(log).not.toMatch(/private-session|PRIVATE_PROMPT/);
    expect(cli(['hook', '--pause']).status).toBe(0);
    expect(cli(promptHook, { ...payload, session_id: 'another-session' }).stdout).toBe('');
    expect(cli(['recall', prompt, '--format', 'context']).stdout).toBe(preview.stdout);
  }, 15_000);

  it('runs the sample workflow without touching project or global state', () => {
    const result = cli(['demo']);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('6 synthetic Claude Code sessions');
    expect(result.stdout).toContain('3 observed sessions');
    expect(result.stdout).toContain('Unrelated task · 0 matches');
    const benchmark = cli(['backtest', '--sample', '--format', 'markdown']);
    expect(benchmark.status, benchmark.stderr).toBe(0);
    expect(benchmark.stdout).toContain('2/7 tasks where the prompt named none');
    expect(benchmark.stdout).not.toMatch(/sample-05|src\/cart|repo-with-dashes/);
    expect(existsSync(dataDir)).toBe(false);
    expect(existsSync(join(claudeDir, 'settings.json'))).toBe(false);
  });

  it('exports a legacy learned strategy as a private, non-overwriting skill draft', () => {
    const id = 'detour-123456789abc';
    const name = 'engram-' + id;
    const index = projectIndexPath(dataDir, repo);
    mkdirSync(join(dataDir, 'indices'), { recursive: true });
    writeFileSync(index, JSON.stringify({
      project: repo,
      strategies: [{
        id,
        content: 'Check src/cart/discounts.ts first.\nPRIVATE_SESSION_TEXT',
        tags: ['auto-extracted'],
        supportingEvidence: [{ sessionId: 'private-id-1' }, { sessionId: 'private-id-2' }],
        triggerPattern: { filePatterns: ['src/cart/discounts.ts', 'src/legacy/price.ts'] },
      }],
    }));
    const out = join(sandbox, 'drafts with spaces');
    const preview = cli(['playbook', id]);
    expect(preview.status, preview.stderr).toBe(0);
    expect(existsSync(out)).toBe(false);
    expect(preview.stdout).not.toMatch(/PRIVATE_SESSION_TEXT|private-id|repo-with-dashes/);
    expect(parse(preview.stdout.split('---')[1])).toMatchObject({
      name,
      description: expect.stringContaining('src/cart/discounts.ts'),
    });
    expect(preview.stdout).toContain('   - `src/cart/discounts.ts`');
    expect(preview.stdout).not.toContain('   - `src/legacy/price.ts`');

    const exported = cli(['playbook', id, '--out', out]);
    expect(exported.status, exported.stderr).toBe(0);
    const path = join(out, name, 'SKILL.md');
    expect(readFileSync(path, 'utf8')).toBe(preview.stdout);
    const retry = cli(['playbook', id, '--out', out]);
    expect(retry.status).toBe(1);
    expect(retry.stderr).toContain('Skill folder already exists');
    expect(readFileSync(path, 'utf8')).toBe(preview.stdout);
  });

  it('diagnoses a fresh setup without writes and reports stale hooks for enrolled repos', () => {
    const empty = cli(['doctor', '--format', 'json']);
    expect(empty.status, empty.stderr).toBe(0);
    expect(JSON.parse(empty.stdout).checks).toContainEqual(expect.objectContaining({
      check: 'history', level: 'info',
    }));
    expect(existsSync(dataDir)).toBe(false);
    const path = join(claudeDir, 'settings.json');
    expect(existsSync(path)).toBe(false);

    setEnrollment(dataDir, repo, dataDir);
    const staleCli = join(sandbox, 'node_modules', 'claude-conscious', 'dist', 'cli.js');
    const settings = JSON.stringify({
      hooks: { Stop: [{ hooks: [{ type: 'command', command: process.execPath,
        args: [staleCli, 'hook-run', '--registry-dir', dataDir],
      }] }] },
    });
    writeFileSync(path, settings);
    const diagnosis = cli(['doctor', '--strict', '--format', 'json']);
    expect(diagnosis.status).toBe(1);
    expect(JSON.parse(diagnosis.stdout)).toMatchObject({
      ok: false,
      checks: expect.arrayContaining([expect.objectContaining({
        check: 'hooks', level: 'error', message: expect.stringContaining('missing Node or Engram executable'),
      })]),
    });
    expect(readFileSync(path, 'utf8')).toBe(settings);
  });

  it('retains both sessions when Stop hooks overlap', async () => {
    setEnrollment(dataDir, repo, dataDir);
    const ids = ['a1234567-1234-1234-1234-123456789abc', 'b1234567-1234-1234-1234-123456789abc'];
    await Promise.all(ids.map(id => {
      const path = join(sandbox, `${id}.jsonl`);
      writeFileSync(path, JSON.stringify({
        type: 'user', cwd: repo, sessionId: id, timestamp: '2026-01-01T00:00:00.000Z',
        message: { content: 'Fix the login route' },
      }));
      const processResult = run(process.execPath, [...cliEntrypoint, 'hook-run', '--registry-dir', dataDir], {
        cwd: repo,
        env: cliEnv(),
      });
      processResult.child.stdin?.end(JSON.stringify({ cwd: repo, transcript_path: path }));
      return processResult;
    }));
    const stored = JSON.parse(readFileSync(join(dataDir, 'decision-graphs.json'), 'utf8'));
    expect(stored.map((graph: { sessionId: string }) => graph.sessionId).sort()).toEqual(ids);
    const index = JSON.parse(readFileSync(projectIndexPath(dataDir, repo), 'utf8'));
    expect(index.sessionsAnalyzed).toBe(2);
  });
});

describe('Claude hook configuration', () => {
  it('upgrades legacy entries, preserves other handlers, and removes only Engram entries', () => {
    const path = join(claudeDir, 'settings.json');
    const cliPath = join(sandbox, 'node_modules', 'claude-conscious', 'dist', 'cli.js');
    const unrelated = { type: 'command', command: 'echo "engram hook-run"' };
    const group = { matcher: '*', hooks: [unrelated] };
    const permissions = { allow: ['Read'] };
    writeFileSync(path, JSON.stringify({
      permissions,
      hooks: {
        Stop: [{ ...group, hooks: [...group.hooks, { type: 'command', command: 'engram hook-run' }] }],
        Start: [{ hooks: [{ type: 'command', command: 'engram hook-start', async: true }] }],
        SessionStart: [{ hooks: [{ type: 'command', command: 'claude-conscious hook-start' }] }],
        PreToolUse: [group],
      },
    }));

    const config = { claudeDir, registryDir: dataDir, cliPath };
    expect(configureHooks({ ...config, inspect: true })).toMatchObject({ stop: true, prompt: false, legacyStart: true });
    expect(configureHooks(config).changed).toBe(true);
    expect(configureHooks(config).changed).toBe(false);
    const upgraded = JSON.parse(readFileSync(path, 'utf8'));
    expect(upgraded.hooks.Start).toBeUndefined();
    expect(upgraded.hooks.Stop[0]).toEqual(group);
    expect(upgraded.hooks.Stop[1].hooks[0].async).toBe(true);
    expect(upgraded.hooks.SessionStart).toBeUndefined();
    expect(upgraded.hooks.UserPromptSubmit[0].hooks[0]).toMatchObject({
      command: process.execPath, args: [cliPath, 'hook-prompt', '--registry-dir', dataDir],
    });

    expect(configureHooks({ ...config, sync: true }).changed).toBe(true);
    expect(configureHooks({ ...config, uninstall: true }).changed).toBe(true);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({
      permissions, hooks: { Stop: [group], PreToolUse: [group] },
    });
  });

  it('leaves malformed settings byte-for-byte intact', () => {
    const path = join(claudeDir, 'settings.json');
    const invalid = '{"hooks":';
    writeFileSync(path, invalid);
    expect(() => configureHooks({ claudeDir, registryDir: dataDir, cliPath: 'dist/cli.js' })).toThrow('Could not read');
    expect(readFileSync(path, 'utf8')).toBe(invalid);
  });
});
