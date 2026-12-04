import fs from 'node:fs';
import path from 'node:path';

/** Path of the .env the server writes to; ENV_FILE overrides it (used in tests). */
export function envFilePath(): string {
  const override = process.env.ENV_FILE?.trim();
  return override ? path.resolve(process.cwd(), override) : path.resolve(process.cwd(), '.env');
}

function readEnvFile(): string {
  try {
    return fs.readFileSync(envFilePath(), 'utf8');
  } catch {
    return '';
  }
}

/**
 * Upserts KEY=value pairs in .env while preserving every other line/comment.
 * Used by the setup wizard and the first-run secret generator so a normal
 * install never has to hand-edit the file.
 */
export function setEnvValues(values: Record<string, string>): void {
  const lines = readEnvFile().split(/\r?\n/);
  const remaining = new Map(
    Object.entries(values).map(([key, value]) => [key, String(value).replace(/[\r\n]+/g, ' ')]),
  );

  const out = lines.map((line) => {
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line);
    if (!match) return line;
    const key = match[1];
    if (!remaining.has(key)) return line;
    const value = remaining.get(key)!;
    remaining.delete(key);
    return `${key}=${value}`;
  });

  for (const [key, value] of remaining) out.push(`${key}=${value}`);

  while (out.length && out[out.length - 1].trim() === '') out.pop();
  out.push('');

  const file = envFilePath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, out.join('\n'), { mode: 0o600 });
  fs.renameSync(tmp, file);
}
