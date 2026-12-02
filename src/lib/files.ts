import { randomUUID } from 'crypto';
import { mkdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { lock } from 'proper-lockfile';

export function writeJsonAtomic(path: string, content: unknown): void {
  let target = path;
  let mode = 0o600;
  try {
    target = realpathSync(path);
    mode = statSync(target).mode & 0o777;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  mkdirSync(dirname(target), { recursive: true });
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify(content, null, 2) + '\n', { mode, flag: 'wx' });
    renameSync(temporary, target);
  } finally {
    rmSync(temporary, { force: true });
  }
}

export async function withWriteLock<T>(directory: string, operation: () => T): Promise<T> {
  mkdirSync(directory, { recursive: true });
  const lockPath = join(realpathSync(directory), '.engram-write.lock');
  const release = await lock(directory, {
    lockfilePath: lockPath,
    stale: 30_000,
    retries: { retries: 10, minTimeout: 40, maxTimeout: 500 },
  });
  try {
    return await operation();
  } finally {
    await release();
  }
}
