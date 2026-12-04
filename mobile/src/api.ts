/** Shapes mirror `server/src/lib/nowPlaying.ts` exactly. */

export interface Track {
  id: string | null;
  uri: string;
  name: string;
  artists: string[];
  album: string;
  albumArt: string | null;
  durationMs: number;
  explicit: boolean;
}

export interface Device {
  id: string | null;
  name: string;
  type: string;
  volumePercent: number | null;
  isActive: boolean;
  isRestricted: boolean;
}

export interface NowPlaying {
  fetchedAt: number;
  isPlaying: boolean;
  progressMs: number;
  shuffle: boolean;
  repeatMode: 'off' | 'track' | 'context';
  track: Track | null;
  device: Device | null;
}

export interface QueuePayload {
  currentlyPlaying: Track | null;
  queue: Track[];
}

/** The tunnel or LAN address plus the shared secret, as saved on the phone. */
export interface Connection {
  baseUrl: string;
  secret: string;
}

export type ControlAction = 'play' | 'pause' | 'next' | 'previous' | 'seekForward' | 'seekBackward' | 'playTrack' | 'shuffle' | 'repeat';

export function normaliseBaseUrl(raw: string): string {
  let value = raw.trim();
  if (!value) return '';
  if (!/^https?:\/\//i.test(value)) value = `http://${value}`;
  return value.replace(/\/+$/, '');
}

/**
 * Reads a join link — the deep link the host's QR encodes
 * (`exp://…/--/join?server=…&key=…`) or the web page (`http://…/join?key=…`) —
 * into a Connection. Returns null when the link carries no secret.
 */
export function parseJoinUrl(raw: string | null | undefined): Connection | null {
  const text = (raw ?? '').trim();
  if (!text) return null;

  const queryAt = text.indexOf('?');
  const query = queryAt >= 0 ? text.slice(queryAt + 1).split('#')[0] : '';
  const params: Record<string, string> = {};

  for (const pair of query.split('&')) {
    if (!pair) continue;
    const eq = pair.indexOf('=');
    const name = decode(eq >= 0 ? pair.slice(0, eq) : pair).toLowerCase();
    const value = eq >= 0 ? decode(pair.slice(eq + 1)) : '';
    if (name) params[name] = value;
  }

  const secret = params.key || params.secret || '';
  let server = params.server || params.baseurl || '';
  if (!server) {
    // A bare web join link: the server that served it is the server to dial.
    const origin = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]+)/i.exec(text);
    if (origin) server = `http://${origin[1]}`;
  }

  if (!secret || !server) return null;
  return { baseUrl: normaliseBaseUrl(server), secret };
}

function decode(value: string): string {
  try {
    return decodeURIComponent(value.replace(/\+/g, ' ')).trim();
  } catch {
    return value.trim();
  }
}

export function streamUrl(conn: Connection): string {
  return `${normaliseBaseUrl(conn.baseUrl)}/hls/playlist.m3u8?key=${encodeURIComponent(conn.secret)}`;
}

export function socketUrl(conn: Connection): string {
  const base = normaliseBaseUrl(conn.baseUrl).replace(/^http/i, 'ws');
  return `${base}/ws?key=${encodeURIComponent(conn.secret)}`;
}

async function request<T>(conn: Connection, path: string, init?: RequestInit): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);

  try {
    const response = await fetch(`${normaliseBaseUrl(conn.baseUrl)}${path}`, {
      ...init,
      headers: {
        'x-jam-secret': conn.secret,
        ...(init?.body ? { 'content-type': 'application/json' } : {}),
        ...(init?.headers ?? {}),
      },
      signal: controller.signal,
    });

    const text = await response.text();
    let body: unknown = null;
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        body = { error: text.slice(0, 200) };
      }
    }

    if (!response.ok) {
      const message =
        body && typeof body === 'object' && 'error' in body
          ? String((body as { error: unknown }).error)
          : `HTTP ${response.status}`;
      throw new Error(message);
    }

    return body as T;
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('The server did not answer in time.');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export const jam = {
  health: (conn: Connection) => request<{ ok: boolean; authenticated: boolean }>(conn, '/api/health'),
  nowPlaying: (conn: Connection) => request<NowPlaying>(conn, '/api/now-playing'),
  queue: (conn: Connection) => request<QueuePayload>(conn, '/api/queue'),
  search: (conn: Connection, query: string) =>
    request<{ tracks: Track[] }>(conn, `/api/search?q=${encodeURIComponent(query)}`),
  control: (conn: Connection, action: ControlAction, extra?: Record<string, unknown>) =>
    request<{ ok: boolean }>(conn, '/api/controls', {
      method: 'POST',
      body: JSON.stringify(
        extra ? { action, ...extra } : { action },
      ),
    }),
  seek: (conn: Connection, positionMs: number) =>
    request<{ ok: boolean }>(conn, '/api/controls', {
      method: 'POST',
      body: JSON.stringify({ action: 'seek', positionMs }),
    }),
  playTrack: (conn: Connection, uri: string) =>
    request<{ ok: boolean }>(conn, '/api/controls', {
      method: 'POST',
      body: JSON.stringify({ action: 'playTrack', uri }),
    }),
  enqueue: (conn: Connection, uri: string) =>
    request<{ added: string[]; failed: { uri: string; error: string }[] }>(conn, '/api/queue', {
      method: 'POST',
      body: JSON.stringify({ uri }),
    }),
};
