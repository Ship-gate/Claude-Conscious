import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const npmCli = process.env.npm_execpath;
assert(npmCli, 'Run this check through npm run verify:npm.');
const requirePackage = createRequire(import.meta.url);
const root = fileURLToPath(new URL('../', import.meta.url));
const readJson = path => JSON.parse(readFileSync(path, 'utf8'));
const { name, version } = readJson(join(root, 'package.json'));
const scratch = realpathSync.native(mkdtempSync(join(tmpdir(), 'engram-npm-')));
const consumer = join(scratch, 'consumer');
const project = join(scratch, 'repo with spaces');
const home = join(scratch, 'isolated-home');
const claudeDir = join(scratch, 'claude-config');
const dataDir = join(home, '.claude-conscious');
const settingsPath = join(claudeDir, 'settings.json');
const userConfig = join(scratch, 'empty-npmrc');
const npmArgs = ['--registry=https://registry.npmjs.org/', '--userconfig', userConfig, '--cache', join(scratch, 'npm-cache')];
const env = { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: claudeDir };
const supplied = process.argv[2] ? resolve(process.argv[2]) : undefined;

const npm = (args, cwd = root) => execFileSync(process.execPath, [npmCli, ...npmArgs, ...args], {
  cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'],
});
const launch = (bin, args) => npm(['exec', '--offline', '--prefix', consumer, '--', bin, ...args], project);
const engram = (...args) => launch('engram', args);

function transcript(cwd, sequence, task, detour) {
  const id = `00000000-0000-0000-0000-${String(sequence).padStart(12, '0')}`;
  const slug = cwd.replace(/[^a-zA-Z0-9]/g, '-');
  const folder = join(claudeDir, 'projects', slug);
  const user = content => ({ type: 'user', message: { content } });
  const tool = (name, file) => ({
    type: 'assistant',
    message: { content: [{ type: 'tool_use', name, input: { file_path: join(cwd, file) } }] },
  });
  const edited = 'src/cart/discounts.ts';
  const records = [user(task)];
  if (detour) records.push(tool('Read', 'src/catalog/legacy-price.ts'), user(`No, look at ${edited} instead.`));
  records.push(tool('Edit', edited));
  const start = Date.now() - (10 - sequence) * 3_600_000;
  const body = records.map((record, i) => JSON.stringify({
    ...record, cwd, sessionId: id, uuid: `${id}-${i}`, timestamp: new Date(start + i * 1000).toISOString(),
  })).join('\n');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, `${id}.jsonl`), body + '\n');
}

try {
  for (const folder of [consumer, home, project]) mkdirSync(folder);
  writeFileSync(userConfig, '');
  const archive = supplied ?? join(scratch, JSON.parse(npm(['pack', '--json', '--pack-destination', scratch]))[0].filename);
  const dryRun = JSON.parse(npm(['publish', '--dry-run', '--ignore-scripts', '--json', '--tag', 'next', archive]));
  // npm can return a package record, an array, or a map keyed by package name.
  const inspection = dryRun[0] ?? dryRun[name] ?? dryRun;
  assert.equal(inspection.name, name);
  assert.equal(inspection.version, version);
  const integrity = 'sha512-' + createHash('sha512').update(readFileSync(archive)).digest('base64');
  assert.equal(inspection.integrity, integrity);
  const allowedRoot = new Set(['README.md', 'LICENSE', 'CHANGELOG.md', 'config.example.yaml', 'package.json']);
  const paths = new Set(inspection.files.map(file => file.path));
  for (const path of paths) {
    assert(allowedRoot.has(path) || /^dist\/(?:[a-z0-9-]+\/)*[a-z0-9-]+\.(?:js|d\.ts)$/.test(path), `Unexpected packed file: ${path}`);
  }
  for (const path of [...allowedRoot, 'dist/cli.js', 'dist/index.js', 'dist/index.d.ts']) {
    assert(paths.has(path), `Missing packed file: ${path}`);
  }

  npm(['install', '--prefix', consumer, '--no-package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund', archive]);
  const library = requirePackage(join(consumer, 'node_modules', name));
  assert.equal(typeof library.buildStrategyIndex, 'function');
  assert.equal(engram('--version').trim(), version);
  assert.equal(launch('claude-conscious', ['--version']).trim(), version);
  assert.match(engram('demo'), /Unrelated task · 0 matches/);
  assert.equal(JSON.parse(engram('backtest', '--sample', '--format', 'json')).newHits, 2);
  assert.equal(JSON.parse(engram('doctor', '--strict', '--format', 'json')).ok, true);
  assert.equal(existsSync(dataDir), false);
  assert.equal(existsSync(settingsPath), false);

  transcript(project, 1, 'Fix checkout discount totals', true);
  transcript(project, 2, 'Fix discounts on stacked vouchers', true);
  transcript(project, 3, 'Adjust cart discount rounding', false);
  transcript(join(scratch, 'another repo'), 4, 'Change discounts in another workspace', false);
  const scan = JSON.parse(engram('backtest', '--scan', '--format', 'json'));
  assert.equal(scan.sessions, 3);
  assert.equal(scan.newHits, 1);
  assert.equal(existsSync(dataDir), false);
  assert.equal(existsSync(settingsPath), false);

  const permissions = { allow: ['Read'] };
  writeFileSync(settingsPath, JSON.stringify({ permissions, hooks: {
    Stop: [{ hooks: [{ type: 'command', command: 'engram hook-run' }] }],
  } }));
  engram('init');
  const settings = readJson(settingsPath);
  assert.deepEqual(settings.permissions, permissions);
  assert.equal(JSON.parse(engram('doctor', '--strict', '--format', 'json')).ok, true);
  const prompt = 'Fix discount rounding in src/cart/discounts.ts';
  const preview = JSON.parse(engram('recall', prompt, '--format', 'json'));
  assert(preview.matches.length > 0);
  const hook = settings.hooks.UserPromptSubmit[0].hooks[0];
  const receipt = JSON.parse(execFileSync(hook.command, hook.args, {
    cwd: project, env, encoding: 'utf8', input: JSON.stringify({ cwd: project, prompt, session_id: 'release-check' }),
  }));
  assert.equal(receipt.hookSpecificOutput.additionalContext, preview.context);

  const strategy = preview.matches[0].id;
  const drafts = join(scratch, 'skill drafts');
  engram('playbook', strategy, '--out', drafts);
  assert.equal(readFileSync(join(drafts, `engram-${strategy}`, 'SKILL.md'), 'utf8'), engram('playbook', strategy));
  assert.match(engram('recap', '--share'), /Sessions with recorded recall · 1/);
  engram('hook', '--uninstall');
  assert.deepEqual(readJson(settingsPath), { permissions, hooks: {} });
  console.log(`Verified ${name}@${version} · ${paths.size} files · ${inspection.size} bytes`);
  console.log(integrity);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
