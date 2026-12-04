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

/**
 * Tapping a track in the phone's queue must not wipe the queue. Spotify has no
 * "start at queue item N" call, and `PUT /me/player/play` with `uris` replaces
 * the whole context — which is what emptied the queue. Skipping forward instead
 * consumes the items above the tapped one and leaves everything below queued.
 *
 * Returns false when the track is not in the queue (a search result, say), where
 * replacing the playback context is the behaviour people expect.
 */
async function jumpToQueuedTrack(
  spotify: SpotifyClient,
  uri: string,
  deviceId: string | undefined,
): Promise<boolean> {
  let queued: string[];
  try {
    const payload = await spotify.api<Record<string, unknown>>('/me/player/queue');
    queued = mapQueue(payload).queue.map((track) => track.uri);
  } catch {
    return false;
  }

  const index = queued.indexOf(uri);
  if (index < 0) return false;

  // Queue index 0 is the next track, so reaching it takes one skip; space them
  // out because Spotify applies each command asynchronously.
  for (let step = 0; step <= index; step += 1) {
    await spotify.api(`/me/player/next${deviceQuery(deviceId)}`, { method: 'POST' });
    if (step < index) await sleep(180);
  }
  return true;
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
          if (await jumpToQueuedTrack(spotify, uri, deviceId)) break;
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

      // Spotify applies player commands asynchronously; a short pause makes the
      // returned snapshot reflect the command that was just issued.
      await new Promise((resolve) => setTimeout(resolve, 80));
      let state: unknown = null;
      try {
        state = await fetchNowPlaying(spotify);
      } catch {
        /* the command itself succeeded; a stale snapshot is not an error */
      }

      // Push to every phone immediately instead of waiting for the next tick.
      onPlayerChange();
      res.json({ ok: true, action, state });
    }),
  );

  return router;
}
