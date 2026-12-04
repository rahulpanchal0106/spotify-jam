import { Router, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { config } from '../config';
import { requireJamSecret } from '../middleware/requireJamSecret';
import { fetchNowPlaying, mapQueue, mapSearchResults } from '../lib/nowPlaying';
import type { SpotifyClient } from '../lib/spotify';
import { listAudioDevices, type AudioRelay } from '../stream';

type AsyncRoute = (req: Request, res: Response, next: NextFunction) => Promise<void>;
const asyncRoute = (fn: AsyncRoute): RequestHandler => (req, res, next) => {
  fn(req, res, next).catch(next);
};

const CONTROL_ACTIONS = [
  'play',
  'pause',
  'next',
  'previous',
  'seek',
  'playTrack',
  'volume',
  'shuffle',
  'repeat',
] as const;
type ControlAction = (typeof CONTROL_ACTIONS)[number];

function deviceQuery(deviceId: string | undefined): string {
  return deviceId ? `?device_id=${encodeURIComponent(deviceId)}` : '';
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Give Spotify a moment to apply a play command before the queue is checked. */
const QUEUE_SETTLE_MS = 400;
/** Add-to-queue takes one URI per call; never spend more than this on a repair. */
const MAX_QUEUE_REPAIR = 25;

/**
 * Tapping a track in the phone's queue must not wipe the queue.
 *
 * The queue the app shows is Spotify's own "next in queue" slice
 * (GET /me/player/queue), which holds a handful of items. Two things destroyed
 * it, both fixed here:
 *
 *  1. Skipping forward to reach the tapped track. `POST /me/player/next` moves
 *     the item it skips over into "recently played", so tapping item 3 of a
 *     3-item queue consumed all three and left the queue empty. It also played
 *     a burst of the skipped songs and invited 429s.
 *  2. Falling back to `PUT /me/player/play { uris: [uri] }`, which replaces the
 *     playback context and drops every queued item with it.
 *
 * So the jump is one atomic play with the tapped track first and everything
 * else still queued behind it, followed by a check that those items really are
 * back in the queue (some Spotify clients ignore the extra `uris`) and a repair
 * that re-queues anything missing, in order.
 *
 * Returns false when the track is not in the queue at all (a search result,
 * say), where replacing the playback context is the behaviour people expect.
 */
async function playFromQueue(
  spotify: SpotifyClient,
  uri: string,
  deviceId: string | undefined,
): Promise<boolean> {
  const snapshot = await readQueueUris(spotify);
  if (!snapshot) return false;

  const index = snapshot.indexOf(uri);
  if (index < 0) return false;

  // Everything except the tapped item keeps its place and its order; the tapped
  // track moves to the front because it is the one that plays now.
  const keep = [...snapshot.slice(0, index), ...snapshot.slice(index + 1)];
  const play = (uris: string[]) =>
    spotify.api(`/me/player/play${deviceQuery(deviceId)}`, {
      method: 'PUT',
      body: JSON.stringify({ uris }),
    });

  try {
    await play([uri, ...keep]);
  } catch {
    // A client that ignores extra `uris` (or refuses a non-track item) must
    // still start the tapped song; the repair below puts the queue back.
    try {
      await play([uri]);
    } catch {
      return false;
    }
  }

  await restoreQueue(spotify, keep, deviceId);
  return true;
}

async function readQueueUris(spotify: SpotifyClient): Promise<string[] | null> {
  try {
    const payload = await spotify.api<Record<string, unknown>>('/me/player/queue');
    return mapQueue(payload).queue.map((track) => track.uri);
  } catch {
    return null;
  }
}

/** The `wanted` URIs that `current` does not already hold, duplicates included. */
function missingUris(wanted: string[], current: string[]): string[] {
  const have = new Map<string, number>();
  for (const uri of current) have.set(uri, (have.get(uri) ?? 0) + 1);

  const missing: string[] = [];
  for (const uri of wanted) {
    const left = have.get(uri) ?? 0;
    if (left > 0) have.set(uri, left - 1);
    else missing.push(uri);
  }
  return missing;
}

/**
 * Puts the untouched part of the queue back after a jump. Only items that are
 * genuinely absent are re-added, so a client that honoured the whole `uris`
 * list ends up with no extra work — and cannot get duplicates.
 */
async function restoreQueue(
  spotify: SpotifyClient,
  wanted: string[],
  deviceId: string | undefined,
): Promise<void> {
  if (wanted.length === 0) return;

  const first = await readQueueUris(spotify);
  if (first && missingUris(wanted, first).length === 0) return;

  // Re-read before adding: the play command may still be landing, and a second
  // snapshot is what keeps the repair from duplicating the queue.
  await sleep(QUEUE_SETTLE_MS);
  const current = await readQueueUris(spotify);
  if (!current) return;

  const missing = missingUris(wanted, current).slice(0, MAX_QUEUE_REPAIR);
  let added = 0;
  for (const uri of missing) {
    try {
      const params = new URLSearchParams({ uri });
      if (deviceId) params.set('device_id', deviceId);
      await spotify.api(`/me/player/queue?${params.toString()}`, { method: 'POST' });
      added += 1;
    } catch {
      /* one refusal must not stop the rest of the queue from coming back */
    }
  }
  if (added) console.info(`[queue] kept ${added} queued item(s) across a jump`);
}

export function apiRouter(
  spotify: SpotifyClient,
  relay: AudioRelay,
  /** Fired after anything that changes playback, so the socket pushes at once. */
  onPlayerChange: () => void = () => undefined,
): Router {
  const router = Router();
  router.use(requireJamSecret);

  /** Cheap liveness + auth probe for the mobile setup screen. */
  router.get('/health', (_req, res) => {
    res.json({
      ok: true,
      authenticated: spotify.isAuthenticated,
      redirectUri: spotify.redirectUri,
      ...(spotify.isAuthenticated ? {} : { hint: 'Log the Host in via /auth/login?key=<JAM_SECRET>' }),
    });
  });

  /** Whether the ffmpeg capture is live and how many phones are attached. */
  router.get('/stream/status', (_req, res) => {
    res.json(relay.status());
  });

  /** DirectShow audio devices, so AUDIO_DEVICE_NAME can be copied verbatim. */
  router.get(
    '/audio-devices',
    asyncRoute(async (_req, res) => {
      res.json({
        devices: await listAudioDevices(),
        source: config.audio.capture,
        configured: config.audio.device || null,
        bitrate: config.audio.bitrate,
      });
    }),
  );

  router.get(
    '/now-playing',
    asyncRoute(async (_req, res) => {
      res.json(await fetchNowPlaying(spotify));
    }),
  );

  router.get(
    '/devices',
    asyncRoute(async (_req, res) => {
      const payload = await spotify.api<{ devices: unknown[] }>('/me/player/devices');
      res.json({
        devices: (payload?.devices ?? []).map((raw) => {
          const device = raw as Record<string, unknown>;
          return {
            id: device.id ?? null,
            name: device.name ?? 'Unknown device',
            type: device.type ?? 'Unknown',
            isActive: Boolean(device.is_active),
            isRestricted: Boolean(device.is_restricted),
            volumePercent: typeof device.volume_percent === 'number' ? device.volume_percent : null,
          };
        }),
        pinnedDeviceId: config.spotify.defaultDeviceId ?? null,
      });
    }),
  );

  router.get(
    '/search',
    asyncRoute(async (req, res) => {
      const query = typeof req.query.q === 'string' ? req.query.q.trim() : '';
      if (!query) {
        res.status(400).json({ error: 'Query parameter `q` is required.' });
        return;
      }

      const requestedLimit = Number(req.query.limit);
      const limit = Number.isFinite(requestedLimit) ? Math.min(Math.max(Math.trunc(requestedLimit), 1), 50) : 20;

      const params = new URLSearchParams({ q: query, type: 'track', limit: String(limit) });
      if (req.query.market === 'from_token') params.set('market', 'from_token');

      const payload = await spotify.api<Record<string, unknown>>(`/search?${params.toString()}`);
      res.json({ query, limit, tracks: mapSearchResults(payload) });
    }),
  );

  router.get(
    '/queue',
    asyncRoute(async (_req, res) => {
      const payload = await spotify.api<Record<string, unknown>>('/me/player/queue');
      res.json(mapQueue(payload));
    }),
  );

  /**
   * Adds one or more tracks to the Host's queue.
   * Body: { "uri": "spotify:track:…" } or { "uris": ["spotify:track:…"] }
   */
  router.post(
    '/queue',
    asyncRoute(async (req, res) => {
      const body = (req.body ?? {}) as { uri?: unknown; uris?: unknown };
      const candidates = Array.isArray(body.uris) ? body.uris : [body.uri];
      const uris = Array.from(
        new Set(
          candidates
            .filter((value): value is string => typeof value === 'string')
            .map((value) => value.trim())
            .filter((value) => value.startsWith('spotify:')),
        ),
      );

      if (uris.length === 0) {
        res.status(400).json({ error: 'Provide `uri` or `uris` with Spotify URIs (spotify:track:…).' });
        return;
      }
      if (uris.length > 25) {
        res.status(400).json({ error: 'At most 25 tracks can be queued per request.' });
        return;
      }

      const added: string[] = [];
      const failed: { uri: string; error: string }[] = [];

      // Spotify's queue endpoint takes exactly one URI per call.
      for (const uri of uris) {
        try {
          const params = new URLSearchParams({ uri });
          if (config.spotify.defaultDeviceId) params.set('device_id', config.spotify.defaultDeviceId);
          await spotify.api(`/me/player/queue?${params.toString()}`, { method: 'POST' });
          added.push(uri);
        } catch (err) {
          failed.push({ uri, error: err instanceof Error ? err.message : 'Unknown error' });
        }
      }

      if (added.length) onPlayerChange();
      res.status(failed.length && !added.length ? 502 : 200).json({ added, failed });
    }),
  );

  /**
   * Remote playback control on the Host's account.
   * Body: { "action": "play" | "pause" | "next" | "previous" | "seek" | "volume" | "shuffle" | "repeat", … }
   */
  router.post(
    '/controls',
    asyncRoute(async (req, res) => {
      const body = (req.body ?? {}) as {
        action?: unknown;
        deviceId?: unknown;
        positionMs?: unknown;
        volumePercent?: unknown;
        state?: unknown;
        uri?: unknown;
      };

      const action = body.action as ControlAction | undefined;
      if (!action || !CONTROL_ACTIONS.includes(action)) {
        res.status(400).json({ error: `action must be one of: ${CONTROL_ACTIONS.join(', ')}` });
        return;
      }

      const deviceId =
        typeof body.deviceId === 'string' && body.deviceId.trim()
          ? body.deviceId.trim()
          : config.spotify.defaultDeviceId;

      switch (action) {
        case 'play':
          await spotify.api(`/me/player/play${deviceQuery(deviceId)}`, { method: 'PUT' });
          break;
        case 'pause':
          await spotify.api(`/me/player/pause${deviceQuery(deviceId)}`, { method: 'PUT' });
          break;
        case 'next':
          await spotify.api(`/me/player/next${deviceQuery(deviceId)}`, { method: 'POST' });
          break;
        case 'previous':
          await spotify.api(`/me/player/previous${deviceQuery(deviceId)}`, { method: 'POST' });
          break;
        case 'playTrack': {
          const uri = typeof body.uri === 'string' ? body.uri.trim() : '';
          if (!uri.startsWith('spotify:track:')) {
            res.status(400).json({ error: '`uri` must be a spotify:track:… URI.' });
            return;
          }
          if (await playFromQueue(spotify, uri, deviceId)) break;
          // Not in the queue (a search result, say), so there is no queue to
          // keep: starting just this track is what the user asked for.
          console.info(`[queue] ${uri} is not queued; playing it on its own`);
          await spotify.api(`/me/player/play${deviceQuery(deviceId)}`, {
            method: 'PUT',
            body: JSON.stringify({ uris: [uri] }),
          });
          break;
        }
        case 'seek': {
          const positionMs = Number(body.positionMs);
          if (!Number.isFinite(positionMs) || positionMs < 0) {
            res.status(400).json({ error: '`positionMs` must be a non-negative number.' });
            return;
          }
          await spotify.api(
            `/me/player/seek?position_ms=${Math.trunc(positionMs)}`,
            { method: 'PUT' },
          );
          break;
        }
        case 'volume': {
          const volumePercent = Number(body.volumePercent);
          if (!Number.isFinite(volumePercent) || volumePercent < 0 || volumePercent > 100) {
            res.status(400).json({ error: '`volumePercent` must be between 0 and 100.' });
            return;
          }
          await spotify.api(
            `/me/player/volume?volume_percent=${Math.trunc(volumePercent)}`,
            { method: 'PUT' },
          );
          break;
        }
        case 'shuffle':
          await spotify.api(`/me/player/shuffle?state=${body.state === true || body.state === 'true' ? 'true' : 'false'}`, {
            method: 'PUT',
          });
          break;
        case 'repeat': {
          const state = body.state === 'track' || body.state === 'context' ? body.state : 'off';
          await spotify.api(`/me/player/repeat?state=${state}`, { method: 'PUT' });
          break;
        }
      }

      // Answer as soon as Spotify has accepted the command. The phone flushes its
      // audio buffer on this response, so the old 80 ms sleep plus a full
      // /me/player read added ~300 ms of audible delay to every tap. The socket
      // push carries the new state a moment later.
      onPlayerChange();
      res.json({ ok: true, action });
    }),
  );

  return router;
}
