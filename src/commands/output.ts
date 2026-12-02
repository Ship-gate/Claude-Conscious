import { InvalidArgumentError } from 'commander';

export function terminalText(value: string): string {
  return value.replace(/[\p{Cc}\p{Cf}]/gu, ch => ch === '\n' || ch === '\t' ? ch : '');
}

export function strong(value: string): string {
  const forced = process.env.FORCE_COLOR;
  const color = forced === '0' ? false : forced ? true : process.stdout.isTTY && process.env.NO_COLOR === undefined;
  return color ? `\x1b[1m${value}\x1b[22m` : value;
}

export function sessionLimit(value: string): number {
  const limit = Number(value);
  if (!/^\d+$/.test(value) || limit < 1 || !Number.isSafeInteger(limit)) {
    throw new InvalidArgumentError('Expected a positive integer.');
  }
  return limit;
}
