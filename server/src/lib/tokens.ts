import { promises as fs } from 'node:fs';
import path from 'node:path';

export interface StoredTokens {
  accessToken: string;
  refreshToken: string;
  /** Epoch ms at which the access token stops being valid. */
  expiresAt: number;
  scope?: string;
  obtainedAt: number;
}

/**
 * Persists the Host's Spotify tokens in a local JSON file (mode 0600).
 * Nothing leaves the laptop; the file lives in server/.data which is git-ignored.
 */
export class TokenStore {
  private readonly file: string;

  constructor(dataDir: string) {
    this.file = path.join(dataDir, 'tokens.json');
  }

  get location(): string {
    return this.file;
  }

  async load(): Promise<StoredTokens | null> {
    try {
      const raw = await fs.readFile(this.file, 'utf8');
      const parsed = JSON.parse(raw) as Partial<StoredTokens>;
      if (!parsed.accessToken || !parsed.refreshToken || !parsed.expiresAt) return null;
      return {
        accessToken: parsed.accessToken,
        refreshToken: parsed.refreshToken,
        expiresAt: parsed.expiresAt,
        scope: parsed.scope,
        obtainedAt: parsed.obtainedAt ?? Date.now(),
      };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code !== 'ENOENT') {
        console.warn(`[tokens] could not read ${this.file}: ${(err as Error).message}`);
      }
      return null;
    }
  }

  async save(tokens: StoredTokens): Promise<void> {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(tokens, null, 2), { mode: 0o600 });
    await fs.rename(tmp, this.file);
  }

  async clear(): Promise<void> {
    await fs.rm(this.file, { force: true });
  }
}
